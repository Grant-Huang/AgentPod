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
  collect([spec.sections, spec.metrics, spec.blocks, spec.bindings, spec.goal, spec.assumptions]);
  return decisions.some(d => d.kind === 'exclude' && values.some(value => value.includes(d.target)));
}
