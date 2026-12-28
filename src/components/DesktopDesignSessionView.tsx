/**
 * 工作桌面 G-UI 设计会话完整视图：左边对话、右边桌面（桌面本来就是独立显示的，不挤在对话流里）。
 * - 顶栏：会话名称 / 重设计目标跳转 / 版本数与用量；
 * - 左栏：可滚动的对话流（用户发言、助手回复、「可生成」卡片、每个版本一张小卡片）+ 底部固定输入栏。
 *   输入栏只有一个提交按钮，与普通会话一致（Enter 提交、Shift+Enter 换行）；
 *   生成是对话里「可生成」卡片上的动作，回车不会误触发重任务；
 * - 右栏（有了第一个版本才出现）：桌面预览面板，含版本切换、全屏、固化；
 * - 工作区太窄放不下两栏时，改成顶部「对话 | 预览」分段切换，同一时刻只显示一边。
 */
import type { SuggestionPick } from './DesktopSuggestionPicker';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
  type DesktopSolidifyOptions,
  type DesktopSummary,
  type DesktopWorldOption,
  type OperationsDesktop,
} from '../shared/desktopTypes';
import { mergeTimeline, offerViewForTurn, resolvePreviewRoundId, versionLabel } from '../shared/desktopConversation';
import type { DesktopDesignSpec } from '../shared/desktopSpec';
import { isSubmitEnter } from '../shared/ime';
import type { ChatSession } from '../shared/types';
import { DesktopDesignOfferCard } from './DesktopDesignOfferCard';
import { DesktopDesignPreviewPanel } from './DesktopDesignPreviewPanel';
import { DesktopDesignRoundCard } from './DesktopDesignRoundCard';
import { DesktopDesignIntro } from './DesktopDesignIntro';

/** 工作区宽度达到它才并排显示对话与预览两栏，否则用「对话 | 预览」分段切换 */
const WIDE_MIN_WIDTH = 900;

interface DesktopDesignSessionViewProps {
  promptDraft?: string;
  setPromptDraft: (text: string) => void;
  focusButton: React.ReactNode;
  designComponents: React.ReactNode;
  draftCount: number;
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
  /** pick 为点开的分析建议：由服务端直接给出已核验的规格 */
  onSubmitMessage: (text: string, pick?: SuggestionPick) => void;
  /** 点「可生成」卡片：按规格生成一版（服务端会重新判定规格是否就绪） */
  onGenerate: (spec: DesktopDesignSpec) => void;
  /** 失败的版本按它自己的规格重新生成 */
  onRegenerate: (round: DesktopDesignRound) => void;
  onAbortRound: () => void;
  onSolidifyRound: (round: DesktopDesignRound, opts: DesktopSolidifyOptions) => Promise<void>;
  onUploadDocuments: (sessionId: string, files: File[]) => Promise<void>;
  onRemoveDocument: (sessionId: string, docId: string) => void;
  onOpenDesktop: (desktopId: string) => void;
}

export function DesktopDesignSessionView({
  promptDraft,
  setPromptDraft,
  focusButton,
  designComponents,
  draftCount,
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
}: DesktopDesignSessionViewProps) {
  const rounds = session.desktopDesignRounds ?? [];
  const turns = session.desktopDesignTurns ?? [];
  const timeline = mergeTimeline(turns, rounds);
  const currentRevision = session.desktopDesignSpecRevision ?? 0;
  const latestAssistant = [...turns].reverse().find((t) => t.role === 'assistant');
  const anyGenerating = isRunning || rounds.some((r) => r.status === 'streaming');
  const config: DesktopDesignConfig = session.desktopDesignConfig ?? {};

  const promptInput = promptDraft ?? (turns.length ? '' : (config.initialRequest ?? ''));
  const setPromptInput = setPromptDraft;
  // 右侧预览面板：用户点选的版本（null=跟随最新）；窄屏下的分段；工作区够不够宽放下两栏
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [narrowTab, setNarrowTab] = useState<'chat' | 'preview'>('chat');
  const [hasNewPreview, setHasNewPreview] = useState(false);
  const [wide, setWide] = useState(true);
  const rootRef = useRef<HTMLDivElement | null>(null);
  // 上一次测得的宽窄（null=还没测过）与当前是否有预览面板，供两栏收成单栏时判断
  const wasWideRef = useRef<boolean | null>(null);
  const hasPanelRef = useRef(false);
  // 世界清单只用来在首屏只读地说明"将使用哪些世界"；null 表示还在加载或获取失败（此时不显示这一行，不猜）
  const [worlds, setWorlds] = useState<DesktopWorldOption[] | null>(null);
  const [uploading, setUploading] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const [bottomSpacer, setBottomSpacer] = useState(140);

  // 工作区宽度决定是左右两栏还是分段切换（左栏 440 + 预览至少 ~460，所以 900 是分界）
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => {
      const next = el.getBoundingClientRect().width >= WIDE_MIN_WIDTH;
      // 两栏收成单栏时停在“预览”，否则刚才看着的预览会凭空消失；正在输入框里打字则留在“对话”。
      // 与 setWide 放在同一批更新里，预览面板不会被卸载再重建（全屏状态与页面内交互得以保留）。
      if (wasWideRef.current && !next && hasPanelRef.current) {
        setNarrowTab(composerRef.current?.contains(document.activeElement) ? 'chat' : 'preview');
      }
      wasWideRef.current = next;
      setWide(next);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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

  const latestPreviewId = resolvePreviewRoundId(rounds, null);
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
    }
  }, [timeline.length, turnPending, latestPreviewId]);

  // 右侧预览哪一版：点选过就用它，否则跟随最新的可预览版本；
  // 最新可预览版本一变（新的一版生成完成）就自动切过去，窄屏下在"预览"分段上亮一个点提示
  const selectedId = resolvePreviewRoundId(rounds, pickedId);
  const prevLatestRef = useRef(latestPreviewId);
  useEffect(() => {
    if (latestPreviewId === prevLatestRef.current) return;
    prevLatestRef.current = latestPreviewId;
    setPickedId(latestPreviewId ?? null);
    if (latestPreviewId) setHasNewPreview(true);
  }, [latestPreviewId]);
  const [componentsVisible, showComponents] = useState(false);
  const hasPanel = rounds.length > 0 || componentsVisible;
  useEffect(() => {
    if (latestPreviewId) showComponents(false);
  }, [latestPreviewId]);
  hasPanelRef.current = hasPanel;
  const showChat = !hasPanel || wide || narrowTab === 'chat';
  const showPanel = hasPanel && (wide || narrowTab === 'preview');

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
    <div ref={rootRef} className="flex-1 flex flex-col min-h-0 relative bg-slate-50/30">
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
            <span className="shrink-0 text-blue-700">设计 Agent · 高推理</span>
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
          {focusButton}
          <button
            className="text-blue-700"
            onClick={() => {
              showComponents(!componentsVisible);
              setNarrowTab('preview');
            }}
          >
            {componentsVisible ? '返回预览' : '组件 · ' + draftCount}
          </button>
          <span>{rounds.length} 个版本</span>
          {session.tokenUsage && session.tokenUsage.totalTokens > 0 && (
            <span>{session.tokenUsage.totalTokens.toLocaleString('zh-CN')} tok</span>
          )}
        </div>
      </div>

      {/* 窄屏：对话 | 预览 分段切换（宽屏两栏并排，不需要） */}
      {hasPanel && !wide && (
        <div className="shrink-0 px-4 py-2 border-b border-slate-200 bg-white">
          <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-100 text-xs">
            <button
              type="button"
              onClick={() => setNarrowTab('chat')}
              aria-pressed={narrowTab === 'chat'}
              className={`px-3 py-1 rounded-md font-medium ${narrowTab === 'chat' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'}`}
            >
              对话
            </button>
            <button
              type="button"
              onClick={() => {
                setNarrowTab('preview');
                setHasNewPreview(false);
              }}
              aria-pressed={narrowTab === 'preview'}
              className={`relative px-3 py-1 rounded-md font-medium ${narrowTab === 'preview' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'}`}
            >
              预览
              {hasNewPreview && narrowTab !== 'preview' && (
                <span
                  className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-blue-600"
                  aria-label="有新版本"
                />
              )}
            </button>
          </div>
        </div>
      )}

      <div className="flex-1 flex min-h-0">
        {/* 左栏：对话流 + 输入栏（输入栏相对这一栏定位） */}
        <div
          className={`relative flex-col min-h-0 min-w-0 ${showChat ? 'flex' : 'hidden'} ${
            hasPanel && wide ? 'w-[440px] shrink-0 border-r border-slate-200' : 'flex-1'
          }`}
        >
          {/* 主滚动区：对话流 */}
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
                    <div key={r.id} className="space-y-3">
                      <DesktopDesignRoundCard
                        round={r}
                        durationEstimate={
                          r.status === 'streaming' ? estimateRoundDuration(historyRounds, r.model) : null
                        }
                        previewing={r.id === selectedId}
                        onPreview={(picked) => {
                          showComponents(false);
                          setPickedId(picked.id);
                          setNarrowTab('preview');
                          setHasNewPreview(false);
                        }}
                        onUseAsBase={(picked) => {
                          onUpdateConfig({ ...config, baseRoundId: picked.id });
                          requestAnimationFrame(() => textareaRef.current?.focus());
                        }}
                        onRegenerate={onRegenerate}
                        onAbort={onAbortRound}
                        onOpenDesktop={onOpenDesktop}
                      />
                      {r.status === 'done' && r.candidate?.followUps?.length && r.id === latestPreviewId ? (
                        <div className="flex flex-col items-start gap-2" aria-label="建议续问">
                          <span className="text-xs text-slate-500">
                            {r.solidified ? '桌面已固化' : '原型已生成'} · 还可以问
                          </span>
                          {r.candidate.followUps.map((question, index) => (
                            <button
                              key={index}
                              type="button"
                              disabled={turnPending || anyGenerating}
                              onClick={() => onSubmitMessage(question)}
                              className="rounded-xl border border-blue-200 bg-white px-3 py-2 text-left text-xs text-blue-800 hover:bg-blue-50 disabled:opacity-50"
                            >
                              {question}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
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
                  anyGenerating: anyGenerating || turnPending,
                });
                const isLatestCurrent = t.id === latestAssistant?.id && (t.specRevision ?? 0) === currentRevision;
                return (
                  <div key={t.id} className="space-y-2.5 max-w-[85%]">
                    <div
                      className={`rounded-2xl rounded-bl-md border px-3.5 py-2 text-sm whitespace-pre-wrap leading-relaxed ${
                        t.isError
                          ? 'border-red-200 bg-red-50 text-red-800'
                          : 'border-slate-200 bg-white text-slate-800'
                      }`}
                    >
                      {t.text}
                    </div>
                    {view.kind !== 'none' && t.spec && (
                      <DesktopDesignOfferCard
                        spec={t.spec}
                        view={view}
                        readiness={t.readiness!}
                        chipsEnabled={isLatestCurrent && !turnPending}
                        onPickOption={(text) => onSubmitMessage(text)}
                        onGenerate={onGenerate}
                      />
                    )}
                  </div>
                );
              })}

              {turnPending && (
                <div className="flex items-center gap-2 text-xs text-slate-500" role="status">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                  <span>正在核对 MCP 接口、参数和可用数据…</span>
                </div>
              )}

              {timeline.length === 0 && !turnPending && (
                <DesktopDesignIntro
                  targetDesktopName={config.targetDesktopName}
                  worlds={worlds}
                  busy={turnPending || anyGenerating}
                  onStartSuggestion={onSubmitMessage}
                  onPickPrompt={(presetPrompt) => {
                    setPromptInput(presetPrompt);
                    requestAnimationFrame(() => textareaRef.current?.focus());
                  }}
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
                    // 与普通会话一致：Enter 提交、Shift+Enter 换行；输入法组合中（确认拼音候选）的 Enter 不提交
                    if (isSubmitEnter(e)) {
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
                    {uploading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Paperclip className="w-3.5 h-3.5" />
                    )}
                    <span className="hidden sm:inline">SOP/文档</span>
                  </button>
                  <span className="hidden sm:inline text-[11px] text-slate-400 truncate min-w-0">
                    Enter 发送 · Shift+Enter 换行
                  </span>
                  <button
                    type="button"
                    disabled={!promptInput.trim() || turnPending}
                    onClick={handleSubmit}
                    aria-label="发送"
                    title="发送"
                    className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-xl bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed max-w-full min-w-0"
                  >
                    {turnPending ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    <span className="truncate">发送</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 右栏：桌面预览面板（有了第一个版本才出现） */}
        {showPanel && (
          <div className="flex-1 min-w-0 min-h-0 flex flex-col">
            {componentsVisible && designComponents}
            <div className={componentsVisible ? 'hidden' : 'flex-1 min-h-0'}>
              <DesktopDesignPreviewPanel
                rounds={rounds}
                selectedId={selectedId}
                onSelect={(id) => setPickedId(id)}
                allDesktops={allDesktops}
                targetDesktop={targetDesktop}
                onSolidify={onSolidifyRound}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
