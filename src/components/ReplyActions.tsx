/**
 * 回答下方的轻量操作区：
 *  - 大脑图标：只有本条回答识别出值得记的内容时才出现，悬停显示要记什么，点击保存；
 *  - 灯泡图标：鼠标移上去后推荐追问向右横向展开，放不下时换行。
 */
import { useEffect, useRef, useState } from 'react';
import { Brain, Lightbulb, Loader2 } from 'lucide-react';
import type { ChatMessage, MemoryCandidate } from '../shared/types';

/** 鼠标离开后延迟收起，避免划过按钮间隙时闪烁 */
const CLOSE_DELAY_MS = 220;

function SuggestionStrip({
  suggestions,
  disabled,
  onSelect,
}: {
  suggestions: string[];
  disabled: boolean;
  onSelect: (suggestion: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<number | undefined>(undefined);
  const wrapRef = useRef<HTMLDivElement>(null);

  // 展开后可能多出几行，最后一条回答时会被底部输入框挡住：需要时向上滚到能看全
  useEffect(() => {
    if (open) wrapRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [open]);

  const cancelClose = () => window.clearTimeout(closeTimer.current);
  const openNow = () => {
    cancelClose();
    setOpen(true);
  };
  const closeSoon = () => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
  };
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  return (
    <div
      ref={wrapRef}
      className="flex min-w-0 flex-1 items-start gap-2"
      // 触屏没有悬停：只认鼠标指针，触屏走下面的点击开合
      onPointerLeave={(e) => e.pointerType === 'mouse' && closeSoon()}
      onPointerEnter={(e) => e.pointerType === 'mouse' && cancelClose()}
      onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
    >
      <button
        type="button"
        aria-label="推荐追问建议"
        aria-expanded={open}
        onPointerEnter={(e) => e.pointerType === 'mouse' && openNow()}
        onClick={() => {
          cancelClose();
          setOpen((v) => !v);
        }}
        className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border transition-colors ${
          open
            ? 'border-blue-300 bg-blue-50/70 text-blue-700'
            : 'border-slate-200 bg-white text-slate-500 hover:text-slate-900 hover:bg-slate-50'
        }`}
      >
        <Lightbulb className="w-3.5 h-3.5" strokeWidth={1.5} />
      </button>
      {open && (
        <div className="suggestion-strip-enter flex min-w-0 flex-1 flex-wrap items-start gap-1.5">
          {suggestions.map((sug, idx) => (
            <button
              key={idx}
              type="button"
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                onSelect(sug);
              }}
              className="min-h-7 max-w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-left text-xs leading-relaxed text-slate-700 hover:border-blue-300 hover:bg-blue-50/70 hover:text-slate-900 transition-colors disabled:opacity-50"
            >
              {sug}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function MemoryBrain({
  candidates,
  disabled,
  onSave,
}: {
  candidates: MemoryCandidate[];
  disabled: boolean;
  onSave: () => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      await onSave();
    } catch (err) {
      setError(err instanceof Error ? err.message : '记忆保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="group relative shrink-0">
      <button
        type="button"
        aria-label={`提炼记忆：${candidates.map((c) => c.content).join('；')}`}
        disabled={disabled || saving}
        onClick={save}
        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-teal-200 bg-teal-50/60 text-teal-700 hover:border-teal-300 hover:bg-teal-50 transition-colors disabled:opacity-50"
      >
        {saving ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
        ) : (
          <Brain className="w-3.5 h-3.5" strokeWidth={1.5} />
        )}
      </button>
      <div
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-0 z-30 mb-1.5 hidden w-max max-w-[min(340px,78vw)] rounded-lg border border-slate-200 bg-white p-2.5 text-xs shadow-lg group-hover:block group-focus-within:block"
      >
        <div className="font-medium text-teal-800">提炼记忆（点击保存）</div>
        <ul className="mt-1 space-y-1 text-slate-600">
          {candidates.map((c, idx) => (
            <li key={idx} className="line-clamp-2 leading-relaxed">
              <span className="text-slate-900">{c.key}</span>：{c.content}
            </li>
          ))}
        </ul>
        {error && <div className="mt-1 text-red-700">{error}</div>}
      </div>
    </div>
  );
}

export function ReplyActions({
  message,
  disabled,
  onSelectSuggestion,
  onSaveMemory,
  onOpenMemoryCenter,
}: {
  message: ChatMessage;
  disabled: boolean;
  onSelectSuggestion: (suggestion: string) => void;
  onSaveMemory?: (message: ChatMessage) => Promise<void>;
  onOpenMemoryCenter: () => void;
}) {
  const suggestions = message.suggestions || [];
  const candidates = onSaveMemory ? message.memoryCandidates || [] : [];
  if (suggestions.length === 0 && candidates.length === 0 && !message.memorySaveNote) return null;

  return (
    <div className="mt-3 flex items-start gap-2">
      {onSaveMemory && candidates.length > 0 && (
        <MemoryBrain
          candidates={candidates}
          disabled={disabled}
          onSave={() => onSaveMemory(message)}
        />
      )}
      {message.memorySaveNote && (
        <button
          type="button"
          onClick={onOpenMemoryCenter}
          className="h-7 shrink-0 text-xs text-teal-700 hover:underline"
        >
          {message.memorySaveNote}
        </button>
      )}
      {suggestions.length > 0 && (
        <SuggestionStrip
          suggestions={suggestions}
          disabled={disabled}
          onSelect={onSelectSuggestion}
        />
      )}
    </div>
  );
}
