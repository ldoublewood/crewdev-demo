// 得分记录的持久化存储：以 JSON 文件保存，进程重启后数据依然存在。
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

const MAX_NICKNAME_LENGTH = 24;

function isRecord(value) {
  return (
    value &&
    typeof value === 'object' &&
    typeof value.id === 'string' &&
    typeof value.nickname === 'string' &&
    Number.isInteger(value.score) &&
    typeof value.createdAt === 'string'
  );
}

// 排序规则：分数从高到低；同分时先记录的在前（记录数组本身按插入顺序排列）
export function sortScores(records) {
  return [...records].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

export function isValidNickname(nickname) {
  return typeof nickname === 'string' && nickname.trim().length > 0 && nickname.trim().length <= MAX_NICKNAME_LENGTH;
}

export function isValidScore(score) {
  return typeof score === 'number' && Number.isInteger(score) && score >= 0;
}

export function createScoreStore({ filePath }) {
  let records = [];
  let loadPromise = null;
  let writeQueue = Promise.resolve();

  async function load() {
    if (!loadPromise) {
      loadPromise = (async () => {
        try {
          const raw = await readFile(filePath, 'utf8');
          const parsed = JSON.parse(raw);
          records = Array.isArray(parsed?.scores) ? parsed.scores.filter(isRecord) : [];
        } catch (error) {
          if (error.code !== 'ENOENT') {
            console.warn(`[score-store] 读取 ${filePath} 失败，按空数据启动：${error.message}`);
          }
          records = [];
        }
      })();
    }
    await loadPromise;
  }

  async function persist() {
    await mkdir(dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    await writeFile(tmpPath, JSON.stringify({ scores: records }, null, 2), 'utf8');
    await rename(tmpPath, filePath);
  }

  function enqueue(task) {
    const run = writeQueue.then(task, task);
    writeQueue = run.catch(() => {});
    return run;
  }

  async function list() {
    await load();
    return sortScores(records);
  }

  // 追加一条记录；相同 gameId 重复提交时返回已有记录，保证一局只产生一条
  async function add({ nickname, score, gameId = null }) {
    await load();
    return enqueue(async () => {
      if (gameId) {
        const existing = records.find((record) => record.gameId === gameId);
        if (existing) return { record: existing, duplicate: true };
      }
      const record = {
        id: randomUUID(),
        gameId: gameId || null,
        nickname: nickname.trim(),
        score,
        createdAt: new Date().toISOString(),
      };
      records.push(record);
      await persist();
      return { record, duplicate: false };
    });
  }

  return { list, add };
}
