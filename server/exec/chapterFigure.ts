/**
 * 分章长文的章节图示：章节定稿后，让模型按本章正文选图型、填内容，
 * 位置和走线由 src/shared/figureLayout.ts 计算。
 *
 * 单独成一步而不是写在正文里：正文的输出额度和修复逻辑不受影响，图画不出来也只退回步骤图示。
 */
import { FIGURE_NAMES, figureTexts, figureType, layoutFigure, parseFigureSpec, type FigureSpec } from '../../src/shared/figureLayout.ts';
import { sanitizeSvg } from '../../src/shared/svgSanitize.ts';

/** 每章图示的输出上限；12 个节点、15 条关系的 JSON 约 1200 token，留一倍余量 */
export const FIGURE_TOKENS = 2600;

/** null 表示模型判断本章没有适合画的内容 */
export type ChapterFigure = FigureSpec | null;

/** 选图型和填内容的规则；分章写作与 Pi 讲稿共用 */
export const FIGURE_GUIDE =
  '先判断本章最值得画的内容是什么结构，再选对应的图型，不要把什么都画成方框连线：\n' +
  '- timeline：按日期、周期或项目阶段推进；只是操作步骤、排查步骤的不算。{"type":"timeline","title":"","subtitle":"","stages":[{"title":"","time":"","points":[""],"gate":"进入下一阶段的条件，没有就留空"}]}，2–6 个阶段，每个最多 4 条要点\n' +
  '- compare：同一组维度下比较 2–4 个对象、做法或前后状态。{"type":"compare","title":"","subtitle":"","columns":["",""],"rows":[{"title":"维度","cells":["",""]}],"highlight":"要突出的列名，可留空"}，2–7 行；columns 只写比较对象，不含“维度”这一列，每行 cells 的个数等于 columns 的个数\n' +
  '- checks：依次过关的检查、排查或拦截，每一关都有不通过的去向；title 写检查什么，detail 写通过的标准，fail 写不通过时怎么处理，不要写成缺陷描述。{"type":"checks","title":"","subtitle":"","checks":[{"title":"","detail":"","fail":"不通过怎么办"}],"result":"全部通过后的结果"}，2–6 项\n' +
  '- cycle：最后一步的结果确实回到第一步、反复进行。{"type":"cycle","title":"","subtitle":"","steps":[{"title":"","detail":""}],"center":"循环的作用"}，3–6 步\n' +
  '- relation：以上都不合适的分流汇合、层级依赖。{"type":"relation","title":"","subtitle":"","zones":[{"id":"a","title":"","beside":false,"nodes":[{"id":"n1","title":"","detail":""}]}],"edges":[{"from":"n1","to":"n2","label":"","kind":"main"}]}；' +
  'zones 从上到下排，2–4 个，同级的给后一个写 beside: true；共 5–12 个节点；kind 默认用 main，确有需要才用 optional（可选）、feedback（结果回到前面的环节）、support（支撑）；对整个分区的关系直接连分区 id，每个节点至少有一条关系\n' +
  'title 用一句话写出本章判断，不超过 24 字；各项标题不超过 10 字，说明不超过 20 字，可留空。';

/** 前面各章已经画好的图：避免连续使用同一种图型、重复同一个内容 */
export type DrawnFigure = { chapter: number; spec: FigureSpec };

export function figureRequest(n: number, heading: string, chapter: string, steps: string[], drawn: DrawnFigure[] = [], error = ''): string {
  return (
    '为第 ' + n + ' 章「' + heading + '」画一张图，只返回单个 JSON 对象，不写坐标。\n' + FIGURE_GUIDE + '\n' +
    (drawn.length
      ? '前面各章已经画过：' + drawn.map((d) => '第 ' + d.chapter + ' 章 ' + figureType(d.spec) + '「' + d.spec.title + '」').join('；') +
        '。不要重复同样的内容；几种图型都合适时，选近几章没用过的，但不要为了变化而硬套不合适的图型。\n'
      : '') +
    '只用本章正文里的内容和数字，不补充新事实，也不要把段落逐条装进图里。文字已经足够清楚、画图不会更好懂时返回 {"skip":true}。\n' +
    (error ? '上次的图有这些问题，请改正后重新输出完整 JSON：' + error.slice(0, 800) + '\n' : '') +
    (steps.length > 1 ? '本章关键环节：' + steps.join(' → ') + '\n' : '') +
    '本章正文\n' + chapter
  );
}

/** 前两章和这一章都是同一种图型时，返回请模型重选的理由；否则为空 */
export function repeatedFigure(spec: FigureSpec, drawn: DrawnFigure[]): string {
  const type = figureType(spec);
  const recent = drawn.slice(-2);
  if (recent.length < 2 || recent.some((d) => figureType(d.spec) !== type)) return '';
  return '连续三张都是' + FIGURE_NAMES[type] + '（' + type + '）。请重新判断本章内容的结构，有更合适的图型就换；确认上次的最合适时返回 {"skip":true}，会沿用上次的图。';
}

const NUMBER = /\d+(?:[.,]\d+)*%?/g;

/** 校验模型给的图；图里出现正文没有的数字时拒绝，不让图带进编造的数据 */
export function parseChapterFigure(data: unknown, chapter: string): ChapterFigure {
  if (data && typeof data === 'object' && (data as { skip?: unknown }).skip === true) return null;
  const spec = parseFigureSpec(data);
  const words = figureTexts(spec);
  const known = new Set(chapter.match(NUMBER) ?? []);
  // 一位数多是序号或层级编号，不当作数据核对
  const invented = [...new Set(words.flatMap((w) => w.match(NUMBER) ?? []))].filter((x) => x.length > 1 && !known.has(x));
  if (invented.length) throw Error('图里的数字在本章正文中找不到：' + invented.slice(0, 6).join('、'));
  if ('edges' in spec && !spec.edges.length) throw Error('图里没有任何关系（edges 为空）');
  return spec;
}

/**
 * 排版并净化成可内联的 SVG，id 加前缀避免同页多图串用。
 * 窄屏上图不缩到 680px 以下（外层横向滚动），但本来就窄的图保持原宽，不被放大。
 */
export function figureSvg(spec: FigureSpec, idPrefix: string): string {
  return sanitizeSvg(layoutFigure(spec), { idPrefix }).svg.replace(/max-width:(\d+)px;/, (rule, w) => rule + 'min-width:' + Math.min(680, Number(w)) + 'px;');
}

/** HTML 成品里的图 */
export function figureHtml(spec: FigureSpec, chapter: number): string {
  return '<figure class="diagram">' + figureSvg(spec, 'fig' + chapter + '-') + '</figure>';
}

/** Markdown 成品里的图：本平台预览会自动排版显示 */
export function figureMarkdown(spec: FigureSpec): string {
  return '```diagram\n' + JSON.stringify(spec) + '\n```';
}
