/**
 * 工作桌面 G-UI 设计会话完整视图：
 * 顶栏（会话名称 / 重设计目标跳转 / 用量） + 可滚动多轮原型卡片与会话起点配置 + 底部固定输入栏（选定基线轮次 / 文档上传 / Enter 生成 / 中止）。
 */
import { useEffect, useRef, useState } from 'react';
import {
  ExternalLink,
  FileText,
  GitBranch,
  Loader2,
  Paperclip,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import {
  DESKTOP_CATEGORY_LABELS,
  type DesktopDesignConfig,
  type DesktopDesignRound,
  type DesktopSolidifyPreviousBehavior,
  type DesktopSummary,
  type DesktopWorldOption,
  type OperationsDesktop,
} from '../shared/desktopTypes';
import type { ChatSession, GatewaySettings, ProviderStatus } from '../shared/types';
import { DesktopDesignRoundCard } from './DesktopDesignRoundCard';
import { DesktopDesignSetup } from './DesktopDesignSetup';

interface DesktopDesignSessionViewProps {
  session: ChatSession;
  allDesktops: DesktopSummary[];
  /** 若是针对现有桌面的重设计会话，传入其实体详情 */
  targetDesktop: OperationsDesktop | null;
  settings: GatewaySettings;
  providers: ProviderStatus[];
  isRunning: boolean;
  onUpdateConfig: (next: DesktopDesignConfig) => void;
  onRunRound: (prompt: string) => void;
  onAbortRound: () => void;
  onSolidifyRound: (
    round: DesktopDesignRound,
    opts: { previousBehavior: DesktopSolidifyPreviousBehavior },
  ) => Promise<void>;
  onUploadDocuments: (sessionId: string, files: File[]) => Promise<void>;
  onRemoveDocument: (sessionId: string, docId: string) => void;
  onOpenDesktop: (desktopId: string) => void;
  onJumpToKeys: () => void;
  onOpenSettings: () => void;
}

export function DesktopDesignSessionView({
  session,
  allDesktops,
  targetDesktop,
  settings,
  providers,
  isRunning,
  onUpdateConfig,
  onRunRound,
  onAbortRound,
  onSolidifyRound,
  onUploadDocuments,
  onRemoveDocument,
  onOpenDesktop,
  onJumpToKeys,
  onOpenSettings,
}: DesktopDesignSessionViewProps) {
  const rounds = session.desktopDesignRounds ?? [];
  const config: DesktopDesignConfig = session.desktopDesignConfig ?? {
    category: 'custom',
    worldIds: [],
  };

  const [promptInput, setPromptInput] = useState('');
  const [worlds, setWorlds] = useState<DesktopWorldOption[]>([]);
  const [worldsLoading, setWorldsLoading] = useState(true);
  const [worldsError, setWorldsError] = useState<string | null>(null);
  const [expandToken, setExpandToken] = useState(0);
  const [uploading, setUploading] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const [bottomSpacer, setBottomSpacer] = useState(140);

  // 读取真实 World 能力卡片
  useEffect(() => {
    let active = true;
    setWorldsLoading(true);
    fetch('/api/desktops/worlds')
      .then((r) => r.json())
      .then((data) => {
        if (!active) return;
        if (Array.isArray(data.worlds)) {
          setWorlds(data.worlds as DesktopWorldOption[]);
        }
        setWorldsError(null);
      })
      .catch(() => {
        if (active) setWorldsError('无法获取 World Protocol 能力列表');
      })
      .finally(() => {
        if (active) setWorldsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // 动态预留底部输入框高度，避免遮挡最后一轮原型卡片
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    const measure = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) setBottomSpacer(Math.ceil(h) + 20);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [session.documents.length, config.baseRoundId, promptInput, rounds.length]);

  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(144, Math.max(38, ta.scrollHeight))}px`;
  }, [promptInput]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
    }
  }, [rounds.length]);

  const baseRound = config.baseRoundId
    ? rounds.find((r) => r.id === config.baseRoundId && r.status === 'done' && r.candidate)
    : undefined;
  const baseRoundIndex = baseRound ? rounds.findIndex((r) => r.id === baseRound.id) + 1 : -1;

  const activeEndpoint = config.endpoint ?? settings.escalation;

  const handleSubmit = () => {
    const text = promptInput.trim();
    if (!text || isRunning) return;
    setPromptInput('');
    onRunRound(text);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 relative bg-slate-50/30">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".pdf,.md,.markdown,.txt,.docx,.pptx,.csv,.json,.html,.htm"
        className="hidden"
        onChange={(e) => {
          const picked = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (picked.length > 0) {
            setUploading(true);
            void onUploadDocuments(session.id, picked).finally(() => setUploading(false));
          }
        }}
      />

      {/* 会话副顶栏：目标桌面、已绑世界、Token 消耗 */}
      <div className="shrink-0 px-4 py-2 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1 font-semibold text-slate-900 truncate">
            <Sparkles className="w-3.5 h-3.5 text-blue-600 shrink-0" />
            <span className="truncate">{session.title}</span>
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="text-slate-600">{DESKTOP_CATEGORY_LABELS[config.category]}</span>
          {config.targetDesktopId && (
            <button
              type="button"
              onClick={() => onOpenDesktop(config.targetDesktopId!)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
            >
              <span>目标桌面：{config.targetDesktopName || config.targetDesktopId}</span>
              <ExternalLink className="w-3 h-3" />
            </button>
          )}
          {session.desktopId && session.desktopId !== config.targetDesktopId && (
            <button
              type="button"
              onClick={() => onOpenDesktop(session.desktopId!)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
            >
              <span>打开已固化桌面</span>
              <ExternalLink className="w-3 h-3" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-3 text-[11px] text-slate-500 font-mono tabular-nums shrink-0">
          <span>{rounds.length} 轮原型</span>
          {session.tokenUsage && session.tokenUsage.totalTokens > 0 && (
            <span>{session.tokenUsage.totalTokens.toLocaleString('zh-CN')} tok</span>
          )}
        </div>
      </div>

      {/* 主滚动区：多轮原型卡片 + 会话配置面板 */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-4 sm:px-6 pt-5"
        style={{ paddingBottom: `${bottomSpacer}px` }}
      >
        <div className="mx-auto max-w-[1160px] space-y-5">
          {rounds.map((r, idx) => (
            <DesktopDesignRoundCard
              key={r.id}
              index={idx + 1}
              round={r}
              allDesktops={allDesktops}
              targetDesktop={targetDesktop}
              onUseAsBase={(picked) => {
                onUpdateConfig({
                  ...config,
                  name: picked.candidate?.name || config.name,
                  category: picked.candidate?.category || config.category,
                  worldIds:
                    picked.candidate?.manifest.worldIds.length
                      ? picked.candidate.manifest.worldIds
                      : config.worldIds,
                  baseRoundId: picked.id,
                });
                setExpandToken((n) => n + 1);
                requestAnimationFrame(() => textareaRef.current?.focus());
              }}
              onRetryPrompt={(p) => {
                setPromptInput(p);
                requestAnimationFrame(() => textareaRef.current?.focus());
              }}
              onSolidify={onSolidifyRound}
              onOpenDesktop={onOpenDesktop}
            />
          ))}

          <DesktopDesignSetup
            config={config}
            worlds={worlds}
            worldsLoading={worldsLoading}
            worldsError={worldsError}
            settings={settings}
            providers={providers}
            documents={session.documents}
            compact={rounds.length > 0}
            expandToken={expandToken}
            disabled={isRunning}
            onChange={onUpdateConfig}
            onApplyPresetPrompt={(presetPrompt) => {
              setPromptInput(presetPrompt);
              requestAnimationFrame(() => textareaRef.current?.focus());
            }}
            onJumpToKeys={onJumpToKeys}
            onOpenSettings={onOpenSettings}
          />
        </div>
      </div>

      {/* 底部悬浮设计指令输入栏 */}
      <div
        ref={composerRef}
        className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-white via-white/95 to-transparent px-4 sm:px-6 pb-3 pt-6"
      >
        <div className="pointer-events-auto mx-auto max-w-[1160px]">
          <div className="rounded-2xl border border-slate-300 bg-white shadow-sm px-3 py-2.5 space-y-2">
            {/* 基线状态 + 已挂载参考文档条 */}
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {baseRound ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-blue-200 bg-blue-50 text-blue-700 font-medium">
                  <GitBranch className="w-3 h-3" />
                  <span>将基于第 {baseRoundIndex} 轮结果继续调整</span>
                  <button
                    type="button"
                    onClick={() => onUpdateConfig({ ...config, baseRoundId: undefined })}
                    className="ml-0.5 text-blue-600 hover:text-blue-900"
                    title="取消选定基线轮次"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ) : targetDesktop ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-slate-200 bg-slate-50 text-slate-600">
                  <GitBranch className="w-3 h-3 text-slate-400" />
                  <span>基于桌面「{targetDesktop.name}」当前版本迭代</span>
                </span>
              ) : (
                <span className="text-slate-400">全新桌面设计</span>
              )}

              {session.documents.map((doc) => (
                <span
                  key={doc.docId}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-slate-200 bg-slate-50 text-slate-700"
                >
                  <FileText className="w-3 h-3 text-slate-400" />
                  <span className="max-w-[160px] truncate">{doc.fileName}</span>
                  <button
                    type="button"
                    onClick={() => onRemoveDocument(session.id, doc.docId)}
                    className="text-slate-400 hover:text-slate-700"
                    title="移除参考文档"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>

            <div className="flex items-end gap-2">
              <button
                type="button"
                disabled={uploading || isRunning}
                onClick={() => fileInputRef.current?.click()}
                title="上传 SOP / PDF / Markdown 作为设计参考上下文"
                className="inline-flex items-center gap-1 h-9 px-2.5 rounded-xl border border-slate-200 bg-slate-50 text-xs text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 shrink-0 whitespace-nowrap"
              >
                {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Paperclip className="w-3.5 h-3.5" />}
                <span className="hidden sm:inline">SOP/文档</span>
              </button>

              <textarea
                ref={textareaRef}
                rows={1}
                value={promptInput}
                disabled={isRunning}
                onChange={(e) => setPromptInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSubmit();
                  }
                }}
                placeholder={
                  rounds.length > 0
                    ? '输入本轮想修改或补充的页面元素、指标或表单字段（例：顶部增加停机原因 Top5 柱状图，工单表加良率预警高亮）…'
                    : '描述你需要的工作桌面、核心指标与联动操作（或点击上方「快捷填充场景」）…'
                }
                className="flex-1 resize-none border-0 bg-transparent text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none py-1.5 leading-relaxed"
              />

              {isRunning ? (
                <button
                  type="button"
                  onClick={onAbortRound}
                  className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 shrink-0 whitespace-nowrap"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>停止生成</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!promptInput.trim()}
                  onClick={handleSubmit}
                  className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed shrink-0 whitespace-nowrap"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{rounds.length > 0 ? '生成新一轮' : '生成首轮原型'}</span>
                </button>
              )}
            </div>
          </div>

          <div className="mt-1.5 px-1 flex items-center justify-between gap-2 text-[11px] text-slate-400">
            <span className="truncate font-mono">
              G-UI 模型：{activeEndpoint.modelId} · World：{config.worldIds.length > 0 ? config.worldIds.join(', ') : '自动'}
            </span>
            <span className="hidden sm:inline shrink-0">Enter 生成 · Shift+Enter 换行</span>
          </div>
        </div>
      </div>
    </div>
  );
}
