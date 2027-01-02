/**
 * 整篇写作的两步选图：大纲只标“读者最难看懂的是什么关系”，由代码按下表换成候选图型；
 * 正文写好后，画图的模型只看候选图型的说明，对照正文细选。
 *
 * 不让大纲直接定图型：那时正文还没写，常与写出来的内容对不上。也不把九种说明全给画图模型：
 * 图型越多越容易挑花眼，或者为了变化硬换。
 */
import { FIGURE_NAMES, type FigureType } from '../../src/shared/figureLayout.ts';

/** 关系与图型的对照表；大纲只能从左边选 */
export const RELATIONS: { name: string; means: string; type: FigureType }[] = [
  { name: '对照', means: '几个对象在同样几个方面有什么不同', type: 'compare' },
  { name: '因果传递', means: '谁影响谁、谁传给谁、原因怎样变成结果', type: 'relation' },
  { name: '先后阶段', means: '按时间或阶段一步步推进', type: 'timeline' },
  { name: '反复循环', means: '最后一步的结果又回到开头', type: 'cycle' },
  { name: '逐关检查', means: '一关不过就到不了下一关', type: 'checks' },
  { name: '同时交替', means: '几件事同时、交替进行，或互相重叠', type: 'parallel' },
  { name: '上下分层', means: '一层叠在另一层上面', type: 'layers' },
  { name: '绕过', means: '主线之外另走一条，跳过中间几步', type: 'bypass' },
  { name: '分类组成', means: '一个总类分成几支，或由几部分组成', type: 'tree' },
];
/** 这两种适用面最广，始终保留 */
const ALWAYS: FigureType[] = ['compare', 'relation'];
/** 标出的关系不够时，按这个次序补足 */
const SPARE: FigureType[] = ['timeline', 'tree', 'cycle', 'layers', 'parallel', 'bypass', 'checks'];
const [LEAST, MOST] = [5, 6];

/** 一行“关系：同时交替、绕过”里认得出的关系；写“没有”或认不出的返回空 */
export const readRelations = (text: string): string[] => RELATIONS.map((x) => x.name).filter((x) => text.includes(x));

/** 按一篇各章标的关系留 5～6 种；marked 每章一项，标得多的先留 */
export function candidateFigures(marked: string[][]): FigureType[] {
  const count = new Map<FigureType, number>();
  for (const name of marked.flat()) {
    const type = RELATIONS.find((x) => x.name === name)?.type;
    if (type && !ALWAYS.includes(type)) count.set(type, (count.get(type) ?? 0) + 1);
  }
  // 次数一样时保持章的先后：排序是稳定的
  const wanted = [...count].sort((a, b) => b[1] - a[1]).map(([type]) => type).slice(0, MOST - ALWAYS.length);
  const out = [...ALWAYS, ...wanted];
  return [...out, ...SPARE.filter((x) => !out.includes(x))].slice(0, Math.max(LEAST, out.length));
}

/** 候选都不合适时，画图模型写明的关系换成图型；已经在候选里的不算 */
export function extraFigure(need: unknown, types: FigureType[]): FigureType | undefined {
  const name = typeof need === 'string' ? readRelations(need)[0] : undefined;
  const type = RELATIONS.find((x) => x.name === name)?.type;
  return type && !types.includes(type) ? type : undefined;
}

/** 哪一章标了专门的关系、对应哪种图型：画图时先考虑，不强迫用。对照和因果传递始终在候选里，不用提醒 */
export const markedNote = (chapters: { heading: string; relations: string[] }[], types: FigureType[]): string => {
  const rows = chapters.flatMap((c) => c.relations.flatMap((name) => {
    const type = RELATIONS.find((x) => x.name === name)?.type;
    return type && !ALWAYS.includes(type) && types.includes(type) ? ['「' + c.heading + '」最难看懂的是' + name + '，对应 ' + type] : [];
  }));
  return rows.length ? '列大纲时标过：' + rows.join('；') + '。先对照正文看这几处：正文确实写明了这种关系的，用对应的图型；正文没写明、或有更值得画的，可以不用，在 plan 的 why 里写明为什么不用它。\n' : '';
};

/** 写进检查明细 */
export const choiceNote = (marked: string[][], types: FigureType[]): string =>
  '大纲标的关系：' + ([...new Set(marked.flat())].join('、') || '没有') + '；候选图型：' + types.map((x) => FIGURE_NAMES[x]).join('、');

/** 大纲里每章多写一行，只标关系 */
export const RELATION_RULE = '章名下一行写“关系：”，标出本章里读者只看文字最难看懂的关系，只能从这几种里选，可选一到两种，没有就写“没有”：' +
  RELATIONS.map((x) => x.name + '（' + x.means + '）').join('、') + '。只标关系，不说画什么图。\n';
