// 独立验收测试：README.md 重写 + 删除 faq.test.mjs（AC-1 ~ AC-6）
// 期望值由验收标准与仓库实现独立推算，不复制已有测试。
// 运行：node --test readme-rewrite.verify.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';

import { createAppServer } from './src/server.js';
import { createScoreStore } from './src/store.js';

const ROOT = dirname(fileURLToPath(import.meta.url));
const README_PATH = join(ROOT, 'README.md');

const readme = readFileSync(README_PATH, 'utf8');
// 去掉 Markdown 强调/行内代码标记，只保留文字本身
const plain = readme.replace(/[*`]/g, '');
const sentences = plain
  .split(/[。\n]/)
  .map((s) => s.trim())
  .filter(Boolean);

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}

function collectFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else out.push(relative(ROOT, full));
  }
  return out;
}

// 以“工作区尚未改动 faq.test.mjs 的那次提交”为基线（兼容已提交/未提交两种情况）
function baselineRev() {
  try {
    const out = git(['ls-tree', 'HEAD', '--', 'faq.test.mjs']).trim();
    if (out) return 'HEAD';
  } catch {
    /* 忽略，回退到 HEAD~1 */
  }
  return 'HEAD~1';
}

async function startApp(scoresFile) {
  const server = createAppServer({ scoresFile });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}` };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function waitForHttp(url, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      return await fetch(url);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw lastError ?? new Error(`等待 ${url} 响应超时`);
}

/* ------------------------------------------------------------------ */
/* AC-1 项目定位：crewdev 生成的 2048 小游戏，带后端排行榜             */
/* ------------------------------------------------------------------ */

test('AC-1 README 把项目描述为由 crewdev 生成的 2048 小游戏', () => {
  const heading = readme.split(/\r?\n/).find((line) => /^#\s+/.test(line)) ?? '';
  assert.match(heading, /2048/, `一级标题未说明是 2048 小游戏：${heading}`);
  assert.match(heading, /crewdev/i, `一级标题未提到 crewdev：${heading}`);
  const generated = sentences.some((s) => /crewdev/i.test(s) && /生成/.test(s) && /2048/.test(s));
  assert.ok(
    generated,
    'README 中缺少同时说明“由 crewdev 生成”和“2048 小游戏”的句子',
  );
  // 不能把项目说成纯演示仓库
  assert.ok(!/演示项目/.test(plain), 'README 仍把项目称为“演示项目”');
});

test('AC-1 README 说明带后端排行榜：成绩提交到后端并展示在排行榜中', () => {
  const submitSentence = sentences.find((s) => /提交/.test(s) && /(后端|接口)/.test(s));
  assert.ok(submitSentence, 'README 未说明成绩会提交到后端/接口');
  const boardSentence = sentences.find((s) => /排行榜/.test(s) && /(后端|展示|读取|高到低)/.test(s));
  assert.ok(boardSentence, 'README 未说明排行榜来自后端并展示成绩');
  assert.match(plain, /POST\s*\/api\/scores/, 'README 未写出成绩提交接口 POST /api/scores');
  assert.match(plain, /GET\s*\/api\/scores/, 'README 未写出排行榜读取接口 GET /api/scores');
});

test('AC-1 README 描述的后端排行榜能力在实现中真实可用', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-leaderboard-'));
  const { server, base } = await startApp(join(dir, 'scores.json'));
  try {
    const low = await fetch(`${base}/api/scores`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: '低分玩家', score: 128, gameId: 'round-low' }),
    });
    assert.equal(low.status, 201, `POST /api/scores 应返回 201，实际 ${low.status}`);
    const high = await fetch(`${base}/api/scores`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: '高分玩家', score: 4096 }),
    });
    assert.equal(high.status, 201, `POST /api/scores 应返回 201，实际 ${high.status}`);

    const res = await fetch(`${base}/api/scores`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body.scores), 'GET /api/scores 应返回 scores 数组');
    assert.deepEqual(
      body.scores.map((s) => [s.nickname, s.score]),
      [
        ['高分玩家', 4096],
        ['低分玩家', 128],
      ],
      '排行榜应按分数从高到低展示提交上去的成绩',
    );

    // 页面由后端同一服务托管，可用一个服务同时玩游戏与看排行榜
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /2048/, 'GET / 未返回 2048 游戏页面');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ */
/* AC-2 启动与测试方式                                                */
/* ------------------------------------------------------------------ */

test('AC-2 README 说明用 npm start 启动、用 npm test 运行测试', () => {
  assert.match(readme, /npm\s+start/, 'README 未说明 npm start');
  assert.match(readme, /npm\s+test/, 'README 未说明 npm test');
  // 文档里写的命令必须与 package.json 的实际脚本一致
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts?.start, 'node server.js', 'start 脚本与文档描述不一致');
  assert.equal(pkg.scripts?.test, 'node --test test/*.test.js', 'test 脚本与文档描述不一致');
  assert.ok(existsSync(join(ROOT, 'server.js')), '启动入口 server.js 不存在');
  // 文档声称测试覆盖 test/ 下全部 *.test.js
  const testFiles = readdirSync(join(ROOT, 'test')).filter((f) => f.endsWith('.test.js'));
  assert.ok(testFiles.length > 0, 'test/ 下没有 *.test.js 测试文件');
});

test('AC-2 npm start 的入口（node server.js）能按文档默认行为启动并监听端口', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-start-'));
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', SCORES_FILE: join(dir, 'scores.json') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const res = await waitForHttp(`http://127.0.0.1:${port}/api/scores`);
    assert.equal(res.status, 200, '启动后的服务未响应 /api/scores');
    const body = await res.json();
    assert.deepEqual(body, { scores: [] });
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ */
/* AC-3 成绩存储位置                                                  */
/* ------------------------------------------------------------------ */

test('AC-3 README 说明成绩保存在 data/scores.json，且与后端默认路径一致', () => {
  assert.match(readme, /data\/scores\.json/, 'README 未写出 data/scores.json');
  const mentions = sentences.filter((s) => /data\/scores\.json/.test(s));
  assert.ok(
    mentions.some((s) => /(保存|存储|存放)/.test(s)),
    'README 未把 data/scores.json 与“保存成绩”关联起来',
  );
  // 后端默认路径应为 <仓库根>/data/scores.json
  const serverSrc = readFileSync(join(ROOT, 'src', 'server.js'), 'utf8');
  assert.match(
    serverSrc,
    /const\s+DEFAULT_SCORES_FILE\s*=\s*join\(\s*ROOT_DIR\s*,\s*'data'\s*,\s*'scores\.json'\s*\)/,
    '后端默认成绩路径不是 <仓库根>/data/scores.json',
  );
  assert.match(
    serverSrc,
    /const\s+ROOT_DIR\s*=\s*resolve\(\s*fileURLToPath\(\s*new URL\(\s*'\.\.'\s*,\s*import\.meta\.url\s*\)\s*\)\s*\)/,
    'ROOT_DIR 不是 src/ 的上级目录（仓库根）',
  );
});

test('AC-3 README 描述的 scores.json 结构（顶层对象 + scores 数组 + 字段）与实际写出的文件一致', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-store-'));
  try {
    // 首次提交才创建目录与文件
    const filePath = join(dir, 'data', 'scores.json');
    const store = createScoreStore({ filePath });
    await store.add({ nickname: ' 小明 ', score: 128 });

    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    assert.ok(parsed && typeof parsed === 'object' && !Array.isArray(parsed), '顶层应是 JSON 对象');
    assert.deepEqual(Object.keys(parsed), ['scores'], '顶层只应有 scores 键');
    assert.ok(Array.isArray(parsed.scores), 'scores 应为数组');
    assert.equal(parsed.scores.length, 1);
    const [record] = parsed.scores;
    assert.deepEqual(
      Object.keys(record).sort(),
      ['createdAt', 'gameId', 'id', 'nickname', 'score'],
      '记录字段与 README 描述的 id/gameId/nickname/score/createdAt 不一致',
    );
    assert.equal(record.nickname, '小明');
    assert.equal(record.score, 128);
    assert.equal(record.gameId, null, '未提供 gameId 时应为 null（README 所述）');
    assert.equal(typeof record.id, 'string');

    // gameId 用于同一局重复提交去重
    const again = await store.add({ nickname: '小明', score: 128, gameId: record.id });
    assert.equal(again.duplicate, false);
    const dedup = await store.add({ nickname: '小明', score: 999, gameId: record.id });
    assert.equal(dedup.duplicate, true, '相同 gameId 应去重');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ */
/* AC-4 过时表述与旧 FAQ 条目已删除                                   */
/* ------------------------------------------------------------------ */

test('AC-4 README 不再出现过时表述与旧常见问题条目', () => {
  const stale = [
    /不包含具体业务代码/,
    /不包含[^。\n]{0,12}业务代码/,
    /演示载体/,
    /仅作[^。\n]{0,12}演示/,
    /无需在本仓库/,
    /不需要在本仓库/,
    /无需[^。\n]{0,15}安装或执行/,
    /可以直接运行的业务代码吗/,
    /怎样才能看到\s*crewdev\s*的演示效果/,
    /^#{1,6}\s*(?:\*\*)?常见问题\s*$/m,
    /^\s*Q\s*\d+\s*[：:]/m,
  ];
  for (const re of stale) {
    const hit = plain.match(re);
    assert.equal(hit, null, `README 仍出现过时内容：${hit?.[0]}`);
  }
  assert.ok(!/常见问题/.test(plain), 'README 仍保留“常见问题”章节');
});

/* ------------------------------------------------------------------ */
/* AC-5 faq.test.mjs 已删除                                           */
/* ------------------------------------------------------------------ */

test('AC-5 仓库根目录及工作区中都不再存在 faq.test.mjs', () => {
  assert.equal(existsSync(join(ROOT, 'faq.test.mjs')), false, '根目录仍存在 faq.test.mjs');
  const leftovers = collectFiles(ROOT).filter((f) => f.endsWith('faq.test.mjs'));
  assert.deepEqual(leftovers, [], `工作区仍残留 faq.test.mjs：${JSON.stringify(leftovers)}`);
  // 相对基线应表现为删除
  const status = git(['diff', baselineRev(), '--name-status', '--', 'faq.test.mjs']).trim();
  assert.match(status, /^D\t/, `faq.test.mjs 未表现为删除：${status || '(空)'}`);
});

/* ------------------------------------------------------------------ */
/* AC-6 变更范围                                                      */
/* ------------------------------------------------------------------ */

test('AC-6 相对基线的改动只有 README.md 修改与 faq.test.mjs 删除', () => {
  const rev = baselineRev();
  const changed = git(['diff', rev, '--name-status'])
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\t'))
    .sort((a, b) => (a[1] < b[1] ? -1 : 1));
  assert.deepEqual(
    changed,
    [
      ['M', 'README.md'],
      ['D', 'faq.test.mjs'],
    ],
    `除 README.md 与 faq.test.mjs 外还有其他改动：${JSON.stringify(changed)}`,
  );
  // 没有新增或额外删除的已跟踪文件
  assert.equal(
    git(['diff', rev, '--name-status', '--diff-filter=A']).trim(),
    '',
    '出现了新增的已跟踪文件',
  );
  assert.equal(
    git(['diff', rev, '--name-status', '--diff-filter=D']).trim(),
    'D\tfaq.test.mjs',
    '被删除的已跟踪文件不止 faq.test.mjs',
  );
});

test('AC-6 package.json、源码与其他测试文件内容保持原样', () => {
  const rev = baselineRev();
  const baselineFiles = git(['ls-tree', '-r', rev, '--name-only']).split('\n').filter(Boolean);
  const unchanged = baselineFiles.filter((f) => !['README.md', 'faq.test.mjs'].includes(f));
  assert.ok(unchanged.includes('package.json'), '基线中缺少 package.json');
  assert.ok(unchanged.some((f) => f.startsWith('src/')), '基线中缺少 src/ 文件');

  for (const file of unchanged) {
    const expected = git(['show', `${rev}:${file}`]);
    assert.equal(readFileSync(join(ROOT, file), 'utf8'), expected, `${file} 内容与基线不一致`);
  }

  // 工作区中多出的文件只能是验证用的临时测试脚本（位于仓库根目录的 .mjs）
  const extra = collectFiles(ROOT).filter((f) => !baselineFiles.includes(f));
  const unexpected = extra.filter((f) => !/^[^/]+\.mjs$/.test(f));
  assert.deepEqual(unexpected, [], `出现了超出范围的额外文件：${JSON.stringify(unexpected)}`);
});

test('AC-6 未新建 data/scores.json 等运行时数据文件，也未新增其他说明文档', () => {
  assert.equal(existsSync(join(ROOT, 'data', 'scores.json')), false, '仓库中新建了 data/scores.json');
  const docs = collectFiles(ROOT).filter((f) => /\.(md|markdown|txt)$/i.test(f));
  assert.deepEqual(docs, ['README.md'], `README.md 之外存在说明文档：${JSON.stringify(docs)}`);
});
