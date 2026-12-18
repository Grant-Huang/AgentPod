/**
 * 外部世界与通用 MCP 自动发现引擎（World Protocol 单世界发现 + 第三方 MCP 只读审计与 Agent 总结）。
 *
 * 一个入口地址对应一个世界：握手后调用 world.describe 读取能力卡片。
 * 没有“多世界目录”约定：协议里没定义，也没有任何真实服务提供，不再猜测目录路径或目录工具。
 *
 * 安全约束：
 *  - URL 必须通过 checkWorldUrl（非回环强制 HTTPS，拦截云元数据/链路本地地址，禁止凭据与查询串）。
 *  - 所有 HTTP 请求禁止跟随重定向（redirect: 'error'），有严格超时与响应体大小上限。
 *  - 通用外部 MCP 发现阶段仅执行只读自省（initialize / tools/list / resources/list / prompts/list），
 *    绝不触发任何业务 tools/call，亦不持久化到世界配置。
 *  - 令牌绝不进入日志、响应 URL 或错误文案。
 */
import { DEFAULT_GATEWAY_SETTINGS, type GatewaySettings } from '../../src/shared/types.ts';
import { domainIsExclusive, isKnownWorldDomain, worldDomainLabel } from '../../src/shared/worldDomains.ts';
import { invokeGatewayModel } from '../gateway.ts';
import { resolveWorldToken } from './config.ts';
import { WorldError } from './errors.ts';
import { checkWorldUrl, McpHttpCaller } from './httpCaller.ts';
import type { DetailedToolInfo, McpPromptInfo, McpResourceInfo } from './mcpCommon.ts';
import { checkProtocolTools, McpWorldClient } from './protocolClient.ts';
import type { WorldCapabilities } from './types.ts';

const DISCOVERY_TIMEOUT_MS = 10_000;

export interface DiscoveredWorld {
  suggestedId: string;
  label: string;
  url: string;
  domain?: { id: string; label: string };
  /** 业务域是否来自世界详细卡片（为 true 时配置不可与之冲突） */
  domainFromCard?: boolean;
  source?: { system: string; label: string; instance?: string };
  accessMode?: 'read_only' | 'evented' | 'writable';
  operationsCount?: number;
  cardVersion?: string;
}

export interface WorldDiscoveryResult {
  entryUrl: string;
  world: DiscoveredWorld;
  notes: string[];
  /** 本次探测是否实际携带了令牌（无令牌探测成功时不应强写占位 tokenEnv） */
  tokenUsed?: boolean;
}

export interface McpToolAudit {
  name: string;
  description?: string;
  requiredParams: string[];
  paramNames: string[];
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  riskLevel: 'read_candidate' | 'write_or_mutating' | 'unknown';
}

export interface ExternalMcpAgentSummary {
  systemOverview: string;
  suggestedDomains: Array<{ id: string; label: string; reason: string }>;
  capabilitiesSummary: string[];
  readWriteAssessment: string;
  worldProtocolGap: string;
  integrationRecommendation: string;
  summarySource: 'agent' | 'heuristic';
}

export interface ExternalMcpDiscoveryResult {
  url: string;
  serverInfo: { name?: string; title?: string; version?: string } | null;
  supportsWorldProtocol: boolean;
  tools: McpToolAudit[];
  resources: McpResourceInfo[];
  prompts: McpPromptInfo[];
  summary: ExternalMcpAgentSummary;
}

function assertValidUrl(raw: string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) throw new WorldError('INVALID_ARGUMENT', '请输入有效的服务链接');
  const bad = checkWorldUrl(trimmed);
  if (bad) throw new WorldError('INVALID_ARGUMENT', bad);
  return trimmed;
}

const slugWorldId = (raw: string, fallback: string): string => {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return cleaned || fallback;
};

function toDiscoveredWorldFromCaps(
  suggestedId: string,
  fallbackLabel: string,
  url: string,
  caps: WorldCapabilities,
): DiscoveredWorld {
  const card = caps.card;
  return {
    suggestedId,
    label: card?.source ? (card.source.instance ? `${card.source.label}（${card.source.instance}）` : `${card.source.label}（${card.domain.label}）`) : fallbackLabel,
    url,
    ...(card?.domain ? { domain: { id: card.domain.id, label: card.domain.label }, domainFromCard: true } : {}),
    ...(card?.source
      ? {
          source: {
            system: card.source.system,
            label: card.source.label,
            ...(card.source.instance ? { instance: card.source.instance } : {}),
          },
        }
      : {}),
    accessMode: caps.accessMode,
    operationsCount: card?.operations.length ?? caps.objectTypes.length,
    ...(card ? { cardVersion: card.cardVersion } : {}),
  };
}

function resolveDiscoveryToken(params: { token?: string; tokenEnv?: string }): string | undefined {
  const direct = params.token?.trim();
  if (direct) return direct;
  const envName = params.tokenEnv?.trim();
  if (!envName) return undefined;
  const fromEnv = resolveWorldToken(envName);
  if (!fromEnv) {
    throw new WorldError(
      'WORLD_UNAVAILABLE',
      '访问令牌所需的环境变量未设置：请直接在「访问令牌」中填写，或先在服务端配置对应环境变量',
    );
  }
  return fromEnv;
}

function normalizeDiscoveryAuthError(err: unknown, hasToken: boolean): unknown {
  if (!hasToken && err instanceof WorldError && err.message.includes('HTTP 401')) {
    return new WorldError('WORLD_UNAVAILABLE', '目标服务需要访问凭据（HTTP 401）：请填写访问令牌后再探测');
  }
  return err;
}

/**
 * 发现一个 World Protocol 世界：握手后调用 world.describe 读取能力卡片。
 * 一个入口地址对应一个世界；对方没有实现 world.describe 时抛错，由调用方决定是否按通用 MCP 处理。
 */
export async function discoverWorld(params: {
  url: string;
  token?: string;
  tokenEnv?: string;
}): Promise<WorldDiscoveryResult> {
  const entryUrl = assertValidUrl(params.url);
  const token = resolveDiscoveryToken(params);

  let caller: McpHttpCaller | null = null;
  try {
    try {
      caller = await McpHttpCaller.connect(entryUrl, { token, requestTimeoutMs: DISCOVERY_TIMEOUT_MS });
    } catch (e) {
      throw normalizeDiscoveryAuthError(e, Boolean(token));
    }
    const serverInfo = caller.getServerInfo();
    const toolNames = await caller.listTools();
    if (!toolNames.includes('world.describe')) {
      throw new WorldError('INVALID_SOURCE_RESPONSE', '该链接没有暴露 world.describe，不是 World Protocol 世界');
    }
    const caps = await new McpWorldClient(caller).capabilities();
    checkProtocolTools(caps, toolNames);
    const hostHint = new URL(entryUrl).hostname.split('.')[0] || 'world';
    const baseSlug = slugWorldId(caps.card?.source.system || serverInfo?.title || serverInfo?.name || hostHint, 'world');
    const domainPart = caps.card?.domain.id ? `_${slugWorldId(caps.card.domain.id, 'world')}` : '';
    const suggestedId = slugWorldId(`${baseSlug}${domainPart}`, 'world');
    return {
      entryUrl,
      world: toDiscoveredWorldFromCaps(suggestedId, serverInfo?.title || serverInfo?.name || '外部世界', entryUrl, caps),
      notes: [],
      tokenUsed: Boolean(token),
    };
  } finally {
    await caller?.close().catch(() => {});
  }
}

// ───────────────────── 方案 A：外部通用 MCP 只读发现与 Agent 总结 ─────────────────────

const MUTATING_TOOL_RE =
  /^(create|update|upsert|delete|remove|drop|write|set|put|post|patch|execute|run|trigger|send|submit|approve|cancel|close|modify|edit|add|insert|transfer|adjust|assign)[_.-]|(?:_|-)(create|update|delete|remove|write|set|execute|cancel|approve|submit)$/i;
const READ_TOOL_RE =
  /^(get|list|read|find|search|query|describe|inspect|fetch|lookup|count|summary|check|verify|world\.(?:describe|observe|query|subscribe))[_.$-]?/i;

function classifyToolRisk(t: DetailedToolInfo): McpToolAudit {
  const schemaProps =
    t.inputSchema && typeof t.inputSchema.properties === 'object' && t.inputSchema.properties
      ? Object.keys(t.inputSchema.properties as Record<string, unknown>).slice(0, 12)
      : [];
  const requiredParams = Array.isArray(t.inputSchema?.required)
    ? t.inputSchema.required.filter((x): x is string => typeof x === 'string').slice(0, 12)
    : [];

  let riskLevel: McpToolAudit['riskLevel'] = 'unknown';
  if (t.annotations?.destructiveHint === true || t.annotations?.readOnlyHint === false || MUTATING_TOOL_RE.test(t.name)) {
    riskLevel = 'write_or_mutating';
  } else if (t.annotations?.readOnlyHint === true || READ_TOOL_RE.test(t.name)) {
    riskLevel = 'read_candidate';
  }

  return {
    name: t.name,
    ...(t.description ? { description: t.description.slice(0, 280) } : {}),
    requiredParams,
    paramNames: schemaProps,
    ...(t.annotations?.readOnlyHint !== undefined ? { readOnlyHint: t.annotations.readOnlyHint } : {}),
    ...(t.annotations?.destructiveHint !== undefined ? { destructiveHint: t.annotations.destructiveHint } : {}),
    riskLevel,
  };
}

function buildHeuristicSummary(params: {
  serverInfo: ExternalMcpDiscoveryResult['serverInfo'];
  supportsWorldProtocol: boolean;
  tools: McpToolAudit[];
  resources: McpResourceInfo[];
  prompts: McpPromptInfo[];
}): ExternalMcpAgentSummary {
  const readTools = params.tools.filter((t) => t.riskLevel === 'read_candidate');
  const writeTools = params.tools.filter((t) => t.riskLevel === 'write_or_mutating');
  const unknownTools = params.tools.filter((t) => t.riskLevel === 'unknown');
  const serverName = params.serverInfo?.title || params.serverInfo?.name || '外部 MCP 服务';

  const textPool = [
    serverName,
    ...params.tools.map((t) => `${t.name} ${t.description ?? ''}`),
    ...params.resources.map((r) => `${r.name ?? ''} ${r.description ?? ''}`),
  ]
    .join(' ')
    .toLowerCase();

  const domainHints: Array<{ id: string; re: RegExp; reason: string }> = [
    { id: 'mes', re: /\b(mes|mom|work_order|equipment|downtime|production|shift|oee|line)\b|工单|设备|产线|班次|停机/, reason: '工具名称或描述涉及工单、设备、班次或产线指标' },
    { id: 'erp', re: /\b(erp|invoice|ledger|journal|purchase|accounting|bom)\b|财务|采购|总账|订单|物料清单/, reason: '工具名称或描述涉及采购、订单、账务或主数据' },
    { id: 'crm', re: /\b(crm|lead|opportunity|customer|contact|deal|account)\b|客户|商机|线索|联系人/, reason: '工具名称或描述涉及客户、线索或商机' },
    { id: 'wms', re: /\b(wms|warehouse|inventory|stock|shipment|picking|lot)\b|库存|仓库|出库|入库|库位/, reason: '工具名称或描述涉及库存、库位或出入库' },
    { id: 'qms', re: /\b(qms|quality|defect|ncr|inspection|spc)\b|质检|不良|质量|缺陷/, reason: '工具名称或描述涉及质检、缺陷或质量记录' },
  ];

  const suggestedDomains = domainHints
    .filter((d) => d.re.test(textPool))
    .map((d) => ({ id: d.id, label: worldDomainLabel(d.id), reason: d.reason }));
  if (suggestedDomains.length === 0) {
    suggestedDomains.push({ id: 'other', label: worldDomainLabel('other'), reason: '未匹配到典型制造/经营独占业务域关键词，归类为通用工具服务' });
  }

  const capabilitiesSummary = [
    `共发现 ${params.tools.length} 个工具、${params.resources.length} 个资源、${params.prompts.length} 个提示模板。`,
    ...(readTools.length > 0 ? [`疑似只读查询工具（${readTools.length} 个）：${readTools.slice(0, 6).map((t) => t.name).join('、')}${readTools.length > 6 ? ' 等' : ''}。`] : []),
    ...(writeTools.length > 0 ? [`疑似写入/变更工具（${writeTools.length} 个）：${writeTools.slice(0, 6).map((t) => t.name).join('、')}${writeTools.length > 6 ? ' 等' : ''}。`] : []),
    ...(unknownTools.length > 0 ? [`待人工确认读写属性的工具（${unknownTools.length} 个）：${unknownTools.slice(0, 5).map((t) => t.name).join('、')}${unknownTools.length > 5 ? ' 等' : ''}。`] : []),
  ];

  const readWriteAssessment =
    writeTools.length > 0 || unknownTools.length > 0
      ? `识别到 ${writeTools.length} 个潜在写入/变更工具与 ${unknownTools.length} 个未标明性质的工具；MCP 的 readOnlyHint 仅代表服务端自述，直接接入模型前需人工确认白名单并禁用写接口。`
      : `全部 ${readTools.length} 个工具均呈只读特征，但 readOnlyHint 仍属自述提示，正式接入需经过严格只读策略确认。`;

  const worldProtocolGap = params.supportsWorldProtocol
    ? '该服务暴露了 world.describe 与 world.observe，已具备 World Protocol 基础特征，可直接按 World Client 方式验证一致性并接入。'
    : '该服务为通用 MCP，未实现 World Protocol（缺少 world.describe 能力卡片、业务域与来源指纹、time_base 时间基声明、游标水位及 queryGuard 引用校验）。';

  const integrationRecommendation = params.supportsWorldProtocol
    ? '建议改用上方「接入外部世界」直接完成协议探测与自动配置。'
    : `建议先通过外部适配器（世界服务）将上述只读工具包装为 World Protocol（v1.2 query + 卡片），再统一纳入对应业务域；注意独占业务域（${suggestedDomains.map((d) => d.label).filter((_, idx) => domainIsExclusive(suggestedDomains[idx].id)).join(' / ') || 'MES/ERP 等'}）每域仅允许 1 套权威来源。`;

  return {
    systemOverview: `${serverName}${params.serverInfo?.version ? `（v${params.serverInfo.version}）` : ''} 提供 ${params.tools.length} 项 MCP 工具能力。`,
    suggestedDomains,
    capabilitiesSummary,
    readWriteAssessment,
    worldProtocolGap,
    integrationRecommendation,
    summarySource: 'heuristic',
  };
}

async function summarizeWithAgent(
  meta: {
    serverInfo: ExternalMcpDiscoveryResult['serverInfo'];
    supportsWorldProtocol: boolean;
    tools: McpToolAudit[];
    resources: McpResourceInfo[];
    prompts: McpPromptInfo[];
  },
  gatewaySettings?: GatewaySettings,
): Promise<ExternalMcpAgentSummary> {
  const fallback = buildHeuristicSummary(meta);
  const endpoint = gatewaySettings?.lightweight || DEFAULT_GATEWAY_SETTINGS.lightweight;
  const compactTools = meta.tools.slice(0, 40).map((t) => ({
    name: t.name,
    desc: t.description?.slice(0, 140),
    params: t.paramNames.slice(0, 8),
    required: t.requiredParams.slice(0, 6),
    readOnlyHint: t.readOnlyHint,
    destructiveHint: t.destructiveHint,
    heuristicRisk: t.riskLevel,
  }));

  try {
    const res = await invokeGatewayModel({
      endpoint,
      tier: 'lightweight',
      allowTools: false,
      jsonMode: true,
      maxOutputTokens: 1200,
      signal: AbortSignal.timeout(18_000),
      systemInstruction: [
        '你是 AgentPod 的外部系统集成架构助手。',
        '请根据只读拉取到的 MCP 元数据，严格依据输入事实输出 JSON 总结（禁止编造不存在的工具、字段或数据）。',
        '必须遵守：MCP 的 readOnlyHint 只是服务端自述，不是安全保证；若未实现 world.describe / world.observe，须指明缺少 World Protocol 契约（能力卡片、来源指纹、时间基 time_base、引用校验）。',
        '业务域推断（suggestedDomains）只看工具与资源实际涉及的业务操作词，禁止仅凭系统名或品牌名（如 Odoo、SAP、Salesforce）猜测业务域；若工具与资源没有明确业务域关键词，必须归类为 other。',
        '返回合法 JSON 对象，字段如下：',
        '{',
        '  "systemOverview": "一句话概括这个 MCP 服务代表什么系统与核心用途",',
        '  "suggestedDomains": [{"id": "mes|erp|scm|crm|qms|wms|plm|other", "label": "中文域名称", "reason": "判断依据"}],',
        '  "capabilitiesSummary": ["要点1", "要点2", "要点3"],',
        '  "readWriteAssessment": "读写风险与自述注解（readOnlyHint）评估结论",',
        '  "worldProtocolGap": "是否满足 World Protocol，以及缺失哪些契约",',
        '  "integrationRecommendation": "下一步接入建议（如何接入或包装）"',
        '}',
      ].join('\n'),
      messages: [
        {
          role: 'user',
          text: JSON.stringify({
            serverInfo: meta.serverInfo,
            supportsWorldProtocol: meta.supportsWorldProtocol,
            toolCount: meta.tools.length,
            tools: compactTools,
            resources: meta.resources.slice(0, 20),
            prompts: meta.prompts.slice(0, 20),
          }),
        },
      ],
    });
    const parsed = JSON.parse(res.text.trim());
    if (!parsed || typeof parsed.systemOverview !== 'string' || !parsed.systemOverview.trim()) return fallback;
    const domains = Array.isArray(parsed.suggestedDomains)
      ? parsed.suggestedDomains
          .filter((d: any) => d && typeof d.id === 'string' && typeof d.reason === 'string')
          .map((d: any) => ({
            id: isKnownWorldDomain(d.id) ? d.id : 'other',
            label: isKnownWorldDomain(d.id) ? worldDomainLabel(d.id) : (typeof d.label === 'string' ? d.label : worldDomainLabel('other')),
            reason: d.reason,
          }))
      : fallback.suggestedDomains;

    return {
      systemOverview: parsed.systemOverview.trim(),
      suggestedDomains: domains.length > 0 ? domains : fallback.suggestedDomains,
      capabilitiesSummary: Array.isArray(parsed.capabilitiesSummary)
        ? parsed.capabilitiesSummary.filter((s: unknown) => typeof s === 'string' && s.trim()).slice(0, 6)
        : fallback.capabilitiesSummary,
      readWriteAssessment: typeof parsed.readWriteAssessment === 'string' && parsed.readWriteAssessment.trim()
        ? parsed.readWriteAssessment.trim()
        : fallback.readWriteAssessment,
      worldProtocolGap: typeof parsed.worldProtocolGap === 'string' && parsed.worldProtocolGap.trim()
        ? parsed.worldProtocolGap.trim()
        : fallback.worldProtocolGap,
      integrationRecommendation: typeof parsed.integrationRecommendation === 'string' && parsed.integrationRecommendation.trim()
        ? parsed.integrationRecommendation.trim()
        : fallback.integrationRecommendation,
      summarySource: 'agent',
    };
  } catch {
    return fallback;
  }
}

/**
 * 方案 A：连接任意外部 MCP 服务，仅执行只读自省（tools/list、resources/list、prompts/list），
 * 进行确定性读写风险分类，并由 Agent 生成能力总结、业务域推断与接入建议。
 */
export async function discoverExternalMcp(params: {
  url: string;
  token?: string;
  tokenEnv?: string;
  gatewaySettings?: GatewaySettings;
}): Promise<ExternalMcpDiscoveryResult> {
  const url = assertValidUrl(params.url);
  const token = resolveDiscoveryToken(params);

  let caller: McpHttpCaller | null = null;
  let serverInfo: ExternalMcpDiscoveryResult['serverInfo'] = null;
  let rawTools: DetailedToolInfo[] = [];
  let resources: McpResourceInfo[] = [];
  let prompts: McpPromptInfo[] = [];

  try {
    try {
      caller = await McpHttpCaller.connect(url, { token, requestTimeoutMs: DISCOVERY_TIMEOUT_MS });
    } catch (e) {
      throw normalizeDiscoveryAuthError(e, Boolean(token));
    }
    serverInfo = caller.getServerInfo();
    rawTools = await caller.listDetailedTools();
    [resources, prompts] = await Promise.all([caller.listResources(), caller.listPrompts()]);
  } finally {
    await caller?.close().catch(() => {});
  }

  const tools = rawTools.map(classifyToolRisk);
  const toolNames = new Set(tools.map((t) => t.name));
  const supportsWorldProtocol = toolNames.has('world.describe') && toolNames.has('world.observe');
  const summary = await summarizeWithAgent(
    { serverInfo, supportsWorldProtocol, tools, resources, prompts },
    params.gatewaySettings,
  );

  return {
    url,
    serverInfo,
    supportsWorldProtocol,
    tools,
    resources,
    prompts,
    summary,
  };
}

export type ProbeExternalSystemResult =
  | { kind: 'world'; discovery: WorldDiscoveryResult }
  | { kind: 'generic_mcp'; external: ExternalMcpDiscoveryResult };

/**
 * 统一只读探测入口：用户只需输入一个链接，自动识别对方是 World Protocol 世界还是通用 MCP：
 *  - 暴露 world.describe：返回这个世界的能力摘要，供核对后写入配置；
 *  - 否则按通用 MCP（方案 A）在同一次只读连接上完成工具审计与 Agent 总结，不写入世界配置。
 */
export async function probeExternalSystem(params: {
  url: string;
  token?: string;
  tokenEnv?: string;
  gatewaySettings?: GatewaySettings;
}): Promise<ProbeExternalSystemResult> {
  const url = assertValidUrl(params.url);
  const token = resolveDiscoveryToken(params);

  let caller: McpHttpCaller | null = null;
  let serverInfo: ExternalMcpDiscoveryResult['serverInfo'] = null;
  let rawTools: DetailedToolInfo[] | null = null;
  let resources: McpResourceInfo[] = [];
  let prompts: McpPromptInfo[] = [];
  let connectError: unknown = null;
  let isWorld = false;

  try {
    caller = await McpHttpCaller.connect(url, { token, requestTimeoutMs: DISCOVERY_TIMEOUT_MS });
    serverInfo = caller.getServerInfo();
    rawTools = await caller.listDetailedTools();
    // 暴露 world.describe 就按 World Protocol 世界处理，不再做通用 MCP 的资源与提示扫描
    isWorld = rawTools.some((t) => t.name === 'world.describe');
    if (!isWorld) [resources, prompts] = await Promise.all([caller.listResources(), caller.listPrompts()]);
  } catch (e) {
    connectError = normalizeDiscoveryAuthError(e, Boolean(token));
  } finally {
    await caller?.close().catch(() => {});
  }

  if (isWorld) return { kind: 'world', discovery: await discoverWorld(params) };

  if (connectError || rawTools === null) {
    throw connectError instanceof WorldError
      ? connectError
      : new WorldError('WORLD_UNAVAILABLE', '无法连接该服务地址，请检查链接、网络及访问凭证');
  }

  const tools = rawTools.map(classifyToolRisk);
  const summary = await summarizeWithAgent(
    { serverInfo, supportsWorldProtocol: false, tools, resources, prompts },
    params.gatewaySettings,
  );

  return {
    kind: 'generic_mcp',
    external: {
      url,
      serverInfo,
      supportsWorldProtocol: false,
      tools,
      resources,
      prompts,
      summary,
    },
  };
}
