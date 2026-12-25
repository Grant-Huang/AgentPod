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
 * 只有每一部分都是已排除的对象（或规格里已有的名称）才拆；前面是单项原名、最后一段带“趋势、对比、图”等展示形式时指一个整体。
 * 每一部分都带展示形式（“产量趋势和良率趋势”）时指名的都是具体组件，不会解除单项的排除，所以不要求每一项都被排除过。
 * 其余说法（“……以外的指标”“……关系图”）整句记为一个名称，只放行同名组件。
 */
function restoreTargets(whole: string, parts: string[], names: string[], excluded: string[]): string[] {
  const same = names.find(n => bare(joined(n)) === bare(joined(whole)));
  if (same) return [same];
  const isExcluded = (p: string) => excluded.some(t => sameItem(p, t));
  if (parts.some(isExcluded) && parts.every(p => DISPLAY_SUFFIX.test(p))) return parts;
  const asOne = DISPLAY_SUFFIX.test(parts.at(-1)!) && parts.slice(0, -1).some(p => !DISPLAY_SUFFIX.test(p));
  return !asOne && parts.some(isExcluded) && parts.every(p => isExcluded(p) || names.includes(p)) ? parts : [whole];
}

/** 识别“去掉 X”“X 先别放”“恢复 X”这类单句命令，返回动作和对象原文；不是单句命令时返回 undefined。 */
function matchCommand(text: string): { kind: 'exclude' | 'restore'; raw: string } | undefined {
  // 先合并连续空白：下面的正则有多段可匹配空白的部分，粘贴表格带来的长串空格会让回溯耗时按高次方增长。
  const line = text.replace(/\s+/g, ' ').trim();
  // Preserve the original utterance even when the object comes before the verb.
  const suffix = line.match(/^([\p{L}\p{N}_\-、\s]+?)\s*(?:这个指标|这个组件|指标|组件|那块)?\s*都?\s*(?:先)?(?:别放|别加|不要放|不要加|不放|就算|拿掉)了?[。！!]?$/u);
  if (suffix) return { kind: 'exclude', raw: suffix[1] };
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

/** 规格里会成为组件的名称 */
const componentNames = (spec: DesktopDesignSpec): string[] => [...spec.sections, ...spec.metrics, ...spec.blocks.map(b => b.label)];

/**
 * 组合名称的各个部分；单项返回空数组。“产量趋势（白班/夜班）”括号里只是筛选条件，仍是单项；
 * “KPI 卡（产量、良率）”括号外没提到该对象，才看括号里的内容。
 */
function comboParts(name: string, target: string): string[] {
  const about = (s: string) => sameItem(s, target) || mentions(s, { target, restored: [] }, false);
  const text = compact(name);
  const outside = text.replace(/\([^)]*\)/g, '');
  const cut = (s: string) => splitJoined(s).flatMap(p => p.split(/[/&+()]|vs/)).filter(Boolean);
  const own = cut(outside);
  const parts = own.some(about) ? own : cut(text);
  return parts.some(about) && parts.some(p => !about(p)) ? parts : [];
}

/** 组合组件是否还有未被排除的内容。各部分都被排除的不保留，随单项一起移除。 */
const worthKeeping = (name: string, target: string, excluded: string[]): boolean =>
  comboParts(name, target).some(p => !excluded.some(t => sameItem(p, t) || mentions(p, { target: t, restored: [] }, false)));

export function decisionsForTurn(raw: unknown, messages: Array<{ role: string; text: string }>, revision: number, spec?: DesktopDesignSpec): DesignDecision[] {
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
      const kept = item.kind === 'exclude' && Array.isArray(entry.kept)
        ? entry.kept.filter((n: unknown) => typeof n === 'string' && comboParts(n, item.target).length > 0).slice(0, 20) : [];
      if (kept.length) item.kept = kept;
      saved.set(id(item), item);
    }
  }
  const active = new Map(saved);
  // 本轮新排除的，或上一轮失败没存下的：按当前规格找出要先保留的组合组件
  const fresh = new Set<string>();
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
      if (item.kind === 'exclude' && (current || !kept.length)) fresh.add(id(item));
    }
  }
  const excluded = [...active.values()].filter(d => d.kind === 'exclude' && d.target).map(d => d.target);
  return [...active].map(([k, { kept: before, ...d }]) => {
    const names = d.kind !== 'exclude' ? [] : fresh.has(k) && spec ? componentNames(spec) : before ?? [];
    const kept = [...new Set(names)].filter(n => worthKeeping(n, d.target, excluded));
    return kept.length ? { ...d, kept } : d;
  });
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

/** 当前生效的排除项，各自带上例外：用户后来单独恢复的，以及先保留、等用户决定的组合组件。 */
export const exclusions = (decisions: DesignDecision[] = []): Exclusion[] =>
  decisions.filter(d => d.kind === 'exclude' && d.target).map(({ target, kept = [] }) => ({
    target, restored: [...decisions.filter(d => d.kind === 'restore' && d.target !== target && isVariant(d.target, target)).map(d => d.target),
      ...kept.map(compact)],
  }));

/** 组合组件已经不在规格里时不再保留，否则模型以后还能自行加回来。 */
export const pruneKept = (decisions: DesignDecision[], spec: DesktopDesignSpec): DesignDecision[] =>
  decisions.map(({ kept, ...d }) => {
    const left = kept?.filter(k => componentNames(spec).some(n => sameRestored(n, compact(k), d.target)));
    return left?.length ? { ...d, kept: left } : d;
  });

/** 用户能直接说的名称；含括号、冒号等符号时识别不了，返回 undefined */
const sayable = (name: string) => {
  const s = name.replace(/\s+/g, '');
  return /^[\p{L}\p{N}_\-、]+$/u.test(s) ? s : undefined;
};

/** 本轮排除单项后先保留的组合组件：点名问用户要不要一起去掉。没有时返回空字符串。 */
export function keptNotice(decisions: DesignDecision[], text: string): string {
  return decisions.filter(d => d.kind === 'exclude' && d.text === text && d.kept?.length).map(({ target, kept = [] }) => {
    const say = sayable(kept[0]);
    return `${kept.map(n => `「${n}」`).join('')}里也有“${target}”，已先保留。` +
      (say ? `要一起去掉，请说“去掉${say}”。` : '要一起去掉，请说明去掉哪一个。');
  }).join('');
}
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
export const reintroducesExcluded = (spec: DesktopDesignSpec, decisions: DesignDecision[]): boolean =>
  excludedComponents(spec, decisions).length > 0;

/** 规格里涉及被排除对象的组件：组件名称和对应的对象，用于判定和提示。 */
function excludedComponents(spec: DesktopDesignSpec, decisions: DesignDecision[]): Array<{ name: string; target: string }> {
  const targets = exclusions(decisions);
  const about = (name: string, values: unknown, ts: Exclusion[]) => {
    const t = ts.find(x => strings(values).some(s => mentions(s, x)));
    return t ? [{ name, target: t.target }] : [];
  };
  return [
    ...[...spec.sections, ...spec.metrics].flatMap(s => about(s, s, targets)),
    // 区块看它显示什么（名称、字段路径、列、计算、实参），不看接口名：
    // 名称里带 OEE 的接口可以继续为其他区块提供数据。
    // 例外的区块（“恢复产量趋势”、先保留的组合图）要显示它自己的字段，所以整块放行；其他区块仍不能用这些字段。
    ...spec.blocks.flatMap(b => about(b.label, [b.id, b.label, b.path, b.columns, b.derived, b.chart, b.arguments],
      targets.filter(t => !isRestored(b.label, t)))),
    // 接口实参与使用它的区块一致，例外区块的实参同样放行。
    ...spec.bindings.flatMap(b => {
      const args = about(b.label, b.arguments, targets.filter(t => !spec.blocks.some(x => sameSource(x, b) && isRestored(x.label, t))));
      return args.length || spec.blocks.some(x => sameSource(x, b)) ? args : about(b.label, [b.label, b.operationId], targets);
    }),
  ];
}

/**
 * 本轮结果被拦时的说明：点名是哪个组件，并给出能用的说法。
 * 原规格里就有的（没能自动移除），不处理会让之后每一轮都被拦，所以同时告诉用户怎么去掉。
 */
export function exclusionBlockedText(prev: DesktopDesignSpec, next: DesktopDesignSpec, decisions: DesignDecision[]): string {
  // 与排除对象同名的会自动移除，先点名移除不了的那些，免得让用户重复刚说过的话
  const same = (f: { name: string; target: string }) => Number(sameItem(compact(f.name), f.target));
  const stuck = excludedComponents(prev, decisions).sort((a, b) => same(a) - same(b));
  const found = stuck.length ? stuck : excludedComponents(next, decisions);
  const { name, target } = found[0];
  const say = sayable(name);
  const names = [...new Set(found.map(f => `「${f.name}」`))];
  return `${names.slice(0, 3).join('')}${names.length > 3 ? '等' : ''}涉及已排除的“${target}”，本轮未修改原规格。` +
    (stuck.length ? (say ? `要去掉它，请说“去掉${say}”；` : '要去掉它，请说明去掉哪一个；') : '') +
    `要保留，请说“恢复${say && isVariant(compact(say), target) ? say : target}”。`;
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
  const allowed = (t: Exclusion) => new Set(blocks.filter(b => isRestored(b.label, t))
    .flatMap(b => strings([b.id, b.label, b.path, b.columns, b.derived, b.chart])).flatMap(s => [s, ...s.split('.')]));
  return targets.filter(t => {
    const own = allowed(t);
    return titles.some(n => mentions(n, t)) || names.some(n => !own.has(n) && mentions(n, t));
  }).map(t => t.target);
}

// Only a standalone removal of an existing item may override a stale model echo.
// Never prune an unrelated edit or treat an old decision as a new command.
// decisions 是到本轮为止生效的全部决定，用来判断组合组件还有没有要保留的内容。
export function applyExplicitRemoval(prev: DesktopDesignSpec, text: string, revision: number,
  decisions = decisionsForTurn(prev.decisions, [{ role: 'user', text }], revision, prev)) {
  const named = new Set(parse(text, revision, specNames(prev)).filter(d => d.kind === 'exclude').map(d => d.target));
  const all = exclusions(decisions);
  const targets = all.filter(t => named.has(t.target));
  if (!targets.length) return;
  // 组合组件只有各部分都被排除才删；还含其他内容的先保留，由 keptNotice 询问用户，避免误删用户要的部分。
  const keep = (label: string) => {
    const parts = splitJoined(key(label));
    return !targets.some(t => sameItem(compact(label), t.target)) &&
      !(parts.some(p => targets.some(t => sameItem(p, t.target))) && parts.every(p => all.some(t => sameItem(p, t.target))));
  };
  const metrics = prev.metrics.filter(keep);
  const sections = prev.sections.filter(keep);
  // 保留的表格也不能继续显示被排除的列；只剩这一列时不改，由判定拦截并提示用户。
  const blocks = prev.blocks.filter(b => keep(b.label)).map(b => {
    const strict = targets.filter(t => !isRestored(b.label, t));
    const columns = b.columns?.filter(c => !strict.some(t => mentions(c.key, t) || mentions(c.label ?? '', t)));
    return columns?.length && columns.length !== b.columns?.length ? { ...b, columns } : b;
  });
  if (metrics.length === prev.metrics.length && sections.length === prev.sections.length &&
      blocks.length === prev.blocks.length && blocks.every((b, i) => b === prev.blocks[i])) return;
  // 只为被删区块服务的接口一并删除，仍被其他区块使用的保留。
  const removed = prev.blocks.filter(b => !keep(b.label));
  const bindings = prev.bindings.filter(b => !removed.some(x => sameSource(x, b)) || blocks.some(x => sameSource(x, b)));
  return dropOrphanedBindings({ ...prev, metrics, sections, blocks, bindings }, decisions.filter(d => d.kind === 'restore' || named.has(d.target)));
}
