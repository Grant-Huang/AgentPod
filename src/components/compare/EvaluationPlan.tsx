import { useState } from 'react';
import {
  selectable,
  distribute,
  validateContract,
  type Planning,
  type Contract,
  type Preferences,
} from '../../shared/evaluation';
const storage = 'agentpod-evaluation-templates-v1';
function templates(): Record<string, Contract> {
  try {
    return Object.fromEntries(
      Object.entries(JSON.parse(localStorage.getItem(storage) || '{}')).map(([k, v]) => [
        k,
        validateContract(v),
      ]),
    );
  } catch {
    return {};
  }
}
export function PlanSettings({
  value = {},
  change,
}: {
  value?: Preferences;
  change: (v: Preferences) => void;
}) {
  const saved = templates();
  const mode = value.mode ?? 'auto';
  return (
    <div className="space-y-2">
      <label>
        方案来源{' '}
        <select
          className="rounded border p-1"
          value={mode}
          onChange={(e) =>
            change({
              ...value,
              mode: e.target.value as Preferences['mode'],
              template: undefined,
              automatic: false,
            })
          }
        >
          <option value="auto">并行自动推荐</option>
          <option value="manual">完成后手动制定</option>
          <option value="template" disabled={!Object.keys(saved).length}>
            固定模板
          </option>
          <option value="off">关闭评测</option>
        </select>
      </label>
      {mode === 'template' && (
        <>
          <select
            className="ml-2 rounded border p-1"
            value={
              Object.keys(saved).find((k) => JSON.stringify(saved[k]) === JSON.stringify(value.template)) ??
              ''
            }
            onChange={(e) => change({ ...value, template: saved[e.target.value], automatic: false })}
          >
            <option value="">请选择已保存的模板</option>
            {Object.keys(saved).map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
          {value.template && (
            <label className="block">
              <input
                type="checkbox"
                checked={!!value.automatic}
                onChange={(e) => change({ ...value, automatic: e.target.checked })}
              />{' '}
              预先确认此固定模板，双方结束后自动评测（同模型仍需确认）
            </label>
          )}
        </>
      )}
      {mode !== 'off' && mode !== 'template' && (
        <>
          <p>只将题目、提示差异、附件摘录与关注点交给规划模型，不提供参评成果。默认确认后才评分。</p>
          <div className="flex flex-wrap gap-2">
            {['准确可靠', '分析深度', '业务价值', '表达与设计', '自主执行', '资源效率', '个人品味'].map(
              (name) => {
                const chosen = value.priorities ?? [];
                return (
                  <button
                    type="button"
                    key={name}
                    aria-pressed={chosen.includes(name)}
                    className="rounded-full border px-3 py-1 aria-pressed:bg-violet-100 aria-pressed:border-violet-400"
                    onClick={() =>
                      change({
                        ...value,
                        priorities: chosen.includes(name)
                          ? chosen.filter((n) => n !== name)
                          : [...chosen, name],
                      })
                    }
                  >
                    {name}
                  </button>
                );
              },
            )}
          </div>
          <input
            className="w-full border rounded p-2"
            maxLength={800}
            value={value.focus ?? ''}
            onChange={(e) => change({ ...value, focus: e.target.value })}
            placeholder="关注方向或品味要求，例如侧重事实与团队启发性，降低排版权重"
          />
        </>
      )}
    </div>
  );
}
export function planError(c?: Contract) {
  try {
    validateContract(c);
    return '';
  } catch (e) {
    return (e as Error).message;
  }
}
export function EvaluationPlan({
  p,
  edit,
  replan,
  stop,
  finished,
  busy,
  embedded = false,
}: {
  p: Planning;
  edit: (next: Planning) => void;
  replan: () => void;
  stop: () => void;
  finished: boolean;
  busy: boolean;
  /** 嵌入评审卡片二级折叠区内时，省略外层卡片与重复折叠头 */
  embedded?: boolean;
}) {
  const [extra, setExtra] = useState('');
  const [name, setName] = useState('');
  const [notice, setNotice] = useState('');
  const draft = p.draft;
  const box = embedded
    ? 'text-xs text-slate-700 space-y-2'
    : 'rounded-xl border border-violet-200 bg-violet-50/30 p-4 text-xs text-slate-700 space-y-3';
  if (p.status === 'off') return null;
  if (p.status === 'pending')
    return (
      <div className={box} role="status">
        评测 Agent 正在根据题目和原始资料制定方案…{' '}
        <button type="button" className="text-violet-700 hover:underline" onClick={stop}>
          停止规划
        </button>
      </div>
    );
  if (!draft || p.status === 'paused')
    return (
      <div className={box}>
        评测已暂缓{' '}
        <button
          type="button"
          disabled={busy}
          className="text-violet-700 hover:underline"
          onClick={() => (draft ? edit({ ...p, status: 'ready' }) : replan())}
        >
          {draft ? '查看保留方案' : '制定评测方案'}
        </button>
      </div>
    );
  const { items } = draft;
  const update = (next: Contract) =>
    edit({ ...p, draft: next, preferences: { ...p.preferences, automatic: false } });
  const patch = (i: number, v: Partial<Contract['items'][number]>) =>
    update({ ...draft, items: items.map((r, j) => (i === j ? { ...r, ...v } : r)) });
  const error = planError(draft);
  const available = selectable.filter((m) => !items.some((r) => r.id === m.id));
  const x = ['X1', 'X2'].find((id) => !items.some((r) => r.id === id));
  const cost = (p.attempts ?? []).reduce((s, u) => s + u.totalTokens, 0);
  const body = (
    <fieldset disabled={busy} className={embedded ? 'space-y-3 pt-2' : 'space-y-3'}>
        <label className="block font-medium">
          评测目标与补充要求
          <textarea
            className="block w-full mt-1 bg-white p-2 border rounded"
            rows={2}
            maxLength={500}
            value={draft.goal}
            onChange={(e) => update({ ...draft, goal: e.target.value })}
          />
        </label>
        {!!p.preferences.priorities?.length && <p>评价方向 · {p.preferences.priorities.join('、')}</p>}
        {p.preferences.focus && <p>关注方向 · {p.preferences.focus}</p>}
        {p.fallback && (
          <p role="status" className="text-amber-800">
            {p.fallback}
          </p>
        )}
        <p>按 1–5 分评价。缺少证据的项目不计分，视觉效果需另行验证。时间、Token 和工具调用单列。</p>
        {items.map((r, i) => (
          <div key={r.id} className="bg-white border border-slate-200 rounded-lg p-2">
            <div className="flex flex-wrap gap-2 items-center">
              <details className="flex-1 min-w-40">
                <summary className="cursor-pointer">
                  {r.id} · {r.label} {r.id.startsWith('X') && '（临时）'}
                </summary>
                <p className="my-2 text-slate-500">{r.why}</p>
                <textarea
                  aria-label={r.label + '验收细则'}
                  className="border w-full rounded p-2"
                  rows={3}
                  maxLength={500}
                  value={r.rule}
                  onChange={(e) => patch(i, { rule: e.target.value })}
                />
              </details>
              <input
                type="number"
                min="1"
                max="100"
                className="w-16 border rounded p-1"
                aria-label={r.label + '权重'}
                value={r.weight || ''}
                disabled={r.locked}
                onChange={(e) => patch(i, { weight: Number(e.target.value) })}
              />
              %
              <label>
                <input
                  type="checkbox"
                  checked={!!r.locked}
                  onChange={(e) => patch(i, { locked: e.target.checked })}
                />{' '}
                固定
              </label>
              <button
                disabled={r.locked}
                onClick={() => update({ ...draft, items: items.filter((v) => v !== r) })}
              >
                移除
              </button>
            </div>
          </div>
        ))}
        <div className="flex flex-wrap gap-3 items-center">
          <select
            disabled={items.length >= 12}
            className="border p-1 rounded"
            value=""
            onChange={(e) => {
              const m = available.find((v) => v.id === e.target.value);
              if (m)
                update({
                  ...draft,
                  items: [
                    ...items,
                    { id: m.id, label: m.label, weight: 5, rule: m.method, why: '用户指定 · ' + m.group },
                  ],
                });
            }}
          >
            <option value="">＋ 添加指标</option>
            {available.map((m) => (
              <option key={m.id} value={m.id}>
                {m.group} · {m.label}
              </option>
            ))}
          </select>
          {x && items.length < 12 && (
            <>
              <input
                maxLength={40}
                className="rounded border p-1"
                placeholder="临时指标名"
                value={extra}
                onChange={(e) => setExtra(e.target.value)}
              />
              <button
                disabled={!extra.trim()}
                onClick={() => {
                  update({
                    ...draft,
                    items: [
                      ...items,
                      { id: x, label: extra, weight: 5, rule: '', why: '用户补充，请填写验收细则' },
                    ],
                  });
                  setExtra('');
                }}
              >
                新增临时项
              </button>
            </>
          )}
          <button onClick={() => update({ ...draft, items: distribute(items) })}>均分未固定权重</button>
          <strong>合计 {items.reduce((s, r) => s + r.weight, 0)}%</strong>
        </div>
        {error && <p className="text-rose-700">{error}</p>}
        <div className="flex gap-3 flex-wrap text-violet-800">
          <button onClick={() => p.original && update(p.original)}>恢复推荐</button>
          <button onClick={replan}>重新制定</button>
          <button
            onClick={() =>
              edit({ ...p, status: 'paused', preferences: { ...p.preferences, automatic: false } })
            }
          >
            暂不评测
          </button>
          <input
            value={name}
            className="border rounded px-2"
            placeholder="模板名称"
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
          />
          <button
            disabled={!!error || !name.trim()}
            onClick={() => {
              try {
                const saved = templates();
                if (Object.hasOwn(saved, name.trim())) return setNotice('名称已存在，请换一个名称');
                localStorage.setItem(
                  storage,
                  JSON.stringify({ ...saved, [name.trim()]: validateContract(draft) }),
                );
                setNotice('已保存到本浏览器');
              } catch {
                setNotice('保存失败，请检查浏览器存储');
              }
            }}
          >
            保存模板
          </button>
          {notice}
        </div>
        {!!p.history?.length && (
          <details>
            <summary>历次推荐（{p.history.length}）</summary>
            {p.history.map((c, i) => (
              <button key={i} className="block" onClick={() => update(c)}>
                使用第 {i + 1} 版 · {c.goal}
              </button>
            ))}
          </details>
        )}
      </fieldset>
  );
  if (embedded) return body;
  return (
    <details key={String(finished)} open={finished} className={box}>
      <summary className="cursor-pointer font-semibold text-violet-900">
        推荐评测方案 · {items.length} 项 · {finished ? '请核对后确认' : '等待两侧完成，可提前调整'}{' '}
        {cost > 0 && ' · 规划 ' + cost + ' Token'}
      </summary>
      {body}
    </details>
  );
}
