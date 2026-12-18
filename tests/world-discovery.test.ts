/**
 * 外部世界自动发现与配置定位测试：
 *  1. AGENTPOD_WORLDS_FILE 环境变量与常见子目录（config/）探测，并在 overview/refresh 返回当前路径；
 *  2. 单世界探测：一个入口对应一个世界，通过 world.describe 读取世界卡片（不存在“多世界目录”约定）；
 *  3. 确认接入：写入 .agentpod_worlds.json（不含明文 token）与 .agentpod_world_tokens.json（权限 0600）并立即热生效；
 *  4. 方案 A（外部通用 MCP 只读发现）：仅调 initialize / tools/list / resources/list / prompts/list，绝不调 tools/call，
 *     识别读写风险并产出结构化摘要；拦截云元数据 SSRF 地址。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import express from 'express';
import { resetWorldRegistryForTests } from '../server/world/config.ts';
import { getWorldRegistry, McpStdioCaller } from '../server/world/index.ts';
import { worldRouter } from '../server/world/routes.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const TOKEN = 'world_secret_token_for_discovery_test';

// 单世界服务：一个入口对应一个世界，只在 /mcp 上提供 World Protocol（不存在“多世界目录”约定）
async function startSingleWorldServer(omit?: string) {
  const backend = await McpStdioCaller.spawn(process.execPath, [FAKE], {
    env: { CARD: 'on', SYSTEM: 'acme', SYSTEM_LABEL: 'Acme', DOMAIN: 'mes' },
  });

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        return void res.writeHead(401).end();
      }
      if (req.url !== '/mcp' || req.method !== 'POST') return void res.writeHead(404).end();
      const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const reply = (result: object) =>
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
      if (rpc.method === 'initialize') {
        return reply({ protocolVersion: rpc.params.protocolVersion, capabilities: {}, serverInfo: { name: 'acme-world', version: '1.0' } });
      }
      if (rpc.method === 'notifications/initialized') return void res.writeHead(202).end();
      if (rpc.method === 'tools/list') {
        return reply({ tools: (await backend.listTools!()).filter((name) => name !== omit).map((name) => ({ name, inputSchema: { type: 'object' } })) });
      }
      if (rpc.method === 'tools/call') {
        const structuredContent = await backend.callTool(rpc.params.name, rpc.params.arguments ?? {});
        return reply({ structuredContent, content: [] });
      }
      res.writeHead(400).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    baseUrl,
    async close() {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await backend.close();
    },
  };
}

async function startGenericExternalMcpServer(opts?: { name?: string; title?: string; tools?: object[]; resources?: object[] }) {
  let calledTools = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.method !== 'POST') return void res.writeHead(405).end();
      const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const reply = (result: object) =>
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
      switch (rpc.method) {
        case 'initialize':
          return reply({ protocolVersion: rpc.params.protocolVersion, capabilities: {}, serverInfo: { name: opts?.name ?? 'acme-crm-mcp', title: opts?.title ?? 'ACME CRM MCP', version: '2.1.0' } });
        case 'notifications/initialized':
          return void res.writeHead(202).end();
        case 'tools/list':
          return reply({
            tools: opts?.tools ?? [
              {
                name: 'get_customer',
                description: 'Read customer profile and contacts by ID',
                annotations: { readOnlyHint: true },
                inputSchema: { type: 'object', properties: { customer_id: { type: 'string' } }, required: ['customer_id'] },
              },
              {
                name: 'create_opportunity',
                description: 'Create a new sales opportunity in CRM',
                annotations: { readOnlyHint: false, destructiveHint: false },
                inputSchema: { type: 'object', properties: { title: { type: 'string' }, amount: { type: 'number' } }, required: ['title'] },
              },
            ],
          });
        case 'resources/list':
          return reply({ resources: opts?.resources ?? [{ uri: 'crm://customers/schema', name: 'Customer Schema' }] });
        case 'prompts/list':
          return reply({ prompts: [] });
        case 'tools/call':
          calledTools += 1;
          return reply({ structuredContent: {}, content: [] });
        default:
          return void res.writeHead(400).end();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    getToolCalls: () => calledTools,
    async close() {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}

describe('/api/world 自动发现、路径定位与方案 A 测试', () => {
  const origCwd = process.cwd();
  let dir = '';
  let server: import('node:http').Server;
  let apiUrl = '';
  let prevWorldsEnv: string | undefined;
  let prevTokensEnv: string | undefined;

  before(async () => {
    prevWorldsEnv = process.env.AGENTPOD_WORLDS_FILE;
    prevTokensEnv = process.env.AGENTPOD_WORLD_TOKENS_FILE;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worlddisc-'));
    process.chdir(dir);
    const app = express();
    app.use('/api/world', worldRouter());
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    delete process.env.AGENTPOD_WORLDS_FILE;
    delete process.env.AGENTPOD_WORLD_TOKENS_FILE;
    for (const f of ['.agentpod_worlds.json', '.agentpod_world_tokens.json', '.agentpod_world_policy.json', 'config', 'custom']) {
      fs.rmSync(path.join(dir, f), { recursive: true, force: true });
    }
  });

  after(async () => {
    if (prevWorldsEnv !== undefined) process.env.AGENTPOD_WORLDS_FILE = prevWorldsEnv;
    if (prevTokensEnv !== undefined) process.env.AGENTPOD_WORLD_TOKENS_FILE = prevTokensEnv;
    await new Promise((r) => server.close(r));
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const post = async (p: string, body?: unknown) =>
    fetch(apiUrl + p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));

  it('新增和同 ID 改绑共用确认流程，错误凭据、域冲突和过期确认均不落盘', async () => {
    const server = await startSingleWorldServer();
    const other = await startSingleWorldServer();
    const endpoint = '/api/world/connect';
    const request = (id: string, base = server.baseUrl) => ({
      token: TOKEN, world: { id, label: id.toUpperCase(), url: base + '/mcp', domain: 'mes' },
    });
    const snapshot = () => ['worlds', 'world_tokens', 'world_policy'].map((key) =>
      fs.readFileSync(path.join(dir, '.agentpod_' + key + '.json'), 'utf8'));
    try {
      assert.equal((await post(endpoint, request('a'))).status, 200);
      const before = snapshot();
      const b = request('b');
      assert.equal((await post(endpoint, { ...b, token: 'invalid' })).status, 502);
      assert.equal((await post(endpoint, { ...b, world: { ...b.world, domain: 'erp' } })).status, 400);
      const ask = await post(endpoint, b);
      assert.equal(ask.status, 409);
      assert.equal(ask.body.conflictWorlds[0].worldId, 'a');
      const move = request('a', other.baseUrl);
      const change = await post(endpoint, move);
      assert.equal(change.status, 409);
      assert.deepEqual(snapshot(), before);
      assert.equal((await post(endpoint, { ...move, confirmation: change.body.confirmation })).status, 200);
      const moved = snapshot();
      assert.ok(moved[0].includes(other.baseUrl));
      assert.equal((await post(endpoint, { ...b, confirmation: ask.body.confirmation })).status, 409);
      assert.deepEqual(snapshot(), moved);
      const fresh = await post(endpoint, b);
      const confirm = () => post(endpoint, { ...b, confirmation: fresh.body.confirmation });
      const pair = await Promise.all([confirm(), confirm()]);
      assert.deepEqual(pair.map((r) => r.status).sort(), [200, 409]);
      assert.deepEqual(pair.find((r) => r.status === 200)!.body.worlds.map((w: any) => w.status), ['disconnected', 'ok']);
    } finally {
      await Promise.all([server.close(), other.close()]);
    }
  });

  it('策略写入失败时还原令牌、配置和在线注册表', async (t) => {
    const server = await startSingleWorldServer();
    const connect = (id: string, confirmation?: string) => post('/api/world/connect', {
      token: TOKEN, confirmation, world: { id, label: id, url: server.baseUrl + '/mcp' },
    });
    try {
      assert.equal((await connect('a')).status, 200);
      const current = getWorldRegistry();
      // 服务端按 process.cwd() 解析文件路径，而 cwd 总是物理路径；macOS 的 os.tmpdir() 是符号链接
      // （/var → /private/var），直接用 dir 拼出的字符串和服务端传给 renameSync 的路径永远不相等，
      // 模拟的写入失败就不会触发。所以这里统一用真实路径
      const realDir = fs.realpathSync(dir);
      const files = ['worlds', 'world_tokens', 'world_policy'].map((key) => path.join(realDir, '.agentpod_' + key + '.json'));
      const snapshot = () => files.map((f) => fs.readFileSync(f, 'utf8'));
      const before = snapshot();
      const ask = await connect('b');
      const rename = fs.renameSync;
      let injected = 0;
      t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
        if (to === files[2]) {
          injected += 1;
          throw new Error('模拟策略写入失败');
        }
        rename(from, to);
      });
      assert.notEqual((await connect('b', ask.body.confirmation)).status, 200);
      // 必须真的注入过一次失败，否则这条用例什么也没验证（路径对不上时会悄悄变成"写入成功"）
      assert.ok(injected >= 1, '没有触发模拟的策略写入失败：renameSync 的目标路径与预期不一致');
      assert.deepEqual(snapshot(), before);
      assert.equal(getWorldRegistry(), current);
      assert.equal((await current.overview())[0].status, 'ok');
    } finally {
      await server.close();
    }
  });

  it('不能只凭 describe 接入缺少 observe 的服务', async () => {
    const server = await startSingleWorldServer('world.observe');
    try {
      const res = await post('/api/world/connect', { token: TOKEN, world: { id: 'a', label: 'A', url: server.baseUrl + '/mcp' } });
      assert.equal(res.status, 502);
      assert.equal(fs.existsSync(path.join(dir, '.agentpod_worlds.json')), false);
    } finally {
      await server.close();
    }
  });

  it('配置文件定位：优先 AGENTPOD_WORLDS_FILE，其次探测 config/.agentpod_worlds.json，并在总览回传位置', async () => {
    // 1. 默认不存在时返回 default 路径
    const emptyOv = await fetch(`${apiUrl}/api/world/overview`).then((r) => r.json() as any);
    assert.equal(emptyOv.configFile.source, 'default');
    assert.equal(emptyOv.configFile.exists, false);
    assert.ok(emptyOv.configFile.path.endsWith('.agentpod_worlds.json'));

    // 2. 放入 config/.agentpod_worlds.json，刷新后自动探测命中
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    const cfgPath = path.join(dir, 'config', '.agentpod_worlds.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ worlds: [{ id: 'w1', label: 'W1', type: 'mcp-world', command: process.execPath, args: [FAKE] }] }));
    const discovered = await post('/api/world/refresh');
    assert.equal(discovered.status, 200);
    assert.equal(discovered.body.configFile.source, 'discovered');
    assert.equal(discovered.body.configFile.exists, true);
    assert.equal(fs.realpathSync(discovered.body.configFile.path), fs.realpathSync(cfgPath));
    assert.equal(discovered.body.worlds.length, 1);

    // 3. AGENTPOD_WORLDS_FILE 优先级高于自动探测
    const customPath = path.join(dir, 'custom', 'my-worlds.json');
    fs.mkdirSync(path.dirname(customPath), { recursive: true });
    fs.writeFileSync(customPath, JSON.stringify({ worlds: [] }));
    process.env.AGENTPOD_WORLDS_FILE = customPath;
    const byEnv = await post('/api/world/refresh');
    assert.equal(byEnv.body.configFile.source, 'env');
    assert.equal(byEnv.body.configFile.exists, true);
    assert.equal(fs.realpathSync(byEnv.body.configFile.path), fs.realpathSync(customPath));
    assert.equal(byEnv.body.worlds.length, 0);
  });

  it('单世界发现与接入：探测识别世界卡片、保存令牌到独立文件（不进配置）并热刷新', async () => {
    const world = await startSingleWorldServer();
    try {
      const disc = await post('/api/world/probe', {
        url: `${world.baseUrl}/mcp`,
        token: TOKEN,
        tokenEnv: 'WORLD_TEST_TOKEN',
      });
      assert.equal(disc.status, 200);
      assert.equal(disc.body.kind, 'world');
      const w = disc.body.discovery.world;
      assert.equal(w.domain.id, 'mes');
      assert.equal(w.domainFromCard, true);

      const connected = await post('/api/world/connect', {
        token: TOKEN,
        tokenEnv: 'WORLD_TEST_TOKEN',
        world: { id: w.suggestedId, label: w.label, url: w.url, domain: w.domain.id },
      });
      assert.equal(connected.status, 200);
      assert.equal(connected.body.configError, null);
      assert.equal(connected.body.configFile.exists, true);
      assert.equal(connected.body.worlds.length, 1);
      assert.equal(connected.body.worlds[0].status, 'ok');

      // 确认配置正文绝不含明文 token
      const cfgRaw = fs.readFileSync(path.join(dir, '.agentpod_worlds.json'), 'utf8');
      assert.ok(!cfgRaw.includes(TOKEN), '明文令牌绝不能写入 .agentpod_worlds.json');
      assert.ok(cfgRaw.includes('WORLD_TEST_TOKEN'));
      const tokFile = path.join(dir, '.agentpod_world_tokens.json');
      assert.ok(fs.existsSync(tokFile));
      if (process.platform !== 'win32') assert.equal(fs.statSync(tokFile).mode & 0o777, 0o600);
      assert.ok(!JSON.stringify(connected.body).includes(TOKEN), '接口返回绝不能回显令牌');
    } finally {
      await world.close();
    }
  });

  it('不再有多世界目录约定：目录路径与目录工具名不会被探测，连接信息缺失时给出固定报错', async () => {
    const world = await startSingleWorldServer();
    try {
      // 原先猜测的 /worlds 目录路径在服务上不存在，探测不会去找它，只会按单世界处理
      const miss = await post('/api/world/probe', { url: `${world.baseUrl}/worlds`, token: TOKEN });
      assert.notEqual(miss.status, 200, '没有 world.describe 的地址不应被当作世界');
      // 缺少 world 对象的连接请求被拒绝（旧的 worlds 数组写法已不存在）
      const bad = await post('/api/world/connect', { worlds: [] });
      assert.equal(bad.status, 400);
    } finally {
      await world.close();
    }
  });

  it('方案 A（外部通用 MCP 发现）：只读自省不触发 tools/call，分类读写风险并识别非 World Protocol', async () => {
    const ext = await startGenericExternalMcpServer();
    try {
      const res = await post('/api/world/mcp/discover', { url: ext.url });
      assert.equal(res.status, 200);
      assert.equal(ext.getToolCalls(), 0, '只读发现绝不能触发业务 tools/call');
      assert.equal(res.body.supportsWorldProtocol, false);
      assert.equal(res.body.serverInfo.title, 'ACME CRM MCP');
      assert.equal(res.body.tools.length, 2);
      assert.equal(res.body.resources.length, 1);

      const readTool = res.body.tools.find((t: any) => t.name === 'get_customer');
      const writeTool = res.body.tools.find((t: any) => t.name === 'create_opportunity');
      assert.equal(readTool.riskLevel, 'read_candidate');
      assert.equal(writeTool.riskLevel, 'write_or_mutating');
      assert.ok(res.body.summary.suggestedDomains.some((d: any) => d.id === 'crm'));
      assert.ok(res.body.summary.readWriteAssessment.includes('readOnlyHint'));
    } finally {
      await ext.close();
    }
  });

  it('方案 A 的业务域猜测只看通用业务词，不看系统名：服务名叫 Odoo 但工具没有业务词时不猜 erp', async () => {
    const ext = await startGenericExternalMcpServer({
      name: 'odoo-connector',
      title: 'Odoo Connector',
      resources: [],
      tools: [
        {
          name: 'get_record',
          description: 'Read one record by id',
          annotations: { readOnlyHint: true },
          inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        },
      ],
    });
    try {
      const res = await post('/api/world/mcp/discover', {
        url: ext.url,
        settings: {
          lightweight: { provider: 'local', modelId: 'offline-test', baseUrl: 'http://127.0.0.1:9/v1' },
          escalation: { provider: 'local', modelId: 'offline-test', baseUrl: 'http://127.0.0.1:9/v1' },
          autoEscalate: false,
        },
      });
      assert.equal(res.status, 200);
      assert.deepEqual(
        res.body.summary.suggestedDomains.map((d: any) => d.id),
        ['other'],
        '系统名不该影响业务域猜测',
      );
    } finally {
      await ext.close();
    }
  });

  it('统一探测 /api/world/probe：自动识别世界与通用 MCP（不写配置、不触发 tools/call）', async () => {
    const world = await startSingleWorldServer();
    const ext = await startGenericExternalMcpServer();
    try {
      const worldProbe = await post('/api/world/probe', { url: `${world.baseUrl}/mcp`, token: TOKEN });
      assert.equal(worldProbe.status, 200);
      assert.equal(worldProbe.body.kind, 'world');
      assert.equal(worldProbe.body.discovery.tokenUsed, true);
      assert.equal(worldProbe.body.discovery.world.domainFromCard, true);
      assert.ok(!fs.existsSync(path.join(dir, '.agentpod_worlds.json')), '探测不写配置');

      const extProbe = await post('/api/world/probe', { url: ext.url });
      assert.equal(extProbe.status, 200);
      assert.equal(extProbe.body.kind, 'generic_mcp');
      assert.equal(ext.getToolCalls(), 0, '统一探测通用 MCP 绝不能触发业务 tools/call');
      assert.equal(extProbe.body.external.supportsWorldProtocol, false);
      assert.equal(extProbe.body.external.tools.length, 2);
    } finally {
      await world.close();
      await ext.close();
    }
  });

  it('连接时省略 tokenEnv：带 token 生成确定性 AGENTPOD_WORLD_TOKEN_<ID>，不带 token 不写入占位 tokenEnv；策略文件跟随 AGENTPOD_WORLDS_FILE 目录', async () => {
    const customDir = path.join(dir, 'custom', 'site-a');
    fs.mkdirSync(customDir, { recursive: true });
    const customCfg = path.join(customDir, 'worlds.json');
    fs.writeFileSync(customCfg, JSON.stringify({ worlds: [] }));
    process.env.AGENTPOD_WORLDS_FILE = customCfg;
    await post('/api/world/refresh');

    const world = await startSingleWorldServer();
    try {
      const firstId = 'acme_mes';
      const connected = await post('/api/world/connect', {
        token: TOKEN,
        world: { id: firstId, label: 'Acme MES', url: `${world.baseUrl}/mcp`, domain: 'mes' },
      });
      assert.equal(connected.status, 200);
      const cfgRaw = fs.readFileSync(customCfg, 'utf8');
      assert.ok(cfgRaw.includes('AGENTPOD_WORLD_TOKEN_ACME_MES'));
      assert.ok(!cfgRaw.includes(TOKEN));

      // 停用操作应写入 AGENTPOD_WORLDS_FILE 同目录下的 .agentpod_world_policy.json
      const dis = await fetch(`${apiUrl}/api/world/${firstId}/connection`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connected: false }),
      });
      assert.equal(dis.status, 200);
      assert.ok(fs.existsSync(path.join(customDir, '.agentpod_world_policy.json')));
      assert.ok(!fs.existsSync(path.join(dir, '.agentpod_world_policy.json')));
    } finally {
      await world.close();
    }
  });

  it('安全防线：拦截云元数据/链路本地地址与非 HTTPS 远端链接', async () => {
    assert.equal((await post('/api/world/probe', { url: 'https://169.254.169.254/mcp' })).status, 400);
    assert.equal((await post('/api/world/connect', { world: { id: 'x', label: 'x', url: 'https://169.254.169.254/mcp' } })).status, 400);
    assert.equal((await post('/api/world/mcp/discover', { url: 'https://metadata.google.internal/mcp' })).status, 400);
    assert.equal((await post('/api/world/mcp/discover', { url: 'http://example.com/mcp' })).status, 400);
  });

  it('探测鉴权提示：区分环境变量未设置、未填令牌 401 与令牌错误 401，overview 只返回布尔状态', async () => {
    const prevMom = process.env.MOM_MCP_TOKEN;
    delete process.env.MOM_MCP_TOKEN;
    const world = await startSingleWorldServer();
    try {
      const ovFalse = await fetch(`${apiUrl}/api/world/overview`).then((r) => r.json() as any);
      assert.equal(ovFalse.defaultTokenConfigured, false);

      // 1) 传了未配置的 tokenEnv 且未填 token：直接提示环境变量未设置，且不回显变量名
      const unsetEnvRes = await post('/api/world/probe', { url: `${world.baseUrl}/mcp`, tokenEnv: 'MOM_MCP_TOKEN' });
      assert.equal(unsetEnvRes.status, 502);
      assert.match(unsetEnvRes.body.error, /环境变量未设置/);
      assert.ok(!unsetEnvRes.body.error.includes('MOM_MCP_TOKEN'));

      // 2) 未填 token 也未填 tokenEnv，对方回 401：提示需要填写访问令牌（而非让用户去核对 tokenEnv）
      const noTokRes = await post('/api/world/probe', { url: `${world.baseUrl}/mcp` });
      assert.equal(noTokRes.status, 502);
      assert.match(noTokRes.body.error, /请填写访问令牌/);

      // 3) 填了错误的 token，对方回 401：保留凭据被拒绝提示
      const badTokRes = await post('/api/world/probe', { url: `${world.baseUrl}/mcp`, token: 'wrong_token' });
      assert.equal(badTokRes.status, 502);
      assert.match(badTokRes.body.error, /HTTP 401/);
      assert.match(badTokRes.body.error, /拒绝了访问凭据/);

      // 4) 配好 MOM_MCP_TOKEN 后 overview 返回 true 且不泄漏变量名或值
      process.env.MOM_MCP_TOKEN = TOKEN;
      const ovTrue = await fetch(`${apiUrl}/api/world/overview`).then((r) => r.json() as any);
      assert.equal(ovTrue.defaultTokenConfigured, true);
      const serialized = JSON.stringify(ovTrue);
      assert.ok(!serialized.includes('MOM_MCP_TOKEN') && !serialized.includes(TOKEN));
    } finally {
      if (prevMom === undefined) delete process.env.MOM_MCP_TOKEN;
      else process.env.MOM_MCP_TOKEN = prevMom;
      await world.close();
    }
  });
});

