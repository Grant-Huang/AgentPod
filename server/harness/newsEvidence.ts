/**
 * 新闻检索流程的来源约束。
 *
 * 现象：只问新闻时，弱模型（实测 9B）可能一次都不调用 web_search，直接写出带日期、带 [n] 和虚构来源名的“新闻”。
 * 这里全部由代码判断，不依赖提示词：
 *   1. planNews：这一轮能不能联网、回答是否必须有来源、代码可以拿什么去检索；
 *   2. looksSourced：回答是否带有引用编号，或给过模型的内容里没有的日期；
 *   3. cleanCitations / dropUnsourced / noNewsReply：交付前去掉对不上来源的编号和没有依据的内容。
 */
import type { GroundSource, IntentKind } from '../../src/shared/types.ts';
import { localDateInfo } from '../clock.ts';
import { asksAboutWorld, asksNewsAndPlant, asksSiteFact, NEWS, newsPart, outsidePart } from '../world/planAnswer.ts';

export interface NewsPlan {
  /** 不得联网：收起 web_search，模型硬要调用也拒绝 */
  offline: boolean;
  /** 用户明确说了不要联网 */
  declined: boolean;
  /** 提问带有附件或粘贴的文字：代码不拿原话去检索，模型也只能用简短的检索词 */
  private: boolean;
  /**
   * 没有来源时怎么处理回答：
   * whole 整段换成“没有查到”；part 只去掉没有依据的行（提问里还有工厂数据、附件等别的内容）；
   * mark 只处理对不上的编号；none 不是新闻流程，不处理。
   */
  guard: 'whole' | 'part' | 'mark' | 'none';
  /** 明确在问新闻：没检索过就一定要纠正，不必等回答里出现日期或编号 */
  explicit: boolean;
  /** 代码自行检索时用的检索词；空串表示不能由代码检索 */
  query: string;
}

/** 明确不要联网。“不联网也能用的软件”是在描述东西，不算；动词后面跟着具体对象的不算：“不要搜索体育新闻”只是在限定范围 */
const NO_WEB = new RegExp(
  '(?:不要|别(?![的人国处家])|勿|无需|无须|禁止|不必|不需要|不用|不许|不准|(?:你|请|绝对)不能)(?!只|仅|光|局限)[^，,。；;！!？?\\n]{0,6}' +
  '(?:(?:联网|上网)(?![也的就能可])|web_search|(?:搜索|检索|搜|查询|查)(?=$|[\\s，,。；;！!？?、了啊吧]|网|任何|资料))' +
  '|(?<!为什么|为何)不(?:联网|上网)(?![也的就能可])|离线(?:回答|作答)|(?:只|仅)(?:凭|靠|用|根据|基于)你?的?(?:已有|现有|自己|自身)?的?(?:知识|记忆)' +
  '|\\b(?:without|no|do not|don\'t)\\s+(?:web\\s+|online\\s+)?(?:search|searching|browse|browsing|web|internet)\\b', 'i');

/** 指明了一段现成的文字。“这段时间”“这些公司”不算 */
const GIVEN = /[这那](?:[句条则篇份]|段(?![时日])|几[句段条则篇]|些(?:新闻|消息|报道|文字|内容|资讯))|(?:以下|下面|下述|下列)(?:的|这|[一两几]?[段条篇则])*(?:新闻|文字|内容|报道|文章|消息|资讯|原文)|\b(?:this|these|following)\b/i;
/** 翻译、润色：冒号、换行或引号后面就是要处理的文字 */
const REWRITE = /翻译|译[成为]|润色|改写|校对|改错|\b(?:translate|polish|rewrite|proofread)\b/i;
const REWRITE_BODY = /[：:\n“”「『"]\s*\S|(?:翻译|译)[成为]?(?:简体|繁体)?[中英日韩法德俄][文语]?\s+\S|\b(?:translate|polish|rewrite|proofread)\b/i;
/** 归纳类：正文足够长才算给了文字，“总结以下领域的新闻：AI、芯片”仍是检索 */
const CONDENSE = /总结|概括|摘要|提炼|归纳|缩写|精简|整理|\bsummari[sz]e\b/i;
const LONG_BODY = /[：:\n][\s\S]{40,}/;
/** 指前面对话里的内容 */
const EARLIER = /上面|上述|以上|前面|刚才|刚刚|你(?:给|说|列|提到)的/;
/** 明确要去搜。只看正文之前的部分：正文里出现“搜索引擎”不算 */
const SEARCH_COMMAND = /联网|上网|热搜|搜一?下|查一?下|搜索|检索|有(?:什么|哪些|啥)[^，。；\n]{0,8}新闻|(?:最新|今日|今天的?)新闻(?!稿)/;
const instruction = (text: string) => text.split(/[：:\n“「『"]/)[0];

/** 要写一则新闻，而不是查新闻 */
const WRITING = /(?:写|撰写|起草|草拟|拟|编)(?:一|几)?[篇则条段个份][^，。；\n]{0,30}(?:新闻|资讯)(?!.{0,8}(?:摘要|总结|汇总|简报|综述|盘点|日报|周报))/;
/** 解释概念或问写法 */
const CONCEPT = /^(?:请|帮我)*(?:解释|什么是|怎么写|如何写)|新闻(?:学|系|专业|写作|伦理|记者)/;
/** 只是名称里带“新闻、头条”，不是在要新闻：去掉后再看剩下的话 */
const COMPOUND = /新闻(?:发布会?|联播|网站|媒体|中心|栏目|模块|接口|流程|\s*app|应用|软件|的?.{0,2}要素)|头条(?:号|文章|标题|推文)|资讯(?:模块|网站|栏目|\s*app|应用|软件)/gi;
const LIVE = /热搜|快讯|时事|\b(?:news|headlines)\b|(?<!物)联网(?:搜|查|检索)|(?:最新|今[日天]|近期|最近).{0,12}(?:动态|消息|进展)/i;

/** 翻译、润色或归纳用户已给出（或前面对话里）的文字：不需要联网，也不能把这些文字发出去 */
function worksOnGivenText(prompt: string, hasHistory: boolean): boolean {
  const lead = instruction(prompt);
  const given = GIVEN.test(prompt) || (hasHistory && EARLIER.test(prompt));
  const rewrite = REWRITE.test(prompt) && (given || REWRITE_BODY.test(prompt));
  const condense = CONDENSE.test(lead) && (given || LONG_BODY.test(prompt));
  // “搜一下今天的新闻，翻译成英文：……”仍是检索
  return (rewrite || condense) && !SEARCH_COMMAND.test(lead);
}

/** workflow 是路由的原始结果；hasFiles 按用户实际带的附件算，解析失败的也算 */
export function planNews(prompt: string, workflow: IntentKind, hasFiles: boolean, hasHistory: boolean): NewsPlan {
  const news = workflow === 'news_search';
  const declined = NO_WEB.test(instruction(prompt)) || (!REWRITE.test(prompt) && NO_WEB.test(prompt));
  const textWork = (news || workflow === 'general_qa') && worksOnGivenText(prompt, hasHistory);
  const offline = declined || textWork || (news && hasFiles && !SEARCH_COMMAND.test(instruction(prompt)));
  const pasted = GIVEN.test(prompt) || LONG_BODY.test(prompt) || prompt.length > 200;
  const base = { offline, declined, private: hasFiles || pasted, explicit: false, query: '' };
  if (!news) return { ...base, guard: 'none' };
  const topic = prompt.replace(COMPOUND, '');
  const nameOnly = topic !== prompt && !NEWS.test(topic) && !LIVE.test(topic) && !SEARCH_COMMAND.test(topic.replace(/查一?下/g, ''));
  if (offline || nameOnly || WRITING.test(prompt) || CONCEPT.test(prompt)) return { ...base, guard: 'mark' };
  const plant = asksSiteFact(prompt);
  if (base.private || plant) return { ...base, guard: 'part', explicit: asksNewsAndPlant(prompt) && !base.private,
    query: asksNewsAndPlant(prompt) && !base.private ? newsPart(prompt) : '' };
  return { ...base, guard: 'whole', explicit: NEWS.test(prompt) || LIVE.test(prompt),
    query: NEWS.test(prompt) ? newsPart(prompt) : outsidePart(prompt) };
}

const MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec';
/** 文中的日期，统一成“月-日”（只到月份的写成“年-月”），不同写法可以互相比较 */
function dates(text: string): string[] {
  const out: string[] = [];
  const rest = text
    .replace(/(?:19|20)\d{2}\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?!\d)/g, (_, m, d) => { out.push(`${+m}-${+d}`); return ' '; })
    .replace(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g, (_, m, d) => { out.push(`${+m}-${+d}`); return ' '; });
  for (const m of rest.matchAll(/((?:19|20)\d{2})\s*(?:年\s*(\d{1,2})\s*月|-(\d{2})(?![\d-]))/g)) out.push(`${m[1]}-${+(m[2] ?? m[3])}`);
  const english = new RegExp(`\\b(${MONTHS})[a-z]*\\.?\\s+(\\d{1,2})(?!\\d)|\\b(\\d{1,2})\\s+(${MONTHS})[a-z]*\\b`, 'gi');
  for (const m of rest.matchAll(english)) {
    out.push(`${MONTHS.split('|').indexOf((m[1] ?? m[4]).toLowerCase()) + 1}-${+(m[2] ?? m[3])}`);
  }
  return out;
}
function hasUnknownDate(text: string, given: string): boolean {
  const today = localDateInfo();
  const known = new Set([...dates(given), `${today.month}-${today.day}`, `${today.year}-${today.month}`]);
  return dates(text).some((d) => !known.has(d));
}

/** [1]、[1,2]、[1-3]、[^1]、【1】，以及紧跟的链接地址。[0, 100] 这类区间和四位年份不算 */
const CITATION = /(?:\[\^?|【)(\d{1,3}(?:\s*[,，、–-]\s*\d{1,3})*)(?:\]|】)(\(\s*[^)\s]*\s*\))?/g;
function numbers(list: string): number[] {
  const out: number[] = [];
  for (const part of list.split(/[,，、]/)) {
    const [from, to = from] = part.split(/[–-]/).map(Number);
    if (from < 1 || to < from || to > 99) return [];
    for (let n = from; n <= to; n++) out.push(n);
  }
  return out;
}
const cites = (text: string) => [...text.matchAll(CITATION)].flatMap((m) => numbers(m[1]));

/** 回答像是有出处的新闻：带引用编号，或带给过模型的内容里没有的日期 */
export const looksSourced = (answer: string, given: string) => cites(answer).length > 0 || hasUnknownDate(answer, given);

const UNVERIFIED = '（来源未核实）';
/**
 * 只留下对得上真实来源的编号。keep 是用户给出的文字：里面本来就有的编号原样保留（翻译带引用的新闻）。
 * dropEntries：整行以无效编号开头的是虚构的参考文献条目，直接去掉。代码块不处理。
 */
export function cleanCitations(text: string, sources: GroundSource[], keep = '', dropEntries = false): { text: string; removed: boolean } {
  const known = new Map(sources.map((s, i) => [s.index ?? i + 1, s.url]));
  const kept = new Set(cites(keep));
  const valid = (n: number) => known.has(n) || kept.has(n);
  let removed = false;
  const clean = (part: string) => {
    const lines = dropEntries ? part.split('\n').filter((line) => {
      const lead = /^\s*(?:>\s*)?(?:[-*+]\s+|\d+[.)、]\s*)?(?:\[\^?|【)(\d{1,3})(?:\]|】)/.exec(line);
      const fake = !!lead && numbers(lead[1]).length > 0 && !numbers(lead[1]).some(valid);
      removed ||= fake;
      return !fake;
    }) : [part];
    return lines.join('\n').replace(CITATION, (whole, list: string, link?: string) => {
      const all = numbers(list);
      if (!all.length) return whole;
      const good = all.filter(valid);
      if (good.length === all.length) {
        // 编号对、地址不对：去掉模型自己写的地址，编号仍指向真实来源
        const url = good.length === 1 ? known.get(good[0]) : undefined;
        return link && url && link.slice(1, -1).trim() !== url ? whole.slice(0, -link.length) : whole;
      }
      removed = true;
      return good.length ? good.map((n) => `[${n}]`).join('') : UNVERIFIED;
    }).replace(new RegExp(`(?:[ \\t]*${UNVERIFIED})+`, 'g'), UNVERIFIED);
  };
  const out = text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/).map((part, i) => (i % 2 ? part : clean(part))).join('');
  return { text: out, removed };
}

/** 去掉没有依据的新闻：标题写着新闻的整节、带编号的行、带未知日期的行。其余内容（工厂数据、附件内容）保留 */
export function dropUnsourced(text: string, given: string, dropCited: boolean): { text: string; removed: boolean } {
  let skipping = 0;
  let removed = false;
  const lines = text.split('\n').filter((line) => {
    const heading = /^(#{1,6})\s/.exec(line) ?? (/^\s*\*\*[^*]+\*\*[：:]?\s*$/.test(line) ? ['', '#######'] : null);
    if (heading && (!skipping || heading[1].length <= skipping)) skipping = dropCited && NEWS.test(line) ? heading[1].length : 0;
    const fake = skipping > 0 || (dropCited && cites(line).length > 0) || (hasUnknownDate(line, given) && !asksAboutWorld(line));
    removed ||= fake;
    return !fake;
  });
  return { text: lines.join('\n').trim(), removed };
}

export const NEWS_NUDGE =
  '你还没有联网检索，这个回答没有来源。请现在调用 web_search，检索词只写主题和时间，不要粘贴用户给出的文字；' +
  '拿到结果后只写结果里有的内容，并用 [n] 标注对应的来源编号。查不到就直说没有查到，不要凭记忆写新闻、日期或来源。';

/** 没有任何来源时给用户的答复 */
export function noNewsReply(state: 'failed' | 'empty' | 'skipped'): string {
  const why = {
    failed: '联网检索没有成功（服务报错或尚未配置），',
    empty: '联网检索没有返回结果，',
    skipped: '这次没有完成联网检索，',
  }[state];
  return `${why}没有查到可以引用的新闻来源，所以不列出具体新闻。可以稍后重试，或换一个更具体的主题、时间范围再问。`;
}
export const PARTIAL_NEWS_NOTICE = '> ⚠️ 新闻部分没有查到可以引用的来源，没有依据的内容已去掉。';
export const OFFLINE_NEWS_NOTICE = '> ⚠️ 按你的要求没有联网。下面的内容来自模型已有的知识，日期和事件没有经过核实。';
