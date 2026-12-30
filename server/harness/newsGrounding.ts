/**
 * 新闻必须有真实检索来源。
 *
 * 实测（2026-12-30，9B）：问“最近半导体设备行业有什么新闻”，模型一次检索都没做，
 * 就写出 6 条带日期的新闻，还标了 [1]–[6] 和媒体名。引用标号看起来像证据，比没有出处更容易误导。
 *
 * 这里只做确定性判断，不靠提示词：
 *   1. 模型没检索就作答：由代码检索一次，再让它据来源重写；
 *   2. 仍没有来源：不显示这些“新闻”，直说没有查到；
 *   3. 有来源时，去掉对不上来源的 [n]。
 */
import { newsPart, NO_LOOKUP } from '../world/planAnswer.ts';
import type { HarnessContext } from './context.ts';
import type { HarnessRun } from './runState.ts';

/** 带“新闻、头条”字样但不是在要新闻：先去掉，再判断剩下的话 */
const COMPOUND = /新闻(?:稿|学|写作|专业|系|传播|发布|联播|网站|媒体|记者|中心|栏目|模块|接口|流程|表(?!示|明|态)|\s*app|应用|软件|的?.{0,2}要素)|头条(?:号|文章|标题|推文)|资讯(?:模块|网站|栏目|\s*app|应用|软件)/gi;
const TOPIC = '(?:新闻|资讯|头条|热搜)';
/** 在要“最近发生了什么”，而不只是提到新闻两个字 */
const ASKS = new RegExp(
  `(?:今[天日]|昨[天日]|最近|近期|本周|上周|本月|最新|这[几两]天|有什么|有哪些|有啥|搜|查|找|汇总|盘点|看看|关注|讲讲|说说|聊聊|介绍).{0,30}${TOPIC}` +
  `|${TOPIC}.{0,12}(?:有什么|有哪些|有啥|汇总|盘点|速递|20\\d\\d\\s*年)`,
);
/** 整句就是一个新闻主题，如“AI新闻”“国内新闻” */
const BARE = new RegExp(`^(?!.*(?:什么是|什么叫|喜欢|不|怎么|如何)).{0,20}${TOPIC}[。？！?!\\s]*$`);
const ENGLISH = /\b(?:latest|recent|today'?s?|current|any|breaking|top)\b.{0,40}\b(?:news|headlines)\b|\bnews\b.{0,20}\b(?:on|about|today|this week)\b/i;
/** 要写作、要方法：不需要检索现有新闻。简报、汇总等要用真实新闻，不算 */
const WRITES = new RegExp(
  `(?:写|撰|拟|起草|编|虚构|模拟)[^，。！？]{0,14}${TOPIC}(?![^，。！？]{0,6}(?:简报|汇总|摘要|综述|盘点|总结))` +
  '|(?:怎么|如何|怎样)[^，。！？]{0,8}(?:查|搜|找|写|获取|订阅|判断|辨别|看(?!待))|\\b(?:write|draft|translate|rewrite)\\b', 'i');
/** 说的是手头已有的新闻：用户贴出的文字，或上文列过的条目 */
const GIVEN = /[这那该](?:[几两\d]+)?(?:条|则|篇|段|句)|(?:下面|以下|上面|上述|刚才|前面).{0,6}(?:新闻|文字|内容|文章|报道|资讯|几条|[一二三四五六七八九十\d]+条)|第\s*[一二三四五六七八九十\d]+\s*[条则]|(?:总结|概括|翻译|改写|润色|分析|提取|提炼|解释)[^：:]{0,20}[：:][\s\S]{40,}/;
/** 查的是自己的资料，不是公开新闻 */
const LOCAL = /知识库|数据库|系统里|系统中/;

/** 要的是公开新闻：没有检索来源就不可能答得有依据 */
export const asksForNews = (text: string): boolean => {
  const rest = text.replace(COMPOUND, '').trim();
  return (ASKS.test(rest) || BARE.test(rest) || ENGLISH.test(rest)) &&
    !WRITES.test(rest) && !GIVEN.test(text) && !LOCAL.test(text);
};

/** 带附件时问的多半是附件内容，不判断 */
const applies = (ctx: HarnessContext): boolean =>
  !ctx.deviceList && !ctx.routeSources && ctx.tables.length + ctx.docs.length === 0 &&
  (ctx.routeDecision.workflow === 'news_search' || ctx.routeDecision.workflow === 'general_qa') && asksForNews(ctx.prompt);

/** 模型没拿到任何来源就作答时，代码要补的检索词；不需要或不允许检索时返回空 */
export function missingNewsQuery(ctx: HarnessContext, run: HarnessRun): string {
  if (!applies(ctx) || run.collectedSources.length || run.newsRetried || NO_LOOKUP.test(ctx.prompt) ||
      !ctx.enabledTools.includes('web_search')) return '';
  // “热搜”和英文问法不在 newsPart 的识别词里，退回整句
  return (newsPart(ctx.prompt) || ctx.prompt.trim()).slice(0, 200);
}

/** 正文里的引用标号；代码块、行内代码和 Markdown 链接不算 */
const CITATION = /(```[\s\S]*?```|`[^`\n]*`)|\[(\d{1,3})\](?!\()/g;

/** 流出之前的最后一道核对 */
export function groundNews(ctx: HarnessContext, run: HarnessRun, text: string): string {
  if (!applies(ctx) || run.emittedArtifact) return text;
  if (!run.collectedSources.length) {
    if (NO_LOOKUP.test(ctx.prompt)) return `> ⚠️ 按你的要求没有联网。下面如有新闻内容，都没有来源，请勿直接采用。\n\n${text}`;
    const why = !ctx.enabledTools.includes('web_search') ? '联网检索没有启用'
      : run.conversation.some((m) => m.role === 'tool' && m.toolName === 'web_search' && (m.toolResult as { ok?: boolean } | undefined)?.ok)
        ? '联网检索没有找到相关来源' : '联网检索没有成功';
    // 同时问了工厂，或上文已有带出处的内容：回答可能有依据，保留并提醒
    const cited = (ctx.params.history ?? []).some((h) => h.role === 'assistant' && /\[\d{1,3}\]|https?:\/\//.test(h.content));
    if (run.worldToolCalled || cited) return `> ⚠️ ${why}。下面如有新闻内容，都没有本轮检索来源，请核实后再用。\n\n${text}`;
    return `${why}，所以这次没有可以给出的新闻。请稍后重试，或换个关键词、放宽时间范围。`;
  }
  const known = new Set(run.collectedSources.map((s, i) => s.index ?? i + 1));
  let removed = 0;
  const kept = text.replace(CITATION, (all, code, n) => {
    if (code || known.has(Number(n))) return all;
    removed++;
    return '';
  });
  return removed ? `${kept}\n\n> ⚠️ 有 ${removed} 处引用标号对不上检索到的来源，已去掉；相关内容没有出处，请核实后再用。` : text;
}
