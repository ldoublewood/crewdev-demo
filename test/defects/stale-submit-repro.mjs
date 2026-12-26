// 缺陷复现：连接很慢/失败时点击“新游戏”，上一局迟到的提交结果会作用到新一局，
// 导致“重试提交”把新一局的当前分数（而非最终分数）记录下来，新一局结束时反而不再提交。
// 运行：node --test test/defects/stale-submit-repro.mjs（断言失败即复现成功）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../../src/server.js';
import { FakeElement, createFakeDocument, waitFor } from '../helpers/fake-dom.js';

const KEY_CYCLE = ['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'];
let pageInstance = 0;

function playToGameOver(document, maxSteps = 5000) {
  for (let step = 0; step < maxSteps; step += 1) {
    document.pressKey(KEY_CYCLE[step % KEY_CYCLE.length]);
    if (document.getElementById('game-status').textContent.includes('游戏结束')) return step + 1;
  }
  throw new Error('未能在限定步数内结束对局');
}

test('新游戏进行中，上一局迟到的提交结果不应影响新一局', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acc-2048-defect-'));
  const server = await startServer({ port: 0, scoresFile: join(dir, 'scores.json') });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const realFetch = globalThis.fetch;
  const realDocument = globalThis.document;
  const realHTMLElement = globalThis.HTMLElement;
  const realRandom = Math.random;

  const posts = [];
  let releaseFirstPost = null;
  const firstPostGate = new Promise((resolve) => {
    releaseFirstPost = resolve;
  });

  globalThis.fetch = async (url, options = {}) => {
    const absolute = typeof url === 'string' && url.startsWith('/') ? `${baseUrl}${url}` : url;
    const method = (options.method ?? 'GET').toUpperCase();
    if (method === 'POST') {
      posts.push(JSON.parse(options.body));
      if (posts.length === 1) {
        // 第一局的提交卡住（模拟慢网络），随后以网络错误失败
        await firstPostGate;
        throw new TypeError('Failed to fetch');
      }
    }
    return realFetch(absolute, options);
  };

  try {
    const document = createFakeDocument();
    globalThis.document = document;
    globalThis.HTMLElement = FakeElement;
    pageInstance += 1;
    await import(`../../public/app.js?defect=${pageInstance}`);

    document.getElementById('nickname').value = '慢网络用户';
    playToGameOver(document);
    await waitFor(() => posts.length === 1, { message: '第一局结束时应自动提交' });

    // 提交还在飞行中，用户点击“新游戏”开始新一局
    document.getElementById('new-game').dispatch('click');
    assert.equal(document.getElementById('score').textContent, '0');

    // 上一局的提交此时才以失败告终
    releaseFirstPost();
    await waitFor(() => document.getElementById('submit-status').textContent.includes('提交失败'), {
      message: '上一局的失败提示出现',
    });

    // 缺陷表现：新一局刚开始，页面就弹出上一局的失败提示和重试入口
    assert.equal(
      document.getElementById('submit-area').hidden,
      true,
      '新一局刚开始，不应显示上一局的提交结果/重试入口',
    );
  } finally {
    globalThis.fetch = realFetch;
    globalThis.document = realDocument;
    globalThis.HTMLElement = realHTMLElement;
    Math.random = realRandom;
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('上一局失败提示的重试入口会把新一局未结束的分数记录下来，导致新一局最终分数丢失', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acc-2048-defect2-'));
  const server = await startServer({ port: 0, scoresFile: join(dir, 'scores.json') });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const realFetch = globalThis.fetch;
  const realDocument = globalThis.document;
  const realHTMLElement = globalThis.HTMLElement;

  const posts = [];
  let releaseFirstPost = null;
  const firstPostGate = new Promise((resolve) => {
    releaseFirstPost = resolve;
  });

  globalThis.fetch = async (url, options = {}) => {
    const absolute = typeof url === 'string' && url.startsWith('/') ? `${baseUrl}${url}` : url;
    const method = (options.method ?? 'GET').toUpperCase();
    if (method === 'POST') {
      posts.push(JSON.parse(options.body));
      if (posts.length === 1) {
        await firstPostGate;
        throw new TypeError('Failed to fetch');
      }
    }
    return realFetch(absolute, options);
  };

  try {
    const document = createFakeDocument();
    globalThis.document = document;
    globalThis.HTMLElement = FakeElement;
    pageInstance += 1;
    await import(`../../public/app.js?defect=${pageInstance}`);

    document.getElementById('nickname').value = '慢网络用户';
    playToGameOver(document);
    await waitFor(() => posts.length === 1);

    document.getElementById('new-game').dispatch('click');
    releaseFirstPost();
    await waitFor(() => document.getElementById('submit-status').textContent.includes('提交失败'));

    const retry = document.getElementById('submit-retry');
    assert.equal(retry.hidden, false, '上一局失败后页面上出现了重试入口');
    retry.dispatch('click');
    await waitFor(() => document.getElementById('submit-status').textContent === '成绩已记录');

    // 继续把新一局打完
    playToGameOver(document);
    const finalScore = Number(document.getElementById('score').textContent);
    await new Promise((resolve) => setTimeout(resolve, 80));

    const stored = await realFetch(`${baseUrl}/api/scores`).then((res) => res.json());
    assert.ok(
      stored.scores.some((record) => record.score === finalScore),
      `新一局最终分数 ${finalScore} 应被记录，实际记录：${JSON.stringify(stored.scores.map((r) => [r.nickname, r.score]))}，POST 次数：${posts.length}`,
    );
  } finally {
    globalThis.fetch = realFetch;
    globalThis.document = realDocument;
    globalThis.HTMLElement = realHTMLElement;
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
