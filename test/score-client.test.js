// 页面客户端接口封装单元测试
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchScores, submitScore } from '../src/score-client.js';

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

test('submitScore 以 JSON 提交昵称与得分，并返回保存后的记录', async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    return jsonResponse(201, { record: { id: 'r1', nickname: '小明', score: 128 } });
  };

  const record = await submitScore({ gameId: 'g1', nickname: '小明', score: 128, fetchImpl });
  assert.deepEqual(record, { id: 'r1', nickname: '小明', score: 128 });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/scores');
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(requests[0].options.body), { gameId: 'g1', nickname: '小明', score: 128 });
});

test('submitScore 在服务端返回错误时抛出带说明的异常', async () => {
  const withJsonError = async () => jsonResponse(400, { error: '昵称不能为空' });
  await assert.rejects(
    () => submitScore({ gameId: 'g1', nickname: '', score: 10, fetchImpl: withJsonError }),
    /昵称不能为空/,
  );

  const withPlainError = async () => ({
    ok: false,
    status: 500,
    json: async () => {
      throw new Error('not json');
    },
  });
  await assert.rejects(
    () => submitScore({ gameId: 'g1', nickname: '小明', score: 10, fetchImpl: withPlainError }),
    /HTTP 500/,
  );

  const networkError = async () => {
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(
    () => submitScore({ gameId: 'g1', nickname: '小明', score: 10, fetchImpl: networkError }),
    /Failed to fetch/,
  );
});

test('submitScore 遇到缺少 record 的响应会报错', async () => {
  const fetchImpl = async () => jsonResponse(201, {});
  await assert.rejects(() => submitScore({ gameId: 'g1', nickname: '小明', score: 1, fetchImpl }), /数据格式/);
});

test('fetchScores 返回后端给出的得分列表', async () => {
  const payload = { scores: [{ id: 'r1', nickname: '甲', score: 300 }, { id: 'r2', nickname: '乙', score: 300 }] };
  const fetchImpl = async () => jsonResponse(200, payload);
  const scores = await fetchScores({ fetchImpl });
  assert.deepEqual(scores, payload.scores);

  const badFetch = async () => jsonResponse(200, {});
  await assert.rejects(() => fetchScores({ fetchImpl: badFetch }), /数据格式/);

  const failingFetch = async () => jsonResponse(500, { error: '服务器内部错误' });
  await assert.rejects(() => fetchScores({ fetchImpl: failingFetch }), /服务器内部错误/);
});
