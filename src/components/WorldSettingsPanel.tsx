/**
 * 外部世界设置页（设置中心 →「外部世界」）。
 *
 * 规则（界面里也明说）：
 *  - 配置定位：支持环境变量 AGENTPOD_WORLDS_FILE 与常见目录自动探测，并在页内直接展示实际命中的路径。
 *  - 默认来源 MOM-MCP：可输入一个 MOM-MCP 入口链接，自动发现其暴露的一个或多个世界，确认后写入配置并热刷新适配器；
 *    令牌保存在独立受保护文件，绝不写入 .agentpod_worlds.json，也不接受 stdio 命令参数。
 *  - 其他外部 MCP（方案 A）：输入链接仅做只读自省（tools/list 等），由 Agent 总结能力、推荐业务域与读写风险。
 *  - 只能收窄：开关只能关闭世界已经提供的操作（或撤销自己之前的关闭），不能开启世界没提供的能力。
 *  - 连接 / 断开：对已配置的世界可逆（只写策略文件，配置和令牌不动）。同业务域已有权威来源时，「连接」变成「切换到此」，
 *    行内确认后一次完成「断开旧的、连接新的」；断开前会列出绑定了它的固化桌面。确认都在卡片里，不弹窗。
 */
import { Fragment, useCallback, useEffect, useState } from 'react';
import { GapLedgerPanel } from './GapLedgerPanel';
import {
  domainIsExclusive,
  orderWithComparisons,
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
  Compass,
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
}

// ───────────── 服务端返回的形状（只列用到的字段）─────────────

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
  /** 产出物契约，如 shift_capacity_snapshot@1 */
  produces?: string;
  fields?: CardField[];
  scope?: { limits: Array<{ dimension: string; value?: string; enforcement: 'source' | 'binding' | 'unverified' }>; note?: string };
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
  comparisonOf?: string;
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
}
interface DiscoveredMomDraft {
  selected: boolean;
  id: string;
  label: string;
  url: string;
  domain: string;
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

const ACCESS_LABEL = { read_only: '只读', evented: '只读 + 事件', writable: '可写' } as const;
const KIND_LABEL = { observe: '读取', subscribe: '订阅', write: '写入', query: '查询' } as const;
const STATUS_LABEL = { enabled: '已启用', not_connected: '未接入', source_unavailable: '来源不可用' } as const;
const MATURITY_LABEL = { verified: '已验证', prototype: '原型', unknown: '未验证' } as const;
const ENFORCE_LABEL = { source: '来源执行', binding: '绑定执行', unverified: '未验证' } as const;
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

/** 来源的人读名称：OpenMES（plant-a） */
const sourceName = (s?: { label: string; instance?: string }) => (s ? (s.instance ? `${s.label}（${s.instance}）` : s.label) : '');

type View = 'connections' | 'discover' | 'operations' | 'model' | 'gaps';

export function WorldSettingsPanel({ onFeedback, gatewaySettings }: WorldPanelProps) {
  const [view, setView] = useState<View>('connections');
  const [worlds, setWorlds] = useState<WorldOverview[] | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [configFile, setConfigFile] = useState<WorldConfigMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [reports, setReports] = useState<Record<string, TestReport | 'running'>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [opQuery, setOpQuery] = useState('');
  const [opStatus, setOpStatus] = useState<StatusFilter>('all');
  const [groupOpen, setGroupOpen] = useState<Record<string, boolean>>({});
  const [model, setModel] = useState<{ list: any; worlds: Record<string, any> } | null>(null);
  const [showRaw, setShowRaw] = useState(false);
  const [refreshingAll, setRefreshingAll] = useState(false);

  // 连接 / 断开：待确认的操作（行内确认，不弹窗）。switch = 同业务域已有权威来源，连接它要先断开那些世界
  const [pendingConn, setPendingConn] = useState<
    | { worldId: string; kind: 'disconnect'; desktops: string[] | null }
    | { worldId: string; kind: 'switch'; domainLabel: string; replaces: Array<{ worldId: string; label: string }> }
    | null
  >(null);
  const [showDisconnected, setShowDisconnected] = useState(true);

  // 默认来源 MOM-MCP 自动发现与接入
  const [showMomConnect, setShowMomConnect] = useState(false);
  const [momUrl, setMomUrl] = useState('');
  const [momTokenEnv, setMomTokenEnv] = useState('MOM_MCP_TOKEN');
  const [momToken, setMomToken] = useState('');
  const [momDiscovering, setMomDiscovering] = useState(false);
  const [momConnecting, setMomConnecting] = useState(false);
  const [momNotes, setMomNotes] = useState<string[]>([]);
  const [momDrafts, setMomDrafts] = useState<DiscoveredMomDraft[]>([]);

  // 方案 A：外部通用 MCP 只读发现 + Agent 总结
  const [extUrl, setExtUrl] = useState('');
  const [extTokenEnv, setExtTokenEnv] = useState('');
  const [extToken, setExtToken] = useState('');
  const [extDiscovering, setExtDiscovering] = useState(false);
  const [extResult, setExtResult] = useState<ExternalMcpDiscoveryResult | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await call<{ worlds: WorldOverview[]; configError: string | null; configFile?: WorldConfigMeta }>('GET', '/api/world/overview');
      setWorlds(d.worlds);
      setConfigError(d.configError);
      if (d.configFile) setConfigFile(d.configFile);
    } catch (e) {
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '读取外部世界失败' });
    } finally {
      setLoading(false);
    }
  }, [onFeedback]);

  const refreshAdapters = async (worldId?: string) => {
    if (worldId) {
      setBusy(`${worldId}/refresh`);
    } else {
      setRefreshingAll(true);
    }
    onFeedback(null);
    try {
      const endpoint = worldId ? `/api/world/${encodeURIComponent(worldId)}/refresh` : '/api/world/refresh';
      const d = await call<{ worlds: WorldOverview[]; configError: string | null; configFile?: WorldConfigMeta }>('POST', endpoint);
      setWorlds(d.worlds);
      setConfigError(d.configError);
      if (d.configFile) setConfigFile(d.configFile);
      setModel(null);
      if (d.configError) {
        onFeedback({ type: 'err', text: `已重读配置，但存在格式问题：${d.configError}` });
      } else if (worldId) {
        const target = d.worlds.find((x) => x.worldId === worldId);
        onFeedback({
          type: target?.status === 'ok' ? 'ok' : 'err',
          text: target?.status === 'ok'
            ? `已重新连接并刷新「${target.label}」适配器能力清单。`
            : `已刷新「${target?.label ?? worldId}」：${target?.reason || '当前不可用'}`,
        });
      } else {
        const okCount = d.worlds.filter((x) => x.status === 'ok').length;
        onFeedback({
          type: 'ok',
          text: d.worlds.length > 0
            ? `已重新定位并刷新全部适配器（${okCount}/${d.worlds.length} 就绪）。`
            : '已重新检测配置文件并刷新完成（当前未配置外部世界）。',
        });
      }
    } catch (e) {
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '刷新适配器失败' });
    } finally {
      if (worldId) setBusy(null);
      else setRefreshingAll(false);
    }
  };

  useEffect(() => {
    void load();
  }, [load]);

  // 进入「模型视图」时取一次；开关或刷新变化后清掉缓存，下次进入重新取
  useEffect(() => {
    if (view !== 'model' || model) return;
    call<{ list: any; worlds: Record<string, any> }>('GET', '/api/world/model-view')
      .then(setModel)
      .catch((e) => onFeedback({ type: 'err', text: e instanceof Error ? e.message : '读取模型视图失败' }));
  }, [view, model, onFeedback]);

  const discoverMom = async () => {
    if (!momUrl.trim()) {
      onFeedback({ type: 'err', text: '请输入 MOM-MCP 的连接或世界目录地址。' });
      return;
    }
    setMomDiscovering(true);
    onFeedback(null);
    try {
      const res = await call<{
        entryUrl: string;
        mode: 'multi' | 'single';
        worlds: Array<{
          suggestedId: string;
          label: string;
          url: string;
          domain?: { id: string; label: string };
          source?: { system: string; label: string; instance?: string };
          accessMode?: 'read_only' | 'evented' | 'writable';
          operationsCount?: number;
        }>;
        notes: string[];
      }>('POST', '/api/world/mom/discover', {
        url: momUrl.trim(),
        ...(momTokenEnv.trim() ? { tokenEnv: momTokenEnv.trim() } : {}),
        ...(momToken.trim() ? { token: momToken.trim() } : {}),
      });
      setMomNotes(res.notes);
      setMomDrafts(
        res.worlds.map((w) => ({
          selected: true,
          id: w.suggestedId,
          label: w.label,
          url: w.url,
          domain: w.domain?.id ?? '',
          sourceLabel: w.source ? sourceName(w.source) : undefined,
          accessMode: w.accessMode,
          operationsCount: w.operationsCount,
        })),
      );
      onFeedback({
        type: 'ok',
        text: `已从 MOM-MCP 发现 ${res.worlds.length} 个世界入口，请核对业务域后点击「接入并刷新」。`,
      });
    } catch (e) {
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '探测 MOM-MCP 失败' });
    } finally {
      setMomDiscovering(false);
    }
  };

  const connectMomWorlds = async () => {
    const selected = momDrafts.filter((d) => d.selected);
    if (selected.length === 0) {
      onFeedback({ type: 'err', text: '请至少勾选一个要接入的世界。' });
      return;
    }
    setMomConnecting(true);
    onFeedback(null);
    try {
      const res = await call<{
        worlds: WorldOverview[];
        configError: string | null;
        configFile?: WorldConfigMeta;
      }>('POST', '/api/world/mom/connect', {
        ...(momTokenEnv.trim() ? { tokenEnv: momTokenEnv.trim() } : {}),
        ...(momToken.trim() ? { token: momToken.trim() } : {}),
        worlds: selected.map((d) => ({
          id: d.id.trim(),
          label: d.label.trim(),
          url: d.url,
          ...(d.domain ? { domain: d.domain } : {}),
        })),
      });
      setWorlds(res.worlds);
      setConfigError(res.configError);
      if (res.configFile) setConfigFile(res.configFile);
      setModel(null);
      setMomDrafts([]);
      setMomNotes([]);
      setMomToken('');
      setShowMomConnect(false);
      onFeedback({
        type: res.configError ? 'err' : 'ok',
        text: res.configError
          ? `已写入配置但发现问题：${res.configError}`
          : `已写入配置文件并完成适配器热刷新，当前共有 ${res.worlds.length} 个世界。`,
      });
    } catch (e) {
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '写入配置并接入失败' });
    } finally {
      setMomConnecting(false);
    }
  };

  const discoverOtherMcp = async () => {
    if (!extUrl.trim()) {
      onFeedback({ type: 'err', text: '请输入外部 MCP 服务地址。' });
      return;
    }
    setExtDiscovering(true);
    onFeedback(null);
    try {
      const res = await call<ExternalMcpDiscoveryResult>('POST', '/api/world/mcp/discover', {
        url: extUrl.trim(),
        ...(extTokenEnv.trim() ? { tokenEnv: extTokenEnv.trim() } : {}),
        ...(extToken.trim() ? { token: extToken.trim() } : {}),
        ...(gatewaySettings ? { settings: gatewaySettings } : {}),
      });
      setExtResult(res);
      onFeedback({
        type: 'ok',
        text: `已完成只读探测：共发现 ${res.tools.length} 个工具，并生成${res.summary.summarySource === 'agent' ? ' Agent ' : '规则'}分析总结。`,
      });
    } catch (e) {
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '外部 MCP 探测失败' });
    } finally {
      setExtDiscovering(false);
    }
  };

  const runTest = async (id: string) => {
    setReports((r) => ({ ...r, [id]: 'running' }));
    try {
      const d = await call<{ report: TestReport }>('POST', `/api/world/${encodeURIComponent(id)}/test`);
      setReports((r) => ({ ...r, [id]: d.report }));
    } catch (e) {
      setReports((r) => {
        const { [id]: _drop, ...rest } = r;
        return rest;
      });
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '测试失败' });
    }
  };

  const toggle = async (w: WorldOverview, op: Operation) => {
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

  /** 点「断开」：先看有哪些固化桌面绑定了它，再行内确认（读不到桌面列表也照样能确认，只是影响范围写「未知」）。 */
  const askDisconnect = async (w: WorldOverview) => {
    setBusy(`${w.worldId}/conn`);
    let desktops: string[] | null = null;
    try {
      const d = await call<{ desktops: Array<{ name: string; worldIds: string[] }> }>('GET', '/api/desktops');
      desktops = d.desktops.filter((x) => x.worldIds.includes(w.worldId)).map((x) => x.name);
    } catch {
      desktops = null;
    }
    setPendingConn({ worldId: w.worldId, kind: 'disconnect', desktops });
    setBusy(null);
  };

  /** 同业务域里现在在线的权威世界（不含对照源和自己）：连接 w 会和它们互斥。 */
  const activePeersOf = (w: WorldOverview) =>
    w.domain && domainIsExclusive(w.domain.id) && !w.comparisonOf
      ? worldList.filter((x) => x.worldId !== w.worldId && !x.comparisonOf && x.status !== 'disconnected' && x.domain?.id === w.domain!.id)
      : [];

  /** 点「连接 / 切换到此」：本地看得出同域已有权威来源就直接问；否则直接请求，由服务端判断（409 时再问）。 */
  const askConnect = (w: WorldOverview) => {
    const peers = activePeersOf(w);
    if (peers.length > 0) {
      setPendingConn({ worldId: w.worldId, kind: 'switch', domainLabel: w.domain!.label, replaces: peers.map((x) => ({ worldId: x.worldId, label: x.label })) });
      return;
    }
    void setConnection(w, true);
  };

  const setConnection = async (w: WorldOverview, connected: boolean, replace = false) => {
    setBusy(`${w.worldId}/conn`);
    try {
      // 不走 call()：409 要读回要被替换的世界清单
      const res = await fetch(`/api/world/${encodeURIComponent(w.worldId)}/connection`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connected, ...(replace ? { replace: true } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data?.needsReplace) {
        setPendingConn({ worldId: w.worldId, kind: 'switch', domainLabel: data.domain?.label ?? '', replaces: data.conflictWorlds ?? [] });
        return;
      }
      if (!res.ok) throw new Error(data?.error || `请求失败（${res.status}）`);
      setPendingConn(null);
      setModel(null);
      const replaced: Array<{ label: string }> = data.replaced ?? [];
      onFeedback({
        type: 'ok',
        text: !connected ? `已断开「${w.label}」` : replaced.length ? `已切换：断开 ${replaced.map((x) => `「${x.label}」`).join('、')}，连接「${w.label}」` : `已连接「${w.label}」`,
      });
      await load();
    } catch (e) {
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '操作失败' });
    } finally {
      setBusy(null);
    }
  };

  /** 卡片里的行内确认面板（断开 / 切换）。 */
  const connConfirm = (w: WorldOverview) => {
    if (!pendingConn || pendingConn.worldId !== w.worldId) return null;
    const working = busy === `${w.worldId}/conn`;
    return (
      <div className="text-xs rounded-md border border-amber-200 bg-amber-50 text-amber-900 px-2.5 py-2 space-y-1.5" data-testid={`world-conn-confirm-${w.worldId}`}>
        {pendingConn.kind === 'disconnect' ? (
          <>
            <div className="font-medium">断开「{w.label}」？</div>
            <div className="text-amber-800">断开后模型和桌面都不会再使用它；配置和令牌保留，随时可以重新连接。</div>
            {pendingConn.desktops === null ? (
              <div className="text-amber-800">没能读取桌面列表，绑定了它的固化桌面（如果有）会提示该世界不可用。</div>
            ) : pendingConn.desktops.length > 0 ? (
              <div className="text-amber-900" data-testid={`world-conn-desktops-${w.worldId}`}>
                有 {pendingConn.desktops.length} 个固化桌面绑定了它：{pendingConn.desktops.join('、')}。断开后这些桌面里相关面板会提示该世界不可用。
              </div>
            ) : (
              <div className="text-amber-800">没有固化桌面绑定它。</div>
            )}
          </>
        ) : (
          <>
            <div className="font-medium" data-testid={`world-conn-switch-${w.worldId}`}>
              业务域「{pendingConn.domainLabel}」已有权威来源：{pendingConn.replaces.map((x) => x.label).join('、')}
            </div>
            <div className="text-amber-800">每个业务域只能有一个权威来源。连接「{w.label}」要先断开{pendingConn.replaces.length > 1 ? '它们' : '它'}；之后随时可以再切回去。</div>
          </>
        )}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void setConnection(w, pendingConn.kind === 'switch', pendingConn.kind === 'switch')}
            disabled={working}
            data-testid={`world-conn-confirm-btn-${w.worldId}`}
            className="px-2.5 py-1 text-xs font-medium text-amber-900 border border-amber-300 rounded-md bg-white hover:bg-amber-100 disabled:opacity-50"
          >
            {working ? '处理中…' : pendingConn.kind === 'switch' ? `断开 ${pendingConn.replaces.map((x) => x.label).join('、')} 并连接「${w.label}」` : '确认断开'}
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

  const subTab = (id: View, text: string) => (
    <button
      type="button"
      onClick={() => setView(id)}
      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${view === id ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-slate-100'}`}
    >
      {text}
    </button>
  );

  const worldList = worlds ?? [];
  const okWorlds = worldList.filter((w) => w.status === 'ok');
  const domainInputs = worldList.map((w) => ({
    worldId: w.worldId,
    label: w.label,
    status: w.status,
    comparisonOf: w.comparisonOf,
    domain: w.domain,
    conflictWorlds: w.conflictWorlds,
    source: w.caps?.card?.source,
  }));
  const domainAuthorities = summarizeDomainAuthorities(domainInputs);
  const multiRoleSystems = summarizeMultiRoleSystems(domainInputs);
  const activeDomainAuthorities = domainAuthorities.filter((d) => d.state !== 'unassigned' || d.standby.length > 0 || ['mes', 'erp', 'crm'].includes(d.domainId));
  const disconnectedWorlds = orderWithComparisons(worldList.filter((w) => w.status === 'disconnected'));
  const momPanelVisible = showMomConnect || (worlds !== null && worldList.length === 0);

  return (
    <div className="space-y-4" data-testid="world-settings">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
            <Globe className="w-4 h-4" strokeWidth={1.5} />
            外部世界与适配器管理
          </div>
          <p className="text-xs text-slate-500 leading-relaxed">
            支持默认来源 MOM-MCP 链接一键发现并写入配置、热刷新适配器，以及外部通用 MCP 的只读探测与 Agent 能力评估。
            每个独占业务域（MES/MOM、ERP、CRM 等）仅允许 <strong>1 套权威系统</strong>；同一外部系统（如 Odoo）可通过不同连接分别承担多个业务域角色。
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {view === 'connections' && worldList.length > 0 && (
            <button
              type="button"
              onClick={() => setShowMomConnect((v) => !v)}
              data-testid="world-toggle-mom-connect"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
              接入 MOM-MCP
            </button>
          )}
          <button
            type="button"
            onClick={() => void refreshAdapters()}
            disabled={loading || refreshingAll}
            data-testid="world-refresh-all"
            title="重新探测配置文件位置、读取 .agentpod_worlds.json 并向所有 MCP World Adapter 重新握手获取最新能力清单"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading || refreshingAll ? 'animate-spin' : ''}`} strokeWidth={1.5} />
            {refreshingAll ? '刷新中…' : '刷新适配器'}
          </button>
        </div>
      </div>

      {/* 配置文件自动定位状态栏 */}
      {configFile && (
        <div
          data-testid="world-config-meta"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-[11px] text-slate-600"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <FolderSearch className="w-3.5 h-3.5 text-slate-500 shrink-0" strokeWidth={1.5} />
            <span className="font-medium text-slate-700 shrink-0">配置文件路径：</span>
            <code className="font-mono text-slate-800 break-all" data-testid="world-config-path">{configFile.path}</code>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <Badge tone="bg-white text-slate-600 border-slate-200">{CONFIG_SOURCE_LABEL[configFile.source]}</Badge>
            <Badge tone={configFile.exists ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-600 border-slate-200'}>
              {configFile.exists ? '已存在' : '未创建'}
            </Badge>
          </div>
        </div>
      )}

      {configError && (
        <div className="rounded-lg border border-red-200 bg-red-50 text-red-800 px-3.5 py-2.5 text-xs" role="alert">
          世界清单加载失败：{configError}
        </div>
      )}

      {/* 导航页签：即使尚未配置世界也常驻，确保「接入 MOM-MCP」和「发现外部 MCP」随时可用 */}
      <div className="flex items-center gap-1 border-b border-slate-100 pb-2 overflow-x-auto">
        {subTab('connections', '连接与域权威')}
        {subTab('discover', '发现外部 MCP')}
        {subTab('operations', '能力与启用')}
        {subTab('model', '模型视图')}
        {subTab('gaps', '缺口')}
      </div>

      {/* ───────── 连接与域权威 ───────── */}
      {view === 'connections' && (
        <div className="space-y-3">
          {momPanelVisible && (
            <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-3.5 space-y-3" data-testid="mom-connect-panel">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                  <Link2 className="w-3.5 h-3.5 text-blue-600" strokeWidth={1.5} />
                  <span>默认来源 MOM-MCP 自动发现与接入</span>
                </div>
                {worldList.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowMomConnect(false)}
                    className="text-[11px] text-slate-500 hover:text-slate-700"
                  >
                    收起
                  </button>
                )}
              </div>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                输入 MOM-MCP 服务或世界清单地址后，系统会自动拉取其暴露的一个或多个世界及能力卡片，核对后自动生成/更新上方定位到的 <code className="px-1 rounded bg-white">.agentpod_worlds.json</code> 并热刷新适配器。
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                <input
                  type="url"
                  value={momUrl}
                  onChange={(e) => setMomUrl(e.target.value)}
                  placeholder="https://mom.example.com/mcp 或 http://127.0.0.1:4181/mcp"
                  aria-label="MOM-MCP 服务链接"
                  data-testid="mom-url-input"
                  className="sm:col-span-6 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-400"
                />
                <input
                  type="text"
                  value={momTokenEnv}
                  onChange={(e) => setMomTokenEnv(e.target.value)}
                  placeholder="令牌变量名（默认 MOM_MCP_TOKEN）"
                  aria-label="令牌环境变量名"
                  className="sm:col-span-3 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md font-mono focus:outline-none focus:ring-1 focus:ring-blue-400"
                />
                <input
                  type="password"
                  value={momToken}
                  onChange={(e) => setMomToken(e.target.value)}
                  placeholder="访问令牌（可选，不进配置文件）"
                  aria-label="访问令牌"
                  data-testid="mom-token-input"
                  className="sm:col-span-3 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-400"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500">
                  非本机地址须使用 HTTPS；若填写了访问令牌，服务端会存入权限 0600 的独立密钥文件，绝不写入配置正文。
                </span>
                <button
                  type="button"
                  onClick={() => void discoverMom()}
                  disabled={momDiscovering || momConnecting}
                  data-testid="mom-discover-btn"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {momDiscovering ? <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} /> : <Search className="w-3.5 h-3.5" strokeWidth={1.5} />}
                  {momDiscovering ? '探测中…' : '探测并列出世界'}
                </button>
              </div>

              {momNotes.length > 0 && (
                <div className="text-[11px] text-blue-800 space-y-0.5">
                  {momNotes.map((n, i) => (
                    <div key={i}>• {n}</div>
                  ))}
                </div>
              )}

              {momDrafts.length > 0 && (
                <div className="rounded-md border border-slate-200 bg-white p-3 space-y-2.5" data-testid="mom-discovered-list">
                  <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-800">
                    <span>发现的世界入口（共 {momDrafts.length} 个）</span>
                    <button
                      type="button"
                      onClick={() => void connectMomWorlds()}
                      disabled={momConnecting}
                      data-testid="mom-connect-btn"
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-emerald-600 rounded-md hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      {momConnecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} /> : <Check className="w-3.5 h-3.5" strokeWidth={1.5} />}
                      {momConnecting ? '写入并刷新中…' : '写入配置并刷新适配器'}
                    </button>
                  </div>
                  <div className="space-y-2">
                    {momDrafts.map((d, idx) => (
                      <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center rounded border border-slate-200 px-2.5 py-2 text-xs">
                        <label className="sm:col-span-3 flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={d.selected}
                            onChange={(e) =>
                              setMomDrafts((prev) => prev.map((x, i) => (i === idx ? { ...x, selected: e.target.checked } : x)))
                            }
                            className="rounded border-slate-300"
                          />
                          <input
                            type="text"
                            value={d.id}
                            onChange={(e) =>
                              setMomDrafts((prev) => prev.map((x, i) => (i === idx ? { ...x, id: e.target.value } : x)))
                            }
                            aria-label="世界 ID"
                            className="w-full px-2 py-1 text-[11px] font-mono border border-slate-200 rounded"
                          />
                        </label>
                        <input
                          type="text"
                          value={d.label}
                          onChange={(e) =>
                            setMomDrafts((prev) => prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)))
                          }
                          aria-label="显示名称"
                          className="sm:col-span-3 px-2 py-1 text-xs border border-slate-200 rounded"
                        />
                        <select
                          value={d.domain}
                          onChange={(e) =>
                            setMomDrafts((prev) => prev.map((x, i) => (i === idx ? { ...x, domain: e.target.value } : x)))
                          }
                          aria-label="业务域"
                          className="sm:col-span-2 px-2 py-1 text-xs border border-slate-200 rounded bg-white"
                        >
                          <option value="">自动识别 / 未指定</option>
                          {WORLD_DOMAINS.map((dom) => (
                            <option key={dom.id} value={dom.id}>
                              {dom.label}
                            </option>
                          ))}
                        </select>
                        <div className="sm:col-span-4 text-[11px] text-slate-500 truncate" title={d.url}>
                          {d.sourceLabel ? `${d.sourceLabel} · ` : ''}
                          {d.operationsCount !== undefined ? `${d.operationsCount} 项操作 · ` : ''}
                          <span className="font-mono">{d.url}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {worlds && worldList.length === 0 && !configError && (
            <div className="rounded-lg border border-dashed border-slate-300 px-4 py-6 text-center text-xs text-slate-500 space-y-1" data-testid="world-empty">
              <div>当前尚未接入任何外部世界。</div>
              <div>可直接在上方输入 MOM-MCP 链接自动发现并生成配置，或手动在定位路径创建配置后点击右上角「刷新适配器」。</div>
            </div>
          )}

          {worldList.length > 0 && (
            <>
              {/* 业务域单权威矩阵 + 多角色外部系统汇总 */}
              <div className="rounded-lg border border-slate-200 bg-white p-3.5 space-y-2.5" data-testid="world-domain-matrix">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                    <Layers className="w-3.5 h-3.5 text-slate-500" strokeWidth={1.5} />
                    <span>业务域权威来源（每域仅限 1 套 · 外部系统可兼任多域角色）</span>
                  </div>
                  {multiRoleSystems.length > 0 && (
                    <span className="text-[11px] text-slate-500">
                      多角色系统：{multiRoleSystems.map((s) => `${s.label}（${s.roles.map((r) => r.domainLabel).join(' + ')}）`).join('；')}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {activeDomainAuthorities.map((d) => (
                    <div
                      key={d.domainId}
                      className={`rounded-md border px-2.5 py-2 text-[11px] ${
                        d.state === 'conflict'
                          ? 'border-amber-300 bg-amber-50/70'
                          : d.state === 'assigned'
                            ? 'border-slate-200 bg-slate-50/50'
                            : 'border-dashed border-slate-200 bg-white'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-semibold text-slate-800">{d.domainLabel}</span>
                        <span
                          className={
                            d.state === 'conflict'
                              ? 'text-amber-700 font-medium'
                              : d.state === 'assigned'
                                ? 'text-emerald-700 font-medium'
                                : 'text-slate-400'
                          }
                        >
                          {d.state === 'conflict' ? '冲突' : d.state === 'assigned' ? '已唯一绑定' : '未接入'}
                        </span>
                      </div>
                      <div className="mt-1 text-slate-600 truncate">
                        {d.state === 'unassigned'
                          ? d.standby.length > 0 ? '当前没有在线来源，可连接下面的备用' : '可在配置中指定该域连接'
                          : d.worlds.map((w) => w.sourceLabel || w.label).join(' / ')}
                      </div>
                      {d.standby.length > 0 && (
                        <div className="mt-0.5 text-[10px] text-slate-500 truncate" data-testid={`world-standby-${d.domainId}`}>
                          备用（已断开）：{d.standby.map((s) => s.label).join('、')}
                        </div>
                      )}
                      {d.comparisons.length > 0 && (
                        <div className="mt-0.5 text-[10px] text-slate-400 truncate">
                          桌面对照：{d.comparisons.map((c) => c.label).join('、')}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {orderWithComparisons(worldList.filter((w) => w.status !== 'disconnected')).map((w) => {
                const card = w.caps?.card;
                const rep = reports[w.worldId];
                const isRefreshingOne = busy === `${w.worldId}/refresh`;
                const multiRole = card?.source.system ? multiRoleSystems.find((s) => s.system === card.source.system) : undefined;
                const sameDomain = (w.conflictWorlds ?? []).filter((id) => id !== w.worldId).map((id) => worldList.find((x) => x.worldId === id)?.label ?? id);
                return (
                  <div
                    key={w.worldId}
                    className={`rounded-lg border border-slate-200 p-3.5 space-y-2.5 ${w.comparisonOf ? 'ml-5 bg-slate-50/40' : 'bg-white'}`}
                    data-testid={`world-card-${w.worldId}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="text-sm font-medium text-slate-800 truncate">{w.label}</span>
                        <code className="text-[11px] font-mono text-slate-400">{w.worldId}</code>
                        <Badge tone={w.status === 'ok' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : w.status === 'conflict' ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-red-50 text-red-700 border-red-200'}>
                          {w.status === 'ok' ? '已连接' : w.status === 'conflict' ? '业务域冲突' : '不可用'}
                        </Badge>
                        {w.comparisonOf
                          ? <Badge tone="bg-slate-50 text-slate-600 border-slate-200">桌面只读对照 · {worldList.find((x) => x.worldId === w.comparisonOf)?.label ?? w.comparisonOf}</Badge>
                          : w.caps && <Badge tone="bg-slate-50 text-slate-600 border-slate-200">{ACCESS_LABEL[w.caps.accessMode]}</Badge>}
                        {w.domain ? (
                          <Badge
                            tone="bg-indigo-50 text-indigo-700 border-indigo-200"
                            title={`业务域：${w.domain.from === 'card' ? '来自世界的能力卡片' : '管理员在 .agentpod_worlds.json 里声明'}。每个业务域只能有一个权威来源。`}
                          >
                            <span data-testid={`world-domain-${w.worldId}`}>{w.domain.label}{domainIsExclusive(w.domain.id) ? '' : ' · 不检查重复'}</span>
                          </Badge>
                        ) : !w.comparisonOf && (
                          <Badge
                            tone="bg-amber-50 text-amber-800 border-amber-200"
                            title="这个世界没有详细卡片，配置里也没有声明业务域，所以无法检查它是否与别的世界重复。请在 .agentpod_worlds.json 的该世界下加 domain（mes / erp / scm / crm / qms / wms / plm / other）。"
                          >
                            <span data-testid={`world-domain-${w.worldId}`}>未声明业务域，无法检查重复</span>
                          </Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => void askDisconnect(w)}
                          disabled={busy === `${w.worldId}/conn` || pendingConn?.worldId === w.worldId}
                          data-testid={`world-disconnect-${w.worldId}`}
                          title="断开后模型和桌面都不再使用它；配置和令牌保留，可随时重新连接"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          <Unplug className="w-3.5 h-3.5" strokeWidth={1.5} />
                          断开
                        </button>
                        <button
                          type="button"
                          onClick={() => void refreshAdapters(w.worldId)}
                          disabled={isRefreshingOne || refreshingAll}
                          data-testid={`world-refresh-${w.worldId}`}
                          title="清空该世界能力缓存并重新连接 MCP 适配器读取最新卡片"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingOne ? 'animate-spin' : ''}`} strokeWidth={1.5} />
                          {isRefreshingOne ? '刷新中…' : '刷新'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void runTest(w.worldId)}
                          disabled={rep === 'running'}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          {rep === 'running' ? <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} /> : <Check className="w-3.5 h-3.5" strokeWidth={1.5} />}
                          {rep === 'running' ? '测试中…' : '测试连接'}
                        </button>
                      </div>
                    </div>

                    {multiRole && !w.comparisonOf && (
                      <div className="text-[11px] text-slate-500">
                        系统多角色：{multiRole.label} 同时承担 {multiRole.roles.map((r) => r.domainLabel).join('、')} 职责
                      </div>
                    )}

                    {card ? (
                      <div className="text-xs text-slate-600">
                        <span className="font-medium text-slate-800">{card.domain.label}</span>
                        <span className="mx-1.5 text-slate-400">→</span>
                        <span className="font-medium text-slate-800" data-testid={`world-source-${w.worldId}`}>{sourceName(card.source)}</span>
                        <span className="ml-2 text-slate-400">来源版本 {card.source.version} · 映射 {card.source.mappingVersion} · 清单 {card.cardRevision}</span>
                      </div>
                    ) : w.status === 'ok' ? (
                      <div className="text-xs text-slate-500">该世界未提供详细能力卡片（基础卡片）：没有字段含义、标识符和范围信息。</div>
                    ) : null}

                    {w.reason && <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-2 leading-relaxed">{w.reason}</div>}
                    {sameDomain.length > 0 && (
                      <div className="text-xs text-amber-800" data-testid={`world-conflict-with-${w.worldId}`}>
                        同一业务域的其他世界：{sameDomain.join('、')}。同一个外部系统可以用两个身份接入，前提是两条连接声明的业务域不同。
                      </div>
                    )}
                    {w.status === 'unavailable' && <div className="text-xs text-red-700">世界服务当前无法访问；不会回退到别的来源或模拟数据。</div>}

                    {w.change && (
                      <div className="text-xs rounded-md border border-amber-200 bg-amber-50 text-amber-900 px-2.5 py-2 space-y-1.5" data-testid={`world-change-${w.worldId}`}>
                        <div className="flex items-center gap-1 font-medium">
                          <AlertTriangle className="w-3.5 h-3.5" strokeWidth={1.5} />
                          来源有变化：{w.change.changed.map((k) => CHANGED_LABEL[k]).join('、')}
                        </div>
                        <div className="text-amber-800">
                          {w.change.changed.map((k) => `${CHANGED_LABEL[k]}：${w.change!.from[k] || '（无）'} → ${w.change!.to[k] || '（无）'}`).join('；')}
                        </div>
                        {w.change.cursorsInvalidated && <div>来源系统已更换：旧的事件游标已作废，已保存的分析需标明出自哪个来源。</div>}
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
                  </div>
                );
              })}

              {/* 已断开的世界：折叠成一组，列表不会被同类系统塞满；可一键连接或切换 */}
              {disconnectedWorlds.length > 0 && (
                <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50/40" data-testid="world-disconnected-group">
                  <button
                    type="button"
                    onClick={() => setShowDisconnected((v) => !v)}
                    aria-expanded={showDisconnected}
                    className="w-full flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium text-slate-600 text-left"
                  >
                    {showDisconnected ? <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} /> : <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />}
                    已断开（{disconnectedWorlds.length}）
                    <span className="font-normal text-slate-400">· 模型和桌面不会使用；配置和令牌保留</span>
                  </button>
                  {showDisconnected && (
                    <div className="px-3.5 pb-3 space-y-2">
                      {disconnectedWorlds.map((w) => {
                        const peers = activePeersOf(w);
                        return (
                          <div key={w.worldId} className="rounded-md border border-slate-200 bg-white px-3 py-2 space-y-2" data-testid={`world-card-${w.worldId}`}>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2 min-w-0">
                                <span className="text-sm font-medium text-slate-700 truncate">{w.label}</span>
                                <code className="text-[11px] font-mono text-slate-400">{w.worldId}</code>
                                <Badge tone="bg-slate-100 text-slate-600 border-slate-200">已断开</Badge>
                                {w.comparisonOf && <Badge tone="bg-slate-50 text-slate-600 border-slate-200">桌面只读对照 · {worldList.find((x) => x.worldId === w.comparisonOf)?.label ?? w.comparisonOf}</Badge>}
                                {w.domain && (
                                  <Badge tone="bg-indigo-50 text-indigo-700 border-indigo-200">
                                    <span data-testid={`world-domain-${w.worldId}`}>{w.domain.label}</span>
                                  </Badge>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => askConnect(w)}
                                disabled={busy === `${w.worldId}/conn` || pendingConn?.worldId === w.worldId}
                                data-testid={`world-connect-${w.worldId}`}
                                title={peers.length > 0 ? `业务域「${w.domain!.label}」已有权威来源，连接它需要先断开那些世界` : '重新连接这个世界'}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-700 border border-blue-200 rounded-md hover:bg-blue-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                              >
                                {busy === `${w.worldId}/conn` ? <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} /> : <Plug className="w-3.5 h-3.5" strokeWidth={1.5} />}
                                {peers.length > 0 ? '切换到此' : '连接'}
                              </button>
                            </div>
                            {connConfirm(w)}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ───────── 方案 A：发现外部 MCP 并由 Agent 总结 ───────── */}
      {view === 'discover' && (
        <div className="space-y-3" data-testid="external-mcp-discover-panel">
          <div className="rounded-lg border border-slate-200 bg-white p-3.5 space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
              <Compass className="w-4 h-4 text-blue-600" strokeWidth={1.5} />
              <span>发现与评估外部 MCP 服务（方案 A：只读自省 + Agent 总结）</span>
            </div>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              输入外部通用 MCP 的 Streamable HTTP 链接，服务端仅拉取只读元信息（<code className="px-1 rounded bg-slate-100">tools/list</code>、<code className="px-1 rounded bg-slate-100">resources/list</code>、<code className="px-1 rounded bg-slate-100">prompts/list</code>），<strong>不会触发任何业务工具调用</strong>，并自动由 Agent 总结能力范围、推断业务域与读写风险。
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <input
                type="url"
                value={extUrl}
                onChange={(e) => setExtUrl(e.target.value)}
                placeholder="https://external-mcp.example.com/mcp"
                aria-label="外部 MCP 服务链接"
                data-testid="ext-mcp-url-input"
                className="sm:col-span-6 px-2.5 py-1.5 text-xs border border-slate-200 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-400"
              />
              <input
                type="text"
                value={extTokenEnv}
                onChange={(e) => setExtTokenEnv(e.target.value)}
                placeholder="可选：环境变量名"
                aria-label="外部 MCP 环境变量名"
                className="sm:col-span-3 px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-400"
              />
              <input
                type="password"
                value={extToken}
                onChange={(e) => setExtToken(e.target.value)}
                placeholder="可选：临时探测令牌"
                aria-label="外部 MCP 访问令牌"
                className="sm:col-span-3 px-2.5 py-1.5 text-xs border border-slate-200 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-400"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => void discoverOtherMcp()}
                disabled={extDiscovering}
                data-testid="ext-mcp-discover-btn"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {extDiscovering ? <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} /> : <Sparkles className="w-3.5 h-3.5" strokeWidth={1.5} />}
                {extDiscovering ? '探测与分析中…' : '只读探测并由 Agent 总结'}
              </button>
            </div>
          </div>

          {extResult && (
            <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3" data-testid="external-mcp-result">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-slate-800">
                      {extResult.serverInfo?.title || extResult.serverInfo?.name || '外部 MCP 服务'}
                    </span>
                    {extResult.serverInfo?.version && (
                      <Badge tone="bg-slate-50 text-slate-600 border-slate-200">v{extResult.serverInfo.version}</Badge>
                    )}
                    <Badge tone={extResult.supportsWorldProtocol ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-800 border-amber-200'}>
                      {extResult.supportsWorldProtocol ? '支持 World Protocol' : '通用 MCP（非 World Protocol）'}
                    </Badge>
                    <Badge tone="bg-blue-50 text-blue-700 border-blue-200">
                      {extResult.summary.summarySource === 'agent' ? 'Agent 总结' : '规则审计总结'}
                    </Badge>
                  </div>
                  <div className="text-[11px] font-mono text-slate-400 truncate">{extResult.url}</div>
                </div>
                {extResult.supportsWorldProtocol && (
                  <button
                    type="button"
                    onClick={() => {
                      setMomUrl(extResult.url);
                      setMomTokenEnv(extTokenEnv);
                      setMomToken(extToken);
                      setShowMomConnect(true);
                      setView('connections');
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 whitespace-nowrap shrink-0"
                  >
                    转为 World 接入
                  </button>
                )}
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
                  <div className="font-semibold text-slate-800">World 协议差距与接入建议</div>
                  <p className="leading-relaxed">{extResult.summary.worldProtocolGap}</p>
                  <p className="leading-relaxed text-slate-600">{extResult.summary.integrationRecommendation}</p>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-medium text-slate-800 tabular-nums">
                  工具清单（{extResult.tools.length} 项 · 资源 {extResult.resources.length} · 提示模板 {extResult.prompts.length}）
                </div>
                {extResult.tools.length === 0 ? (
                  <div className="text-xs text-slate-400">该 MCP 服务未返回任何工具。</div>
                ) : (
                  <div className="rounded-md border border-slate-200 divide-y divide-slate-100 max-h-72 overflow-y-auto">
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
                            {t.riskLevel === 'read_candidate' ? '疑似只读' : t.riskLevel === 'write_or_mutating' ? '潜在写入/变更' : '性质未知'}
                          </Badge>
                          {t.readOnlyHint !== undefined && (
                            <Badge tone="bg-slate-50 text-slate-500 border-slate-200">
                              readOnlyHint: {String(t.readOnlyHint)}
                            </Badge>
                          )}
                          {t.paramNames.length > 0 && (
                            <span className="text-slate-400 font-mono">
                              参数：{t.paramNames.join(', ')}
                            </span>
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

      {/* ───────── 能力与启用 ───────── */}
      {view === 'operations' && (
        <div className="space-y-4">
          {okWorlds.length === 0 && <div className="text-xs text-slate-500">没有可用的世界。请先在「连接与域权威」里接入并检查状态。</div>}
          {okWorlds.length > 0 && (
            <div className="flex flex-wrap items-center gap-2" data-testid="world-ops-controls">
              <label className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2" strokeWidth={1.5} />
                <input
                  type="search"
                  value={opQuery}
                  onChange={(e) => setOpQuery(e.target.value)}
                  placeholder="搜索名称或 ID"
                  aria-label="搜索能力"
                  className="pl-7 pr-2 py-1.5 text-xs border border-slate-200 rounded-md w-48 focus:outline-none focus:ring-1 focus:ring-blue-300"
                />
              </label>
              <div className="flex items-center gap-1" role="group" aria-label="状态筛选">
                {([['all', '全部'], ['on', '已启用'], ['closed', '已关闭'], ['unusable', '未接入 / 不可用'], ['attention', '需要关注']] as const).map(([id, text]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={opStatus === id}
                    onClick={() => setOpStatus(id)}
                    className={`px-2 py-1 text-[11px] rounded-md border transition-colors ${opStatus === id ? 'bg-blue-50 text-blue-700 border-blue-200' : 'text-slate-600 border-slate-200 hover:bg-slate-50'}`}
                  >
                    {text}
                  </button>
                ))}
              </div>
            </div>
          )}
          {okWorlds.map((w) => {
            const filter = { query: opQuery, status: opStatus };
            const filtering = isFiltering(filter);
            const groups = groupByKind(filterOps(w.operations, filter));
            const summary = summarizeOps(w.operations);
            const card = w.caps?.card;
            if (filtering && groups.length === 0) return null;
            return (
              <div key={w.worldId} className="space-y-2" data-testid={`world-ops-${w.worldId}`}>
                <div className="text-xs font-medium text-slate-800">
                  {w.label}
                  {card
                    ? <span className="ml-2 font-normal text-slate-500">{card.domain.label} → {sourceName(card.source)}</span>
                    : w.domain && <span className="ml-2 font-normal text-slate-500">{w.domain.label}</span>}
                </div>
                <div className="flex flex-wrap items-center gap-1.5" data-testid={`world-summary-${w.worldId}`}>
                  <Badge tone="bg-slate-50 text-slate-600 border-slate-200">共 {summary.total} 项</Badge>
                  {summary.on > 0 && <Badge tone="bg-emerald-50 text-emerald-700 border-emerald-200">已启用 {summary.on}</Badge>}
                  {summary.closed > 0 && <Badge tone="bg-slate-100 text-slate-600 border-slate-200">已关闭 {summary.closed}</Badge>}
                  {summary.unusable > 0 && <Badge tone="bg-red-50 text-red-700 border-red-200">未接入 / 不可用 {summary.unusable}</Badge>}
                  {summary.writeLocked > 0 && <Badge tone="bg-slate-50 text-slate-500 border-slate-200">写入暂不可用 {summary.writeLocked}</Badge>}
                  {summary.attention > 0 && <Badge tone="bg-amber-50 text-amber-800 border-amber-200">需要关注 {summary.attention}</Badge>}
                </div>
                {card && card.identifiers.length > 0 && (
                  <div className="text-[11px] text-slate-500">
                    可用于跨系统对账的标识符：{card.identifiers.map((i) => `${i.label}（${i.kind}）`).join('、')}。类型相同且值完全相等才算同一个业务实体。
                  </div>
                )}
                {groups.map(({ kind, ops }) => {
                  const gKey = `${w.worldId}/${kind}`;
                  const groupIsOpen = filtering || (groupOpen[gKey] ?? defaultGroupOpen(kind, w.operations.length, ops));
                  const onCount = ops.filter((x) => summarizeOps([x]).on === 1).length;
                  return (
                    <div key={kind} className="rounded-lg border border-slate-200 bg-white divide-y divide-slate-100" data-testid={`world-group-${w.worldId}-${kind}`}>
                      <button
                        type="button"
                        aria-expanded={groupIsOpen}
                        onClick={() => setGroupOpen((g) => ({ ...g, [gKey]: !groupIsOpen }))}
                        className="w-full flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium text-slate-500 bg-slate-50 rounded-t-lg text-left hover:bg-slate-100"
                      >
                        {groupIsOpen ? <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} /> : <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />}
                        <span>{KIND_LABEL[kind]}</span>
                        <span className="font-normal text-slate-400">{kind === 'write' ? `${ops.length} 项 · 暂不可用` : `已启用 ${onCount}/${ops.length}`}</span>
                      </button>
                      {groupIsOpen && ops.map((o) => {
                        const key = `${w.worldId}/${o.id}`;
                        const open = expanded[key];
                        const locked = o.status === 'not_connected' || o.kind === 'write';
                        const on = !o.disabledByPolicy && !locked;
                        return (
                          <Fragment key={o.id}>
                            <div className="flex items-center gap-2 px-3 py-2" data-testid={`op-${o.id}`}>
                              <button
                                type="button"
                                onClick={() => setExpanded((e) => ({ ...e, [key]: !open }))}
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
                                  <Badge tone={statusTone(o.status)} title={o.reason}>{STATUS_LABEL[o.status]}</Badge>
                                  {o.maturity && o.maturity !== 'verified' && <Badge tone="bg-amber-50 text-amber-800 border-amber-200">{MATURITY_LABEL[o.maturity]}</Badge>}
                                  {o.disabledByPolicy && <Badge tone="bg-slate-100 text-slate-600 border-slate-200">已被关闭</Badge>}
                                  {o.produces && <Badge tone="bg-blue-50 text-blue-700 border-blue-200" title={o.produces}>产出{producesLabel(o.produces)}</Badge>}
                                </div>
                                <code className="text-[11px] text-slate-400">{o.id}</code>
                                {(o.objectType ?? o.capability) && <span className="ml-2 text-[11px] text-slate-400">对象：{o.objectType ?? o.capability}</span>}
                                {o.status !== 'enabled' && o.reason && <div className="text-[11px] text-slate-500" data-testid={`op-reason-${o.id}`}>{reasonLabel(o.reason)}</div>}
                              </div>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={on}
                                aria-label={`${o.label} 开关`}
                                disabled={locked || busy === key}
                                title={o.kind === 'write' ? '写入需要「人批准」流程，暂不可用' : o.status === 'not_connected' ? '来源没有这项能力，无法开启' : on ? '点击关闭' : '点击重新打开'}
                                onClick={() => void toggle(w, o)}
                                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${on ? 'bg-blue-600' : 'bg-slate-300'}`}
                              >
                                <span className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${on ? 'translate-x-4' : 'translate-x-0.5'}`} />
                              </button>
                            </div>
                            {open && (
                              <div className="px-9 pb-3 pt-1 space-y-2 text-[11px] text-slate-600 bg-slate-50/60" data-testid={`op-detail-${o.id}`}>
                                {o.objectType && <div>对象类型：{o.objectType}</div>}
                                {o.eventKinds && <div>事件种类：{o.eventKinds.join('、')}</div>}
                                {o.freshness && <div>新鲜度：{o.freshness.mode}{o.freshness.maxAgeSeconds ? `（最长滞后 ${o.freshness.maxAgeSeconds} 秒）` : ''}</div>}
                                {o.scope && (
                                  <div className="space-y-0.5">
                                    <div>范围限制：</div>
                                    {o.scope.limits.map((l, i) => (
                                      <div key={i} className="pl-3 flex items-center gap-1.5">
                                        <span>{l.dimension}{l.value ? ` = ${l.value}` : ''}</span>
                                        <Badge tone={l.enforcement === 'unverified' ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200'}>{ENFORCE_LABEL[l.enforcement]}</Badge>
                                      </div>
                                    ))}
                                    {o.scope.limits.some((l) => l.enforcement === 'unverified') && <div className="pl-3 text-amber-800">标为「未验证」的限制没有被证实执行，不能据此说这是全貌。</div>}
                                    {o.scope.note && <div className="pl-3 text-slate-500">{o.scope.note}</div>}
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
                                          <td className="pr-3 py-1">{f.type}{f.unit ? `（${f.unit}）` : ''}</td>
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
                                {!o.scope && !o.fields && !o.freshness && !o.eventKinds && <div className="text-slate-400">该操作没有更多说明（基础卡片）。</div>}
                              </div>
                            )}
                          </Fragment>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            );
          })}
          {isFiltering({ query: opQuery, status: opStatus }) && okWorlds.every((w) => filterOps(w.operations, { query: opQuery, status: opStatus }).length === 0) && (
            <div className="text-xs text-slate-500" data-testid="world-ops-nomatch">没有符合条件的操作。清空搜索词或切回「全部」。</div>
          )}
        </div>
      )}

      {/* ───────── 缺口 ───────── */}
      {view === 'gaps' && <GapLedgerPanel onFeedback={onFeedback} />}

      {/* ───────── 模型视图 ───────── */}
      {view === 'model' && (
        <div className="space-y-3" data-testid="world-model-view">
          <p className="text-xs text-slate-500 leading-relaxed">
            这是模型通过 <code className="px-1 rounded bg-slate-100">world_list</code> / <code className="px-1 rounded bg-slate-100">world_describe</code> 实际看到的内容。
            被关闭的操作不会出现；「未接入」的会出现，模型据此如实告诉用户缺什么。
          </p>
          {!model && <div className="text-xs text-slate-400 flex items-center gap-1"><Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />读取中…</div>}
          {model &&
            (model.list.worlds ?? []).map((lw: any) => {
              const d = model.worlds[lw.world_id];
              return (
                <div key={lw.world_id} className="rounded-lg border border-slate-200 bg-white p-3.5 space-y-2">
                  <div className="text-xs font-medium text-slate-800">
                    {lw.label}
                    {lw.source && <span className="ml-2 font-normal text-slate-500">{lw.domain} → {lw.source}</span>}
                    {lw.unavailable && <span className="ml-2 font-normal text-red-600">不可用，模型看不到它的数据</span>}
                  </div>
                  {d?.note && <div className="text-[11px] text-slate-500">{d.note}</div>}
                  {d?.operations?.map((o: any) => (
                    <div key={o.id} className="flex items-center gap-2 text-[11px]">
                      <Badge tone={statusTone(o.status)}>{STATUS_LABEL[o.status as keyof typeof STATUS_LABEL] ?? o.status}</Badge>
                      <span className="text-slate-700">{o.label}</span>
                      <code className="text-slate-400">{o.id}</code>
                      {o.unverified_scope && <span className="text-amber-700">范围未验证：{o.unverified_scope.join('、')}</span>}
                    </div>
                  ))}
                </div>
              );
            })}
          {model && (
            <div>
              <button type="button" onClick={() => setShowRaw((v) => !v)} className="inline-flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900">
                <Eye className="w-3.5 h-3.5" strokeWidth={1.5} />
                {showRaw ? '隐藏原始内容' : '查看原始内容'}
              </button>
              {showRaw && <pre className="mt-2 max-h-80 overflow-auto rounded-md bg-slate-900 text-slate-100 text-[11px] p-3 leading-relaxed">{JSON.stringify(model, null, 2)}</pre>}
            </div>
          )}
        </div>
      )}

      {loading && !worlds && <div className="text-xs text-slate-400 flex items-center gap-1"><Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />读取中…</div>}
    </div>
  );
}
