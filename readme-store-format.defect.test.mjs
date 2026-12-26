// 文档准确性检查：README 声称 data/scores.json “以 JSON 数组保存每条得分记录”。
// 这里按文档描述写出一个真实成绩，再核对磁盘文件结构是否与文档一致。
// 运行：node --test readme-store-format.defect.test.mjs（当前应失败，用于复现缺陷）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createScoreStore } from './src/store.js';

test('README 描述的成绩文件结构应与实际写出的文件一致（JSON 数组）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'scores-format-'));
  try {
    const filePath = join(dir, 'scores.json');
    const store = createScoreStore({ filePath });
    await store.add({ nickname: '小明', score: 128 });
    const raw = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    assert.ok(
      Array.isArray(parsed),
      `README 说该文件以 JSON 数组保存成绩，实际顶层结构为：${
        Array.isArray(parsed) ? 'array' : typeof parsed
      }（键：${Object.keys(parsed).join(', ')}）`,
    );
    assert.equal(parsed[0].nickname, '小明');
    assert.equal(parsed[0].score, 128);
    assert.equal(typeof parsed[0].id, 'string');
    assert.equal(typeof parsed[0].createdAt, 'string');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
