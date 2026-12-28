/**
 * 回答下方的轻量操作区：
 *  - 大脑图标：只有本条回答识别出值得记的内容时才出现，点击逐条预览并确认；
 *  - 灯泡图标：鼠标移上去后推荐追问向右横向展开，放不下时换行。
 */
import { useEffect, useRef, useState } from 'react';
import { Brain, Lightbulb, Loader2 } from 'lucide-react';
import { cognitionKinds } from '../shared/types';
import type { ChatMessage, MemoryCandidate, MemoryDecision, MemoryReview } from '../shared/types';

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

const sections = { memory: '业务记忆', soul: '人设与准则', taste: '输出品味', glossary: '会议词典' };

type Selection = { review: MemoryReview; mode?: MemoryDecision['mode'] };
type Request = import('./useReplyMemory').ReviewRequest;

function MemoryBrain({ candidates, disabled, onSave }: {
  candidates: MemoryCandidate[];
  disabled: boolean;
  onSave: (request: Request) => Promise<MemoryReview>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState<Map<number, Selection>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function change(index: number, value?: Selection) {
    setSelected(previous => {
      const next = new Map(previous);
      if (value) next.set(index, value);
      else next.delete(index);
      return next;
    });
  }

  async function run(request: Request) {
    setBusy(true);
    if (request.kind === 'preview') change(request.index, { review: {} });
    setError('');
    try {
      const review = await onSave(request);
      if (request.kind === 'confirm') {
        dialog.current?.close();
        setSelected(new Map());
      } else {
        change(request.index, { review, mode: review.merged ? 'merge' : review.existing ? undefined : 'create' });
      }
    } catch (err) {
      if (request.kind === 'confirm') setSelected(new Map());
      else if (request.kind === 'preview') change(request.index);
      setError(err instanceof Error ? err.message : '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  const decisions = [...selected].flatMap(([index, { mode, review }]) =>
    mode ? [{ index, decision: { ...review, mode } }] : []);
  const choice = 'rounded-lg border px-3 py-2 hover:bg-teal-50 aria-pressed:border-teal-600 aria-pressed:bg-teal-50';
  return (
    <div className="shrink-0">
      <button type="button" disabled={disabled} aria-label={`查看 ${candidates.length} 条认知候选`}
        title="查看认知提炼建议" onClick={() => {
          setSelected(new Map());
          setError('');
          dialog.current?.showModal();
        }}
        className="inline-flex h-7 items-center gap-1 rounded-md border border-teal-200 bg-teal-50 px-2 text-xs text-teal-700 hover:border-teal-400">
        <Brain size={15} />{candidates.length}
      </button>
      <dialog ref={dialog} aria-label="认知提炼" onCancel={e => { if (busy) e.preventDefault(); }}
        className="fixed inset-0 m-auto max-h-[85dvh] w-[min(92vw,32rem)] overflow-auto rounded-2xl bg-white p-5 text-left text-sm leading-relaxed whitespace-normal text-slate-800 shadow-xl backdrop:bg-slate-950/30">
        <h3 className="font-semibold">认知提炼{candidates.length > 1 && ' · 可多选'}</h3>
        <p className="mb-3 text-xs text-slate-500">确认后仅处理勾选项，未勾选的建议将自动忽略。取消会保留所有建议。</p>
        <fieldset disabled={busy || disabled} className="grid min-w-0 gap-3 break-words">
          {candidates.map((c, i) => {
            const [section, label] = cognitionKinds[c.category];
            const { review, mode } = selected.get(i) ?? {};
            return (
              <div key={i} className={`rounded-xl border p-3 ${review ? 'border-teal-600' : 'border-slate-200'}`}>
                <label className="flex cursor-pointer items-start gap-2">
                  <input type="checkbox" checked={!!review} className="mt-1 accent-teal-700"
                    onChange={e => e.target.checked ? run({ kind: 'preview', index: i }) : change(i)} />
                  <span className="min-w-0">
                    <span className="block text-xs text-teal-700">{sections[section]} · {label} · {c.scopeRef || '全局'}</span>
                    <strong>{c.key}</strong>：{section === 'glossary' && '别名 '}{c.content}
                    <span className="mt-1 block text-xs leading-relaxed text-slate-600">预期改变：{c.impact}</span>
                  </span>
                </label>
                {review && <p className="mt-2 text-xs text-slate-600">
                  {section === 'soul' ? '提交提案后，须在「人设与准则」审批才生效。'
                    : section === 'glossary' ? (review.glossaryStatus === 'confirmed'
                      ? '更新已确认词条，影响后续转写标注。' : '存入待确认区，另行确认后才会标注转写。')
                    : section === 'taste' ? '保存为后续生成与审核使用的输出规范。'
                    : c.scopeRef ? '在指定工作簿中优先参考。' : '可跨会话参考。'}
                </p>}
                {review?.existing && <div className="mt-2 grid gap-2">
                  <p className="rounded-lg bg-slate-100 p-2">已有相似内容「{review.existing.key}」<br />{review.existing.content}</p>
                  {review.conflict && <p className="text-amber-800">新旧说法可能冲突，请核对数字、条件和例外。</p>}
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={choice} aria-pressed={mode === 'merge'} onClick={() => run({ kind: 'merge', index: i })}>{section === 'glossary' ? '自动合并别名' : 'Agent 自动合并'}</button>
                    <button type="button" className={choice} aria-pressed={mode === 'replace'} onClick={() => change(i, { review, mode: 'replace' })}>替代原内容</button>
                  </div>
                  {mode && <p className="rounded-lg bg-teal-50 p-2">{mode === 'merge' ? '合并后' : '替代后'} · {c.key}<br />
                    {mode === 'merge' ? review.merged : c.content}</p>}
                </div>}
              </div>
            );
          })}
        </fieldset>
        {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}
        <div className="mt-4 flex items-center justify-end gap-3">
          {busy && <Loader2 className="animate-spin" size={16} />}
          <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>取消</button>
          <button type="button" disabled={disabled || busy || decisions.length !== selected.size}
            onClick={() => run({ kind: 'confirm', decisions })}
            className="rounded-lg bg-teal-700 px-4 py-2 text-white disabled:opacity-40">
            {selected.size ? `确认处理 ${selected.size} 条` : '确认并关闭'}
          </button>
        </div>
      </dialog>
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
  onSaveMemory?: import('./useReplyMemory').ReplyMemoryAction;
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
          onSave={request => onSaveMemory(message, request)}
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
