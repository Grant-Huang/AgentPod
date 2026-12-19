import { describeScope } from '../shared/worldEvidence';
/**
 * 外部世界设置页（设置中心 →「外部世界」）。
 *
 * 信息架构（2 个子页签 + 统一接入探测 + 域优先展开控制）：
 *  1. 「业务系统与域」：
 *     - 顶部提供统一的「+ 接入 / 探测外部系统」入口，自动识别 World Protocol 世界（核对后写入配置）
 *       或通用 MCP（只读自省 + Agent 评估报告，可复制报告给后端适配，不直接落库）。
 *     - 主列表按业务域（MES/MOM、ERP、CRM 等）组织，直接展示该域在线权威来源与同域停用备用来源，
 *       支持一键停用 / 启用 / 切换、测试连接、刷新世界连接。
 *     - 每个系统的「能力开关」与「高级诊断（含模型实际可见内容）」收进各自展开抽屉，不平铺冗余页签。
 *  2. 「数据缺口」：缺口账本（GapLedgerPanel）。
 */
import { Fragment, useCallback, useEffect, useState } from 'react';
import { GapLedgerPanel } from './GapLedgerPanel';
import {
  DEFAULT_MOM_MCP_TOKEN_ENV,
  DEFAULT_MOM_MCP_URL,
  domainIsExclusive,
  summarizeDomainAuthorities,
  summarizeMultiRoleSystems,
  WORLD_DOMAINS,
} from '../shared/worldDomains';
import type { GatewaySettings } from '../shared/types';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  FolderSearch,
  Globe,
  Layers,
  Link2,
  Loader2,
  Plug,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Unplug,
} from 'lucide-react';
import {
  defaultGroupOpen,
  filterOps,
  groupByKind,
  isFiltering,
  producesLabel,
  reasonLabel,
  summarizeOps,
  type StatusFilter,
} from '../shared/worldOpsView';

interface WorldPanelProps {
  onFeedback: (fb: { type: 'ok' | 'err'; text: string } | null) => void;
  gatewaySettings?: GatewaySettings;
  isActive?: boolean;
}

// ───────────── 服务端返回的形状 ─────────────

interface CardField {
  name: string;
  type: string;
  unit?: string;
  meaning: string;
  nullable?: boolean;
  nullMeans?: string;
  identifierKind?: string;
}
interface Operation {
  id: string;
  label: string;
  capability: string;
  kind: 'observe' | 'subscribe' | 'write' | 'query';
  objectType?: string;
  mode?: 'get' | 'list';
  eventKinds?: string[];
  status: 'enabled' | 'not_connected' | 'source_unavailable';
  reason?: string;
  maturity?: 'verified' | 'prototype' | 'unknown';
  produces?: string;
  fields?: CardField[];
  scope?: { limits: Array<{ dimension: string; value?: string; enforcement: 'source' | 'binding' | 'unverified' }> };
  freshness?: { mode: string; maxAgeSeconds?: number };
  disabledByPolicy: boolean;
}
interface Fingerprint {
  system: string;
  instance: string;
  version: string;
  mappingVersion: string;
  revision: string;
}
interface WorldOverview {
  worldId: string;
  label: string;
  status: 'ok' | 'unavailable' | 'conflict' | 'disconnected';
  reason?: string;
  domain?: { id: string; label: string; from: 'card' | 'config' };
  conflictWorlds?: string[];
  caps?: {
    accessMode: 'read_only' | 'evented' | 'writable';
    card?: {
      cardRevision: string;
      domain: { id: string; label: string };
      source: { system: string; label: string; instance?: string; version: string; mappingVersion: string };
      identifiers: Array<{ kind: string; label: string; objectTypes: string[]; field: string }>;
    };
  };
  operations: Operation[];
  change?: { changed: Array<keyof Fingerprint>; from: Fingerprint; to: Fingerprint; cursorsInvalidated: boolean };
}
interface WorldConfigMeta {
  path: string;
  exists: boolean;
  source: 'env' | 'discovered' | 'default';
}
interface CheckResult {
  id: string;
  title: string;
  status: 'pass' | 'fail' | 'warn' | 'skip';
  detail?: string;
}
interface TestReport {
  ok: boolean;
  checks: CheckResult[];
  stages?: {
    connectivity: 'pass' | 'fail';
    toolVerification: 'pass' | 'fail' | 'skip';
    capabilityAvailability: 'available' | 'unavailable';
  };
}
interface DiscoveredWorldDraft {
  id: string;
  label: string;
  url: string;
  domain: string;
  domainLabel?: string;
  domainFromCard?: boolean;
  sourceLabel?: string;
  accessMode?: 'read_only' | 'evented' | 'writable';
  operationsCount?: number;
}
interface ExternalMcpToolAudit {
  name: string;
  description?: string;
  requiredParams: string[];
  paramNames: string[];
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  riskLevel: 'read_candidate' | 'write_or_mutating' | 'unknown';
}
interface ExternalMcpDiscoveryResult {
  url: string;
  serverInfo: { name?: string; title?: string; version?: string } | null;
  supportsWorldProtocol: boolean;
  tools: ExternalMcpToolAudit[];
  resources: Array<{ uri: string; name?: string; description?: string; mimeType?: string }>;
  prompts: Array<{ name: string; description?: string }>;
  summary: {
    systemOverview: string;
    suggestedDomains: Array<{ id: string; label: string; reason: string }>;
    capabilitiesSummary: string[];
    readWriteAssessment: string;
    worldProtocolGap: string;
    integrationRecommendation: string;
    summarySource: 'agent' | 'heuristic';
  };
}
type ProbeResult =
  | {
      kind: 'world';
      discovery: {
        entryUrl: string;
        tokenUsed?: boolean;
        world: {
          suggestedId: string;
          label: string;
          url: string;
          domain?: { id: string; label: string };
          domainFromCard?: boolean;
          source?: { system: string; label: string; instance?: string };
          accessMode?: 'read_only' | 'evented' | 'writable';
          operationsCount?: number;
        };
        notes: string[];
      };
    }
  | { kind: 'generic_mcp'; external: ExternalMcpDiscoveryResult };

async function call<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `请求失败（${res.status}）`);
  return data as T;
}

async function affectedDesktops(worldIds: string[]): Promise<string[] | null> {
  try {
    const d = await call<{ desktops: Array<{ name: string; worldIds: string[] }> }>('GET', '/api/desktops');
    return d.desktops.filter((x) => x.worldIds.some((id) => worldIds.includes(id))).map((x) => x.name);
  } catch {
    return null;
  }
}

function impactText(names: string[] | null) {
  return names === null ? '无法读取受影响的桌面，请先核对绑定。' : '受影响的桌面：' + (names.join('、') || '无');
}

export async function submitWorldBinding(
  request: { world: { id: string; label: string; url: string; domain?: string }; token?: string; tokenEnv?: string },
  confirm: (message: string) => boolean,
): Promise<{ worlds: WorldOverview[]; configError: string | null; configFile?: WorldConfigMeta } | undefined> {
  const path = '/api/world/connect';
  const response = await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
  });
  let res = await response.json();
  if (response.status === 409 && res.needsReplace) {
    const sources: Array<{ worldId: string; label: string }> = res.conflictWorlds;
    const desktops = await affectedDesktops(sources.map((x) => x.worldId));
    const names = sources.map((x) => `${x.label}（${x.worldId}）`).join('、');
    if (!confirm(`启用「${request.world.label}」将替换来源：${names}。\n${impactText(desktops)}\n确认切换？`)) return;
    res = await call('POST', path, { ...request, confirmation: res.confirmation });
  } else if (!response.ok) throw new Error(res.error || '接入失败');
  if (res.configError || res.worlds?.find((x: WorldOverview) => x.worldId === request.world.id)?.status !== 'ok') {
    throw new Error(res.configError || '候选世界未启用，请刷新检查连接状态。');
  }
  return res;
}

const ACCESS_LABEL = { read_only: '只读', evented: '只读 + 事件', writable: '可写' } as const;
const KIND_LABEL = { observe: '读取', subscribe: '订阅', write: '写入', query: '查询' } as const;
const STATUS_LABEL = { enabled: '已启用', not_connected: '未接入', source_unavailable: '来源不可用' } as const;
const MATURITY_LABEL = { verified: '已验证', prototype: '原型', unknown: '未验证' } as const;
const ENFORCE_LABEL = { source: '来源执行', binding: '绑定执行', unverified: '未验证' } as const;
const WORLD_STATUS_BADGE: Record<WorldOverview['status'], { text: string; tone: string }> = {
  ok: { text: '正常使用', tone: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  unavailable: { text: '连接异常', tone: 'bg-red-50 text-red-700 border-red-200' },
  conflict: { text: '域冲突', tone: 'bg-amber-50 text-amber-800 border-amber-200' },
  disconnected: { text: '已停用', tone: 'bg-slate-100 text-slate-600 border-slate-200' },
};
const CONFIG_SOURCE_LABEL: Record<WorldConfigMeta['source'], string> = {
  env: '环境变量 AGENTPOD_WORLDS_FILE',
  discovered: '目录自动探测',
  default: '默认位置（待创建）',
};
const CHANGED_LABEL: Record<keyof Fingerprint, string> = {
  system: '来源系统',
  instance: '来源实例',
  version: '来源版本',
  mappingVersion: '映射版本',
  revision: '能力清单',
};

const statusTone = (s: Operation['status']) =>
  s === 'enabled' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : s === 'not_connected' ? 'bg-slate-100 text-slate-600 border-slate-200' : 'bg-red-50 text-red-700 border-red-200';

const Badge = ({ tone, children, title }: { tone: string; children: React.ReactNode; title?: string }) => (
  <span title={title} className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[11px] leading-none whitespace-nowrap ${tone}`}>
    {children}
  </span>
);

const sourceName = (s?: { label: string; instance?: string }) => (s ? (s.instance ? `${s.label}（${s.instance}）` : s.label) : '');

function formatAssessmentMarkdown(res: ExternalMcpDiscoveryResult): string {
  const title = res.serverInfo?.title || res.serverInfo?.name || '外部 MCP 服务';
  const lines = [
    `# 外部 MCP 只读评估报告：${title}`,
    `- 服务地址：${res.url}`,
    ...(res.serverInfo?.version ? [`- 版本：${res.serverInfo.version}`] : []),
    `- 协议支持：${res.supportsWorldProtocol ? '支持 World Protocol' : '通用 MCP（未实现 World Protocol）'}`,
    '',
    `## 系统概述`,
    res.summary.systemOverview,
    '',
    `## 推断业务域`,
    ...res.summary.suggestedDomains.map((d) => `- **${d.label}**（\`${d.id}\`）：${d.reason}`),
    '',
    `## 能力摘要`,
    ...res.summary.capabilitiesSummary.map((line) => `- ${line}`),
    '',
    `## 读写风险评估`,
    res.summary.readWriteAssessment,
    '',
    `## World 协议差距与接入建议`,
    `- 差距：${res.summary.worldProtocolGap}`,
    `- 建议：${res.summary.integrationRecommendation}`,
    '',
    `## 工具清单（${res.tools.length} 项）`,
    ...res.tools.map((t) => {
      const risk = t.riskLevel === 'read_candidate' ? '只读候选' : t.riskLevel === 'write_or_mutating' ? '潜在写入/变更' : '未知';
      const params = t.paramNames.length > 0 ? ` · 参数：${t.paramNames.join(', ')}` : '';
      return `- \`${t.name}\` [${risk}]${params}${t.description ? ` — ${t.description}` : ''}`;
    }),
  ];
  return lines.join('\n');
}

type View = 'systems' | 'gaps';

export function WorldSettingsPanel({ onFeedback, gatewaySettings, isActive = true }: WorldPanelProps) {
  const [view, setView] = useState<View>('systems');
  const [worlds, setWorlds] = useState<WorldOverview[] | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [configFile, setConfigFile] = useState<WorldConfigMeta | null>(null);
  const [bindingLocked, setBindingLocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [reports, setReports] = useState<Record<string, TestReport | 'running'>>({});
  const [refreshingAll, setRefreshingAll] = useState(false);

  // 单世界展开抽屉状态（能力开关 + 高级诊断）
  const [worldDrawerOpen, setWorldDrawerOpen] = useState<Record<string, boolean>>({});
  const [opExpanded, setOpExpanded] = useState<Record<string, boolean>>({});
  const [opQueryByWorld, setOpQueryByWorld] = useState<Record<string, string>>({});
  const [opStatusByWorld, setOpStatusByWorld] = useState<Record<string, StatusFilter>>({});
  const [groupOpen, setGroupOpen] = useState<Record<string, boolean>>({});
  const [diagOpen, setDiagOpen] = useState<Record<string, boolean>>({});
  const [modelViewOpen, setModelViewOpen] = useState<Record<string, boolean>>({});
  const [showRawModel, setShowRawModel] = useState<Record<string, boolean>>({});
  const [model, setModel] = useState<{ list: any; worlds: Record<string, any> } | null>(null);
  const [loadingModel, setLoadingModel] = useState(false);

  // 停用 / 启用 / 切换 行内确认
  const [pendingConn, setPendingConn] = useState<
    | { worldId: string; kind: 'disconnect'; desktops: string[] | null }
    | { worldId: string; kind: 'switch'; desktops: string[] | null; confirmation: string; domainLabel: string; replaces: Array<{ worldId: string; label: string }> }
    | null
  >(null);

  // 统一接入 / 探测抽屉（默认预填 MOM-MCP 的公网入口地址；仅当服务端已配默认令牌时才预填变量名，避免误以为已有默认令牌值）
  const [showProbeDrawer, setShowProbeDrawer] = useState(false);
  const [defaultTokenConfigured, setDefaultTokenConfigured] = useState(false);
  const [probeUrl, setProbeUrl] = useState(DEFAULT_MOM_MCP_URL);
  const [probeTokenEnv, setProbeTokenEnv] = useState('');
  const [probeToken, setProbeToken] = useState('');
  const [probing, setProbing] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [probeTokenUsed, setProbeTokenUsed] = useState(false);
  const [worldNotes, setWorldNotes] = useState<string[]>([]);
  const [worldDraft, setWorldDraft] = useState<DiscoveredWorldDraft | null>(null);
  const [extResult, setExtResult] = useState<ExternalMcpDiscoveryResult | null>(null);
  const [copiedReport, setCopiedReport] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await call<{
        worlds: WorldOverview[];
        configError: string | null;
        configFile?: WorldConfigMeta;
        bindingLocked?: boolean;
        defaultTokenConfigured?: boolean;
      }>('GET', '/api/world/overview');
      setWorlds(d.worlds);
      setConfigError(d.configError);
      setBindingLocked(d.bindingLocked === true);
      const hasDefTok = d.defaultTokenConfigured === true;
      setDefaultTokenConfigured(hasDefTok);
      if (hasDefTok) setProbeTokenEnv((prev) => prev || DEFAULT_MOM_MCP_TOKEN_ENV);
      if (d.configFile) setConfigFile(d.configFile);
      if (d.configError && isActive) {
        onFeedback({ type: 'err', text: `世界清单加载失败：${d.configError}` });
      }
    } catch (e) {
      if (isActive) {
        onFeedback({ type: 'err', text: e instanceof Error ? e.message : '读取外部世界失败' });
      }
    } finally {
      setLoading(false);
    }
  }, [onFeedback, isActive]);

  const refreshAdapters = async (worldId?: string, silent = false) => {
    if (worldId) {
      setBusy(`${worldId}/refresh`);
    } else {
      setRefreshingAll(true);
    }
    if (!silent) onFeedback(null);
    try {
      const endpoint = worldId ? `/api/world/${encodeURIComponent(worldId)}/refresh` : '/api/world/refresh';
      const d = await call<{
        worlds: WorldOverview[];
        configError: string | null;
        configFile?: WorldConfigMeta;
        bindingLocked?: boolean;
        defaultTokenConfigured?: boolean;
      }>('POST', endpoint);
      setWorlds(d.worlds);
      setConfigError(d.configError);
      if (d.bindingLocked !== undefined) setBindingLocked(d.bindingLocked);
      if (d.defaultTokenConfigured !== undefined) {
        setDefaultTokenConfigured(d.defaultTokenConfigured);
        if (d.defaultTokenConfigured) setProbeTokenEnv((prev) => prev || DEFAULT_MOM_MCP_TOKEN_ENV);
      }
      if (d.configFile) setConfigFile(d.configFile);
      setModel(null);
      if (!silent) {
        if (d.configError) {
          onFeedback({ type: 'err', text: `已重读配置，但存在格式问题：${d.configError}` });
        } else if (worldId) {
          const target = d.worlds.find((x) => x.worldId === worldId);
          onFeedback({
            type: target?.status === 'ok' ? 'ok' : 'err',
            text: target?.status === 'ok'
              ? `已重新连接并刷新「${target.label}」能力清单。`
              : `已刷新「${target?.label ?? worldId}」：${target?.reason || '当前不可用'}`,
          });
        } else {
          const okCount = d.worlds.filter((x) => x.status === 'ok').length;
          onFeedback({
            type: 'ok',
            text: d.worlds.length > 0
              ? `已重新定位配置并刷新世界连接（${okCount}/${d.worlds.length} 就绪）。`
              : '已重新检测配置文件并刷新完成（当前未配置外部世界）。',
          });
        }
      }
    } catch (e) {
      if (!silent) onFeedback({ type: 'err', text: e instanceof Error ? e.message : '刷新世界连接失败' });
    } finally {
      if (worldId) setBusy(null);
      else setRefreshingAll(false);
    }
  };

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (isActive && configError) {
      onFeedback({ type: 'err', text: `世界清单加载失败：${configError}` });
    }
  }, [isActive, configError, onFeedback]);

  const ensureModelViewLoaded = async () => {
    if (model || loadingModel) return;
    setLoadingModel(true);
    try {
      const d = await call<{ list: any; worlds: Record<string, any> }>('GET', '/api/world/model-view');
      setModel(d);
    } catch (e) {
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '读取模型视图失败' });
    } finally {
      setLoadingModel(false);
    }
  };

  const runProbe = async () => {
    if (!probeUrl.trim()) {
      onFeedback({ type: 'err', text: '请输入外部服务的链接地址。' });
      return;
    }
    setProbing(true);
    onFeedback(null);
    setExtResult(null);
    setWorldDraft(null);
    setWorldNotes([]);
    setCopiedReport(false);
    try {
      const res = await call<ProbeResult>('POST', '/api/world/probe', {
        url: probeUrl.trim(),
        ...(probeTokenEnv.trim() ? { tokenEnv: probeTokenEnv.trim() } : {}),
        ...(probeToken.trim() ? { token: probeToken.trim() } : {}),
        ...(gatewaySettings ? { settings: gatewaySettings } : {}),
      });
      if (res.kind === 'world') {
        const w = res.discovery.world;
        setProbeTokenUsed(Boolean(res.discovery.tokenUsed));
        setWorldNotes(res.discovery.notes);
        setWorldDraft({
          id: w.suggestedId,
          label: w.label,
          url: w.url,
          domain: w.domain?.id ?? '',
          domainLabel: w.domain?.label,
          domainFromCard: w.domainFromCard === true,
          sourceLabel: w.source ? sourceName(w.source) : undefined,
          accessMode: w.accessMode,
          operationsCount: w.operationsCount,
        });
        onFeedback({
          type: 'ok',
          text: '识别为 World Protocol 世界；请核对后点击「写入配置并启用」。',
        });
      } else {
        setExtResult(res.external);
        onFeedback({
          type: 'ok',
          text: `识别为通用 MCP（非 World Protocol）：已完成只读扫描，发现 ${res.external.tools.length} 个工具并生成评估报告。`,
        });
      }
    } catch (e) {
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '探测外部服务失败' });
    } finally {
      setProbing(false);
    }
  };

  const connectWorld = async () => {
    if (!worldDraft) {
      onFeedback({ type: 'err', text: '请先探测一个世界。' });
      return;
    }
    setConnecting(true);
    onFeedback(null);
    try {
      const hasToken = probeToken.trim().length > 0;
      const customEnv = probeTokenEnv.trim();
      const shouldSendEnv = Boolean(customEnv && (hasToken || probeTokenUsed));
      const request = {
        ...(shouldSendEnv ? { tokenEnv: customEnv } : {}),
        ...(hasToken ? { token: probeToken.trim() } : {}),
        world: {
          id: worldDraft.id.trim(),
          label: worldDraft.label.trim(),
          url: worldDraft.url,
          ...(worldDraft.domain ? { domain: worldDraft.domain } : {}),
        },
      };
      const res = await submitWorldBinding(request, (message) => window.confirm(message));
      if (!res) return;
      setWorlds(res.worlds);
      setConfigError(res.configError);
      if (res.configFile) setConfigFile(res.configFile);
      setModel(null);
      setWorldDraft(null);
      setWorldNotes([]);
      setProbeToken('');
      setProbeTokenUsed(false);
      setShowProbeDrawer(false);
      onFeedback({
        type: 'ok',
        text: `已启用「${request.world.label}」。`,
      });
    } catch (e) {
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '写入配置并接入失败' });
    } finally {
      setConnecting(false);
    }
  };

  const copyExtReport = async () => {
    if (!extResult) return;
    try {
      await navigator.clipboard.writeText(formatAssessmentMarkdown(extResult));
      setCopiedReport(true);
      onFeedback({ type: 'ok', text: '已复制 Markdown 评估报告到剪贴板。' });
      setTimeout(() => setCopiedReport(false), 2500);
    } catch {
      onFeedback({ type: 'err', text: '复制失败，请检查浏览器剪贴板权限。' });
    }
  };

  const runTest = async (id: string) => {
    setReports((r) => ({ ...r, [id]: 'running' }));
    try {
      const d = await call<{ report: TestReport }>('POST', `/api/world/${encodeURIComponent(id)}/test`);
      setReports((r) => ({ ...r, [id]: d.report }));
      const currentStatus = worldList.find((x) => x.worldId === id)?.status;
      if ((d.report.ok && currentStatus === 'unavailable') || (!d.report.ok && currentStatus === 'ok')) {
        await refreshAdapters(id, true);
      }
    } catch (e) {
      setReports((r) => {
        const { [id]: _drop, ...rest } = r;
        return rest;
      });
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '测试失败' });
    }
  };

  const toggleOp = async (w: WorldOverview, op: Operation) => {
    const key = `${w.worldId}/${op.id}`;
    setBusy(key);
    try {
      await call('PUT', `/api/world/${encodeURIComponent(w.worldId)}/operations/${encodeURIComponent(op.id)}`, { enabled: op.disabledByPolicy });
      setModel(null);
      await load();
    } catch (e) {
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '操作失败' });
    } finally {
      setBusy(null);
    }
  };

  const askDisconnect = async (w: WorldOverview) => {
    setBusy(`${w.worldId}/conn`);
    const desktops = await affectedDesktops([w.worldId]);
    setPendingConn({ worldId: w.worldId, kind: 'disconnect', desktops });
    setBusy(null);
  };

  const worldList = worlds ?? [];
  const existingWorldIds = new Set(worldList.map((w) => w.worldId));

  const activePeersOf = (w: WorldOverview) =>
    w.domain && domainIsExclusive(w.domain.id)
      ? worldList.filter((x) => x.worldId !== w.worldId && x.status !== 'disconnected' && x.domain?.id === w.domain!.id)
      : [];

  const askConnect = (w: WorldOverview) => {
    void setConnection(w, true);
  };

  const setConnection = async (w: WorldOverview, connected: boolean, confirmation?: string) => {
    setBusy(`${w.worldId}/conn`);
    try {
      const res = await fetch(`/api/world/${encodeURIComponent(w.worldId)}/connection`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connected, ...(confirmation ? { replace: true, confirmation } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data?.needsReplace) {
        const desktops = await affectedDesktops(data.conflictWorlds.map((x: { worldId: string }) => x.worldId));
        setPendingConn({ worldId: w.worldId, kind: 'switch', desktops, confirmation: data.confirmation, domainLabel: data.domain?.label ?? '', replaces: data.conflictWorlds ?? [] });
        return;
      }
      setPendingConn(null);
      if (!res.ok || !data.ok || data.connected !== connected) throw new Error(data?.error || '连接状态未确认，请刷新后重试。');
      setModel(null);
      const replaced: Array<{ label: string }> = data.replaced ?? [];
      onFeedback({
        type: 'ok',
        text: !connected ? `已停用「${w.label}」` : replaced.length ? `已切换：停用 ${replaced.map((x) => `「${x.label}」`).join('、')}，启用「${w.label}」` : `已启用「${w.label}」`,
      });
      await load();
    } catch (e) {
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '操作失败' });
    } finally {
      setBusy(null);
    }
  };

  const acknowledge = async (w: WorldOverview) => {
    setBusy(`${w.worldId}/ack`);
    try {
      await call('POST', `/api/world/${encodeURIComponent(w.worldId)}/acknowledge-source`);
      onFeedback({ type: 'ok', text: `已确认「${w.label}」的来源变化` });
      await load();
    } catch (e) {
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '确认失败' });
    } finally {
      setBusy(null);
    }
  };

  const connConfirm = (w: WorldOverview) => {
    if (!pendingConn || pendingConn.worldId !== w.worldId) return null;
    const working = busy === `${w.worldId}/conn`;
    return (
      <div className="text-xs rounded-md border border-amber-200 bg-amber-50 text-amber-900 px-2.5 py-2 space-y-1.5" data-testid={`world-conn-confirm-${w.worldId}`}>
        {pendingConn.kind === 'disconnect' ? (
          <>
            <div className="font-medium">停用「{w.label}」？</div>
            <div className="text-amber-800">停用后模型和桌面都不会再调用它；配置和令牌保留，随时可恢复连接。（若要彻底删除条目，请直接编辑上方配置文件。）</div>
            {pendingConn.desktops === null ? (
              <div className="text-amber-800">未能读取桌面列表，绑定了它的固化桌面（如果有）会提示该世界不可用。</div>
            ) : pendingConn.desktops.length > 0 ? (
              <div className="text-amber-900" data-testid={`world-conn-desktops-${w.worldId}`}>
                有 {pendingConn.desktops.length} 个固化桌面绑定了它：{pendingConn.desktops.join('、')}。停用后这些桌面里相关面板会提示该世界不可用。
              </div>
            ) : (
              <div className="text-amber-800">当前没有固化桌面绑定它。</div>
            )}
          </>
        ) : (
          <>
            <div className="font-medium" data-testid={`world-conn-switch-${w.worldId}`}>
              业务域「{pendingConn.domainLabel}」已有权威来源：{pendingConn.replaces.map((x) => `${x.label}（${x.worldId}）`).join('、')}
            </div>
            <div className="text-amber-800">{impactText(pendingConn.desktops)}。每个业务域同一时刻只绑定一个来源。启用「{w.label}」会同步停用{pendingConn.replaces.length > 1 ? '它们' : '它'}；之后随时可以再切回。</div>
          </>
        )}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void setConnection(w, pendingConn.kind === 'switch', pendingConn.kind === 'switch' ? pendingConn.confirmation : undefined)}
            disabled={working}
            data-testid={`world-conn-confirm-btn-${w.worldId}`}
            className="px-2.5 py-1 text-xs font-medium text-amber-900 border border-amber-300 rounded-md bg-white hover:bg-amber-100 disabled:opacity-50"
          >
            {working ? '处理中…' : pendingConn.kind === 'switch' ? `停用 ${pendingConn.replaces.map((x) => `${x.label}（${x.worldId}）`).join('、')} 并启用「${w.label}」` : '确认停用'}
          </button>
          <button
            type="button"
            onClick={() => setPendingConn(null)}
            disabled={working}
            data-testid={`world-conn-cancel-${w.worldId}`}
            className="px-2.5 py-1 text-xs text-slate-600 border border-slate-200 rounded-md bg-white hover:bg-slate-50 disabled:opacity-50"
          >
            取消
          </button>
        </div>
      </div>
    );
  };

  const domainInputs = worldList.map((w) => ({
    worldId: w.worldId,
    label: w.label,
    status: w.status,
    domain: w.domain,
    conflictWorlds: w.conflictWorlds,
    source: w.caps?.card?.source,
  }));
  const domainAuthorities = summarizeDomainAuthorities(domainInputs);
  const multiRoleSystems = summarizeMultiRoleSystems(domainInputs);
  const configuredDomains = domainAuthorities.filter((d) => d.worlds.length > 0 || d.standby.length > 0);
  const unconfiguredDomains = domainAuthorities.filter((d) => d.worlds.length === 0 && d.standby.length === 0);
  const nonExclusiveWorlds = worldList.filter((w) => !w.domain?.id || !domainIsExclusive(w.domain.id));
  const probePanelVisible = !bindingLocked && (showProbeDrawer || (worlds !== null && worldList.length === 0));

  const renderCapabilityDrawer = (w: WorldOverview) => {
    const card = w.caps?.card;
    const isDiagOpen = Boolean(diagOpen[w.worldId]);
    const isMvOpen = Boolean(modelViewOpen[w.worldId]);
    const isRawOpen = Boolean(showRawModel[w.worldId]);
    const q = opQueryByWorld[w.worldId] ?? '';
    const st = opStatusByWorld[w.worldId] ?? 'all';
    const filter = { query: q, status: st };
    const filtering = isFiltering(filter);
    const groups = groupByKind(filterOps(w.operations, filter));
    const summary = summarizeOps(w.operations);
    const mvWorld = model?.worlds?.[w.worldId];
    const mvListEntry = model?.list?.worlds?.find((lw: any) => lw.world_id === w.worldId);

    return (
      <div className="mt-2 pt-3 border-t border-slate-100 space-y-3" data-testid={`world-ops-${w.worldId}`}>
        {/* 能力开关与字段说明 */}
        {w.operations.length === 0 ? (
          <div className="text-xs text-slate-500">
            {w.status === 'ok' ? '该世界当前未声明任何可配置操作。' : '世界未就绪时无法读取操作清单；恢复连接并刷新后可在此收窄能力开关。'}
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5" data-testid={`world-summary-${w.worldId}`}>
                <span className="text-xs font-medium text-slate-700 mr-1">能力开关（只能收窄）：</span>
                <Badge tone="bg-slate-50 text-slate-600 border-slate-200">共 {summary.total} 项</Badge>
                {summary.on > 0 && <Badge tone="bg-emerald-50 text-emerald-700 border-emerald-200">已启用 {summary.on}</Badge>}
                {summary.closed > 0 && <Badge tone="bg-slate-100 text-slate-600 border-slate-200">已关闭 {summary.closed}</Badge>}
                {summary.unusable > 0 && <Badge tone="bg-red-50 text-red-700 border-red-200">未接入 / 不可用 {summary.unusable}</Badge>}
                {summary.writeLocked > 0 && <Badge tone="bg-slate-50 text-slate-500 border-slate-200">写入锁定 {summary.writeLocked}</Badge>}
                {summary.attention > 0 && <Badge tone="bg-amber-50 text-amber-800 border-amber-200">需关注 {summary.attention}</Badge>}
              </div>
            </div>

            {card && card.identifiers.length > 0 && (
              <div className="text-[11px] text-slate-500">
                对账标识符：{card.identifiers.map((i) => `${i.label}（${i.kind}）`).join('、')}（仅当类型与值完全一致时视为同一业务实体）。
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2" data-testid={`world-ops-controls-${w.worldId}`}>
              <label className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2" strokeWidth={1.5} />
                <input
                  type="search"
                  value={q}
                  onChange={(e) => setOpQueryByWorld((prev) => ({ ...prev, [w.worldId]: e.target.value }))}
                  placeholder="筛选操作名称或 ID"
                  aria-label="搜索能力"
                  className="pl-7 pr-2 py-1 text-xs border border-slate-200 rounded-md w-44 focus:outline-none focus:ring-1 focus:ring-blue-300"
                />
              </label>
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label="状态筛选">
                {([['all', '全部'], ['on', '已启用'], ['closed', '已关闭'], ['unusable', '不可用'], ['attention', '需关注']] as const).map(([id, text]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={st === id}
                    onClick={() => setOpStatusByWorld((prev) => ({ ...prev, [w.worldId]: id }))}
                    className={`px-2 py-0.5 text-[11px] rounded border transition-colors ${st === id ? 'bg-blue-50 text-blue-700 border-blue-200' : 'text-slate-600 border-slate-200 hover:bg-slate-50'}`}
                  >
                    {text}
                  </button>
                ))}
              </div>
            </div>

            {groups.length === 0 ? (
              <div className="text-xs text-slate-500" data-testid={`world-ops-nomatch-${w.worldId}`}>
                没有符合筛选条件的操作。
              </div>
            ) : (
              groups.map(({ kind, ops }) => {
                const gKey = `${w.worldId}/${kind}`;
                const groupIsOpen = filtering || (groupOpen[gKey] ?? defaultGroupOpen(kind, w.operations.length, ops));
                const onCount = ops.filter((x) => summarizeOps([x]).on === 1).length;
                return (
                  <div key={kind} className="rounded-md border border-slate-200 bg-white divide-y divide-slate-100" data-testid={`world-group-${w.worldId}-${kind}`}>
                    <button
                      type="button"
                      aria-expanded={groupIsOpen}
                      onClick={() => setGroupOpen((g) => ({ ...g, [gKey]: !groupIsOpen }))}
                      className="w-full flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium text-slate-600 bg-slate-50 rounded-t-md text-left hover:bg-slate-100"
                    >
                      {groupIsOpen ? <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} /> : <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />}
                      <span>{KIND_LABEL[kind]}</span>
                      <span className="font-normal text-slate-400">
                        {kind === 'write' ? `${ops.length} 项 · 当前仅支持只读，写入已锁定` : `已启用 ${onCount}/${ops.length}`}
                      </span>
                    </button>
                    {groupIsOpen &&
                      ops.map((o) => {
                        const key = `${w.worldId}/${o.id}`;
                        const open = opExpanded[key];
                        const locked = o.status === 'not_connected' || o.kind === 'write';
                        const on = !o.disabledByPolicy && !locked;
                        return (
                          <Fragment key={o.id}>
                            <div className="flex items-center gap-2 px-3 py-2" data-testid={`op-${o.id}`}>
                              <button
                                type="button"
                                onClick={() => setOpExpanded((e) => ({ ...e, [key]: !open }))}
                                className="text-slate-400 hover:text-slate-700"
                                aria-label={open ? '收起' : '展开'}
                              >
                                {open ? <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} /> : <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />}
                              </button>
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-xs font-medium text-slate-800">{o.label}</span>
                                  <Badge tone="bg-slate-50 text-slate-600 border-slate-200">
                                    {KIND_LABEL[o.kind]}
                                    {o.mode ? ` · ${o.mode === 'get' ? '单个' : '列表'}` : ''}
                                  </Badge>
                                  <Badge tone={statusTone(o.status)} title={o.reason}>
                                    {STATUS_LABEL[o.status]}
                                  </Badge>
                                  {o.maturity && o.maturity !== 'verified' && (
                                    <Badge tone="bg-amber-50 text-amber-800 border-amber-200">{MATURITY_LABEL[o.maturity]}</Badge>
                                  )}
                                  {o.disabledByPolicy && <Badge tone="bg-slate-100 text-slate-600 border-slate-200">已关闭</Badge>}
                                  {o.produces && (
                                    <Badge tone="bg-blue-50 text-blue-700 border-blue-200" title={o.produces}>
                                      产出{producesLabel(o.produces)}
                                    </Badge>
                                  )}
                                </div>
                                <code className="text-[11px] text-slate-400">{o.id}</code>
                                {(o.objectType ?? o.capability) && (
                                  <span className="ml-2 text-[11px] text-slate-400">对象：{o.objectType ?? o.capability}</span>
                                )}
                                {o.status !== 'enabled' && o.reason && (
                                  <div className="text-[11px] text-slate-500" data-testid={`op-reason-${o.id}`}>
                                    {reasonLabel(o.reason)}
                                  </div>
                                )}
                              </div>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={on}
                                aria-label={`${o.label} 开关`}
                                disabled={locked || busy === key}
                                title={
                                  o.kind === 'write'
                                    ? '写入需要「人工批准」流程，暂未开放'
                                    : o.status === 'not_connected'
                                      ? '来源未提供这项能力，无法开启'
                                      : on
                                        ? '点击关闭'
                                        : '点击启用'
                                }
                                onClick={() => void toggleOp(w, o)}
                                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${on ? 'bg-blue-600' : 'bg-slate-300'}`}
                              >
                                <span className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${on ? 'translate-x-4' : 'translate-x-0.5'}`} />
                              </button>
                            </div>
                            {open && (
                              <div className="px-9 pb-3 pt-1 space-y-2 text-[11px] text-slate-600 bg-slate-50/60" data-testid={`op-detail-${o.id}`}>
                                {o.objectType && <div>对象类型：{o.objectType}</div>}
                                {o.eventKinds && <div>事件种类：{o.eventKinds.join('、')}</div>}
                                {o.freshness && (
                                  <div>
                                    新鲜度：{o.freshness.mode}
                                    {o.freshness.maxAgeSeconds ? `（最长滞后 ${o.freshness.maxAgeSeconds} 秒）` : ''}
                                  </div>
                                )}
                                {!o.scope?.limits.length && <div>范围未声明，不能推断全厂覆盖。</div>}
                                {o.scope && (
                                  <div className="space-y-0.5">
                                    <div>范围限制：</div>
                                    {o.scope.limits.map((l, i) => (
                                      <div key={i} className="pl-3 flex items-center gap-1.5">
                                        <span>
                                          {l.dimension}
                                          {l.value ? ` = ${l.value}` : '（值未公开）'}
                                        </span>
                                        <Badge tone={l.enforcement === 'unverified' ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200'}>
                                          {ENFORCE_LABEL[l.enforcement]}
                                        </Badge>
                                      </div>
                                    ))}
                                    {o.scope.limits.some((l) => l.enforcement === 'unverified') && (
                                      <div className="pl-3 text-amber-800">标为「未验证」的限制没有被证实执行，不能据此说这是全貌。</div>
                                    )}
                                  </div>
                                )}
                                {o.fields && o.fields.length > 0 && (
                                  <table className="w-full text-left border-collapse">
                                    <thead>
                                      <tr className="text-slate-400">
                                        <th className="font-normal pr-3 py-0.5">字段</th>
                                        <th className="font-normal pr-3 py-0.5">类型</th>
                                        <th className="font-normal py-0.5">含义</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {o.fields.map((f) => (
                                        <tr key={f.name} className="align-top border-t border-slate-100">
                                          <td className="pr-3 py-1 font-mono text-slate-700">{f.name}</td>
                                          <td className="pr-3 py-1">
                                            {f.type}
                                            {f.unit ? `（${f.unit}）` : ''}
                                          </td>
                                          <td className="py-1">
                                            {f.meaning}
                                            {f.nullable && <span className="text-slate-400">　可为空{f.nullMeans ? `：${f.nullMeans}` : ''}</span>}
                                            {f.identifierKind && <span className="text-blue-600">　标识符：{f.identifierKind}</span>}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                )}
                                {!o.scope && !o.fields && !o.freshness && !o.eventKinds && (
                                  <div className="text-slate-400">该操作没有更多字段说明（基础卡片）。</div>
                                )}
                              </div>
                            )}
                          </Fragment>
                        );
                      })}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* 高级诊断（默认折叠：技术 ID、卡片版本号、模型实际可见内容调试视图） */}
        <div className="rounded-md border border-slate-200 bg-slate-50/50">
          <button
            type="button"
            onClick={() => setDiagOpen((d) => ({ ...d, [w.worldId]: !isDiagOpen }))}
            aria-expanded={isDiagOpen}
            className="w-full flex items-center justify-between px-3 py-2 text-[11px] font-medium text-slate-600 hover:text-slate-900"
          >
            <span className="inline-flex items-center gap-1.5">
              {isDiagOpen ? <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} /> : <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />}
              高级诊断（技术标识、清单版本与模型实际可见内容）
            </span>
            <code className="font-mono text-slate-400">{w.worldId}</code>
          </button>

          {isDiagOpen && (
            <div className="px-3 pb-3 pt-1 border-t border-slate-200/70 space-y-2.5 text-[11px] text-slate-600">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span>
                  配置 ID：<code className="font-mono text-slate-800">{w.worldId}</code>
                </span>
                {card && (
                  <>
                    <span>来源版本：{card.source.version}</span>
                    <span>映射版本：{card.source.mappingVersion}</span>
                    <span>卡片修订：{card.cardRevision}</span>
                  </>
                )}
              </div>

              <div className="space-y-1.5" data-testid="world-model-view">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const next = !isMvOpen;
                      setModelViewOpen((m) => ({ ...m, [w.worldId]: next }));
                      if (next) void ensureModelViewLoaded();
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-50"
                  >
                    <Eye className="w-3.5 h-3.5" strokeWidth={1.5} />
                    {isMvOpen ? '收起模型可见内容' : '查看模型实际可见内容（world_list / world_describe）'}
                  </button>
                  {isMvOpen && model && (
                    <button
                      type="button"
                      onClick={() => setShowRawModel((r) => ({ ...r, [w.worldId]: !isRawOpen }))}
                      className="text-[11px] text-blue-600 hover:text-blue-700"
                    >
                      {isRawOpen ? '隐藏原始 JSON' : '查看原始 JSON'}
                    </button>
                  )}
                </div>

                {isMvOpen && loadingModel && !model && (
                  <div className="flex items-center gap-1 text-slate-400">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                    读取模型调试视图…
                  </div>
                )}

                {isMvOpen && model && (
                  <div className="rounded border border-slate-200 bg-white p-2.5 space-y-1.5">
                    {!mvListEntry ? (
                      <div className="text-slate-500">该世界当前已停用或不在模型工具列表（world_list）中，模型完全不可见。</div>
                    ) : mvListEntry.unavailable ? (
                      <div className="text-red-600">world_list 中标记为不可用：模型无法调用它的数据。</div>
                    ) : (
                      <>
                        {mvWorld?.note && <div className="text-slate-500">{mvWorld.note}</div>}
                        {mvWorld?.operations?.length > 0 ? (
                          <div className="space-y-1">
                            {mvWorld.operations.map((o: any) => (
                              <div key={o.id} className="flex flex-wrap items-center gap-1.5">
                                <Badge tone={statusTone(o.status)}>{STATUS_LABEL[o.status as keyof typeof STATUS_LABEL] ?? o.status}</Badge>
                                <span className="text-slate-700">{o.label}</span>
                                <code className="text-slate-400">{o.id}</code>
                                <span className="text-amber-700">{describeScope(o.scope)}</span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="text-slate-400">当前没有向模型暴露任何操作（可能已全部关闭）。</div>
                        )}
                      </>
                    )}

                    {isRawOpen && (
                      <pre className="mt-2 max-h-64 overflow-auto rounded bg-slate-900 text-slate-100 text-[11px] p-2.5 leading-relaxed">
                        {JSON.stringify({ listEntry: mvListEntry ?? null, describe: mvWorld ?? null }, null, 2)}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderWorldCard = (w: WorldOverview) => {
    const card = w.caps?.card;
    const rep = reports[w.worldId];
    const isRefreshingOne = busy === `${w.worldId}/refresh`;
    const multiRole = card?.source.system ? multiRoleSystems.find((s) => s.system === card.source.system) : undefined;
    const sameDomain = (w.conflictWorlds ?? []).filter((id) => id !== w.worldId).map((id) => worldList.find((x) => x.worldId === id)?.label ?? id);
    const isOpen = Boolean(worldDrawerOpen[w.worldId]);
    const stBadge = WORLD_STATUS_BADGE[w.status];
    const summary = summarizeOps(w.operations);

    return (
      <div
        key={w.worldId}
        className="rounded-lg border border-slate-200 bg-white p-3 space-y-2"
        data-testid={`world-card-${w.worldId}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="text-sm font-medium text-slate-800 truncate">{w.label}</span>
            {card?.source && (
              <span className="text-xs text-slate-500 truncate" data-testid={`world-source-${w.worldId}`}>
                · {sourceName(card.source)}
              </span>
            )}
            <Badge tone={stBadge.tone}>{stBadge.text}</Badge>
            {w.caps && <Badge tone="bg-slate-50 text-slate-600 border-slate-200">{ACCESS_LABEL[w.caps.accessMode]}</Badge>}
            {w.domain ? (
              <Badge
                tone="bg-indigo-50 text-indigo-700 border-indigo-200"
                title={`业务域：${w.domain.from === 'card' ? '来自能力卡片' : '来自配置文件'}`}
              >
                <span data-testid={`world-domain-${w.worldId}`}>
                  {w.domain.label}
                  {domainIsExclusive(w.domain.id) ? '' : ' · 通用域'}
                </span>
              </Badge>
            ) : (
              <Badge
                tone="bg-amber-50 text-amber-800 border-amber-200"
                title="仅供诊断。请在配置文件补齐 domain 并刷新，或重新探测并选择业务域。"
              >
                <span data-testid={`world-domain-${w.worldId}`}>未声明业务域</span>
              </Badge>
            )}
            {multiRole && (
              <Badge tone="bg-blue-50 text-blue-700 border-blue-200" title="同一外部系统在不同业务域承担多个角色">
                多角色：{multiRole.label}（{multiRole.roles.map((r) => r.domainLabel).join(' + ')}）
              </Badge>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void runTest(w.worldId)}
              disabled={rep === 'running'}
              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {rep === 'running' ? <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} /> : <Check className="w-3.5 h-3.5" strokeWidth={1.5} />}
              {rep === 'running' ? '测试中…' : '测试'}
            </button>
            <button
              type="button"
              onClick={() => void refreshAdapters(w.worldId)}
              disabled={isRefreshingOne || refreshingAll}
              data-testid={`world-refresh-${w.worldId}`}
              title="清空缓存并重新读取该世界最新能力卡片"
              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingOne ? 'animate-spin' : ''}`} strokeWidth={1.5} />
              {isRefreshingOne ? '刷新中…' : '刷新'}
            </button>
            {!bindingLocked && (
              <button
                type="button"
                onClick={() => void askDisconnect(w)}
                disabled={busy === `${w.worldId}/conn` || pendingConn?.worldId === w.worldId}
                data-testid={`world-disconnect-${w.worldId}`}
                title="停用后模型和桌面不再使用；配置和令牌保留，随时可恢复"
                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Unplug className="w-3.5 h-3.5" strokeWidth={1.5} />
                停用
              </button>
            )}
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() => setWorldDrawerOpen((prev) => ({ ...prev, [w.worldId]: !isOpen }))}
              className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                isOpen ? 'bg-blue-50 text-blue-700 border-blue-200' : 'text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>能力与诊断</span>
              {summary.total > 0 && <span className="text-[11px] opacity-75 tabular-nums">({summary.on}/{summary.total})</span>}
              {isOpen ? <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} /> : <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />}
            </button>
          </div>
        </div>

        {!card && w.status === 'ok' && (
          <div className="text-[11px] text-slate-500">该系统使用基础卡片，未返回字段含义、标识符与范围细节。</div>
        )}

        {w.reason && <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5 leading-relaxed">{w.reason}</div>}
        {sameDomain.length > 0 && (
          <div className="text-xs text-amber-800" data-testid={`world-conflict-with-${w.worldId}`}>
            同一业务域内存在其他在线世界：{sameDomain.join('、')}。请停用多余来源以解除冲突，或为不同连接声明不同业务域。
          </div>
        )}
        {w.status === 'unavailable' && (
          <div className="text-xs text-red-700">当前无法访问该服务；系统不会自动回退到模拟数据或其他来源。</div>
        )}

        {w.change && (
          <div className="text-xs rounded-md border border-amber-200 bg-amber-50 text-amber-900 px-2.5 py-2 space-y-1.5" data-testid={`world-change-${w.worldId}`}>
            <div className="flex items-center gap-1 font-medium">
              <AlertTriangle className="w-3.5 h-3.5" strokeWidth={1.5} />
              来源变化提示：{w.change.changed.map((k) => CHANGED_LABEL[k]).join('、')}
            </div>
            <div className="text-amber-800">
              {w.change.changed.map((k) => `${CHANGED_LABEL[k]}：${w.change!.from[k] || '（无）'} → ${w.change!.to[k] || '（无）'}`).join('；')}
            </div>
            <div>实时桌面下次读取将跟随当前来源。历史试算保留原快照，确认变化不会改写历史。</div>
            {w.change.cursorsInvalidated && <div>来源已变化或实例无法核实，历史事件游标已作废。</div>}
            <button
              type="button"
              onClick={() => void acknowledge(w)}
              disabled={busy === `${w.worldId}/ack`}
              className="px-2.5 py-1 text-xs font-medium text-amber-900 border border-amber-300 rounded-md bg-white hover:bg-amber-100 disabled:opacity-50"
            >
              我已知晓，确认
            </button>
          </div>
        )}

        {rep && rep !== 'running' && (
          <div className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 space-y-1" data-testid={`world-report-${w.worldId}`}>
            <div className={`text-xs font-medium ${rep.ok ? 'text-emerald-700' : 'text-red-700'}`}>{rep.ok ? '一致性检查通过' : '一致性检查未通过'}</div>
            {rep.stages && (
              <div className="text-[11px] text-slate-600" data-testid={`world-stages-${w.worldId}`}>
                连通 {rep.stages.connectivity === 'pass' ? '通过' : '失败'}
                {' · '}工具验证 {rep.stages.toolVerification === 'pass' ? '通过' : rep.stages.toolVerification === 'skip' ? '未做' : '失败'}
                {' · '}能力 {rep.stages.capabilityAvailability === 'available' ? '可用' : '不可用'}
              </div>
            )}
            {rep.checks.map((c) => (
              <div key={c.id} className="text-[11px] text-slate-600 leading-relaxed">
                <span className={c.status === 'pass' ? 'text-emerald-600' : c.status === 'fail' ? 'text-red-600' : c.status === 'warn' ? 'text-amber-600' : 'text-slate-400'}>
                  {c.status === 'pass' ? '✓' : c.status === 'fail' ? '✗' : c.status === 'warn' ? '!' : '-'}
                </span>{' '}
                <span className="text-slate-400">{c.id}</span> {c.title}
                {c.detail && <div className="pl-5 text-slate-500">{c.detail}</div>}
              </div>
            ))}
          </div>
        )}

        {connConfirm(w)}
        {isOpen && renderCapabilityDrawer(w)}
      </div>
    );
  };

  const renderStandbyRow = (w: WorldOverview) => {
    const peers = activePeersOf(w);
    return (
      <div
        key={w.worldId}
        className="rounded-md border border-dashed border-slate-200 bg-slate-50/50 px-3 py-2 space-y-2"
        data-testid={`world-card-${w.worldId}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="text-xs font-medium text-slate-700 truncate">{w.label}</span>
            <Badge tone={WORLD_STATUS_BADGE.disconnected.tone}>已停用（备用）</Badge>
            {w.domain ? (
              <Badge tone="bg-slate-100 text-slate-600 border-slate-200">
                <span data-testid={`world-domain-${w.worldId}`}>{w.domain.label}</span>
              </Badge>
            ) : (
              <Badge tone="bg-slate-100 text-slate-500 border-slate-200">
                <span data-testid={`world-domain-${w.worldId}`}>未声明业务域</span>
              </Badge>
            )}
            <code className="text-[11px] font-mono text-slate-400">{w.worldId}</code>
          </div>
          {!bindingLocked && (
            <button
              type="button"
              onClick={() => askConnect(w)}
              disabled={busy === `${w.worldId}/conn` || pendingConn?.worldId === w.worldId}
              data-testid={`world-connect-${w.worldId}`}
              title={peers.length > 0 ? `同业务域已有在线来源，点击将提示切换` : '恢复使用此外部系统'}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-blue-700 bg-white border border-blue-200 rounded-md hover:bg-blue-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {busy === `${w.worldId}/conn` ? <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} /> : <Plug className="w-3.5 h-3.5" strokeWidth={1.5} />}
              {peers.length > 0 ? '切换到此' : '启用连接'}
            </button>
          )}
        </div>
        {connConfirm(w)}
      </div>
    );
  };

  return (
    <div className="space-y-4" data-testid="world-settings">
      {/* 顶部标题与全局操作 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
            <Globe className="w-4 h-4 text-blue-600" strokeWidth={1.5} />
            外部世界与业务域管理
          </div>
          <p className="text-xs text-slate-500 leading-relaxed">
            当前仅支持单用户。操作开关对整个部署生效，不能隔离员工权限。来源授权由外部服务执行。
            每个独占业务域（MES/MOM、ERP、CRM 等）同一时刻仅启用 <strong>1 个权威来源</strong>，同域可留多套备用随时切换；同一套外部系统（如 Odoo）也可分别担任多个业务域角色。
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {view === 'systems' && !bindingLocked && worldList.length > 0 && (
            <button
              type="button"
              onClick={() => setShowProbeDrawer((v) => !v)}
              data-testid="world-toggle-probe"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
              {showProbeDrawer ? '收起接入面板' : '接入 / 探测外部系统'}
            </button>
          )}
          <button
            type="button"
            onClick={() => void refreshAdapters()}
            disabled={loading || refreshingAll}
            data-testid="world-refresh-all"
            title="重新探测配置文件位置并刷新所有世界连接"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading || refreshingAll ? 'animate-spin' : ''}`} strokeWidth={1.5} />
            {refreshingAll ? '刷新中…' : '刷新状态'}
          </button>
        </div>
      </div>

      {bindingLocked && (
        <div
          data-testid="world-binding-locked"
          className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-800 leading-relaxed"
        >
          部署已锁定外部世界的绑定：当前不能新增、停用或切换外部系统，对接清单由部署配置管理；能力开关与连接测试仍可使用。
        </div>
      )}

      {/* 配置文件定位栏 */}
      {configFile && (
        <div
          data-testid="world-config-meta"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-[11px] text-slate-600"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <FolderSearch className="w-3.5 h-3.5 text-slate-500 shrink-0" strokeWidth={1.5} />
            <span className="font-medium text-slate-700 shrink-0">配置文件：</span>
            <code className="font-mono text-slate-800 break-all" data-testid="world-config-path">
              {configFile.path}
            </code>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <Badge tone="bg-white text-slate-600 border-slate-200">{CONFIG_SOURCE_LABEL[configFile.source]}</Badge>
            <Badge tone={configFile.exists ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-600 border-slate-200'}>
              {configFile.exists ? '已存在' : '待创建'}
            </Badge>
          </div>
        </div>
      )}

      {/* 精简为 2 个子页签 */}
      <div className="flex items-center gap-1 border-b border-slate-100 pb-2">
        <button
          type="button"
          onClick={() => setView('systems')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
            view === 'systems' ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <span>业务系统与域</span>
          {worldList.length > 0 && <span className="font-mono text-[11px] opacity-75 tabular-nums">{worldList.length}</span>}
        </button>
        <button
          type="button"
          onClick={() => setView('gaps')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
            view === 'gaps' ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <span>数据缺口</span>
        </button>
      </div>

      {/* ───────── 主视图：业务系统与域 ───────── */}
      {view === 'systems' && (
        <div className="space-y-4">
          {/* 统一接入 / 探测抽屉 */}
          {probePanelVisible && (
            <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-3.5 space-y-3" data-testid="world-connect-panel">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                  <Link2 className="w-3.5 h-3.5 text-blue-600" strokeWidth={1.5} />
                  <span>接入 / 探测外部系统</span>
                </div>
                {worldList.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowProbeDrawer(false)}
                    className="text-[11px] text-slate-500 hover:text-slate-700"
                  >
                    收起
                  </button>
                )}
              </div>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                输入服务地址即可自动识别类型：如果是 <strong>World Protocol 世界</strong>，核对后可直接写入上方配置并热启用；如果是<strong>通用第三方 MCP</strong>，将执行只读扫描并生成评估报告，供 MOM-MCP 等外部 World Adapter 做厂商映射。
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                <input
                  type="url"
                  value={probeUrl}
                  onChange={(e) => setProbeUrl(e.target.value)}
                  placeholder={`${DEFAULT_MOM_MCP_URL} 或其他外部 MCP 链接`}
                  aria-label="外部服务链接"
                  data-testid="world-probe-url-input"
                  className="sm:col-span-6 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-400"
                />
                <input
                  type="password"
                  value={probeToken}
                  onChange={(e) => setProbeToken(e.target.value)}
                  placeholder={defaultTokenConfigured ? '访问令牌（留空则使用服务端环境变量）' : '访问令牌（需要鉴权时填写）'}
                  aria-label="访问令牌"
                  data-testid="world-probe-token-input"
                  className="sm:col-span-3 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-400"
                />
                <input
                  type="text"
                  value={probeTokenEnv}
                  onChange={(e) => setProbeTokenEnv(e.target.value)}
                  placeholder={`可选：令牌变量名（默认 ${DEFAULT_MOM_MCP_TOKEN_ENV}）`}
                  aria-label="令牌环境变量名"
                  className="sm:col-span-3 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md font-mono focus:outline-none focus:ring-1 focus:ring-blue-400"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500">
                  {defaultTokenConfigured && probeUrl.trim() === DEFAULT_MOM_MCP_URL
                    ? '已检测到服务端默认访问令牌，可直接点击「探测服务」；也可在上方输入新令牌覆盖。'
                    : !defaultTokenConfigured && probeUrl.trim() === DEFAULT_MOM_MCP_URL && !probeToken.trim() && !probeTokenEnv.trim()
                      ? '默认 MOM-MCP 入口需要 Bearer 访问令牌（当前服务端未预置）：请在上方填写「访问令牌」后探测，接入时会自动存入受保护密钥文件（0600）。'
                      : '非本机地址须使用 HTTPS；若填写了访问令牌，系统将单独存于受保护密钥文件（0600），不写入配置文件正文。'}
                  {probeUrl.trim() !== DEFAULT_MOM_MCP_URL && (
                    <button
                      type="button"
                      onClick={() => {
                        setProbeUrl(DEFAULT_MOM_MCP_URL);
                        if (defaultTokenConfigured && !probeTokenEnv.trim()) setProbeTokenEnv(DEFAULT_MOM_MCP_TOKEN_ENV);
                      }}
                      className="ml-2 text-blue-600 hover:underline"
                    >
                      填入默认 MOM-MCP
                    </button>
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => void runProbe()}
                  disabled={probing || connecting}
                  data-testid="world-probe-btn"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {probing ? <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} /> : <Search className="w-3.5 h-3.5" strokeWidth={1.5} />}
                  {probing ? '探测识别中…' : '探测服务'}
                </button>
              </div>

              {worldNotes.length > 0 && (
                <div className="text-[11px] text-blue-800 space-y-0.5">
                  {worldNotes.map((n, i) => (
                    <div key={i}>• {n}</div>
                  ))}
                </div>
              )}

              {/* 分支一：World Protocol 世界，核对后写入（一次只接入一个世界） */}
              {worldDraft && (
                <div className="rounded-md border border-slate-200 bg-white p-3 space-y-2.5" data-testid="world-discovered">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-slate-800">
                    <span>发现 World Protocol 世界</span>
                    <button
                      type="button"
                      onClick={() => void connectWorld()}
                      disabled={connecting || !worldDraft.domain}
                      data-testid="world-connect-btn"
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-emerald-600 rounded-md hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      {connecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} /> : <Check className="w-3.5 h-3.5" strokeWidth={1.5} />}
                      {connecting ? '写入并启用中…' : '写入配置并启用'}
                    </button>
                  </div>

                  <div className="rounded border border-slate-200 px-2.5 py-2 space-y-1.5 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                      <input
                        type="text"
                        value={worldDraft.id}
                        onChange={(e) => setWorldDraft((prev) => (prev ? { ...prev, id: e.target.value } : prev))}
                        aria-label="世界 ID"
                        className="sm:col-span-3 px-2 py-1 text-[11px] font-mono border border-slate-200 rounded"
                      />
                      <input
                        type="text"
                        value={worldDraft.label}
                        onChange={(e) => setWorldDraft((prev) => (prev ? { ...prev, label: e.target.value } : prev))}
                        aria-label="显示名称"
                        className="sm:col-span-3 px-2 py-1 text-xs border border-slate-200 rounded"
                      />
                      {worldDraft.domainFromCard ? (
                        <div className="sm:col-span-3">
                          <Badge tone="bg-indigo-50 text-indigo-700 border-indigo-200" title="业务域由该世界能力卡片声明，写入时保持一致">
                            卡片声明域：{worldDraft.domainLabel || worldDraft.domain}
                          </Badge>
                        </div>
                      ) : (
                        <select
                          value={worldDraft.domain}
                          onChange={(e) => setWorldDraft((prev) => (prev ? { ...prev, domain: e.target.value } : prev))}
                          aria-label="业务域"
                          className="sm:col-span-3 px-2 py-1 text-xs border border-slate-200 rounded bg-white"
                        >
                          <option value="">请选择业务域（必填）</option>
                          {WORLD_DOMAINS.map((dom) => (
                            <option key={dom.id} value={dom.id}>
                              {dom.label}
                            </option>
                          ))}
                        </select>
                      )}
                      <div className="sm:col-span-3 text-[11px] text-slate-500 truncate" title={worldDraft.url}>
                        {worldDraft.sourceLabel ? `${worldDraft.sourceLabel} · ` : ''}
                        {worldDraft.operationsCount !== undefined ? `${worldDraft.operationsCount} 项操作` : worldDraft.url}
                      </div>
                    </div>
                    {existingWorldIds.has(worldDraft.id.trim()) && (
                      <div className="text-[11px] text-amber-700">
                        提示：配置中已存在 ID「{worldDraft.id.trim()}」，确认后将替换该条目；若想并存请先修改 ID。
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* 分支二：通用 MCP 只读探测 + Agent 评估报告 */}
              {extResult && (
                <div className="rounded-lg border border-slate-200 bg-white p-3.5 space-y-3" data-testid="external-mcp-result">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-800">
                          {extResult.serverInfo?.title || extResult.serverInfo?.name || '外部 MCP 服务'}
                        </span>
                        {extResult.serverInfo?.version && (
                          <Badge tone="bg-slate-50 text-slate-600 border-slate-200">v{extResult.serverInfo.version}</Badge>
                        )}
                        <Badge tone="bg-amber-50 text-amber-800 border-amber-200">通用 MCP（非 World Protocol）</Badge>
                        <Badge tone="bg-blue-50 text-blue-700 border-blue-200">
                          <Sparkles className="w-3 h-3 mr-1" strokeWidth={1.5} />
                          {extResult.summary.summarySource === 'agent' ? 'Agent 评估' : '规则评估'}
                        </Badge>
                      </div>
                      <div className="text-[11px] font-mono text-slate-400 truncate">{extResult.url}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void copyExtReport()}
                      data-testid="ext-mcp-copy-report"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
                    >
                      <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />
                      {copiedReport ? '已复制报告' : '复制评估报告'}
                    </button>
                  </div>

                  <div className="text-[11px] text-slate-600 bg-slate-50 rounded-md px-2.5 py-2">
                    该服务尚未实现 World Protocol，不会写入系统清单。可复制上方报告提交后端或适配器配置，改成世界服务后即可在此一键启用。
                  </div>

                  <div className="space-y-2 text-xs text-slate-700 leading-relaxed">
                    <div className="font-medium text-slate-900">{extResult.summary.systemOverview}</div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-slate-500">推断业务域：</span>
                      {extResult.summary.suggestedDomains.map((d) => (
                        <Badge key={d.id} tone="bg-indigo-50 text-indigo-700 border-indigo-200" title={d.reason}>
                          {d.label}（{d.reason}）
                        </Badge>
                      ))}
                    </div>
                    <ul className="list-disc pl-4 space-y-1 text-[11px] text-slate-600">
                      {extResult.summary.capabilitiesSummary.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px]">
                    <div className="rounded-md border border-amber-200 bg-amber-50/60 p-2.5 space-y-1 text-amber-900">
                      <div className="flex items-center gap-1 font-semibold">
                        <ShieldAlert className="w-3.5 h-3.5" strokeWidth={1.5} />
                        读写风险评估
                      </div>
                      <p className="leading-relaxed">{extResult.summary.readWriteAssessment}</p>
                    </div>
                    <div className="rounded-md border border-slate-200 bg-slate-50/70 p-2.5 space-y-1 text-slate-700">
                      <div className="font-semibold text-slate-800">协议差距与适配建议</div>
                      <p className="leading-relaxed">{extResult.summary.worldProtocolGap}</p>
                      <p className="leading-relaxed text-slate-600">{extResult.summary.integrationRecommendation}</p>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-slate-800 tabular-nums">
                      只读扫描工具清单（{extResult.tools.length} 项 · 资源 {extResult.resources.length} · 提示模板 {extResult.prompts.length}）
                    </div>
                    {extResult.tools.length === 0 ? (
                      <div className="text-xs text-slate-400">该 MCP 服务未返回任何工具。</div>
                    ) : (
                      <div className="rounded-md border border-slate-200 divide-y divide-slate-100 max-h-64 overflow-y-auto">
                        {extResult.tools.map((t) => (
                          <div key={t.name} className="px-3 py-2 text-[11px] space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <code className="font-mono font-medium text-slate-800">{t.name}</code>
                              <Badge
                                tone={
                                  t.riskLevel === 'read_candidate'
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : t.riskLevel === 'write_or_mutating'
                                      ? 'bg-red-50 text-red-700 border-red-200'
                                      : 'bg-slate-100 text-slate-600 border-slate-200'
                                }
                              >
                                {t.riskLevel === 'read_candidate' ? '只读候选' : t.riskLevel === 'write_or_mutating' ? '潜在写入/变更' : '性质未知'}
                              </Badge>
                              {t.readOnlyHint !== undefined && (
                                <Badge tone="bg-slate-50 text-slate-500 border-slate-200">
                                  readOnlyHint: {String(t.readOnlyHint)}
                                </Badge>
                              )}
                              {t.paramNames.length > 0 && (
                                <span className="text-slate-400 font-mono">参数：{t.paramNames.join(', ')}</span>
                              )}
                            </div>
                            {t.description && <div className="text-slate-600 leading-relaxed">{t.description}</div>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 空状态 */}
          {worlds && worldList.length === 0 && !configError && (
            <div className="rounded-lg border border-dashed border-slate-300 px-4 py-6 text-center text-xs text-slate-500 space-y-1" data-testid="world-empty">
              <div>当前尚未接入任何外部世界。</div>
              <div>在上方输入外部服务地址即可自动探测；如需手动配置，可编辑上方路径文件后点「刷新状态」。</div>
            </div>
          )}

          {/* 主体：按业务域归组（每域权威来源 + 同域备用一目了然） */}
          {worldList.length > 0 && (
            <div className="space-y-3" data-testid="world-domain-matrix">
              {multiRoleSystems.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-blue-200/70 bg-blue-50/40 px-3 py-2 text-[11px] text-slate-700">
                  <Layers className="w-3.5 h-3.5 text-blue-600 shrink-0" strokeWidth={1.5} />
                  <span>
                    多角色外部系统：{multiRoleSystems.map((s) => `${s.label}（同时担任 ${s.roles.map((r) => r.domainLabel).join('、')}）`).join('；')}
                  </span>
                </div>
              )}

              {configuredDomains.map((dom) => {
                const activeWorldsInDom = worldList.filter((w) => w.domain?.id === dom.domainId && w.status !== 'disconnected');
                const standbyWorldsInDom = worldList.filter((w) => w.domain?.id === dom.domainId && w.status === 'disconnected');
                return (
                  <div
                    key={dom.domainId}
                    className={`rounded-lg border p-3 space-y-2.5 ${
                      dom.state === 'conflict' ? 'border-amber-300 bg-amber-50/30' : 'border-slate-200 bg-slate-50/30'
                    }`}
                    data-testid={`world-domain-section-${dom.domainId}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-slate-800">{dom.domainLabel} 业务域</span>
                        <Badge
                          tone={
                            dom.state === 'conflict'
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : dom.state === 'assigned'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-slate-100 text-slate-600 border-slate-200'
                          }
                        >
                          {dom.state === 'conflict' ? '存在多个在线来源（冲突）' : dom.state === 'assigned' ? '已唯一绑定' : '当前无在线来源'}
                        </Badge>
                      </div>
                      {standbyWorldsInDom.length > 0 && (
                        <span className="text-[11px] text-slate-500" data-testid={`world-standby-${dom.domainId}`}>
                          同域备用 {standbyWorldsInDom.length} 套
                        </span>
                      )}
                    </div>

                    {activeWorldsInDom.map(renderWorldCard)}

                    {standbyWorldsInDom.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] text-slate-500">同域已停用备用来源（点击可快速切换或启用）：</div>
                        {standbyWorldsInDom.map(renderStandbyRow)}
                      </div>
                    )}
                  </div>
                );
              })}

              {nonExclusiveWorlds.length > 0 && (
                <div className="rounded-lg border border-slate-200 bg-slate-50/30 p-3 space-y-2.5" data-testid="world-domain-section-other">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-slate-800">通用域 / 未声明业务域</span>
                    <Badge tone="bg-slate-100 text-slate-600 border-slate-200">未声明仅供诊断，其他域须明确选择</Badge>
                  </div>
                  {nonExclusiveWorlds.filter((w) => w.status !== 'disconnected').map(renderWorldCard)}
                  {nonExclusiveWorlds.filter((w) => w.status === 'disconnected').map(renderStandbyRow)}
                </div>
              )}

              {unconfiguredDomains.length > 0 && (
                <div className="text-[11px] text-slate-400 px-1">
                  尚未接入的业务域：{unconfiguredDomains.map((d) => d.domainLabel).join('、')}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ───────── 数据缺口 ───────── */}
      {view === 'gaps' && <GapLedgerPanel onFeedback={onFeedback} />}

      {loading && !worlds && (
        <div className="text-xs text-slate-400 flex items-center gap-1">
          <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
          读取外部世界配置…
        </div>
      )}
    </div>
  );
}
