// 独立验收测试：README.md 重写与 faq.test.mjs 删除（AC-1 ~ AC-6）
// 期望值均由验收标准与仓库实现独立推算，不照抄已有测试。
// 运行：node --test readme-acceptance.verify.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const README_PATH = join(ROOT, 'README.md');

const readme = readFileSync(README_PATH, 'utf8');
// 去掉 Markdown 强调与行内代码标记，便于做语义匹配
const plain = readme.replace(/[*`_]/g, '');
const sentences = plain
  .split(/[。\n]/)
  .map((s) => s.trim())
  .filter(Boolean);

function collectFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else out.push(relative(ROOT, full));
  }
  return out;
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}

/* ------------------------------------------------------------------ */
/* AC-1                                                                */
/* ------------------------------------------------------------------ */

test('AC-1 README 说明项目是 crewdev 生成的 2048 小游戏', () => {
  assert.ok(existsSync(README_PATH), '仓库根目录缺少 README.md');
  const intro = sentences.slice(0, 3).join(' ');
  assert.match(intro, /crewdev/i, '开头未提到 crewdev');
  assert.match(intro, /生成/, '开头未说明由 crewdev 生成');
  assert.match(intro, /2048/, '开头未说明是 2048 小游戏');
  // 「crewdev 生成」与「2048 小游戏」应出现在同一句语境中
  const generated = sentences.some((s) => /crewdev/i.test(s) && /生成/.test(s) && /2048/.test(s));
  assert.ok(generated, '没有一句话同时说明“crewdev 生成”和“2048 小游戏”');
});

test('AC-1 README 说明带后端排行榜：成绩可提交到后端并展示在排行榜中', () => {
  const submitSentence = sentences.find((s) => /提交/.test(s) && /(后端|接口)/.test(s));
  assert.ok(submitSentence, '没有说明成绩会提交到后端/接口');
  assert.match(
    sentences.join(' '),
    /(POST\s*\/api\/scores|\/api\/scores)/,
    '未说明成绩提交的后端接口',
  );
  const leaderboardSentence = sentences.find((s) => /排行榜/.test(s) && /(后端|展示|读取|高到低)/.test(s));
  assert.ok(leaderboardSentence, '没有说明排行榜来自后端并展示成绩');
  assert.match(plain, /后端/, 'README 未提及后端');
});

/* ------------------------------------------------------------------ */
/* AC-2                                                                */
/* ------------------------------------------------------------------ */

test('AC-2 README 说明用 npm start 启动、用 npm test 运行测试', () => {
  assert.match(readme, /npm\s+start/, 'README 未说明 npm start');
  assert.match(readme, /npm\s+test/, 'README 未说明 npm test');
  // 文档里写的命令必须在 package.json 中真实存在
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.scripts?.start, 'package.json 缺少 start 脚本');
  assert.ok(pkg.scripts?.test, 'package.json 缺少 test 脚本');
  assert.match(pkg.scripts.start, /node\s+server\.js/, 'start 脚本不是 node server.js');
  assert.match(pkg.scripts.test, /node\s+--test/, 'test 脚本未使用 node 内置测试运行器');
});

/* ------------------------------------------------------------------ */
/* AC-3                                                                */
/* ------------------------------------------------------------------ */

test('AC-3 README 说明成绩保存在 data/scores.json', () => {
  assert.match(readme, /data\/scores\.json/, 'README 未写出 data/scores.json');
  const mentions = sentences.filter((s) => /data\/scores\.json/.test(s));
  assert.ok(mentions.length > 0, '没有包含 data/scores.json 的句子');
  assert.ok(
    mentions.some((s) => /(保存|存储|存放)/.test(s)),
    '未把 data/scores.json 与“保存成绩”关联起来',
  );
  // 文档写的路径应与后端默认实现一致（仓库根目录下的 data/scores.json）
  const serverSrc = readFileSync(join(ROOT, 'src', 'server.js'), 'utf8');
  assert.match(
    serverSrc,
    /join\(\s*ROOT_DIR\s*,\s*['"]data['"]\s*,\s*['"]scores\.json['"]\s*\)/,
    '后端默认存储路径不是 <仓库根>/data/scores.json',
  );
  assert.match(serverSrc, /new URL\(\s*['"]\.\.['"]\s*,\s*import\.meta\.url\s*\)/, 'ROOT_DIR 不是仓库根目录');
});

/* ------------------------------------------------------------------ */
/* AC-4                                                                */
/* ------------------------------------------------------------------ */

test('AC-4 README 不再出现“不包含业务代码/仅作演示载体/无需安装执行”等过时表述', () => {
  const stale = [
    /不包含具体业务代码/,
    /不包含[^。\n]{0,10}业务代码/,
    /仅?作(为)?[^。\n]{0,10}演示载体/,
    /演示载体/,
    /演示项目/,
    /无需[^。\n]{0,20}安装/,
    /无需[^。\n]{0,20}执行/,
    /不需要在本仓库/,
  ];
  for (const re of stale) {
    assert.ok(!re.test(plain), `README 仍出现过时表述：${re} -> ${plain.match(re)?.[0]}`);
  }
});

test('AC-4 旧“常见问题”章节及其问答条目已删除', () => {
  const lines = readme.split(/\r?\n/);
  const faqHeading = lines.find((l) => /^#{1,6}\s+.*常见问题/.test(l));
  assert.equal(faqHeading, undefined, `README 仍保留“常见问题”章节标题：${faqHeading}`);
  assert.ok(!/常见问题/.test(plain), 'README 仍包含“常见问题”字样');
  assert.ok(!/\bQ\s*\d+\s*[：:]/.test(plain), 'README 仍保留 Q1/Q2 形式的旧问答条目');
  assert.ok(!/可以直接运行的业务代码吗/.test(plain), 'README 仍保留关于业务代码的旧问题条目');
  assert.ok(!/怎样才能看到 crewdev 的演示效果/.test(plain), 'README 仍保留关于演示效果的旧问题条目');
});

/* ------------------------------------------------------------------ */
/* AC-5                                                                */
/* ------------------------------------------------------------------ */

test('AC-5 仓库根目录下不再存在 faq.test.mjs', () => {
  assert.equal(existsSync(join(ROOT, 'faq.test.mjs')), false, '根目录仍存在 faq.test.mjs');
  // 且整个仓库工作区中都不应残留同名文件
  const leftovers = collectFiles(ROOT).filter((f) => f.endsWith('faq.test.mjs'));
  assert.deepEqual(leftovers, [], `工作区仍残留 faq.test.mjs：${JSON.stringify(leftovers)}`);
  // 该文件此前确实由 git 跟踪，本次操作为删除
  const status = git(['diff', 'HEAD', '--name-status', '--', 'faq.test.mjs']).trim();
  assert.match(status, /^D\t/, `faq.test.mjs 未表现为删除：${status || '(空)'}`);
});

/* ------------------------------------------------------------------ */
/* AC-6                                                                */
/* ------------------------------------------------------------------ */

test('AC-6 变更只包含 README.md 更新与 faq.test.mjs 删除', () => {
  const entries = git(['diff', 'HEAD', '--name-status'])
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t'))
    .sort();
  assert.deepEqual(
    entries,
    [
      ['D', 'faq.test.mjs'],
      ['M', 'README.md'],
    ],
    `除 README.md 与 faq.test.mjs 外还有其他已跟踪文件被改动：${JSON.stringify(entries)}`,
  );
});

test('AC-6 package.json 与源码、测试文件内容与 HEAD 一致', () => {
  for (const file of ['package.json', 'server.js', 'src/server.js', 'src/store.js', 'public/app.js']) {
    const head = git(['show', `HEAD:${file}`]);
    const now = readFileSync(join(ROOT, file), 'utf8');
    assert.equal(now, head, `${file} 内容与 HEAD 不一致`);
  }
  for (const file of git(['ls-tree', '-r', 'HEAD', '--name-only', 'test/']).split('\n').filter(Boolean)) {
    const head = git(['show', `HEAD:${file}`]);
    assert.equal(readFileSync(join(ROOT, file), 'utf8'), head, `${file} 内容与 HEAD 不一致`);
  }
  // 不新增依赖
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies, undefined, 'package.json 新增了 dependencies');
  assert.equal(pkg.devDependencies, undefined, 'package.json 新增了 devDependencies');
});

test('AC-6 未新建 data/scores.json 等运行时数据文件，也未新增其他说明文档', () => {
  assert.equal(existsSync(join(ROOT, 'data', 'scores.json')), false, '仓库中新建了 data/scores.json');
  const files = collectFiles(ROOT);
  const docs = files.filter((f) => /\.(md|markdown|txt)$/i.test(f));
  assert.deepEqual(docs, ['README.md'], `README.md 之外存在其他说明文档：${JSON.stringify(docs)}`);
  // 无新增的已跟踪文件（新增文件会以 A 出现在 diff 中）
  const added = git(['diff', 'HEAD', '--name-status', '--diff-filter=A']).trim();
  assert.equal(added, '', `出现了新增的已跟踪文件：${added}`);
  assert.ok(statSync(README_PATH).size > 0, 'README.md 为空');
});

/* ------------------------------------------------------------------ */
/* 需求边界（不改变成绩实际存储逻辑）                                  */
/* ------------------------------------------------------------------ */

test('AC-6 仓库没有预置数据文件，后端默认在仓库根 data/scores.json 创建存储', () => {
  const gitignore = readFileSync(join(ROOT, '.gitignore'), 'utf8');
  assert.match(gitignore, /^data\/$/m, '.gitignore 未忽略 data/ 目录');
  assert.equal(existsSync(join(ROOT, 'data')), false, '仓库中已存在 data/ 目录');
});
