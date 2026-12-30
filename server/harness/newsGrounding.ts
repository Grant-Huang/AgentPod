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

const TOPIC = '(?:新闻(?!稿|学|写作|专业|系|传播)|资讯|头条|热搜)';
/** 在要“最近发生了什么”，而不只是提到新闻两个字 */
const ASKS = new RegExp(
  `(?:今[天日]|昨[天日]|最近|近期|本周|上周|本月|最新|这[几两]天|有什么|有哪些|有啥|搜|查|找|汇总|盘点|看看|关注).{0,30}${TOPIC}` +
  `|${TOPIC}.{0,12}(?:有什么|有哪些|有啥|汇总|盘点|速递)`,
);
/** 要写作、要方法：不需要检索现有新闻 */
const WRITES = /(?:写|撰|拟|起草|编|虚构|模拟)[^，。！？]{0,14}(?:新闻|资讯|头条)|(?:怎么|如何|怎样)[^，。！？]{0,8}(?:查|搜|找|写|获取|订阅|判断|辨别)/;
/** 说的是手头已有的新闻：用户贴出的文字，或上文列过的条目 */
const GIVEN = /[这那该](?:条|则|篇|段|句)|(?:下面|以下|上面|上述|刚才|前面).{0,6}(?:新闻|文字|内容|文章|报道|资讯|几条|[一二三四五六七八九十\d]+条)|第\s*[一二三四五六七八九十\d]+\s*[条则]|[：:][\s\S]{40,}/;

/** 要的是公开新闻：没有检索来源就不可能答得有依据 */
export const asksForNews = (text: string): boolean => ASKS.test(text) && !WRITES.test(text) && !GIVEN.test(text);

/** 带附件时问的多半是附件内容，不判断 */
const applies = (ctx: HarnessContext): boolean =>
  !ctx.deviceList && !ctx.routeSources && ctx.tables.length + ctx.docs.length === 0 &&
  (ctx.routeDecision.workflow === 'news_search' || ctx.routeDecision.workflow === 'general_qa') && asksForNews(ctx.prompt);

/** 模型没拿到任何来源就作答时，代码要补的检索词；不需要或不允许检索时返回空 */
export function missingNewsQuery(ctx: HarnessContext, run: HarnessRun): string {
  if (!applies(ctx) || run.collectedSources.length || run.newsRetried || NO_LOOKUP.test(ctx.prompt) ||
      !ctx.enabledTools.includes('web_search')) return '';
  return newsPart(ctx.prompt).slice(0, 200);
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
    // 同时问了工厂：那一半可能有依据，保留回答，只提醒新闻部分
    if (run.worldToolCalled) return `> ⚠️ ${why}。下面如有新闻内容，都没有来源，请勿直接采用。\n\n${text}`;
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
