import type { DesktopDesignSpec, DesignDecision } from '../src/shared/desktopSpec.ts';

const key = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const directive = /就算了|拿掉|不考虑|别放|别加|不放|不要放|不要加|去除|删掉|屏蔽|隐藏|不用|不看|不展示|不保留|剔去|不再|去掉|移除|删除|取消|剔除|排除|不要|不含|别再|不需要|不显示|禁止|只保留|仅保留|修正|改成|改为|换成|改回|确认|恢复|加回|重新加入|exclude|remove|never|don't|instead/i;

// 并列连接词。“饱和度”“参与人数”“物料及时率”里的同形字不是连接词，不在那里断开。
const JOINER = /\s*(?:、|以及|(?<!饱)和|(?<!参)与|及(?!时|格))\s*/u;

/** 按并列连接词拆开名称；任一段不足两个字时多半拆错了词，原样返回整体。 */
function splitJoined(text: string): string[] {
  const parts = text.split(JOINER);
  return parts.length > 1 && parts.every(p => p.length >= 2) ? parts : [text];
}

/**
 * 命令里的对象名，支持“OEE 和良率”“OEE、良率”这样的并列。返回空数组表示无法确定，按原话保留：
 * “OEE 和良率的对比图”指一个组合组件，不能拆成两个排除项；“去掉 OEE 和增加产量”含另一个动作；
 * “我想看产量、良率、OEE 别放”前半句是要保留的。“不良率”“不合格数”以“不”开头但仍是名称。
 */
function commandTargets(raw: string): string[] {
  const parts = splitJoined(raw).map(p => p.replace(/\s*(?:指标|组件)$/, ''));
  if (parts.length > 1 && (/的|对比|比较|关系|相关|关联|保留|想看|要看|想要|只看|不变/.test(raw) ||
      parts.some(p => /^(?:增加|添加|加上|改成|改为|换成|显示|展示|恢复|去掉|把|将|只(?:要|留|显示|展示)|不(?:要|看|用|放|加|再|显示|展示|需要))/.test(p)))) return [];
  return parts.every(p => /^[\p{L}\p{N}_-]+$/u.test(p)) ? [...new Set(parts.map(key))] : [];
}

// Only explicit user commands change a named exclusion. Keep ambiguous corrections verbatim.
// 一句话可以指向多个对象，每个对象各得一条决定，之后可以分别恢复。
function parse(text: string, revision: number): DesignDecision[] {
  const build = (kind: DesignDecision['kind'], raw: string): DesignDecision[] => {
    const targets = commandTargets(raw);
    return targets.length ? targets.map(target => ({ kind, target, text, revision }))
      : [{ kind: 'instruction', target: '', text, revision }];
  };
  // 先合并连续空白：下面的正则有多段可匹配空白的部分，粘贴表格带来的长串空格会让回溯耗时按高次方增长。
  const line = text.replace(/\s+/g, ' ').trim();
  // Preserve the original utterance even when the object comes before the verb.
  const suffix = line.match(/^([\p{L}\p{N}_\-、\s]+?)\s*(?:这个指标|这个组件|指标|组件|那块)?\s*都?\s*(?:先)?(?:别放|别加|不要放|不要加|不放|就算|拿掉)了?[。！!]?$/u);
  if (suffix) return build('exclude', suffix[1]);
  const m = line.match(/^(?:请)?(先不考虑|先别放|先不放|别放|别加|不要放|不要加|去除|删掉|屏蔽|隐藏|不用|不看|不展示|不保留|去掉|移除|删除|剔除|排除|不要显示|不再显示|不要|恢复|重新加入|加回)\s*[「“"]?([\p{L}\p{N}_\-、\s]+?)[」”"]?\s*(?:指标|组件)?(?:[，,]\s*以后不要再加回来)?[。！!]?$/u);
  if (!m) return [{ kind: 'instruction', target: '', text, revision }];
  return build(/^(恢复|重新加入|加回)$/.test(m[1]) ? 'restore' : 'exclude', m[2]);
}

export function decisionsForTurn(raw: unknown, messages: Array<{ role: string; text: string }>, revision: number) {
  const saved = new Map<string, DesignDecision>();
  const id = (d: DesignDecision) => d.target ? 'target:' + d.target : 'text:' + d.text;
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry?.text !== 'string' || !directive.test(entry.text) ||
          !Number.isSafeInteger(entry.revision) || entry.revision < 0) continue;
      const items = parse(entry.text, entry.revision);
      // 并列命令的每个对象各存一条、原话相同。只取本条自己的对象，否则会盖掉另一个对象后来的恢复。
      const own = items.filter(item => item.target === entry.target);
      for (const item of own.length ? own : items) saved.set(id(item), item);
    }
  }
  const active = new Map(saved);
  for (const [index, { role, text }] of messages.entries()) {
    if (role !== 'user' || !directive.test(text)) continue;
    for (const item of parse(text, revision)) {
      // The current utterance is mandatory already. Pin unparsed instructions when they become history.
      if (item.kind === 'instruction' && index === messages.length - 1) continue;
      const prior = saved.get(id(item));
      // 后说的算：排除“产量”时，之前单独恢复的“产量趋势”一并失效；之后再恢复的保留为例外。
      if (item.kind === 'exclude' && item.target) {
        for (const [k, d] of active) {
          if (d.kind === 'restore' && d.target !== item.target && sameItem(d.target, item.target)) active.delete(k);
        }
      }
      active.set(id(item), prior?.text === text ? prior : item);
    }
  }
  return [...active.values()];
}

// 只改变展示方式或时间范围、不改变指标本身的修饰词。“达成率”“计划”会变成另一个指标，不在其中，
// 所以排除“产量”不影响“日产量达成率”和“计划产量”。
const DISPLAY_SUFFIX = /\s*(?:指标|卡片|组件|趋势图|趋势|走势|图表|看板|统计|汇总|明细|分布|对比|卡|图|表)$/;
const SCOPE_PREFIX = /^(?:展示|显示|添加|增加|恢复|加入|当班|本班|上一班|今日|今天|当日|昨日|昨天|每日|本周|本月|实时|当前|累计|日|总)\s*/;

/** 名称逐层去掉前后修饰词，任何一层等于排除对象就是同一个对象。 */
function sameItem(raw: string, target: string): boolean {
  for (let head = key(raw); ; head = head.replace(SCOPE_PREFIX, '')) {
    for (let label = head; ; label = label.replace(DISPLAY_SUFFIX, '')) {
      if (label === target) return true;
      if (!DISPLAY_SUFFIX.test(label)) break;
    }
    if (!SCOPE_PREFIX.test(head)) return false;
  }
}

/** 一个排除对象，以及用户后来单独恢复的更具体名称（排除“产量”后又恢复“产量趋势”）。 */
interface Exclusion { target: string; restored: string[] }

/** 一段组件文字是否指向被排除的对象。英文代号按边界匹配，中文按去掉修饰词后的整词匹配。 */
function mentions(raw: string, { target, restored }: Exclusion): boolean {
  const allowed = (name: string) => restored.some(r => sameItem(name.replace(/\s+/g, ''), r));
  // Targets are normalized command identifiers (letters, digits, _ and -).
  // Match Latin codes inside Chinese labels, but not inside a different code.
  if (/^[a-z0-9_-]+$/.test(target)) {
    if (allowed(raw)) return false;
    // 字段名常写成 oeeRate 或 OEEValue，先按驼峰拆开，否则会漏掉被排除的字段。
    const split = key(raw.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z])([A-Z][a-z])/g, '$1_$2'));
    // oee2 是同一代号的编号副本；代号太短或本身以数字结尾时不放宽，避免 line1 命中 line12。
    const copies = /[a-z]{3}$/.test(target) ? '\\d*' : '';
    const code = new RegExp('(^|[^a-z0-9])' + target + copies + '($|[^a-z0-9])');
    // 原文也查一遍：用户直接排除字段名 oeeRate 时，拆开后反而对不上。
    return code.test(split) || code.test(key(raw));
  }
  return key(raw).split(/[\s，,。；;:：、/「」()]+/u)
    .some(part => [part, ...splitJoined(part)].some(name => sameItem(name, target) && !allowed(name)));
}

function strings(value: unknown): string[] {
  // Match values only: JSON keys (e.g. 'label') are not dashboard content.
  if (typeof value === 'string') return [value];
  return value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
}

/** 当前生效的排除项，各自带上用户后来单独恢复的例外。 */
export const exclusions = (decisions: DesignDecision[] = []): Exclusion[] =>
  decisions.filter(d => d.kind === 'exclude' && d.target).map(({ target }) => ({
    target, restored: decisions.filter(d => d.kind === 'restore' && d.target !== target && sameItem(d.target, target)).map(d => d.target),
  }));
const sameSource = (a: { worldId: string; operationId: string }, b: { worldId: string; operationId: string }) =>
  a.worldId === b.worldId && a.operationId === b.operationId;
/** 接口自己的名称提到了被排除对象（用途说明 reason 是说明文字，不看）。 */
const namesTarget = (b: DesktopDesignSpec['bindings'][number], targets: Exclusion[]) =>
  targets.some(t => mentions(b.label, t) || mentions(b.operationId, t));

/**
 * 规格是否又带回了用户已排除的对象（#306 W2，方案 A）。
 * 只看真正会变成页面内容的结构：分区、指标、区块、接口。goal 和 assumptions 只是说明，
 * 怎么转述都不参与判定；说明与决定冲突时以决定为准，由生成阶段的提示和页面核对保证。
 */
export function reintroducesExcluded(spec: DesktopDesignSpec, decisions: DesignDecision[]): boolean {
  const targets = exclusions(decisions);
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
  const targets = exclusions(decisions);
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
  const targets = exclusions(decisions);
  if (!targets.length) return [];
  const names = [...html.matchAll(/\bdata-apw-ref\s*=\s*(["'])(.*?)\1/gs)].map(m => m[2]);
  for (const [, code] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    for (const m of code.matchAll(/\b(?:title|label|name|dataKey|key|xKey|labelKey|capacityKey|field)["']?\s*:\s*(["'`])(.*?)\1/g)) names.push(m[2]);
    for (const m of code.matchAll(/(?:\.\s*|\[\s*["'])([A-Za-z_][\w]*)/g)) names.push(m[1]);
  }
  return targets.filter(t => names.some(n => mentions(n, t))).map(t => t.target);
}

// Only a standalone removal of an existing item may override a stale model echo.
// Never prune an unrelated edit or treat an old decision as a new command.
export function applyExplicitRemoval(prev: DesktopDesignSpec, text: string, revision: number) {
  const decisions = parse(text, revision);
  const targets = exclusions(decisions);
  if (!targets.length) return;
  // 组合组件只有各部分都被排除才删；还含其他内容的保留，由判定拦截，避免误删用户要的部分。
  const keep = (label: string) => !targets.some(t => sameItem(label, t.target)) &&
    !splitJoined(key(label)).every(part => targets.some(t => sameItem(part, t.target)));
  const metrics = prev.metrics.filter(keep);
  const sections = prev.sections.filter(keep);
  // 保留的表格也不能继续显示被排除的列；只剩这一列时不改，由判定拦截并提示用户。
  const blocks = prev.blocks.filter(b => keep(b.label)).map(b => {
    const columns = b.columns?.filter(c => !targets.some(t => mentions(c.key, t) || mentions(c.label ?? '', t)));
    return columns?.length && columns.length !== b.columns?.length ? { ...b, columns } : b;
  });
  if (metrics.length === prev.metrics.length && sections.length === prev.sections.length &&
      blocks.length === prev.blocks.length && blocks.every((b, i) => b === prev.blocks[i])) return;
  // 只为被删区块服务的接口一并删除，仍被其他区块使用的保留。
  const removed = prev.blocks.filter(b => !keep(b.label));
  const bindings = prev.bindings.filter(b => !removed.some(x => sameSource(x, b)) || blocks.some(x => sameSource(x, b)));
  return dropOrphanedBindings({ ...prev, metrics, sections, blocks, bindings }, decisions);
}
