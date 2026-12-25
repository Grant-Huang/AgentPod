import type { DesktopDesignSpec, DesignDecision, PendingChoice } from '../src/shared/desktopSpec.ts';

const key = (s: string) => s.normalize('NFKC').trim().toLowerCase();

// 并列连接词。“饱和度”“参与人数”“物料及时率”里的同形字不是连接词，不在那里断开。
const JOINER = /\s*(?:、|以及|(?<!饱)和|(?<!参)与|及(?!时|格))\s*/u;

/** 按并列连接词拆开名称；任一段不足两个字时多半拆错了词，原样返回整体。 */
function splitJoined(text: string): string[] {
  const parts = text.split(JOINER);
  return parts.length > 1 && parts.every(p => p.length >= 2) ? parts : [text];
}

/** 名称比较用的写法：去掉空白，并把各种并列连接词统一 */
const compact = (s: string) => key(s).replace(/\s+/g, '');
const joined = (s: string) => splitJoined(compact(s)).join('与');
/** 去掉“图、卡、组件”这类载体词：“产量趋势图”和“产量趋势”是同一项 */
const bare = (s: string) => s.replace(/走势/g, '趋势').replace(/(?:图表|卡片|组件|图|卡)$/, '');

/** 模型对用户这句话的判断，对象名还没有核对 */
export interface UserIntent { kind: 'exclude' | 'restore'; target: string }

/** 规格里用户看得到的名称 */
export const specNames = (spec: DesktopDesignSpec): string[] => [...spec.sections, ...spec.metrics,
  ...spec.bindings.map(b => b.label), ...spec.blocks.flatMap(b => [b.label, ...(b.columns ?? []).map(c => c.label ?? '')])].filter(Boolean);

/** 对象名统一写法；去掉“指标、组件”后没有实际内容的（“图表”“数据”）不是具体对象，否则会挡住所有内容 */
function cleanTarget(raw: string): string {
  const target = compact(raw).replace(/^[「“"'《]+|[」”"'》。！!，,；;]+$/g, '').replace(/(?<=.)(?:指标|组件)$/, '');
  return target.length > 80 || !/[\p{L}\p{N}]/u.test(target) || GENERIC.test(target) ? '' : target;
}
const GENERIC = /^(?:指标|组件|图表|图|表|表格|卡片|卡|数据|内容|区块|页面|桌面|它|这个|那个|全部|所有|其他|其它)$/;

/** 对象必须是用户这句话里真有的文字；并列连接词写法不同（“和 / 与”）算同一处 */
export const says = (text: string, target: string) => {
  const same = (s: string) => compact(s).replace(/以及|和|及|、/g, '与');
  return same(text).includes(same(target));
};

/** 规格由客户端带回，只认结构完整的条目 */
export function savedDecisions(raw: unknown): DesignDecision[] {
  const saved = new Map<string, DesignDecision>();
  for (const e of Array.isArray(raw) ? raw : []) {
    if ((e?.kind !== 'exclude' && e?.kind !== 'restore') || typeof e.text !== 'string' || typeof e.target !== 'string' ||
        !Number.isSafeInteger(e.revision) || e.revision < 0) continue;
    const target = cleanTarget(e.target);
    if (!target) continue;
    const d: DesignDecision = { kind: e.kind, target, text: e.text, revision: e.revision,
      ...(e.exact === true ? { exact: true as const } : {}), 
      ...(['id', 'label', 'source'].every(k => typeof e.block?.[k] === 'string') ? { block: { id: e.block.id, label: e.block.label, source: e.block.source } } : {}) };
    saved.set(decisionId(d), d);
  }
  return [...saved.values()];
}
const decisionId = (d: DesignDecision) => [d.target, d.exact ? 'exact' : '', d.block?.id ?? ''].join('|');

export function savedChoices(raw: unknown): PendingChoice[] {
  return (Array.isArray(raw) ? raw : []).filter(c => typeof c?.question === 'string' && Array.isArray(c.options)).slice(0, 3)
    .map(c => ({ question: c.question, options: c.options.filter((o: { label?: unknown }) => typeof o?.label === 'string').slice(0, 8)
      .map((o: { label: string; decisions?: unknown }) => ({ label: o.label, decisions: savedDecisions(o.decisions) })) }));
}

export interface PickedAnswer { choice: PendingChoice; labels: string[] }

/** 用户点选后发回的是“题目 → 选项、选项”，逐字核对，不需要模型判断。 */
export function pickedByClick(choices: PendingChoice[], text: string): PickedAnswer[] {
  return choices.map(c => ({ choice: c, labels: text.split('\n').filter(l => l.startsWith(c.question + ' → ')).flatMap(line => {
    const rest = line.slice(c.question.length + 3);
    const labels = c.options.map(o => o.label).filter(l => `、${rest}、`.includes(`、${l}、`));
    return labels.join('、') === rest ? labels : [];
  }) })).filter(x => x.labels.length);
}

/**
 * 采用用户选中的决定。下面两种情况不执行，原题再问一次：
 * - 同时选了“都不去掉”这类不改动的选项和别的选项；
 * - 打字回答由模型对应到“加回”，但原话里没有写出名称：恢复必须由用户明确确认，不能只凭模型判断。
 */
export function acceptAnswers(answers: PickedAnswer[], typedText?: string) {
  const chosen: DesignDecision[] = [];
  const again: PendingChoice[] = [];
  const reasons = new Set<string>();
  for (const { choice, labels } of answers) {
    const options = choice.options.filter(o => labels.includes(o.label));
    const picked = options.flatMap(o => o.decisions);
    const why = options.length > 1 && options.some(o => !o.decisions.length) ? '选项互相矛盾，请只选一种。'
      : typedText !== undefined && picked.some(d => d.kind === 'restore' && !says(typedText, d.target)) ? '加回内容需要明确确认，请点选，或在回答里写出名称。' : '';
    if (why) { again.push(choice); reasons.add(why); } else chosen.push(...picked);
  }
  return { chosen, again, reason: [...reasons].join('') };
}

/** 把决定记入已有的决定，后说的算 */
export function addDecisions(saved: DesignDecision[], added: DesignDecision[]): DesignDecision[] {
  const active = new Map(saved.map(d => [decisionId(d), d]));
  for (const d of added) {
    for (const [k, old] of active) {
      // 重新排除“产量”时，之前单独恢复的“产量趋势”失效；恢复时，只针对某一处的同名排除失效
      if (d.kind === 'exclude' ? !d.exact && !d.block && old.kind === 'restore' && relates(old.target, d.target)
        : old.kind === 'exclude' && (old.exact || old.block) && relates(d.target, old.target)) active.delete(k);
    }
    if (active.get(decisionId(d))?.kind !== d.kind) active.set(decisionId(d), d);
  }
  return [...active.values()];
}

const NONE = { label: '都不去掉', decisions: [] };

/**
 * 核对模型的判断。模型会判错，所以只有名称和用户原话一致、而且只有一处时才直接执行；
 * 名称对不准（错别字、同音字、别称）、出现在多处，或只是某张组合图的一部分，都列出选项让用户选。恢复一律先问。
 */
export function resolveIntents(spec: DesktopDesignSpec, saved: DesignDecision[], intents: UserIntent[], text: string, revision: number) {
  const added: DesignDecision[] = [];
  const choices: PendingChoice[] = [];
  let unmatched = false;
  const names = new Set(specNames(spec).map(n => cleanTarget(baseName(n))));
  for (const intent of intents) {
    const target = cleanTarget(intent.target);
    const literal = !!target && says(text, target);
    const make = (d: Partial<DesignDecision>): DesignDecision => ({ kind: intent.kind, target, text, revision, ...d });
    if (intent.kind === 'restore') {
      // 没有排除过的内容不需要恢复，按普通需求处理
      if (target && saved.concat(added).some(d => d.kind === 'exclude' && relates(target, d.target))) {
        choices.push({ question: `要把「${target}」加回来吗？`, options: [{ label: `加回「${target}」`, decisions: [make({})] }, { label: '保持去掉', decisions: [] }] });
      } else if (!literal) unmatched = true;
      continue;
    }
    if (!target || (!literal && !names.has(target))) { unmatched = true; continue; }
    const places = placesOf(spec, target, make);
    // 原话里写了图名（“去掉设备明细里的产量”）就只看那张图
    const located = places.filter(p => p.owner && p.owner !== target && says(text, p.owner));
    const hits = located.length ? located : places;
    // 桌面里没有这个名称：可能写错了，也可能是要求以后不加入，问清楚再记，不能当作已经去掉
    if (literal && !hits.length && names.size && !saved.some(d => d.kind === 'exclude' && d.target === target)) {
      choices.push({ question: `桌面里没有「${target}」，是名称写错了吗？`, options: [
        { label: `没写错，以后也不加入「${target}」`, decisions: [make({})] }, { label: '写错了，我重新说', decisions: [] }] });
      continue;
    }
    // 原话里其实是更长的现有名称（“去掉日产量达成率”只取出“产量”）：不能按短的执行，列出来让用户选
    const longer = located.length ? [] : [...names].filter(n => n !== target && n.includes(target) && says(text, n) &&
      !intents.some(x => cleanTarget(x.target) === n) && !hits.some(h => h.owner === n));
    if (literal && longer.length) {
      choices.push({ question: `你要去掉的是哪一个？`, options: [
        ...longer.slice(0, 4).map(n => ({ label: `「${n}」`, decisions: [make({ target: n, exact: true })] })),
        ...shortOptions(hits.slice(0, 3)), NONE] });
      continue;
    }
    if (literal && (!hits.length || (hits.length === 1 && hits[0].direct))) {
      added.push(located.length < places.length && located.length ? hits[0].decision : make({}));
      continue;
    }
    const shown = hits.slice(0, 6);
    choices.push({
      question: !literal ? `没有完全对上名称，你要去掉的是「${target}」吗？` : hits.length > 1 ? `「${target}」出现在多处，要去掉哪些？` : `「${target}」只出现在下面这一处，要去掉吗？`,
      options: [...(shown.length ? shortOptions(shown) : [{ label: `去掉「${target}」`, decisions: [make({})] }]),
        // 全部去掉：以后也不再加入这个对象
        ...(hits.length > 1 && !located.length ? [{ label: '以上全部', decisions: [make({}), ...places.filter(p => !p.direct).map(p => p.decision)] }] : []), NONE],
    });
  }
  return { added, choices, unmatched };
}

const shortOptions = (places: Place[]) => places.map(p => ({ label: p.label, decisions: [p.decision] }));

interface Place { label: string; owner: string; direct: boolean; decision: DesignDecision }

/** 对象在规格里出现的每一处，同名的分区和区块算一处。只能整块去掉的，选项里写整块。 */
function placesOf(spec: DesktopDesignSpec, target: string, make: (d: Partial<DesignDecision>) => DesignDecision): Place[] {
  const places = new Map<string, Place>();
  for (const p of excludedParts(spec, [make({})])) {
    const block = spec.blocks.find(b => b.id === p.block);
    const column = !!block && p.remove === target && !nameIs(block.label, target);
    // 接口跟随使用它的区块处理，不单独让用户选
    if (!block && !p.slot) continue;
    const name = cleanTarget(baseName(p.remove)) || target;
    const place: Place = column
      ? { label: `「${block.label}」里的「${target}」`, owner: cleanTarget(baseName(block.label)), direct: true, decision: make({ block: { id: block.id, label: block.label, source: sourceOf(block) } }) }
      : { label: name === target ? `「${target}」` : `整个「${baseName(p.remove)}」`, owner: name, direct: name === target, decision: make({ target: name, exact: true }) };
    places.set(place.label, place);
  }
  return [...places.values()];
}

// 只改变展示方式或时间范围、不改变指标本身的修饰词。“达成率”“计划”会变成另一个指标，不在其中，
// 所以排除“产量”不影响“日产量达成率”和“计划产量”。
const DISPLAY_SUFFIX = /\s*(?:指标|卡片|组件|趋势图|趋势|走势|图表|看板|统计|汇总|明细|分布|对比|卡|图|表)$/;
const SCOPE_PREFIX = /^(?:展示|显示|添加|增加|恢复|加入|当班|本班|上一班|今日|今天|当日|昨日|昨天|每日|本周|本月|实时|当前|累计|日|总)\s*/;

/** 名称逐层去掉前后修饰词，任何一层等于排除对象就是同一个对象。页面文字长度不限，过长的不会是名称，直接判否以免耗时失控。 */
function sameItem(raw: string, target: string): boolean {
  if (raw.length > 80) return false;
  for (let head = key(raw); ; head = head.replace(SCOPE_PREFIX, '')) {
    for (let label = head; ; label = label.replace(DISPLAY_SUFFIX, '')) {
      if (label === target) return true;
      if (!DISPLAY_SUFFIX.test(label)) break;
    }
    if (!SCOPE_PREFIX.test(head)) return false;
  }
}

/** 恢复的名称去掉载体词后用于比较。“恢复产量图”去掉后就是被排除的“产量”，此时用原文，避免整类放行 */
const restoredName = (restored: string, target: string) => bare(joined(restored)) === target ? restored : bare(joined(restored));

/** 名称是否涉及被排除的对象：它本身、更具体的单项（“产量趋势”），或含有它的组合图（“产量/良率对比”） */
const relates = (name: string, target: string) => mentions(name, { target, restored: [] });

/**
 * 名称是不是用户单独恢复的那一项。“产量趋势图”和“产量趋势”是同一项，但“产量统计”不是，
 * 所以这里只忽略“图、卡、组件”这类载体词和时间前缀，不能像 sameItem 那样把“趋势”也去掉。
 */
function sameRestored(raw: string, restored: string, target: string): boolean {
  if (raw.length > 80) return false;
  const wanted = restoredName(restored, target);
  for (let head = joined(raw); ; head = head.replace(SCOPE_PREFIX, '')) {
    if (head === joined(restored) || bare(head) === wanted) return true;
    if (!SCOPE_PREFIX.test(head)) return false;
  }
}
const isRestored = (name: string, { target, restored }: Exclusion) => restored.some(r => sameRestored(name, r, target));

/** 一个排除对象，以及用户后来单独恢复的更具体名称（排除“产量”后又恢复“产量趋势”）。 */
interface Exclusion { target: string; restored: string[] }

/** 名称是否恰好是它：忽略空白、大小写和末尾的括号说明 */
const nameIs = (label: string, target: string) => [baseName(label), label].map(cleanTarget)
  // 名称自带展示形式时，多个“图、卡”仍是同一张（“产量趋势”和“产量趋势图”）；“产量”和“产量图”则是两处
  .some(n => n === target || (DISPLAY_SUFFIX.test(bare(target)) && bare(n) === bare(target)));
const sourceOf = (b: { worldId: string; operationId: string }) => b.worldId + '/' + b.operationId;

/** 决定所指的那张表：id 或名称任一对得上即可 */
const blocksOf = (blocks: DesktopDesignSpec['blocks'], block: { id: string; label: string }) =>
  blocks.filter(b => b.id === block.id || nameIs(b.label, cleanTarget(baseName(block.label))));

/**
 * 原表已经找不到时，新出现的同来源区块又带着被去掉的那一列：模型换了 id 和名称把它带回来。
 * 上一版里就有这一列的区块不算，那是用户明确保留的。
 */
export function replacedColumns(prev: DesktopDesignSpec, next: DesktopDesignSpec, decisions: DesignDecision[]): ExcludedPart[] {
  return decisions.flatMap(({ kind, target, block }): ExcludedPart[] => {
    if (kind !== 'exclude' || !block || blocksOf(next.blocks, block).length) return [];
    const has = (b: DesktopDesignSpec['blocks'][number]) => !!b.columns?.some(c => columnIs(c, target));
    return next.blocks.filter(b => sourceOf(b) === block.source && has(b) && !blocksOf(prev.blocks, b).some(has))
      .map(b => ({ where: `区块「${b.label}」里的「${target}」`, text: target, target, block: b.id, remove: target, restore: target }));
  });
}

/** 一段组件文字是否指向被排除的对象。英文代号按边界匹配，中文按去掉修饰词后的整词匹配。 */
function mentions(raw: string, exclusion: Exclusion, split = true): boolean {
  const { target, restored } = exclusion;
  if (isRestored(raw, exclusion)) return false;
  // Targets are normalized command identifiers (letters, digits, _ and -).
  // Match Latin codes inside Chinese labels, but not inside a different code.
  if (/^[a-z0-9_-]+$/.test(target)) {
    // “设备 OEE 趋势（近7天）”里已恢复的“OEE趋势”先去掉，再看剩下的文字是否还提到该代号
    for (const r of restored) {
      const letters = [...restoredName(r, target)].map(c => c.replace(/[^\p{L}\p{N}]/u, '\\$&'));
      raw = raw.normalize('NFKC').replace(new RegExp('(?<![a-z0-9])' + letters.join('\\s*'), 'gi'), ' ');
    }
    // 字段名常写成 oeeRate 或 OEEValue，先按驼峰拆开，否则会漏掉被排除的字段。
    const split = key(raw.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z])([A-Z][a-z])/g, '$1_$2'));
    // oee2 是同一代号的编号副本，只认一位数字；代号太短或本身以数字结尾时不放宽，避免 line1 命中 line12、iso 命中 ISO9001。
    const copies = /[a-z]{3}$/.test(target) ? '\\d?' : '';
    const code = new RegExp('(^|[^a-z0-9])' + target + copies + '($|[^a-z0-9])');
    // 原文也查一遍：用户直接排除字段名 oeeRate 时，拆开后反而对不上。
    return code.test(split) || code.test(key(raw));
  }
  const hit = (name: string) => sameItem(name, target) && !isRestored(name, exclusion);
  // 整体先比一次：“OEE 与良率双轴图”这类名称本身带空格
  return hit(compact(raw)) || key(raw).split(/[\s，,。；;:：、/「」()]+/u)
    .some(part => !isRestored(part, exclusion) && [part, ...(split ? splitJoined(part) : [])].some(hit));
}

function strings(value: unknown): string[] {
  // Match values only: JSON keys (e.g. 'label') are not dashboard content.
  if (typeof value === 'string') return [value];
  return value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
}

/** 当前生效的排除项，各自带上用户后来单独恢复的例外。 */
export const exclusions = (decisions: DesignDecision[] = []): Exclusion[] =>
  decisions.filter(d => d.kind === 'exclude' && !d.exact && !d.block).map(({ target }) => ({
    target, restored: decisions.filter(d => d.kind === 'restore' && d.target !== target && relates(d.target, target)).map(d => d.target),
  }));
const sameSource = (a: { worldId: string; operationId: string }, b: { worldId: string; operationId: string }) =>
  a.worldId === b.worldId && a.operationId === b.operationId;
/** 接口自己的名称提到了被排除对象（用途说明 reason 是说明文字，不看）。 */
const namesTarget = (b: DesktopDesignSpec['bindings'][number], targets: Exclusion[]) =>
  targets.some(t => mentions(b.label, t) || mentions(b.operationId, t));

/** 去掉名称末尾的括号说明：“产量与良率对比图（近7天）”与“产量与良率对比图”是同一张图 */
const baseName = (label: string) => label.replace(/\s*[（(][^（()）]*[）)]\s*$/, '') || label;

/** 区块是不是用户单独恢复的那一个；括号里另外写了被排除的对象时不算 */
const blockRestored = (label: string, t: Exclusion) => isRestored(label, t) || (!mentions(label, t) && isRestored(baseName(label), t));

/** 规格里一处属于已排除对象的内容。where 是给用户看的位置，remove / restore 是用户可以照着说的对象名。 */
export interface ExcludedPart {
  where: string;
  text: string;
  /** 命中的排除对象 */
  target: string;
  /** 所在区块的 id：图名会改，按 id 才认得出是同一张图 */
  block?: string;
  /** 分区或指标去掉括号说明后的位置，改时间范围仍认得出 */
  slot?: string;
  /** 区块只显示该对象（名称就是它，或所有列都是它），不是还含有其他内容的组合图 */
  only?: boolean;
  remove: string;
  restore: string;
}

/**
 * 规格里还有哪些用户已排除的内容（#306 W2，方案 A），逐处列出。
 * 只看真正会变成页面内容的结构：分区、指标、区块、接口。goal 和 assumptions 只是说明，
 * 怎么转述都不参与判定；说明与决定冲突时以决定为准，由生成阶段的提示和页面核对保证。
 */
export function excludedParts(spec: DesktopDesignSpec, decisions: DesignDecision[]): ExcludedPart[] {
  const targets = exclusions(decisions);
  const scoped = scopedParts(spec, decisions);
  if (!targets.length) return scoped;
  const find = (value: unknown, rest: Exclusion[]) =>
    strings(value).flatMap(text => rest.filter(t => mentions(text, t)).map(t => ({ text, target: t.target })));
  // 去掉括号说明后仍含该对象才用短名称，否则照说“恢复KPI 卡”解除不了排除
  const short = (label: string, target: string) => relates(baseName(label), target) ? baseName(label) : label;
  const named = (kind: string, value: unknown) => find(value, targets)
    .map(p => ({ ...p, where: `${kind}「${p.text}」`, slot: kind + baseName(p.text), remove: short(p.text, p.target), restore: short(p.text, p.target) }));
  return [
    ...scoped,
    ...named('分区', spec.sections),
    ...named('指标', spec.metrics),
    // 区块看它显示什么（名称、字段路径、列、计算、实参），不看接口名：
    // 名称里带 OEE 的接口可以继续为其他区块提供数据。
    // 用户单独恢复的区块（“恢复产量趋势”）要显示它自己的字段，所以整块放行；其他区块仍不能用这些字段。
    ...spec.blocks.flatMap(b => {
      const rest = targets.filter(t => !blockRestored(b.label, t));
      const own = baseName(b.label);
      const inLabel = new Set(find(b.label, rest).map(p => p.target));
      const hitColumn = (c: { key: string; label?: string }, target: string) =>
        find([c.key, c.label], rest).some(p => p.target === target);
      return find([b.label, b.id, b.path, b.columns, b.derived, b.chart, b.arguments], rest).map(p => {
        const only = sameItem(compact(own), p.target) || !!b.columns?.length && b.columns.every(c => hitColumn(c, p.target));
        if (inLabel.has(p.target)) return { ...p, block: b.id, only,
          where: `区块「${b.label}」`, remove: short(b.label, p.target), restore: short(b.label, p.target) };
        // 还有别的列时可以只去掉这一列；只剩这一列，或用在字段路径、计算里时，只能去掉整个区块。
        // 位置里写用户说过的对象名，不写内部标识。
        const columnOnly = b.columns?.some(c => !hitColumn(c, p.target)) &&
          !find([b.id, b.path, b.derived, b.chart, b.arguments], rest).some(x => x.target === p.target);
        return { ...p, block: b.id, only, where: `区块「${b.label}」里的「${p.target}」`, remove: columnOnly ? p.target : own, restore: p.target };
      });
    }),
    ...spec.bindings.flatMap(b => [
      // 接口实参与使用它的区块一致，已恢复区块的实参同样放行。
      ...find(b.arguments, targets.filter(t => !spec.blocks.some(x => sameSource(x, b) && blockRestored(x.label, t))))
        .map(p => ({ ...p, where: `接口「${b.label}」里的「${p.target}」`, remove: b.label, restore: p.target })),
      ...(spec.blocks.some(block => sameSource(block, b)) ? [] : targets.filter(t => namesTarget(b, [t]))
        .map(t => ({ where: `接口「${b.label}」`, text: b.label, target: t.target, remove: b.label, restore: t.target }))),
    ]),
  ];
}

/** 只针对某一处的排除：名称恰好是它的分区、指标、区块，或指定区块里的那一列 */
function scopedParts(spec: DesktopDesignSpec, decisions: DesignDecision[]): ExcludedPart[] {
  return decisions.filter(d => d.kind === 'exclude' && (d.exact || d.block)).flatMap(({ target, block }): ExcludedPart[] => block
    ? blocksOf(spec.blocks, block).filter(b => b.columns?.some(c => columnIs(c, target)))
      .map(b => ({ where: `区块「${b.label}」里的「${target}」`, text: target, target, block: b.id, remove: target, restore: target }))
    : [...spec.sections.map(n => ['分区', n]), ...spec.metrics.map(n => ['指标', n]), ...spec.blocks.map(b => ['区块', b.label])]
      .filter(([, n]) => nameIs(n, target)).map(([kind, n]) => ({ where: `${kind}「${n}」`, text: n, target, remove: baseName(n), restore: baseName(n) })));
}
const columnIs = (c: { key: string; label?: string }, target: string) =>
  [c.key, c.label ?? ''].some(n => mentions(n, { target, restored: [] }));

/**
 * later 里有、earlier 里没有的部分，即新带回来的内容。
 * 同一个区块原来就含有该对象时，改图名、加列、换字段都不算新带回；但把它改成只显示该对象（“对比图”变成“产量”）仍算。
 */
export const newlyExcluded = (later: ExcludedPart[], earlier: ExcludedPart[]): ExcludedPart[] =>
  later.filter(p => !earlier.some(e => e.target === p.target &&
    (p.block ? e.block === p.block && (!p.only || !!e.only) : (e.slot ?? e.where) === (p.slot ?? p.where))));

/** 给用户看的位置说明，同一处只列一次；say 为每一处补上可以照说的话 */
export function describeExcluded(parts: ExcludedPart[], say?: (p: ExcludedPart) => string): string {
  const lines = [...new Set(parts.map(p => p.where + (say?.(p) ?? '')))];
  return lines.slice(0, 5).join('、') + (lines.length > 5 ? ` 等 ${lines.length} 处` : '');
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
 * blocks 是已确认规格的区块。
 */
export function excludedInPage(html: string, decisions: DesignDecision[] = [], blocks: DesktopDesignSpec['blocks'] = []): string[] {
  const targets = exclusions(decisions);
  const exact = decisions.filter(d => d.kind === 'exclude' && d.exact);
  if (!targets.length && !exact.length) return [];
  // 卡片标题与字段分开收集：恢复“产量趋势”只放行这个名称的卡片，不能借它的列标题另画一张“产量”卡片
  const titles = [...html.matchAll(/\bdata-apw-ref\s*=\s*(["'])(.*?)\1/gs)].map(m => m[2]);
  const names: string[] = [];
  for (const [, code] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    for (const m of code.matchAll(/\btitle["']?\s*:\s*(["'`])(.*?)\1/g)) titles.push(m[2]);
    for (const m of code.matchAll(/\b(?:label|name|dataKey|key|xKey|labelKey|capacityKey|field)["']?\s*:\s*(["'`])(.*?)\1/g)) names.push(m[2]);
    for (const m of code.matchAll(/(?:\.\s*|\[\s*["'])([A-Za-z_][\w]*)/g)) names.push(m[1]);
  }
  // 与规格判定同一规则：单独恢复的区块用到的名称和字段可以出现在页面里
  const allowed = (t: Exclusion) => new Set(blocks.filter(b => blockRestored(b.label, t))
    .flatMap(b => strings([b.id, b.label, b.path, b.columns, b.derived, b.chart])).flatMap(s => [s, ...s.split('.')]));
  return [...exact.filter(d => titles.some(n => nameIs(n, d.target))), ...targets.filter(t => {
    const own = allowed(t);
    return titles.some(n => mentions(n, t)) || names.some(n => !own.has(n) && mentions(n, t));
  })].map(t => t.target);
}

// 模型没删干净时由服务端按原规格删除。只处理用户这句话新排除的对象，旧决定不当作新命令。
export function applyExplicitRemoval(prev: DesktopDesignSpec, decisions: DesignDecision[]) {
  const targets = exclusions(decisions);
  const scoped = decisions.filter(d => d.kind === 'exclude' && (d.exact || d.block));
  if (!targets.length && !scoped.length) return;
  // 组合组件只有各部分都被排除才删；还含其他内容的保留，由判定拦截，避免误删用户要的部分。
  const keep = (label: string) => !scoped.some(d => d.exact && nameIs(label, d.target)) && !targets.some(t => sameItem(compact(label), t.target) || sameItem(compact(baseName(label)), t.target)) &&
    !splitJoined(key(baseName(label))).every(part => targets.some(t => sameItem(part, t.target)));
  const metrics = prev.metrics.filter(keep);
  const sections = prev.sections.filter(keep);
  // 保留的表格也不能继续显示被排除的列；只剩这一列时不改，由判定拦截并提示用户。
  const blocks = prev.blocks.filter(b => keep(b.label)).map(b => {
    const columns = b.columns?.filter(c => !targets.some(t => mentions(c.key, t) || mentions(c.label ?? '', t)) &&
      !scoped.some(d => d.block && blocksOf(prev.blocks, d.block).includes(b) && columnIs(c, d.target)));
    return columns?.length && columns.length !== b.columns?.length ? { ...b, columns } : b;
  });
  if (metrics.length === prev.metrics.length && sections.length === prev.sections.length &&
      blocks.length === prev.blocks.length && blocks.every((b, i) => b === prev.blocks[i])) return;
  // 只为被删区块服务的接口一并删除，仍被其他区块使用的保留。
  const removed = prev.blocks.filter(b => !keep(b.label));
  const bindings = prev.bindings.filter(b => !removed.some(x => sameSource(x, b)) || blocks.some(x => sameSource(x, b)));
  return dropOrphanedBindings({ ...prev, metrics, sections, blocks, bindings }, decisions);
}
