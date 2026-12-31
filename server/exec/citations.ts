/**
 * 素材引用：写作时用 [资料N] 标注，成稿时换成 [k] 并在文末列出来源。
 * 用“资料”二字，是为了不与要点编号 [n]、Markdown 链接混淆。编号是否有效由代码核对。
 */
import type { UploadedDocumentContext } from '../../src/shared/types.ts';

/** 用户在提问里说明的情况，标签和文末来源都这样写 */
export const STATED_ABOUT = '用户提供，未核对';

const GROUP = /[ \t]*[[【（(]\s*资料\s*\d+(?:\s*(?:[、,，;；]|和|与)\s*(?:资料\s*)?\d+)*\s*[\]】）)]/g;
const MARK = /\[资料(\d+)\]/g;

/** 是否需要标注引用：有取材得来的素材时才要求，只有附件时保持原来的写法 */
export const needsCitations = (docs: UploadedDocumentContext[]) => docs.some((d) => d.web || d.data);

export const CITATION_RULES =
  '来自资料的事实、数字和观点，在句末标注 [资料N]，N 只能用给出的资料编号，多个写成 [资料1][资料3]，不要写“资料N指出”。' +
  '不同资料说法冲突时并列写明各自说法和编号；只有一份资料支持的重要结论，写明仅见于该资料；有发布时间的数据写明时间。' +
  '资料里没有的不写。不要自己列参考文献，成稿时会自动生成。\n';

/** 有企业内部数据时追加：范围和时间按素材写明的来，不外推 */
export const DATA_RULES =
  '表格、业务系统和知识库的素材：数字照抄，不自行换算单位和时区；写明数据的时间和范围，素材没写的说明未提供；这类说明和验收情况、空值含义全文集中讲一次，不要每章重复；' +
  '范围未声明、结果截断或只返回部分时，不得说成全部、全厂或总数；标明未经验收的要照实说明；先前读取的不得说成实时；' +
  '空值和没有记录不等于 0，不参加排名；以“合计”“代码比对”开头的行里，合计、比率和排序已由代码核算，直接引用，不重算；报告要回答的合计、逐项比率或差额，“合计”行里没有的，按明细行算出并写明算式，不能略过；读者看不到素材，正文不提“合计行”“明细行”“代码算出”这类取材用语，直接写数字；标着“汇总行”的不能再与其他行相加；不同工序的完工数不能跨工序相加；只有条款没有现场数据时，不下合规结论。\n';

/**
 * 问到瓶颈或负荷时追加。不写明时，模型会把“可用率最低”当成瓶颈，结论正好相反（35B 和 GLM 都会）。
 * 两种判断依据由代码按资料里有什么来选，只给一种：都写上时，35B 会拿错依据。
 * 只说判断方向，不设阈值：多高算“接近满负荷”由业务方定
 */
export function loadRules(prompt: string, material: string): string {
  if (!/瓶颈|卡点|卡住|制约|负荷|产能|利用(?:率|情况)/.test(prompt)) return '';
  const flow = /排队|queue/i.test(material) || (/产能|capacity/i.test(material) && /需求|demand/i.test(material));
  return '判断瓶颈和负荷：' + (flow
    ? '瓶颈是最跟不上需求的环节：产能低于需求、排队持续增加的是瓶颈，即使它的利用率不是最高。产能仍高于需求、排队没有增加的，利用率再高也只是余量小。'
    : '瓶颈是负荷最满、最没有余量的环节。可用率是运行时间占计划时间的比例，越高说明越忙；空闲多说明有余量，不是瓶颈。') +
    '待处置、待审批的积压卡在处理决定上，不等于设备忙不过来。各环节都有明显余量、彼此接近时，直接写没有明显瓶颈。没有数据的环节另外说明，不参加比较。\n';
}

/** 模型会写“[资料1-6]”：先展开成逐个编号 */
const RANGE = /([[【（(]\s*资料\s*)(\d{1,2})\s*[-–—~～至到]\s*(?:资料\s*)?(\d{1,2})(?=\s*[\]】）)])/g;

/** 模型会把行号写进标注：“[资料1 L5]”“[资料1 L5-7、L9]”“[资料1 L4 L5]”，或抄成“[资料1资料]”“[资料1资料L4 L5]”。读者看不到行号，只留资料编号 */
const LINES = /([[【（(]\s*资料\s*\d+)\s*(?:资料(?!\s*\d)\s*)?(?:L\d+(?:\s*[,，、;；~～\-–—]\s*L?\d+|\s*L\d+)*)?(?=\s*[\]】）)])/g;

/** 写作时要求用 {资料1 L5} 标依据行，模型会写成“{资料1}L5”“{[资料1]}L5-7”：去掉花括号和紧跟的行号，留下资料编号 */
const BRACED = /[{｛][ \t]*((?:\[资料\d+\](?:[ \t、，,;；]*\[资料\d+\])*|资料[ \t]*\d+(?:[ \t]*[、，,;；][ \t]*(?:资料)?\d+)*))[ \t]*[}｝](?:[ \t]*L\d+(?![A-Za-z0-9])(?:[ \t]*[-–—~～][ \t]*L?\d+(?![A-Za-z0-9])|[ \t]*(?:[、，,][ \t]*)?L\d+(?![A-Za-z0-9]))*)?/g;

/** 统一各种写法，去掉不存在的编号；同一编号连着写几遍的只留一个 */
export function normalizeCitations(text: string, count: number): string {
  return text
    .replace(/[{｛][ \t]*(资料[ \t]*\d+[ \t]*L[\dL \t,，、;；~～\-–—]+)[}｝]/g, '[$1]')
    .replace(LINES, '$1')
    .replace(BRACED, (_, marks) => marks.startsWith('[') ? marks.replace(/[ \t、，,;；]+/g, '') : '[' + marks + ']')
    .replace(RANGE, (whole, lead, a, b) =>
      Number(a) < Number(b) ? lead + Array.from({ length: Number(b) - Number(a) + 1 }, (_, i) => Number(a) + i).join('、') : whole)
    .replace(GROUP, (group) =>
      [...new Set((group.match(/\d+/g) ?? []).map(Number))].filter((n) => n >= 1 && n <= count).map((n) => '[资料' + n + ']').join(''))
    // 正文里直接写的“资料4指出”也换成标注，否则与成稿重排后的编号对不上；“资料3份”是数量，不动
    .replace(/(?<!\[)资料\s*(\d{1,2})(?![\d\]]|\s*[份条页个种篇])/g, (whole, n) => (Number(n) >= 1 && Number(n) <= count ? '[资料' + Number(n) + ']' : whole))
    .replace(/(\[资料\d+\])\1+/g, '$1');
}

export const hasCitation = (text: string) => /\[资料\d+\]/.test(text);
export const stripCitations = (text: string) => text.replace(MARK, '');

/** 资料的称呼：网页带站点和发布时间，便于判断可信度和时效 */
export function docLabel(docs: UploadedDocumentContext[], i: number): string {
  const d = docs[i];
  const about = d.web ? [d.web.domain, d.web.publishedDate ? '发布 ' + d.web.publishedDate : '发布时间未知'].filter(Boolean).join('，') : '';
  // 企业内部素材的时间和范围写在正文开头几行；节选可能带不到，所以称呼里也带上
  if (d.data) return '资料 ' + (i + 1) + ' ' + d.fileName + '（' + d.data.about + '）';
  if (d.userStated) return '资料 ' + (i + 1) + ' ' + d.fileName + '（' + STATED_ABOUT + '）';
  return '资料 ' + (i + 1) + ' ' + d.fileName + (about ? '（网页，' + about + '）' : '');
}

/** 按首次出现的顺序重新编号；renumber 之后用 list 取文末来源 */
export function citationIndex(docs: UploadedDocumentContext[]) {
  const order: number[] = [];
  return {
    renumber: (text: string, show: (k: number) => string) =>
      text.replace(MARK, (_, raw) => {
        const n = Number(raw);
        if (!docs[n - 1]) return '';
        if (!order.includes(n)) order.push(n);
        return show(order.indexOf(n) + 1);
      }),
    list: () => order.map((n) => docs[n - 1]),
  };
}

const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const about = (d: UploadedDocumentContext) => d.web
  ? [d.web.domain, d.web.publishedDate ? '发布 ' + d.web.publishedDate : '发布时间未知', '获取 ' + d.uploadedAt.slice(0, 10)].filter(Boolean).join(' · ')
  : d.data?.about ?? (d.userStated ? STATED_ABOUT : '上传的附件');

export function referencesHtml(cited: UploadedDocumentContext[]): string {
  if (!cited.length) return '';
  return '<section id="refs"><h2>参考来源</h2><ol>' + cited.map((d, i) =>
    '<li id="ref-' + (i + 1) + '">' +
    (d.web ? '<a href="' + escape(d.web.url) + '" target="_blank" rel="noopener noreferrer">' + escape(d.fileName) + '</a>' : escape(d.fileName)) +
    ' · ' + escape(about(d)) + '</li>').join('') + '</ol></section>';
}

export function referencesMarkdown(cited: UploadedDocumentContext[]): string {
  if (!cited.length) return '';
  return '\n\n## 参考来源\n\n' + cited.map((d, i) => {
    const title = d.fileName.replace(/[[\]]/g, ' ').trim();
    // 网址里的括号会提前结束 Markdown 链接
    return (i + 1) + '. ' + (d.web ? '[' + title + '](' + d.web.url.replace(/\(/g, '%28').replace(/\)/g, '%29') + ')' : title) + ' · ' + about(d);
  }).join('\n');
}
