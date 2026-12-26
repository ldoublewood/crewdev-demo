// 后端接口与页面资源测试：AC-3、AC-4、AC-5、AC-6 的服务端行为
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server.js';
import { fetchScores, submitScore } from '../src/score-client.js';

async function withServer(run, { dir: existingDir } = {}) {
  const dir = existingDir ?? (await mkdtemp(join(tmpdir(), 'game2048-server-')));
  const scoresFile = join(dir, 'scores.json');
  const server = await startServer({ port: 0, scoresFile });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await run({ baseUrl, scoresFile, dir });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (!existingDir) await rm(dir, { recursive: true, force: true });
  }
}

async function postScore(baseUrl, body) {
  return fetch(`${baseUrl}/api/scores`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('新库的排行榜为空，提交后按分数从高到低返回全部记录（含同分）', async () => {
  await withServer(async ({ baseUrl }) => {
    const empty = await fetch(`${baseUrl}/api/scores`).then((res) => res.json());
    assert.deepEqual(empty, { scores: [] });

    const response = await postScore(baseUrl, { gameId: 'g1', nickname: '甲', score: 256 });
    assert.equal(response.status, 201);
    const created = await response.json();
    assert.equal(created.record.nickname, '甲');
    assert.equal(created.record.score, 256);
    assert.ok(created.record.id);
    assert.ok(created.record.createdAt);

    await postScore(baseUrl, { gameId: 'g2', nickname: '乙', score: 512 });
    await postScore(baseUrl, { gameId: 'g3', nickname: '丙', score: 512 });
    await postScore(baseUrl, { gameId: 'g4', nickname: '丁', score: 0 });

    const { scores } = await fetch(`${baseUrl}/api/scores`).then((res) => res.json());
    assert.deepEqual(
      scores.map((record) => [record.nickname, record.score]),
      [
        ['乙', 512],
        ['丙', 512],
        ['甲', 256],
        ['丁', 0],
      ],
      '同分记录都应展示，0 分记录也应保留',
    );
  });
});

test('同一局（相同 gameId）重复提交只保存一条记录', async () => {
  await withServer(async ({ baseUrl }) => {
    const first = await postScore(baseUrl, { gameId: 'round-1', nickname: '甲', score: 128 });
    assert.equal(first.status, 201);
    const second = await postScore(baseUrl, { gameId: 'round-1', nickname: '甲', score: 128 });
    assert.equal(second.status, 200);
    const firstRecord = (await first.json()).record;
    const secondRecord = (await second.json()).record;
    assert.equal(secondRecord.id, firstRecord.id);

    const { scores } = await fetch(`${baseUrl}/api/scores`).then((res) => res.json());
    assert.equal(scores.length, 1);
  });
});

test('昵称为空或得分非法时拒绝保存', async () => {
  await withServer(async ({ baseUrl }) => {
    for (const body of [
      { nickname: '', score: 10 },
      { nickname: '   ', score: 10 },
      { score: 10 },
      { nickname: '小明', score: -1 },
      { nickname: '小明', score: 1.5 },
      { nickname: '小明', score: '10' },
      { nickname: '小明' },
      { nickname: 'x'.repeat(30), score: 10 },
    ]) {
      const response = await postScore(baseUrl, body);
      assert.equal(response.status, 400, `应拒绝非法请求体：${JSON.stringify(body)}`);
      const payload = await response.json();
      assert.ok(payload.error);
    }

    const invalidJson = await fetch(`${baseUrl}/api/scores`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad json',
    });
    assert.equal(invalidJson.status, 400);

    const { scores } = await fetch(`${baseUrl}/api/scores`).then((res) => res.json());
    assert.equal(scores.length, 0, '非法请求不应写入任何记录');
  });
});

test('排行榜数据持久化：重启服务后之前的成绩依然存在', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'game2048-persist-'));
  try {
    await withServer(
      async ({ baseUrl }) => {
        await postScore(baseUrl, { gameId: 'p1', nickname: '老玩家', score: 1024 });
        await postScore(baseUrl, { gameId: 'p2', nickname: '新玩家', score: 64 });
      },
      { dir },
    );

    // 使用同一数据文件重新启动服务，模拟刷新页面 / 重启进程
    await withServer(
      async ({ baseUrl }) => {
        const { scores } = await fetch(`${baseUrl}/api/scores`).then((res) => res.json());
        assert.deepEqual(
          scores.map((record) => [record.nickname, record.score]),
          [
            ['老玩家', 1024],
            ['新玩家', 64],
          ],
        );

        // 新结束一局后，新成绩也能立即在排行榜中看到
        await postScore(baseUrl, { gameId: 'p3', nickname: '后来者', score: 2048 });
        const after = await fetch(`${baseUrl}/api/scores`).then((res) => res.json());
        assert.equal(after.scores[0].nickname, '后来者');
        assert.equal(after.scores.length, 3);
      },
      { dir },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('页面客户端与后端接口端到端联通（自动提交 + 排行榜）', async () => {
  await withServer(async ({ baseUrl }) => {
    const endpoint = `${baseUrl}/api/scores`;
    const record = await submitScore({ gameId: 'e2e-1', nickname: '端到端', score: 0, endpoint });
    assert.equal(record.nickname, '端到端');
    assert.equal(record.score, 0);

    // 网络失败（错误端口）时应抛出异常，供页面提示并重试
    await assert.rejects(() =>
      submitScore({ gameId: 'e2e-2', nickname: '端到端', score: 8, endpoint: 'http://127.0.0.1:1/api/scores' }),
    );

    // 重试后成功且只产生一条记录
    await submitScore({ gameId: 'e2e-1', nickname: '端到端', score: 0, endpoint });
    const scores = await fetchScores({ endpoint });
    assert.equal(scores.length, 1);
    assert.equal(scores[0].score, 0);
  });
});

test('服务端提供游戏页面与前端模块', async () => {
  await withServer(async ({ baseUrl }) => {
    const page = await fetch(`${baseUrl}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    const html = await page.text();
    assert.match(html, /2048/);
    assert.match(html, /id="board"/);
    assert.match(html, /id="leaderboard"/);
    assert.match(html, /id="nickname"/);
    assert.match(html, /type="module" src="\.\/app\.js"/);

    const app = await fetch(`${baseUrl}/app.js`);
    assert.equal(app.status, 200);
    assert.match(app.headers.get('content-type'), /javascript/);
    const appSource = await app.text();
    assert.match(appSource, /createSubmitFlow/);
    assert.match(appSource, /成绩已记录|createSubmitFlow/);

    for (const path of ['/styles.css', '/src/game.js', '/src/submit-flow.js', '/src/score-client.js']) {
      const response = await fetch(`${baseUrl}${path}`);
      assert.equal(response.status, 200, `${path} 应可访问`);
    }

    // 不应泄露仓库中的其它文件
    for (const path of ['/..%2Fserver.js', '/..%2Fsrc%2Fstore.js', '/src/../server.js', '/nope.txt']) {
      const response = await fetch(`${baseUrl}${path}`);
      assert.equal(response.status, 404, `${path} 不应可访问`);
    }
  });
});
