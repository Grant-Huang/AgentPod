/**
 * 外部世界设置页（设置中心 →「外部世界」）。
 *
 * 规则（界面里也明说）：
 *  - 连接只读：世界清单由配置文件 .agentpod_worlds.json 管理，这里不能新增、修改或删除，
 *    也看不到命令与环境变量。界面只能查看、测试连接，以及收窄模型可用的操作。
 *  - 只能收窄：开关只能关闭世界已经提供的操作（或撤销自己之前的关闭），不能开启世界没提供的能力，
 *    也不能把「未接入」的数据改道到别处。
 *  - 写入类操作在批准流程做出来之前一律不可用。
 * 数据全部来自 /api/world/*，所有判断都在服务端，这里只负责展示与操作。
 */
import { Fragment, useCallback, useEffect, useState } from 'react';
import { GapLedgerPanel } from './GapLedgerPanel';
import { domainIsExclusive, orderWithComparisons } from '../shared/worldDomains';
import { AlertTriangle, Check, ChevronDown, ChevronRight, Eye, Globe, Loader2, RefreshCw, Search } from 'lucide-react';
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
  status: 'ok' | 'unavailable' | 'conflict';
  comparisonOf?: string;
  reason?: string;
  /** 业务域：来自卡片或管理员在配置里的声明；都没有时缺失 */
  domain?: { id: string; label: string; from: 'card' | 'config' };
  /** 业务域冲突时，声明同一业务域的所有世界 ID（含自己） */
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

type View = 'connections' | 'operations' | 'model' | 'gaps';

export function WorldSettingsPanel({ onFeedback }: WorldPanelProps) {
  const [view, setView] = useState<View>('connections');
  const [worlds, setWorlds] = useState<WorldOverview[] | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [reports, setReports] = useState<Record<string, TestReport | 'running'>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // 「能力与启用」页：搜索词、状态筛选，以及用户手动展开/折叠过的分组（没手动动过的用默认规则）
  const [opQuery, setOpQuery] = useState('');
  const [opStatus, setOpStatus] = useState<StatusFilter>('all');
  const [groupOpen, setGroupOpen] = useState<Record<string, boolean>>({});
  const [model, setModel] = useState<{ list: any; worlds: Record<string, any> } | null>(null);
  const [showRaw, setShowRaw] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await call<{ worlds: WorldOverview[]; configError: string | null }>('GET', '/api/world/overview');
      setWorlds(d.worlds);
      setConfigError(d.configError);
    } catch (e) {
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '读取外部世界失败' });
    } finally {
      setLoading(false);
    }
  }, [onFeedback]);

  useEffect(() => {
    void load();
  }, [load]);

  // 进入「模型视图」时取一次；开关变化后清掉缓存，下次进入重新取
  useEffect(() => {
    if (view !== 'model' || model) return;
    call<{ list: any; worlds: Record<string, any> }>('GET', '/api/world/model-view')
      .then(setModel)
      .catch((e) => onFeedback({ type: 'err', text: e instanceof Error ? e.message : '读取模型视图失败' }));
  }, [view, model, onFeedback]);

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
      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${view === id ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-slate-100'}`}
    >
      {text}
    </button>
  );

  const okWorlds = (worlds ?? []).filter((w) => w.status === 'ok');

  return (
    <div className="space-y-4" data-testid="world-settings">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
            <Globe className="w-4 h-4" strokeWidth={1.5} />
            外部世界
          </div>
          <p className="text-xs text-slate-500 leading-relaxed">
            连接由配置文件 <code className="px-1 rounded bg-slate-100">.agentpod_worlds.json</code> 管理，这里只能查看和测试，不能新增或修改。
            开关只能<strong>关闭</strong>世界已经提供的操作，不能开启世界没提供的能力，也不会把「未接入」的数据改道到别处。
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.5} />
          刷新
        </button>
      </div>

      {configError && (
        <div className="rounded-lg border border-red-200 bg-red-50 text-red-800 px-3.5 py-2.5 text-xs" role="alert">
          世界清单加载失败：{configError}
        </div>
      )}

      {worlds && worlds.length === 0 && !configError && (
        <div className="rounded-lg border border-dashed border-slate-300 px-4 py-8 text-center text-xs text-slate-500 space-y-1" data-testid="world-empty">
          <div>还没有配置任何外部世界。</div>
          <div>
            在项目根目录创建 <code className="px-1 rounded bg-slate-100">.agentpod_worlds.json</code>，写入世界服务的启动命令后，刷新本页。
          </div>
        </div>
      )}

      {worlds && worlds.length > 0 && (
        <>
          <div className="flex items-center gap-1 border-b border-slate-100 pb-2">
            {subTab('connections', '连接')}
            {subTab('operations', '能力与启用')}
            {subTab('model', '模型视图')}
            {subTab('gaps', '缺口')}
          </div>

          {/* ───────── 连接 ───────── */}
          {view === 'connections' && (
            <div className="space-y-3">
              {orderWithComparisons(worlds).map((w) => {
                const card = w.caps?.card;
                const rep = reports[w.worldId];
                // 同域的其他世界（只在冲突时有），用名字而不是 ID 告诉管理员该下线谁
                const sameDomain = (w.conflictWorlds ?? []).filter((id) => id !== w.worldId).map((id) => worlds.find((x) => x.worldId === id)?.label ?? id);
                return (
                  <div
                    key={w.worldId}
                    className={`rounded-lg border border-slate-200 bg-white p-3.5 space-y-2.5 ${w.comparisonOf ? 'ml-6 border-l-4 border-l-slate-300' : ''}`}
                    data-testid={`world-card-${w.worldId}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm font-medium text-slate-800 truncate">{w.label}</span>
                        <code className="text-[11px] text-slate-400">{w.worldId}</code>
                        <Badge tone={w.status === 'ok' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : w.status === 'conflict' ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-red-50 text-red-700 border-red-200'}>
                          {w.status === 'ok' ? '已连接' : w.status === 'conflict' ? '业务域冲突' : '不可用'}
                        </Badge>
                        {w.comparisonOf
                          ? <Badge tone="bg-slate-50 text-slate-600 border-slate-200">桌面只读对照 · {worlds.find((x) => x.worldId === w.comparisonOf)?.label ?? w.comparisonOf}</Badge>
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
                      <button
                        type="button"
                        onClick={() => void runTest(w.worldId)}
                        disabled={rep === 'running'}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 shrink-0"
                      >
                        {rep === 'running' ? <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} /> : <Check className="w-3.5 h-3.5" strokeWidth={1.5} />}
                        {rep === 'running' ? '测试中…' : '测试连接'}
                      </button>
                    </div>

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
                  </div>
                );
              })}
            </div>
          )}

          {/* ───────── 能力与启用 ───────── */}
          {view === 'operations' && (
            <div className="space-y-4">
              {okWorlds.length === 0 && <div className="text-xs text-slate-500">没有可用的世界。请先在「连接」里查看状态。</div>}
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
                // 按用途（读取 / 查询 / 订阅 / 写入）分组：原来按对象类型分组，几个世界都叫 work_order，名字完全重复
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
                      // 筛选时一律展开；否则用户手动动过就按用户的，没动过用默认规则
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
        </>
      )}
      {loading && !worlds && <div className="text-xs text-slate-400 flex items-center gap-1"><Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />读取中…</div>}
    </div>
  );
}
