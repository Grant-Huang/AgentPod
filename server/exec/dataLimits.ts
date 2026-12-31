/**
 * 数据报告里“未验收、口径未声明、只限本次返回、空值不等于 0”这类限制，由一章集中讲清。
 * 写作规则对每一章都有效，不分工时每章都会换个说法再讲一遍：实测成稿约四分之一的字在讲限制。
 * 限制本身不能丢：第一章概括一句，负责的一章讲全，其他章只在影响本章结论时带一句。
 */
type Item = { heading: string; focus?: string };
type Section = { paragraphs: string[]; takeaway: string };

const ABOUT_LIMITS = /口径|缺口|限制|边界|可信|局限|数据来源|数据说明|数据质量/;

/** 由哪一章讲限制：章名点明的优先，其次看本章重点，都没有时用最后一章。只有一章时不分工 */
export function limitOwner(outline: Item[]): number {
  if (outline.length < 2) return -1;
  const last = (hit: (x: Item) => boolean) => outline.reduce((found, x, i) => (i > 0 && hit(x) ? i : found), -1);
  const named = last((x) => ABOUT_LIMITS.test(x.heading));
  if (named > 0) return named;
  const focused = last((x) => ABOUT_LIMITS.test(x.focus ?? ''));
  return focused > 0 ? focused : outline.length - 1;
}

/** 写第 i 章时怎么处理数据限制 */
export function limitBrief(outline: Item[], i: number): string {
  const owner = limitOwner(outline);
  if (owner < 0) return '';
  if (i === owner) return '数据的时间、范围、口径、验收情况和空值含义由本章集中讲清，逐项写全，别的章不再展开。\n';
  const where = '第 ' + (owner + 1) + ' 章';
  return i === 0
    ? '数据的时间、范围、口径、验收情况和空值，本章合起来只用一两句概括，不逐项展开，详情由' + where + '讲。\n'
    : '数据的时间、范围、口径、验收情况和“空值不等于 0”由' + where + '集中讲，本章不重复这些说明。某项缺数据直接影响本章的结论时，点名是哪个对象、影响什么，只写一句。\n';
}

/** 泛泛的限制说明，按意思分类 */
const KINDS = [
  /未(?:经|通过)[^，。；]{0,10}验收|尚未[^，。；]{0,10}验收|未经验证/,
  /口径[^，。；]{0,6}未声明|未声明[^，。；]{0,6}口径|时间窗[^，。；]{0,6}未声明/,
  /(?:不能|不得|不可)[^，。；]{0,8}(?:推断|代表|外推)[^，。；]{0,6}全厂/,
  /(?:空值|没有记录)[^。；]{0,16}(?:不等于|不是|不能(?:当作|写成|视为)) ?0/,
];
const kindsOf = (s: string) => KINDS.flatMap((k, n) => (k.test(s) ? [n] : []));
const plain = (s: string) => s.replace(/\[(?:资料|数据)?\d+\]/g, '');
const split = (line: string) => line.match(/[^。！？]+(?:[。！？]+(?:\[(?:资料|数据)?\d+\])*|$)/g) ?? [line];

/**
 * 删掉第一章和负责章以外、只重复通用限制的句子，返回删了几句。
 * 带数字或对象编号的不删（“GRD-01 没有数据，不参加比较”是本章的事实），负责章没讲过同类限制的也不删
 */
export function dropRepeatedLimits(outline: Item[], sections: Section[], keep: (i: number) => boolean = () => false): number {
  const owner = limitOwner(outline);
  if (owner < 0 || !sections[owner]) return 0;
  const told = new Set(kindsOf(sections[owner].paragraphs.join('\n')));
  let removed = 0;
  sections.forEach((section, i) => {
    if (i === 0 || i === owner || !section || keep(i)) return;
    let count = 0;
    const paragraphs = section.paragraphs.map((p) => {
      if (/^\s*(?:`{3,}|~{3,}|\|)/.test(p)) return p;
      return p.split('\n').flatMap((line) => {
        if (/^\s*(?:\||#{1,6}\s|>)/.test(line) || !line.trim()) return [line];
        const kept = split(line).filter((s) => {
          const text = plain(s).replace(/(?<=不等于|不是|当作|写成|视为) ?0/g, '');
          const kinds = kindsOf(plain(s));
          const drop = kinds.length > 0 && kinds.every((k) => told.has(k)) && text.length < 90 && !/[\dA-Z]/.test(text) && !/建议|因此|所以|导致/.test(text);
          if (drop) count++;
          return !drop;
        }).join('');
        return kept.trim() ? [kept] : [];
      }).join('\n');
    }).filter((p) => p.trim());
    // 不能把一章删到只剩小标题
    if (count && paragraphs.some((p) => !/^\s*#{1,6}\s[^\n]*$/.test(p))) { section.paragraphs = paragraphs; removed += count; }
  });
  return removed;
}
