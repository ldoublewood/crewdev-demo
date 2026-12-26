// 得分提交状态机单元测试：AC-3、AC-6
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSubmitFlow } from '../src/submit-flow.js';

function createRecorder({ failTimes = 0 } = {}) {
  const calls = [];
  let failuresLeft = failTimes;
  const submitScore = async (payload) => {
    calls.push(payload);
    if (failuresLeft > 0) {
      failuresLeft -= 1;
      throw new Error('网络异常');
    }
    return { id: 'record-1', ...payload };
  };
  return { calls, submitScore };
}

test('昵称为空时不发起提交，并提示用户填写昵称', async () => {
  const { calls, submitScore } = createRecorder();
  const flow = createSubmitFlow({ submitScore });
  const state = await flow.submitResult({ roundId: 'r1', nickname: '   ', score: 128 });
  assert.equal(calls.length, 0, '昵称为空不应调用提交接口');
  assert.equal(state.phase, 'need-nickname');
  assert.match(state.message, /昵称/);
  assert.equal(state.canRetry, true);
});

test('提交成功后给出“成绩已记录”反馈，且同一局只提交一次', async () => {
  const { calls, submitScore } = createRecorder();
  const updates = [];
  const flow = createSubmitFlow({ submitScore, onUpdate: (s) => updates.push(s.phase) });

  const state = await flow.submitResult({ roundId: 'r1', nickname: ' 小明 ', score: 0 });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { gameId: 'r1', nickname: '小明', score: 0 }, '0 分也应提交，昵称去除空白');
  assert.equal(state.phase, 'success');
  assert.equal(state.message, '成绩已记录');
  assert.equal(state.canRetry, false);
  assert.ok(updates.includes('submitting'));

  // 同一局再次触发提交（例如重复点击）不应产生第二条记录
  await flow.submitResult({ roundId: 'r1', nickname: '小明', score: 0 });
  assert.equal(calls.length, 1, '同一局只应提交一次');
});

test('提交失败时给出失败提示并允许重试，重试成功后只产生一条记录', async () => {
  const { calls, submitScore } = createRecorder({ failTimes: 1 });
  const flow = createSubmitFlow({ submitScore });

  const failed = await flow.submitResult({ roundId: 'r1', nickname: '小明', score: 256 });
  assert.equal(failed.phase, 'error');
  assert.match(failed.message, /提交失败/);
  assert.equal(failed.canRetry, true);
  assert.equal(calls.length, 1);

  const retried = await flow.submitResult({ roundId: 'r1', nickname: '小明', score: 256 });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].gameId, 'r1', '重试应使用同一对局 id');
  assert.equal(retried.phase, 'success');
  assert.equal(retried.message, '成绩已记录');
  assert.equal(retried.canRetry, false);

  await flow.submitResult({ roundId: 'r1', nickname: '小明', score: 256 });
  assert.equal(calls.length, 2, '重试成功后不再重复提交');
});

test('昵称为空后再补填昵称可以完成提交', async () => {
  const { calls, submitScore } = createRecorder();
  const flow = createSubmitFlow({ submitScore });

  await flow.submitResult({ roundId: 'r1', nickname: '', score: 64 });
  assert.equal(calls.length, 0);

  const state = await flow.submitResult({ roundId: 'r1', nickname: '后来填的昵称', score: 64 });
  assert.equal(calls.length, 1);
  assert.equal(state.phase, 'success');
});

test('提交进行中重复触发不会重复提交', async () => {
  let resolveSubmit;
  const calls = [];
  const submitScore = (payload) => {
    calls.push(payload);
    return new Promise((resolve) => {
      resolveSubmit = resolve;
    });
  };
  const flow = createSubmitFlow({ submitScore });

  const first = flow.submitResult({ roundId: 'r1', nickname: '小明', score: 8 });
  const second = flow.submitResult({ roundId: 'r1', nickname: '小明', score: 8 });
  resolveSubmit({ id: 'record-1' });
  await Promise.all([first, second]);
  assert.equal(calls.length, 1);
  assert.equal(flow.getState().phase, 'success');
});

test('开始新一局后 reset 恢复初始状态，新对局可以正常提交', async () => {
  const { calls, submitScore } = createRecorder();
  const flow = createSubmitFlow({ submitScore });

  await flow.submitResult({ roundId: 'r1', nickname: '小明', score: 16 });
  const resetState = flow.reset();
  assert.equal(resetState.phase, 'idle');
  assert.equal(resetState.message, '');
  assert.equal(resetState.canRetry, false);
  assert.equal(flow.getState().phase, 'idle');

  const state = await flow.submitResult({ roundId: 'r2', nickname: '小明', score: 32 });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].gameId, 'r2');
  assert.equal(state.phase, 'success');
});
