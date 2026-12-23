/**
 * 联网检索的纯函数工具：参数推断、URL 规范化、结果去重与排序。
 * 不依赖网关与网络，便于单元测试；runTavilyWebSearch（gateway.ts）负责真正的请求。
 */
import type { GroundSource } from '../src/shared/types.ts';

export type SearchTopic = 'general' | 'news' | 'finance';
export type SearchTimeRange = 'day' | 'week' | 'month' | 'year';

/** 一次检索的可选参数；字段含义对应 Tavily Search API 的同名参数 */
export interface WebSearchOptions {
  topic?: SearchTopic;
  timeRange?: SearchTimeRange;
  includeDomains?: string[];
  excludeDomains?: string[];
  maxResults?: number;
  /**
   * 本轮会话已收集的来源（按引用编号顺序）。传入后，新来源的编号从其后续排，
   * 已出现过的 URL 沿用原编号，使同一次回答里多次检索的 [n] 引用保持唯一且一致。
   */
  knownSources?: GroundSource[];
  /**
   * 是否用轻量模型先把片段摘要一遍（默认 true）。新闻对话链路传 false：
   * 直接返回带编号的原始片段，由回答步骤一次完成筛选、摘要与引用。
   */
  summarize?: boolean;
  /** 同时取回网页正文（Tavily include_raw_content），供写作取材；结果放在 pages */
  fullText?: boolean;
}

const TOPICS: SearchTopic[] = ['general', 'news', 'finance'];
const RANGES: SearchTimeRange[] = ['day', 'week', 'month', 'year'];

/** 新闻/时效性线索：命中则使用 Tavily 的 news 主题（会自动带回发布日期） */
const NEWS_CUES = /(新闻|快讯|头条|资讯|动态|发布|宣布|报道|刚刚|突发|最新|今天|今日|本周|这周|昨天|近期|最近|breaking|news|latest|today|this week)/i;
/**
 * 文档/资料类线索：这类页面发布日期往往很旧，加 time_range / news 主题会把它们过滤掉
 * （Tavily 的 time_range 按发布日期过滤）。"api / sdk / github" 太容易出现在新闻里，故不算。
 */
const DOC_CUES = /(文档|手册|教程|规范|论文|readme|changelog|release\s*notes|documentation|\bdocs?\b|specification|\bpaper\b)/i;
/** 明确的新闻词：与文档词同时出现时以新闻为准（如"OpenAI 文档更新的新闻"） */
const STRONG_NEWS_CUES = /(新闻|快讯|头条|资讯|breaking|\bnews\b)/i;
const FINANCE_CUES = /(股价|股市|行情|财报|汇率|涨跌|市值|stock|earnings|ticker)/i;

/** 时间窗口线索，按从窄到宽的顺序匹配 */
const RANGE_CUES: Array<[RegExp, SearchTimeRange]> = [
  [/(今天|今日|24\s*小时|刚刚|today|past day)/i, 'day'],
  [/(本周|这周|近一周|最近一周|过去一周|最近几天|近几天|this week|past week)/i, 'week'],
  [/(本月|这个月|近一个月|最近一个月|过去一个月|近期|最近|this month|past month)/i, 'month'],
  [/(今年|近一年|过去一年|this year|past year)/i, 'year'],
];

function cleanDomains(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v
    .map((d) => String(d).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d));
  return out.length ? [...new Set(out)].slice(0, 20) : undefined;
}

/**
 * 由模型给出的工具参数 + 查询文本推断检索选项。
 * 模型显式给出的合法值优先；否则按关键词推断；都没有就保持 Tavily 默认（general、不限时间）。
 */
export function inferSearchOptions(query: string, args: Record<string, unknown> = {}): WebSearchOptions {
  const topicArg = typeof args.topic === 'string' ? (args.topic.toLowerCase() as SearchTopic) : undefined;
  const rangeArg =
    typeof args.time_range === 'string' ? (args.time_range.toLowerCase() as SearchTimeRange) : undefined;

  // 查文档/资料类：不自动推断新闻主题与时间窗口（模型显式传入的参数仍然优先）
  const docLike = DOC_CUES.test(query) && !STRONG_NEWS_CUES.test(query);

  let topic: SearchTopic | undefined = topicArg && TOPICS.includes(topicArg) ? topicArg : undefined;
  if (!topic) {
    if (FINANCE_CUES.test(query)) topic = 'finance';
    else if (!docLike && NEWS_CUES.test(query)) topic = 'news';
  }

  let timeRange: SearchTimeRange | undefined = rangeArg && RANGES.includes(rangeArg) ? rangeArg : undefined;
  if (!timeRange && !docLike) {
    for (const [re, range] of RANGE_CUES) {
      if (re.test(query)) {
        timeRange = range;
        break;
      }
    }
  }

  return {
    topic,
    timeRange,
    includeDomains: cleanDomains(args.include_domains),
    excludeDomains: cleanDomains(args.exclude_domains),
  };
}

/** 规范化 URL 以便去重：小写主机、去掉 #片段、跟踪参数（utm_* / fbclid / gclid 等）与末尾斜杠 */
export function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    u.hash = '';
    u.hostname = u.hostname.toLowerCase();
    for (const key of [...u.searchParams.keys()]) {
      if (/^utm_/i.test(key) || ['fbclid', 'gclid', 'spm', 'ref', 'ref_src'].includes(key.toLowerCase())) {
        u.searchParams.delete(key);
      }
    }
    // 路径末尾斜杠不区分（根路径除外）；在 pathname 上处理，避免被查询串干扰
    if (u.pathname.length > 1 && u.pathname.endsWith('/')) u.pathname = u.pathname.slice(0, -1);
    return u.toString();
  } catch {
    return raw.trim();
  }
}

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** Tavily 返回的单条结果（只列用到的字段） */
export interface RawTavilyResult {
  title?: string;
  url?: string;
  content?: string;
  /** 网页正文，仅 include_raw_content 时返回，可能为 null */
  raw_content?: string | null;
  score?: number;
  published_date?: string | null;
}

export interface RankedResult {
  source: GroundSource;
  snippet: string;
  /** 网页正文；没有取到时退回摘要片段 */
  content: string;
}

/**
 * 去重（按规范化 URL）、过滤空内容、按相关度排序并截断，然后分配全局唯一的引用编号。
 * 返回的 source.index 与摘要里的 [n] 一一对应，避免“去重后编号错位”。
 */
export function rankResults(
  results: RawTavilyResult[],
  maxResults: number,
  knownSources: GroundSource[] = []
): { ranked: RankedResult[]; duplicates: number } {
  const knownIndex = new Map<string, number>();
  knownSources.forEach((s, i) => knownIndex.set(normalizeUrl(s.url), s.index ?? i + 1));

  const seen = new Set<string>();
  let duplicates = 0;
  const candidates: RawTavilyResult[] = [];
  for (const r of results) {
    const url = (r.url || '').trim();
    if (!url) continue;
    const key = normalizeUrl(url);
    if (seen.has(key)) {
      duplicates++;
      continue;
    }
    seen.add(key);
    if (!(r.content || '').trim() && !(r.title || '').trim()) continue;
    candidates.push(r);
  }

  // 相关度高的优先；同分保持 Tavily 原顺序（Array.sort 在 Node ≥ 11 稳定）
  candidates.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

  let next = knownSources.length + 1;
  const ranked = candidates.slice(0, maxResults).map((r) => {
    const url = (r.url || '').trim();
    const key = normalizeUrl(url);
    const index = knownIndex.get(key) ?? next++;
    const source: GroundSource = {
      title: (r.title || domainOf(url) || url).trim(),
      url,
      index,
      domain: domainOf(url),
      ...(r.published_date ? { publishedDate: String(r.published_date) } : {}),
      ...(typeof r.score === 'number' ? { score: Math.round(r.score * 100) / 100 } : {}),
    };
    const content = (r.content || '').trim();
    return { source, snippet: content.slice(0, 700), content: (r.raw_content || '').trim() || content };
  });
  return { ranked, duplicates };
}
