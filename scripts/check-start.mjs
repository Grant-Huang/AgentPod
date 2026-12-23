/**
 * 启动检查：用当前的 node 直接运行 server.ts，确认能监听并回答 /api/health，然后退出。
 *
 * 为什么需要：测试经 tsx 转译后运行，Node 原生去类型不支持的写法在测试里照样通过，
 * 到 `npm start` 才报错。在临时目录里存放运行时文件，不碰仓库里的本地状态。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const LIMIT_MS = 30_000;

/** 向系统要一个空闲端口，避免和本机正在运行的服务冲突 */
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

const port = await freePort();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentpod-start-'));
const env = {
  ...process.env,
  PORT: String(port),
  DISABLE_HMR: 'true',
  AGENTPOD_TASKS_FILE: path.join(tmp, 'tasks.json'),
  AGENTPOD_ROUTE_LOG_FILE: path.join(tmp, 'routes.json'),
};
// 只检查默认配置能否启动：去掉外部的登录、监听与平台端口设置，结果不随所在机器变化
for (const name of ['NGINX_PORT', 'AGENTPOD_HOST', 'AGENTPOD_TRUST_PROXY', 'AGENTPOD_COOKIE_SECURE']) env[name] = '';

const child = spawn(process.execPath, ['server.ts'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
child.stdout.on('data', (chunk) => (output += chunk));
child.stderr.on('data', (chunk) => (output += chunk));
let exited = false;
const closed = new Promise((resolve) => child.once('close', () => { exited = true; resolve(); }));

let healthy = false;
const deadline = Date.now() + LIMIT_MS;
while (!healthy && !exited && Date.now() < deadline) {
  // 服务还没监听时连接会被拒绝，稍等再试
  healthy = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
  if (!healthy) await new Promise((r) => setTimeout(r, 200));
}

if (!exited) child.kill('SIGKILL');
await closed;
fs.rmSync(tmp, { recursive: true, force: true });

if (!healthy) {
  console.error(`启动检查失败（Node ${process.version}）：/api/health 没有正常响应\n${output}`);
  process.exit(1);
}
console.log(`启动检查通过（Node ${process.version}）`);
