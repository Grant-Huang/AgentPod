import { useEffect, useRef, useState } from 'react';
import type { CognitionSnapshotView } from '../shared/types';
import { detailLevels, writingQuestions as questions, type StoredWritingStyle, type WritingInput } from '../shared/writingCalibration';

const button =
  'rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50';
const primary =
  'rounded-md bg-blue-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50';
const box = 'rounded-lg border border-slate-200 bg-white p-4 space-y-3 text-xs text-slate-700';
const total = questions.length;

function Sample({ text }: { text: string }) {
  return (
    <span className="grid gap-2.5 sm:gap-3 whitespace-pre-line text-sm leading-[1.75]">
      {text.split('\n\n').map((p, i) => (
        <span key={i}>{p.split('**').map((part, j) => (j % 2 ? <b key={j}>{part}</b> : part))}</span>
      ))}
    </span>
  );
}

function emptyDraft(): WritingInput {
  return {
    answers: Array(total).fill(-1),
    reversed: questions.map(() => Math.random() < 0.5),
    detail: detailLevels[0],
    words: [],
    patterns: [],
  };
}

export function WritingCalibrationPanel({
  saved,
  refresh,
  busy,
}: {
  busy: boolean;
  saved?: StoredWritingStyle;
  refresh: (snapshot?: CognitionSnapshotView) => Promise<void>;
}) {
  const [mode, setMode] = useState<'view' | 'quiz' | 'single' | 'settings'>('view');
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState(emptyDraft);
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const timer = useRef<number | undefined>(undefined);
  const top = useRef<HTMLDivElement>(null);
  const result = saved?.result;
  const revision = useRef<string | null>(null);
  const [limit, setLimit] = useState<number>(0);
  function beginEdit() {
    revision.current = saved?.revision ?? null;
    setLimit(saved?.maxAnchors ?? 0);
    setError('');
  }
  const q = questions[step];
  const last = step === total - 1;
  const single = mode === 'single';

  useEffect(() => () => window.clearTimeout(timer.current), []);
  function move(index: number) {
    window.clearTimeout(timer.current);
    setStep(index);
    setError('');
    if ((top.current?.getBoundingClientRect().top ?? 0) < 80) top.current?.scrollIntoView({ block: 'start' });
  }
  function start(index?: number) {
    beginEdit();
    const base = result?.input;
    const fresh = emptyDraft();
    setDraft(
      index !== undefined && base
        ? base
        : {
            ...fresh,
            detail: base?.detail ?? fresh.detail,
            words: base?.words ?? [],
            patterns: base?.patterns ?? [],
          },
    );
    setMode(index === undefined ? 'quiz' : 'single');
    move(index ?? 0);
  }
  function choose(value: number) {
    window.clearTimeout(timer.current);
    setDraft({ ...draft, answers: draft.answers.map((v, i) => (i === step ? value : v)) });
    if (!last && !single) timer.current = window.setTimeout(() => move(step + 1), 1000);
  }
  function cancel() {
    window.clearTimeout(timer.current);
    setError('');
    setMode('view');
  }
  async function submit(action: 'save' | 'enable' | 'disable' | 'delete' = 'save') {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const response = await fetch('/api/cognition/writing-style', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, expectedRevision: action === 'save' ? revision.current : saved?.revision,
          ...(action === 'save' ? { input: draft, maxAnchors: limit } : {}) }),
      });
      const data = await response.json();
      if (!response.ok || !data.snapshot) throw new Error(data.error || '写作偏好保存失败');
      await refresh(data.snapshot);
      setExpanded(true);
      setCopyStatus('');
      setMode('view');
      move(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : '写作偏好保存失败，请重试。');
    } finally {
      setSaving(false);
    }
  }
  const message = error && (
    <p role="alert" className="text-red-600">
      {error}
    </p>
  );
  const action = (
    <button
      type="button"
      className={primary}
      disabled={saving || draft.answers.some((v) => v < 0)}
      onClick={() => submit()}
    >
      {saving ? '保存中…' : mode === 'quiz' ? '提交' : '保存并启用'}
    </button>
  );

  if (single || mode === 'quiz')
    return (
      <div ref={top} className={box}>
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-sm font-semibold text-slate-900">写作偏好校准 · {q.name}对比</h4>
          <span>
            {step + 1}/{total}
          </span>
        </div>
        <div className="flex gap-1">
          {questions.map((item, i) => (
            <span
              key={item.axis}
              className={
                'h-1 flex-1 rounded ' +
                (i === step ? 'bg-blue-400' : draft.answers[i] >= 0 ? 'bg-blue-600' : 'bg-slate-200')
              }
            />
          ))}
        </div>
        <h5 aria-live="polite" className="text-base font-semibold text-slate-900">
          {q.genre}：{q.title}
        </h5>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {(draft.reversed[step] ? [1, 0] : [0, 1]).map((value, pos) => {
            const option = q.options[value];
            const active = draft.answers[step] === value;
            return (
              <button
                key={q.axis + pos}
                type="button"
                disabled={saving}
                aria-pressed={active}
                onClick={() => choose(value)}
                className={
                  'flex flex-col items-stretch rounded-md border p-3 text-left hover:border-blue-400 ' +
                  (active ? 'bg-blue-100 border-blue-600 ring-1 ring-blue-600' : 'bg-white border-slate-200')
                }
              >
                <span
                  className={
                    'flex items-center gap-2 mb-2.5 font-semibold text-sm ' +
                    (active ? 'text-blue-700' : 'text-slate-700')
                  }
                >
                  <span
                    className={
                      'rounded text-center w-6 leading-6 shrink-0 ' +
                      (active ? 'bg-blue-600 text-white' : 'bg-slate-100')
                    }
                  >
                    {'AB'[pos]}
                  </span>
                  {option.heading}
                  <span
                    className={
                      'ml-auto h-4 w-4 shrink-0 rounded-full bg-white ' +
                      (active ? 'border-[5px] border-blue-600' : 'border border-slate-400')
                    }
                  />
                </span>
                <Sample text={option.sample} />
              </button>
            );
          })}
        </div>
        {message}
        <div className="flex items-center gap-2">
          <button type="button" className="mr-auto text-slate-500" disabled={saving} onClick={cancel}>
            取消
          </button>
          {!single && (
            <button
              type="button"
              className={button}
              disabled={saving || !step}
              onClick={() => move(step - 1)}
            >
              上一题
            </button>
          )}
          {single || last ? (
            action
          ) : (
            <button
              type="button"
              className={primary}
              disabled={draft.answers[step] < 0}
              onClick={() => move(step + 1)}
            >
              下一题
            </button>
          )}
        </div>
      </div>
    );

  if (!result || !saved)
    return (
      <div ref={top} className={box}>
        <h4 className="text-sm font-semibold text-slate-900">写作偏好校准</h4>
        <p className="text-slate-500">从六组 A/B 样稿中选择偏好的写法，提交后自动保存并启用通用写作规范。</p>
        <button type="button" className={primary} onClick={() => start()}>
          开始校准
        </button>
      </div>
    );

  if (mode === 'settings')
    return (
      <div ref={top} className={box}>
        <h4 className="text-sm font-semibold">修改写作要求</h4>
        <label>
          参考样稿　
          <select className={button} disabled={saving} value={limit} onChange={e => setLimit(Number(e.target.value))}>
            <option value={0}>仅用指令</option><option value={1}>匹配至多一段</option><option value={2}>匹配至多两段</option>
          </select>
        </label>
        <label>
          默认详略　
          <select
            className={button}
            disabled={saving}
            value={draft.detail}
            onChange={(e) => setDraft({ ...draft, detail: e.target.value })}
          >
            {detailLevels.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          {(['words', 'patterns'] as const).map((k) => (
            <label key={k}>
              {k === 'words' ? '禁忌词' : '禁用句式'}
              <textarea
                className="mt-1 block w-full rounded-md border border-slate-300 p-2"
                rows={4}
                disabled={saving}
                placeholder="每行一项"
                value={draft[k].join('\n')}
                onChange={(e) => setDraft({ ...draft, [k]: e.target.value.split('\n') })}
              />
            </label>
          ))}
        </div>
        <p>共可填写 12 项，含分隔符不超过 120 字。留空可清除已有禁用项。</p>
        {message}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={saving} onClick={cancel} className={button}>
            取消
          </button>
          {action}
        </div>
      </div>
    );

  const { profile, anchors, style_guide } = result;
  return (
    <div ref={top} className={box}>
      <div className="flex items-center gap-2">
        <h4 className="text-sm font-semibold text-slate-900">通用写作偏好</h4>
        {message}
        <span className={saved.enabled ? 'text-blue-700' : 'text-slate-500'}>
          {saved.enabled ? '已生效' : '已停用'}
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        {Object.values(profile.dimensions).map((d) => (
          <span key={d.name} className="rounded bg-blue-50 px-2 py-1 text-blue-700">
            {d.label}
          </span>
        ))}
      </div>
      <p className="text-sm leading-relaxed">{profile.summary}</p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={button}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? '收起详情' : '查看与修改'}
        </button>
        <button type="button" className={button} onClick={() => start()}>
          重新校准
        </button>
        <button type="button" disabled={busy || saving} className={button} onClick={() => submit(saved.enabled ? 'disable' : 'enable')}>
          {saved.enabled ? '停用偏好' : '启用偏好'}
        </button>
        <button type="button" disabled={busy || saving} className={button} onClick={() => {
          if (window.confirm('删除六项偏好与所选样稿？其他写作规范将保留。')) void submit('delete');
        }}>
          删除偏好
        </button>
      </div>
      {expanded && (
        <>
          <p>避免　{profile.avoid.join('、')}</p>
          <p className="text-slate-500">每项偏好基于一次选择，置信度较低。{saved.maxAnchors ? `按任务匹配至多 ${saved.maxAnchors} 段样稿。` : "仅使用指令，样稿供回看。"}当前任务的明确要求优先。</p>
          <div className="grid sm:grid-cols-2 gap-x-6">
            {questions.map((question, i) => (
              <button
                type="button"
                className="flex justify-between border-b border-slate-100 py-2"
                key={question.axis}
                onClick={() => start(i)}
              >
                {question.name}
                <span className="text-blue-600">{profile.dimensions[question.axis].label} · 修改</span>
              </button>
            ))}
          </div>
          <p>
            默认详略　{result.input.detail}　
            <button
              className="text-blue-600"
              type="button"
              onClick={() => {
                beginEdit();
                setDraft(result.input);
                setMode('settings');
              }}
            >
              修改详略、样稿与禁用项
            </button>
          </p>
          <p>禁忌词　{profile.banned_words.join('、') || '未设置'}</p>
          <p>禁用句式　{profile.banned_patterns.join('、') || '未设置'}</p>
          <details>
            <summary className="cursor-pointer">写作指令 · Style Guide</summary>
            <textarea
              className="w-full h-64 border border-slate-200 rounded p-2 my-2"
              readOnly
              value={style_guide}
              aria-label="写作指令"
            />
            <button
              type="button"
              className={button}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(style_guide);
                  setCopyStatus('已复制');
                } catch {
                  setCopyStatus('请选中上方文字复制');
                }
              }}
            >
              复制指令
            </button>{' '}
            {copyStatus}
          </details>
          <details>
            <summary className="cursor-pointer">风格锚点 · 回看所选样稿</summary>
            {anchors.map((a) => (
              <details className="mt-3" key={a.id}>
                <summary className="cursor-pointer mb-2">
                  {a.task} · {a.displayed_as} {a.label}
                </summary>
                <Sample text={a.text} />
              </details>
            ))}
          </details>
          <details>
            <summary className="cursor-pointer">结构化画像 JSON</summary>
            <pre className="whitespace-pre-wrap break-all">{JSON.stringify(profile, null, 2)}</pre>
          </details>
          <button
            type="button"
            className={button}
            onClick={() => {
              const link = document.createElement('a');
              link.href = URL.createObjectURL(
                new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }),
              );
              link.download = 'writing-profile.json';
              link.click();
              setTimeout(() => URL.revokeObjectURL(link.href), 1000);
            }}
          >
            下载完整 JSON
          </button>
        </>
      )}
    </div>
  );
}
