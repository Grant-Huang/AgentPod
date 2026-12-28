import { useState } from 'react';
import type { ReadingCell, ReadingProgress } from '../shared/types';

const states = {
  pending: ['未读', 'bg-slate-200'],
  checked: ['已读', 'bg-emerald-500'],
  reused: ['已复核复用', 'bg-teal-700'],
  focused: ['二次精读', 'bg-blue-500'],
  failed: ['未通过', 'bg-amber-500'],
} as const;

function counted(c: ReadingCell) {
  return c.state !== 'pending' && c.state !== 'failed';
}

function chapters(rows: ReadingCell[]) {
  const groups = new Map<string, ReadingCell[]>();
  for (const row of rows) {
    for (const title of new Set(row.headings ?? [])) {
      if (!groups.has(title)) groups.set(title, []);
      groups.get(title)!.push(row);
    }
  }
  return [...groups];
}

function describe(c: ReadingCell) {
  return [c.file, c.title, c.range, states[c.state][0]].join(' · ');
}

export function ReadingCoverage({ progress }: { progress: ReadingProgress }) {
  const [selected, select] = useState<number>();
  const { cells, checks } = progress;
  if (!cells.length) return null;
  const active = cells.find(c => c.id === selected) ?? cells.find(c => c.state === 'failed') ??
    cells.find(c => c.state === 'focused') ?? cells.find(c => c.state === 'pending') ?? cells[0];
  const read = cells.filter(counted).length;
  const files = new Map<string, ReadingCell[]>();
  for (const cell of cells) {
    if (!files.has(cell.file)) files.set(cell.file, []);
    files.get(cell.file)!.push(cell);
  }
  return (
    <details className="mb-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
      <summary className="cursor-pointer font-medium">
        章节阅读 · 已核对 {read}/{cells.length} 段 · {Math.floor(read * 100 / cells.length)}%
        {!!checks?.length && <span className="ml-2 text-amber-800">待核对 {checks.length} 项</span>}
      </summary>
      <div className="mt-3 flex flex-wrap gap-3">
        {Object.values(states).map(([name, color]) => <span key={name}>
          <span className={'mr-1 inline-block size-2 rounded-sm ' + color} />{name}
        </span>)}
      </div>
      <div className="my-3 max-h-56 overflow-auto" aria-label="章节覆盖热力图">
        {[...files].map(([file, rows]) => <div key={file} className="mb-2">
          <div className="mb-1 break-all">{file}</div>
          {chapters(rows).map(([title, sections]) => (
            <button key={title} type="button" className="flex w-full justify-between gap-3 py-1 text-left hover:underline"
              onClick={() => select((sections.find(c => !counted(c)) ?? sections[0]).id)}>
              <span className="break-all">{title}</span>
              <span className="shrink-0 tabular-nums">{sections.filter(counted).length}/{sections.length} 段</span>
            </button>
          ))}
          <div className="flex flex-wrap gap-1 p-1">
            {rows.map(c => <button type="button" key={c.id} title={describe(c)} aria-label={describe(c)}
              aria-pressed={active.id === c.id} onClick={() => select(c.id)}
              className={'h-5 w-6 rounded-sm ' + states[c.state][1] + (active.id === c.id ? ' ring-2 ring-slate-700 ring-offset-1' : '')} />)}
          </div>
        </div>)}
      </div>
      <div aria-live="polite" className="break-words rounded-md bg-slate-50 p-2 leading-relaxed">
        #{active.id} {describe(active)}
        {active.quote && <blockquote className="mt-1 border-l-2 border-slate-300 pl-2">{active.quote}</blockquote>}
      </div>
      {!!checks?.length && <ul className="mt-2 max-h-48 list-disc space-y-1 overflow-auto break-words pl-4">
        {checks.map((line, i) => <li key={i}>{line}</li>)}
      </ul>}
      <p className="mt-2 text-slate-500">覆盖按解析正文分段计算。选择色块查看章节和原文。核对提示仅供复查。</p>
    </details>
  );
}
