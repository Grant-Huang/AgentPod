/**
 * 工作桌面 G-UI 设计会话完整视图：
 * 顶栏（会话名称 / 重设计目标跳转 / 用量） + 可滚动的对话流（用户发言、助手回复、「可生成」卡片、生成出的版本卡片，按时间合并）
 * + 底部固定输入栏：只有一个提交按钮，与普通会话一致（Enter 提交、Shift+Enter 换行）；
 * 生成是对话里「可生成」卡片上的动作，不再有"生成"按钮挂在输入框上，回车不会误触发重任务。
 */
import { useEffect, useRef, useState } from 'react';
import {
  ExternalLink,
  FileText,
  GitBranch,
  Loader2,
  Paperclip,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import {
  type DesktopDesignConfig,
  type DesktopDesignRound,
  estimateRoundDuration,
  type DesktopSolidifyPreviousBehavior,
  type DesktopSummary,
  type DesktopWorldOption,
  type OperationsDesktop,
} from '../shared/desktopTypes';
import { mergeTimeline, offerViewForTurn, versionLabel } from '../shared/desktopConversation';
import type { DesktopDesignSpec } from '../shared/desktopSpec';
import type { ChatSession } from '../shared/types';
import { DesktopDesignOfferCard } from './DesktopDesignOfferCard';
import { DesktopDesignRoundCard } from './DesktopDesignRoundCard';
import { DesktopDesignIntro } from './DesktopDesignIntro';

interface DesktopDesignSessionViewProps {
  session: ChatSession;
  allDesktops: DesktopSummary[];
  /** 若是针对现有桌面的重设计会话，传入其实体详情 */
  targetDesktop: OperationsDesktop | null;
  /** 所有设计会话里的历史轮次，只用来估计"整轮通常要多久" */
  historyRounds: DesktopDesignRound[];
  /** 有一版正在生成 */
  isRunning: boolean;
  /** 规格对话的一轮正在进行（助手还没回复）：此时不能再提交 */
  turnPending: boolean;
  onUpdateConfig: (next: DesktopDesignConfig) => void;
  /** 提交一条发言：只更新规格、不生成页面 */
  onSubmitMessage: (text: string) => void;
  /** 点「可生成」卡片：按规格生成一版（服务端会重新判定规格是否就绪） */
  onGenerate: (spec: DesktopDesignSpec) => void;
  /** 失败的版本按它自己的规格重新生成 */
  onRegenerate: (round: DesktopDesignRound) => void;
  onAbortRound: () => void;
  onSolidifyRound: (
    round: DesktopDesignRound,
    opts: { previousBehavior: DesktopSolidifyPreviousBehavior; name?: string },
  ) => Promise<void>;
  onUploadDocuments: (sessionId: string, files: File[]) => Promise<void>;
  onRemoveDocument: (sessionId: string, docId: string) => void;
  onOpenDesktop: (desktopId: string) => void;
  /** 载入示例桌面（首屏「没有想法？」入口） */
  onCreateStarterPack: () => Promise<void>;
}

export function DesktopDesignSessionView({
  session,
  allDesktops,
  targetDesktop,
  historyRounds,
  isRunning,
  turnPending,
  onUpdateConfig,
  onSubmitMessage,
  onGenerate,
  onRegenerate,
  onAbortRound,
  onSolidifyRound,
  onUploadDocuments,
  onRemoveDocument,
  onOpenDesktop,
  onCreateStarterPack,
}: DesktopDesignSessionViewProps) {
  const rounds = session.desktopDesignRounds ?? [];
  const turns = session.desktopDesignTurns ?? [];
  const timeline = mergeTimeline(turns, rounds);
  const currentRevision = session.desktopDesignSpecRevision ?? 0;
  const latestAssistant = [...turns].reverse().find((t) => t.role === 'assistant' && !t.isError);
  const anyGenerating = isRunning || rounds.some((r) => r.status === 'streaming');
  const config: DesktopDesignConfig = session.desktopDesignConfig ?? {};

  const [promptInput, setPromptInput] = useState('');
  // 世界清单只用来在首屏只读地说明"将使用哪些世界"；null 表示还在加载或获取失败（此时不显示这一行，不猜）
  const [worlds, setWorlds] = useState<DesktopWorldOption[] | null>(null);
  const [uploading, setUploading] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const [bottomSpacer, setBottomSpacer] = useState(140);

  // 读取真实 World 能力卡片
  useEffect(() => {
    let active = true;
    fetch('/api/desktops/worlds')
      .then((r) => r.json())
      .then((data) => {
        if (active && Array.isArray(data.worlds)) setWorlds(data.worlds as DesktopWorldOption[]);
      })
      .catch(() => undefined);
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
  }, [session.documents.length, config.baseRoundId, promptInput, timeline.length]);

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
  }, [timeline.length, turnPending]);

  const baseRound = config.baseRoundId
    ? rounds.find((r) => r.id === config.baseRoundId && r.status === 'done' && r.candidate)
    : undefined;

  const handleSubmit = () => {
    const text = promptInput.trim();
    // 生成中仍可以讨论（改动记入下一版规格）；只在助手还没回复上一句时不能再提交
    if (!text || turnPending) return;
    setPromptInput('');
    onSubmitMessage(text);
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
          <span>{rounds.length} 个版本</span>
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
          {timeline.map((item) => {
            if (item.kind === 'round') {
              const r = item.round;
              return (
                <DesktopDesignRoundCard
                  key={r.id}
                  round={r}
                  allDesktops={allDesktops}
                  targetDesktop={targetDesktop}
                  durationEstimate={r.status === 'streaming' ? estimateRoundDuration(historyRounds, r.model) : null}
                  onUseAsBase={(picked) => {
                    onUpdateConfig({ ...config, baseRoundId: picked.id });
                    requestAnimationFrame(() => textareaRef.current?.focus());
                  }}
                  onRegenerate={onRegenerate}
                  onAbort={onAbortRound}
                  onSolidify={onSolidifyRound}
                  onOpenDesktop={onOpenDesktop}
                />
              );
            }
            const t = item.turn;
            if (t.role === 'user') {
              return (
                <div key={t.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-br-md bg-blue-600 text-white px-3.5 py-2 text-sm whitespace-pre-wrap leading-relaxed">
                    {t.text}
                  </div>
                </div>
              );
            }
            const view = offerViewForTurn(t, {
              latestAssistantTurnId: latestAssistant?.id,
              currentRevision,
              anyGenerating,
            });
            const isLatestCurrent = t.id === latestAssistant?.id && (t.specRevision ?? 0) === currentRevision;
            return (
              <div key={t.id} className="space-y-2.5 max-w-[85%]">
                <div
                  className={`rounded-2xl rounded-bl-md border px-3.5 py-2 text-sm whitespace-pre-wrap leading-relaxed ${
                    t.isError ? 'border-red-200 bg-red-50 text-red-800' : 'border-slate-200 bg-white text-slate-800'
                  }`}
                >
                  {t.text}
                </div>
                {view.kind !== 'none' && t.spec && (
                  <DesktopDesignOfferCard
                    spec={t.spec}
                    view={view}
                    chipsEnabled={isLatestCurrent && !turnPending}
                    onPickOption={onSubmitMessage}
                    onGenerate={onGenerate}
                  />
                )}
              </div>
            );
          })}

          {turnPending && (
            <div className="flex items-center gap-2 text-xs text-slate-500" role="status">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
              <span>正在整理规格…</span>
            </div>
          )}

          {timeline.length === 0 && !turnPending && (
            <DesktopDesignIntro
              targetDesktopName={config.targetDesktopName}
              worlds={worlds}
              onPickPrompt={(presetPrompt) => {
                setPromptInput(presetPrompt);
                requestAnimationFrame(() => textareaRef.current?.focus());
              }}
              onLoadStarter={config.targetDesktopId ? undefined : onCreateStarterPack}
            />
          )}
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
                  <span>下一版将基于 {versionLabel(baseRound.versionNumber)} 继续调整</span>
                  <button
                    type="button"
                    onClick={() => onUpdateConfig({ ...config, baseRoundId: undefined })}
                    className="ml-0.5 text-blue-600 hover:text-blue-900"
                    title="取消选定基线版本"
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

            {/* 输入框独占一整行，附件和发送放在下一行：窄窗口下文字区不会被两侧按钮挤占 */}
            <textarea
              ref={textareaRef}
              rows={1}
              value={promptInput}
              disabled={turnPending}
              onChange={(e) => setPromptInput(e.target.value)}
              onKeyDown={(e) => {
                // 与普通会话一致：Enter 提交、Shift+Enter 换行；输入法组合中（确认拼音候选）的 Enter 不提交。
                // keyCode 229 是部分浏览器在组合结束的那次按键上仍会带的标记，一并排除。
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
              placeholder={
                timeline.length > 0
                  ? '继续说：补充需求、回答上面的问题，或要求修改（例：顶部增加停机原因 Top5 柱状图）…'
                  : '描述你想要的看板或表单：看什么指标、按什么维度、能做什么操作…'
              }
              className="block w-full min-w-0 resize-none border-0 bg-transparent text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none py-1.5 leading-relaxed"
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                title="上传 SOP / PDF / Markdown 作为设计参考上下文"
                className="inline-flex shrink-0 items-center gap-1 h-8 px-2.5 rounded-xl border border-slate-200 bg-slate-50 text-xs text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 shrink-0 whitespace-nowrap"
              >
                {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Paperclip className="w-3.5 h-3.5" />}
                <span className="hidden sm:inline">SOP/文档</span>
              </button>
              <span className="hidden sm:inline text-[11px] text-slate-400 truncate min-w-0">Enter 发送 · Shift+Enter 换行</span>
              <button
                type="button"
                disabled={!promptInput.trim() || turnPending}
                onClick={handleSubmit}
                aria-label="发送"
                title="发送"
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-xl bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed max-w-full min-w-0"
              >
                {turnPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                <span className="truncate">发送</span>
              </button>
            </div>
          </div>

        </div>
      </div>
    </div>
  );
}
