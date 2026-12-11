/**
 * 联网检索策略（纯函数，便于单测）。
 *
 * 背景：Tavily 的 `topic` 与 `time_range` 才是真正控制"新闻 / 时间范围"的参数
 * （https://docs.tavily.com/documentation/api-reference/endpoint/search）。
 * 仅在查询词里写"today"并不会按日期过滤。但 `time_range` 是按**发布日期**过滤的，
 * 对"持续更新、发布日期很旧"的页面（官方文档、GitHub README、release 页）会直接丢掉，
 * 所以只能在确认是"新闻/时效类"问题时才打开，不能对所有检索一刀切。
 *
 * 决策顺序：
 *   1. 模型显式传了 topic / time_range（且在白名单内）→ 完全以模型为准，不再推断；
 *   2. 否则根据用户原始问题推断；
 *   3. 命中过滤后结果太少 → 由调用方用 relaxSearchOptions 放宽重查。
 */

export type SearchTopic = 'general' | 'news';
export type SearchTimeRange = 'day' | 'week' | 'month' | 'year';

export interface SearchOptions {
  /** 缺省视为 general（Tavily 默认值） */
  topic?: SearchTopic;
  /** 缺省表示不按发布日期过滤 */
  timeRange?: SearchTimeRange;
}

const TOPICS: readonly SearchTopic[] = ['general', 'news'];
const TIME_RANGES: readonly SearchTimeRange[] = ['day', 'week', 'month', 'year'];

/** 明确的新闻信号词 */
const STRONG_NEWS_RE = /(新闻|资讯|热搜|快讯|头条|news|breaking)/i;
/** 文档/技术资料类信号词：这类页面发布日期往往很旧，不能加时间过滤 */
const DOC_LIKE_RE =
  /(文档|手册|教程|规范|论文|readme|github|changelog|release\s*notes|documentation|\bdocs?\b|\bapi\b|\bsdk\b|\bpaper\b|specification)/i;
/** 较弱的时效信号词（需在非文档类问题里才算新闻意图） */
const WEAK_TIME_RE = /(最新|今日|今天|近期|最近|动态|本周|本月|刚刚|latest|today|recent)/i;

/** 校验并清洗模型传来的参数；非法值一律丢弃（返回 undefined 字段）。 */
export function sanitizeSearchOptions(args: Record<string, unknown> | undefined): SearchOptions {
  const out: SearchOptions = {};
  const topic = typeof args?.topic === 'string' ? args.topic.trim().toLowerCase() : '';
  if ((TOPICS as readonly string[]).includes(topic)) out.topic = topic as SearchTopic;
  const range = typeof args?.time_range === 'string' ? args.time_range.trim().toLowerCase() : '';
  if ((TIME_RANGES as readonly string[]).includes(range)) out.timeRange = range as SearchTimeRange;
  return out;
}

/** 根据用户原始问题推断默认检索选项；无明显时效意图时返回 {}（保持 Tavily 默认行为）。 */
export function inferSearchOptions(userPrompt: string): SearchOptions {
  const text = userPrompt || '';
  const isNews = STRONG_NEWS_RE.test(text) || (!DOC_LIKE_RE.test(text) && WEAK_TIME_RE.test(text));
  if (!isNews) return {};

  let timeRange: SearchTimeRange = 'week';
  if (/(今日|今天|today|24\s*小时|刚刚|breaking)/i.test(text)) timeRange = 'day';
  else if (/(今年|本年度|this\s*year)/i.test(text)) timeRange = 'year';
  else if (/(本月|这个月|最近一个月|this\s*month)/i.test(text)) timeRange = 'month';
  return { topic: 'news', timeRange };
}

/** 模型显式参数优先；只要模型传了任一合法字段，就不再叠加推断（避免把"查文档"强行加上时间过滤）。 */
export function resolveSearchOptions(
  args: Record<string, unknown> | undefined,
  userPrompt: string
): SearchOptions {
  const fromModel = sanitizeSearchOptions(args);
  if (fromModel.topic || fromModel.timeRange) return fromModel;
  return inferSearchOptions(userPrompt);
}

/**
 * 结果太少时的放宽方案（只放宽一次，最多多花 1 次 Tavily 调用）：
 *   day → week（仍是新闻）；week/month/year 或仅有 topic → 去掉全部限制。
 * 本来就没有限制时返回 null（无可放宽）。
 */
export function relaxSearchOptions(opts: SearchOptions): SearchOptions | null {
  if (opts.timeRange === 'day') return { topic: opts.topic, timeRange: 'week' };
  if (opts.timeRange || (opts.topic && opts.topic !== 'general')) return {};
  return null;
}

/** 供轨迹展示的人类可读描述。 */
export function describeSearchOptions(opts: SearchOptions): string {
  const parts: string[] = [];
  if (opts.topic === 'news') parts.push('新闻');
  if (opts.timeRange) {
    parts.push({ day: '近 1 天', week: '近 1 周', month: '近 1 月', year: '近 1 年' }[opts.timeRange]);
  }
  return parts.length > 0 ? parts.join(' · ') : '不限时间';
}

/** 触发放宽重查的结果数阈值：少于该数量就认为过滤过严。 */
export const MIN_USEFUL_RESULTS = 2;
