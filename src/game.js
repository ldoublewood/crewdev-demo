// 2048 核心玩法：纯函数实现，前端页面与测试共用。
// 棋盘用二维数组表示：board[row][col]，0 表示空格。

export const SIZE = 4;
export const WINNING_TILE = 2048;

const DIRECTIONS = new Set(['up', 'down', 'left', 'right']);

// 创建 4x4 空棋盘
export function emptyBoard() {
  return Array.from({ length: SIZE }, () => Array.from({ length: SIZE }, () => 0));
}

export function cloneBoard(board) {
  return board.map((row) => [...row]);
}

export function emptyCells(board) {
  const cells = [];
  for (let row = 0; row < SIZE; row += 1) {
    for (let col = 0; col < SIZE; col += 1) {
      if (board[row][col] === 0) cells.push({ row, col });
    }
  }
  return cells;
}

export function maxTile(board) {
  let max = 0;
  for (const row of board) {
    for (const value of row) {
      if (value > max) max = value;
    }
  }
  return max;
}

function clampIndex(value, length) {
  const index = Math.floor(value * length);
  if (!Number.isFinite(index) || index < 0) return 0;
  return Math.min(index, length - 1);
}

// 在随机空格上生成一个新方块（90% 为 2，10% 为 4）；棋盘已满时不生成
export function spawnTile(board, rng = Math.random) {
  const cells = emptyCells(board);
  if (cells.length === 0) return { board, tile: null };
  const { row, col } = cells[clampIndex(rng(), cells.length)];
  const value = rng() < 0.9 ? 2 : 4;
  const next = cloneBoard(board);
  next[row][col] = value;
  return { board: next, tile: { row, col, value } };
}

// 开始一局新游戏：空棋盘 + 两个初始方块
export function createGame(rng = Math.random) {
  let board = emptyBoard();
  for (let i = 0; i < 2; i += 1) board = spawnTile(board, rng).board;
  return { board, score: 0, status: 'playing', won: false, moves: 0 };
}

// 单行（或单列）向索引 0 方向滑动合并：相同数字只合并一次
export function slideLine(line) {
  const compact = line.filter((value) => value !== 0);
  const merged = [];
  let gained = 0;
  for (let i = 0; i < compact.length; i += 1) {
    const value = compact[i];
    if (i + 1 < compact.length && value === compact[i + 1]) {
      const doubled = value * 2;
      merged.push(doubled);
      gained += doubled;
      i += 1;
    } else {
      merged.push(value);
    }
  }
  while (merged.length < line.length) merged.push(0);
  const moved = merged.some((value, index) => value !== line[index]);
  return { line: merged, gained, moved };
}

function transpose(board) {
  return board.map((row, rowIndex) => row.map((_, colIndex) => board[colIndex][rowIndex]));
}

function reverseRows(board) {
  return board.map((row) => [...row].reverse());
}

// 把棋盘朝指定方向滑动合并，返回 { board, gained, moved }
export function applyMove(board, direction) {
  if (!DIRECTIONS.has(direction)) throw new Error(`未知的移动方向：${direction}`);
  let work = cloneBoard(board);
  // 统一转换为“向左滑动”处理，再还原方向
  if (direction === 'up' || direction === 'down') work = transpose(work);
  if (direction === 'right' || direction === 'down') work = reverseRows(work);

  let gained = 0;
  let moved = false;
  let next = work.map((line) => {
    const result = slideLine(line);
    gained += result.gained;
    moved = moved || result.moved;
    return result.line;
  });

  if (direction === 'right' || direction === 'down') next = reverseRows(next);
  if (direction === 'up' || direction === 'down') next = transpose(next);
  return { board: next, gained, moved };
}

// 棋盘上是否还存在可进行的移动
export function hasMoves(board) {
  for (let row = 0; row < SIZE; row += 1) {
    for (let col = 0; col < SIZE; col += 1) {
      const value = board[row][col];
      if (value === 0) return true;
      if (col + 1 < SIZE && board[row][col + 1] === value) return true;
      if (row + 1 < SIZE && board[row + 1][col] === value) return true;
    }
  }
  return false;
}

// 执行一次移动；无效移动或游戏已结束时原样返回传入的 state（可用 === 判断是否生效）
export function move(state, direction, rng = Math.random) {
  if (state.status !== 'playing') return state;
  const { board, gained, moved } = applyMove(state.board, direction);
  if (!moved) return state;
  const nextBoard = spawnTile(board, rng).board;
  const score = state.score + gained;
  const won = state.won || maxTile(nextBoard) >= WINNING_TILE;
  const status = hasMoves(nextBoard) ? 'playing' : 'over';
  return { ...state, board: nextBoard, score, won, status, moves: state.moves + 1 };
}
