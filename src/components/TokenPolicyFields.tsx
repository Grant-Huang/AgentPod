import { tokenPolicy, type TokenPolicy } from '../shared/tokenPolicy';

export function TokenPolicyFields({ value, change, automatic }: { automatic?: boolean; value?: TokenPolicy; change: (p?: TokenPolicy) => void }) {
  const p = tokenPolicy(value);
  return <div className="flex flex-wrap items-end gap-3 text-xs">
    <label>Native 预算
      <select className="block rounded border p-1" value={automatic && !value ? 'auto' : p.mode}
        onChange={e => change(e.target.value === 'auto' ? undefined : { ...p, mode: e.target.value === 'strict' ? 'strict' : 'elastic' })}>
        {automatic && <option value="auto">自动 · 按任务规模弹性调整</option>}
        <option value="elastic">弹性 · 优先完成</option><option value="strict">严格 · 固定上限</option>
      </select>
    </label>
    {(!automatic || value) && (['target', 'cap'] as const).map(k => k === 'cap' && p.mode === 'strict' ? null :
      <label key={k}>{k === 'cap' ? '安全上限' : p.mode === 'strict' ? '固定上限' : '初始目标'}（Token）
        <input type="number" className="block w-32 rounded border p-1" value={value?.[k] ?? p[k]}
          min={k === 'cap' ? p.target : 1000} max={1000000} step={1000}
          onChange={e => change({ ...p, [k]: Number(e.target.value) })}
          onBlur={() => change(tokenPolicy(value))} />
      </label>)}
  </div>;
}
