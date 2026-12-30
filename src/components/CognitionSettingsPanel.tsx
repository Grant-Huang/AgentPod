import { WritingCalibrationPanel } from './WritingCalibrationPanel';
import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowUpRight,
  Check,
  Info,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CognitionSnapshotView,
  MemoryCategory,
  MemoryEntry,
  MemoryScope,
  TasteDimension,
} from '../shared/types';

export type CognitionSection = 'memory' | 'soul' | 'taste';

interface CognitionSettingsPanelProps {
  section: CognitionSection;
  snapshot: CognitionSnapshotView;
  onRefreshCognition: (snapshot?: CognitionSnapshotView) => Promise<void>;
  onFeedback: (fb: { type: 'ok' | 'err'; text: string } | null) => void;
  onHandoff: (title: string, prompt: string) => void;
}

const MEMORY_CATEGORY_LABELS: Record<MemoryCategory, string> = {
  fact: '长期事实',
  metric_def: '指标口径',
  preference: '协作偏好',
  episodic: '任务结论',
};

const TASTE_DIMENSION_LABELS: Record<TasteDimension, string> = {
  writing: '写作规范',
  charts: '图表可视化',
  html_ui: 'HTML 交互',
  slides: '幻灯片',
};

function InlineTip({ children }: { children: React.ReactNode }) {
  return (
    <span className="relative inline-flex group align-middle">
      <button
        type="button"
        aria-label="查看说明"
        className="inline-flex text-slate-400 hover:text-blue-600 focus:text-blue-600 focus:outline-none"
      >
        <Info className="w-3.5 h-3.5" strokeWidth={1.5} />
      </button>
      <span
        role="tooltip"
        className="pointer-events-none absolute left-0 top-full z-30 mt-1.5 hidden w-72 rounded-md border border-slate-200 bg-white p-2.5 text-xs font-normal leading-relaxed text-slate-600 shadow-lg group-hover:block group-focus-within:block"
      >
        {children}
      </span>
    </span>
  );
}

export function CognitionSettingsPanel({
  section,
  snapshot,
  onRefreshCognition,
  onFeedback,
  onHandoff,
}: CognitionSettingsPanelProps) {
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Memory states
  const [memFilter, setMemFilter] = useState<'all' | 'active' | 'disputed' | 'archived'>('all');
  const [newMemKey, setNewMemKey] = useState('');
  const [newMemContent, setNewMemContent] = useState('');
  const [newMemCategory, setNewMemCategory] = useState<MemoryCategory>('fact');
  const [newMemScope, setNewMemScope] = useState<MemoryScope>('global');

  // Soul states
  const [soulIdentity, setSoulIdentity] = useState(snapshot.soul.identity);
  const [soulPrinciplesText, setSoulPrinciplesText] = useState(
    snapshot.soul.principles.join('\n')
  );
  const [soulBoundariesText, setSoulBoundariesText] = useState(
    snapshot.soul.boundaries.join('\n')
  );

  useEffect(() => {
    setSoulIdentity(snapshot.soul.identity);
    setSoulPrinciplesText(snapshot.soul.principles.join('\n'));
    setSoulBoundariesText(snapshot.soul.boundaries.join('\n'));
  }, [snapshot.soul]);

  // Taste states
  const [tasteFilter, setTasteFilter] = useState<'all' | TasteDimension>('writing');
  const [newTasteDim, setNewTasteDim] = useState<TasteDimension>('writing');
  const [newTasteRule, setNewTasteRule] = useState('');
  const [newTasteAnti, setNewTasteAnti] = useState('');

  const disputedCount = snapshot.memories.filter((m) => m.status === 'disputed').length;
  const activeMemCount = snapshot.memories.filter((m) => m.status === 'active').length;
  const pendingProposals = snapshot.proposals.filter((p) => p.status === 'pending');

  const filteredMemories = snapshot.memories.filter((m) =>
    memFilter === 'all' ? true : m.status === memFilter
  );

  // 稳定提示头容量有限：超出时，哪些已生效的规范没进头部（仍参与终审质检）。数字全来自服务端，这里不写死上限。
  const headerRuleIds = new Set(snapshot.headerTasteRuleIds);
  const pendingTaste = snapshot.feedbackHistory.filter(f => f.candidate?.status === 'pending' && (tasteFilter === 'all' || f.candidate.dimension === tasteFilter));
  const enabledTasteCount = snapshot.tasteRules.filter((r) => r.enabled && !r.scope).length;
  const tasteHeaderTrimmed = enabledTasteCount > headerRuleIds.size;
  const filteredTasteRules = snapshot.tasteRules.filter((r) =>
    tasteFilter === 'all' ? true : r.dimension === tasteFilter
  );

  const handleAddMemory = async () => {
    if (!newMemKey.trim() || !newMemContent.trim()) return;
    setBusyKey('mem_add');
    onFeedback(null);
    try {
      const res = await fetch('/api/cognition/memories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          key: newMemKey.trim(),
          content: newMemContent.trim(),
          category: newMemCategory,
          scope: newMemScope,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '写入记忆失败');
      await onRefreshCognition();
      setNewMemKey('');
      setNewMemContent('');
      onFeedback({
        type: data.action === 'disputed' ? 'err' : 'ok',
        text:
          data.action === 'disputed'
            ? '检测到与既有记忆存在数值或口径冲突，已标记为「待裁决」，请在下方确认保留版本。'
            : data.action === 'updated'
              ? '同主题记忆已自动去重并刷新。'
              : '已写入长期业务记忆。',
      });
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : '写入记忆失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleResolveConflict = async (keepId: string) => {
    setBusyKey(`mem_res_${keepId}`);
    onFeedback(null);
    try {
      const res = await fetch(`/api/cognition/memories/${encodeURIComponent(keepId)}/resolve`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '冲突裁决失败');
      await onRefreshCognition();
      onFeedback({ type: 'ok', text: '冲突裁决已完成，旧口径已自动归档。' });
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : '冲突裁决失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleSetMemoryStatus = async (entry: MemoryEntry, status: MemoryEntry['status']) => {
    setBusyKey(`mem_st_${entry.id}`);
    try {
      const res = await fetch(`/api/cognition/memories/${encodeURIComponent(entry.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || '记忆状态保存失败');
      await onRefreshCognition();
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : '记忆状态保存失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteMemory = async (id: string) => {
    setBusyKey(`mem_del_${id}`);
    try {
      const res = await fetch(`/api/cognition/memories/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || '删除记忆失败');
      await onRefreshCognition();
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : '删除记忆失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveSoul = async () => {
    setBusyKey('soul_save');
    onFeedback(null);
    try {
      const res = await fetch('/api/cognition/soul', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identity: soulIdentity.trim(),
          principles: soulPrinciplesText
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean),
          boundaries: soulBoundariesText
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '准则保存失败');
      await onRefreshCognition();
      onFeedback({ type: 'ok', text: '助手身份与协作准则已保存生效。' });
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : '准则保存失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDecideProposal = async (id: string, decision: 'approved' | 'rejected') => {
    setBusyKey(`prop_${id}`);
    onFeedback(null);
    try {
      const res = await fetch(`/api/cognition/soul/proposals/${encodeURIComponent(id)}/decide`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '提案处理失败');
      await onRefreshCognition();
      onFeedback({
        type: 'ok',
        text: decision === 'approved' ? '已批准该提案并合入助手准则。' : '已拒绝该准则变更提案。',
      });
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : '提案处理失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddTaste = async () => {
    if (!newTasteRule.trim()) return;
    setBusyKey('taste_add');
    onFeedback(null);
    try {
      const res = await fetch('/api/cognition/taste', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dimension: newTasteDim,
          rule: newTasteRule.trim(),
          antiPatterns: newTasteAnti
            .split(/[,，、]/)
            .map((s) => s.trim())
            .filter(Boolean),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '输出规则保存失败');
      await onRefreshCognition();
      setNewTasteRule('');
      setNewTasteAnti('');
      onFeedback({ type: 'ok', text: '已新增输出规范，后续回答与评审将自动遵守。' });
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : '输出规则保存失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const reviewTaste = async (id: string, decision: 'approve' | 'reject', fields?: FormData) => {
    setBusyKey(id);
    try {
      const res = await fetch(`/api/cognition/taste/candidates/${encodeURIComponent(id)}/decide`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, include: fields?.get('include'), exclude: fields?.get('exclude') }),
      });
      if (!res.ok) throw new Error((await res.json()).error || '复核失败');
      await onRefreshCognition();
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : '复核失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleTaste = async (id: string, enabled: boolean) => {
    setBusyKey(`taste_tgl_${id}`);
    try {
      const res = await fetch(`/api/cognition/taste/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || '输出规则保存失败');
      await onRefreshCognition();
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : '输出规则保存失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteTaste = async (id: string) => {
    setBusyKey(`taste_del_${id}`);
    try {
      const res = await fetch(`/api/cognition/taste/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || '删除输出规则失败');
      await onRefreshCognition();
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : '删除输出规则失败' });
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* 数据文件读不出来时说明原因，避免用户把默认值当成记忆被清空 */}
      {snapshot.loadError && (
        <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
          {snapshot.loadError}
        </div>
      )}
      {/* 1. 业务记忆 */}
      {section === 'memory' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                  <span>新增长期业务记忆</span>
                  <InlineTip>
                    按相关性检索注入对话，每次最多占用约 800 tokens 预算；写入时会自动与已有条目查重，数值或口径冲突会进入「冲突待裁决」。
                  </InlineTip>
                </h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  记录公司业务口径、常用规则与协作约定；也可在对话中直接让助手记住，或点击回答下方出现的大脑图标。
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  onHandoff(
                    '测试业务记忆写入',
                    '请记住这条业务口径：我们公司的财年从每年 4 月 1 日开始计算，所有季度指标均按财年 Q1-Q4 统计。'
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <span>在对话中试记一条</span>
                <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
              <input
                type="text"
                value={newMemKey}
                onChange={(e) => setNewMemKey(e.target.value)}
                placeholder="记忆名称（如：财年起始月）"
                className="sm:col-span-2 px-3 py-1.5 text-xs rounded-md border border-slate-300 bg-white text-slate-900"
              />
              <select
                value={newMemCategory}
                onChange={(e) => setNewMemCategory(e.target.value as MemoryCategory)}
                className="px-2.5 py-1.5 text-xs rounded-md border border-slate-300 bg-white text-slate-900"
              >
                <option value="fact">长期事实</option>
                <option value="metric_def">指标口径</option>
                <option value="preference">协作偏好</option>
                <option value="episodic">任务结论</option>
              </select>
              <select
                value={newMemScope}
                onChange={(e) => setNewMemScope(e.target.value as MemoryScope)}
                className="px-2.5 py-1.5 text-xs rounded-md border border-slate-300 bg-white text-slate-900"
              >
                <option value="global">全局生效</option>
                <option value="workbook">仅当前工作簿</option>
              </select>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={newMemContent}
                onChange={(e) => setNewMemContent(e.target.value)}
                placeholder="具体内容陈述（如：公司财年从每年 4 月 1 日开始，Q1 为 4-6 月）"
                className="flex-1 px-3 py-1.5 text-xs rounded-md border border-slate-300 bg-white text-slate-900"
              />
              <button
                type="button"
                disabled={busyKey === 'mem_add' || !newMemKey.trim() || !newMemContent.trim()}
                onClick={handleAddMemory}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-1.5 rounded-md bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>保存记忆</span>
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
              {(
                [
                  { id: 'all', label: `全部 (${snapshot.memories.length})` },
                  { id: 'active', label: `生效中 (${activeMemCount})` },
                  { id: 'disputed', label: `冲突待裁决 (${disputedCount})` },
                  {
                    id: 'archived',
                    label: `已归档 (${snapshot.memories.filter((m) => m.status === 'archived').length})`,
                  },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setMemFilter(f.id)}
                  className={`px-2.5 py-1 text-xs rounded-md transition-colors whitespace-nowrap ${
                    memFilter === f.id
                      ? 'bg-white text-slate-900 font-medium shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {filteredMemories.length === 0 ? (
            <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
              当前筛选下暂无记忆条目。可以在上方添加，或在对话中点击回答下方的大脑图标。
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredMemories.map((mem) => (
                <div
                  key={mem.id}
                  className={`rounded-lg border p-4 bg-white ${
                    mem.status === 'disputed'
                      ? 'border-amber-300 bg-amber-50/30'
                      : 'border-slate-200'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-semibold text-slate-900">{mem.key}</span>
                        <span className="text-slate-300">·</span>
                        <span className="text-slate-600">
                          {MEMORY_CATEGORY_LABELS[mem.category]}
                        </span>
                        <span className="text-slate-300">·</span>
                        <span className="text-slate-500">
                          {mem.scope === 'workbook'
                            ? `工作簿: ${mem.scopeRef || '当前'}${mem.workbookId ? '' : '（未绑定，不自动使用）'}`
                            : '全局生效'}
                        </span>
                        <span className="text-slate-300">·</span>
                        <span
                          className={`font-medium ${
                            mem.status === 'disputed'
                              ? 'text-amber-700'
                              : mem.status === 'archived'
                                ? 'text-slate-400'
                                : 'text-emerald-700'
                          }`}
                        >
                          {mem.status === 'disputed'
                            ? '冲突待裁决'
                            : mem.status === 'archived'
                              ? '已归档'
                              : '生效中'}
                        </span>
                      </div>

                      <p className="text-xs text-slate-700 leading-relaxed">{mem.content}</p>

                      {mem.status === 'disputed' && mem.conflictNote && (
                        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                          <div className="flex items-center gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
                            <span>{mem.conflictNote}</span>
                          </div>
                          <button
                            type="button"
                            disabled={busyKey === `mem_res_${mem.id}`}
                            onClick={() => handleResolveConflict(mem.id)}
                            className="px-2.5 py-1 rounded bg-amber-700 text-white font-medium hover:bg-amber-800 whitespace-nowrap"
                          >
                            保留此条并覆盖旧口径
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {mem.status !== 'archived' ? (
                        <button
                          type="button"
                          title="归档停用"
                          disabled={busyKey === `mem_st_${mem.id}`}
                          onClick={() => handleSetMemoryStatus(mem, 'archived')}
                          className="p-1.5 rounded border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50"
                        >
                          <Archive className="w-3.5 h-3.5" strokeWidth={1.5} />
                        </button>
                      ) : (
                        <button
                          type="button"
                          title="重新启用"
                          disabled={busyKey === `mem_st_${mem.id}`}
                          onClick={() => handleSetMemoryStatus(mem, 'active')}
                          className="p-1.5 rounded border border-slate-200 text-slate-500 hover:text-blue-700 hover:bg-blue-50"
                        >
                          <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} />
                        </button>
                      )}

                      <button
                        type="button"
                        title="删除记忆"
                        disabled={busyKey === `mem_del_${mem.id}`}
                        onClick={() => handleDeleteMemory(mem.id)}
                        className="p-1.5 rounded border border-slate-200 text-slate-400 hover:text-red-600 hover:border-red-200 hover:bg-red-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 2. 人设与准则 */}
      {section === 'soul' && (
        <div className="space-y-4">
          {pendingProposals.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/40 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-semibold text-slate-900">
                  待审批的准则修改建议（{pendingProposals.length}）
                </h4>
                <span className="text-[11px] text-amber-800">
                  助手无权擅自修改基础准则，需由您确认批准后才生效
                </span>
              </div>
              <div className="space-y-2.5">
                {pendingProposals.map((prop) => (
                  <div
                    key={prop.id}
                    className="rounded-lg border border-amber-200 bg-white p-3.5 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900">{prop.title}</div>
                        <p className="text-[11px] text-slate-600 mt-0.5">{prop.rationale}</p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={busyKey === `prop_${prop.id}`}
                          onClick={() => handleDecideProposal(prop.id, 'approved')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 text-white text-xs font-medium hover:bg-blue-700"
                        >
                          <Check className="w-3 h-3" strokeWidth={1.5} />
                          <span>批准合入</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === `prop_${prop.id}`}
                          onClick={() => handleDecideProposal(prop.id, 'rejected')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 bg-white text-slate-600 text-xs hover:bg-slate-50"
                        >
                          <X className="w-3 h-3" strokeWidth={1.5} />
                          <span>拒绝</span>
                        </button>
                      </div>
                    </div>
                    <div className="text-[11px] font-mono text-slate-600 bg-slate-50 rounded p-2 space-y-1">
                      {prop.patch.previousIdentity && <div>原身份：{prop.patch.previousIdentity}</div>}
                      {prop.patch.removeBoundary && <div className="text-red-700">- 移除边界：{prop.patch.removeBoundary}</div>}
                      {prop.patch.identity && <div>身份定位 → {prop.patch.identity}</div>}
                      {prop.patch.addPrinciple && (
                        <div className="text-emerald-700">+ 新增准则：{prop.patch.addPrinciple}</div>
                      )}
                      {prop.patch.removePrinciple && (
                        <div className="text-red-700">- 移除准则：{prop.patch.removePrinciple}</div>
                      )}
                      {prop.patch.addBoundary && (
                        <div className="text-indigo-700">+ 新增边界：{prop.patch.addBoundary}</div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                  <span>助手身份定位与基础准则</span>
                  <InlineTip>
                    该部分固定置于每次对话请求最前面（约 300–600 tokens），以复用模型前缀缓存并确保全局约束始终稳定生效。
                  </InlineTip>
                </h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  定义助手的角色定位、长期协作准则与不可逾越的事实验证边界，建议保持精简稳定。
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  onHandoff(
                    '发起准则修改建议',
                    '请调用 propose_soul_update 工具发起一条准则建议：以后每次输出技术或架构方案时，必须附带「回滚与止损预案」小节。'
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <span>测试提案流程</span>
                <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">核心身份定位</label>
              <textarea
                rows={2}
                value={soulIdentity}
                onChange={(e) => setSoulIdentity(e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                核心协作准则
              </label>
              <textarea
                rows={5}
                value={soulPrinciplesText}
                onChange={(e) => setSoulPrinciplesText(e.target.value)}
                placeholder="每行填写 1 条，建议 3–6 条"
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 leading-relaxed"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                硬性安全与事实边界
              </label>
              <textarea
                rows={3}
                value={soulBoundariesText}
                onChange={(e) => setSoulBoundariesText(e.target.value)}
                placeholder="每行填写 1 条"
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 leading-relaxed"
              />
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={busyKey === 'soul_save'}
                onClick={handleSaveSoul}
                className="px-4 py-2 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800"
              >
                保存人设与准则
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 3. 输出品味 */}
      {section === 'taste' && (
        <div className="space-y-4">
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit">
            {(
              [
                { id: 'all', label: '全部维度' },
                { id: 'writing', label: '写作' },
                { id: 'charts', label: '图表' },
                { id: 'html_ui', label: 'HTML' },
                { id: 'slides', label: 'PPTX' },
              ] as const
            ).map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => { setTasteFilter(d.id); if (d.id !== 'all') setNewTasteDim(d.id); }}
                className={`px-2.5 py-1 text-xs rounded-md transition-colors whitespace-nowrap ${
                  tasteFilter === d.id
                    ? 'bg-white text-slate-900 font-medium shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {d.label}
              </button>
            ))}
          </div>

          {tasteFilter === 'writing' && <WritingCalibrationPanel saved={snapshot.writingStyle} busy={!!busyKey} refresh={onRefreshCognition} />}
          {pendingTaste.length > 0 && <details className="rounded-lg border bg-white p-3 text-xs">
            <summary className="cursor-pointer">待复核偏好（{pendingTaste.length}） · 尚未生效</summary>
            {pendingTaste.map(f => <form key={f.id} className="mt-3 space-y-2 border-t pt-3" onSubmit={e => {
              e.preventDefault();
              void reviewTaste(f.id, 'approve', new FormData(e.currentTarget));
            }}>
              <strong>{f.candidate?.rule}</strong>
              {!!f.candidate?.antiPatterns.length && <p>避免 {f.candidate.antiPatterns.join('、')}</p>}
              <p>{f.promptSnippet} · 选 {f.winner.toUpperCase()} · {f.reason}</p>
              <p>保留 {f.comparison?.preferred} ／ 舍弃 {f.comparison?.alternative}</p>
              <div className="flex flex-wrap gap-2">
                <input required minLength={2} maxLength={32} className="rounded border p-2" name="include" aria-label="适用词" placeholder="原任务中的适用词，如周报" />
                <input required minLength={2} maxLength={32} className="rounded border p-2" name="exclude" aria-label="反例词" placeholder="出现时排除，如核账" />
                <button disabled={!!busyKey} className="text-indigo-700">批准并按任务启用</button>
                <button disabled={!!busyKey} type="button" onClick={() => reviewTaste(f.id, 'reject')}>忽略</button>
              </div>
            </form>)}
          </details>}
          <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
            <div>
              <h4 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                <span>补充规范与禁用项</span>
                <InlineTip>
                  手写规范会注入全局输出要求，并在长文撰写与红蓝审校工作流的终审环节中自动排查和清洗禁用词句与版式问题。
                </InlineTip>
              </h4>
              <p className="text-xs text-slate-500 mt-0.5">
                针对文章写作、图表展示、HTML 页面和 PPTX 幻灯片设定明确的风格要求，A/B 偏好须复核后按任务启用。
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
              <select
                value={newTasteDim}
                onChange={(e) => setNewTasteDim(e.target.value as TasteDimension)}
                className="px-2.5 py-1.5 text-xs rounded-md border border-slate-300 bg-white text-slate-900"
              >
                <option value="writing">写作规范</option>
                <option value="charts">图表可视化</option>
                <option value="html_ui">HTML 交互</option>
                <option value="slides">幻灯片</option>
              </select>
              <input
                type="text"
                value={newTasteRule}
                onChange={(e) => setNewTasteRule(e.target.value)}
                placeholder="具体要求（如：技术方案必须附带复杂度与回滚边界对比表）"
                className="sm:col-span-3 px-3 py-1.5 text-xs rounded-md border border-slate-300 bg-white text-slate-900"
              />
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={newTasteAnti}
                onChange={(e) => setNewTasteAnti(e.target.value)}
                placeholder="可选：禁用词句或避坑反模式（逗号分隔，如：综上所述, 众所周知, 空洞排比）"
                className="flex-1 px-3 py-1.5 text-xs rounded-md border border-slate-300 bg-white text-slate-900"
              />
              <button
                type="button"
                disabled={busyKey === 'taste_add' || !newTasteRule.trim()}
                onClick={handleAddTaste}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-1.5 rounded-md bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>添加规则</span>
              </button>
            </div>
          </div>

          <p className="text-[11px] text-slate-500 leading-relaxed">
            {tasteHeaderTrimmed
              ? `全局启用 ${enabledTasteCount} 条，稳定提示头带其中 ${headerRuleIds.size} 条（手写 / 内置优先，同一维度有上限）；没进头部的标「未进提示头」，仍参与终审质检。`
              : `全局启用 ${enabledTasteCount} 条，全部进入稳定提示头。`}
          </p>

          <div className="space-y-2.5">
            {filteredTasteRules.map((rule) => (
              <div key={rule.id} className="rounded-lg border border-slate-200 bg-white p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-semibold text-slate-900">
                        {TASTE_DIMENSION_LABELS[rule.dimension]}
                      </span>
                      <span className="text-slate-300">·</span>
                      <span className="text-slate-500">
                        {rule.source === 'ab_compare'
                          ? 'A/B 对比'
                          : rule.source === 'built_in'
                            ? '系统内置基线'
                            : '手动制定'}
                      </span>
                      {rule.enabled && !rule.scope && tasteHeaderTrimmed && !headerRuleIds.has(rule.id) && (
                        <span
                          title="稳定提示头容量有限，这条没带进去；它仍参与终审质检。可停用同维度里相近的规则，或把它改成手写。"
                          className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500"
                        >
                          未进提示头
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-700 leading-relaxed">{rule.rule}</p>
                    {rule.scope && <details className="text-xs text-slate-600">
                      <summary>含「{rule.scope.include}」且不含「{rule.scope.exclude}」时参考</summary>
                      复核案例 · {rule.scope.validatedCase}（{rule.scope.reviewedAt.slice(0, 10)}）
                    </details>}
                    {rule.antiPatterns.length > 0 && (
                      <div className="text-[11px] text-slate-500">
                        禁区/反模式：{rule.antiPatterns.join(' · ')}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={busyKey === `taste_tgl_${rule.id}`}
                      onClick={() => handleToggleTaste(rule.id, !rule.enabled)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
                        rule.enabled
                          ? 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
                          : 'border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100'
                      }`}
                    >
                      {rule.enabled ? '已生效' : '已停用'}
                    </button>
                    {rule.source !== 'built_in' && (
                      <button
                        type="button"
                        disabled={busyKey === `taste_del_${rule.id}`}
                        onClick={() => handleDeleteTaste(rule.id)}
                        className="p-1.5 rounded border border-slate-200 text-slate-400 hover:text-red-600 hover:border-red-200 hover:bg-red-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {snapshot.feedbackHistory.length > 0 && (
            <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                <Sparkles className="w-3.5 h-3.5 text-indigo-600" strokeWidth={1.5} />
                <span>最近 A/B 对比品味提炼记录</span>
              </div>
              <div className="space-y-2">
                {snapshot.feedbackHistory.slice(0, 6).map((fb) => (
                  <div
                    key={fb.id}
                    className="text-xs border-t border-slate-100 pt-2 first:border-t-0 first:pt-0 space-y-0.5"
                  >
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                      <span className="font-semibold text-indigo-700">
                        偏好组合 {fb.winner.toUpperCase()}
                      </span>
                      {fb.winnerModel && (
                        <>
                          <span>·</span>
                          <span className="font-mono">{fb.winnerModel}</span>
                        </>
                      )}
                      {fb.reason && (
                        <>
                          <span>·</span>
                          <span className="text-slate-700">点评：{fb.reason}</span>
                        </>
                      )}
                    </div>
                    {fb.distilledRuleText && (
                      <div className="text-xs text-slate-700">
                        提炼规则：{fb.distilledRuleText}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
