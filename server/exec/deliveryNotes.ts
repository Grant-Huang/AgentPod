/**
 * 交付说明里的“使用前请核对”清单：按章归并，去重并截短，让人一眼看出几处、在哪章、是什么。
 * 完整的审核过程另写进执行轨迹，不在这里重复。
 */

/** 一处需要用户核对的问题；where 是章名或“大纲”“全篇”这类位置 */
export type Concern = { where: string; text: string };

/** 每个位置最多列几条、每条最多多少字 */
const SHOWN = 3;
const CLIP = 60;

const clip = (s: string) => {
  const line = s.replace(/\s+/g, ' ').replace(/[。；;.\s]+$/, '').trim();
  return line.length > CLIP ? line.slice(0, CLIP) + '…' : line;
};
/** 多轮审核会反复报同一句稿件：引用的句子相同就算同一处；没有引用时比较全文 */
const keyOf = (text: string) => {
  const quoted = /[「“"]([^」”"]{8,})[」”"]/.exec(text)?.[1];
  return (quoted ?? text).replace(/[\s\p{P}]+/gu, '');
};

/** 章节按先后排在前，其余位置按出现顺序跟在后面；每个位置一行 */
export function concernLines(items: Concern[]): string[] {
  const groups = new Map<string, Map<string, string>>();
  for (const { where, text } of items) {
    if (!text.trim()) continue;
    const group = groups.get(where) ?? new Map<string, string>();
    const key = keyOf(text);
    if (!group.has(key)) group.set(key, text);
    groups.set(where, group);
  }
  const chapterOf = (where: string) => Number(/^第 (\d+) 章$/.exec(where)?.[1] ?? Infinity);
  return [...groups]
    .sort(([a], [b]) => (chapterOf(a) === chapterOf(b) ? 0 : chapterOf(a) - chapterOf(b)))
    .map(([where, group]) => {
      const texts = [...group.values()];
      return where + (texts.length > 1 ? '（' + texts.length + ' 处）' : '') + '：' + texts.slice(0, SHOWN).map(clip).join('；') +
        (texts.length > SHOWN ? '；另有 ' + (texts.length - SHOWN) + ' 处' : '');
    });
}
