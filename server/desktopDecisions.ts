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

/** 名称比较用的写法：去掉空白，并把各种并列连接词统一 */
const compact = (s: string) => key(s).replace(/\s+/g, '');
const joined = (s: string) => splitJoined(compact(s)).join('与');
/** 去掉“图、卡、组件”这类载体词：“产量趋势图”和“产量趋势”是同一项 */
const bare = (s: string) => s.replace(/走势/g, '趋势').replace(/(?:图表|卡片|组件|图|卡)$/, '');

/**
 * 命令里的对象名。只有各部分都能对上规格里已有的名称（或以前决定过的对象）时，才把“OEE 和良率”拆成多项；
 * “不要分开显示产量和良率”“去掉产量与良率双轴图”这类说法列不完，对不上就按一个对象处理，宁可少拆，不能误删。
 * restoring 只在恢复命令里传入，是当前已排除的对象，规则见 restoreTargets。
 * 返回空数组表示无法确定，按原话保留。
 */
function commandTargets(raw: string, known: string[], restoring?: string[]): string[] {
  // 只认“除了…”“除…外”；“除尘能耗”是名称
  if (/^除了|^除.+外$/.test(raw.trim())) return []; // “除了产量和良率都不要放”要保留的正是这些
  const strip = (s: string) => compact(s).replace(/(?:指标|组件)$/, '');
  const whole = strip(raw);
  const parts = [...new Set(splitJoined(key(raw)).map(strip))];
  if (parts.length > 1) {
    const names = known.map(compact);
    if (!names.includes(whole)) {
      if (restoring) return restoreTargets(whole, parts, names, restoring);
      if (parts.every(p => known.some(n => mentions(n, { target: p, restored: [] }, false)))) return parts;
      const same = names.find(n => bare(joined(n)) === bare(joined(whole)));
      if (same) return [same];
      if (/[\s、]/.test(raw.trim())) return [];
    }
    return [whole];
  }
  return /^[\p{L}\p{N}_-]+$/u.test(raw.replace(/\s*(?:指标|组件)$/, '')) ? [whole] : [];
}

/**
 * “恢复产量和良率”是逐项恢复；“恢复产量与良率对比图”只恢复那一张图，不能顺带解除“产量”的排除。
 * 只有每一部分都是已排除的对象（或规格里已有的名称），或每一部分都自带展示形式时才拆；前面是单项原名、最后一段带“趋势、对比、图”等展示形式时指一个整体。
 * 其余说法（“……以外的指标”“……关系图”）整句记为一个名称，只放行同名组件。
 */
function restoreTargets(whole: string, parts: string[], names: string[], excluded: string[]): string[] {
  const same = names.find(n => bare(joined(n)) === bare(joined(whole)));
  if (same) return [same];
  const isExcluded = (p: string) => excluded.some(t => sameItem(p, t));
  const asOne = DISPLAY_SUFFIX.test(parts.at(-1)!) && parts.slice(0, -1).some(p => !DISPLAY_SUFFIX.test(p));
  // 各段都带展示形式（“产量趋势和良率趋势”）时每段都是完整的名称，不要求规格里已经有
  const allShown = parts.every(p => DISPLAY_SUFFIX.test(p));
  return !asOne && parts.some(isExcluded) && (allShown || parts.every(p => isExcluded(p) || names.includes(p))) ? parts : [whole];
}

/** 识别“去掉 X”“X 先别放”“恢复 X”“把 X 加回来”这类单句命令，返回动作和对象原文；不是单句命令时返回 undefined。 */
function matchCommand(text: string): { kind: 'exclude' | 'restore'; raw: string } | undefined {
  // 先合并连续空白：下面的正则有多段可匹配空白的部分，粘贴表格带来的长串空格会让回溯耗时按高次方增长。
  const line = text.replace(/\s+/g, ' ').trim();
  // Preserve the original utterance even when the object comes before the verb.
  const suffix = line.match(/^([\p{L}\p{N}_\-、\s]+?)\s*(?:这个指标|这个组件|指标|组件|那块)?\s*都?\s*(?:先)?(?:别放|别加|不要放|不要加|不放|就算|拿掉)了?[。！!]?$/u);
  if (suffix) return { kind: 'exclude', raw: suffix[1] };
  const back = line.match(/^(?:请)?(?:再)?[把将]\s*[「“"]?([\p{L}\p{N}_\-、\s]+?)[」”"]?\s*(?:这个指标|这个组件|指标|组件)?\s*都?\s*(?:重新加入|重新加回来|加回来|加回去|加回|恢复)(?:一下|吧)?[。！!]?$/u);
  if (back) return { kind: 'restore', raw: back[1] };
  const m = line.match(/^(?:请)?(先不考虑|先别放|先不放|别放|别加|不要放|不要加|去除|删掉|屏蔽|隐藏|不用|不看|不展示|不保留|去掉|移除|删除|剔除|排除|不要显示|不再显示|不要|恢复|重新加入|加回)\s*[「“"]?([\p{L}\p{N}_\-、\s]+?)[」”"]?\s*(?:指标|组件)?(?:[，,]\s*以后不要再加回来)?[。！!]?$/u);
  return m ? { kind: /^(恢复|重新加入|加回)$/.test(m[1]) ? 'restore' : 'exclude', raw: m[2] } : undefined;
}

// Only explicit user commands change a named exclusion. Keep ambiguous corrections verbatim.
// 一句话可以指向多个对象，每个对象各得一条决定，之后可以分别恢复。known 是规格里已有的名称，excluded 是已排除的对象。
function parse(text: string, revision: number, known: string[] = [], excluded: string[] = []): DesignDecision[] {
  const command = matchCommand(text);
  const targets = command ? commandTargets(command.raw, known, command.kind === 'restore' ? excluded : undefined) : [];
  return command && targets.length ? targets.map(target => ({ kind: command.kind, target, text, revision }))
    : [{ kind: 'instruction', target: '', text, revision }];
}

/** 规格里用户看得到的名称，用来判断一句话里的几个词是不是几个已有的对象 */
const specNames = (spec?: DesktopDesignSpec): string[] => !spec ? [] : [...spec.sections, ...spec.metrics,
  ...spec.bindings.map(b => b.label), ...spec.blocks.flatMap(b => [b.label, ...(b.columns ?? []).flatMap(c => [c.key, c.label ?? ''])])].filter(Boolean);

export function decisionsForTurn(raw: unknown, messages: Array<{ role: string; text: string }>, revision: number, spec?: DesktopDesignSpec) {
  const saved = new Map<string, DesignDecision>();
  const id = (d: DesignDecision) => d.target ? 'target:' + d.target : 'text:' + d.text;
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry?.text !== 'string' || !directive.test(entry.text) ||
          !Number.isSafeInteger(entry.revision) || entry.revision < 0) continue;
      // 并列命令的每个对象各存一条、原话相同。当时的规格已经变了，不重新拆分，只核对对象确实出自这句话。
      const target = typeof entry.target === 'string' ? compact(entry.target) : '';
      const command = matchCommand(entry.text);
      // 与识别时同一套写法比较：连接词和“图”字不同也算同一个对象，否则重开后排除会失效
      const item: DesignDecision = command && target && bare(joined(command.raw)).includes(bare(joined(target)))
        ? { kind: command.kind, target, text: entry.text, revision: entry.revision } : parse(entry.text, entry.revision)[0];
      saved.set(id(item), item);
    }
  }
  const active = new Map(saved);
  const settled = [...saved.values()].map(d => d.target).filter(Boolean);
  for (const [index, { role, text }] of messages.entries()) {
    if (role !== 'user' || !directive.test(text)) continue;
    // 只有本轮这句话按当前规格拆分。历史每轮都会重放：规格已经变了，沿用当时存下的结果，
    // 否则后来加进来的指标会让旧话改变意思（例如把当时指一张图的话拆成两个指标）。
    const current = index === messages.length - 1;
    const kept = current ? [] : [...saved.values()].filter(d => d.text === text);
    const excluded = [...active.values()].filter(d => d.kind === 'exclude' && d.target).map(d => d.target);
    for (const item of kept.length ? kept : parse(text, revision, current ? [...specNames(spec), ...settled] : settled, excluded)) {
      // The current utterance is mandatory already. Pin unparsed instructions when they become history.
      if (item.kind === 'instruction' && current) continue;
      const prior = saved.get(id(item));
      // 后说的算：排除“产量”时，之前单独恢复的“产量趋势”一并失效；之后再恢复的保留为例外。
      if (item.kind === 'exclude' && item.target) {
        for (const [k, d] of active) {
          if (d.kind === 'restore' && d.target !== item.target && isVariant(d.target, item.target)) active.delete(k);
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

/** 恢复的名称是否涉及被排除的对象：更具体的单项（“产量趋势”），或含有它的组合图（“产量与良率对比图”） */
const isVariant = (name: string, target: string) => sameItem(name, target) || splitJoined(name).some(p => sameItem(p, target) || mentions(p, { target, restored: [] }, false));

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
  decisions.filter(d => d.kind === 'exclude' && d.target).map(({ target }) => ({
    target, restored: decisions.filter(d => d.kind === 'restore' && d.target !== target && isVariant(d.target, target)).map(d => d.target),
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
  /** 区块名称就是该对象本身（“产量趋势”），不是还含有其他内容的组合图 */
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
  if (!targets.length) return [];
  const find = (value: unknown, rest: Exclusion[]) =>
    strings(value).flatMap(text => rest.filter(t => mentions(text, t)).map(t => ({ text, target: t.target })));
  const named = (kind: string, value: unknown) => find(value, targets)
    .map(p => ({ ...p, where: `${kind}「${p.text}」`, remove: baseName(p.text), restore: baseName(p.text) }));
  return [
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
        if (inLabel.has(p.target)) return { ...p, block: b.id, only: sameItem(compact(own), p.target), where: `区块「${b.label}」`, remove: own, restore: own };
        // 还有别的列时可以只去掉这一列；只剩这一列，或用在字段路径、计算里时，只能去掉整个区块。
        // 位置里写用户说过的对象名，不写内部标识。
        const columnOnly = b.columns?.some(c => !hitColumn(c, p.target)) &&
          !find([b.id, b.path, b.derived, b.chart, b.arguments], rest).some(x => x.target === p.target);
        return { ...p, block: b.id, where: `区块「${b.label}」里的「${p.target}」`, remove: columnOnly ? p.target : own, restore: p.target };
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

/**
 * later 里有、earlier 里没有的部分，即新带回来的内容。
 * 同一个区块原来就含有该对象时，改图名、加列、换字段都不算新带回；但把它改成只显示该对象（“对比图”变成“产量”）仍算。
 */
export const newlyExcluded = (later: ExcludedPart[], earlier: ExcludedPart[]): ExcludedPart[] =>
  later.filter(p => !earlier.some(e => e.target === p.target &&
    (p.block ? e.block === p.block && (!p.only || !!e.only) : e.where === p.where)));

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
  if (!targets.length) return [];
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
  return targets.filter(t => {
    const own = allowed(t);
    return titles.some(n => mentions(n, t)) || names.some(n => !own.has(n) && mentions(n, t));
  }).map(t => t.target);
}

// Only a standalone removal of an existing item may override a stale model echo.
// Never prune an unrelated edit or treat an old decision as a new command.
export function applyExplicitRemoval(prev: DesktopDesignSpec, text: string, revision: number) {
  const decisions = parse(text, revision, specNames(prev));
  const targets = exclusions(decisions);
  if (!targets.length) return;
  // 组合组件只有各部分都被排除才删；还含其他内容的保留，由判定拦截，避免误删用户要的部分。
  const keep = (label: string) => !targets.some(t => sameItem(compact(label), t.target) || sameItem(compact(baseName(label)), t.target)) &&
    !splitJoined(key(baseName(label))).every(part => targets.some(t => sameItem(part, t.target)));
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
