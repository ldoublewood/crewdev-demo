// 得分存储单元测试：排序、同分保留、持久化、按 gameId 去重（AC-3、AC-4、AC-5）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScoreStore, isValidNickname, isValidScore, sortScores } from '../src/store.js';

async function withTempFile(run) {
  const dir = await mkdtemp(join(tmpdir(), 'game2048-store-'));
  try {
    await run(join(dir, 'scores.json'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('list 按分数从高到低排序，同分记录全部保留', async () => {
  await withTempFile(async (filePath) => {
    const store = createScoreStore({ filePath });
    assert.deepEqual(await store.list(), []);

    await store.add({ nickname: '甲', score: 100, gameId: 'g1' });
    await store.add({ nickname: '乙', score: 300, gameId: 'g2' });
    await store.add({ nickname: '丙', score: 300, gameId: 'g3' });
    await store.add({ nickname: '丁', score: 0, gameId: 'g4' });

    const scores = await store.list();
    assert.deepEqual(
      scores.map((record) => [record.nickname, record.score]),
      [
        ['乙', 300],
        ['丙', 300],
        ['甲', 100],
        ['丁', 0],
      ],
    );
    for (const record of scores) {
      assert.ok(record.id);
      assert.ok(record.createdAt);
    }
  });
});

test('记录写入 JSON 文件，新实例加载后依然存在', async () => {
  await withTempFile(async (filePath) => {
    const store = createScoreStore({ filePath });
    await store.add({ nickname: '持久化用户', score: 2048, gameId: 'g-1' });
    await store.add({ nickname: '旁观者', score: 12 });

    const raw = JSON.parse(await readFile(filePath, 'utf8'));
    assert.equal(raw.scores.length, 2);

    const reopened = createScoreStore({ filePath });
    const scores = await reopened.list();
    assert.equal(scores.length, 2);
    assert.equal(scores[0].nickname, '持久化用户');
    assert.equal(scores[0].score, 2048);
  });
});

test('相同 gameId 重复提交只产生一条记录', async () => {
  await withTempFile(async (filePath) => {
    const store = createScoreStore({ filePath });
    const first = await store.add({ nickname: '甲', score: 64, gameId: 'same-round' });
    const second = await store.add({ nickname: '甲', score: 64, gameId: 'same-round' });

    assert.equal(first.duplicate, false);
    assert.equal(second.duplicate, true);
    assert.equal(second.record.id, first.record.id);
    assert.equal((await store.list()).length, 1);

    // 不同对局的相同分数必须分别保留
    await store.add({ nickname: '甲', score: 64, gameId: 'other-round' });
    assert.equal((await store.list()).length, 2);
  });
});

test('带空格的昵称会被去除首尾空白后保存', async () => {
  await withTempFile(async (filePath) => {
    const store = createScoreStore({ filePath });
    const { record } = await store.add({ nickname: '  小明  ', score: 32 });
    assert.equal(record.nickname, '小明');
  });
});

test('sortScores 不修改原数组，且同分按先记录在前', () => {
  const records = [
    { id: 'a', nickname: 'A', score: 10, createdAt: '2024-01-01T00:00:02.000Z' },
    { id: 'b', nickname: 'B', score: 20, createdAt: '2024-01-01T00:00:01.000Z' },
    { id: 'c', nickname: 'C', score: 10, createdAt: '2024-01-01T00:00:01.000Z' },
  ];
  const sorted = sortScores(records);
  assert.deepEqual(sorted.map((r) => r.id), ['b', 'c', 'a']);
  assert.deepEqual(records.map((r) => r.id), ['a', 'b', 'c']);
});

test('昵称与得分校验规则', () => {
  assert.ok(isValidNickname('小明'));
  assert.equal(isValidNickname('   '), false);
  assert.equal(isValidNickname(''), false);
  assert.equal(isValidNickname(null), false);
  assert.equal(isValidNickname('x'.repeat(25)), false);

  assert.ok(isValidScore(0), '0 分是合法得分');
  assert.ok(isValidScore(2048));
  assert.equal(isValidScore(-1), false);
  assert.equal(isValidScore(1.5), false);
  assert.equal(isValidScore('100'), false);
  assert.equal(isValidScore(NaN), false);
});
