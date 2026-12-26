// 2048 核心玩法单元测试：AC-1、AC-2 相关的规则
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SIZE,
  WINNING_TILE,
  applyMove,
  createGame,
  emptyBoard,
  hasMoves,
  maxTile,
  move,
  slideLine,
  spawnTile,
} from '../src/game.js';

// 固定 rng：新方块总是落在第一个空格，数值为 2
const zeroRng = () => 0;
// 固定 rng：新方块数值为 4，位置取最后一个空格
const highRng = () => 0.95;

const boardOf = (rows) => rows.map((row) => [...row]);

function stateOf(rows, extra = {}) {
  return { board: boardOf(rows), score: 0, status: 'playing', won: false, moves: 0, ...extra };
}

test('createGame 生成 4x4 棋盘，初始有两个 2 或 4 的方块，得分为 0', () => {
  for (const rng of [zeroRng, highRng, Math.random]) {
    const game = createGame(rng);
    assert.equal(game.board.length, SIZE);
    for (const row of game.board) assert.equal(row.length, SIZE);
    const tiles = game.board.flat().filter((v) => v !== 0);
    assert.equal(tiles.length, 2, '开局应有 2 个方块');
    for (const value of tiles) assert.ok(value === 2 || value === 4, `初始方块只能是 2 或 4，实际 ${value}`);
    assert.equal(game.score, 0);
    assert.equal(game.status, 'playing');
    assert.equal(game.won, false);
    assert.ok(hasMoves(game.board));
  }
});

test('slideLine 按规则合并：相邻相同数字合并一次，并累加合并得到的数字', () => {
  assert.deepEqual(slideLine([2, 2, 2, 2]), { line: [4, 4, 0, 0], gained: 8, moved: true });
  assert.deepEqual(slideLine([2, 2, 4, 4]), { line: [4, 8, 0, 0], gained: 12, moved: true });
  assert.deepEqual(slideLine([4, 2, 2, 0]), { line: [4, 4, 0, 0], gained: 4, moved: true });
  assert.deepEqual(slideLine([2, 0, 2, 4]), { line: [4, 4, 0, 0], gained: 4, moved: true });
  assert.deepEqual(slideLine([2, 4, 8, 16]), { line: [2, 4, 8, 16], gained: 0, moved: false });
  assert.deepEqual(slideLine([0, 0, 0, 0]), { line: [0, 0, 0, 0], gained: 0, moved: false });
});

test('applyMove 四个方向都沿移动方向合并且只合并一次', () => {
  const board = boardOf([
    [2, 2, 0, 0],
    [2, 2, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);

  const left = applyMove(board, 'left');
  assert.deepEqual(left.board, [
    [4, 0, 0, 0],
    [4, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  assert.equal(left.gained, 8);

  const up = applyMove(board, 'up');
  assert.deepEqual(up.board, [
    [4, 4, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  assert.equal(up.gained, 8);

  const right = applyMove(board, 'right');
  assert.deepEqual(right.board, [
    [0, 0, 0, 4],
    [0, 0, 0, 4],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);

  // 向下移动时先合并列，再判断是否产生新的可合并对
  const downBoard = boardOf([
    [2, 0, 0, 0],
    [2, 0, 0, 0],
    [4, 0, 0, 0],
    [4, 0, 0, 0],
  ]);
  const down = applyMove(downBoard, 'down');
  assert.deepEqual(down.board.map((row) => row[0]), [0, 0, 4, 8]);
  assert.equal(down.gained, 12);

  assert.throws(() => applyMove(board, 'diagonal'), /未知的移动方向/);
});

test('有效移动后生成一个新方块，并把合并得到的数字累加到得分', () => {
  const state = stateOf([
    [2, 2, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  const next = move(state, 'left', zeroRng);
  assert.notEqual(next, state);
  assert.equal(next.score, 4, '合并得到的 4 应累加到得分');
  assert.equal(next.board[0][0], 4);
  assert.equal(next.board.flat().filter((v) => v !== 0).length, 2, '有效移动后应多出一个新方块');
  assert.equal(next.moves, 1);
  assert.equal(next.status, 'playing');

  // 连续移动时得分继续累加
  const second = move(
    stateOf([
          [4, 4, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
        ], { score: 4 }),
    'left',
    zeroRng,
  );
  assert.equal(second.score, 12);
  assert.equal(second.board[0][0], 8);
});

test('无效移动不改变棋盘、得分，也不生成新方块', () => {
  const state = stateOf([
    [2, 4, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  const next = move(state, 'left', zeroRng);
  assert.equal(next, state, '无效移动应原样返回原 state');
  assert.equal(next.score, 0);
  assert.equal(next.board.flat().filter((v) => v !== 0).length, 2);
});

test('spawnTile 只在空格生成方块，棋盘已满时不生成', () => {
  const empty = emptyBoard();
  const first = spawnTile(empty, zeroRng);
  assert.deepEqual(first.tile, { row: 0, col: 0, value: 2 });
  assert.equal(first.board[0][0], 2);
  assert.equal(empty[0][0], 0, '不应修改传入的棋盘');

  const withFour = spawnTile(empty, highRng);
  assert.equal(withFour.tile.value, 4);
  assert.deepEqual(withFour.tile, { row: 3, col: 3, value: 4 });

  const full = boardOf([
    [2, 4, 2, 4],
    [4, 2, 4, 2],
    [2, 4, 2, 4],
    [4, 2, 4, 8],
  ]);
  const blocked = spawnTile(full, zeroRng);
  assert.equal(blocked.tile, null);
  assert.deepEqual(blocked.board, full);
});

test('合并出 2048 时记录成功状态，并允许继续游戏', () => {
  const state = stateOf([
    [1024, 1024, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  const next = move(state, 'left', zeroRng);
  assert.equal(next.won, true);
  assert.equal(maxTile(next.board), WINNING_TILE);
  assert.equal(next.status, 'playing', '合并出 2048 后仍可继续游戏');
  assert.equal(next.score, 2048);

  // 成功后仍能继续移动
  const continued = move(next, 'right', zeroRng);
  assert.notEqual(continued, next);
  assert.equal(continued.won, true, '成功状态应保持');
  assert.equal(continued.status, 'playing');
});

test('棋盘已满且无法合并时进入结束状态，此后不再响应移动', () => {
  const state = stateOf([
    [4, 4, 16, 32],
    [16, 32, 64, 128],
    [32, 64, 128, 256],
    [64, 128, 256, 512],
  ]);
  assert.ok(hasMoves(state.board), '结束前的棋盘仍可移动');
  const next = move(state, 'left', zeroRng);
  assert.equal(next.status, 'over');
  assert.equal(hasMoves(next.board), false);
  assert.equal(next.score, 8);
  assert.equal(next.board.flat().filter((v) => v !== 0).length, 16, '结束后棋盘应被填满');

  // 结束状态不再响应任何方向
  for (const direction of ['up', 'down', 'left', 'right']) {
    const after = move(next, direction, zeroRng);
    assert.equal(after, next, `游戏结束后不应再移动：${direction}`);
  }
});

test('hasMoves 判断空格与相邻相同方块', () => {
  const fullNoMerge = boardOf([
    [2, 4, 2, 4],
    [4, 2, 4, 2],
    [2, 4, 2, 4],
    [4, 2, 4, 8],
  ]);
  assert.equal(hasMoves(fullNoMerge), false);

  const fullWithHorizontalMerge = boardOf([
    [2, 2, 4, 8],
    [4, 2, 4, 2],
    [2, 4, 2, 4],
    [4, 2, 4, 8],
  ]);
  assert.ok(hasMoves(fullWithHorizontalMerge));

  const fullWithVerticalMerge = boardOf([
    [2, 4, 2, 4],
    [4, 2, 4, 2],
    [2, 4, 2, 8],
    [4, 2, 4, 8],
  ]);
  assert.ok(hasMoves(fullWithVerticalMerge), '最后一列 8/8 相邻，应可合并');

  assert.ok(hasMoves(emptyBoard()), '有空格即存在可进行的移动');
});
