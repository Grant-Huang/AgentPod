/**
 * 分章长文的章节图示：章节定稿后，让模型按本章正文给出分区、节点和关系，
 * 位置和走线由 src/shared/diagramLayout.ts 计算。
 *
 * 单独成一步而不是写在正文里：正文的输出额度和修复逻辑不受影响，图画不出来也只退回步骤图示。
 */
import { layoutDiagram, parseDiagramSpec, type DiagramSpec } from '../../src/shared/diagramLayout.ts';
import { sanitizeSvg } from '../../src/shared/svgSanitize.ts';

/** 每章图示的输出上限；12 个节点、15 条关系的 JSON 约 1200 token，留一倍余量 */
export const FIGURE_TOKENS = 2600;

/** null 表示模型判断本章没有适合画的关系 */
export type ChapterFigure = DiagramSpec | null;

export function figureRequest(n: number, heading: string, chapter: string, steps: string[], error = ''): string {
  return (
    '为第 ' + n + ' 章「' + heading + '」画一张关系图，只返回单个 JSON 对象，不写坐标：' +
    '{"title":"","subtitle":"","zones":[{"id":"a","title":"","beside":false,"nodes":[{"id":"n1","title":"","detail":""}]}],"edges":[{"from":"n1","to":"n2","label":"","kind":"main"}]}。\n' +
    '先找出本章最值得画的一个判断，title 用一句话写出它（不超过 24 字）。画读者只看文字难以看清的关系：分流与汇合、层级依赖、前后对照、反馈回路；不要把段落逐条装进方框。' +
    'zones 从上到下排，2–4 个；要对照或同级时给后一个写 beside: true。共 5–12 个节点，标题不超过 10 字，detail 不超过 20 字，可留空。' +
    'edges 的 kind 用 main（主路径）、optional（可选）、feedback（只用于结果回到前面的环节）、support（支撑）；关键关系写不超过 8 字的 label；对整个分区的关系直接连分区 id。每个节点至少有一条关系，或者它所在的分区有。\n' +
    '只用本章正文里的内容和数字，不补充新事实。本章确实没有适合画的关系时返回 {"skip":true}。\n' +
    (error ? '上次的图有这些问题，请改正后重新输出完整 JSON：' + error.slice(0, 800) + '\n' : '') +
    (steps.length > 1 ? '本章关键环节：' + steps.join(' → ') + '\n' : '') +
    '本章正文\n' + chapter
  );
}

const NUMBER = /\d+(?:[.,]\d+)*%?/g;

/** 校验模型给的图；图里出现正文没有的数字时拒绝，不让图带进编造的数据 */
export function parseChapterFigure(data: unknown, chapter: string): ChapterFigure {
  if (data && typeof data === 'object' && (data as { skip?: unknown }).skip === true) return null;
  const spec = parseDiagramSpec(data);
  const words = [spec.title, spec.subtitle, ...spec.edges.map((e) => e.label), ...spec.zones.flatMap((z) => [z.title, ...z.nodes.flatMap((n) => [n.title, n.detail])])];
  const known = new Set(chapter.match(NUMBER) ?? []);
  // 一位数多是序号或层级编号，不当作数据核对
  const invented = [...new Set(words.flatMap((w) => w.match(NUMBER) ?? []))].filter((x) => x.length > 1 && !known.has(x));
  if (invented.length) throw Error('图里的数字在本章正文中找不到：' + invented.slice(0, 6).join('、'));
  if (!spec.edges.length) throw Error('图里没有任何关系（edges 为空）');
  return spec;
}

/** HTML 成品里的图：排版后照常净化，id 按章加前缀，避免同页多图串用 */
export function figureHtml(spec: DiagramSpec, chapter: number): string {
  return '<figure class="diagram">' + sanitizeSvg(layoutDiagram(spec), { idPrefix: 'fig' + chapter + '-' }).svg + '</figure>';
}

/** Markdown 成品里的图：本平台预览会自动排版显示 */
export function figureMarkdown(spec: DiagramSpec): string {
  return '```diagram\n' + JSON.stringify(spec) + '\n```';
}
