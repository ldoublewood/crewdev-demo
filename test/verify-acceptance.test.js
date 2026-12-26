// 独立验收测试：按验收标准 AC-1 ~ AC-6 逐条验证。
// 期望值均自行推算（不照抄已有用例）；逻辑层直接调用 src 模块，页面层用仓库的极简 DOM 替身
// 加载 public/app.js 并对接真实后端服务，覆盖边界情况。
// 运行：node --test test/verify-acceptance.test.js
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
  emptyBoard,
  hasMoves,
  maxTile,
  move,
} from '../src/game.js';
import { createSubmitFlow } from '../src/submit-flow.js';
import { startServer } from '../src/server.js';
import { FakeElement, createFakeDocument, textOf, waitFor } from './helpers/fake-dom.js';

const DIR_TO_KEY = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };
const ZERO_BOARD_ROWS = [
  [0, 0, 0, 0],
  [0, 0, 0, 0],
  [0, 0, 0, 0],
  [0, 0, 0, 0],
];

let pageSeq = 0;

/* ------------------------------------------------------------------ */
/* 测试辅助                                                            */
/* ------------------------------------------------------------------ */

// 确定性伪随机数发生器（可快照/恢复，便于在页面里复现规划好的对局）
function makePrng(seed) {
  let state = seed >>> 0;
  function next() {
    state = (state + 0x9e3779b9) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 16), 0x21f0aaad);
    t = Math.imul(t ^ (t >>> 15), 0x735a2d97);
    return ((t ^ (t >>> 15)) >>> 0) / 4294967296;
  }
  return {
    next,
    snapshot: () => state,
    restore: (value) => {
      state = value >>> 0;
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

// 页面上可见的格子数字（按行展开成 16 个数字）
function visibleCells(document) {
  return document
    .getElementById('board')
    .children.map((cell) => {
      const text = textOf(cell).trim();
      return text === '' ? 0 : Number(text);
    });
}

// 页面上一直按方向键直到出现“游戏结束”：偏向 ↓/← 的确定性按键序列，避免固定循环陷入永不填满的局面
function playToGameOver(document, { seed = 0x5eed, maxSteps = 8000, bias = 0.7 } = {}) {
  const picker = makePrng(seed);
  const preferred = ['ArrowDown', 'ArrowLeft', 'ArrowLeft', 'ArrowDown', 'ArrowRight'];
  const all = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
  for (let step = 0; step < maxSteps; step += 1) {
    const key =
      picker.next() < bias
        ? preferred[step % preferred.length]
        : all[Math.floor(picker.next() * all.length)];
    document.pressKey(key);
    if (document.getElementById('game-status').textContent.includes('游戏结束')) return step + 1;
  }
  throw new Error(`按确定性按键序列操作 ${maxSteps} 步后仍未结束对局`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function leaderboardRows(document) {
  return document
    .getElementById('leaderboard')
    .children.map((item) => ({
      rank: textOf(item.children[0]),
      nickname: textOf(item.children[1]),
      score: Number(textOf(item.children[2])),
    }));
}

// 启动真实后端 + 加载一份全新的页面模块
async function withGamePage(run, options = {}) {
  const {
    records = null,
    scoresFile: givenScoresFile = null,
    fetchHook = null,
    randomSource = null,
  } = options;

  const dir = givenScoresFile ? null : await mkdtemp(join(tmpdir(), 'verify-2048-'));
  const scoresFile = givenScoresFile ?? join(dir, 'scores.json');
  if (records) await writeFile(scoresFile, JSON.stringify({ scores: records }), 'utf8');

  const server = await startServer({ port: 0, scoresFile });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const saved = {
    fetch: globalThis.fetch,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    random: Math.random,
  };

  const requests = [];
  let randomCalls = 0;
  if (randomSource) {
    Math.random = () => {
      randomCalls += 1;
      return randomSource();
    };
  }

  globalThis.fetch = async (url, init = {}) => {
    const absolute = typeof url === 'string' && url.startsWith('/') ? `${baseUrl}${url}` : url;
    const method = (init.method ?? 'GET').toUpperCase();
    const request = {
      method,
      url: absolute,
      body: init.body ? JSON.parse(init.body) : null,
    };
    requests.push(request);
    if (fetchHook) {
      const hooked = await fetchHook(request, () => saved.fetch(absolute, init));
      if (hooked !== undefined) return hooked;
    }
    return saved.fetch(absolute, init);
  };

  const openPage = async () => {
    const document = createFakeDocument();
    globalThis.document = document;
    globalThis.HTMLElement = FakeElement;
    pageSeq += 1;
    await import(`../public/app.js?verify=${pageSeq}`);
    return document;
  };

  const context = {
    baseUrl,
    dir,
    scoresFile,
    requests,
    posts: () => requests.filter((request) => request.method === 'POST'),
    listScores: async () => {
      const response = await saved.fetch(`${baseUrl}/api/scores`, { headers: { Accept: 'application/json' } });
      assert.equal(response.status, 200, 'GET /api/scores 应返回 200');
      return (await response.json()).scores;
    },
    randomCalls: () => randomCalls,
  };

  try {
    context.document = await openPage();
    context.openPage = openPage;
    await run(context);
  } finally {
    globalThis.fetch = saved.fetch;
    globalThis.document = saved.document;
    globalThis.HTMLElement = saved.HTMLElement;
    Math.random = saved.random;
    await new Promise((resolve) => server.close(resolve));
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

// 用一个确定性的伪随机发生器驱动页面
function prngSource(seed) {
  const prng = makePrng(seed);
  return prng.next;
}

/* ------------------------------------------------------------------ */
/* AC-1                                                                */
/* ------------------------------------------------------------------ */

test('AC-1 逻辑：开局为 4x4、四向合并顺序与得分累加规则', () => {
  const opening = createGame(makePrng(0x51ed).next);
  assert.equal(opening.board.length, SIZE);
  assert.equal(SIZE, 4, '棋盘应为 4x4');
  assert.ok(opening.board.every((row) => row.length === SIZE));
  const openingTiles = opening.board.flat().filter((value) => value !== 0);
  assert.equal(openingTiles.length, 2, '开局应有两个方块');
  assert.ok(openingTiles.every((value) => value === 2 || value === 4), '初始方块只能是 2 或 4');
  assert.equal(opening.score, 0);
  assert.equal(opening.status, 'playing');
  assert.equal(WINNING_TILE, 2048);

  // 单行向左：每块一局只合并一次，靠近移动方向的先合并
  const leftCases = [
    { line: [2, 2, 2, 2], expected: [4, 4, 0, 0], gain: 8 },
    { line: [2, 2, 4, 4], expected: [4, 8, 0, 0], gain: 12 },
    { line: [4, 4, 2, 2], expected: [8, 4, 0, 0], gain: 12 },
    { line: [0, 2, 0, 2], expected: [4, 0, 0, 0], gain: 4 },
    { line: [8, 0, 8, 16], expected: [16, 16, 0, 0], gain: 16 },
    { line: [2, 4, 2, 4], expected: [2, 4, 2, 4], gain: 0 },
    { line: [0, 0, 0, 0], expected: [0, 0, 0, 0], gain: 0 },
  ];
  for (const { line, expected, gain } of leftCases) {
    const board = [line, ...ZERO_BOARD_ROWS.slice(1)];
    const result = applyMove(board, 'left');
    assert.deepEqual(result.board[0], expected, `向左合并 ${JSON.stringify(line)}`);
    for (let row = 1; row < SIZE; row += 1) {
      assert.deepEqual(result.board[row], [0, 0, 0, 0], '其它行不应受影响');
    }
    assert.equal(result.gained, gain, `合并得分 ${JSON.stringify(line)}`);
  }

  // 同一棋盘按移动方向得到不同结果
  const spread = [
    [2, 0, 2, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [4, 0, 4, 0],
  ];
  assert.deepEqual(applyMove(spread, 'left').board, [
    [4, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [8, 0, 0, 0],
  ]);
  assert.equal(applyMove(spread, 'left').gained, 12);
  assert.deepEqual(applyMove(spread, 'right').board, [
    [0, 0, 0, 4],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 8],
  ]);
  assert.deepEqual(applyMove(spread, 'up').board, [
    [2, 0, 2, 0],
    [4, 0, 4, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  assert.equal(applyMove(spread, 'up').gained, 0);
  assert.deepEqual(applyMove(spread, 'down').board, [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [2, 0, 2, 0],
    [4, 0, 4, 0],
  ]);

  // 纵向合并：列方向同样靠近移动方向的先合并
  const column = [
    [2, 0, 0, 0],
    [2, 0, 0, 0],
    [4, 0, 0, 0],
    [4, 0, 0, 0],
  ];
  const upColumn = applyMove(column, 'up');
  assert.deepEqual(upColumn.board.map((row) => row[0]), [4, 8, 0, 0]);
  assert.equal(upColumn.gained, 12);
  const downColumn = applyMove(column, 'down');
  assert.deepEqual(downColumn.board.map((row) => row[0]), [0, 0, 4, 8]);
  assert.equal(downColumn.gained, 12);
});

test('AC-1 逻辑：有效移动才生成新方块并累加得分，无效移动保持原状态', () => {
  // 有合并的移动：合并所得加到得分，且只多出一个新方块
  const start = stateOf([
    [2, 2, 4, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  const first = move(start, 'left', () => 0);
  assert.notEqual(first, start);
  assert.equal(first.score, 4, '两个 2 合并应得 4 分');
  assert.deepEqual(first.board[0], [4, 4, 2, 0], '合并结果 + 落在首个空格的新方块 2');
  assert.equal(first.board.flat().filter((v) => v !== 0).length, 3);
  assert.equal(first.moves, 1);

  const second = move(first, 'left', () => 0);
  assert.equal(second.score, 12, '4 与 4 合并应再得 8 分，累计 12');
  assert.deepEqual(second.board[0], [8, 2, 2, 0]);

  const third = move(second, 'left', () => 0);
  assert.equal(third.score, 16, '2 与 2 合并应再得 4 分，累计 16');
  assert.deepEqual(third.board[0], [8, 4, 2, 0]);

  // 无合并但有效的滑动也生成一个新方块，得分不变
  const slideOnly = stateOf([
    [2, 4, 8, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  const slid = move(slideOnly, 'right', () => 0);
  assert.notEqual(slid, slideOnly);
  assert.equal(slid.score, 0, '没有合并时得分不变');
  assert.deepEqual(slid.board[0], [2, 2, 4, 8], '原 3 块右移后保持顺序，新方块 2 落在 (0,0)');
  assert.equal(slid.board.flat().filter((v) => v !== 0).length, 4);

  // 无效移动：不生成新方块、不加分，原样返回
  const stuck = stateOf([
    [2, 4, 8, 16],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  const unchanged = move(stuck, 'left', () => 0);
  assert.equal(unchanged, stuck, '无效移动应原样返回传入的 state');
  assert.equal(unchanged.score, 0);
  assert.equal(unchanged.board.flat().filter((v) => v !== 0).length, 4, '无效移动不应生成新方块');
});

test('AC-1 逻辑：合并出 2048 标记胜利且仍可继续游戏', () => {
  const beforeWin = stateOf(
    [
      [1024, 1024, 0, 0],
      [2, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ],
    { score: 900, won: false },
  );
  const won = move(beforeWin, 'left', () => 0);
  assert.equal(won.won, true, '合并出 2048 应标记胜利');
  assert.equal(maxTile(won.board), 2048);
  assert.equal(won.score, 900 + 2048, '合并所得 2048 应累加到当前得分');
  assert.equal(won.status, 'playing', '合出 2048 后仍应可以继续游戏');

  // 继续移动仍然生效，胜利标记保留
  const continued = move(won, 'down', () => 0);
  assert.notEqual(continued, won, '合出 2048 后仍能继续移动');
  assert.equal(continued.won, true);
  assert.ok(continued.moves === won.moves + 1);
  assert.equal(maxTile(continued.board), 2048);
});

test('AC-1 页面：方向键驱动合并、新方块与得分变化（逐帧核对）', async () => {
  // 随机数恒为 0：新方块恒为 2，且总是落在按行扫描的第一个空格，整局可以手工推算
  const randomQueue = Array(200).fill(0);
  let cursor = 0;
  await withGamePage(
    async ({ document }) => {
      assert.equal(document.getElementById('board').children.length, 16, '页面棋盘应为 4x4');
      assert.equal(document.getElementById('score').textContent, '0');
      assert.deepEqual(visibleCells(document), [2, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

      // → ：两个 2 合并成 4 靠右，得分 +4，新方块 2 落在 (0,0)
      document.pressKey('ArrowRight');
      assert.deepEqual(visibleCells(document), [2, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
      assert.equal(document.getElementById('score').textContent, '4');

      // ↓ ：4 与 2 各自落到底行，无合并，得分不变，新方块落在 (0,0)
      document.pressKey('ArrowDown');
      assert.deepEqual(visibleCells(document), [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 4]);
      assert.equal(document.getElementById('score').textContent, '4');

      // ← ：底行的 [2,0,0,4] 靠左变成 [2,4,0,0]，无合并；新方块落在 (0,1)
      document.pressKey('ArrowLeft');
      assert.deepEqual(visibleCells(document), [2, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 4, 0, 0]);
      assert.equal(document.getElementById('score').textContent, '4');

      // ↑ ：第 0 列的 2 与 2 合并成 4（得分 +4），第 1 列的 2 和 4 上移后填在下方，新方块落在 (0,2)
      document.pressKey('ArrowUp');
      assert.deepEqual(visibleCells(document), [4, 2, 2, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
      assert.equal(document.getElementById('score').textContent, '8');

      // → ：第一行的 2 与 2 合并成 4（得分 +4），第 4 列的 4 靠右，新方块落在 (0,0)
      document.pressKey('ArrowRight');
      assert.deepEqual(visibleCells(document), [2, 0, 4, 4, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0]);
      assert.equal(document.getElementById('score').textContent, '12');
      assert.equal(document.getElementById('game-status').textContent, '', '对局进行中不应出现结束提示');
    },
    {
      randomSource: () => {
        const value = randomQueue[cursor];
        cursor += 1;
        assert.ok(cursor <= randomQueue.length, '随机数不应被过度消耗');
        return value;
      },
    },
  );
});

test('AC-1 页面：合并出 2048 时给出成功提示并允许继续游戏', async () => {
  const seed = 0x2f6c1;
  const plan = planWin2048(seed);
  assert.equal(plan.won, true, '规划阶段应能找到合并出 2048 的按键序列');
  assert.equal(plan.status, 'playing', '规划出的 2048 对局仍应可继续');

  await withGamePage(
    async ({ document }) => {
      for (const key of plan.keys) document.pressKey(key);

      assert.ok(visibleCells(document).includes(2048), '页面上应出现 2048 方块');
      const status = document.getElementById('game-status').textContent;
      assert.ok(status.includes('2048'), `合出 2048 时应给出成功提示，实际：${status}`);
      assert.ok(!status.includes('游戏结束'), `合出 2048 时不应直接结束，实际：${status}`);
      assert.equal(Number(document.getElementById('score').textContent), plan.score);

      // 仍然可以继续游戏：至少有一个方向能改变棋盘
      const before = visibleCells(document).join(',');
      let movedAfterWin = false;
      for (const key of ['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp']) {
        document.pressKey(key);
        if (visibleCells(document).join(',') !== before) {
          movedAfterWin = true;
          break;
        }
      }
      assert.ok(movedAfterWin, '合出 2048 后继续按方向键仍应能移动方块');
    },
    { randomSource: prngSource(seed) },
  );
});

// 评价函数：空格越多越好、相邻越平滑越好、行/列越单调越好
function boardScore(board) {
  let empties = 0;
  let smooth = 0;
  let monotonic = 0;
  for (let row = 0; row < SIZE; row += 1) {
    for (let col = 0; col < SIZE; col += 1) {
      const value = board[row][col];
      if (value === 0) {
        empties += 1;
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
    let up = 0;
    let down = 0;
    for (let col = 0; col < SIZE - 1; col += 1) {
      if (board[row][col] > board[row][col + 1]) down += 1;
      else if (board[row][col] < board[row][col + 1]) up += 1;
    }
    monotonic -= Math.min(up, down);
  }
  for (let col = 0; col < SIZE; col += 1) {
    let up = 0;
    let down = 0;
    for (let row = 0; row < SIZE - 1; row += 1) {
      if (board[row][col] > board[row + 1][col]) down += 1;
      else if (board[row][col] < board[row + 1][col]) up += 1;
    }
    monotonic -= Math.min(up, down);
  }
  return empties * 3 + smooth * 0.15 + monotonic;
}

// 在确定性随机序列下用 beam search 规划一条能合出 2048 的按键序列
function planWin2048(seed, { beam = 16, maxSteps = 3000 } = {}) {
  const prng = makePrng(seed);
  const root = { state: createGame(() => prng.next()), rng: prng.snapshot(), prev: null, dir: null };
  let layer = [root];
  let win = null;

  for (let step = 0; step < maxSteps && !win; step += 1) {
    const candidates = [];
    for (const node of layer) {
      for (const dir of ['left', 'up', 'right', 'down']) {
        prng.restore(node.rng);
        const next = move(node.state, dir, () => prng.next());
        if (next === node.state) continue;
        const child = { state: next, rng: prng.snapshot(), prev: node, dir };
        if (next.won) {
          win = child;
          break;
        }
        if (next.status === 'playing') {
          child.value = boardScore(next.board);
          candidates.push(child);
        }
      }
      if (win) break;
    }
    if (win || candidates.length === 0) break;
    candidates.sort((a, b) => b.value - a.value);
    const seen = new Set();
    layer = [];
    for (const child of candidates) {
      const key = child.state.board.map((row) => row.join(',')).join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      layer.push(child);
      if (layer.length >= beam) break;
    }
  }

  const keys = [];
  for (let node = win; node && node.prev; node = node.prev) keys.unshift(DIR_TO_KEY[node.dir]);
  return {
    won: Boolean(win),
    status: win ? win.state.status : 'over',
    keys,
    score: win ? win.state.score : 0,
  };
}

test('AC-1 页面可直接由后端访问：首页元素与前端模块都能取到', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-2048-static-'));
  const server = await startServer({ port: 0, scoresFile: join(dir, 'scores.json') });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await fetch(`${baseUrl}/`);
    assert.equal(page.status, 200, 'GET / 应返回游戏页面');
    assert.match(page.headers.get('content-type') ?? '', /text\/html/);
    const html = await page.text();
    for (const id of ['board', 'score', 'nickname', 'leaderboard', 'new-game', 'submit-retry']) {
      assert.ok(html.includes(`id="${id}"`), `首页应包含元素 #${id}`);
    }
    assert.ok(html.includes('src="./app.js"'), '首页应加载 app.js 模块');

    // app.js 会相对自身导入 ../src/*.js，浏览器实际请求的是 /src/*.js
    for (const path of ['/app.js', '/styles.css', '/src/game.js', '/src/submit-flow.js', '/src/score-client.js']) {
      const response = await fetch(`${baseUrl}${path}`);
      assert.equal(response.status, 200, `${path} 应可访问`);
      assert.ok((await response.text()).length > 0, `${path} 内容不应为空`);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ */
/* AC-2                                                                */
/* ------------------------------------------------------------------ */

test('AC-2 逻辑：只有棋盘填满且任意方向都无法合并时才结束', () => {
  const checkerboard = [
    [2, 4, 2, 4],
    [4, 2, 4, 2],
    [2, 4, 2, 4],
    [4, 2, 4, 2],
  ];
  assert.equal(hasMoves(checkerboard), false, '满盘且无相邻同值时应无可进行移动');

  const horizontalPair = [
    [2, 4, 2, 4],
    [4, 2, 4, 2],
    [2, 8, 8, 4],
    [4, 2, 4, 2],
  ];
  assert.equal(hasMoves(horizontalPair), true, '满盘但存在横向可合并对时不应结束');

  const verticalPair = [
    [2, 4, 2, 4],
    [4, 2, 4, 2],
    [2, 4, 2, 8],
    [4, 2, 4, 8],
  ];
  assert.equal(hasMoves(verticalPair), true, '满盘但存在纵向可合并对时不应结束');

  const oneEmpty = [
    [2, 4, 2, 4],
    [4, 2, 4, 2],
    [2, 4, 2, 4],
    [4, 2, 4, 0],
  ];
  assert.equal(hasMoves(oneEmpty), true, '还有空格时不应结束');

  // 最后一次有效移动把棋盘填满且无合并机会 → 进入结束状态
  const beforeOver = stateOf(
    [
      [2, 4, 2, 4],
      [4, 2, 4, 2],
      [0, 2, 4, 2],
      [4, 2, 4, 8],
    ],
    { score: 100 },
  );
  // 左移：第三行 [0,2,4,2] → [2,4,2,0]，新方块 4（随机数 0.95）落在唯一空格 (2,3)
  const over = move(beforeOver, 'left', () => 0.95);
  assert.deepEqual(over.board, checkerboardWithEight(), '左移 + 新方块 4 后棋盘应被填满');
  assert.equal(over.score, 100, '无合并时得分不变');
  assert.equal(hasMoves(over.board), false);
  assert.equal(over.status, 'over', '棋盘填满且无可合并时应进入结束状态');
  assert.equal(over.won, false);

  // 结束后任何方向都不再改变状态
  for (const direction of ['up', 'down', 'left', 'right']) {
    assert.equal(move(over, direction, () => 0.95), over, `结束后不应再响应 ${direction}`);
  }

  // 满盘但仍有可合并对时，移动后不结束：右移合并 8+8
  const stillPlayable = stateOf(horizontalPair);
  const merged = move(stillPlayable, 'right', () => 0);
  assert.notEqual(merged, stillPlayable);
  assert.equal(merged.status, 'playing', '仍有可合并对时移动后不应进入结束状态');
  assert.equal(merged.score, 16, '8 与 8 合并应得 16 分');
});

// 最终棋盘：4x4 填满且横纵都没有相邻同值
function checkerboardWithEight() {
  return [
    [2, 4, 2, 4],
    [4, 2, 4, 2],
    [2, 4, 2, 4],
    [4, 2, 4, 8],
  ];
}

test('AC-2 页面：结束时给出明确提示，之后不再响应方向键也不再重复提交', async () => {
  await withGamePage(
    async ({ document, posts }) => {
      document.getElementById('nickname').value = '结束验证者';
      const steps = playToGameOver(document);
      assert.ok(steps > 0);

      const statusText = document.getElementById('game-status').textContent;
      assert.ok(statusText.includes('游戏结束'), `应给出明确的结束提示，实际：${statusText}`);
      assert.ok(statusText.includes(String(document.getElementById('score').textContent)));

      const boardAfterOver = visibleCells(document).join(',');
      const scoreAfterOver = document.getElementById('score').textContent;
      await waitFor(() => posts().length === 1, { message: '结束时只应自动提交一次' });

      for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
        document.pressKey(key);
      }
      await sleep(40);
      assert.equal(visibleCells(document).join(','), boardAfterOver, '结束后棋盘不应再变化');
      assert.equal(document.getElementById('score').textContent, scoreAfterOver, '结束后得分不应再变化');
      assert.equal(posts().length, 1, '结束后不应再产生提交');
    },
    { randomSource: prngSource(0x1a2b3c) },
  );
});

/* ------------------------------------------------------------------ */
/* AC-3                                                                */
/* ------------------------------------------------------------------ */

test('AC-3 结束时自动提交昵称与得分，反馈“成绩已记录”，且本局只留一条记录', async () => {
  await withGamePage(
    async ({ document, posts, listScores }) => {
      document.getElementById('nickname').value = '  自动提交验证者  ';
      playToGameOver(document);
      const score = Number(document.getElementById('score').textContent);
      assert.ok(score > 0, '这一局应产生正向得分');

      // 没有任何点击操作，结束时立即自动发起提交
      await waitFor(() => posts().length === 1, { message: '游戏结束后应自动提交得分' });
      assert.equal(posts()[0].body.nickname, '自动提交验证者', '昵称应去除首尾空白后提交');
      assert.equal(posts()[0].body.score, score, '提交的应是本局最终得分');
      assert.equal(typeof posts()[0].body.gameId, 'string');
      assert.ok(posts()[0].body.gameId.length > 0);

      await waitFor(() => document.getElementById('submit-status').textContent === '成绩已记录', {
        message: '提交成功后应显示“成绩已记录”',
      });
      assert.equal(document.getElementById('submit-area').hidden, false);
      assert.equal(document.getElementById('submit-retry').hidden, true, '成功后不应再显示重试入口');

      const records = await listScores();
      assert.equal(records.length, 1, '本局只应产生一条记录');
      assert.equal(records[0].nickname, '自动提交验证者');
      assert.equal(records[0].score, score);

      // 结束后继续按键、等待都不会产生第二条记录
      for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) document.pressKey(key);
      await sleep(40);
      assert.equal(posts().length, 1, '同一局不应重复提交');
      assert.equal((await listScores()).length, 1, '后端仍只应有一条记录');
    },
    { randomSource: prngSource(0x7c40de) },
  );
});

test('AC-3 提交响应丢失后重试，本局仍只留一条记录', async () => {
  let dropped = 0;
  await withGamePage(
    async ({ document, posts, listScores }) => {
      document.getElementById('nickname').value = '弱网验证者';
      playToGameOver(document);
      const score = Number(document.getElementById('score').textContent);

      await waitFor(() => document.getElementById('submit-status').textContent.includes('提交失败'), {
        message: '响应丢失时应提示提交失败',
      });
      // 第一次请求其实已被后端保存，只是响应没回到页面
      const afterDropped = await listScores();
      assert.equal(afterDropped.length, 1, '第一次请求已写入后端');
      assert.equal(document.getElementById('submit-retry').hidden, false);

      document.getElementById('submit-retry').dispatch('click');
      await waitFor(() => document.getElementById('submit-status').textContent === '成绩已记录', {
        message: '重试应成功并给出成功反馈',
      });

      assert.equal(posts().length, 2);
      assert.equal(posts()[0].body.gameId, posts()[1].body.gameId, '重试应沿用本局标识');
      assert.equal(posts()[1].body.score, score);
      const records = await listScores();
      assert.equal(records.length, 1, '同一局重复提交不应产生第二条记录');
      assert.equal(records[0].score, score);
      assert.equal(records[0].nickname, '弱网验证者');
    },
    {
      randomSource: prngSource(0x2b2b2b),
      fetchHook: async (request, realFetch) => {
        if (request.method === 'POST' && dropped === 0) {
          dropped += 1;
          const response = await realFetch();
          assert.equal(response.status, 201, '第一次提交应被后端接受');
          throw new TypeError('Failed to fetch'); // 模拟响应丢失
        }
        return undefined;
      },
    },
  );
});

/* ------------------------------------------------------------------ */
/* AC-4                                                                */
/* ------------------------------------------------------------------ */

test('AC-4 排行榜展示全部成绩、按分数降序、同分记录不丢失', async () => {
  const seeded = [
    { id: 's1', gameId: 'g1', nickname: '丙', score: 512, createdAt: '2024-07-01T09:00:02.000Z' },
    { id: 's2', gameId: 'g2', nickname: '甲', score: 1024, createdAt: '2024-07-01T09:00:01.000Z' },
    { id: 's3', gameId: 'g3', nickname: '乙', score: 512, createdAt: '2024-07-01T09:00:00.000Z' },
    { id: 's4', gameId: 'g4', nickname: '丁', score: 4, createdAt: '2024-07-01T09:00:03.000Z' },
    { id: 's5', gameId: 'g5', nickname: '戊', score: 512, createdAt: '2024-07-01T09:00:04.000Z' },
  ];

  await withGamePage(
    async ({ document, listScores, openPage }) => {
      const apiScores = await listScores();
      assert.equal(apiScores.length, 5, '接口应返回全部 5 条记录');
      assert.deepEqual(
        apiScores.map((record) => record.score),
        [1024, 512, 512, 512, 4],
        '接口返回应按分数从高到低',
      );
      assert.deepEqual(
        apiScores.map((record) => record.nickname).sort(),
        ['丁', '丙', '乙', '甲', '戊'].sort(),
        '每条记录都应保留',
      );

      await waitFor(() => document.getElementById('leaderboard').children.length === 5, {
        message: '排行榜应展示全部 5 条记录（含 3 条同分）',
      });
      const rows = leaderboardRows(document);
      assert.deepEqual(rows.map((row) => row.score), [1024, 512, 512, 512, 4], '页面应降序展示');
      assert.equal(rows[0].nickname, '甲');
      assert.deepEqual(rows.map((row) => row.rank), ['1', '2', '3', '4', '5'], '名次应连续');
      assert.deepEqual(
        rows.slice(1, 4).map((row) => row.nickname).sort(),
        ['丙', '乙', '戊'].sort(),
        '三条同分记录都应展示',
      );

      // 再提交两条与已有成绩同分的新记录，刷新后都应出现在排行榜
      const post = async (gameId, nickname, score) => {
        const response = await fetch('/api/scores', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ gameId, nickname, score }),
        });
        assert.ok(response.ok, '提交同分记录应成功');
        return response.json();
      };
      await post('g6', '己', 512);
      await post('g7', '庚', 512);

      document.getElementById('refresh-leaderboard').dispatch('click');
      await waitFor(() => document.getElementById('leaderboard').children.length === 7, {
        message: '刷新后应展示新增的同分记录',
      });
      const refreshed = leaderboardRows(document);
      assert.deepEqual(
        refreshed.map((row) => row.score),
        [1024, 512, 512, 512, 512, 512, 4],
        '刷新后仍应按分数降序且不丢失任何同分记录',
      );
      assert.equal(refreshed.filter((row) => row.score === 512).length, 5);

      // 重新打开页面（相当于 F5）后顺序与条目数保持一致
      const document2 = await openPage();
      await waitFor(() => document2.getElementById('leaderboard').children.length === 7);
      assert.deepEqual(
        leaderboardRows(document2).map((row) => row.score),
        [1024, 512, 512, 512, 512, 512, 4],
      );
    },
    { records: seeded },
  );
});

/* ------------------------------------------------------------------ */
/* AC-5                                                                */
/* ------------------------------------------------------------------ */

test('AC-5 排行榜来自持久化存储：刷新、重开页面与重启服务后成绩仍在，新成绩可见', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-2048-store-'));
  const scoresFile = join(dir, 'scores.json');
  const seeded = [
    { id: 'old-1', gameId: 'old-g1', nickname: '历史玩家A', score: 4096, createdAt: '2024-03-01T08:00:00.000Z' },
    { id: 'old-2', gameId: 'old-g2', nickname: '历史玩家B', score: 4096, createdAt: '2024-03-01T08:00:01.000Z' },
  ];

  try {
    // 第一次打开：先看到历史成绩，打完一局后新成绩立即可见
    await withGamePage(
      async ({ document, openPage }) => {
        await waitFor(() => document.getElementById('leaderboard').children.length === 2, {
          message: '打开页面应看到历史成绩',
        });
        assert.deepEqual(leaderboardRows(document).map((row) => row.score), [4096, 4096]);

        document.getElementById('nickname').value = '本局玩家';
        playToGameOver(document);
        const score = Number(document.getElementById('score').textContent);
        await waitFor(() => document.getElementById('submit-status').textContent === '成绩已记录', {
          message: '新一局结束后应自动提交成功',
        });
        await waitFor(() => document.getElementById('leaderboard').children.length === 3, {
          message: '新成绩应出现在排行榜中',
        });
        const rows = leaderboardRows(document);
        assert.ok(
          rows.some((row) => row.nickname === '本局玩家' && row.score === score),
          `新成绩应可见：${JSON.stringify(rows)}`,
        );
        assert.equal(rows.filter((row) => row.score === 4096).length, 2, '历史同分成绩应保留');

        // 刷新页面（同一服务下重新加载页面模块）
        const document2 = await openPage();
        await waitFor(() => document2.getElementById('leaderboard').children.length === 3, {
          message: '刷新页面后之前的成绩应依然可见',
        });
        assert.ok(leaderboardRows(document2).some((row) => row.nickname === '本局玩家'));
        assert.equal(leaderboardRows(document2).filter((row) => row.nickname.startsWith('历史玩家')).length, 2);

        // 数据确实写入了持久化文件
        const stored = JSON.parse(await readFile(scoresFile, 'utf8'));
        assert.equal(stored.scores.length, 3, '持久化文件应包含 3 条记录');
        assert.ok(stored.scores.some((record) => record.nickname === '本局玩家' && record.score === score));
      },
      { records: seeded, scoresFile },
    );

    // 重启服务（同一数据文件）：成绩依然存在并可见
    await withGamePage(
      async ({ document }) => {
        await waitFor(() => document.getElementById('leaderboard').children.length === 3, {
          message: '重启服务后排行榜数据应依然存在',
        });
        const rows = leaderboardRows(document);
        assert.equal(rows.filter((row) => row.nickname.startsWith('历史玩家')).length, 2);
        assert.equal(rows.filter((row) => row.score === 4096).length, 2, '重启后历史同分成绩应都在');
        assert.deepEqual(
          rows.map((row) => row.score),
          [...rows.map((row) => row.score)].sort((a, b) => b - a),
          '重启后排序应保持从高到低',
        );
        assert.ok(rows.some((row) => row.nickname === '本局玩家'));
      },
      { scoresFile },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ */
/* AC-6                                                                */
/* ------------------------------------------------------------------ */

test('AC-6 提交失败时给出提示与重试入口，重试成功后只留一条，且不影响继续游戏', async () => {
  let failuresLeft = 1;
  await withGamePage(
    async ({ document, posts, listScores }) => {
      document.getElementById('nickname').value = '断网验证者';
      playToGameOver(document);
      const firstScore = Number(document.getElementById('score').textContent);

      await waitFor(() => document.getElementById('submit-status').textContent.includes('提交失败'), {
        message: '提交失败时应给出失败提示',
      });
      assert.equal(posts().length, 1, '失败时只应发起一次提交');
      assert.equal(document.getElementById('submit-area').hidden, false, '失败提示区域应可见');
      const retry = document.getElementById('submit-retry');
      assert.equal(retry.hidden, false, '失败后应提供重试入口');
      assert.equal(retry.disabled, false, '重试入口应可点击');
      assert.equal((await listScores()).length, 0, '提交失败时后端不应有记录');

      // 重试成功，提交的是本局最终得分，且只产生一条记录
      retry.dispatch('click');
      await waitFor(() => document.getElementById('submit-status').textContent === '成绩已记录', {
        message: '重试后应提交成功',
      });
      assert.equal(posts().length, 2);
      assert.equal(posts()[1].body.score, firstScore, '重试提交的应是本局最终得分');
      const records = await listScores();
      assert.equal(records.length, 1, '重试成功后只应有一条记录');
      assert.equal(records[0].score, firstScore);
      await waitFor(() => document.getElementById('leaderboard').children.length === 1);

      // 再次点击重试入口（若还可见）也不应产生重复记录
      if (!document.getElementById('submit-retry').hidden) {
        document.getElementById('submit-retry').dispatch('click');
        await sleep(40);
        assert.equal((await listScores()).length, 1, '成功后不应产生重复记录');
      }

      // 不影响继续游戏：开始新一局后能正常操作并再次自动提交
      document.getElementById('new-game').dispatch('click');
      assert.equal(document.getElementById('score').textContent, '0', '新一局得分应清零');
      assert.equal(visibleCells(document).filter((value) => value !== 0).length, 2, '新一局应有两个方块');
      assert.equal(document.getElementById('submit-area').hidden, true, '新一局应清空上一局的提交提示');

      playToGameOver(document);
      await waitFor(() => posts().length === 3, { message: '新一局结束时也应自动提交' });
      await waitFor(() => document.getElementById('submit-status').textContent === '成绩已记录');
      assert.equal((await listScores()).length, 2, '两局各留一条记录');
    },
    {
      randomSource: prngSource(0x39af01),
      fetchHook: (request) => {
        if (request.method === 'POST' && failuresLeft > 0) {
          failuresLeft -= 1;
          throw new TypeError('Failed to fetch');
        }
        return undefined;
      },
    },
  );
});

test('AC-6 昵称为空或全空白时不发起提交并提示填写昵称，补填后可提交', async () => {
  await withGamePage(
    async ({ document, posts, listScores }) => {
      document.getElementById('nickname').value = '   ';
      playToGameOver(document);

      await waitFor(() => document.getElementById('submit-status').textContent.includes('昵称'), {
        message: '昵称为空时应提示用户填写昵称',
      });
      assert.equal(posts().length, 0, '昵称为空时不应发起提交');
      assert.equal((await listScores()).length, 0, '后端不应有记录');
      const retry = document.getElementById('submit-retry');
      assert.equal(document.getElementById('submit-area').hidden, false);
      assert.equal(retry.hidden, false, '应保留提交入口让用户补填昵称');

      // 不填昵称直接点提交，仍然不应发起请求
      retry.dispatch('click');
      await sleep(40);
      assert.equal(posts().length, 0, '仍未填昵称时不应发起提交');

      // 补填昵称后可提交成功
      document.getElementById('nickname').value = '补填验证者';
      retry.dispatch('click');
      await waitFor(() => document.getElementById('submit-status').textContent === '成绩已记录', {
        message: '补填昵称后应能提交成功',
      });
      assert.equal(posts().length, 1);
      const records = await listScores();
      assert.equal(records.length, 1);
      assert.equal(records[0].nickname, '补填验证者');
      assert.equal(records[0].score, Number(document.getElementById('score').textContent));
    },
    { randomSource: prngSource(0x0badf00d) },
  );
});

test('AC-6 得分为 0 的结束对局同样会被记录并出现在排行榜中', async () => {
  // 逻辑层：0 分也会发起提交
  const calls = [];
  const flow = createSubmitFlow({
    submitScore: async (payload) => {
      calls.push(payload);
      return { id: 'zero', ...payload };
    },
  });
  const state = await flow.submitResult({ roundId: 'round-zero', nickname: '零分用户', score: 0 });
  assert.equal(calls.length, 1, '0 分也应发起提交');
  assert.equal(calls[0].score, 0);
  assert.equal(state.phase, 'success');
  assert.equal(state.message, '成绩已记录');

  // 页面层：用规划出的按键序列打完一局得分为 0 的对局，结束后自动提交并在排行榜可见
  const plan = planZeroScoreGame();
  assert.ok(plan, '规划应能找到“填满且无可合并、全程无合并”的 0 分对局');
  const queue = plan.randomValues;
  let cursor = 0;

  await withGamePage(
    async ({ document, posts, listScores }) => {
      document.getElementById('nickname').value = '零分玩家';
      for (const key of plan.keys) document.pressKey(key);

      assert.equal(document.getElementById('score').textContent, '0', '规划的对局应始终没有得分');
      assert.ok(
        document.getElementById('game-status').textContent.includes('游戏结束'),
        `0 分对局结束后也应提示结束，实际：${document.getElementById('game-status').textContent}`,
      );
      assert.equal(visibleCells(document).filter((value) => value !== 0).length, 16, '结束时棋盘应被填满');

      await waitFor(() => document.getElementById('submit-status').textContent === '成绩已记录', {
        message: '0 分对局结束后也应自动提交并成功',
      });
      assert.equal(posts().length, 1);
      assert.equal(posts()[0].body.score, 0, '提交的得分应为 0');
      assert.equal(posts()[0].body.nickname, '零分玩家');

      const records = await listScores();
      assert.equal(records.length, 1);
      assert.equal(records[0].score, 0);

      await waitFor(() => document.getElementById('leaderboard').children.length === 1, {
        message: '0 分成绩也应出现在排行榜中',
      });
      assert.deepEqual(leaderboardRows(document), [{ rank: '1', nickname: '零分玩家', score: 0 }]);
    },
    {
      randomSource: () => {
        const value = queue[cursor];
        cursor += 1;
        assert.ok(cursor <= queue.length, '随机数不应被过度消耗');
        return value;
      },
    },
  );
  assert.equal(cursor, queue.length, '规划的随机数序列应被恰好用完');
});

// 规划一局得分为 0 的结束对局：14 步有效移动且全程不发生合并，最终 4x4 填满且无相邻同值。
// 返回 14 个方向键与按顺序消耗的随机数（每次生成方块消耗 index + value 两个数）。
function planZeroScoreGame() {
  const dirs = ['left', 'right', 'up', 'down'];
  const keyOf = (board) => board.map((row) => row.join(',')).join('|');
  const noAdjacentEqual = (board) => {
    for (let row = 0; row < SIZE; row += 1) {
      for (let col = 0; col < SIZE; col += 1) {
        const value = board[row][col];
        if (value === 0) continue;
        if (col + 1 < SIZE && board[row][col + 1] === value) return false;
        if (row + 1 < SIZE && board[row + 1][col] === value) return false;
      }
    }
    return true;
  };
  const spawnChoices = (board) => {
    const cells = [];
    for (let row = 0; row < SIZE; row += 1) {
      for (let col = 0; col < SIZE; col += 1) {
        if (board[row][col] === 0) cells.push({ row, col });
      }
    }
    const choices = [];
    cells.forEach(({ row, col }, index) => {
      for (const value of [2, 4]) {
        const next = board.map((line) => [...line]);
        next[row][col] = value;
        // 相邻同值的方块迟早会被迫合并，优先避免；实在避不开时仍可尝试
        choices.push({ board: next, index, value, emptyCount: cells.length, clean: noAdjacentEqual(next) });
      }
    });
    choices.sort((a, b) => Number(b.clean) - Number(a.clean));
    return choices;
  };

  const visited = new Set();
  const moves = [];
  const spawns = [];
  let nodeBudget = 1500000;

  function search(board, depth) {
    if (depth === 14) return board.flat().every((value) => value !== 0) && !hasMoves(board);
    if (nodeBudget <= 0) return false;
    nodeBudget -= 1;
    const key = keyOf(board);
    if (visited.has(key)) return false;
    visited.add(key);
    for (const dir of dirs) {
      const result = applyMove(board, dir);
      if (!result.moved || result.gained !== 0) continue; // 不允许任何合并
      for (const choice of spawnChoices(result.board)) {
        moves.push(dir);
        spawns.push(choice);
        if (search(choice.board, depth + 1)) return true;
        moves.pop();
        spawns.pop();
      }
    }
    return false;
  }

  // 开局的两个初始方块
  for (const first of spawnChoices(emptyBoard())) {
    for (const second of spawnChoices(first.board)) {
      spawns.push(first, second);
      if (search(second.board, 0)) {
        const randomValues = [];
        for (const spawn of spawns) {
          randomValues.push((spawn.index + 0.5) / spawn.emptyCount);
          randomValues.push(spawn.value === 2 ? 0.5 : 0.95);
        }
        return { keys: moves.map((dir) => DIR_TO_KEY[dir]), randomValues };
      }
      spawns.length = 0;
    }
  }
  return null;
}
