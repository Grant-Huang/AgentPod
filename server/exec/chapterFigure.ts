/**
 * 分章长文的章节图示：章节定稿后，让模型按本章正文决定画几张、放在哪一段后面，并选图型、填内容，
 * 位置和走线由 src/shared/figureLayout.ts 计算。
 *
 * 单独成一步而不是写在正文里：正文的输出额度和修复逻辑不受影响，图画不出来也只退回步骤图示。
 */
import { EVERY, inChapter, UNSAID } from './figureEvidence.ts';
import { RELATIONS } from './figureChoice.ts';
import { dropHoles, sameCells, titleFits } from './figureRepair.ts';
import { sharedIn } from './overlap.ts';
import { normalizeQuote } from './sourceFidelity.ts';
import { voiced } from './polish.ts';
import { BODY, diagramCrossings, FONT, visualLength, SIZE, widest, wrap } from '../../src/shared/diagramLayout.ts';
import { COMMON_FIGURES, FIGURE_NAMES, figureTexts, figureType, layoutFigure, MAIN_FIELD, parseFigureSpec, type FigureSpec, type FigureType } from '../../src/shared/figureLayout.ts';
import { sanitizeSvg } from '../../src/shared/svgSanitize.ts';

/** 每章最多几张图；整篇写作按篇画时是每篇 */
export const MAX_FIGURES = 2;
/** 每章图示的输出上限；一张 12 个节点、15 条关系的图约 1200 token，按两张留余量 */
export const FIGURE_TOKENS = 4200;
/** 逐处附正文原句时多留的输出 */
export const QUOTE_TOKENS = 1500;

/** 一张图及其位置：放在本章第 after 段之后（从 1 数）；0 表示放在正文之前作导读 */
export interface PlacedFigure { after: number; spec: FigureSpec }

/** 选图型和填内容的规则；分章写作与 Pi 讲稿共用 */
export const FIGURE_GUIDE =
  '先判断本章最值得画的内容是什么结构，再选对应的图型，不要把什么都画成方框连线：\n' +
  '- timeline：按日期、周期或项目阶段推进；只是操作步骤、排查步骤的不算。{"type":"timeline","title":"","subtitle":"","stages":[{"title":"","time":"","points":[""],"gate":"正文写明的进入下一阶段的条件，没有就留空"}]}，2–6 个阶段，每个最多 4 条要点，gate 不超过 25 字；gate 只写“满足什么才能进入下一阶段”，这一阶段的效果、特点写进 points；各阶段的 title 和 time 都不能重复\n' +
  '- compare：同一组维度下比较 2–4 个对象、做法或前后状态；对象有 5–7 个时，把对象写成 rows、维度写成 columns。{"type":"compare","title":"","subtitle":"","columns":["",""],"rows":[{"title":"维度","cells":["",""]}],"highlight":"要突出的列名，可留空"}，2–7 行，每一格写的必须是这一行、这一列自己的内容，例如“边界”只写它自己的边界；正文没说全的列或行优先不要，确实要留的，没说的格子写“正文未说明”，不要拿别的对象或相近的内容填；columns 只写比较对象，不含“维度”这一列，每行 cells 的个数等于 columns 的个数\n' +
  '- checks：依次过关的检查、排查或拦截，多数关有不通过的去向；title 写检查什么，detail 写通过的标准，fail 写不通过时怎么处理（没有就留空），不要写成缺陷描述。同一个对象要逐关通过、前一关不过就到不了后一关，才用它；范围内外的清单、待办和已定未定的事项、并列的要求都不是过关，用 compare 或 relation，或者不画。{"type":"checks","title":"","subtitle":"","checks":[{"title":"","detail":"","fail":"不通过怎么办"}],"result":"全部通过后的结果"}，2–8 项\n' +
  '- cycle：原文写明最后一步的结果回到第一步、反复进行；几种情形各用一种做法、只有先后没有回头的都不算。{"type":"cycle","title":"","subtitle":"","steps":[{"title":"","detail":""}],"center":"循环的作用"}，3–6 步\n' +
  '- relation：以上都不合适的分流汇合、层级依赖。{"type":"relation","title":"","subtitle":"","zones":[{"id":"a","title":"","beside":false,"nodes":[{"id":"n1","title":"","detail":""}]}],"edges":[{"from":"n1","to":"n2","label":"","kind":"main"}]}；' +
  '两组内容只是一一对应、不超过 7 组时，或者一个起点分到五项以上再汇到一处时，用 compare，不用 relation；' +
  'zones 从上到下排，2–4 个，同级的给后一个写 beside: true；共 5–12 个节点；kind 默认用 main，确有需要才用 optional（可选）、feedback（只用于正文写明结果回到前面的环节，不能表示对比、差别或相反）、support（支撑）；对整个分区的关系直接连分区 id，每个节点至少有一条关系\n' +
  '正文说有几条就画几条，不要合并或漏掉；超过上限时换一种放得下的图型，或者不画。\n' +
  'title 用一句话写出本章判断，不超过 24 字；各项标题不超过 10 字，说明不超过 20 字，可留空。';

/** 整篇写作才用的图型说明，按候选给 */
const MORE_GUIDE: Partial<Record<FigureType, string>> = {
  parallel: '- parallel：几件事同时进行、交替进行或互相重叠。{"type":"parallel","title":"","subtitle":"","lanes":[{"title":"谁或什么事","bars":[{"from":1,"to":2,"text":"做什么"}]}]}，2–4 条横道，每条 1–4 段；from、to 是先后位置（1–8 的整数，含两端），位置相同就是同时进行，只表示先后和重叠，不要按时长算，也不写正文没有的时间；同一条横道里的几段不能重叠。text 不超过 10 字',
  layers: '- layers：正文明确说哪一层在下、哪一层在上。{"type":"layers","title":"","subtitle":"","layers":[{"title":"","detail":"这一层是什么"}]}，从最下面一层写起，2–6 层',
  bypass: '- bypass：原来要一步步走，另有一条路跳过中间几步。{"type":"bypass","title":"","subtitle":"","route":[{"title":"","detail":""}],"detour":{"from":1,"to":4,"title":"旁路叫什么","detail":"怎样绕过"}}，route 按先后写原来的 3–7 步；from、to 是旁路从第几步出发、接到第几步，中间的就是被绕过的，至少隔一步',
  tree: '- tree：正文明确说一类东西分成几种，或由几部分组成。{"type":"tree","title":"","subtitle":"","root":"总类","branches":[{"title":"","items":["这一支下的各项"]}]}，2–6 支，每支最多 5 项，没有就空',
};
/** 动笔画之前按内容选图型的一句话 */
const WHEN: Record<FigureType, string> = {
  compare: '几个对象在同样几个方面有什么不同，用 compare', relation: '谁影响谁、谁传给谁、原因怎样一层层变成结果，用 relation', timeline: '先做什么后做什么、分几个阶段，用 timeline',
  cycle: '最后一步的结果又回到开头，用 cycle', checks: '一关一关通过才往下走，用 checks', parallel: '几件事同时或交替进行，用 parallel', layers: '一层叠在另一层上，用 layers', bypass: '跳过中间几步另走一条路，用 bypass', tree: '一个总类分几支，用 tree',
};
/** 这几种图型要正文写明是这种结构，抄出那句原文才能画 */
export const PROOF: Partial<Record<FigureType, string>> = { cycle: '最后一步回到开头', parallel: '同时、交替或重叠进行', layers: '哪一层在下、哪一层在上', bypass: '绕过或跳过中间几步', tree: '分成几种或由几部分组成' };
export const PROOF_RULE = Object.entries(PROOF).map(([type, x]) => type + ' 抄写明“' + x + '”的').join('，');

/** 大模型写作用的图型说明：关系图不再当作最后的选择，也画得更小；只给候选的几种 */
const quotedGuide = (types: FigureType[]): string => {
  const rows = QUOTED_GUIDE.split('\n');
  const isType = (l: string) => COMMON_FIGURES.some((t) => l.startsWith('- ' + t + '：'));
  const [first, last] = [rows.findIndex(isType), rows.length - 1 - [...rows].reverse().findIndex(isType)];
  const own = types.map((t) => MORE_GUIDE[t] ?? rows.find((l) => l.startsWith('- ' + t + '：'))!);
  return [...rows.slice(0, first), ...own, ...rows.slice(last + 1)].join('\n').replace(COMMON_WHEN, types.map((t) => WHEN[t]).join('；') + '。');
};
const COMMON_WHEN = (['compare', 'relation', 'timeline', 'cycle', 'checks'] as const).map((t) => WHEN[t]).join('；') + '。';
const QUOTED_GUIDE = FIGURE_GUIDE.replace('relation：以上都不合适的分流汇合、层级依赖', 'relation：谁影响谁、谁传给谁、原因一层层变成结果，以及分流汇合、层级依赖').replace('共 5–12 个节点', '共 4–8 个节点')
  .replace('"nodes":[{"id":"n1","title":"","detail":""}]', '"nodes":[{"id":"n1","title":""}]') +
  '\n选图型前先判断要画的内容在讲什么：' + COMMON_WHEN +
  '内容讲的是传递、因果、先后或往复时，不要拆成表格；内容本来就是逐项对照的，也不要为了变化硬画别的。relation 只画主干，每条连线都是正文写明的，不求画全；每个框都要有连线，框里只写名称，不写说明，解释留给正文；名称本身就要让人看懂是哪一样东西，不要只写“编码”“传输”；分区名只写类别，不写结论。正文说每一处都会发生的，不要只标在其中一条线或一个框上，标不全就不画。' +
  '连线的 label 逐字抄 source 里的用词，“可以”“可能”“不”这类字一起抄；抄不全就留空，只留线。箭头表示走向：两样东西“不等于”“不同于”“不是”的，不要用箭头，改用 compare；表示绕过某一部分的线，要从那部分之前直接连到之后，不能指进被绕过的部分。不是正文写明可选的，不用 optional。\n' +
  'timeline 不写实验、测试得到的数字（延迟、准确率、倍数等），只写做了什么、改变了什么；写了年份或月份的，按时间先后排。\n' +
  '抄上正文原句，供后面核对参考：compare 每行加 "sources"，与 cells 一一对应；relation 每条 edges 加 "source"；逐字抄正文，不改写。一格概括了几句的写成数组。\n' +
  'compare 只放正文逐项都说到的行和列，不留“正文未说明”；格子要符合行名和列名，“起点”“原因”“条件”这类的只写起点、原因、条件本身，不写整个过程或结果；同一行各格说同一件事，每格单独读也完整，不以“这”“它”“又”开头，不把行名、列名换个说法再说一遍；副标题点到的维度都要在表里。\n';

/** 前面各章已经画好的图：避免连续使用同一种图型、重复同一个内容 */
export type DrawnFigure = { chapter: number; spec: FigureSpec };

export function figureRequest(n: number, heading: string, paragraphs: string[], takeaway: string, steps: string[], drawn: DrawnFigure[] = [], error = '', /** note 是重画时用户的意见；most 是还能画几张；quoted 为大模型写作：图型说明更细，要附正文原句 */ again: { note?: string; most?: number; quoted?: boolean; /** 筛选过的候选图型；不写就是常用的五种 */ types?: FigureType[]; /** 各章标过的关系，见 markedNote */ marked?: string; /** 整篇一次规划：篇名，以及各章从第几段开始（从 0 数）、叫什么 */ piece?: { name: string; starts: { at: number; heading: string }[] } } = {}): string {
  const most = again.most ?? MAX_FIGURES;
  const piece = again.piece;
  const rules = (
    (piece
      ? '为' + piece.name + '配图，只返回单个 JSON 对象，不写坐标：{"plan":[{"what":"要画什么","quote":"讲这个内容的正文原句","type":"图型","why":"为什么用图比看文字清楚、为什么是这种图型"}],"figures":[{"after":段落编号,"diagram":{图的内容}}]}。\n' +
        '先通读整篇，挑出读者只看文字最难看清的 1–2 处写进 plan，再照 plan 逐处画，plan 和 figures 一一对应。整篇至少画 1 张，最多 ' + most + ' 张；一处就够时只画 1 张，不要为了凑数画第二张，也不必每章都有图。'
      : '为第 ' + n + ' 章「' + heading + '」配图，只返回单个 JSON 对象，不写坐标：{"figures":[{"after":段落编号,"diagram":{图的内容}}]}。\n' +
        '先通读本章，找出读者只看文字难以看清的地方，在那里配图，' + (most === 1 ? '只画 1 张。' : '全章 1–' + most + ' 张，多数章节一张就够；只有两处讲的是不同内容、各自都需要图时才画两张。')) +
    'after 是正文里方括号中的段落编号，图会紧跟在那一段后面：选图所解释的内容刚讲完的那一段，不要一律放到章末；概括全章的图可以写 0，放在正文之前作导读。每张图只画它附近那部分内容。\n' +
    (again.quoted ? (again.types ? quotedGuide(again.types) : QUOTED_GUIDE) : FIGURE_GUIDE + '\n') +
    (again.types ? '只能用上面这几种图型。都表达不了要画的关系时，返回 {"plan":[],"figures":[],"need":"关系"}，need 只能写' + RELATIONS.map((x) => x.name).join('、') + '中的一种，会换一种合适的图型再画。\n' + (again.marked ?? '') : '') +
    (drawn.length
      ? '前面各章已经画过：' + drawn.map((d) => '第 ' + d.chapter + ' 章 ' + figureType(d.spec) + '「' + d.spec.title + '」').join('；') +
        '。不要重复同样的内容' + (again.quoted ? '' : '；几种图型都合适时，选近几章没用过的，但不要为了变化而硬套不合适的图型') + '。\n'
      : '') +
    (again.note ? '用户对这一章的图提了意见，必须照做，但意见里的措辞不要写进图里：' + again.note + '\n' : '') +
    (again.types?.some((t) => PROOF[t]) ? '画 ' + again.types.filter((t) => PROOF[t]).join('、') + ' 时，在 diagram 里另写 "back"：逐字抄正文里写明这种结构的那句原文，' + again.types.filter((t) => PROOF[t]).map((t) => t + ' 抄写明“' + PROOF[t] + '”的').join('，') + '；抄不出就不要用这种图型。\n'
      : '画 cycle 时，在 diagram 里另写 "back"：逐字抄正文里写明“最后一步回到第一步”的那句原文；抄不出就不要画 cycle。\n') +
    '原因、动力、结果这类因果，只写正文明说的，不要自己归因。图里直接写内容，不写“正文举的例子”“本章”“资料中”这类谈稿子的话。只用本章正文里的内容和数字，不补充新事实：正文只说几类对象应当不同、没说各自怎样的，不要替它填出来，换别的内容画。正文已有表格的，不要把同一张表再画一遍。正文写“理论上”“可能”的，图里保留。不要把段落逐条装进图里，或把紧挨着的列表原样重画一遍；段落编号只用来定位，不要写进图里。图要让人看出对象之间的差别、因果或结构；只列出小标题、只写一问一答的图没有用。' + (again.quoted ? '本章逐项讲了几篇、几种或几个方向，彼此又没有写明关系的，用 compare 按同一组维度对照。' : '本章逐项讲了几篇、几种或几个方向的，优先用 compare 按同一组维度对照。') + '图名和副标题里说几个、几层、几级的，要和图里画出来的数量一致。缩写后意思要与正文一致，不要写成相反的意思。' + (piece ? '' : '实在没有可画的内容才返回 {"figures":[]}。') + '\n'
  );
  // 规则里说的“本章”，按篇画时指整篇
  return (
    (piece ? rules.replaceAll('本章', '本篇') : rules) +
    (error ? '上次的结果有这些问题，请改正后重新输出完整 JSON：' + error.slice(0, 800) + '\n' : '') +
    (steps.length > 1 ? '本章关键环节：' + steps.join(' → ') + '\n' : '') +
    (piece ? '全篇正文（段落连续编号）\n' : '本章正文\n') + paragraphs.map((x, i) => (piece?.starts.find((s) => s.at === i) ? '—— ' + piece.starts.find((s) => s.at === i)!.heading + ' ——\n' : '') + '[' + (i + 1) + '] ' + x).join('\n\n') + (takeaway ? '\n\n结论：' + takeaway : '')
  );
}

/** 接着前面的图看，出现连续三张同一种图型时，返回请模型重选的理由；否则为空 */
export function repeatedFigure(figures: PlacedFigure[], drawn: DrawnFigure[]): string {
  const types = [...drawn.slice(-2), ...figures].map((d) => figureType(d.spec));
  const type = types.find((t, i) => i >= 2 && t === types[i - 1] && t === types[i - 2]);
  if (!type) return '';
  return '连续三张都是' + FIGURE_NAMES[type] + '（' + type + '）。请重新判断内容的结构，有更合适的图型就换；确认上次的最合适时返回 {"figures":[]}，会沿用上次的图。';
}

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.、)])\s/;
/** 只有小标题、没有正文的段落；整段加粗的一行也当小标题 */
export const bareHeading = (x: string) => /^(?:#{3,6} [^\n]+|\*\*[^*\n]{1,40}\*\*)$/.test(x.trim());

/** 图不能隔开小标题与正文、引出语与它引出的内容，也不能插在列表中间；遇到时顺延到后面最近的合适位置 */
export function settleAfter(after: number, paragraphs: string[]): number {
  let at = after;
  while (at > 0 && at < paragraphs.length) {
    const here = paragraphs[at - 1];
    const last = here.trim().split('\n').at(-1)!;
    // 总标题或引出语后面紧接下一级小标题：两者之间正适合放总览图
    if (bareHeading(paragraphs[at])) break;
    if (!bareHeading(last) && !/[：:]\**$/.test(last) && !(LIST_ITEM.test(last) && LIST_ITEM.test(paragraphs[at]))) break;
    at++;
  }
  return at;
}

/** 取出一项里的图：模型偶尔不写 diagram、把字段直接放在外层，或者多包一层图型名 */
export function diagramOf(item: any): unknown {
  const inner = item?.diagram ?? item;
  for (const type of Object.keys(MAIN_FIELD)) {
    const wrapped = inner?.[type];
    if (wrapped && typeof wrapped === 'object' && !Array.isArray(wrapped)) return { type, ...wrapped };
  }
  return inner;
}

/** 段落在提示里写作 [10]，模型常照抄成 "[10]"；写错的返回 undefined */
export function positionOf(value: unknown, paragraphs: string[]): number | undefined {
  const digits = typeof value === 'string' ? /^\s*\[?\s*(\d+)\s*\]?\s*$/.exec(value)?.[1] : undefined;
  const wanted = digits === undefined ? value : Number(digits);
  return Number.isInteger(wanted) && (wanted as number) >= 0 && (wanted as number) <= paragraphs.length ? wanted as number : undefined;
}
/** 图放在第几段后；位置写错的放到章末 */
export const placeAfter = (value: unknown, paragraphs: string[]): number => settleAfter(positionOf(value, paragraphs) ?? paragraphs.length, paragraphs);

/**
 * 校验一章的配图（小模型写作；大模型写作见 figureReview.ts）。有问题时抛错，让模型带着原因改一次；
 * final 为真（已经改过一次）时尽量保住能用的图：位置不对的放到章末，不合格或多出来的去掉。
 */
export function parseChapterFigures(data: any, paragraphs: string[], takeaway: string, final = false): PlacedFigure[] {
  if (data?.skip === true) return [];
  // 模型偶尔省掉外层，直接给一张图：没有位置信息，放到章末
  const items: any[] = Array.isArray(data?.figures) ? data.figures : [{ after: paragraphs.length, diagram: data }];
  const chapter = paragraphs.join('\n\n') + '\n' + takeaway;
  const errors: string[] = [];
  const placed: PlacedFigure[] = [];
  // 多给了几张时取前面合格的，不整批退回
  if (items.length > MAX_FIGURES) errors.push('一章最多 ' + MAX_FIGURES + ' 张图，现在是 ' + items.length + ' 张');
  items.forEach((item, i) => {
    if (placed.length >= MAX_FIGURES) return;
    const label = '第 ' + (i + 1) + ' 张图：';
    try {
      const raw: any = diagramOf(item);
      const spec = settleBlanks(withoutFalseGates(parseChapterFigure(raw, chapter), chapter));
      const poor = missingItems(spec) || falseCycle(spec, raw?.back ?? item?.back, [...paragraphs, takeaway]) || sameStages(spec) || falseFeedback(spec) || tangled(spec) || sameTable(spec, paragraphs) || invented(spec, chapter) || figureTalk(spec, chapter) || (final ? '' : twinRows(spec));
      if (poor) throw Error(poor);
      if (positionOf(item.after, paragraphs) === undefined) errors.push(label + 'after 应为 0–' + paragraphs.length + ' 的段落编号');
      const after = placeAfter(item.after, paragraphs);
      // 两张图之间至少要有一段正文，小标题不算
      const crowded = placed.some((x) => paragraphs.slice(Math.min(x.after, after), Math.max(x.after, after)).every(bareHeading));
      if (crowded) errors.push(label + '和另一张图挨在一起，请放到不同的内容后面，或只留一张');
      else placed.push({ after, spec });
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      // 名称太长时给出正文里现成的短说法，免得三次都卡在同一条
      const short = /超过 \d+ 个字/.test(why) ? shortNames(paragraphs) : [];
      errors.push(label + why + (short.length ? '。可以换成正文小标题里的说法，全名放进单元格或说明：' + short.join('、') : ''));
    }
  });
  const spared = items.length > MAX_FIGURES && placed.length === MAX_FIGURES;
  if (errors.length && !spared && !(final && placed.length)) throw Error(errors.join('\n'));
  return placed.sort((a, b) => a.after - b.after);
}

/** 小标题去掉序号、括号里的全名后剩下的短说法 */
const shortNames = (paragraphs: string[]): string[] => [...new Set(paragraphs.flatMap((x) => x.split('\n')).flatMap((l) => {
  const head = /^\s*#{3,6}\s+(.+)$/.exec(l)?.[1] ?? '';
  return [head.replace(/\*\*/g, '').replace(/^(?:第?[一二三四五六七八九十\d]+[、.．)）]\s*)/, '').split(/[：:（(]|——/)[0].trim()].filter((x) => x && visualLength(x) <= 12);
}))].slice(0, 10);
/** 图里谈稿子、资料的话；“正文字号”“资料中心”这类真内容不算，本章正文里原有的说法也不算 */
const META = /正文(?:里|中)?(?:所|已|没有?|未)?(?:举|提到?|给出?|说|写|讲|列)|正文(?:里|中)?的(?:例子|说法|内容)|本章(?!程)|本讲(?!义)|这一章|上文|前文|(?:资料|附件|原文)(?:里|中(?!心))/;
export function figureTalk(spec: FigureSpec, chapter: string): string {
  const own = new Set([...chapter.matchAll(new RegExp(META, 'g'))].map((m) => m[0]));
  const talk = figureTexts(spec).filter((x) => x !== UNSAID).flatMap((x) => { const hit = META.exec(x)?.[0]; return (hit && !own.has(hit)) || voiced(x).some((y) => !chapter.includes(y)) ? [x] : []; });
  return talk.length ? '图里在谈稿子或资料本身：「' + talk.slice(0, 4).join('」「') + '」。改成直接写内容' : '';
}
/** 连线太乱的关系图：分到五项以上再汇到一处的必然绕行；其余按最好的摆法数交叉 */
export function tangled(spec: FigureSpec): string {
  if (!('edges' in spec)) return '';
  const next = (id: string) => new Set(spec.edges.filter((e) => e.from === id).map((e) => e.to));
  const hub = [...new Set(spec.edges.map((e) => e.from))].some((id) => {
    const out = [...next(id)];
    return out.length >= 5 && out.some((x) => [...next(x)].some((to) => out.filter((y) => next(y).has(to)).length >= 5));
  });
  if (hub) return '一个起点分到五项以上、再汇到一处，连线会绕行交叉。改用 compare：各项写成 rows，每项的特点、前提写成 columns';
  const crossings = diagramCrossings({ ...spec, tidy: true });
  return crossings > 2 ? '连线有 ' + crossings + ' 处交叉，看不清。减少关系，或改用 compare' : '';
}
/** 模型表示“正文没说”的各种写法；“无”“没有”可能就是真内容，不算 */
const BLANK = /^(?:(?:正文|原文|资料|文中)(?:中|里)?(?:未|没有?|无)(?:明确)?(?:说明|说|写明|写|提及|提到|给出|涉及|展开)?|未(?:说明|提及|提到|写明)|[-—–/]+)?$/;
/**
 * 对照表里正文没说的格子写“正文未说明”，不逼模型填满。空了一半以上的行、空了一半的列没有对照价值，去掉；
 * 去掉后不足两行两列的退回。副标题说“每个都有”而表里有空的，去掉副标题
 */
function settleBlanks(spec: FigureSpec): FigureSpec {
  if (!('rows' in spec)) return spec;
  let rows = spec.rows.map((r) => ({ ...r, cells: r.cells.map((c) => (BLANK.test(c.trim()) ? UNSAID : c)) }));
  // 各格说的一样的行对照不出差别，能去就去
  const same = rows.map((r) => sameCells(r.cells));
  const empty = (r: number, c: number) => rows[r].cells[c] === UNSAID;
  if (!rows.some((r, i) => same[i] || r.cells.includes(UNSAID))) return spec;
  // 去掉有空格子的行或列后仍留得下一半以上内容的，成品里就不出现“正文未说明”
  const whole = dropHoles({ ...spec, rows }, (r, c) => same[r] || empty(r, c)) ?? dropHoles({ ...spec, rows }, empty);
  if (whole && whole.rows.length * whole.columns.length * 2 >= rows.length * spec.columns.length) return whole;
  if (!rows.some((r) => r.cells.includes(UNSAID))) return spec;
  // 先去掉几乎全空的行，免得它把各列都拖成空的
  rows = rows.filter((r) => r.cells.filter((c) => c === UNSAID).length * 2 <= r.cells.length);
  const keep = spec.columns.map((_, i) => rows.filter((r) => r.cells[i] === UNSAID).length * 2 < rows.length);
  const columns = spec.columns.filter((_, i) => keep[i]);
  if (rows.length < 2 || columns.length < 2) throw Error('对照表里正文没说的格子太多，撑不起一张表。换正文逐项说到的维度，或换别的内容画');
  rows = rows.map((r) => ({ ...r, cells: r.cells.filter((_, i) => keep[i]) }));
  const partial = rows.some((r) => r.cells.includes(UNSAID));
  if (partial && EVERY.test(spec.title)) throw Error('图名说「' + spec.title + '」，表里却有正文没说的格子。去掉没说全的那一列或那一行，或改图名');
  const next = { ...spec, columns, rows, highlight: columns.includes(spec.highlight) ? spec.highlight : '', subtitle: partial && EVERY.test(spec.subtitle) ? '' : spec.subtitle };
  // 上面两种取法都因为图名的数量没用成的，走到这里去掉几行几列，同样要对得上（实测：删成三列，图名仍写“四个层次”）
  if (!titleFits(spec, next)) throw Error('去掉正文没说的行列后，图名「' + spec.title + '」说的数量对不上。补上正文写明的内容，或改图名');
  return next;
}
/** 正文写明结果回到前面的说法 */
const RETURNS = /回到|返回|回流|反馈|循环|闭环|反复|周而复始|下一轮|新一轮|再次|重新|迭代|又(?:从|会|进入|开始)/;
/** 循环图要抄出正文里“最后一步回到第一步”的原句，由代码核对；找不到的多半是并列的几种情形 */
function falseCycle(spec: FigureSpec, back: unknown, paragraphs: string[]): string {
  if (!('steps' in spec)) return '';
  const quote = typeof back === 'string' ? back : '';
  const named = /循环|闭环|周而复始/.test(quote) || sharedIn(spec.steps[0].title, quote) >= 0.5;
  if (RETURNS.test(quote) && named && inChapter(quote, paragraphs)) return '';
  return '循环图要在 back 里逐字抄出正文写明“最后一步回到第一步”的那句原文，' + (quote ? '现在抄的「' + quote.slice(0, 40) + '」在正文里找不到，或没有说回到「' + spec.steps[0].title + '」' : '现在没有写') +
    '。正文没有这样一句就不是循环：几种情形各用一种做法的用 compare，只有先后的用 timeline 或 relation';
}
const CONDITION = /条件|前提|才能|才可以|才会|之后才|达到|达标|满足|通过|合格|验收|完成.{0,6}后|一旦|直到/;
/** 正文里有哪句话写了这个条件才留着；写的是效果或特点的去掉，最后一个阶段后面没有下一阶段，也去掉 */
function withoutFalseGates(spec: FigureSpec, chapter: string): FigureSpec {
  if (!('stages' in spec)) return spec;
  const stated = chapter.split(/[。！？\n]/).filter((x) => CONDITION.test(x));
  return { ...spec, stages: spec.stages.map((s, i) => (s.gate && (i === spec.stages.length - 1 || !stated.some((x) => sharedIn(s.gate, x) >= 0.5)) ? { ...s, gate: '' } : s)) };
}
/** 两个阶段同名，或写着同一个时间说明（同一年、同一天可以） */
export function sameStages(spec: FigureSpec): string {
  if (!('stages' in spec)) return '';
  const twice = (list: string[]) => list.map(normalizeQuote).find((x, i, all) => x && all.indexOf(x) < i);
  const same = twice(spec.stages.map((s) => s.title)) ?? twice(spec.stages.map((s) => (/\d/.test(s.time) ? '' : s.time)));
  return same ? '有两个阶段都写「' + same + '」，分不清先后。改成各自的名称；本来不是先后阶段的，换图型' : '';
}
/** 反馈线要真的绕得回去：从终点沿别的线走不回起点的，多半是拿虚线表示对比或差别 */
export function falseFeedback(spec: FigureSpec): string {
  if (!('edges' in spec)) return '';
  const zoneOf = new Map(spec.zones.flatMap((z) => z.nodes.map((n) => [n.id, z.id] as const)));
  const inside = (id: string) => [id, ...(zoneOf.has(id) ? [zoneOf.get(id)!] : [...zoneOf].filter(([, z]) => z === id).map(([n]) => n))];
  const ahead = spec.edges.filter((e) => e.kind !== 'feedback');
  const reaches = (from: string, to: string) => {
    const seen = new Set(inside(from));
    for (const id of seen) for (const e of ahead) if (inside(e.from).includes(id)) inside(e.to).forEach((x) => seen.add(x));
    return inside(to).some((x) => seen.has(x));
  };
  const wrong = spec.edges.filter((e) => e.kind === 'feedback' && (/不同|相反|区别|差[别异距]|对比|而非|不是/.test(e.label) || !reaches(e.to, e.from)));
  return wrong.length ? '反馈线「' + wrong.map((e) => e.label || e.from + '→' + e.to).join('」「') + '」不是结果回到前面的环节。反馈只表示结果回流；对比、差别用 compare 画' : '';
}
/** 对照表里两行说的是同一件事 */
export function twinRows(spec: FigureSpec): string {
  if (!('rows' in spec)) return '';
  for (const [k, a] of spec.rows.entries()) for (const b of spec.rows.slice(k + 1)) {
    const same = a.cells.every((x, i) => x !== UNSAID && normalizeQuote(x).length >= 4 && Math.min(sharedIn(x, b.cells[i]), sharedIn(b.cells[i], x)) >= 0.7);
    if (same) return '「' + a.title + '」和「' + b.title + '」两行内容几乎一样，合成一行或换一个维度';
  }
  return '';
}
/** 对照表的各行（或各列）就是正文里某张表的各行：等于把表重画一遍 */
export function sameTable(spec: FigureSpec, paragraphs: string[], /** 只取其中两三个维度提炼的算另一张图 */ distill = false): string {
  if (!('rows' in spec)) return '';
  const tables = paragraphs.join('\n').split(/\n(?!\s*\|)/).map((x) => x.split('\n').filter((l) => /^\s*\|/.test(l))).filter((x) => x.length > 2).map((rows) => ({ names: rows.map((l) => normalizeQuote(l.split('|')[1] ?? '')).filter(Boolean), dims: rows[0].split('|').filter((x) => x.trim()).length - 1 }));
  const same = [{ names: spec.rows.map((r) => r.title), dims: spec.columns.length }, { names: spec.columns, dims: spec.rows.length }].some(({ names, dims }) => {
    const own = names.map(normalizeQuote);
    return tables.some((t) => !(distill && dims <= 3 && dims < t.dims) && own.filter((v) => t.names.includes(v)).length >= Math.max(3, own.length * 0.7));
  });
  return same ? '正文里已经有这张表，不要重画。' + (distill ? '只取其中两三个最能看出差别的维度，或' : '') + '换本章别的内容画' : '';
}
/** 图里的字在正文里几乎找不到的各处；太短的看不出来 */
export const unfamiliar = (spec: FigureSpec, chapter: string): string[] => figureTexts(spec).slice(2).filter((x) => x !== UNSAID && normalizeQuote(x).length >= 4 && sharedIn(x, chapter) < 0.34);
function invented(spec: FigureSpec, chapter: string): string {
  const strange = unfamiliar(spec, chapter);
  const all = figureTexts(spec).slice(2).filter((x) => normalizeQuote(x).length >= 4).length;
  return strange.length >= 4 && strange.length >= all * 0.4 ? '图里这些内容在正文里找不到：' + strange.slice(0, 6).join('、') + '。只画正文写明的内容，正文撑不起这张图就换别的内容' : '';
}

const DIGITS = '零一二三四五六七八九十';
/** “七”“十二”“7”→ 数值；只处理 20 以内，图里的条目不会更多 */
const countOf = (s: string): number => {
  if (/^\d+$/.test(s)) return Number(s);
  const n = [...s.replace('两', '二')].map((c) => DIGITS.indexOf(c));
  return n.length === 1 ? n[0] : n[0] === 10 ? 10 + n[1] : NaN;
};
/** 图名里说的条目数。“第三条”是序号，“五条产线”数的是产线，都不算 */
const CLAIMED = /(?<![第\d.零一二三四五六七八九十])(\d{1,2}|十?[一二两三四五六七八九]|十)\s*(?:[条项步关道](?!产线|生产线)|个?(?:阶段|环节|步骤)|个(?:检查|动作|关口))/g;

/** 图名说有 N 条、图里却不到 N 条：多半是放不下时合并或漏掉了。关系图的条目不好数，不查 */
function missingItems(spec: FigureSpec): string {
  const count = 'checks' in spec ? spec.checks.length : 'steps' in spec ? spec.steps.length : 'stages' in spec ? spec.stages.length
    : 'rows' in spec ? Math.max(spec.rows.length, spec.columns.length) : Infinity;
  const claim = [...spec.title.matchAll(CLAIMED)].find((m) => countOf(m[1]) > count);
  return claim ? '图名写的是「' + claim[0] + '」，图里只有 ' + count + ' 项。请逐条补全，不要合并；放不下就换图型，图名数的不是这些项目时改写图名' : '';
}

const NUMBER = /\d+(?:[.,]\d+)*%?/g;

/** 校验模型给的图；图里出现正文没有的数字时拒绝，不让图带进编造的数据 */
export function parseChapterFigure(data: unknown, chapter: string): FigureSpec {
  const spec = parseFigureSpec(data);
  const words = figureTexts(spec);
  const known = new Set(chapter.match(NUMBER) ?? []);
  // 一位数多是序号或层级编号，不当作数据核对
  const invented = [...new Set(words.flatMap((w) => w.match(NUMBER) ?? []))].filter((x) => x.length > 1 && !known.has(x));
  if (invented.length) throw Error('图里的数字在本章正文中找不到：' + invented.slice(0, 6).join('、'));
  const missing = missingItems(spec);
  if (missing) throw Error(missing);
  if ('edges' in spec && !spec.edges.length) throw Error('图里没有任何关系（edges 为空）');
  return spec;
}

/**
 * 排版并净化成可内联的 SVG，id 加前缀避免同页多图串用。
 * 图宽写成正文字号的倍数（em）：字号始终是正文的固定比例，不随图宽或屏幕缩放，各图一致。窄屏放不下时由外层横向滚动。
 */
export function figureSvg(spec: FigureSpec, idPrefix: string): string {
  return fixedSize(sanitizeSvg(layoutFigure('edges' in spec ? { ...spec, tidy: true } : spec), { idPrefix }).svg);
}
const fixedSize = (svg: string): string => svg.replace(/max-width:(\d+)px;/, (_, w) => {
  const em = Math.round(Number(w) / BODY * 1000) / 1000 + 'em;';
  return 'max-width:' + em + 'min-width:' + em;
});

/** HTML 成品里的图；id 在同一页面里不能重复 */
export function figureHtml(spec: FigureSpec, id: string): string {
  return '<figure class="diagram">' + figureSvg(spec, 'fig' + id + '-') + '</figure>';
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** 关系图没画成时由代码画的简单图：竖排方框，宽度随文字收缩，字号与其他图型一致；parallel 为真表示各项并列，不连箭头 */
export function stepsHtml(items: string[], id: string, parallel = false): string {
  // 带说明的各项靠左排，读起来像对照卡片；只有短语时居中
  const wordy = items.some((x) => x.length > 32);
  const size = SIZE.main;
  const line = Math.round(size * 1.5);
  // 竖排的图窄一点不影响阅读，宽度按手机正文栏（约 350）定，手机上不用横向滚动
  const texts = items.map((x) => wrap(x, size, 296));
  const boxW = Math.ceil(Math.max(240, 36 + widest(texts, size)));
  const mid = boxW / 2;
  const out: string[] = [];
  let y = 0;
  texts.forEach((lines, i) => {
    const height = lines.length * line + 22;
    if (i && !parallel) out.push('<path d="M' + mid + ' ' + (y - 24) + 'V' + (y - 8) + '" stroke="#096962" stroke-width="2"/><polygon points="' + (mid - 6) + ',' + (y - 9) + ' ' + (mid + 6) + ',' + (y - 9) + ' ' + mid + ',' + (y - 1) + '" fill="#096962"/>');
    out.push('<rect x="0" y="' + y + '" width="' + boxW + '" height="' + height + '" rx="8" fill="#dcf2ec" stroke="#096962"/>');
    lines.forEach((l, k) => out.push('<text x="' + (wordy ? 18 : mid) + '" y="' + (y + 11 + size + k * line) + '" text-anchor="' + (wordy ? 'start' : 'middle') + '" font-size="' + size + '" fill="#163348">' + esc(l) + '</text>'));
    y += height + (parallel ? 12 : 26);
  });
  // 说明文字太长会被净化拦下；读屏时有开头几项就够，完整内容在框里
  const label = items.join(parallel ? '、' : ' → ');
  const svg = '<svg viewBox="-8 -8 ' + (boxW + 16) + ' ' + (y - (parallel ? 12 : 26) + 16) + '" aria-label="' + esc(label.length > 200 ? label.slice(0, 200) + '…' : label) + '" font-family="' + FONT + '">' + out.join('') + '</svg>';
  return '<figure class="diagram">' + fixedSize(sanitizeSvg(svg, { idPrefix: 'steps' + id + '-' }).svg) + '</figure>';
}

/** Markdown 成品里的图：本平台预览会自动排版显示 */
export function figureMarkdown(spec: FigureSpec): string {
  return '```diagram\n' + JSON.stringify(spec) + '\n```';
}
