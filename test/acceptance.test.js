// 独立验收测试：按验收标准 AC-1 ~ AC-6 逐条验证（用例期望值独立推算，不复制已有用例）。
// 通过极简 DOM 替身加载 public/app.js 并对接真实后端服务，覆盖页面交互。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SIZE,
  WINNING_TILE,
  applyMove,
  createGame,
  hasMoves,
  maxTile,
  move,
} from '../src/game.js';
import { createSubmitFlow } from '../src/submit-flow.js';
import { fetchScores, submitScore } from '../src/score-client.js';
import { startServer } from '../src/server.js';
import { FakeElement, createFakeDocument, textOf, waitFor } from './helpers/fake-dom.js';

const DIR_TO_KEY = { left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown' };

// 固定的按键循环，用于在页面里把一局打完
const KEY_CYCLE = ['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'];

let pageInstance = 0;

// 可快照的确定性伪随机数发生器
function createPrng(seed) {
  let a = seed >>> 0;
  return {
    next() {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    snapshot: () => a,
    restore: (value) => {
      a = value >>> 0;
    },
  };
}

function stateOf(rows, extra = {}) {
  return {
    board: rows.map((row) => [...row]),
    score: 0,
    status: 'playing',
    won: false,
    moves: 0,
    ...extra,
  };
}

// 页面上可见的 16 个格子数字（读格子上的文本，空文本视为 0）
function visibleBoard(document) {
  return document.getElementById('board').children.map((cell) => {
    const text = textOf(cell).trim();
    return text === '' ? 0 : Number(text);
  });
}

function boardCells(document) {
  return document
    .getElementById('board')
    .children.map((cell) => cell.dataset.value)
    .join(',');
}

// 一直按方向键直到页面出现“游戏结束”
function playToGameOver(document, { maxSteps = 5000 } = {}) {
  for (let step = 0; step < maxSteps; step += 1) {
    document.pressKey(KEY_CYCLE[step % KEY_CYCLE.length]);
    if (document.getElementById('game-status').textContent.includes('游戏结束')) return step + 1;
  }
  throw new Error(`按固定按键循环操作 ${maxSteps} 步后仍未结束对局`);
}

async function withPage(run, options = {}) {
  const {
    records = null,
    seed = 20240626,
    constantRandom = null,
    fetchHook = null,
    existingDir = null,
  } = options;

  const dir = existingDir ?? (await mkdtemp(join(tmpdir(), 'acc-2048-')));
  const scoresFile = join(dir, 'scores.json');
  if (records) await writeFile(scoresFile, JSON.stringify({ scores: records }), 'utf8');

  const server = await startServer({ port: 0, scoresFile });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const requests = [];
  const realFetch = globalThis.fetch;
  const realRandom = Math.random;
  const realDocument = globalThis.document;
  const realHTMLElement = globalThis.HTMLElement;
  const prng = createPrng(seed);
  Math.random = constantRandom ?? (() => prng.next());

  globalThis.fetch = async (url, fetchOptions = {}) => {
    const absolute = typeof url === 'string' && url.startsWith('/') ? `${baseUrl}${url}` : url;
    const method = (fetchOptions.method ?? 'GET').toUpperCase();
    const request = {
      method,
      url: absolute,
      body: fetchOptions.body ? JSON.parse(fetchOptions.body) : null,
    };
    requests.push(request);
    if (fetchHook) {
      const result = await fetchHook(request, () => realFetch(absolute, fetchOptions));
      if (result !== undefined) return result;
    }
    return realFetch(absolute, fetchOptions);
  };

  const openPage = async () => {
    const document = createFakeDocument();
    globalThis.document = document;
    globalThis.HTMLElement = FakeElement;
    pageInstance += 1;
    await import(`../public/app.js?instance=${pageInstance}`);
    return document;
  };

  const posts = () => requests.filter((request) => request.method === 'POST');

  try {
    const document = await openPage();
    await run({ document, openPage, requests, posts, baseUrl, dir, scoresFile });
  } finally {
    globalThis.fetch = realFetch;
    Math.random = realRandom;
    globalThis.document = realDocument;
    globalThis.HTMLElement = realHTMLElement;
    await new Promise((resolve) => server.close(resolve));
    if (!existingDir) await rm(dir, { recursive: true, force: true });
  }
}

async function listFromServer(baseUrl) {
  const response = await fetch(`${baseUrl}/api/scores`);
  assert.equal(response.status, 200);
  return (await response.json()).scores;
}

/* ------------------------------------------------------------------ */
/* AC-1                                                                */
/* ------------------------------------------------------------------ */

test('AC-1 核心规则：4x4 棋盘、相邻同值按移动方向合并、得分累加', () => {
  // 开局：4x4、两个 2/4 方块、得分 0
  const opening = createGame(createPrng(7).next);
  assert.equal(opening.board.length, SIZE);
  for (const row of opening.board) assert.equal(row.length, SIZE);
  const initialTiles = opening.board.flat().filter((value) => value !== 0);
  assert.equal(initialTiles.length, 2);
  assert.ok(initialTiles.every((value) => value === 2 || value === 4));
  assert.equal(opening.score, 0);
  assert.equal(opening.status, 'playing');

  // 单行合并（向左）：手工推算的期望值
  const lineCases = [
    [[2, 2, 2, 0], [4, 2, 0, 0], 4],
    [[2, 2, 2, 2], [4, 4, 0, 0], 8],
    [[4, 4, 4, 4], [8, 8, 0, 0], 16],
    [[2, 0, 2, 0], [4, 0, 0, 0], 4],
    [[4, 2, 2, 0], [4, 4, 0, 0], 4],
    [[16, 8, 8, 4], [16, 16, 4, 0], 16],
    [[2, 4, 8, 16], [2, 4, 8, 16], 0],
    [[0, 0, 0, 0], [0, 0, 0, 0], 0],
  ];
  for (const [line, expectedLine, expectedGain] of lineCases) {
    const board = stateOf([line, [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]).board;
    const result = applyMove(board, 'left');
    assert.deepEqual(result.board[0], expectedLine, `向左合并 ${JSON.stringify(line)}`);
    assert.equal(result.gained, expectedGain, `合并所得分数 ${JSON.stringify(line)}`);
  }

  // 四个方向的合并结果
  const corner = stateOf([
    [2, 2, 0, 0],
    [2, 2, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]).board;
  assert.deepEqual(applyMove(corner, 'left').board, [
    [4, 0, 0, 0],
    [4, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  assert.deepEqual(applyMove(corner, 'right').board, [
    [0, 0, 0, 4],
    [0, 0, 0, 4],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  assert.deepEqual(applyMove(corner, 'up').board, [
    [4, 4, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  assert.deepEqual(applyMove(corner, 'down').board, [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [4, 4, 0, 0],
  ]);

  // 列向合并：靠近移动方向的同值方块先合并，顺序不能反
  const column = stateOf([
    [2, 0, 0, 0],
    [2, 0, 0, 0],
    [4, 0, 0, 0],
    [0, 0, 0, 0],
  ]).board;
  const down = applyMove(column, 'down');
  assert.deepEqual(down.board.map((row) => row[0]), [0, 0, 4, 4]);
  assert.equal(down.gained, 4);

  const up = applyMove(column, 'up');
  assert.deepEqual(up.board.map((row) => row[0]), [4, 4, 0, 0]);
  assert.equal(up.gained, 4);
});

test('AC-1 每次有效移动生成一个新方块并累加得分，无效移动不改变棋盘与得分', () => {
  // 有合并的有效移动：得分为合并所得数字，方块总数 = 原方块数 - 合并对数 + 1
  const mergeState = stateOf([
    [2, 2, 4, 8],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  const merged = move(mergeState, 'left', () => 0);
  assert.notEqual(merged, mergeState);
  assert.equal(merged.score, 4);
  assert.deepEqual(merged.board[0].slice(0, 3), [4, 4, 8]);
  assert.equal(merged.board.flat().filter((value) => value !== 0).length, 4, '合并后应再生成一个新方块');
  assert.equal(merged.board[0][3], 2, '默认 rng 下新方块为 2，落在第一个空格');

  // 连续累加
  const second = move(merged, 'left', () => 0);
  assert.equal(second.score, 4 + 8, '4 与 4 合并应得 8，累加到 12');
  assert.equal(second.board[0][0], 8);

  // 无合并但有效的滑动：仍生成一个新方块，得分不变
  const slideState = stateOf([
    [2, 4, 8, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  const slid = move(slideState, 'right', () => 0);
  assert.notEqual(slid, slideState);
  assert.equal(slid.score, 0);
  assert.deepEqual(slid.board[0], [2, 2, 4, 8], '右移后 2/4/8 变为 2/4/8，新方块 2 落在 (0,0)');
  assert.equal(slid.board.flat().filter((value) => value !== 0).length, 4, '原 3 个方块 + 1 个新方块');

  // 无效移动：不生成新方块，不改变得分，返回同一个 state
  const stuck = stateOf([
    [2, 4, 8, 16],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  const unchanged = move(stuck, 'left', () => 0);
  assert.equal(unchanged, stuck);
  assert.equal(unchanged.score, 0);
  assert.equal(unchanged.board.flat().filter((value) => value !== 0).length, 4);
});

test('AC-1 页面：方向键操作会按移动方向合并、生成新方块并累加得分', async () => {
  // 固定随机数为 0：新方块总是 2，且落在按行扫描的第一个空格，整局可手工推算
  await withPage(
    async ({ document }) => {
      assert.equal(document.getElementById('board').children.length, 16, '棋盘应为 4x4');
      assert.equal(document.getElementById('score').textContent, '0');
      // 开局：两个 2 落在 (0,0) 与 (0,1)
      assert.deepEqual(visibleBoard(document), [
        2, 2, 0, 0,
        0, 0, 0, 0,
        0, 0, 0, 0,
        0, 0, 0, 0,
      ]);

      // ← ：两个 2 合并为 4，得分 +4，新方块落在 (0,1)
      document.pressKey('ArrowLeft');
      assert.deepEqual(visibleBoard(document), [
        4, 2, 0, 0,
        0, 0, 0, 0,
        0, 0, 0, 0,
        0, 0, 0, 0,
      ]);
      assert.equal(document.getElementById('score').textContent, '4');

      // ↓ ：4 与 2 落到底行，无合并，得分不变，新方块落在 (0,0)
      document.pressKey('ArrowDown');
      assert.deepEqual(visibleBoard(document), [
        2, 0, 0, 0,
        0, 0, 0, 0,
        0, 0, 0, 0,
        4, 2, 0, 0,
      ]);
      assert.equal(document.getElementById('score').textContent, '4');

      // ← ：已靠左且无相同相邻，无效移动，不生成新方块
      document.pressKey('ArrowLeft');
      assert.deepEqual(visibleBoard(document), [
        2, 0, 0, 0,
        0, 0, 0, 0,
        0, 0, 0, 0,
        4, 2, 0, 0,
      ]);
      assert.equal(document.getElementById('score').textContent, '4');

      // ↑ ：两列各自上移，无合并，新方块落在 (0,2)
      document.pressKey('ArrowUp');
      assert.deepEqual(visibleBoard(document), [
        2, 2, 2, 0,
        4, 0, 0, 0,
        0, 0, 0, 0,
        0, 0, 0, 0,
      ]);
      assert.equal(document.getElementById('score').textContent, '4');

      // → ：最右侧的两个 2 合并为 4（顺序不能反），得分 +4，新方块落在 (0,0)
      document.pressKey('ArrowRight');
      assert.deepEqual(visibleBoard(document), [
        2, 0, 2, 4,
        0, 0, 0, 4,
        0, 0, 0, 0,
        0, 0, 0, 0,
      ]);
      assert.equal(document.getElementById('score').textContent, '8');
    },
    { constantRandom: () => 0 },
  );
});

// 评价函数：空格数、平滑度、单调性
function evaluateBoard(board) {
  let empty = 0;
  let smooth = 0;
  let mono = 0;
  for (let row = 0; row < SIZE; row += 1) {
    for (let col = 0; col < SIZE; col += 1) {
      const value = board[row][col];
      if (value === 0) {
        empty += 1;
        continue;
      }
      const level = Math.log2(value);
      if (col + 1 < SIZE && board[row][col + 1] !== 0) {
        smooth -= Math.abs(level - Math.log2(board[row][col + 1]));
      }
      if (row + 1 < SIZE && board[row + 1][col] !== 0) {
        smooth -= Math.abs(level - Math.log2(board[row + 1][col]));
      }
    }
  }
  for (let row = 0; row < SIZE; row += 1) {
    let inc = 0;
    let dec = 0;
    for (let col = 0; col < SIZE - 1; col += 1) {
      if (board[row][col] > board[row][col + 1]) dec += 1;
      else if (board[row][col] < board[row][col + 1]) inc += 1;
    }
    mono -= Math.min(inc, dec);
  }
  for (let col = 0; col < SIZE; col += 1) {
    let inc = 0;
    let dec = 0;
    for (let row = 0; row < SIZE - 1; row += 1) {
      if (board[row][col] > board[row + 1][col]) dec += 1;
      else if (board[row][col] < board[row + 1][col]) inc += 1;
    }
    mono -= Math.min(inc, dec);
  }
  return empty * 2.7 + smooth * 0.1 + mono;
}

// 在确定性随机序列下规划一条能合出 2048 的按键序列（beam search）
function planWinningKeys(seed, { beamWidth = 24, maxSteps = 4000 } = {}) {
  const prng = createPrng(seed);
  const start = createGame(() => prng.next());
  const root = { state: start, rngState: prng.snapshot(), parent: null, dir: null };
  let beam = [root];
  let winner = null;

  for (let step = 0; step < maxSteps && !winner; step += 1) {
    const candidates = [];
    for (const node of beam) {
      for (const dir of ['left', 'up', 'right', 'down']) {
        prng.restore(node.rngState);
        const next = move(node.state, dir, () => prng.next());
        if (next === node.state) continue;
        const child = { state: next, rngState: prng.snapshot(), parent: node, dir };
        if (next.won) {
          winner = child;
          break;
        }
        if (next.status === 'playing') {
          child.value = evaluateBoard(next.board);
          candidates.push(child);
        }
      }
      if (winner) break;
    }
    if (winner || candidates.length === 0) break;
    candidates.sort((a, b) => b.value - a.value);
    const seen = new Set();
    beam = [];
    for (const candidate of candidates) {
      const key = candidate.state.board.map((row) => row.join(',')).join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      beam.push(candidate);
      if (beam.length >= beamWidth) break;
    }
  }

  const keys = [];
  for (let node = winner; node && node.parent; node = node.parent) keys.unshift(DIR_TO_KEY[node.dir]);
  return {
    won: Boolean(winner),
    status: winner ? winner.state.status : 'over',
    keys,
    board: winner ? winner.state.board : null,
    score: winner ? winner.state.score : 0,
  };
}

test('AC-1 合并出 2048 时给出成功提示并允许继续游戏', async () => {
  // 逻辑层：合出 2048 后仍处于可继续游戏的状态
  const winState = stateOf([
    [1024, 1024, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  const won = move(winState, 'left', () => 0);
  assert.equal(won.won, true);
  assert.equal(won.score, 2048);
  assert.ok(maxTile(won.board) >= WINNING_TILE);
  assert.equal(won.status, 'playing', '合出 2048 后应能继续游戏');
  const continued = move(won, 'right', () => 0);
  assert.notEqual(continued, won, '合出 2048 后仍可继续移动');
  assert.equal(continued.won, true);

  // 页面层：规划一条能合出 2048 的按键序列，在页面上回放
  const seed = 20240626;
  const plan = planWinningKeys(seed);
  assert.equal(plan.won, true, '规划阶段应能合出 2048');
  assert.equal(plan.status, 'playing', '规划出的 2048 对局应仍可继续');

  await withPage(
    async ({ document }) => {
      for (const key of plan.keys) document.pressKey(key);

      assert.ok(visibleBoard(document).includes(2048), '页面上应出现 2048 方块');
      const statusText = document.getElementById('game-status').textContent;
      assert.ok(statusText.includes('2048'), `应给出合出 2048 的提示，实际：${statusText}`);
      assert.ok(!statusText.includes('游戏结束'), `合出 2048 时不应直接判定结束，实际：${statusText}`);
      assert.equal(document.getElementById('score').textContent, String(plan.score));

      // 仍然可以继续游戏
      const before = boardCells(document);
      let movedAfterWin = false;
      for (const key of ['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp']) {
        document.pressKey(key);
        if (boardCells(document) !== before) {
          movedAfterWin = true;
          break;
        }
      }
      assert.ok(movedAfterWin, '合出 2048 后继续按方向键仍应能移动');
    },
    { seed },
  );
});

/* ------------------------------------------------------------------ */
/* AC-2                                                                */
/* ------------------------------------------------------------------ */

test('AC-2 棋盘满且无法合并时进入结束状态，之后不再响应移动', () => {
  const fullNoMerge = stateOf([
    [2, 4, 2, 4],
    [4, 2, 4, 2],
    [2, 4, 2, 4],
    [4, 2, 4, 2],
  ]).board;
  assert.equal(hasMoves(fullNoMerge), false);

  const fullWithMerge = stateOf([
    [2, 4, 2, 4],
    [4, 2, 4, 2],
    [2, 4, 2, 8],
    [4, 2, 4, 8],
  ]).board;
  assert.equal(hasMoves(fullWithMerge), true, '相邻同值仍可合并时不应结束');

  // 有空格时游戏继续
  const withEmpty = stateOf([
    [2, 4, 2, 4],
    [4, 2, 4, 2],
    [2, 4, 2, 4],
    [4, 2, 4, 0],
  ]).board;
  assert.equal(hasMoves(withEmpty), true);

  // 最后一次有效移动把棋盘填满且无合并机会 → 结束
  // 左移后首行 [2,2,2,4] 合并为 [4,2,4,0]，得分 +4；新方块 2 落在唯一空格 (0,3) 并填满棋盘
  const beforeOver = stateOf(
    [
      [2, 2, 2, 4],
      [2, 4, 2, 4],
      [4, 2, 4, 2],
      [2, 4, 2, 8],
    ],
    { score: 0 },
  );
  const over = move(beforeOver, 'left', () => 0);
  assert.deepEqual(over.board, [
    [4, 2, 4, 2],
    [2, 4, 2, 4],
    [4, 2, 4, 2],
    [2, 4, 2, 8],
  ]);
  assert.equal(over.status, 'over');
  assert.equal(hasMoves(over.board), false);
  assert.equal(over.score, 4);

  // 结束后任意方向都返回同一 state
  for (const direction of ['up', 'down', 'left', 'right']) {
    assert.equal(move(over, direction, () => 0), over, `结束后不应再响应 ${direction}`);
  }
});

test('AC-2 页面：游戏结束后给出明确提示，且不再响应移动操作', async () => {
  await withPage(async ({ document, posts }) => {
    document.getElementById('nickname').value = '结束用户';
    const steps = playToGameOver(document);
    assert.ok(steps > 0);

    const statusText = document.getElementById('game-status').textContent;
    assert.ok(statusText.includes('游戏结束'), `应给出明确的结束提示，实际：${statusText}`);

    const boardAfterOver = boardCells(document);
    const scoreAfterOver = document.getElementById('score').textContent;
    await waitFor(() => posts().length === 1, { message: '结束时只应自动提交一次' });

    for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
      document.pressKey(key);
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(boardCells(document), boardAfterOver, '结束后棋盘不应再变化');
    assert.equal(document.getElementById('score').textContent, scoreAfterOver, '结束后得分不应再变化');
    assert.equal(posts().length, 1, '结束后不应产生额外提交');
  });
});

/* ------------------------------------------------------------------ */
/* AC-3                                                                */
/* ------------------------------------------------------------------ */

test('AC-3 结束时自动提交昵称与得分，成功后反馈“成绩已记录”且只产生一条记录', async () => {
  await withPage(async ({ document, posts, baseUrl }) => {
    document.getElementById('nickname').value = '自动提交用户';

    playToGameOver(document);
    const score = Number(document.getElementById('score').textContent);

    // 没有任何点击操作，应自动提交
    await waitFor(() => posts().length === 1, { message: '游戏结束后应自动提交得分' });
    const body = posts()[0].body;
    assert.equal(body.nickname, '自动提交用户');
    assert.equal(body.score, score);
    assert.equal(typeof body.gameId, 'string');
    assert.ok(body.gameId.length > 0, '应带上标识本局的 id');

    await waitFor(() => document.getElementById('submit-status').textContent === '成绩已记录', {
      message: '提交成功后应显示“成绩已记录”',
    });
    assert.equal(document.getElementById('submit-area').hidden, false);
    assert.equal(document.getElementById('submit-retry').hidden, true);

    // 后端只留下一条本局记录
    const records = await listFromServer(baseUrl);
    assert.equal(records.length, 1);
    assert.equal(records[0].nickname, '自动提交用户');
    assert.equal(records[0].score, score);

    // 再按方向键、再等待也不会产生第二条记录
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) document.pressKey(key);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(posts().length, 1, '同一局只应产生一条记录');
    assert.equal((await listFromServer(baseUrl)).length, 1);
  });
});

/* ------------------------------------------------------------------ */
/* AC-4                                                                */
/* ------------------------------------------------------------------ */

test('AC-4 排行榜展示全部记录，按分数从高到低排列，同分记录不丢失', async () => {
  const seeded = [
    { id: 'r1', gameId: 'g1', nickname: '甲', score: 128, createdAt: '2024-05-01T10:00:00.000Z' },
    { id: 'r2', gameId: 'g2', nickname: '乙', score: 512, createdAt: '2024-05-01T10:00:01.000Z' },
    { id: 'r3', gameId: 'g3', nickname: '丙', score: 512, createdAt: '2024-05-01T10:00:02.000Z' },
    { id: 'r4', gameId: 'g4', nickname: '丁', score: 1024, createdAt: '2024-05-01T10:00:03.000Z' },
    { id: 'r5', gameId: 'g5', nickname: '戊', score: 512, createdAt: '2024-05-01T10:00:04.000Z' },
    { id: 'r6', gameId: 'g6', nickname: '己', score: 0, createdAt: '2024-05-01T10:00:05.000Z' },
  ];

  await withPage(
    async ({ document, baseUrl }) => {
      // 接口层：6 条记录全部返回，分数降序，同分（512）三条都在
      const apiScores = await listFromServer(baseUrl);
      assert.equal(apiScores.length, 6);
      const apiPairs = apiScores.map((record) => [record.nickname, record.score]);
      assert.deepEqual(
        apiPairs.map(([, score]) => score),
        [1024, 512, 512, 512, 128, 0],
      );
      assert.deepEqual(
        apiPairs.map(([name]) => name).sort(),
        seeded.map((record) => record.nickname).sort(),
        '所有记录都应保留',
      );

      // 页面层：排行榜按同样顺序展示每条记录的昵称与分数
      await waitFor(() => document.getElementById('leaderboard').children.length === 6, {
        message: '排行榜应展示全部 6 条记录（同分不能丢）',
      });
      const items = document.getElementById('leaderboard').children;
      const rows = items.map((item) => {
        const spans = item.children;
        assert.equal(spans.length, 3, '每条应包含名次、昵称、分数');
        return { rank: spans[0].textContent, nickname: spans[1].textContent, score: spans[2].textContent };
      });
      assert.deepEqual(
        rows.map((row) => row.nickname),
        ['丁', '乙', '丙', '戊', '甲', '己'],
      );
      assert.deepEqual(
        rows.map((row) => row.score),
        ['1024', '512', '512', '512', '128', '0'],
      );
      assert.deepEqual(
        rows.map((row) => row.rank),
        ['1', '2', '3', '4', '5', '6'],
      );

      // 新提交两条同分记录，两条都应出现在排行榜
      await submitScore({ gameId: 'g7', nickname: '庚', score: 128, endpoint: `${baseUrl}/api/scores` });
      await submitScore({ gameId: 'g8', nickname: '辛', score: 128, endpoint: `${baseUrl}/api/scores` });
      const after = await listFromServer(baseUrl);
      assert.equal(after.length, 8);
      assert.equal(after.filter((record) => record.score === 128).length, 3, '同分记录应全部保留');

      document.getElementById('refresh-leaderboard').dispatch('click');
      await waitFor(() => document.getElementById('leaderboard').children.length === 8, {
        message: '刷新后应展示新增的同分记录',
      });
      const refreshedScores = document
        .getElementById('leaderboard')
        .children.map((item) => Number(item.children[2].textContent));
      assert.deepEqual(refreshedScores, [...refreshedScores].sort((a, b) => b - a), '应保持降序');
    },
    { records: seeded },
  );
});

/* ------------------------------------------------------------------ */
/* AC-5                                                                */
/* ------------------------------------------------------------------ */

test('AC-5 排行榜来自持久化存储：刷新页面、重新打开后成绩仍在，新局成绩可见', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acc-2048-persist-'));
  const existing = [
    { id: 'old-1', gameId: 'old-g1', nickname: '老玩家', score: 2048, createdAt: '2024-04-01T08:00:00.000Z' },
  ];

  try {
    // 第一次打开页面：先看到历史成绩，再打完一局
    await withPage(
      async ({ document, openPage, baseUrl }) => {
        await waitFor(() => document.getElementById('leaderboard').children.length === 1, {
          message: '打开页面后应看到已有的历史成绩',
        });
        assert.equal(
          textOf(document.getElementById('leaderboard').children[0]).includes('老玩家'),
          true,
        );

        document.getElementById('nickname').value = '本局玩家';
        playToGameOver(document);
        const score = Number(document.getElementById('score').textContent);
        await waitFor(() => document.getElementById('submit-status').textContent === '成绩已记录', {
          message: '新一局结束后应自动提交成功',
        });
        await waitFor(() => document.getElementById('leaderboard').children.length === 2, {
          message: '新成绩应出现在排行榜中',
        });
        const items = document.getElementById('leaderboard').children;
        const pairs = items.map((item) => [textOf(item.children[1]), textOf(item.children[2])]);
        assert.ok(
          pairs.some(([name, value]) => name === '本局玩家' && value === String(score)),
          `新成绩应可见：${JSON.stringify(pairs)}`,
        );
        assert.ok(pairs.some(([name]) => name === '老玩家'), '历史成绩应保留');

        // 刷新页面（重新加载页面模块，相当于同一服务下 F5）
        const document2 = await openPage();
        await waitFor(() => document2.getElementById('leaderboard').children.length === 2, {
          message: '刷新页面后之前记录的成绩依然可见',
        });
        const pairs2 = document2
          .getElementById('leaderboard')
          .children.map((item) => [textOf(item.children[1]), textOf(item.children[2])]);
        assert.ok(pairs2.some(([name]) => name === '本局玩家'));
        assert.ok(pairs2.some(([name]) => name === '老玩家'));

        // 数据确实写在后端持久化文件里
        const stored = JSON.parse(await readFile(join(dir, 'scores.json'), 'utf8'));
        assert.equal(stored.scores.length, 2);
      },
      { records: existing, existingDir: dir, seed: 987654321 },
    );

    // 重新打开（重启服务，同一数据文件）：成绩依然存在并可见
    await withPage(
      async ({ document }) => {
        await waitFor(() => document.getElementById('leaderboard').children.length === 2, {
          message: '重启服务后排行榜数据应依然存在',
        });
        const pairs = document
          .getElementById('leaderboard')
          .children.map((item) => [textOf(item.children[1]), textOf(item.children[2])]);
        assert.ok(pairs.some(([name, value]) => name === '老玩家' && value === '2048'));
        assert.ok(pairs.some(([name]) => name === '本局玩家'));
      },
      { existingDir: dir },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ */
/* AC-6                                                                */
/* ------------------------------------------------------------------ */

test('AC-6 提交失败时提示并允许重试，且不影响继续游戏', async () => {
  let failuresLeft = 1;
  await withPage(
    async ({ document, posts, baseUrl }) => {
      document.getElementById('nickname').value = '断网用户';
      playToGameOver(document);
      const firstScore = Number(document.getElementById('score').textContent);

      await waitFor(() => document.getElementById('submit-status').textContent.includes('提交失败'), {
        message: '提交失败时页面应给出失败提示',
      });
      assert.equal(posts().length, 1);
      const retry = document.getElementById('submit-retry');
      assert.equal(document.getElementById('submit-area').hidden, false);
      assert.equal(retry.hidden, false, '失败后应提供重试入口');
      assert.equal(retry.disabled, false);
      assert.equal((await listFromServer(baseUrl)).length, 0, '失败时后端不应有记录');

      // 重试成功，且只产生一条记录
      retry.dispatch('click');
      await waitFor(() => document.getElementById('submit-status').textContent === '成绩已记录', {
        message: '重试后应提交成功',
      });
      assert.equal(posts().length, 2);
      assert.equal(posts()[1].body.score, firstScore);
      const records = await listFromServer(baseUrl);
      assert.equal(records.length, 1);
      assert.equal(records[0].score, firstScore);
      await waitFor(() => document.getElementById('leaderboard').children.length === 1);

      // 不影响继续游戏：开新一局并正常游玩、结束时再次自动提交
      document.getElementById('new-game').dispatch('click');
      assert.equal(document.getElementById('score').textContent, '0');
      assert.equal(visibleBoard(document).filter((value) => value > 0).length, 2, '新局应重新生成两个方块');
      assert.equal(document.getElementById('submit-area').hidden, true);

      playToGameOver(document);
      await waitFor(() => posts().length === 3, { message: '新一局结束后应再次自动提交' });
      await waitFor(() => document.getElementById('submit-status').textContent === '成绩已记录');
      assert.equal((await listFromServer(baseUrl)).length, 2);
    },
    { fetchHook: (request) => {
        if (request.method === 'POST' && failuresLeft > 0) {
          failuresLeft -= 1;
          throw new TypeError('Failed to fetch');
        }
        return undefined;
      } },
  );
});

test('AC-6 昵称为空或全空白时不发起提交并提示填写昵称', async () => {
  await withPage(async ({ document, posts, baseUrl }) => {
    document.getElementById('nickname').value = '   ';
    playToGameOver(document);

    await waitFor(() => document.getElementById('submit-status').textContent.includes('昵称'), {
      message: '昵称为空时应提示用户填写昵称',
    });
    assert.equal(posts().length, 0, '昵称为空时不应发起提交');
    assert.equal((await listFromServer(baseUrl)).length, 0);
    const retry = document.getElementById('submit-retry');
    assert.equal(document.getElementById('submit-area').hidden, false);
    assert.equal(retry.hidden, false, '应保留提交入口，让用户补填后可提交');

    // 完全不填昵称，直接再点一次也不会提交
    retry.dispatch('click');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(posts().length, 0, '昵称为空时点击提交也不应发起请求');

    // 补填昵称后可以提交，且只有一条记录
    document.getElementById('nickname').value = '补填用户';
    retry.dispatch('click');
    await waitFor(() => document.getElementById('submit-status').textContent === '成绩已记录');
    assert.equal(posts().length, 1);
    const records = await listFromServer(baseUrl);
    assert.equal(records.length, 1);
    assert.equal(records[0].nickname, '补填用户');
    await waitFor(() => document.getElementById('leaderboard').children.length === 1);
  });
});

test('AC-6 得分为 0 的结束对局同样会被记录并出现在排行榜中', async () => {
  // 提交状态机：0 分也会发起提交
  const calls = [];
  const flow = createSubmitFlow({
    submitScore: async (payload) => {
      calls.push(payload);
      return { id: 'r0', ...payload };
    },
  });
  const state = await flow.submitResult({ roundId: 'round-zero', nickname: '零分用户', score: 0 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].score, 0);
  assert.equal(state.phase, 'success');
  assert.equal(state.message, '成绩已记录');

  // 接口层：0 分能被保存
  const dir = await mkdtemp(join(tmpdir(), 'acc-2048-zero-'));
  const server = await startServer({ port: 0, scoresFile: join(dir, 'scores.json') });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const record = await submitScore({
      gameId: 'round-zero',
      nickname: '零分用户',
      score: 0,
      endpoint: `${baseUrl}/api/scores`,
    });
    assert.equal(record.score, 0);
    const scores = await fetchScores({ endpoint: `${baseUrl}/api/scores` });
    assert.equal(scores.length, 1);
    assert.equal(scores[0].score, 0);
    assert.equal(scores[0].nickname, '零分用户');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }

  // 页面层：0 分记录在排行榜中可见（与高分记录一起按分数降序展示）
  await withPage(
    async ({ document }) => {
      await waitFor(() => document.getElementById('leaderboard').children.length === 2, {
        message: '0 分记录也应出现在排行榜中',
      });
      const pairs = document
        .getElementById('leaderboard')
        .children.map((item) => [textOf(item.children[1]), textOf(item.children[2])]);
      assert.deepEqual(pairs, [
        ['高分用户', '256'],
        ['零分用户', '0'],
      ]);
    },
    {
      records: [
        { id: 'z1', gameId: 'gz', nickname: '零分用户', score: 0, createdAt: '2024-06-01T00:00:01.000Z' },
        { id: 'z2', gameId: 'gz2', nickname: '高分用户', score: 256, createdAt: '2024-06-01T00:00:02.000Z' },
      ],
    },
  );
});
