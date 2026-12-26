// 启动 2048 小游戏服务：node server.js
import { startServer } from './src/server.js';

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '127.0.0.1';

startServer({ port, host })
  .then(() => {
    console.log(`2048 小游戏已启动：http://localhost:${port}`);
  })
  .catch((error) => {
    console.error('启动失败：', error);
    process.exitCode = 1;
  });
