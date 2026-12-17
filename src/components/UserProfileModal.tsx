import { useEffect, useState } from 'react';
import {
  Activity,
  BrainCircuit,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  User,
  X,
} from 'lucide-react';
import type { ChatFontSize, GlobalUsageStats, TokenUsage } from '../shared/types';
import { useAuth } from '../auth/AuthGate';
import { HeaderToast, type HeaderToastMessage } from './HeaderToast';

interface UserProfileModalProps {
  open: boolean;
  usageStats: GlobalUsageStats;
  currentSessionUsage?: TokenUsage;
  userMemoryNote: string;
  chatFontSize: ChatFontSize;
  cognitionSummary?: { activeMemories: number; disputedMemories: number; pendingProposals: number; activeTaste: number };
  onClose: () => void;
  onSaveMemoryNote: (note: string) => void;
  onChangeChatFontSize: (size: ChatFontSize) => void;
  onResetUsage: () => void;
  onOpenCognitionCenter?: () => void;
}

const FONT_SIZE_OPTIONS: { value: ChatFontSize; label: string; sample: string }[] = [
  { value: 'xs', label: '极小 · 12px', sample: '高密度信息阅读' },
  { value: 'sm', label: '紧凑 · 13px（默认）', sample: '清晰平衡推荐' },
  { value: 'base', label: '标准 · 14px', sample: '常规舒适阅读' },
  { value: 'lg', label: '宽松 · 15px', sample: '大字号清晰展示' },
];

export function UserProfileModal({
  open,
  usageStats,
  currentSessionUsage,
  userMemoryNote,
  chatFontSize,
  cognitionSummary,
  onClose,
  onSaveMemoryNote,
  onChangeChatFontSize,
  onResetUsage,
  onOpenCognitionCenter,
}: UserProfileModalProps) {
  const { authRequired, user: authUser, logout } = useAuth();
  const [tab, setTab] = useState<'usage' | 'memory' | 'account'>('usage');
  const [memoryDraft, setMemoryDraft] = useState(userMemoryNote);
  const [toast, setToast] = useState<HeaderToastMessage | null>(null);

  useEffect(() => {
    if (open) {
      setMemoryDraft(userMemoryNote);
      setToast(null);
    }
  }, [open, userMemoryNote]);

  if (!open) return null;

  const modelRows = Object.values(usageStats.byModel).sort(
    (a, b) => b.totalTokens - a.totalTokens
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="user-profile-title"
    >
      <div className="w-full max-w-2xl rounded-xl border border-slate-200 bg-slate-50 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="relative bg-white border-b border-slate-200 px-5 pt-4">
          <HeaderToast message={toast} onClose={() => setToast(null)} testId="profile-header-toast" />
          <div className="flex items-center justify-between gap-3 pb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-full border border-slate-200 bg-slate-50 flex items-center justify-center text-slate-700">
                <User className="w-4 h-4" strokeWidth={1.5} />
              </div>
              <div>
                <h2 id="user-profile-title" className="text-sm font-semibold text-slate-900">
                  个人工作空间 · AgentPod
                </h2>
                <p className="text-xs text-slate-500">
                  管理个人 Token 用量、对话字号、随手备忘与登录状态
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              aria-label="关闭个人中心"
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setTab('usage')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border-b-2 transition-colors ${
                tab === 'usage'
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Activity className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>Token 用量统计</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('memory')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border-b-2 transition-colors ${
                tab === 'memory'
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <BrainCircuit className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>界面与个人偏好</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('account')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border-b-2 transition-colors ${
                tab === 'account'
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>登录与同步</span>
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {tab === 'usage' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-lg border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] text-slate-500">累计总 Tokens</div>
                  <div className="mt-1 text-lg font-bold text-slate-900 tabular-nums">
                    {usageStats.totalTokens.toLocaleString('zh-CN')}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] text-slate-500">输入 Prompt</div>
                  <div className="mt-1 text-lg font-bold text-slate-900 tabular-nums">
                    {usageStats.totalPromptTokens.toLocaleString('zh-CN')}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] text-slate-500">输出 Completion</div>
                  <div className="mt-1 text-lg font-bold text-slate-900 tabular-nums">
                    {usageStats.totalCompletionTokens.toLocaleString('zh-CN')}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] text-slate-500">当前会话消耗</div>
                  <div className="mt-1 text-lg font-bold text-blue-600 tabular-nums">
                    {(currentSessionUsage?.totalTokens || 0).toLocaleString('zh-CN')}
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900">
                    分模型与路由层级明细（共 {usageStats.totalRequests} 轮对话）
                  </span>
                  {usageStats.totalTokens > 0 && (
                    <button
                      type="button"
                      onClick={onResetUsage}
                      className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-red-600"
                    >
                      <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                      <span>清空统计</span>
                    </button>
                  )}
                </div>

                {modelRows.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-400">
                    暂无 Token 消耗记录，发送任意消息后将自动统计真实模型返回用量。
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left border-collapse">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                          <th className="px-4 py-2 font-medium">模型</th>
                          <th className="px-3 py-2 font-medium">层级</th>
                          <th className="px-3 py-2 font-medium text-right">调用次数</th>
                          <th className="px-3 py-2 font-medium text-right">输入</th>
                          <th className="px-3 py-2 font-medium text-right">输出</th>
                          <th className="px-4 py-2 font-medium text-right">合计</th>
                        </tr>
                      </thead>
                      <tbody>
                        {modelRows.map((row) => (
                          <tr
                            key={`${row.provider}:${row.modelId}:${row.tier}`}
                            className="border-b border-slate-100 last:border-b-0"
                          >
                            <td className="px-4 py-2.5 font-mono text-slate-900">{row.modelId}</td>
                            <td className="px-3 py-2.5 text-slate-600">
                              {row.tier === 'lightweight' ? '轻量小模型' : '强推理大模型'}
                            </td>
                            <td className="px-3 py-2.5 text-right tabular-nums text-slate-600">
                              {row.calls}
                            </td>
                            <td className="px-3 py-2.5 text-right tabular-nums text-slate-600">
                              {row.promptTokens.toLocaleString('zh-CN')}
                            </td>
                            <td className="px-3 py-2.5 text-right tabular-nums text-slate-600">
                              {row.completionTokens.toLocaleString('zh-CN')}
                            </td>
                            <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-900">
                              {row.totalTokens.toLocaleString('zh-CN')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'memory' && (
            <div className="space-y-4">
              <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-xs font-semibold text-slate-900">会话内容字体大小</h3>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      调整对话正文、提问气泡与输入框的显示字号，立即生效并本地保存。
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {FONT_SIZE_OPTIONS.map((opt) => {
                    const active = chatFontSize === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => onChangeChatFontSize(opt.value)}
                        className={`text-left rounded-lg border px-3 py-2 transition-colors ${
                          active
                            ? 'border-blue-600 bg-blue-50/70 text-blue-900'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <div className="text-xs font-semibold">{opt.label}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">{opt.sample}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
                <div className="flex items-start gap-2.5">
                  <SlidersHorizontal
                    className="w-4 h-4 text-blue-600 shrink-0 mt-0.5"
                    strokeWidth={1.5}
                  />
                  <div>
                    <h3 className="text-xs font-semibold text-slate-900">
                      个人随手备忘（仅保存在当前浏览器）
                    </h3>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      适合填写你的个人岗位背景或临时交代；长期业务口径、指标定义与输出规范请放入下方「系统设置 · 记忆与词典」。
                    </p>
                  </div>
                </div>

                <textarea
                  rows={4}
                  value={memoryDraft}
                  onChange={(e) => setMemoryDraft(e.target.value)}
                  placeholder="例如：我是生产运营负责人，偏好结论先行 + 要点分条，展示数字时请标明时间口径。"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-blue-600"
                />

                <div className="flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      onSaveMemoryNote(memoryDraft);
                      setToast({ type: 'ok', text: '已保存个人随手备忘并应用到当前对话上下文。' });
                    }}
                    className="px-4 py-1.5 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800"
                  >
                    保存个人备忘
                  </button>
                </div>
              </div>

              {onOpenCognitionCenter && (
                <div className="rounded-lg border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-slate-900">
                      业务记忆 · 人设准则 · 输出品味（服务端持久化）
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {cognitionSummary
                        ? `当前 ${cognitionSummary.activeMemories} 条生效记忆${cognitionSummary.disputedMemories > 0 ? `（${cognitionSummary.disputedMemories} 条冲突待裁决）` : ''} · ${cognitionSummary.activeTaste} 条输出规则${cognitionSummary.pendingProposals > 0 ? ` · ${cognitionSummary.pendingProposals} 条准则提案待批` : ''}`
                        : '管理长期业务口径、冲突裁决与全局输出品味规范'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenCognitionCenter();
                    }}
                    className="px-3.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-blue-700 hover:bg-blue-50 whitespace-nowrap"
                  >
                    前往设置 · 记忆与词典 →
                  </button>
                </div>
              )}
            </div>
          )}

          {tab === 'account' && (
            <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
              {authRequired && (
                <div className="flex items-center justify-between gap-3 rounded-md bg-slate-50 px-3 py-2">
                  <div className="text-xs text-slate-700">
                    已登录：<span className="font-semibold text-slate-900">{authUser}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void logout()}
                    className="px-2.5 py-1 rounded-md border border-slate-300 text-xs text-slate-700 hover:bg-white"
                  >
                    退出登录
                  </button>
                </div>
              )}
              <div className="text-sm font-semibold text-slate-900">本地个人桌面模式</div>
              <p className="text-xs text-slate-600 leading-relaxed">
                当前会话历史、个性化记忆与 Token 用量均实时保存在本地浏览器工作区中，自定义技能持久化保存在工作台服务端配置。此入口已预留账号登录、跨设备云端同步与团队共享空间扩展能力。
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
