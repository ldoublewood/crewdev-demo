// 页面交互测试：用极简 DOM 替身加载 public/app.js，对接真实后端服务，
// 覆盖 AC-1/AC-2/AC-3/AC-6 的页面行为。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server.js';
import { FakeElement, createFakeDocument, textOf, waitFor } from './helpers/fake-dom.js';

const ARROW_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
let pageCounter = 0;

async function withPage(run, { failFirstSubmits = 0 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'game2048-page-'));
  const server = await startServer({ port: 0, scoresFile: join(dir, 'scores.json') });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const requests = [];
  const realFetch = globalThis.fetch;
  let failuresLeft = failFirstSubmits;
  globalThis.fetch = async (url, options = {}) => {
    const absoluteUrl = typeof url === 'string' && url.startsWith('/') ? `${baseUrl}${url}` : url;
    const method = (options.method ?? 'GET').toUpperCase();
    requests.push({ url: absoluteUrl, method, body: options.body });
    if (method === 'POST' && failuresLeft > 0) {
      failuresLeft -= 1;
      throw new TypeError('Failed to fetch');
    }
    return realFetch(absoluteUrl, options);
  };

  const document = createFakeDocument();
  const previousDocument = globalThis.document;
  const previousHTMLElement = globalThis.HTMLElement;
  globalThis.document = document;
  globalThis.HTMLElement = FakeElement;
  pageCounter += 1;
  try {
    // 每个用例加载一份全新的页面模块
    await import(`../public/app.js?case=${pageCounter}`);
    await run({ document, requests, baseUrl });
  } finally {
    globalThis.fetch = realFetch;
    globalThis.document = previousDocument;
    globalThis.HTMLElement = previousHTMLElement;
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
}

const postCount = (requests) => requests.filter((request) => request.method === 'POST').length;

// 随机按方向键直到对局结束，返回使用的步数
async function playUntilGameOver(document) {
  for (let step = 0; step < 6000; step += 1) {
    const key = ARROW_KEYS[Math.floor(Math.random() * ARROW_KEYS.length)];
    document.pressKey(key);
    await Promise.resolve();
    if (document.getElementById('game-status').textContent.includes('游戏结束')) return step + 1;
  }
  throw new Error('随机操作未能结束对局');
}

test('页面初始渲染 4x4 棋盘，两个初始方块，得分为 0', async () => {
  await withPage(async ({ document }) => {
    const board = document.getElementById('board');
    assert.equal(board.children.length, 16, '棋盘应为 4x4');

    const values = board.children.map((cell) => Number(cell.dataset.value));
    assert.equal(values.filter((value) => value !== 0).length, 2, '开局应有 2 个方块');
    for (const value of values.filter((v) => v !== 0)) assert.ok(value === 2 || value === 4);
    assert.equal(document.getElementById('score').textContent, '0');
    assert.equal(document.getElementById('submit-area').hidden, true);
    assert.equal(document.getElementById('game-status').textContent, '');

    // 排行榜区域从后端拉取数据（初始为空）
    await waitFor(() => document.getElementById('leaderboard-status').textContent === '暂无成绩记录');
    assert.equal(document.getElementById('leaderboard').children.length, 0);
  });
});

test('方向键操作有效移动会更新棋盘与得分；在昵称输入框内输入不触发移动', async () => {
  await withPage(async ({ document }) => {
    const board = document.getElementById('board');
    const snapshot = () => board.children.map((cell) => cell.dataset.value).join(',');

    // 在昵称输入框内按方向键不应移动方块
    const before = snapshot();
    document.pressKey('ArrowLeft', document.getElementById('nickname'));
    assert.equal(snapshot(), before, '输入框内的方向键不应移动棋盘');

    // 连续按方向键会推进对局（至少一次有效移动后棋盘发生变化）
    let changed = false;
    for (const key of ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp']) {
      document.pressKey(key);
      if (snapshot() !== before) changed = true;
    }
    assert.ok(changed, '方向键应能改变棋盘');
    const score = Number(document.getElementById('score').textContent);
    assert.ok(Number.isInteger(score) && score >= 0, '得分应为非负整数');
  });
});

test('游戏结束时自动提交得分，展示“成绩已记录”，并出现在排行榜中', async () => {
  await withPage(async ({ document, requests }) => {
    const nickname = document.getElementById('nickname');
    nickname.value = '页面测试用户';

    await playUntilGameOver(document);
    const score = Number(document.getElementById('score').textContent);
    assert.ok(document.getElementById('game-status').textContent.includes('游戏结束'));

    await waitFor(
      () => document.getElementById('submit-status').textContent === '成绩已记录',
      { message: '游戏结束后应自动提交并提示“成绩已记录”' },
    );
    assert.equal(postCount(requests), 1, '一局只应提交一次');
    assert.equal(document.getElementById('submit-retry').hidden, true, '成功后不应再显示重试入口');

    // 排行榜刷新后能看到本局成绩
    await waitFor(
      () => document.getElementById('leaderboard').children.length === 1,
      { message: '新成绩应出现在排行榜中' },
    );
    const item = document.getElementById('leaderboard').children[0];
    const itemText = textOf(item);
    assert.ok(itemText.includes('页面测试用户'), `排行榜条目应包含昵称：${itemText}`);
    assert.ok(itemText.includes(String(score)), `排行榜条目应包含分数：${itemText}`);

    // 结束后继续按方向键不再响应，也不会重复提交
    const boardSnapshot = document
      .getElementById('board')
      .children.map((cell) => cell.dataset.value)
      .join(',');
    for (const key of ARROW_KEYS) document.pressKey(key);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(
      document.getElementById('board').children.map((cell) => cell.dataset.value).join(','),
      boardSnapshot,
      '游戏结束后不应再响应移动操作',
    );
    assert.equal(postCount(requests), 1, '结束后不应重复提交');
  });
});

test('昵称为空时不发起提交并提示填写昵称，补填后可提交', async () => {
  await withPage(async ({ document, requests }) => {
    await playUntilGameOver(document);

    await waitFor(
      () => document.getElementById('submit-status').textContent.includes('昵称'),
      { message: '昵称为空时应提示用户填写昵称' },
    );
    assert.equal(postCount(requests), 0, '昵称为空时不应发起提交');
    const retryBtn = document.getElementById('submit-retry');
    assert.equal(retryBtn.hidden, false, '应提供提交入口');
    assert.equal(retryBtn.textContent, '提交成绩');
    assert.equal(document.getElementById('submit-area').hidden, false);

    document.getElementById('nickname').value = '补填的昵称';
    retryBtn.dispatch('click');

    await waitFor(() => document.getElementById('submit-status').textContent === '成绩已记录');
    assert.equal(postCount(requests), 1);
    await waitFor(() => document.getElementById('leaderboard').children.length === 1);
    assert.ok(textOf(document.getElementById('leaderboard').children[0]).includes('补填的昵称'));

    // 成功后再次点击提交入口不会重复产生记录
    retryBtn.dispatch('click');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(postCount(requests), 1);
  });
});

test('提交失败时给出失败提示与重试入口，重试成功后只产生一条记录', async () => {
  await withPage(
    async ({ document, requests }) => {
      document.getElementById('nickname').value = '重试用户';
      await playUntilGameOver(document);

      await waitFor(
        () => document.getElementById('submit-status').textContent.includes('提交失败'),
        { message: '提交失败时应给出失败提示' },
      );
      const retryBtn = document.getElementById('submit-retry');
      assert.equal(retryBtn.hidden, false, '提交失败后应提供重试入口');
      assert.equal(retryBtn.textContent, '重试提交');
      assert.equal(postCount(requests), 1);

      // 失败后页面仍可继续使用：重试成功后仍能开始新一局
      retryBtn.dispatch('click');
      await waitFor(() => document.getElementById('submit-status').textContent === '成绩已记录');
      assert.equal(postCount(requests), 2);
      await waitFor(() => document.getElementById('leaderboard').children.length === 1);
      assert.ok(textOf(document.getElementById('leaderboard').children[0]).includes('重试用户'));

      document.getElementById('new-game').dispatch('click');
      assert.equal(document.getElementById('score').textContent, '0');
      assert.equal(document.getElementById('game-status').textContent, '');
      assert.equal(document.getElementById('submit-area').hidden, true);
      const tiles = document
        .getElementById('board')
        .children.filter((cell) => cell.dataset.value !== '0');
      assert.equal(tiles.length, 2, '新游戏应重置棋盘');
    },
    { failFirstSubmits: 1 },
  );
});

test('开始新一局后，新结束的对局可以再次提交，历史成绩保留在排行榜', async () => {
  await withPage(async ({ document, requests }) => {
    document.getElementById('nickname').value = '连玩用户';

    await playUntilGameOver(document);
    await waitFor(() => document.getElementById('submit-status').textContent === '成绩已记录');
    await waitFor(() => document.getElementById('leaderboard').children.length === 1);

    document.getElementById('new-game').dispatch('click');
    await playUntilGameOver(document);
    await waitFor(() => postCount(requests) === 2, { message: '新一局结束后应再次自动提交' });
    await waitFor(() => document.getElementById('leaderboard').children.length === 2);

    const scores = document
      .getElementById('leaderboard')
      .children.map((item) => Number(item.dataset.score));
    assert.deepEqual(scores, [...scores].sort((a, b) => b - a), '排行榜应按分数从高到低排列');
  });
});
