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

/** 一段组件文字是否指向被排除的对象。英文代号按边界匹配，中文按去掉组件后缀后的整词匹配。 */
function mentions(raw: string, target: string): boolean {
  // Targets are normalized command identifiers (letters, digits, _ and -).
  // Match Latin codes inside Chinese labels, but not inside a different code.
  if (/^[a-z0-9_-]+$/.test(target)) {
    // 字段名常写成 oeeRate，先按驼峰拆开，否则会漏掉被排除的字段。
    const value = key(raw.replace(/([a-z0-9])([A-Z])/g, '$1_$2'));
    return new RegExp('(^|[^a-z0-9])' + target + '($|[^a-z0-9])').test(value);
  }
  return key(raw).split(/[\s，,。；;:：、/「」()]+/u).some(part => {
    if (part === target) return true;
    const label = part.replace(/(?:指标|卡片|组件|趋势图|图表|看板|卡)$/, '');
    return label === target || label.replace(/^(?:展示|显示|添加|增加|恢复|加入)/, '') === target;
  });
}

function strings(value: unknown): string[] {
  // Match values only: JSON keys (e.g. 'label') are not dashboard content.
  if (typeof value === 'string') return [value];
  return value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
}

const excludedTargets = (decisions: DesignDecision[] = []) =>
  decisions.filter(d => d.kind === 'exclude' && d.target).map(d => d.target);
const sameSource = (a: { worldId: string; operationId: string }, b: { worldId: string; operationId: string }) =>
  a.worldId === b.worldId && a.operationId === b.operationId;
/** 接口自己的名称提到了被排除对象（用途说明 reason 是说明文字，不看）。 */
const namesTarget = (b: DesktopDesignSpec['bindings'][number], targets: string[]) =>
  targets.some(t => mentions(b.label, t) || mentions(b.operationId, t));

/**
 * 规格是否又带回了用户已排除的对象（#306 W2，方案 A）。
 * 只看真正会变成页面内容的结构：分区、指标、区块、接口。goal 和 assumptions 只是说明，
 * 怎么转述都不参与判定；说明与决定冲突时以决定为准，由生成阶段的提示和页面核对保证。
 */
export function reintroducesExcluded(spec: DesktopDesignSpec, decisions: DesignDecision[]): boolean {
  const targets = excludedTargets(decisions);
  if (!targets.length) return false;
  const hit = (value: unknown) => strings(value).some(s => targets.some(t => mentions(s, t)));
  if (hit([spec.sections, spec.metrics])) return true;
  // 区块看它显示什么（名称、字段路径、列、计算、实参），不看接口名：
  // 名称里带 OEE 的接口可以继续为其他区块提供数据。
  if (spec.blocks.some(b => hit([b.id, b.label, b.path, b.columns, b.derived, b.chart, b.arguments]))) return true;
  return spec.bindings.some(b => hit(b.arguments) ||
    (namesTarget(b, targets) && !spec.blocks.some(block => sameSource(block, b))));
}

/** 删掉只为被排除组件服务的接口：名称指向该对象，且没有任何区块还在用。共享接口保留。 */
export function dropOrphanedBindings(spec: DesktopDesignSpec, decisions: DesignDecision[]): DesktopDesignSpec {
  const targets = excludedTargets(decisions);
  // 规格还没有声明区块时，无从判断接口是否共享，不自动删除，交给上面的判定拦截。
  if (!targets.length || !spec.blocks.length) return spec;
  const bindings = spec.bindings.filter(b => !namesTarget(b, targets) || spec.blocks.some(x => sameSource(x, b)));
  return bindings.length === spec.bindings.length ? spec : { ...spec, bindings };
}

/**
 * 页面里是否出现了被排除对象的组件或字段，返回命中的对象名。
 * 只查组件名称（title / label / name / data-apw-ref）、字段键（dataKey / key 等）和脚本里的字段读取，
 * 不查标题、段落等说明文字，避免把“已按要求不含 OEE”这类说明当成违规。
 */
export function excludedInPage(html: string, decisions: DesignDecision[] = []): string[] {
  const targets = excludedTargets(decisions);
  if (!targets.length) return [];
  const names = [...html.matchAll(/\bdata-apw-ref\s*=\s*(["'])(.*?)\1/gs)].map(m => m[2]);
  for (const [, code] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    for (const m of code.matchAll(/\b(?:title|label|name|dataKey|key|xKey|labelKey|capacityKey|field)["']?\s*:\s*(["'`])(.*?)\1/g)) names.push(m[2]);
    for (const m of code.matchAll(/(?:\.\s*|\[\s*["'])([A-Za-z_][\w]*)/g)) names.push(m[1]);
  }
  return targets.filter(t => names.some(n => mentions(n, t)));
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
  // 保留的表格也不能继续显示被排除的列；只剩这一列时不改，由判定拦截并提示用户。
  const blocks = prev.blocks.filter(b => keep(b.label)).map(b => {
    const columns = b.columns?.filter(c => !mentions(c.key, decision.target) && !mentions(c.label ?? '', decision.target));
    return columns?.length && columns.length !== b.columns?.length ? { ...b, columns } : b;
  });
  if (metrics.length === prev.metrics.length && sections.length === prev.sections.length &&
      blocks.length === prev.blocks.length && blocks.every((b, i) => b === prev.blocks[i])) return;
  // 只为被删区块服务的接口一并删除，仍被其他区块使用的保留。
  const removed = prev.blocks.filter(b => !keep(b.label));
  const bindings = prev.bindings.filter(b => !removed.some(x => sameSource(x, b)) || blocks.some(x => sameSource(x, b)));
  return dropOrphanedBindings({ ...prev, metrics, sections, blocks, bindings }, [decision]);
}
