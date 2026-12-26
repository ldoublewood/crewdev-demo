// 2048 页面交互：渲染棋盘、处理方向键、游戏结束自动提交得分、展示排行榜。
import { SIZE, createGame, move } from '../src/game.js';
import { createSubmitFlow } from '../src/submit-flow.js';
import { fetchScores, submitScore as postScore } from '../src/score-client.js';

const KEY_DIRECTIONS = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

const boardEl = document.getElementById('board');
const scoreEl = document.getElementById('score');
const gameStatusEl = document.getElementById('game-status');
const nicknameEl = document.getElementById('nickname');
const newGameBtn = document.getElementById('new-game');
const submitAreaEl = document.getElementById('submit-area');
const submitStatusEl = document.getElementById('submit-status');
const submitBtn = document.getElementById('submit-retry');
const leaderboardEl = document.getElementById('leaderboard');
const leaderboardStatusEl = document.getElementById('leaderboard-status');
const refreshLeaderboardBtn = document.getElementById('refresh-leaderboard');

// 构建 4x4 棋盘格子
const cells = [];
for (let index = 0; index < SIZE * SIZE; index += 1) {
  const cell = document.createElement('div');
  cell.className = 'cell';
  cell.dataset.value = '0';
  cell.setAttribute('role', 'gridcell');
  const label = document.createElement('span');
  label.className = 'cell-value';
  cell.append(label);
  boardEl.append(cell);
  cells.push({ cell, label });
}

function createRoundId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `round-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

let game = createGame();
let roundId = createRoundId();

function renderBoard() {
  for (let row = 0; row < SIZE; row += 1) {
    for (let col = 0; col < SIZE; col += 1) {
      const value = game.board[row][col];
      const { cell, label } = cells[row * SIZE + col];
      cell.dataset.value = String(value);
      cell.setAttribute('aria-label', value === 0 ? '空格' : String(value));
      label.textContent = value === 0 ? '' : String(value);
    }
  }
  scoreEl.textContent = String(game.score);
}

function setGameStatus(text, state) {
  gameStatusEl.textContent = text;
  gameStatusEl.dataset.state = state;
}

function renderSubmitState(state) {
  if (state.phase === 'idle') {
    submitAreaEl.hidden = true;
    submitStatusEl.textContent = '';
    delete submitStatusEl.dataset.phase;
    submitBtn.hidden = true;
    return;
  }
  // 上一局迟到的提交结果不占用当前对局的提示区域，避免干扰正在进行的这一局
  submitAreaEl.hidden = Boolean(state.stale);
  submitStatusEl.dataset.phase = state.phase;
  submitStatusEl.textContent = state.message;
  submitBtn.hidden = !state.canRetry;
  submitBtn.disabled = state.phase === 'submitting';
  submitBtn.textContent = state.phase === 'need-nickname' ? '提交成绩' : '重试提交';
}

const submitFlow = createSubmitFlow({
  submitScore: (payload) => postScore(payload),
  onUpdate: (state) => {
    renderSubmitState(state);
    // 提交成功后刷新排行榜，让新成绩立即可见
    if (state.phase === 'success') refreshLeaderboard();
  },
});

function attemptSubmit() {
  return submitFlow.submitResult({
    roundId,
    nickname: nicknameEl.value,
    score: game.score,
  });
}

function handleGameOver() {
  const summary = `游戏结束！本局得分：${game.score}`;
  const wonNote = game.won ? '　恭喜合并出 2048，可以再来一局！' : '';
  setGameStatus(`${summary}${wonNote}`, 'over');
  // 游戏结束时自动提交，无需用户手动触发
  attemptSubmit();
}

function handleMove(direction) {
  if (game.status !== 'playing') return; // 游戏已结束，不再响应移动
  const next = move(game, direction);
  if (next === game) return; // 无效移动：棋盘与得分都不变
  const justWon = next.won && !game.won;
  game = next;
  renderBoard();
  if (justWon) setGameStatus('恭喜合并出 2048！可以继续游戏。', 'won');
  if (game.status === 'over') handleGameOver();
}

function isTypingTarget(target) {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

document.addEventListener('keydown', (event) => {
  const direction = KEY_DIRECTIONS[event.key];
  if (!direction) return;
  if (isTypingTarget(event.target)) return;
  event.preventDefault();
  handleMove(direction);
});

function startNewGame() {
  game = createGame();
  roundId = createRoundId();
  submitFlow.reset();
  renderBoard();
  setGameStatus('', 'playing');
}

newGameBtn.addEventListener('click', startNewGame);

submitBtn.addEventListener('click', () => {
  // 重试提交失败的那一局（可能是上一局），不会用当前对局尚未结束的分数
  submitFlow.retry({ nickname: nicknameEl.value });
});

// 排行榜
function renderLeaderboard(scores) {
  leaderboardEl.replaceChildren();
  scores.forEach((record, index) => {
    const item = document.createElement('li');
    item.className = 'leaderboard-item';
    item.dataset.score = String(record.score);
    item.dataset.nickname = record.nickname;

    const rank = document.createElement('span');
    rank.className = 'rank';
    rank.textContent = String(index + 1);

    const nickname = document.createElement('span');
    nickname.className = 'nickname';
    nickname.textContent = record.nickname;

    const score = document.createElement('span');
    score.className = 'score';
    score.textContent = String(record.score);

    item.append(rank, nickname, score);
    leaderboardEl.append(item);
  });
}

async function refreshLeaderboard() {
  leaderboardStatusEl.textContent = '正在加载排行榜…';
  try {
    const scores = await fetchScores();
    renderLeaderboard(scores);
    leaderboardStatusEl.textContent = scores.length === 0 ? '暂无成绩记录' : '';
  } catch {
    leaderboardStatusEl.textContent = '排行榜加载失败，请点击“刷新排行榜”重试';
  }
}

refreshLeaderboardBtn.addEventListener('click', () => {
  refreshLeaderboard();
});

// 初始化页面
renderBoard();
renderSubmitState(submitFlow.getState());
refreshLeaderboard();
