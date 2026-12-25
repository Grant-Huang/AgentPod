/**
 * 分析建议列表，设计会话首屏、工作桌面首页和资产中心共用。只展示服务端已用真实数据核验过的结论：
 * 能直接点开的、需要先由用户给信息的（每一项都带填写示例），以及现在还做不了的原因。
 */
import { useState } from 'react';
import type { SuggestionsState } from '../app/useDesktopSuggestions';
import { pickSuggestions, TOPIC_GROUPS, type DesktopSuggestion, type SuggestionInput } from '../shared/desktopSuggestions';

export interface SuggestionPick {
  id: string;
  inputs: Record<string, string>;
  unlocks: string[];
}

interface Props {
  data: SuggestionsState;
  disabled?: boolean;
  /** 按文字、业务域筛选（资产中心） */
  text?: string;
  domain?: string;
  /** 最多先列几条（工作桌面首页） */
  limit?: number;
  onStart: (text: string, pick: SuggestionPick) => void;
  /** 让设计模型帮忙挑；只有设计会话里有输入框可用 */
  onAsk?: (prompt: string) => void;
}

function InputRow({ input, value, onChange }: { input: SuggestionInput; value: string; onChange: (v: string) => void }) {
  const id = `suggestion-${input.name}`;
  return (
    <div className="space-y-0.5">
      <label htmlFor={id} className="block text-slate-700">{input.label}</label>
      <input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        list={input.options ? `${id}-options` : undefined}
        inputMode={input.kind === 'number' ? 'decimal' : undefined}
        placeholder={`例如 ${input.example}`}
        className="w-full rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-400 focus:outline-none"
      />
      {input.options && (
        <>
          <datalist id={`${id}-options`}>{input.options.map((o) => <option key={o} value={o} />)}</datalist>
          <div className="text-slate-500">来源里可选：{input.options.slice(0, 5).join('、')}{input.options.length > 5 ? ' 等' : ''}</div>
        </>
      )}
      {input.kind === 'list' && <div className="text-slate-500">多个用顿号隔开。</div>}
    </div>
  );
}

function StartForm({ item, disabled, onStart, onClose }: { item: DesktopSuggestion; disabled: boolean; onStart: Props['onStart']; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const set = (name: string) => (v: string) => setValues((prev) => ({ ...prev, [name]: v }));
  const filled = (inputs: SuggestionInput[]) => inputs.filter((i) => values[i.name]?.trim()).length;
  const required = item.required ?? [];
  const unlocks = item.unlocks ?? [];
  // 一组信息只填一半算不出结果：提示补齐，不悄悄丢掉
  const half = unlocks.find((u) => filled(u.inputs) > 0 && filled(u.inputs) < u.inputs.length);
  const ready = filled(required) === required.length && !half;
  const submit = () => {
    const chosen = unlocks.filter((u) => filled(u.inputs) === u.inputs.length);
    const used = [...required, ...chosen.flatMap((u) => u.inputs)];
    const facts = used.map((i) => `${i.label}：${values[i.name].trim()}`);
    onStart([`${item.label}（${item.goal}）`, ...facts].join('\n'), {
      id: item.id, inputs: Object.fromEntries(used.map((i) => [i.name, values[i.name].trim()])), unlocks: chosen.map((u) => u.id),
    });
  };
  return (
    <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-3 space-y-3 text-[11px]" data-testid="suggestion-form">
      <div>
        <div className="text-xs font-semibold text-slate-900">{item.label}</div>
        <div className="text-slate-600">{item.goal}</div>
      </div>
      {required.length > 0 && (
        <div className="space-y-2">
          <div className="font-medium text-slate-700">先告诉我</div>
          {required.map((i) => <InputRow key={i.name} input={i} value={values[i.name] ?? ''} onChange={set(i.name)} />)}
          {item.note && <div className="text-slate-500">{item.note}</div>}
          {item.status === 'needs_input' && <div className="text-slate-500">示例只说明填写格式，请填你们系统里的编号；填好后会先试读再给结果。</div>}
        </div>
      )}
      {unlocks.map((u) => (
        <div key={u.id} className="space-y-2">
          <div className="font-medium text-slate-700">如果你能提供{u.provide}，我还能{u.gain}（可不填）</div>
          {u.inputs.map((i) => <InputRow key={i.name} input={i} value={values[i.name] ?? ''} onChange={set(i.name)} />)}
        </div>
      ))}
      {half && <div className="text-amber-700">{half.inputs.map((i) => i.label).join('和')}要一起填，或都留空。</div>}
      <div className="flex gap-2">
        <button type="button" disabled={disabled || !ready} onClick={submit}
          className="h-7 px-3 rounded-md bg-blue-600 text-white font-medium hover:bg-blue-700 disabled:opacity-40">试读并给出方案</button>
        <button type="button" onClick={onClose} className="h-7 px-2 text-slate-600 hover:text-slate-900">返回</button>
      </div>
    </div>
  );
}

export function DesktopSuggestionPicker({ data, disabled = false, text, domain, limit, onStart, onAsk }: Props) {
  const [openId, setOpenId] = useState<string | null>(null);

  if (data === 'loading') return <p className="text-[11px] text-slate-500">正在用真实数据核对能做哪些分析…</p>;
  if (data === 'failed') return <p className="text-[11px] text-slate-500">暂时没能核对可做的分析，你可以直接说需求。</p>;

  const { usable, proposals, total, blocked } = pickSuggestions(data, { text, domain, limit });
  const multiSource = new Set(data.ready.map((s) => s.worldId)).size > 1;
  const open = usable.find((s) => s.id === openId);
  const pick = (s: DesktopSuggestion) => {
    if (s.required?.length || s.unlocks?.length) setOpenId(s.id);
    else onStart(`${s.label}（${s.goal}）`, { id: s.id, inputs: {}, unlocks: [] });
  };
  if (open) return <div className="max-w-xl text-left"><StartForm key={open.id} item={open} disabled={disabled} onStart={onStart} onClose={() => setOpenId(null)} /></div>;
  return (
    <div className="space-y-2 text-left" data-testid="design-suggestions">
      {usable.length > 0 && (
        <div className="text-[11px] text-slate-500">
          {usable.some((s) => s.status === 'verified') ? '按已接入的数据试读过，可以分析：' : '补充信息后可以核对这些分析：'}
          {usable.length + proposals.length < total ? `（共 ${total} 项，先列 ${usable.length + proposals.length} 项）` : ''}
        </div>
      )}
      {TOPIC_GROUPS.map((group) => {
        const items = usable.filter((s) => s.group === group);
        return items.length ? (
          <div key={group} className="flex items-start gap-2 text-[11px]">
            <span className="w-8 shrink-0 py-1 text-slate-500">{group}</span>
            <div className="flex flex-wrap gap-1.5">
              {items.map((s) => (
                <button key={s.id} type="button" disabled={disabled} title={s.goal} onClick={() => pick(s)}
                  className="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-slate-700 hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 transition-colors disabled:opacity-50">
                  {s.label}{multiSource ? ` · ${s.worldLabel}` : ''}
                  {s.required ? <span className="text-slate-500">（先问你 {s.required.length} 项{s.status === 'needs_input' ? '，填后才能核对' : ''}）</span> : s.unlocks ? <span className="text-slate-500">（可补充信息）</span> : null}
                </button>
              ))}
            </div>
          </div>
        ) : null;
      })}
      {proposals.length > 0 && (
        <div className="flex items-start gap-2 text-[11px]" data-testid="ai-proposals">
          <span className="w-8 shrink-0 py-1 text-slate-500">AI</span>
          <div className="space-y-1">
            <div className="flex flex-wrap gap-1.5">
              {proposals.map((p) => (
                <button key={p.id} type="button" disabled={disabled} title={p.goal}
                  onClick={() => onStart(`${p.label}（${p.goal}）`, { id: p.id, inputs: {}, unlocks: [] })}
                  className="px-2.5 py-1 rounded-md border border-dashed border-slate-300 bg-white text-slate-700 hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 transition-colors disabled:opacity-50">
                  {p.label}{multiSource ? ` · ${p.worldLabel}` : ''}
                </button>
              ))}
            </div>
            <div className="text-slate-500">AI 提议，数据已试读通过，指标口径请自行核对。</div>
          </div>
        </div>
      )}
      {onAsk && (
        <button type="button" disabled={disabled} className="text-[11px] text-blue-700 hover:underline"
          onClick={() => onAsk('根据已接入的能力，告诉我能做哪些分析、各自帮谁做什么决定，并推荐一个先做。等我确认再生成。')}>
          帮我挑一个
        </button>
      )}
      {/* 只列几条的入口（首页）不展开缺项，完整清单在资产中心 */}
      {limit === undefined && blocked.length > 0 && (
        <details className="text-[11px] text-slate-500">
          <summary className="cursor-pointer">现在还做不了的 {blocked.length} 项</summary>
          <ul className="mt-1 space-y-0.5 pl-4">
            {blocked.map((b) => <li key={b.id}>{b.group} · {b.label}：{b.reason}</li>)}
          </ul>
        </details>
      )}
    </div>
  );
}
