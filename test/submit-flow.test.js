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

test('上一局在途提交迟到成功，不影响新一局的提交状态', async () => {
  const calls = [];
  let releaseFirst;
  const submitScore = (payload) => {
    calls.push(payload);
    if (calls.length === 1) {
      return new Promise((resolve) => {
        releaseFirst = () => resolve({ id: 'record-1' });
      });
    }
    return Promise.resolve({ id: 'record-2' });
  };
  const flow = createSubmitFlow({ submitScore });

  const first = flow.submitResult({ roundId: 'r1', nickname: '慢网络用户', score: 512 });
  flow.reset(); // 提交还在途中就开始了新一局
  releaseFirst();
  const staleState = await first;
  assert.equal(staleState.phase, 'success');
  assert.equal(staleState.roundId, 'r1');
  assert.equal(staleState.stale, true, '上一局迟到的成功应标记为 stale，页面不会把它当成当前对局的提示');

  const state = await flow.submitResult({ roundId: 'r2', nickname: '慢网络用户', score: 1024 });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].gameId, 'r2');
  assert.equal(calls[1].score, 1024);
  assert.equal(state.phase, 'success');
  assert.equal(state.stale, false);
});

test('上一局迟到的失败被标记为 stale，且新一局结束仍会正常提交自己的分数', async () => {
  const calls = [];
  let releaseFirst;
  const submitScore = (payload) => {
    calls.push(payload);
    if (calls.length === 1) {
      return new Promise((_resolve, reject) => {
        releaseFirst = () => reject(new Error('网络异常'));
      });
    }
    return Promise.resolve({ id: 'record-2' });
  };
  const flow = createSubmitFlow({ submitScore });

  const first = flow.submitResult({ roundId: 'r1', nickname: '慢网络用户', score: 256 });
  flow.reset();
  releaseFirst();
  const staleState = await first;
  assert.equal(staleState.phase, 'error');
  assert.equal(staleState.stale, true, '上一局的失败应标记为 stale，供页面隐藏');
  assert.equal(staleState.roundId, 'r1');

  const state = await flow.submitResult({ roundId: 'r2', nickname: '慢网络用户', score: 2048 });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].gameId, 'r2');
  assert.equal(calls[1].score, 2048);
  assert.equal(state.phase, 'success');
});

test('重试提交的是失败那一局记录的比分，而不是当前对局的分数', async () => {
  const calls = [];
  let releaseFirst;
  const submitScore = (payload) => {
    calls.push(payload);
    if (calls.length === 1) {
      return new Promise((_resolve, reject) => {
        releaseFirst = () => reject(new Error('网络异常'));
      });
    }
    return Promise.resolve({ id: `record-${calls.length}`, ...payload });
  };
  const flow = createSubmitFlow({ submitScore });

  const first = flow.submitResult({ roundId: 'r1', nickname: '小明', score: 300 });
  flow.reset(); // 提交还在途中就开始了新一局
  releaseFirst();
  const failed = await first;
  assert.equal(failed.phase, 'error');
  assert.equal(failed.roundId, 'r1');

  // 重试补交上一局的成绩：沿用 r1 的 roundId、昵称与分数
  const state = await flow.retry({ nickname: '新一局的昵称' });
  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls[1],
    { gameId: 'r1', nickname: '小明', score: 300 },
    '重试应沿用失败那一局的 roundId / 昵称 / 分数',
  );
  assert.equal(state.phase, 'success');
  assert.equal(state.stale, true, '这是上一局的成绩，页面不应把它当成当前对局的提示');

  // 新一局自己的提交不受影响，最终分数照常记录
  const next = await flow.submitResult({ roundId: 'r2', nickname: '小明', score: 64 });
  assert.equal(calls.length, 3);
  assert.equal(calls[2].gameId, 'r2');
  assert.equal(calls[2].score, 64);
  assert.equal(next.phase, 'success');
  assert.equal(next.stale, false);
});

test('同一局内失败后的重试沿用对局内的分数并可采用最新填写的昵称', async () => {
  const calls = [];
  let failuresLeft = 1;
  const submitScore = async (payload) => {
    calls.push(payload);
    if (failuresLeft > 0) {
      failuresLeft -= 1;
      throw new Error('网络异常');
    }
    return { id: 'record-1', ...payload };
  };
  const flow = createSubmitFlow({ submitScore });

  const failed = await flow.submitResult({ roundId: 'r1', nickname: '小明', score: 512 });
  assert.equal(failed.phase, 'error');
  assert.equal(failed.stale, false);

  const state = await flow.retry({ nickname: '改名后的昵称' });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], { gameId: 'r1', nickname: '改名后的昵称', score: 512 });
  assert.equal(state.phase, 'success');
  assert.equal(state.stale, false);

  // 成功后再点重试不会重复提交
  await flow.retry({ nickname: '改名后的昵称' });
  assert.equal(calls.length, 2, '已记录的对局不应重复提交');
});
