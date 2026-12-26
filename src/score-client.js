// 与后端排行榜接口交互的客户端封装（浏览器与测试共用）。

const SCORES_ENDPOINT = '/api/scores';

async function readErrorMessage(response) {
  try {
    const data = await response.json();
    if (data && typeof data.error === 'string' && data.error) return data.error;
  } catch {
    // 响应不是 JSON 时退回通用提示
  }
  return `请求失败（HTTP ${response.status}）`;
}

// 提交一局得分，成功返回后端保存的记录，失败抛出带说明的 Error
export async function submitScore({
  gameId,
  nickname,
  score,
  endpoint = SCORES_ENDPOINT,
  fetchImpl = fetch,
}) {
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ gameId, nickname, score }),
  });
  if (!response.ok) throw new Error(await readErrorMessage(response));
  const data = await response.json();
  if (!data || !data.record) throw new Error('后端返回的数据格式不正确');
  return data.record;
}

// 获取排行榜（后端已按分数从高到低排序）
export async function fetchScores({ endpoint = SCORES_ENDPOINT, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(endpoint, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(await readErrorMessage(response));
  const data = await response.json();
  if (!data || !Array.isArray(data.scores)) throw new Error('后端返回的数据格式不正确');
  return data.scores;
}
