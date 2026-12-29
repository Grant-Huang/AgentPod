/**
 * 分章长文的章节图示：章节定稿后，让模型按本章正文决定画几张、放在哪一段后面，并选图型、填内容，
 * 位置和走线由 src/shared/figureLayout.ts 计算。
 *
 * 单独成一步而不是写在正文里：正文的输出额度和修复逻辑不受影响，图画不出来也只退回步骤图示。
 */
import { BODY, FONT, SIZE, widest, wrap } from '../../src/shared/diagramLayout.ts';
import { FIGURE_NAMES, figureTexts, figureType, layoutFigure, MAIN_FIELD, parseFigureSpec, type FigureSpec } from '../../src/shared/figureLayout.ts';
import { sanitizeSvg } from '../../src/shared/svgSanitize.ts';

/** 每章最多几张图 */
export const MAX_FIGURES = 2;
/** 每章图示的输出上限；一张 12 个节点、15 条关系的图约 1200 token，按两张留余量 */
export const FIGURE_TOKENS = 4200;

/** 一张图及其位置：放在本章第 after 段之后（从 1 数）；0 表示放在正文之前作导读 */
export interface PlacedFigure { after: number; spec: FigureSpec }

/** 选图型和填内容的规则；分章写作与 Pi 讲稿共用 */
export const FIGURE_GUIDE =
  '先判断本章最值得画的内容是什么结构，再选对应的图型，不要把什么都画成方框连线：\n' +
  '- timeline：按日期、周期或项目阶段推进；只是操作步骤、排查步骤的不算。{"type":"timeline","title":"","subtitle":"","stages":[{"title":"","time":"","points":[""],"gate":"进入下一阶段的条件，没有就留空"}]}，2–6 个阶段，每个最多 4 条要点，gate 不超过 25 字\n' +
  '- compare：同一组维度下比较 2–4 个对象、做法或前后状态。{"type":"compare","title":"","subtitle":"","columns":["",""],"rows":[{"title":"维度","cells":["",""]}],"highlight":"要突出的列名，可留空"}，2–7 行；columns 只写比较对象，不含“维度”这一列，每行 cells 的个数等于 columns 的个数\n' +
  '- checks：依次过关的检查、排查或拦截，多数关有不通过的去向；title 写检查什么，detail 写通过的标准，fail 写不通过时怎么处理（没有就留空），不要写成缺陷描述。同一个对象要逐关通过、前一关不过就到不了后一关，才用它；范围内外的清单、待办和已定未定的事项、并列的要求都不是过关，用 compare 或 relation，或者不画。{"type":"checks","title":"","subtitle":"","checks":[{"title":"","detail":"","fail":"不通过怎么办"}],"result":"全部通过后的结果"}，2–8 项\n' +
  '- cycle：最后一步的结果确实回到第一步、反复进行。{"type":"cycle","title":"","subtitle":"","steps":[{"title":"","detail":""}],"center":"循环的作用"}，3–6 步\n' +
  '- relation：以上都不合适的分流汇合、层级依赖。{"type":"relation","title":"","subtitle":"","zones":[{"id":"a","title":"","beside":false,"nodes":[{"id":"n1","title":"","detail":""}]}],"edges":[{"from":"n1","to":"n2","label":"","kind":"main"}]}；' +
  '两组内容只是一一对应、不超过 7 组时用 compare，不用 relation；' +
  'zones 从上到下排，2–4 个，同级的给后一个写 beside: true；共 5–12 个节点；kind 默认用 main，确有需要才用 optional（可选）、feedback（结果回到前面的环节）、support（支撑）；对整个分区的关系直接连分区 id，每个节点至少有一条关系\n' +
  '正文说有几条就画几条，不要合并或漏掉；超过上限时换一种放得下的图型，或者不画。\n' +
  'title 用一句话写出本章判断，不超过 24 字；各项标题不超过 10 字，说明不超过 20 字，可留空。';

/** 前面各章已经画好的图：避免连续使用同一种图型、重复同一个内容 */
export type DrawnFigure = { chapter: number; spec: FigureSpec };

export function figureRequest(n: number, heading: string, paragraphs: string[], takeaway: string, steps: string[], drawn: DrawnFigure[] = [], error = ''): string {
  return (
    '为第 ' + n + ' 章「' + heading + '」配图，只返回单个 JSON 对象，不写坐标：{"figures":[{"after":段落编号,"diagram":{图的内容}}]}。\n' +
    '先通读本章，找出读者只看文字难以看清的地方，在那里配图，全章 1–' + MAX_FIGURES + ' 张。用户要求每章配图，多数章节一张就够；只有两处讲的是不同内容、各自都需要图时才画两张。' +
    'after 是正文里方括号中的段落编号，图会紧跟在那一段后面：选图所解释的内容刚讲完的那一段，不要一律放到章末；概括全章的图可以写 0，放在正文之前作导读。每张图只画它附近那部分内容。\n' +
    FIGURE_GUIDE + '\n' +
    (drawn.length
      ? '前面各章已经画过：' + drawn.map((d) => '第 ' + d.chapter + ' 章 ' + figureType(d.spec) + '「' + d.spec.title + '」').join('；') +
        '。不要重复同样的内容；几种图型都合适时，选近几章没用过的，但不要为了变化而硬套不合适的图型。\n'
      : '') +
    '只用本章正文里的内容和数字，不补充新事实，也不要把段落逐条装进图里，或把紧挨着的列表原样重画一遍；段落编号只用来定位，不要写进图里。图要让人看出对象之间的差别、因果或结构；只列出小标题、只写一问一答的图没有用。本章逐项讲了几篇、几种或几个方向的，优先用 compare 按同一组维度对照。缩写后意思要与正文一致，不要写成相反的意思。实在没有可画的内容才返回 {"figures":[]}。\n' +
    (error ? '上次的结果有这些问题，请改正后重新输出完整 JSON：' + error.slice(0, 800) + '\n' : '') +
    (steps.length > 1 ? '本章关键环节：' + steps.join(' → ') + '\n' : '') +
    '本章正文\n' + paragraphs.map((x, i) => '[' + (i + 1) + '] ' + x).join('\n\n') + (takeaway ? '\n\n结论：' + takeaway : '')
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
const bareHeading = (x: string) => /^(?:#{3,6} [^\n]+|\*\*[^*\n]{1,40}\*\*)$/.test(x.trim());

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
function diagramOf(item: any): unknown {
  const inner = item?.diagram ?? item;
  for (const type of Object.keys(MAIN_FIELD)) {
    const wrapped = inner?.[type];
    if (wrapped && typeof wrapped === 'object' && !Array.isArray(wrapped)) return { type, ...wrapped };
  }
  return inner;
}

/**
 * 校验一章的配图。有问题时抛错，让模型带着原因改一次；
 * final 为真（已经改过一次）时尽量保住能用的图：位置不对的放到章末，不合格或多出来的去掉。
 */
export function parseChapterFigures(data: any, paragraphs: string[], takeaway: string, final = false): PlacedFigure[] {
  if (data?.skip === true) return [];
  // 模型偶尔省掉外层，直接给一张图：没有位置信息，放到章末
  const items: any[] = Array.isArray(data?.figures) ? data.figures : [{ after: paragraphs.length, diagram: data }];
  const chapter = paragraphs.join('\n\n') + '\n' + takeaway;
  const errors: string[] = [];
  const placed: PlacedFigure[] = [];
  if (items.length > MAX_FIGURES) errors.push('一章最多 ' + MAX_FIGURES + ' 张图，现在是 ' + items.length + ' 张');
  items.slice(0, MAX_FIGURES).forEach((item, i) => {
    const label = '第 ' + (i + 1) + ' 张图：';
    try {
      const spec = parseChapterFigure(diagramOf(item), chapter);
      // 段落在提示里写作 [10]，模型常照抄成 "[10]"
      const digits = typeof item.after === 'string' ? /^\s*\[?\s*(\d+)\s*\]?\s*$/.exec(item.after)?.[1] : undefined;
      const wanted = digits === undefined ? item.after : Number(digits);
      const valid = Number.isInteger(wanted) && wanted >= 0 && wanted <= paragraphs.length;
      if (!valid) errors.push(label + 'after 应为 0–' + paragraphs.length + ' 的段落编号');
      const after = settleAfter(valid ? wanted : paragraphs.length, paragraphs);
      // 两张图之间至少要有一段正文，小标题不算
      const crowded = placed.some((x) => paragraphs.slice(Math.min(x.after, after), Math.max(x.after, after)).every(bareHeading));
      if (crowded) errors.push(label + '和另一张图挨在一起，请放到不同的内容后面，或只留一张');
      else placed.push({ after, spec });
    } catch (e) {
      errors.push(label + (e instanceof Error ? e.message : String(e)));
    }
  });
  if (errors.length && !(final && placed.length)) throw Error(errors.join('\n'));
  return placed.sort((a, b) => a.after - b.after);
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
  return fixedSize(sanitizeSvg(layoutFigure(spec), { idPrefix }).svg);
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
  const svg = '<svg viewBox="-8 -8 ' + (boxW + 16) + ' ' + (y - (parallel ? 12 : 26) + 16) + '" aria-label="' + esc(items.join(parallel ? '、' : ' → ')) + '" font-family="' + FONT + '">' + out.join('') + '</svg>';
  return '<figure class="diagram">' + fixedSize(sanitizeSvg(svg, { idPrefix: 'steps' + id + '-' }).svg) + '</figure>';
}

/** Markdown 成品里的图：本平台预览会自动排版显示 */
export function figureMarkdown(spec: FigureSpec): string {
  return '```diagram\n' + JSON.stringify(spec) + '\n```';
}
