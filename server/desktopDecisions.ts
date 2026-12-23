import type { DesktopDesignSpec, DesignDecision } from '../src/shared/desktopSpec.ts';

const key = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const directive = /去除|删掉|屏蔽|隐藏|不用|不看|不展示|不保留|剔去|不再|去掉|移除|删除|取消|剔除|排除|不要|不含|别再|不需要|不显示|禁止|只保留|仅保留|修正|改成|改为|换成|改回|确认|恢复|加回|重新加入|exclude|remove|never|don't|instead/i;

// Only explicit user commands change a named exclusion. Keep ambiguous corrections verbatim.
function parse(text: string, revision: number): DesignDecision {
  const m = text.trim().match(/^(?:请)?(去除|删掉|屏蔽|隐藏|不用|不看|不展示|不保留|去掉|移除|删除|剔除|排除|不要显示|不再显示|不要|恢复|重新加入|加回)\s*[「“"]?([\p{L}\p{N}_-]+?)[」”"]?\s*(?:指标|组件)?(?:[，,]\s*以后不要再加回来)?[。！!]?$/u);
  if (!m) return { kind: 'instruction', target: '', text, revision };
  return { kind: /^(恢复|重新加入|加回)$/.test(m[1]) ? 'restore' : 'exclude',
    target: key(m[2]), text, revision };
}

export function decisionsForTurn(raw: unknown, messages: Array<{ role: string; text: string }>, revision: number) {
  const saved = new Map<string, DesignDecision>();
  const id = (d: DesignDecision) => d.target ? 'target:' + d.target : 'text:' + d.text;
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry?.text !== 'string' || !directive.test(entry.text) ||
          !Number.isSafeInteger(entry.revision) || entry.revision < 0) continue;
      const item = parse(entry.text, entry.revision);
      saved.set(id(item), item);
    }
  }
  const active = new Map(saved);
  for (const [index, { role, text }] of messages.entries()) {
    if (role !== 'user' || !directive.test(text)) continue;
    const item = parse(text, revision);
    // The current utterance is mandatory already. Pin unparsed instructions when they become history.
    if (item.kind === 'instruction' && index === messages.length - 1) continue;
    const prior = saved.get(id(item));
    active.set(id(item), prior?.text === text ? prior : item);
  }
  return [...active.values()];
}

export function reintroducesExcluded(spec: DesktopDesignSpec, decisions: DesignDecision[]) {
  // Match values only: JSON keys (e.g. 'label') are not dashboard content.
  const values: string[] = [];
  function collect(value: unknown) {
    if (typeof value === 'string') values.push(key(value));
    else if (value && typeof value === 'object') Object.values(value).forEach(collect);
  }
  collect([spec.sections, spec.metrics, spec.blocks, spec.bindings]);
  // Only exempt explicit negative clauses in prose. Actual data fields always take precedence.
  for (const prose of [spec.goal, ...(spec.assumptions ?? [])]) {
    if (typeof prose !== 'string') continue;
    for (const clause of key(prose).split(/[，,。；;！!？?\n]/)) {
      const negative = clause.trim().match(/^(?:已|已明确|本次|本轮)?(?:不再展示|不展示|不再显示|不显示|不包含|不含|不保留|排除|移除|去掉|删除|隐藏)\s*[「“"]?([\p{L}\p{N}_-]+?)[」”"]?\s*(?:指标|组件)?$/u);
      if (!negative || !decisions.some(d => d.kind === 'exclude' && d.target === negative[1])) values.push(clause);
    }
  }
  return decisions.some(d => d.kind === 'exclude' && values.some(value => value.includes(d.target)));
}
