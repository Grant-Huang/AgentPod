/**
 * 设置页用的世界接口（挂在 /api/world，已在登录守卫之内）。
 *
 * 设计约束（docs/WORLD_CARD_V1_1.md §5、§8）：
 *  - 连接只读：没有任何新增、修改、删除世界或命令的接口；世界清单只能改配置文件。
 *  - 只能收窄：唯一的写入口是"关闭 / 重新打开世界已提供的某项操作"和"确认来源变化"。
 *  - 不返回连接信息：命令、参数、环境变量都不出现在任何响应里。
 */
import express from 'express';
import {
  getWorldConfigMeta,
  getWorldRegistry,
  reloadWorldRegistry,
  saveDiscoveredHttpWorlds,
  worldConfigError,
  type HttpWorldEntry,
} from './config.ts';
import { ConnectionTestBusy, testWorldConnection } from './connectionTest.ts';
import { discoverExternalMcp, discoverMomWorlds } from './discovery.ts';
import { WorldError } from './errors.ts';
import { checkWorldUrl } from './httpCaller.ts';
import { runWorldTool } from './tools.ts';

const errBody = (e: unknown) => ({ error: e instanceof WorldError ? e.message : '请求失败' });

const TOKEN_ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function worldRouter(): express.Router {
  const r = express.Router();
  r.use(express.json({ limit: '64kb' }));

  /** 总览：状态 + 卡片 + 操作（含是否被关闭）+ 未确认的来源变化 + 当前定位到的配置文件路径。 */
  r.get('/overview', async (_req, res) => {
    try {
      res.json({
        worlds: await getWorldRegistry().overview(),
        configError: worldConfigError(),
        configFile: getWorldConfigMeta(),
      });
    } catch {
      res.status(500).json({ error: '读取世界总览失败' });
    }
  });

  /** 刷新全部世界适配器：重新定位并读取 .agentpod_worlds.json、关闭旧连接并重新握手读取最新能力卡片。 */
  r.post('/refresh', async (_req, res) => {
    try {
      const reg = await reloadWorldRegistry();
      res.json({
        worlds: await reg.overview(),
        configError: worldConfigError(),
        configFile: getWorldConfigMeta(),
        refreshedAt: new Date().toISOString(),
      });
    } catch {
      res.status(500).json({ error: '刷新世界适配器失败' });
    }
  });

  /** 探测默认来源 MOM-MCP 入口：一次性拉取多世界目录或单端点世界能力。 */
  r.post('/mom/discover', async (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url : '';
    const token = typeof req.body?.token === 'string' ? req.body.token : undefined;
    const tokenEnv = typeof req.body?.tokenEnv === 'string' ? req.body.tokenEnv.trim() || undefined : undefined;
    if (tokenEnv && !TOKEN_ENV_RE.test(tokenEnv)) {
      return void res.status(400).json({ error: 'tokenEnv 须为合法的环境变量名' });
    }
    try {
      const result = await discoverMomWorlds({ url, token, tokenEnv });
      res.json(result);
    } catch (e) {
      const status = e instanceof WorldError && e.code === 'INVALID_ARGUMENT' ? 400 : 502;
      res.status(status).json(errBody(e));
    }
  });

  /**
   * 确认接入发现到的 MOM-MCP 远端世界：仅接受 HTTP/HTTPS 链接（不接受 stdio command），
   * 原子写入定位到的 .agentpod_worlds.json（令牌保存在 .agentpod_world_tokens.json 0600），
   * 并立即热重载世界注册表返回最新总览。
   */
  r.post('/mom/connect', async (req, res) => {
    const rawWorlds = req.body?.worlds;
    if (!Array.isArray(rawWorlds) || rawWorlds.length === 0) {
      return void res.status(400).json({ error: '请至少选择一个要接入的世界' });
    }
    const sharedToken = typeof req.body?.token === 'string' && req.body.token.trim() ? req.body.token.trim() : undefined;
    const rawSharedEnv = typeof req.body?.tokenEnv === 'string' ? req.body.tokenEnv.trim() : undefined;
    if (rawSharedEnv && !TOKEN_ENV_RE.test(rawSharedEnv)) {
      return void res.status(400).json({ error: 'tokenEnv 须为合法的环境变量名' });
    }

    const entries: HttpWorldEntry[] = [];
    const tokenPatch: Record<string, string> = {};
    let derivedSharedEnv = rawSharedEnv;
    if (!derivedSharedEnv && sharedToken) {
      derivedSharedEnv = `AGENTPOD_WORLD_TOKEN_${Date.now().toString(36).toUpperCase()}`;
      tokenPatch[derivedSharedEnv] = sharedToken;
    } else if (derivedSharedEnv && sharedToken) {
      tokenPatch[derivedSharedEnv] = sharedToken;
    }

    for (const w of rawWorlds) {
      if (!w || typeof w !== 'object') return void res.status(400).json({ error: '世界配置项格式不正确' });
      const id = typeof w.id === 'string' ? w.id.trim() : '';
      const label = typeof w.label === 'string' ? w.label.trim() : '';
      const url = typeof w.url === 'string' ? w.url.trim() : '';
      const domain = typeof w.domain === 'string' && w.domain.trim() ? w.domain.trim() : undefined;
      const comparisonOf = typeof w.comparisonOf === 'string' && w.comparisonOf.trim() ? w.comparisonOf.trim() : undefined;
      const badUrl = checkWorldUrl(url);
      if (badUrl) return void res.status(400).json({ error: badUrl });

      const itemEnv = typeof w.tokenEnv === 'string' && w.tokenEnv.trim() ? w.tokenEnv.trim() : derivedSharedEnv;
      if (itemEnv && !TOKEN_ENV_RE.test(itemEnv)) {
        return void res.status(400).json({ error: 'tokenEnv 须为合法的环境变量名' });
      }
      entries.push({
        id,
        label,
        type: 'mcp-world',
        url,
        ...(itemEnv ? { tokenEnv: itemEnv } : {}),
        ...(domain ? { domain } : {}),
        ...(comparisonOf ? { comparisonOf } : {}),
      });
    }

    try {
      const reg = await saveDiscoveredHttpWorlds(entries, tokenPatch);
      res.json({
        worlds: await reg.overview(),
        configError: worldConfigError(),
        configFile: getWorldConfigMeta(),
        refreshedAt: new Date().toISOString(),
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : '保存世界配置失败';
      res.status(400).json({ error: msg });
    }
  });

  /** 方案 A：外部通用 MCP 只读发现与 Agent 总结（不持久化，不调用业务工具）。 */
  r.post('/mcp/discover', async (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url : '';
    const token = typeof req.body?.token === 'string' ? req.body.token : undefined;
    const tokenEnv = typeof req.body?.tokenEnv === 'string' ? req.body.tokenEnv.trim() || undefined : undefined;
    if (tokenEnv && !TOKEN_ENV_RE.test(tokenEnv)) {
      return void res.status(400).json({ error: 'tokenEnv 须为合法的环境变量名' });
    }
    try {
      const result = await discoverExternalMcp({
        url,
        token,
        tokenEnv,
        gatewaySettings: req.body?.settings,
      });
      res.json(result);
    } catch (e) {
      const status = e instanceof WorldError && e.code === 'INVALID_ARGUMENT' ? 400 : 502;
      res.status(status).json(errBody(e));
    }
  });

  /** 刷新单个世界适配器：清缓存并断开重连，向 MOM-MCP 重新拉取能力卡片与操作清单。 */
  r.post('/:worldId/refresh', async (req, res) => {
    try {
      const reg = getWorldRegistry();
      await reg.refresh(req.params.worldId);
      res.json({
        worlds: await reg.overview(),
        configError: worldConfigError(),
        configFile: getWorldConfigMeta(),
        refreshedAt: new Date().toISOString(),
      });
    } catch (e) {
      res.status(e instanceof WorldError && e.code === 'ACCESS_DENIED' ? 404 : 500).json(errBody(e));
    }
  });

  /** 模型实际看到的内容：就是 world_list / world_describe 两个工具的原样输出。 */
  r.get('/model-view', async (_req, res) => {
    try {
      const list: any = await runWorldTool('world_list', {});
      const worlds: Record<string, unknown> = {};
      for (const w of list.worlds ?? []) {
        if (!w.unavailable) worlds[w.world_id] = await runWorldTool('world_describe', { world_id: w.world_id });
      }
      res.json({ list, worlds });
    } catch {
      res.status(500).json({ error: '读取模型视图失败' });
    }
  });

  /** 关闭 / 重新打开某项操作：只能针对世界当前提供的操作。 */
  r.put('/:worldId/operations/:opId', async (req, res) => {
    const enabled = req.body?.enabled;
    if (typeof enabled !== 'boolean') return void res.status(400).json({ error: 'enabled 须为布尔值' });
    try {
      await getWorldRegistry().setOperationEnabled(req.params.worldId, req.params.opId, enabled);
      res.json({ ok: true });
    } catch (e) {
      const code = e instanceof WorldError ? e.code : '';
      // 世界不存在与无权同一种报错（ACCESS_DENIED），这里统一当作 404
      res.status(code === 'ACCESS_DENIED' ? 404 : code === 'INVALID_ARGUMENT' ? 404 : 400).json(errBody(e));
    }
  });

  /** 确认「我知道来源变了」：当前来源成为新基线。 */
  r.post('/:worldId/acknowledge-source', async (req, res) => {
    try {
      await getWorldRegistry().acknowledgeSource(req.params.worldId);
      res.json({ ok: true });
    } catch (e) {
      res.status(e instanceof WorldError && e.code === 'ACCESS_DENIED' ? 404 : 400).json(errBody(e));
    }
  });

  /** 测试连接：跑一遍一致性检查（只读）。 */
  r.post('/:worldId/test', async (req, res) => {
    try {
      const report = await testWorldConnection(req.params.worldId);
      if (!report) return void res.status(404).json({ error: '没有这个世界' });
      res.json({ report });
    } catch (e) {
      if (e instanceof ConnectionTestBusy) return void res.status(409).json({ error: e.message });
      res.status(500).json({ error: '测试失败' });
    }
  });

  return r;
}
