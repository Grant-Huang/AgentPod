import { withoutContinue } from './heldMaterials.ts';
import { forecast, total } from './pieceBudget.ts';
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import type { DeliveryIntent } from '../../src/shared/types.ts';
import { readBlocks, readingBlocks, SHORT_SOURCE_CHARS } from './sourceFidelity.ts';

const NEGATED_LEAD = /(?:不需要|不要|无需|不必|不用|禁止|如何|怎么|为什么|解释|能否介绍)[^，,]*$/;
export type OutputFormat = 'presentation' | 'word' | 'html' | 'markdown' | 'xlsx';
const FORMAT = '(?:html?|markdown|md|pptx?|word|docx|excel|xlsx|网页|单页|幻灯片|演示文稿|电子表格)';
/** 两个格式之间只隔着这些字时，算是并列要求：“html、word 和 PPT”“html 文件，再加一份 Excel” */
const JOINED = '\\s*(?:格式|版本?|文件|文档)?\\s*(?:、|，|,|\\+|/|&|和|与|及|以及|跟|外?加|还有)\\s*(?:再|另外?|同时|并|外)*(?:附|配|加|出|给|要)?(?:上|带)?\\s*(?:[一1]?[份个版])?\\s*';
/** 整句（或逗号后的尾段）只写了格式：“html格式”“格式：html”“输出格式为 Word”“html 和 Word 各一份” */
const BARE_FORMAT = new RegExp(
  '(?:^|[，,])\\s*(?:(?:输出|交付|文件)?格式\\s*[:：为是]?|用|以|按)?\\s*(' + FORMAT + '(?:' + JOINED + FORMAT + ')*)\\s*(?:两种|三种|多种)?(?:格式|文件|文档)?\\s*(?:各?[一1]份|都要)?\\s*$', 'i');
/** 在已有交付要求之外再加一种：“再配一份 PPT”“附一份 Excel 数据表” */
const EXTRA_FORMAT = new RegExp(
  '(?:附(?!件|录)|配|另|再|外加|加上|同时|并|也)(?:(?!章|节|段|根据|读|查|用|从|参考|对照|讲|介绍|分析)[^，,。；]){0,8}?(' + FORMAT + '(?:' + JOINED + FORMAT + ')*)', 'i');
/** 能与单独写出的格式搭配成交付要求的动作；比正文里的动作词宽，因为格式已单独点明 */
const WRITING_ACTION = /整理|总结|梳理|提炼|汇总|归纳|改写|写|做|生成|创建|制作|输出|导出|交付|编写|改编|转换/;
/**
 * “交付”和“保存、存”后面要紧跟格式才算：“交付 HTML 文件”“交付为 HTML”“交付物是 Word”“保存成网页”，或前面写了“以 HTML 文件交付”。
 * 格式后面接“的”，说的是另一个文件（“原来交付为 HTML 的那份”），不算
 */
const DELIVER = '(?:交付(?:物)?\\s*(?:[为成是：:]|一[个份篇])?|(?:保存|存)[为成])(?=\\s*' + FORMAT + '(?!\\w)(?!\\s*的))' +
  '|(?<=(?:用|以|按)\\s*' + FORMAT + '\\s*(?:格式|文件|文档)?\\s*)交付';
/** 交付动作 */
const ACTION = new RegExp(
  '(?:给我(?=\\s*(?:一份|一个)?\\s*html?\\b)|生成|创建|制作|' + DELIVER + '|导出|做一?份|做个|做一个|做成(?!了)|写一[个份篇]|另存为|输出|转(?:换)?[成为]|[改换][成为]|整理(?:成|为|一[个份篇])?|改编成|撰写|编写)', 'i');
/** Excel 多半是输入。“excel 里的数据”“分析 excel 的报告”都不算要交付 */
const XLSX_INPUT = /^\s*(?:里|中|的|内|数据(?!表)|内容)/;

const kindOf = (format: string): OutputFormat =>
  /ppt|幻灯片|演示文稿/i.test(format) ? 'presentation'
    : /word|docx/i.test(format) ? 'word'
    : /excel|xlsx|电子表格/i.test(format) ? 'xlsx'
    : /md|markdown/i.test(format) ? 'markdown' : 'html';

/** 取一段文字里最后提到的格式，以及与它并列的格式；没有并列关系时只认最后一个 */
function lastFormats(text: string): OutputFormat[] {
  const all = [...text.matchAll(new RegExp('(?<![.\\w])' + FORMAT + '(?!\\w)', 'gi'))]
    .filter((m) => kindOf(m[0]) !== 'xlsx' || !XLSX_INPUT.test(text.slice(m.index + m[0].length)));
  const kinds: OutputFormat[] = [];
  const gap = new RegExp('^' + JOINED + '$', 'i');
  for (let i = all.length - 1; i >= 0; i--) {
    if (i < all.length - 1 && !gap.test(text.slice(all[i].index + all[i][0].length, all[i + 1].index))) break;
    kinds.unshift(kindOf(all[i][0]));
  }
  return [...new Set(kinds)];
}

/** 文字里出现的全部格式，以及去掉格式名后剩下的文字 */
export function formatsIn(text: string): { kinds: OutputFormat[]; rest: string } {
  const kinds: OutputFormat[] = [];
  const rest = text.replace(new RegExp('(?<![.\\w])' + FORMAT + '(?!\\w)', 'gi'), (m) => { kinds.push(kindOf(m)); return ''; });
  return { kinds: [...new Set(kinds)], rest };
}

/**
 * 提问里要交付的全部格式，按提到的顺序。只看肯定的交付说法，输入文件的扩展名、问句里提到的格式都不算。
 * 默认后说的取代先说的；同一句并列，或写了“再、另、附、同时”才算多份。
 * Excel 只作为文稿之外的配套：单要一个 Excel 时返回空，仍走原流程。
 */
export function documentOutputs(prompt: string): OutputFormat[] {
  const clean = prompt
    .replace(/^[ \t]*附件[:：][^\n]*?\.(?:docx?|pdf|md|txt|xlsx?|pptx?|html?|csv|rtf|json)(?=\s|[，,。；;]|$)/gim, '')
    .replace(/[a-z0-9_-]+\.(md|html?|docx?|pptx?|xlsx?)\b/gi, ' 附件 ')
    // 字数夹在交付动作和格式之间时先去掉，否则后面的“html格式”接不上前面的动作
    .replace(/[，,][^，,。！？；\n]{0,8}?\d[\d.]*\s*(?:[-~～—到至]+\s*[\d.]+\s*)?万?\s*字[^，,。！？；\n]{0,4}(?=[，,])/g, '');
  let result: OutputFormat[] = [];
  const add = (kinds: OutputFormat[]) => { result = [...new Set([...result, ...kinds])]; };
  // 前面的句子已经提出肯定的写作要求时，后面单独成句的格式算作它的交付格式
  let requested = false;
  for (const clause of clean.split(/[。！？；\n]|[，,](?!\s*(?:格式|html|markdown|word|ppt|docx|excel|xlsx))/i)) {
    // 多份里明确去掉一份：“不要 PPT 了”
    const dropped = new RegExp('(?:不要|不用|不需要|去掉|取消)\\s*(' + FORMAT + ')', 'i').exec(clause);
    if (dropped && result.length > 1) result = result.filter((k) => k !== kindOf(dropped[1]));
    const writing = WRITING_ACTION.exec(clause);
    if (writing && !NEGATED_LEAD.test(clause.slice(0, writing.index))) requested = true;
    const accept = (kinds: OutputFormat[], more: boolean) => {
      if (!kinds.length) return;
      const swap = /[改换]/.test(clause);
      // 只提到 Excel 的句子是在文稿之外加一份，不取代文稿
      if (more || (!swap && (kinds.every((k) => k === 'xlsx') || result.every((k) => k === 'xlsx')))) add(kinds);
      else result = kinds;
    };
    const extra = EXTRA_FORMAT.exec(clause);
    const more = Boolean(extra && requested && !NEGATED_LEAD.test(clause.slice(0, extra.index)) &&
      !XLSX_INPUT.test(clause.slice(extra.index + extra[0].length)));
    const bare = BARE_FORMAT.exec(clause);
    if (bare && requested && !NEGATED_LEAD.test(clause.slice(0, bare.index))) {
      accept(lastFormats(bare[1]), more);
      continue;
    }
    const action = ACTION.exec(clause);
    if (
      !action ||
      NEGATED_LEAD.test(clause.slice(0, action.index))
    ) {
      if (more) add(lastFormats(extra![1]));
      continue;
    }
    const target = clause.slice(action.index).split(/(?:不要|无需|不用|不需要|而非)/)[0];
    if (
      /^(整理|生成|制作|创建).{0,12}(?:html|md|markdown|word|pptx?|docx|网页)\s*(?:文件|文档)?(?:里|中|的内容|标签|语法)/i.test(
        target,
      )
    )
      continue;
    let kinds = lastFormats(target);
    // “整理 Excel 数据”“写一份比较 Excel 与 WPS 的报告”：单独出现的 Excel 要紧跟交付动作才算
    if (kinds.length === 1 && kinds[0] === 'xlsx' && !more &&
      !/^(?:生成|创建|制作|导出|输出|另存为|做|转|整理[成为])[^，,。；]{0,8}?(?:excel|xlsx|电子表格)/i.test(target)) kinds = [];
    if (!kinds.length) {
      const lead = clause.slice(0, action.index).match(/(?:用|以|按)\s*(html|markdown|word|pptx?|docx)\s*(?:格式|文件|文档)?\s*$/i)?.[1];
      if (lead) kinds = [kindOf(lead)];
    }
    accept(kinds, more);
  }
  if (result.some((k) => k !== 'xlsx')) return result;
  // 点名来源取材后写成稿，但没说文稿格式：按 Markdown 交付
  return asksSourcedReport(clean) ? ['markdown', ...result] : [];
}

/** 主格式：对话里先交付、右侧自动打开的那一份；有文稿格式时不选演示文稿 */
export function documentOutput(prompt: string): Exclude<OutputFormat, 'xlsx'> | undefined {
  const all = documentOutputs(prompt).filter((k) => k !== 'xlsx');
  return all.find((k) => k !== 'presentation') ?? all[0];
}

/** 文件里用的格式名 */
export type FileFormat = 'html' | 'markdown' | 'docx' | 'pptx' | 'xlsx';
export const FILE_FORMAT: Record<OutputFormat, FileFormat> = { html: 'html', markdown: 'markdown', word: 'docx', presentation: 'pptx', xlsx: 'xlsx' };
export const FORMAT_NAME: Record<FileFormat, string> = { html: 'HTML', markdown: 'Markdown', docx: 'Word', pptx: 'PPT', xlsx: 'Excel' };

export type MaterialKind = 'web' | 'sql' | 'world' | 'knowledge';
/** 各来源取材的上限：最多几份、合计多少字符；开写前不知道能取到多少，预算和预估按上限算 */
export const MATERIAL_CAPS: Record<MaterialKind, { items: number; chars: number }> = {
  web: { items: 12, chars: 48_000 },
  sql: { items: 6, chars: 18_000 },
  // 平时最多 6 份、48000 字；核对提问后补读的每份另加 8000 字（dataMaterials.ts）
  world: { items: 8, chars: 64_000 },
  knowledge: { items: 1, chars: 8_000 },
};
export const MATERIAL_LABEL: Record<MaterialKind, string> = { web: '联网', sql: '表格', world: '业务系统', knowledge: '知识库' };
/** 估默认篇幅时按多少资料算：业务数据多是数字，明细给得全不等于该写得更长 */
const proseChars = (kinds: readonly MaterialKind[]) => kinds.reduce((n, k) => n + (k === 'world' ? 36_000 : MATERIAL_CAPS[k].chars), 0);
export const materialChars = (kinds: readonly MaterialKind[] = []) => kinds.reduce((n, k) => n + MATERIAL_CAPS[k].chars, 0);

const SEARCH_VERB = '搜|查|检索|收集|搜集|找|获取|调研|了解|核实|取材|研究';
const WEB_SOURCE = new RegExp(
  '(?:联网|上网)[^，,。；\\n]{0,4}(?:' + SEARCH_VERB + ')' +
  '|(?:网上|网络上|互联网上|全网)[^，,。；\\n]{0,8}(?:' + SEARCH_VERB + '|资料|材料|素材|信息)' +
  '|(?:' + SEARCH_VERB + ')[^，,。；\\n]{0,6}(?:网上|网络上|互联网上)' +
  '|网搜|(?:搜索|检索|搜集|搜一下)(?!引擎|功能|算法|框|服务|系统|技术|优化)[^，,。；\\n]{0,24}(?:资料|材料|素材|信息|文献|来源|报道|数据|案例|新闻)' +
  '|(?:^|[，,。；\\n])\\s*(?:请|帮我|请帮我|先)*(?:联网|搜索|检索)(?!引擎|功能|算法|框|服务|系统|技术|优化)', 'g');

// 主题词后面跟着“选型、建设”等，说的是题目本身，不是取材来源
const TOPIC = '(?!\\s*(?:选型|市场|行业|厂商|建设|实施|方案|架构|概念|原理|趋势|发展|产品|项目|平台|集成|治理|技术))';
const SYSTEM = '(?:MES|MOM|ERP|WMS|QMS|MCP|业务系统|外部系统|生产系统|制造执行系统?|现场系统|外部世界)' + TOPIC;
const KNOWLEDGE = '(?:知识库|规则库|已审核的?(?:条款|规范|规则))' + TOPIC;
const EVIDENCE = '[^，,。；\\n]{0,16}?(?:数据(?!治理|集成|架构|标准)|记录|信息(?!化)|资料|材料|素材|取证|取数|查|读|获取|调取|拉取|检索|搜集|收集)';
const FETCH = '(?:查|读取|获取|调取|拉取|检索|搜索|搜集|收集)[^，,。；\\n]{0,8}?';
const WORLD_SOURCE = new RegExp(FETCH + SYSTEM + '|' + SYSTEM + EVIDENCE, 'gi');
const KNOWLEDGE_SOURCE = new RegExp(
  '(?:' + FETCH + '|(?:根据|结合|参考|参照|引用|依据|基于|对照)[^，,。；\\n]{0,8}?)' + KNOWLEDGE + '|' + KNOWLEDGE + EVIDENCE, 'gi');
const INTERNAL = new RegExp(SYSTEM + '|' + KNOWLEDGE, 'i');

/** 提问里有没有肯定地要求某个来源；“不要……”不算 */
const affirmed = (prompt: string, source: RegExp, accept: (rest: string) => boolean = () => true) =>
  [...prompt.matchAll(source)].some((m) => {
    const lead = prompt.slice(0, m.index).split(/[，,。；！？\n]/).at(-1) ?? '';
    const rest = prompt.slice(m.index).split(/[，,。；！？\n]/)[0] || m[0];
    return accept(rest) && !/(?:(?:不需要|不要|无需|不必|不用|禁止|(?<![分特区个级])别)[^，,]{0,4}|不(?:再|能|可|应|去|在)?)$/.test(lead);
  });

/** 是否要求从网上取材。“搜索引擎”这类主题词不算；“检索知识库”是内部来源，不能因此把提问发到网上 */
export const wantsWebSources = (prompt: string): boolean =>
  affirmed(prompt, WEB_SOURCE, (rest) => /网/.test(rest) || !INTERNAL.test(rest));

/** 提问里点名的来源，可以同时有几种；已载入的表格不需要点名，由 writingPlan 加上 */
export function wantedSources(prompt: string): MaterialKind[] {
  return [
    ...(wantsWebSources(prompt) ? ['web' as const] : []),
    ...(affirmed(prompt, WORLD_SOURCE) ? ['world' as const] : []),
    ...(affirmed(prompt, KNOWLEDGE_SOURCE) ? ['knowledge' as const] : []),
  ];
}

const REPORT = '报告|综述|白皮书|文章|讲稿|论文|长文';
/** 要求写出一篇成稿；“把报告转成 Word”是转换，不算 */
const asksReport = (prompt: string) =>
  prompt.split(/[，,。；！？\n]/).some((clause) => {
    const m = new RegExp('(?:写|撰写|编写|生成|形成|做|整理|输出|完成|汇总)[^，,。；\\n]{0,24}(?:' + REPORT + ')').exec(clause);
    return Boolean(m) && !NEGATED_LEAD.test(clause.slice(0, m!.index)) && !/(?:先不|不)$/.test(clause.slice(0, m!.index));
  });
// 分段分析也接受“做分析”，仅写作偏好要求有成稿意图。
export const shortReportPattern = (analysis: boolean) => new RegExp(
  '(?:写|整理|生成|制作|输出|做|' + (analysis ? '出' : '^出') + ')[^，,。；\\n]{0,24}(?:报告|小结|简报|总结' +
  (analysis ? '|分析' : '|纪要|周报|月报|邮件|通知') + ')');
const shortWriting = shortReportPattern(false);

export function requestsWriting(prompt: string, delivery = !!documentOutput(prompt)) {
  if (delivery || asksReport(prompt)) return true;
  return prompt.split(/[，,。；！？\n]/).some(clause => {
    const action = /润色|改稿|起草|撰文|写(?!入|代码|脚本|程序|SQL)|\b(?:write|draft|rewrite)\b/i.exec(clause) ?? shortWriting.exec(clause);
    if (!action) return false;
    const lead = clause.slice(0, action.index);
    return !NEGATED_LEAD.test(lead) && !/(?:不|别)$/.test(lead);
  });
}

const asksSourcedReport = (prompt: string) => wantedSources(prompt).length > 0 && asksReport(prompt);

export function deliveryPhase(used: number, limit: number) {
  return used * 100 >= limit * 90 ? 'finish' : used * 100 >= limit * 55 ? 'write' : 'prepare';
}

// Fixed-cost extractive overview. Keep source line numbers for targeted follow-up.
export function documentBrief(docs: UploadedDocumentContext[], limit: number) {
  if (!docs.length || limit <= 0) return '';
  const perDoc = Math.floor(limit / Math.max(1, docs.length));
  return docs
    .map((doc, index) => {
      const lines = doc.fullText.split('\n');
      const header = '资料 ' + (index + 1) + ' ' + doc.fileName.slice(0, 100) + ' 共' + lines.length + '行\n';
      const room = Math.max(0, perDoc - header.length - 2);
      if (room < 4) return header.slice(0, Math.max(0, perDoc - 2));
      if (doc.fullText.length <= room) return header + doc.fullText;
      const count = Math.min(lines.length, Math.max(1, Math.floor(room / 300)));
      const width = Math.floor(room / count);
      const samples = Array.from({ length: count }, (_, i) => {
        const start = Math.floor((i * lines.length) / count);
        const end = Math.floor(((i + 1) * lines.length) / count);
        const part = lines.slice(start, end);
        const title = part.find((line) => /^#{1,6}\s/.test(line));
        const key = part.find((line) => /结论|核心观点|关键证据|反例|建议|风险|局限|因此|案例/.test(line));
        const focus = [title?.slice(0, 40), key?.slice(0, 80)].filter(Boolean).join(' ');
        const text = part.join('\n');
        const prefix = 'L' + (start + 1) + '-' + end + ' ' + (focus ? focus + ' ' : '');
        const half = Math.max(0, Math.floor((width - prefix.length - 3) / 2));
        return (prefix + text.slice(0, half) + '…' + (half ? text.slice(-half) : '')).slice(0, width - 1);
      });
      return header + samples.join('\n');
    })
    .join('\n\n')
    .slice(0, limit);
}

// 篇幅分档：普通 6000 字、每章至多 1000 字；深入或详细档没写字数时按资料长度估算，写明字数的以 28000 字封顶
const LENGTH = {
  normal: { words: 6000, chapterWords: 1000 },
  deep: { words: 28_000, chapterWords: 3000 },
};
/**
 * 深入档没写字数时怎样按资料长度估：成稿约为资料字符数的 ratio 倍，折到 min 与 max 之间。
 * 比例是经验值：报告要提炼，讲稿要展开。估出来的只是起点，读完资料后大纲还会按要点数量在允许范围内调整。
 */
const SIZING = {
  report: { ratio: 0.22, min: 6000, max: 12_000, chapterWords: 2000 },
  progressive: { ratio: 0.6, min: 6000, max: LENGTH.deep.words, chapterWords: LENGTH.deep.chapterWords },
};

/** report：结论先行，各章并列回答；progressive：层层递进，每章承接上一章 */
export type Structure = keyof typeof SIZING;
/** 文章结构：提问写明的优先，其次讲稿类用递进、报告类用结论先行，其余沿用递进 */
export function structureOf(prompt: string): Structure {
  if (/结论先行|总分总?(?:结构|式|的)|金字塔/.test(prompt)) return 'report';
  if (/层层(?:递进|深入|推进)|递进(?:式|结构)|讲稿|讲座|演讲|播客|口播|课程|教材|故事/.test(prompt)) return 'progressive';
  return /报告|白皮书|方案|纪要|综述|评估|复盘/.test(prompt) ? 'report' : 'progressive';
}

const TOPIC_VERB = /(?:分析|包括|包含|涵盖|梳理|说明|介绍|回答|讲清|写清|列出|覆盖|总结|归纳|提炼)(?:一下|清楚|出)?/g;
/**
 * 提问里点名要写的几件事，例如“分析核心目标、重点需求、反感点以及要注意的地方”。
 * 只认动作后面用顿号并列的一串；说的是材料、格式、字数，或并列项只是“报告”的定语时不算。
 */
export function askedTopics(prompt: string): string[] {
  for (const clause of prompt.split(/[，,。；;！？\n]/)) {
    const verb = [...clause.matchAll(TOPIC_VERB)].filter((m) => clause.indexOf('、', m.index) > 0).at(-1);
    if (!verb) continue;
    const list = clause.slice(verb.index + verb[0].length);
    if (/附件|文件|资料|文档|表格|格式|版本|\d\s*字|报告|讲稿|html|word|ppt|excel|markdown/i.test(list)) continue;
    const items = list.split(/、|以及|及其|和(?!谐|平)|与/).map((x) => x.replace(/^[：:\s]+|(?:等等?|方面|内容)+$/g, '').trim()).filter(Boolean);
    // 第一项常带着共同的定语（“这个项目客户的核心目标”），只留最后一个“的”之后的部分
    items[0] = items[0]?.replace(/^.*的(?=[^的]{2,}$)/, '') ?? '';
    if (items.length >= 2 && items.length <= 8 && items.every((x) => x.length >= 2 && x.length <= 24)) return items;
  }
  return [];
}
const NUMBER = '(?<![第\\d.])(?:\\d{1,2}|[一二两三四五六七八九十])';
const PIECES = '讲座|讲稿|演讲|分享|报告|文章|课程|专题|章节|部分|主题|章|节|讲|篇|场';
const toNumber = (s: string) => Number(s) || (s === '两' ? 2 : '一二三四五六七八九十'.indexOf(s) + 1);

const AMOUNT = '(?:\\d{3,5}\\s*字?\\s*[-~～—到至]+\\s*)?([\\d.]+)\\s*(万?)\\s*字';

/** 写明的全文总字数，优先于单篇字数 */
function totalLength(prompt: string) {
  const m = prompt.match(new RegExp('(?:全文|全部|总共|共计|合计|一共|总字数|总计)[^，。；\\n\\d]{0,8}?' + AMOUNT));
  return m ? Math.round(Number(m[1]) * (m[2] ? 10_000 : 1)) : 0;
}

/** “4个讲座，每个5000字”：篇幅按单篇给出时，返回篇数、单篇字数和称呼 */
function perPieceLength(prompt: string) {
  const per = prompt.match(new RegExp('每\\s*一?\\s*(?:个|份|次|套|堂|期)?\\s*(' + PIECES + ')?[^，。；\\n\\d]{0,12}?' + AMOUNT));
  if (!per) return;
  const words = Math.round(Number(per[2]) * (per[3] ? 10_000 : 1));
  const counts = [...prompt.matchAll(new RegExp(
    '(' + NUMBER + ')\\s*(?:(?:个|份|次|套|堂|期)(?!小时|月|人|星期)[^，。；\\n\\d]{0,6}?(' + PIECES + ')|(章节|章|节|讲|篇|场|部分))', 'g'))]
    .map((m) => ({ count: toNumber(m[1]), name: m[2] ?? m[3] }));
  const hit = counts.find((c) => c.name === per[1]) ?? (per[1] ? undefined : counts[0]);
  return hit && words && hit.count > 1 ? { count: hit.count, words, name: hit.name } : undefined;
}

/** 提问里写明的篇幅：总字数、按篇字数和上下限。没写字数时 asked 为 0 */
function askedLength(prompt: string) {
  const total = totalLength(prompt);
  const piece = total ? undefined : perPieceLength(prompt);
  // 提问里写明的字数优先，支持“8000字”和“2.8万字”两种写法
  const wan = prompt.match(/(\d+(?:\.\d+)?)\s*万字/)?.[1];
  const asked = total ? total : piece ? piece.count * piece.words : wan ? Math.round(Number(wan) * 10_000) : Number(prompt.match(/(\d{3,5})\s*字/)?.[1]) || 0;
  // 字数允许上下浮动；提问里写了上限、下限或严格要求时按它收紧
  const amount = '[\\d.]+\\s*万?\\s*字';
  const near = (before: string, after: string) => new RegExp('(?:' + before + ')[^，。；\\n]{0,4}' + amount + '|' + amount + '\\s*(?:' + after + ')').test(prompt);
  const span = prompt.match(/(\d{3,5})\s*字?\s*[-~～—到至]+\s*(\d{3,5})\s*字/);
  const [bound, wordRange]: [NonNullable<DeliveryIntent['bound']>, readonly [number, number]] =
    span && Number(span[1]) < Number(span[2]) ? ['range', [Number(span[1]) / Number(span[2]), 1]]
    : near('严格|正好|刚好|恰好', '整') ? ['about', [0.95, 1.05]]
    : near('不超过|不多于|最多|控制在|(?<!不|不得|不能|不可|不应|不要)少于|上限', '以内|之内|以下') ? ['max', [0.75, 1]]
    : near('不(?:得|能|可|应|要)?(?:少于|低于)|至少|超过', '以上') ? ['min', [1, 1.25]]
    : ['about', [0.75, 1.25]];
  return { piece, asked, bound, wordRange };
}

/** 现有规则对交付需求的理解，字段与小模型填表一致，便于逐项对照（deliveryIntent.ts） */
export function deliveryRules(prompt: string): DeliveryIntent {
  const format = documentOutput(prompt);
  if (!format) return { deliver: false, format: null, pieces: null, wordsPerPiece: null, totalWords: null, bound: null, figures: false };
  const { piece, asked, bound } = askedLength(prompt);
  return {
    deliver: true, format, pieces: piece?.count ?? null, wordsPerPiece: piece?.words ?? null,
    totalWords: piece ? null : asked || null, bound: asked ? bound : null, figures: wantsFigures(prompt),
  };
}

/** sourceChars：附件字符数，加上待取材料的上限；0 表示没有可估的资料 */
function writingLength(prompt: string, sourceChars: number) {
  const { piece, asked, wordRange } = askedLength(prompt);
  const deep = /深入|深度|详细|详尽|白皮书/.test(prompt) || asked > LENGTH.normal.words;
  // 按篇交付的（四个讲座）各篇自成一体，不套“第一章写全文结论”
  const structure: Structure = piece && !/^(?:章节|章|节)$/.test(piece.name) ? 'progressive' : structureOf(prompt);
  const topics = askedTopics(prompt);
  const sizing = deep && !asked ? SIZING[structure] : undefined;
  const sized = sizing && (sourceChars
    ? Math.max(sizing.min, Math.min(sizing.max, Math.round((sourceChars * sizing.ratio) / 500) * 500))
    : sizing.max);
  const tier = sizing ?? (deep ? LENGTH.deep : LENGTH.normal);
  const words = Math.min(asked || (sized ?? LENGTH.normal.words), LENGTH.deep.words);
  // 分成几篇时按篇取整，每篇的章数相同；本身就按章、节计数的不再细分
  const minChapters = Math.max(2, piece
    ? piece.count * Math.ceil(words / piece.count / tier.chapterWords)
    : Math.ceil(words / tier.chapterWords));
  const pieces = piece && !/^(?:章节|章|节)$/.test(piece.name)
    ? { count: piece.count, name: piece.name, words: Math.round(words / piece.count), chapters: minChapters / piece.count }
    : undefined;
  return {
    words, chapterWords: tier.chapterWords, minChapters,
    // 点名的每件事要有一章，外加开头的结论和结尾的行动
    maxChapters: Math.max(minChapters + 2, topics.length ? topics.length + 2 : 0),
    deep, asked: asked || undefined, wordRange, pieces, structure,
    ...(topics.length ? { topics } : {}),
    ...(sized && sourceChars ? { sized: true } : {}),
  };
}

/** 分章写作自己的预算：章节越多，需要的 Token 和时间越多。部署方用环境变量设的上限仍然优先 */
export function chapterBudget(plan: { maxChapters: number; deep: boolean; blocks?: number; audit?: number; visual?: boolean; slides?: boolean }) {
  const blocks = plan.blocks ?? 0;
  // audit 为附件字符数：原文写作 DAG 另有全文通读、原文存疑检查、全文核对（各带一遍全文，核对可能重试一次）、关系、大纲审核与依据核对；每章逐句核对至多两次
  // 提取必讲清单另带一遍全文
  // 长资料另带两遍全文补提要点、查找最终说法，再安排一次没用到的要点
  const rescan = (plan.audit ?? 0) > SHORT_SOURCE_CHARS;
  const audit = plan.audit ? { tokens: Math.round(plan.audit * (rescan ? 5 : 3.5)) + (rescan ? 245_000 : 185_000) + 100_000 + plan.maxChapters * 73_000, ms: (rescan ? 1_800_000 : 1_500_000) + plan.maxChapters * 210_000 } : { tokens: 0, ms: 0 };
  // 读者验收另通读成稿至多两次
  // 交付前验收：通读成稿至多三次，补写并核对的章节算进每章的份额
  // 每章另配图（至多两张，一次请求）：带本章正文输入，含重试、核对和逐格修改；整篇写作改为每篇一次请求，按章留的上限仍够用
  const figures = plan.visual ? plan.maxChapters : 0;
  // 每章提炼一次演示页面
  const slides = plan.slides ? plan.maxChapters : 0;
  return {
    // 通读每段约 8000 字符输入加要点输出
    maxTokens: 20_000 + plan.maxChapters * 18_000 + blocks * 9_000 + audit.tokens + figures * 20_000 + slides * 6_000,
    timeoutMs: plan.maxChapters * (plan.deep ? 180_000 : 90_000) + blocks * 60_000 + audit.ms + figures * 75_000 + slides * 30_000,
  };
}

/**
 * 分章写作的粗略预估，只用于确认语，不参与预算控制（封顶值见 chapterBudget）。
 * 系数取自本地实测的量级：每次请求固定开销约 1500 token，附件节选约 0.7 token/字符（大纲至多取 7500 字符，
 * 每章至多 4500；分段通读过的资料每章至多 9000），正文约 1.3 token/字；生成速度按 40～150 token/秒。不含修复重试。
 */
export function estimateWriting(
  plan: { words: number; minChapters: number; maxChapters: number; blocks?: number; audit?: number; visual?: boolean; slides?: boolean; sized?: boolean; gather?: readonly MaterialKind[]; pieces?: { count: number; words: number } },
  uploadedChars: number,
) {
  const docChars = uploadedChars + materialChars(plan.gather);
  const perRequest = (excerpt: number) => 1500 + Math.min(excerpt, docChars) * 0.7;
  const chapters = (plan.minChapters + plan.maxChapters) / 2;
  const blocks = plan.blocks ?? 0;
  // 原文写作 DAG：全文通读、必讲清单、原文存疑检查、全文核对、关系、大纲审核与依据核对各带一次长输入，每章逐句核对一次
  const audit = plan.audit ? plan.audit * 2.8 + (plan.audit > SHORT_SOURCE_CHARS ? plan.audit * 1.4 + 22_000 : 0) + 16_000 + plan.words * 2.6 + chapters * perRequest(9000) : 0;
  const output = plan.words * 1.3 + 500 + blocks * 1200 + (plan.audit ? 9_000 + chapters * 1200 : 0) + (plan.visual ? chapters * 900 : 0) + (plan.slides ? chapters * 500 : 0);
  // 整篇写作（pieceWriter.ts）按分步记录估，见 pieceBudget.ts
  const whole = plan.pieces && plan.audit && !plan.gather
    ? total(forecast({ source: docChars * 0.7, words: plan.pieces.count * plan.pieces.words, pieces: plan.pieces.count, visual: Boolean(plan.visual) })) : 0;
  const tokens = whole || perRequest(7500) + blocks * (1500 + 8000 * 0.7) + chapters * perRequest(blocks ? 9000 : 4500) + audit + output + (plan.visual ? chapters * 1500 + plan.words * 0.7 : 0) + (plan.slides ? chapters * 1500 + plan.words * 0.7 : 0);
  const wan = (n: number) => (n / 10_000).toFixed(1);
  const minutes = (speed: number) => Math.max(1, Math.round(output / speed / 60));
  const range = (a: string | number, b: string | number) => (a === b ? String(a) : a + '～' + b);
  return (
    '预计 ' +
    range(plan.minChapters, plan.maxChapters) +
    ' 章、约 ' +
    plan.words +
    ' 字' + (plan.sized ? '（按资料长度估算）' : '') + '，Token 约 ' +
    range(wan(tokens * 0.8), wan(tokens * 1.3)) +
    ' 万，耗时约 ' +
    range(minutes(150), minutes(40)) +
    ' 分钟（粗略估算，随模型快慢和重试浮动）'
  );
}

/** 带两道审核的写作计划：先提取要点（审核靠要点定位原文），再把审核算进预算和预估 */
export const auditedPlan = (plan: NonNullable<ReturnType<typeof writingPlan>>, docs: UploadedDocumentContext[]) => ({
  ...plan,
  blocks: Math.max(plan.blocks, readingBlocks(docs).length),
  audit: docs.reduce((n, d) => n + d.fullText.length, 0) + materialChars(plan.gather),
});

/** 是否要求配图；“不需要配图”不算，文件名或议题里的 svg 也不算 */
function wantsFigures(prompt: string) {
  const wanted = prompt.replace(/(?:不需要|不要|无需|不用|不必)[^，。；\n]{0,6}?(?:图文|配图|图示|流程图|插图|可视化|图表|svg\s*图?)/gi, '');
  return /图文|配图|图示|流程图|插图|可视化|图表|svg\s*(?:图|插|矢量|示意)|(?:需要|带|含|有|加|配|用|画|插入)[^，。；\n]{0,6}svg/i.test(wanted);
}

export function writingPlan(request: string, docs: UploadedDocumentContext[], tables: number, maxSteps = 4) {
  // 换主线、同意继续时追加的文字，不影响是不是分章写作任务
  const prompt = withoutContinue(request.split('\n换主线：')[0]);
  const output = documentOutput(prompt);
  const formats = documentOutputs(prompt);
  if (
    !output ||
    // 单独一份演示文稿默认走原流程；点名来源取材写报告的才先定稿再分页。指定页数、品牌或原稿页的仍按原流程逐页控制
    (output === 'presentation' && (!asksSourcedReport(prompt) || /页|品牌|brand|epichust|商业风/i.test(prompt))) ||
    // 看板和数据图表由原流程按查询结果绘制，分章写作只画关系图
    (tables && /看板|图表|柱状图|折线图|饼图|趋势图|帕累托/.test(prompt)) ||
    maxSteps < 3 ||
    /一次生成|不要分章|无需分章|单次生成|交互应用|计算器|仪表盘|逐字|原样转换/.test(prompt)
  )
    return;
  if (!Number.isFinite(maxSteps)) return;
  // “读一下这个长文” describes the input, not the length of the requested output.
  const explicit = /分章|分节|逐章|先.*大纲.*再|长文|白皮书|深度(?:报告|分析)|深入分析|详细的?报告|万字|\d{4,}字/.test(prompt.replace(/(?:这|那)(?:个|篇|份)长文/g, '附件'));
  const substantial =
    docs.reduce((n, d) => n + d.fullText.length, 0) > 14000 &&
    /讲稿|讲座|演讲|报告|培训|综述|文章|教材|手册|论文|分享材料/.test(prompt);
  // 点名来源取材写报告同样是正式成稿；明确要求很短的（不足 1500 字）按普通任务处理
  const named = wantedSources(prompt);
  const asked = askedLength(prompt).asked;
  // 只载入了表格、又没有要求长文或深度的普通报告，仍走更快的原流程
  const researched = named.length > 0 && new RegExp(REPORT).test(prompt) && (!asked || asked >= 1500);
  // 一篇报告要多种格式：先写出一份定稿再分别输出，否则各格式内容会对不上
  const several = formats.length > 1 && asksReport(prompt) && (!asked || asked >= 1500);
  if (!explicit && !substantial && !researched && !several) return;
  const gather = (['web', 'sql', 'world', 'knowledge'] as const).filter((k) => (k === 'sql' ? tables > 0 : named.includes(k)));
  const format = FILE_FORMAT[output];
  const extras = formats.filter((k) => k !== output).map((k) => FILE_FORMAT[k]);
  return {
    format,
    ...(extras.length ? { extras } : {}),
    ...(formats.includes('presentation') ? { slides: true } : {}),
    ...writingLength(prompt, docs.reduce((n, d) => n + d.fullText.length, 0) + proseChars(gather)),
    visual: wantsFigures(prompt),
    // 长资料在写大纲前要通读的段数
    // 需要取材的任务开写前还不知道有多少素材，按上限估
    blocks: gather.length ? readBlocks(docs).length + gather.reduce((n, k) => n + MATERIAL_CAPS[k].items, 0)
      : docs.reduce((n, d) => n + d.fullText.length, 0) > 7500 ? readBlocks(docs).length : 0,
    ...(gather.length ? { gather } : {}),
  } as const;
}
