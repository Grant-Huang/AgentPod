/**
 * 设置页总览（/api/world/overview 的数据源）对"不可用"的世界要给出原因，联调时不必靠猜。
 *
 * 约束（和原因本身一样重要）：
 * 1. 原因是固定短语，**不含**命令、参数、环境变量名、地址、端口与令牌——设置页要发到公网；
 * 2. 原因**只给设置页**，不给模型：world_list 对连接类故障仍然不带 reason（模型不需要、也不该据此推理）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { resetWorldRegistryForTests } from '../server/world/config.ts';
import { publicFailureReason, WorldError } from '../server/world/errors.ts';
import { getWorldRegistry, runWorldTool } from '../server/world/index.ts';

const SECRET_ENV = 'AGENTPOD_TEST_SECRET_TOKEN_ENV_NAME';
const SECRET_FLAG = '--secret-flag-do-not-show';

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

describe('publicFailureReason：只放行固定文案', () => {
  it('传输层的固定短语原样给出', () => {
    assert.equal(publicFailureReason(new WorldError('WORLD_UNAVAILABLE', 'MCP 服务已退出')), 'MCP 服务已退出');
    assert.equal(publicFailureReason(new WorldError('INVALID_ARGUMENT', 'url 不是合法的地址')), 'url 不是合法的地址');
  });
  it('对方回包不符合协议：不转述对方内容', () => {
    const r = publicFailureReason(new WorldError('INVALID_SOURCE_RESPONSE', '世界服务回包不符合协议：对方塞了 secret-host.internal'));
    assert.equal(r, '世界服务返回的内容不符合协议');
  });
  it('非 WorldError、或其他错误码：原因未知，不透传原始文案', () => {
    assert.equal(publicFailureReason(new Error('ENOENT /home/secret/bin')), '原因未知');
    assert.equal(publicFailureReason(new WorldError('ACCESS_DENIED', '内部细节')), '原因未知');
    assert.equal(publicFailureReason('字符串'), '原因未知');
  });
});

describe('总览：不可用的世界带原因，且不泄漏连接信息', () => {
  const origCwd = process.cwd();
  let dir = '';
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldreason-'));
    process.chdir(dir);
  });
  afterEach(async () => {
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    delete process.env[SECRET_ENV];
    fs.rmSync(path.join(dir, '.agentpod_worlds.json'), { force: true });
    fs.rmSync(path.join(dir, '.agentpod_world_policy.json'), { force: true });
  });
  after(() => {
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const write = (worlds: unknown[]) => fs.writeFileSync(path.join(dir, '.agentpod_worlds.json'), JSON.stringify({ worlds }));

  it('子进程启动即退出（例如传了不存在的旗标）：给出"已退出"，不含命令与参数', async () => {
    // node 遇到不认识的旗标会立刻退出，和"传了不存在的旗标"是同一类故障
    write([{ id: 'dead', label: 'Dead', type: 'mcp-world', command: process.execPath, args: [SECRET_FLAG] }]);
    const [w] = await getWorldRegistry().overview();
    assert.equal(w.status, 'unavailable');
    assert.match(w.reason ?? '', /已退出/);
    const text = JSON.stringify(w);
    assert.ok(!text.includes(SECRET_FLAG) && !text.includes(process.execPath), text);
  });

  it('HTTP 世界连不上：给出具体原因，不含地址、端口与令牌', async () => {
    const port = await freePort();
    write([{ id: 'down', label: 'Down', type: 'mcp-world', url: `http://127.0.0.1:${port}/mcp`, tokenEnv: SECRET_ENV }]);
    process.env[SECRET_ENV] = 'tok_0123456789abcdef0123456789abcdef';
    const [w] = await getWorldRegistry().overview();
    assert.equal(w.status, 'unavailable');
    assert.match(w.reason ?? '', /连接被拒绝/);
    const text = JSON.stringify(w);
    assert.ok(!text.includes(String(port)) && !text.includes('127.0.0.1') && !text.includes('tok_') && !text.includes(SECRET_ENV), text);
  });

  it('令牌环境变量没设置：说明原因，但不带环境变量名', async () => {
    const port = await freePort();
    write([{ id: 'notoken', label: 'NoToken', type: 'mcp-world', url: `http://127.0.0.1:${port}/mcp`, tokenEnv: SECRET_ENV }]);
    const [w] = await getWorldRegistry().overview();
    assert.match(w.reason ?? '', /环境变量未设置/);
    assert.ok(!JSON.stringify(w).includes(SECRET_ENV), '变量名属于连接配置，不展示');
  });

  it('给模型的 world_list：连接类故障仍不带原因', async () => {
    const port = await freePort();
    write([{ id: 'down', label: 'Down', type: 'mcp-world', url: `http://127.0.0.1:${port}/mcp` }]);
    const r: any = await runWorldTool('world_list', {});
    const w = r.worlds.find((x: any) => x.world_id === 'down');
    assert.equal(w.unavailable, true);
    assert.ok(!('reason' in w), `模型不该看到连接细节：${JSON.stringify(w)}`);
  });
});
