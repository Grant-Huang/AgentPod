/**
 * 设置页用的世界接口（挂在 /api/world，已在登录守卫之内）。
 *
 * 设计约束（docs/WORLD_CARD_V1_1.md §5、§8）：
 *  - 世界清单本身只能改配置文件，或经「发现并接入」写入（只增改 HTTP 世界，没有删除世界或命令的接口）。
 *  - 对已配置世界只能收窄：写入口是"关闭 / 重新打开某项操作"、"断开 / 重新连接某个世界"和"确认来源变化"；
 *    这些都只写策略文件，"重新打开 / 重新连接"只是撤销自己之前的收窄，不会让没配置的东西出现。
 *  - 不返回连接信息：命令、参数、环境变量都不出现在任何响应里。
 *  - 部署锁（AGENTPOD_WORLD_LOCK=1，见 lock.ts）：连接 / 断开 / 切换、新增世界、写令牌这几个入口在服务端直接 403。
 */
import express from 'express';
import { DEFAULT_MOM_MCP_TOKEN_ENV } from '../../src/shared/worldDomains.ts';
import {
  getWorldConfigMeta,
  getWorldRegistry,
  reloadWorldRegistry,
  bindWorld,
  resolveWorldToken,
  worldConfigError,
  type HttpWorldEntry,
} from './config.ts';
import { ConnectionTestBusy, testWorldConnection } from './connectionTest.ts';
import { listLogicalCalls, summarizeCallMetrics } from './callBudget.ts';
import { discoverExternalMcp, probeExternalSystem } from './discovery.ts';
import { publicFailureReason, WorldError } from './errors.ts';
import { checkWorldUrl } from './httpCaller.ts';
import { JsonFileError } from '../jsonFile.ts';
import { WORLD_LOCKED_MESSAGE, worldBindingLocked } from './lock.ts';
import { runWorldTool } from './tools.ts';
import { analysisClockNow, lookupCalendarForWorld } from './siteCalendar.ts';
import { relativeWindowToWire, resolveWorldRelativeWindow } from '../../src/shared/worldTime.ts';

/** 只透出文案由我们写死的错误；其他异常不带细节 */
const errBody = (e: unknown) => ({ error: e instanceof WorldError || e instanceof JsonFileError ? e.message : '请求失败' });

const TOKEN_ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 部署锁中间件：加在会改变“谁和 AgentPod 对接”的入口前面。 */
const requireUnlocked: express.RequestHandler = (_req, res, next) => {
  if (worldBindingLocked()) return void res.status(403).json({ error: WORLD_LOCKED_MESSAGE, locked: true });
  next();
};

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
        bindingLocked: worldBindingLocked(),
        defaultTokenConfigured: Boolean(resolveWorldToken(DEFAULT_MOM_MCP_TOKEN_ENV)),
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
        bindingLocked: worldBindingLocked(),
        defaultTokenConfigured: Boolean(resolveWorldToken(DEFAULT_MOM_MCP_TOKEN_ENV)),
        refreshedAt: new Date().toISOString(),
      });
    } catch {
      res.status(500).json({ error: '刷新世界适配器失败' });
    }
  });

  /** 统一只读探测：自动判断入口是 World Protocol 世界还是通用 MCP（方案 A）。 */
  r.post('/probe', requireUnlocked, async (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url : '';
    const token = typeof req.body?.token === 'string' ? req.body.token : undefined;
    const tokenEnv = typeof req.body?.tokenEnv === 'string' ? req.body.tokenEnv.trim() || undefined : undefined;
    if (tokenEnv && !TOKEN_ENV_RE.test(tokenEnv)) {
      return void res.status(400).json({ error: 'tokenEnv 须为合法的环境变量名' });
    }
    try {
      const result = await probeExternalSystem({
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

  /**
   * 确认接入探测到的一个远端世界：仅接受 HTTP/HTTPS 链接（不接受 stdio command），
   * 原子写入定位到的 .agentpod_worlds.json（令牌保存在 .agentpod_world_tokens.json 0600），
   * 并立即热重载世界注册表返回最新总览。一次只接入一个世界。
   */
  r.post('/connect', requireUnlocked, async (req, res) => {
    const w = req.body?.world;
    if (!w || typeof w !== 'object' || Array.isArray(w)) {
      return void res.status(400).json({ error: '请提供要接入的世界' });
    }
    const sharedToken = typeof req.body?.token === 'string' && req.body.token.trim() ? req.body.token.trim() : undefined;
    const rawEnv = typeof req.body?.tokenEnv === 'string' ? req.body.tokenEnv.trim() : undefined;
    if (rawEnv && !TOKEN_ENV_RE.test(rawEnv)) {
      return void res.status(400).json({ error: 'tokenEnv 须为合法的环境变量名' });
    }

    const id = typeof w.id === 'string' ? w.id.trim() : '';
    const label = typeof w.label === 'string' ? w.label.trim() : '';
    const url = typeof w.url === 'string' ? w.url.trim() : '';
    const domain = typeof w.domain === 'string' && w.domain.trim() ? w.domain.trim() : undefined;
    const badUrl = checkWorldUrl(url);
    if (badUrl) return void res.status(400).json({ error: badUrl });

    // 只给了令牌、没给变量名时，按世界 ID 派生一个变量名，令牌写进受保护的令牌文件
    let tokenEnv = rawEnv;
    if (!tokenEnv && sharedToken) {
      const suffix = id.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase() || 'DEFAULT';
      tokenEnv = `AGENTPOD_WORLD_TOKEN_${suffix}`.slice(0, 64);
    }

    const entry: HttpWorldEntry = {
      id,
      label,
      type: 'mcp-world',
      url,
      ...(tokenEnv ? { tokenEnv } : {}),
      ...(domain ? { domain } : {}),
    };

    try {
      const result = await bindWorld(entry, sharedToken, req.body.confirmation);
      if (!result.ok) return void res.status(409).json(result);
      res.json({
        worlds: result.worlds,
        configError: worldConfigError(),
        configFile: getWorldConfigMeta(),
        refreshedAt: new Date().toISOString(),
      });
    } catch (e) {
      const upstream = e instanceof WorldError && ['INVALID_SOURCE_RESPONSE', 'WORLD_UNAVAILABLE'].includes(e.code);
      res.status(upstream ? 502 : 400).json({ error: upstream ? publicFailureReason(e) : errBody(e).error });
    }
  });

  /** 方案 A：外部通用 MCP 只读发现与 Agent 总结（不持久化，不调用业务工具）。 */
  r.post('/mcp/discover', requireUnlocked, async (req, res) => {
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
        bindingLocked: worldBindingLocked(),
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

  /**
   * 连接 / 断开某个已配置的世界（只写策略文件，可逆）。
   *  - 断开：立刻生效，世界从模型视野里消失，同业务域的另一个世界马上恢复。
   *  - 连接：同业务域已有别的权威来源时返回 409 + needsReplace，不改任何状态；携带 replace:true 和本次 confirmation 才切换。
   *  - 连不上的世界不会被标成已连接：保持断开并返回固定短语的原因。
   */
  r.put('/:worldId/connection', requireUnlocked, async (req, res) => {
    const connected = req.body?.connected;
    const replace = req.body?.replace;
    if (typeof connected !== 'boolean') return void res.status(400).json({ error: 'connected 须为布尔值' });
    if (replace !== undefined && typeof replace !== 'boolean') return void res.status(400).json({ error: 'replace 须为布尔值' });
    try {
      const reg = getWorldRegistry();
      if (!connected) {
        await reg.disconnect(req.params.worldId);
        return void res.json({ ok: true, connected: false });
      }
      const r = await bindWorld(req.params.worldId, undefined, replace === true ? req.body.confirmation : undefined);
      if (!r.ok) return void res.status(409).json(r);
      res.json({ ok: true, connected: true, replaced: r.replaced });
    } catch (e) {
      const code = e instanceof WorldError ? e.code : '';
      // 世界不存在与无权同一种报错（ACCESS_DENIED），这里统一当作 404；握手失败给固定短语的原因
      // 对方回包的文字不可信：握手失败（连不上、回包不合协议）一律只给 publicFailureReason 的固定短语
      const upstream = code === 'WORLD_UNAVAILABLE' || code === 'INVALID_SOURCE_RESPONSE';
      res.status(code === 'ACCESS_DENIED' ? 404 : upstream ? 502 : 400).json({ error: upstream ? publicFailureReason(e) : errBody(e).error });
    }
  });

  /**
   * 单产线确认：部署方声明当前来源的运行里只有这一条产线，班次达成据此把运行级合格量当作本线。
   * 改的是对数据的解读，加部署锁；line 为 null 时撤销。
   */
  r.put('/:worldId/single-line', requireUnlocked, async (req, res) => {
    const line = req.body?.line;
    if (line !== null && (typeof line !== 'string' || !line.trim() || line.length > 128)) {
      return void res.status(400).json({ error: 'line 须为产线名或 null' });
    }
    try {
      await getWorldRegistry().setSingleLine(req.params.worldId, line === null ? null : line.trim());
      res.json({ ok: true });
    } catch (e) {
      res.status(e instanceof WorldError && e.code === 'ACCESS_DENIED' ? 404 : 400).json(errBody(e));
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

  /** 当前站点班次。用服务端此刻，不接受浏览器时区。缺配置时返回不可用原因。 */
  r.get('/shift-window', async (req, res) => {
    const worldId = typeof req.query.world_id === 'string' ? req.query.world_id : '';
    if (!worldId) return void res.status(400).json({ error: 'world_id 必填' });
    try {
      const caps = await getWorldRegistry().capabilities(worldId);
      const lookup = lookupCalendarForWorld(worldId);
      const window = resolveWorldRelativeWindow({
        bindingMode: caps.binding?.timeBasis.mode,
        calendar: lookup.calendar,
        serverNow: analysisClockNow().toISOString(),
      });
      const relative = relativeWindowToWire(window);
      if (lookup.reason) {
        const unavailable = { kind: 'unavailable', reason: lookup.reason };
        relative.current_shift = unavailable;
        relative.previous_shift = unavailable;
      }
      res.json({ world_id: worldId, relative_window: relative });
    } catch (e) {
      res.status(e instanceof WorldError && e.code === 'ACCESS_DENIED' ? 404 : 400).json(errBody(e));
    }
  });

  /** 只读调用的脱敏基线：首轮接入率、首次/最终成功率、拒绝、空集、超时、P95 与样本量。 */
  r.get('/call-metrics', (_req, res) => {
    res.json({ metrics: summarizeCallMetrics(), calls: listLogicalCalls() });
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
