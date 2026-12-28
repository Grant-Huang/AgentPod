import { HOME_ID } from '../shared/componentDraft';
import { CollectComponents } from './ComponentDraft';
import { ExecutionTraceAccordion } from './ExecutionTraceAccordion';
import { desktopIntent, type LayoutCommand } from '../shared/desktopIntent';
import { CorrectionAction } from './CorrectionAction';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileSpreadsheet,
  FileText,
  Loader2,
  MessageSquare,
  Minus,
  Paintbrush,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react';
import { DESKTOP_CATEGORY_LABELS, type OperationsDesktop } from '../shared/desktopTypes';
import type { ChatSession, ChatMessage } from '../shared/types';
import { isSubmitEnter } from '../shared/ime';
import { QUOTE_MAX_CHARS, type DesktopQuote } from '../shared/desktopQuote';
import { A2UIRichMessageBody } from './A2UISurfaceRenderer';
import { ArtifactCard } from './ArtifactCard';

export type FloatingChatMode = 'expanded' | 'compact' | 'minimized';

interface DesktopFloatingChatProps {
  allDesktops: import('../shared/desktopTypes').DesktopSummary[];
  onContinue: (prompt: string) => void;
  composerInput: string;
  setComposerInput: (text: string) => void;
  desktop: OperationsDesktop;
  containerRef: RefObject<HTMLDivElement | null>;
  desktopSessions: ChatSession[];
  activeDesktopSession: ChatSession | null;
  chatBusy: boolean;
  mode: FloatingChatMode;
  onModeChange: (mode: FloatingChatMode) => void;
  onDraggingChange?: (dragging: boolean) => void;
  onSelectDesktopSession: (sessionId: string) => void;
  onCreateDesktopSession: (desktop: OperationsDesktop, keepInput?: boolean) => ChatSession;
  onSendDesktopChat: (desktop: OperationsDesktop, session: ChatSession, prompt: string) => Promise<void>;
  /** 用户从画布引用的一段内容（划选文字或组件）；同一时刻最多一个，发送一次后由上层清除 */
  quote?: DesktopQuote | null;
  onClearQuote?: () => void;
  onStopDesktopChat: (session: ChatSession) => void;
  /** 重试失败的后台任务（长文档从服务端断点继续） */
  onRetryDesktopTask: (session: ChatSession, message: ChatMessage) => void;
  onUploadDocuments: (sessionId: string, files: File[]) => Promise<void>;
  onRemoveDocument: (sessionId: string, docId: string) => void;
  onStartDesignSession: (desktop: OperationsDesktop, request?: string) => void;
  onDraftChanged?: () => void;
  onLayoutRequest?: (command: LayoutCommand) => string;
}

interface DockPosition {
  left: number;
  bottom: number;
}

const EDGE_MARGIN = 12;
const DEFAULT_BOTTOM = 16;

function clampDockPosition(
  pos: DockPosition,
  containerW: number,
  containerH: number,
  panelW: number,
  panelH: number,
): DockPosition {
  const maxLeft = Math.max(EDGE_MARGIN, containerW - panelW - EDGE_MARGIN);
  const maxBottom = Math.max(EDGE_MARGIN, containerH - panelH - EDGE_MARGIN);
  return {
    left: Math.min(maxLeft, Math.max(EDGE_MARGIN, pos.left)),
    bottom: Math.min(maxBottom, Math.max(EDGE_MARGIN, pos.bottom)),
  };
}

/** 6 点拖拽手柄图标（2×3 点阵，匹配浮动面板顶栏右侧样式） */
function SixDotGripIcon() {
  return (
    <svg width="12" height="14" viewBox="0 0 12 14" fill="currentColor" aria-hidden="true">
      <circle cx="3.5" cy="3" r="1.15" />
      <circle cx="8.5" cy="3" r="1.15" />
      <circle cx="3.5" cy="7" r="1.15" />
      <circle cx="8.5" cy="7" r="1.15" />
      <circle cx="3.5" cy="11" r="1.15" />
      <circle cx="8.5" cy="11" r="1.15" />
    </svg>
  );
}

export function DesktopFloatingChat({
  onContinue,
  allDesktops,
  composerInput,
  setComposerInput,
  desktop,
  containerRef,
  desktopSessions,
  activeDesktopSession,
  chatBusy,
  mode,
  onModeChange,
  onDraggingChange,
  onSelectDesktopSession,
  onCreateDesktopSession,
  onSendDesktopChat,
  quote,
  onClearQuote,
  onStopDesktopChat,
  onRetryDesktopTask,
  onUploadDocuments,
  onRemoveDocument,
  onStartDesignSession,
  onDraftChanged,
  onLayoutRequest,
}: DesktopFloatingChatProps) {
  const [fullChat, setFullChat] = useState(false);
  useEffect(() => {
    if (mode !== 'expanded') setFullChat(false);
  }, [mode]);
  const [position, setPosition] = useState<DockPosition | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false);
  const [handleMenuOpen, setHandleMenuOpen] = useState(false);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const dragStateRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startLeft: number;
    startBottom: number;
    moved: boolean;
  } | null>(null);

  const isExpanded = mode === 'expanded';
  const isMinimized = mode === 'minimized';

  const activeVersion = desktop.versions.find((v) => v.id === desktop.activeVersionId) ?? null;
  const boundWorlds = activeVersion?.manifest.worldIds ?? [];

  // 自动调节输入框高度（单行起，最高 120px）
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(120, Math.max(24, ta.scrollHeight))}px`;
  }, [composerInput, mode]);

  // 消息更新或展开时滚动到底部
  useEffect(() => {
    if (!isExpanded || !chatScrollRef.current) return;
    chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
  }, [activeDesktopSession?.messages.length, isExpanded]);

  // 展开态下，若焦点之前留在桌面 iframe 内，则拉回父窗口以便后续点击桌面区域可监听到 blur
  useEffect(() => {
    if (!isExpanded) return;
    if (document.activeElement instanceof HTMLIFrameElement) {
      panelRef.current?.focus({ preventScroll: true });
    }
  }, [isExpanded]);

  // 桌面状态下点击其他区域（包括父页面其他区域和沙箱 iframe 内）时，会话正文框收起，只保持会话输入框
  useEffect(() => {
    if (!isExpanded) return;

    const handleOutsidePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('[data-desktop-chat-toggle],[data-component-picker]')) return;
      if (panelRef.current && !panelRef.current.contains(target)) {
        setSessionMenuOpen(false);
        setHandleMenuOpen(false);
        setContextMenuOpen(false);
        onModeChange('compact');
      }
    };

    const handleWindowBlur = () => {
      window.setTimeout(() => {
        if (document.activeElement instanceof HTMLIFrameElement) {
          setSessionMenuOpen(false);
          setHandleMenuOpen(false);
          setContextMenuOpen(false);
          onModeChange('compact');
        }
      }, 0);
    };

    window.addEventListener('pointerdown', handleOutsidePointerDown, true);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      window.removeEventListener('pointerdown', handleOutsidePointerDown, true);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [isExpanded, onModeChange]);

  // 收起态点击浮窗外时关闭浮窗内弹出菜单
  useEffect(() => {
    if (!sessionMenuOpen && !handleMenuOpen && !contextMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setSessionMenuOpen(false);
        setHandleMenuOpen(false);
        setContextMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [sessionMenuOpen, handleMenuOpen, contextMenuOpen]);

  // 当状态变化或容器尺寸变化时，重新把已拖拽位置钳制在可视区域内
  const reclampPosition = useCallback(() => {
    setPosition((prev) => {
      if (!prev || !containerRef.current || !panelRef.current) return prev;
      const cRect = containerRef.current.getBoundingClientRect();
      const pRect = panelRef.current.getBoundingClientRect();
      if (cRect.width === 0 || cRect.height === 0 || pRect.width === 0) return prev;
      const next = clampDockPosition(prev, cRect.width, cRect.height, pRect.width, pRect.height);
      if (next.left === prev.left && next.bottom === prev.bottom) return prev;
      return next;
    });
  }, [containerRef]);

  useLayoutEffect(() => {
    if (!isMinimized) {
      reclampPosition();
    }
  }, [mode, desktop.id, isMinimized, reclampPosition]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const ro = new ResizeObserver(() => {
      if (!isMinimized) reclampPosition();
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [containerRef, isMinimized, reclampPosition]);

  const handleGripPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    const container = containerRef.current;
    const panel = panelRef.current;
    if (!container || !panel) return;

    const cRect = container.getBoundingClientRect();
    const pRect = panel.getBoundingClientRect();
    const currentLeft = position ? position.left : pRect.left - cRect.left;
    const currentBottom = position ? position.bottom : cRect.bottom - pRect.bottom;

    dragStateRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startLeft: currentLeft,
      startBottom: currentBottom,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    setSessionMenuOpen(false);
    setContextMenuOpen(false);
  };

  const handleGripPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    const dx = e.clientX - st.startClientX;
    const dy = e.clientY - st.startClientY;
    if (!st.moved && Math.hypot(dx, dy) >= 5) {
      st.moved = true;
      setHandleMenuOpen(false);
      setIsDragging(true);
      onDraggingChange?.(true);
    }
    if (!st.moved) return;

    const container = containerRef.current;
    const panel = panelRef.current;
    if (!container || !panel) return;
    const cRect = container.getBoundingClientRect();
    const pRect = panel.getBoundingClientRect();
    setPosition(
      clampDockPosition(
        {
          left: st.startLeft + dx,
          bottom: st.startBottom - dy,
        },
        cRect.width,
        cRect.height,
        pRect.width,
        pRect.height
      )
    );
  };

  const endGripDrag = (e: ReactPointerEvent<HTMLButtonElement>, allowClickMenu: boolean) => {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const wasMoved = st.moved;
    setIsDragging(false);
    onDraggingChange?.(false);
    if (!wasMoved && allowClickMenu) {
      setHandleMenuOpen((v) => !v);
    }
  };

  const [layoutNotice, setLayoutNotice] = useState('');
  useEffect(() => setLayoutNotice(''), [desktop.id]);
  const sendPrompt = async (rawText: string) => {
    const text = rawText.trim();
    if (!text || chatBusy) return;
    const intent = desktopIntent(text);
    setLayoutNotice('');
    if (intent === 'design') {
      onStartDesignSession(desktop, text);
      return;
    }
    if (intent !== 'chat') {
      const notice =
        intent === 'clarify'
          ? '请指定操作和唯一组件标题，例如“放大趋势图”。'
          : (onLayoutRequest?.(intent) ?? '当前没有可编辑草稿');
      setLayoutNotice(notice);
      if (!notice) setComposerInput('');
      return;
    }
    const targetSession = activeDesktopSession ?? onCreateDesktopSession(desktop);
    setComposerInput('');
    if (!isExpanded) {
      onModeChange('expanded');
    }
    await onSendDesktopChat(desktop, targetSession, text);
  };

  const handleSubmit = async () => {
    await sendPrompt(composerInput);
  };

  const handleUploadPick = async (files: File[]) => {
    if (files.length === 0) return;
    const targetSession = activeDesktopSession ?? onCreateDesktopSession(desktop, true);
    setUploading(true);
    if (!isExpanded) onModeChange('expanded');
    try {
      await onUploadDocuments(targetSession.id, files);
    } finally {
      setUploading(false);
    }
  };

  const handleCopyMessage = async (msgId: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedMsgId(msgId);
      setTimeout(() => {
        setCopiedMsgId((prev) => (prev === msgId ? null : prev));
      }, 1500);
    } catch {
      // 忽略剪贴板受限环境
    }
  };

  // 收起态：缩小到右下角一个会话图标；点击恢复时先进入小窗态（输入框 + 一行历史）
  if (isMinimized) {
    return (
      <button
        type="button"
        data-desktop-chat-toggle
        onClick={() => onModeChange('compact')}
        title={chatBusy ? '正在生成回复，点击恢复小窗会话' : '恢复桌面会话小窗'}
        aria-label="恢复桌面会话小窗"
        className="absolute right-4 bottom-4 z-30 w-11 h-11 rounded-full bg-slate-900 text-white hover:bg-slate-800 shadow-[0_12px_28px_-6px_rgba(15,23,42,0.35)] ring-1 ring-white/15 inline-flex items-center justify-center transition-transform hover:scale-105 active:scale-95"
      >
        {chatBusy ? (
          <Loader2 className="w-5 h-5 animate-spin" />
        ) : (
          <MessageSquare className="w-5 h-5" strokeWidth={1.75} />
        )}
      </button>
    );
  }

  const activeSessionLabel = activeDesktopSession?.title || `${desktop.name} · 专属会话`;
  const attachedDocs = activeDesktopSession?.documents ?? [];
  const attachedWorkbook = activeDesktopSession?.workbook;
  const sessionMessages = activeDesktopSession?.messages ?? [];
  const latestMessage = sessionMessages.length > 0 ? sessionMessages[sessionMessages.length - 1] : null;
  const latestHistoryTag = !latestMessage ? '历史' : latestMessage.role === 'user' ? '我' : '助手';
  const latestHistoryText = (() => {
    if (!latestMessage) return '暂无对话记录，直接提问或点击展开';
    const normalized = latestMessage.content.replace(/\s+/g, ' ').trim();
    if (normalized) return normalized;
    if (latestMessage.liveStatus) return latestMessage.liveStatus;
    if (latestMessage.error) return latestMessage.error;
    if (latestMessage.surfaces && latestMessage.surfaces.length > 0) {
      return `已生成可视化分析面板（${latestMessage.surfaces.reduce((acc, s) => acc + s.components.length, 0)} 个组件）`;
    }
    if (latestMessage.artifacts && latestMessage.artifacts.length > 0) {
      return `已生成产物：${latestMessage.artifacts[0].title}`;
    }
    if (latestMessage.isStreaming) return '正在生成回复…';
    return '（空消息）';
  })();
  const starterPrompts = [
    `总结「${desktop.name}」当前关注的核心运营指标与潜在异常`,
    '结合绑定业务系统与桌面数据，排查当前主要瓶颈原因',
    '给出 3 条可执行改善动作，并标注核验口径',
  ];

  const positionStyle = position
    ? { left: `${position.left}px`, bottom: `${position.bottom}px` }
    : { left: '50%', bottom: `${DEFAULT_BOTTOM}px`, transform: 'translateX(-50%)' };

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      style={
        fullChat && isExpanded
          ? { inset: 0, width: '100%', height: '100%', maxWidth: '100%', borderRadius: 0 }
          : positionStyle
      }
      className={`absolute z-30 ${
        isExpanded ? 'w-[520px] sm:w-[600px] h-[min(560px,calc(100%-24px))]' : 'w-[480px] sm:w-[520px]'
      } max-w-[calc(100%-24px)] rounded-[20px] border border-slate-200/90 bg-white/95 backdrop-blur-md shadow-[0_18px_48px_-12px_rgba(15,23,42,0.18),0_4px_14px_-4px_rgba(15,23,42,0.08)] flex flex-col focus:outline-none ${isDragging ? 'select-none ring-2 ring-blue-500/20' : ''}`}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".xlsx,.xls,.docx,.pptx,.pdf,.md,.markdown,.txt,.csv,.json,.html,.htm"
        className="hidden"
        onChange={(e) => {
          const picked = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (picked.length > 0) void handleUploadPick(picked);
        }}
      />

      {/* 顶部控制条：缩小到右下角 · 展开/收起正文 · 会话下拉切换 · 6 点拖拽移动/选项手柄 */}
      <div
        className={`relative shrink-0 px-3.5 py-2 flex items-center justify-between gap-2 ${
          isExpanded ? 'border-b border-slate-100' : ''
        }`}
      >
        <div className="flex items-center gap-0.5 min-w-0">
          <button
            type="button"
            onClick={() => onModeChange('minimized')}
            title="收起到右下角会话图标"
            aria-label="收起到右下角会话图标"
            className="w-7 h-7 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 inline-flex items-center justify-center transition-colors shrink-0"
          >
            <Minus className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => onModeChange(isExpanded ? 'compact' : 'expanded')}
            title={isExpanded ? '收起正文，仅保持输入框' : '展开对话记录'}
            aria-label={isExpanded ? '收起正文，仅保持输入框' : '展开对话记录'}
            className="w-7 h-7 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 inline-flex items-center justify-center transition-colors shrink-0"
          >
            {isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
          </button>

          <div className="relative min-w-0">
            <button
              type="button"
              onClick={() => {
                setHandleMenuOpen(false);
                setContextMenuOpen(false);
                setSessionMenuOpen((v) => !v);
              }}
              title="切换聊天"
              className="inline-flex items-center gap-1.5 h-7 px-2 rounded-lg text-xs font-medium text-slate-700 hover:text-slate-900 hover:bg-slate-100 transition-colors max-w-[240px]"
            >
              <span className="truncate">{activeSessionLabel}</span>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            </button>

            {sessionMenuOpen && (
              <div className="absolute left-0 top-full mt-1.5 w-72 rounded-xl border border-slate-200 bg-white shadow-lg py-1.5 z-40">
                <div className="px-3 py-1 text-[11px] font-medium text-slate-400">「{desktop.name}」专属会话</div>
                <div className="max-h-52 overflow-y-auto divide-y divide-slate-50">
                  {desktopSessions.length === 0 ? (
                    <div className="px-3 py-2 text-xs text-slate-500">尚未创建会话，直接发送问题即可自动开启</div>
                  ) : (
                    desktopSessions.map((s) => {
                      const isCur = s.id === activeDesktopSession?.id;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => {
                            onSelectDesktopSession(s.id);
                            setSessionMenuOpen(false);
                            onModeChange('expanded');
                          }}
                          className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 hover:bg-slate-50 ${
                            isCur ? 'text-blue-700 font-medium bg-blue-50/50' : 'text-slate-700'
                          }`}
                        >
                          <span className="truncate">{s.title}</span>
                          <span className="inline-flex items-center gap-1.5 shrink-0 text-[11px] text-slate-400 font-mono tabular-nums">
                            <span>{s.messages.length}</span>
                            {isCur && <Check className="w-3.5 h-3.5 text-blue-600" />}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
                <div className="border-t border-slate-100 mt-1 pt-1 px-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      onCreateDesktopSession(desktop);
                      setSessionMenuOpen(false);
                      onModeChange('expanded');
                      requestAnimationFrame(() => textareaRef.current?.focus());
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg text-xs text-slate-700 hover:bg-slate-100 hover:text-slate-900 inline-flex items-center gap-1.5 font-medium"
                  >
                    <Plus className="w-3.5 h-3.5 text-slate-500" />
                    <span>新建当前桌面会话</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="relative flex items-center gap-1 shrink-0">
          {chatBusy && (
            <span className="inline-flex items-center gap-1 text-[11px] text-blue-600 pr-1">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span className="hidden sm:inline">思考中</span>
            </span>
          )}
          <button
            type="button"
            onPointerDown={handleGripPointerDown}
            onPointerMove={handleGripPointerMove}
            onPointerUp={(e) => endGripDrag(e, true)}
            onPointerCancel={(e) => endGripDrag(e, false)}
            title="拖拽移动 · 点击查看选项"
            aria-label="拖拽移动或查看选项"
            className={`w-7 h-7 rounded-full inline-flex items-center justify-center transition-colors touch-none ${
              isDragging
                ? 'bg-slate-200 text-slate-900 cursor-grabbing'
                : 'bg-slate-100/80 text-slate-500 hover:bg-slate-200/80 hover:text-slate-800 cursor-grab'
            }`}
          >
            <SixDotGripIcon />
          </button>

          {fullChat && (
            <button className="text-xs shrink-0 text-blue-700" onClick={() => setFullChat(false)}>
              返回桌面
            </button>
          )}
          {handleMenuOpen && (
            <div className="absolute right-0 top-full mt-1.5 w-48 rounded-xl border border-slate-200 bg-white shadow-lg py-1 z-40 text-xs">
              <button
                className="w-full px-3 py-2 text-left hover:bg-slate-50"
                onClick={() => {
                  onModeChange('expanded');
                  setFullChat(!fullChat);
                  setHandleMenuOpen(false);
                }}
              >
                {fullChat ? '返回桌面' : '展开为完整会话'}
              </button>
              <button
                className="w-full px-3 py-2 text-left hover:bg-slate-50"
                onClick={() => {
                  setHandleMenuOpen(false);
                  onContinue(
                    composerInput.trim() ||
                      sessionMessages
                        .slice()
                        .reverse()
                        .find((m) => m.role === 'user')?.content ||
                      ''
                  );
                }}
              >
                带问题到独立会话草稿
              </button>
              <button
                type="button"
                onClick={() => {
                  onModeChange(isExpanded ? 'compact' : 'expanded');
                  setHandleMenuOpen(false);
                }}
                className="w-full px-3 py-2 text-left text-slate-700 hover:bg-slate-50 flex items-center gap-2"
              >
                {isExpanded ? (
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                ) : (
                  <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
                )}
                <span>{isExpanded ? '收起正文，仅留输入框' : '展开完整对话面板'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onCreateDesktopSession(desktop);
                  setHandleMenuOpen(false);
                  onModeChange('expanded');
                  requestAnimationFrame(() => textareaRef.current?.focus());
                }}
                className="w-full px-3 py-2 text-left text-slate-700 hover:bg-slate-50 flex items-center gap-2"
              >
                <Plus className="w-3.5 h-3.5 text-slate-400" />
                <span>新建当前桌面会话</span>
              </button>
              {position !== null && (
                <button
                  type="button"
                  onClick={() => {
                    setPosition(null);
                    setHandleMenuOpen(false);
                  }}
                  className="w-full px-3 py-2 text-left text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
                  <span>重置到底部居中</span>
                </button>
              )}
              <div className="border-t border-slate-100 my-1" />
              <button
                type="button"
                onClick={() => {
                  setHandleMenuOpen(false);
                  onModeChange('minimized');
                }}
                className="w-full px-3 py-2 text-left text-slate-500 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2"
              >
                <Minus className="w-3.5 h-3.5 text-slate-400" />
                <span>缩小到右下角图标</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 展开态：中间可滚动对话消息区；小窗态：仅展示最新一行历史预览 */}
      {isExpanded ? (
        <div ref={chatScrollRef} className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3.5">
          {!activeDesktopSession || activeDesktopSession.messages.length === 0 ? (
            <div className="py-2 space-y-3">
              <div className="space-y-1">
                <div className="text-xs font-semibold text-slate-800">{desktop.name} · 专属分析对话</div>
                <p className="text-xs text-slate-500 leading-relaxed">
                  对话与记忆仅归属于当前桌面，同时打通全局业务记忆与制造知识库；若需调整看板或表单界面，可点击右下调节按钮进入
                  G-UI 设计会话。
                </p>
              </div>
              <div className="space-y-1.5">
                {starterPrompts.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => void sendPrompt(p)}
                    className="w-full text-left px-3 py-2 rounded-xl border border-slate-200/80 bg-slate-50/70 hover:bg-slate-100/80 text-xs text-slate-700 transition-colors"
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            activeDesktopSession.messages.map((m) => (
              <div key={m.id} className={m.role === 'user' ? 'flex justify-end' : 'space-y-1.5'}>
                {m.role === 'user' ? (
                  <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-slate-900 text-white px-3.5 py-2 text-[13px] leading-relaxed whitespace-pre-wrap">
                    {m.content}
                  </div>
                ) : (
                  <div className="space-y-2 text-[13px] text-slate-800">
                    <ExecutionTraceAccordion
                      traces={m.traces ?? []}
                      isStreaming={m.isStreaming}
                      liveStatus={m.liveStatus}
                      activeModel={m.activeModel}
                      matchedSkills={m.matchedSkills}
                      usage={m.usage}
                      escalated={m.escalated}
                      cognitiveSummary={m.cognitiveSummary}
                      startedAt={m.runStartedAt ?? Date.parse(m.createdAt)}
                      durationMs={m.durationMs}
                      defaultOpen={false}
                      autoCollapseOnDone={false}
                    />
                    {!m.traces?.length && m.liveStatus && (
                      <div className="flex items-center gap-1.5 text-[11px] text-blue-600">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>{m.liveStatus}</span>
                      </div>
                    )}
                    {(m.content || (m.surfaces && m.surfaces.length > 0)) && (
                      <A2UIRichMessageBody
                        content={m.content || ''}
                        surfaces={m.surfaces}
                        isStreaming={Boolean(m.isStreaming)}
                        compact
                        onDrillDown={(p) => void sendPrompt(p)}
                      />
                    )}
                    {activeDesktopSession &&
                      (desktop.activeVersionId || desktop.id === HOME_ID) &&
                      !desktop.archived &&
                      !m.error &&
                      !m.isStreaming &&
                      m.surfaces?.some((s) => s.components.length) && (
                        <CollectComponents
                          messages={sessionMessages}
                          sessionId={activeDesktopSession.id}
                          messageId={m.id}
                          workbookId={attachedWorkbook?.workbookId}
                          desktops={allDesktops}
                          onDraftChanged={onDraftChanged}
                        />
                      )}
                    {m.content && !m.isStreaming && <CorrectionAction />}
                    {m.error && (
                      <div className="text-xs text-red-600">
                        {m.error}
                        {/Token 预算耗尽/.test(m.error) && (
                          <p>本轮累计用量已达上限。请展开路由与工具核对读取进度，再限定一条产线或一个组件重试。</p>
                        )}
                      </div>
                    )}
                    {m.taskId && m.taskState === 'failed' && activeDesktopSession && (
                      <button
                        type="button"
                        onClick={() => onRetryDesktopTask(activeDesktopSession, m)}
                        className="text-xs text-blue-700 font-medium hover:underline"
                      >
                        重试
                      </button>
                    )}
                    {m.artifacts?.map((a) => (
                      <ArtifactCard key={a.artifactId} artifact={a} />
                    ))}
                    {m.content && !m.isStreaming && (
                      <div className="flex items-center gap-2 pt-0.5">
                        <button
                          type="button"
                          onClick={() => void handleCopyMessage(m.id, m.content)}
                          title="复制回答内容"
                          className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-700 transition-colors"
                        >
                          {copiedMsgId === m.id ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-600" />
                              <span className="text-emerald-600">已复制</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>复制</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => onModeChange('expanded')}
          title="点击展开完整对话记录"
          className="w-full px-3.5 py-1.5 border-t border-slate-100 bg-slate-50/60 hover:bg-slate-100/70 flex items-center gap-2 text-left text-xs transition-colors"
        >
          <span
            className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-medium ${
              latestMessage?.role === 'user'
                ? 'bg-slate-200/80 text-slate-700'
                : latestMessage
                  ? 'bg-blue-50 text-blue-700'
                  : 'bg-slate-100 text-slate-500'
            }`}
          >
            {latestHistoryTag}
          </span>
          {chatBusy && <Loader2 className="w-3 h-3 animate-spin text-blue-600 shrink-0" />}
          <span className="min-w-0 flex-1 truncate text-slate-600">{latestHistoryText}</span>
          <ChevronUp className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        </button>
      )}

      {/* 底部输入区（展开态与收起正文态共用同一个精致输入框） */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSubmit();
        }}
        className={`shrink-0 px-3.5 pt-2 pb-2.5 ${isExpanded ? 'border-t border-slate-100' : 'border-t border-slate-100/80'}`}
      >
        <p role="status" className="text-xs text-slate-500">
          {desktop.id === HOME_ID ? '首页 · 个人组件' : '运行版 · ' + desktop.name + ' · 布局验证并固化后生效'}{' '}
          {layoutNotice}
        </p>
        {(attachedWorkbook || attachedDocs.length > 0) && (
          <div className="flex flex-wrap items-center gap-1.5 pb-2 text-[11px]">
            {attachedWorkbook && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-emerald-200 bg-emerald-50 text-emerald-800">
                <FileSpreadsheet className="w-3 h-3" />
                <span className="max-w-[160px] truncate">{attachedWorkbook.fileName}</span>
              </span>
            )}
            {attachedDocs.map((doc) => (
              <span
                key={doc.docId}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-slate-200 bg-slate-50 text-slate-700"
              >
                <FileText className="w-3 h-3 text-slate-400" />
                <span className="max-w-[140px] truncate">{doc.fileName}</span>
                {activeDesktopSession && (
                  <button
                    type="button"
                    onClick={() => onRemoveDocument(activeDesktopSession.id, doc.docId)}
                    className="text-slate-400 hover:text-slate-700"
                    title="移除参考文档"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </span>
            ))}
          </div>
        )}

        {quote && (
          <div
            data-testid="desktop-quote-card"
            className="mb-2 flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50/70 px-2.5 py-1.5 text-[12px] text-slate-700"
          >
            <div className="min-w-0 flex-1">
              <div className="font-medium text-blue-700">
                引用 · {quote.kind === 'selection' ? '划选文字' : `组件「${quote.label}」`}
              </div>
              <div className="line-clamp-2 whitespace-pre-line break-words text-slate-600" title={quote.text}>
                {quote.text}
              </div>
              {quote.truncated && (
                <div className="mt-0.5 text-[11px] text-amber-700">
                  原文共 {quote.originalLength} 字，只带入前 {QUOTE_MAX_CHARS} 字
                </div>
              )}
            </div>
            <button
              type="button"
              aria-label="移除引用"
              title="移除引用"
              onClick={onClearQuote}
              className="shrink-0 text-slate-400 hover:text-slate-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <textarea
          ref={textareaRef}
          rows={1}
          value={composerInput}
          onChange={(e) => setComposerInput(e.target.value)}
          onKeyDown={(e) => {
            if (isSubmitEnter(e)) {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          placeholder={quote ? '针对引用的内容提问…' : '询问当前数据、生成表格，或输入“放大组件名”…'}
          className="w-full bg-transparent text-[13px] leading-relaxed text-slate-900 placeholder:text-slate-400 focus:outline-none resize-none"
        />

        <div className="flex items-center justify-between pt-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={uploading || chatBusy}
              onClick={() => fileInputRef.current?.click()}
              title="上传文档或 Excel 到当前桌面会话"
              aria-label="上传文档或 Excel"
              className="w-8 h-8 rounded-full text-slate-600 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-40 inline-flex items-center justify-center transition-colors"
            >
              {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
            </button>
          </div>

          <div className="relative flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setSessionMenuOpen(false);
                setHandleMenuOpen(false);
                setContextMenuOpen((v) => !v);
              }}
              title="桌面上下文与设计入口"
              aria-label="桌面上下文与设计入口"
              className={`w-8 h-8 rounded-full inline-flex items-center justify-center transition-colors ${
                contextMenuOpen
                  ? 'bg-slate-100 text-slate-900'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <SlidersHorizontal className="w-4 h-4" />
            </button>

            {contextMenuOpen && (
              <div className="absolute right-0 bottom-full mb-2 w-64 rounded-xl border border-slate-200 bg-white shadow-lg p-3 z-40 text-xs space-y-2.5">
                <div className="space-y-1">
                  <div className="font-semibold text-slate-800">{desktop.name}</div>
                  <div className="text-[11px] text-slate-500">
                    {DESKTOP_CATEGORY_LABELS[desktop.category]}
                    {boundWorlds.length > 0 ? ` · 绑定世界: ${boundWorlds.join(', ')}` : ''}
                  </div>
                </div>
                <div className="border-t border-slate-100 pt-2 space-y-1">
                  <button
                    type="button"
                    onClick={() => {
                      setContextMenuOpen(false);
                      onStartDesignSession(desktop);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100 font-medium inline-flex items-center gap-1.5 transition-colors"
                  >
                    <Paintbrush className="w-3.5 h-3.5" />
                    <span>改界面：进入 G-UI 设计会话</span>
                  </button>
                </div>
              </div>
            )}

            {chatBusy && activeDesktopSession ? (
              <button
                type="button"
                onClick={() => onStopDesktopChat(activeDesktopSession)}
                title="停止生成"
                aria-label="停止生成"
                className="w-8 h-8 rounded-full bg-slate-900 text-white hover:bg-slate-800 inline-flex items-center justify-center transition-colors shrink-0"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!composerInput.trim()}
                title="发送 (Enter)"
                aria-label="发送"
                className={`w-8 h-8 rounded-full inline-flex items-center justify-center transition-colors shrink-0 ${
                  composerInput.trim()
                    ? 'bg-blue-600 text-white hover:bg-blue-700 shadow-xs'
                    : 'bg-blue-200/80 text-white cursor-not-allowed'
                }`}
              >
                <ArrowUp className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
