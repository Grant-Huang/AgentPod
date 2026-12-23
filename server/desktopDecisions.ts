import type { DesktopDesignSpec, DesignDecision } from '../src/shared/desktopSpec.ts';

const key = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const directive = /就算了|拿掉|不考虑|别放|别加|不放|不要放|不要加|去除|删掉|屏蔽|隐藏|不用|不看|不展示|不保留|剔去|不再|去掉|移除|删除|取消|剔除|排除|不要|不含|别再|不需要|不显示|禁止|只保留|仅保留|修正|改成|改为|换成|改回|确认|恢复|加回|重新加入|exclude|remove|never|don't|instead/i;

// Only explicit user commands change a named exclusion. Keep ambiguous corrections verbatim.
function parse(text: string, revision: number): DesignDecision {
  // Preserve the original utterance even when the object comes before the verb.
  const suffix = text.trim().match(/^([\p{L}\p{N}_-]+?)\s*(?:这个指标|这个组件|指标|组件|那块)?\s*(?:先)?(?:别放|别加|不要放|不要加|不放|就算|拿掉)了?[。！!]?$/u);
  if (suffix) return { kind: 'exclude', target: key(suffix[1]), text, revision };
  const m = text.trim().match(/^(?:请)?(先不考虑|先别放|先不放|别放|别加|不要放|不要加|去除|删掉|屏蔽|隐藏|不用|不看|不展示|不保留|去掉|移除|删除|剔除|排除|不要显示|不再显示|不要|恢复|重新加入|加回)\s*[「“"]?([\p{L}\p{N}_-]+?)[」”"]?\s*(?:指标|组件)?(?:[，,]\s*以后不要再加回来)?[。！!]?$/u);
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
      const negative = clause.trim().match(/^(?:用户(?:要求|决定|明确要求)|根据用户要求|按用户要求)?\s*(?:已明确|已|本次|本轮)?\s*(?:先别放|别放|不要放|不再展示|不展示|不再显示|不显示|不包含|不含|不保留|排除|移除|去掉|删除|隐藏)\s*[「“"]?([\p{L}\p{N}_-]+?)[」”"]?\s*(?:指标|组件)?$/u);
      const passive = clause.trim().match(/^[「“"]?([\p{L}\p{N}_-]+?)[」”"]?\s*(?:指标|组件)?\s*已(?:按用户(?:决定|要求))?(?:移除|排除|删除|去掉)$/u);
      const target = negative?.[1] ?? passive?.[1];
      if (!target || !decisions.some(d => d.kind === 'exclude' && d.target === target)) values.push(clause);
    }
  }
  return decisions.some(d => {
    if (d.kind !== 'exclude' || !d.target) return false;
    // Targets are normalized command identifiers (letters, digits, _ and -).
    // Match Latin codes inside Chinese labels, but not inside a different code.
    if (/^[a-z0-9_-]+$/.test(d.target)) {
      const code = new RegExp('(^|[^a-z0-9])' + d.target + '($|[^a-z0-9])');
      return values.some(value => code.test(value));
    }
    return values.some(value => value.split(/[\s，,。；;:：、/「」()]+/u).some(part => {
      if (part === d.target) return true;
      const label = part.replace(/(?:指标|卡片|组件|趋势图|图表|看板|卡)$/, '');
      return label === d.target || label.replace(/^(?:展示|显示|添加|增加|恢复|加入)/, '') === d.target;
    }));
  });
}

// Only a standalone removal of an existing item may override a stale model echo.
// Never prune an unrelated edit or treat an old decision as a new command.
export function applyExplicitRemoval(prev: DesktopDesignSpec, text: string, revision: number) {
  const decision = parse(text, revision);
  if (decision.kind !== 'exclude') return;
  const keep = (label: string) => key(label).replace(/\s*(指标|组件|趋势图|图表|卡片|卡)$/, '') !== decision.target &&
    key(label) !== decision.target;
  const metrics = prev.metrics.filter(keep);
  const sections = prev.sections.filter(keep);
  const blocks = prev.blocks.filter(b => keep(b.label));
  if (metrics.length === prev.metrics.length && sections.length === prev.sections.length &&
      blocks.length === prev.blocks.length) return;
  return { ...prev, metrics, sections, blocks };
}
