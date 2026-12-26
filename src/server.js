// 2048 小游戏后端：提供静态页面与得分排行榜接口（GET/POST /api/scores）。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createScoreStore, isValidNickname, isValidScore } from './store.js';

const ROOT_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PUBLIC_DIR = join(ROOT_DIR, 'public');
const SRC_DIR = join(ROOT_DIR, 'src');
const DEFAULT_SCORES_FILE = join(ROOT_DIR, 'data', 'scores.json');
const MAX_BODY_BYTES = 16 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('请求体过大'), { statusCode: 413 });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('请求体不是合法的 JSON'), { statusCode: 400 });
  }
}

// 只允许访问 public/ 下的静态文件，以及 src/ 下的同名 JS 模块
function resolveStaticPath(pathname) {
  if (pathname === '/' || pathname === '/index.html') return join(PUBLIC_DIR, 'index.html');
  const srcMatch = /^\/src\/([a-z0-9-]+\.js)$/.exec(pathname);
  if (srcMatch) return join(SRC_DIR, srcMatch[1]);
  const target = resolve(PUBLIC_DIR, pathname.replace(/^\/+/, ''));
  if (target !== PUBLIC_DIR && !target.startsWith(PUBLIC_DIR + sep)) return null;
  return target;
}

async function sendStaticFile(res, filePath, method) {
  let data;
  try {
    data = await readFile(filePath);
  } catch {
    return sendText(res, 404, '未找到资源');
  }
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[extname(filePath)] ?? 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': 'no-cache',
  });
  res.end(method === 'HEAD' ? undefined : data);
}

export function createApp({ scoresFile = process.env.SCORES_FILE || DEFAULT_SCORES_FILE } = {}) {
  const store = createScoreStore({ filePath: scoresFile });

  async function handleScores(req, res) {
    if (req.method === 'GET') {
      const scores = await store.list();
      return sendJson(res, 200, { scores });
    }
    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const nickname = typeof body.nickname === 'string' ? body.nickname.trim() : '';
      const { score } = body;
      const gameId = typeof body.gameId === 'string' && body.gameId.trim() ? body.gameId.trim() : null;
      if (!nickname) return sendJson(res, 400, { error: '昵称不能为空' });
      if (!isValidNickname(nickname)) return sendJson(res, 400, { error: '昵称长度不能超过 24 个字符' });
      if (!isValidScore(score)) return sendJson(res, 400, { error: '得分必须是不小于 0 的整数' });
      const { record, duplicate } = await store.add({ nickname, score, gameId });
      return sendJson(res, duplicate ? 200 : 201, { record });
    }
    res.setHeader('Allow', 'GET, POST');
    return sendJson(res, 405, { error: '不支持的请求方法' });
  }

  return async function handleRequest(req, res) {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      return sendText(res, 400, '请求路径不合法');
    }
    try {
      if (pathname === '/api/scores') return await handleScores(req, res);
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, '不支持的请求方法');
      const filePath = resolveStaticPath(pathname);
      if (!filePath) return sendText(res, 404, '未找到资源');
      return await sendStaticFile(res, filePath, req.method);
    } catch (error) {
      const status = error.statusCode ?? 500;
      if (status === 500) console.error('[server] 处理请求出错：', error);
      if (res.headersSent) return res.end();
      return sendJson(res, status, { error: status === 500 ? '服务器内部错误' : error.message });
    }
  };
}

export function createAppServer(options = {}) {
  const handler = createApp(options);
  return createServer((req, res) => {
    handler(req, res).catch((error) => {
      console.error('[server] 未捕获的错误：', error);
      if (!res.headersSent) sendJson(res, 500, { error: '服务器内部错误' });
    });
  });
}

export function startServer({ port = Number(process.env.PORT) || 3000, host = '127.0.0.1', ...options } = {}) {
  const server = createAppServer(options);
  return new Promise((resolveStart, rejectStart) => {
    server.once('error', rejectStart);
    server.listen(port, host, () => resolveStart(server));
  });
}
