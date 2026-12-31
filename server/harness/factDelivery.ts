import { DomUtils, parseDocument } from 'htmlparser2';
import { deliveryReviewer, UNSOURCED } from '../exec/factReview.ts';
import type { HarnessContext } from './context.ts';
import type { HarnessRun } from './runState.ts';

export function createReviewer(ctx: HarnessContext, run: HarnessRun, answer = false) {
  const reviewer = deliveryReviewer({
    prompt: ctx.prompt, docs: ctx.docs, settings: ctx.settings, signal: ctx.signal,
    emit(event) {
      if (event.type === 'step') run.readingCalls++;
      ctx.emit(event);
    },
    remaining: () => (ctx.params.tokenLimit ?? 80000) - run.totalUsage.totalTokens,
    // 留 10 秒收尾。写好的回答不能因为没核对完就整份作废
    deadline: () => (answer && ctx.params.deadlineAt ? ctx.params.deadlineAt - 10_000 : undefined),
    record: (usage, endpoint, tier) => run.recordUsage(endpoint, tier, usage),
  }, { endpoint: run.activeEndpoint, tier: run.activeTier });
  return reviewer;
}

export function reviewDelivery(ctx: HarnessContext, run: HarnessRun, file = false) {
  const reviewer = createReviewer(ctx, run, !file);
  if (!file) return Object.assign(async (text: string) => tidyAnswer(await reviewer.review(text), reviewer.unchecked), {prepare: reviewer.reviewMany});
  // 核验服务不可用时集中提示，不能把状态文字写进数值单元格或页面布局。
  let warned = false;
  const check = async (text: string) => {
    const checked = await reviewer.review(text);
    if (reviewer.stats().unresolved && !warned) {
      warned = true;
      ctx.emit({ type: 'text_delta', delta: '文件中有未完成核验的陈述，请对照原文后使用。\n\n' });
    }
    return checked;
  };
  return Object.assign(check, {prepare:reviewer.reviewMany});
}

const FENCE = /^\s*(?:`{3,}|~{3,})/;
const ROW = /^\s*\|/;
const RULE = /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/;
const LIST = /^\s*(?:[-*+]|\d+[.)、])\s/;
const DIVIDER = /^\s*(?:-{3,}|\*{3,})\s*$/;
/** 小标题或整行加粗 */
const HEADING = /^\s*#{1,6}\s|^\s*\*\*[^*]+\*\*[：:]?\s*$/;
/** 冒号结尾的引语 */
const LEAD = /[：:]\**\s*$/;

/**
 * 把核对结果收拢到回答末尾。找不到依据的说法从正文去掉，只写明有几处；
 * 没能核对的保留原文并在末尾列出。逐句插标记会把段落切碎、把表格挤进一格。
 */
export function tidyAnswer(text: string, unchecked: string[]): string {
  let dropped = 0, fenced = false;
  // null 表示这一行的内容因为没有依据被去掉
  const lines = text.split('\n').map((line): string | null => {
    if (FENCE.test(line)) { fenced = !fenced; return line; }
    const n = fenced ? 0 : line.split(UNSOURCED).length - 1;
    if (!n) return line;
    dropped += n;
    const rest = line.replaceAll(UNSOURCED, '');
    // 表格一行里有一部分没有依据，剩下的单元格对不上表头，整行去掉
    return ROW.test(line) || !/[\p{L}\p{N}]/u.test(rest.replace(LIST, '')) ? null : rest;
  });
  if (dropped) for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line?.trim()) continue;
    // 从后往前看：后面紧跟着被去掉的内容，再往后就没有属于它的内容了，这一行单独留着没有意义
    let k = i + 1, gone = false;
    for (; k < lines.length && !lines[k]?.trim(); k++) if (lines[k] === null) gone = true;
    if (!gone) continue;
    const next = lines[k];
    const ends = next == null || HEADING.test(next) || DIVIDER.test(next);
    if (RULE.test(line)) {
      // 数据行全部去掉的表格，表头一起去掉
      if (ends || !ROW.test(next)) { lines[i] = null; if (i) lines[i - 1] = null; }
    } else if (HEADING.test(line) ? ends : LEAD.test(line) && (ends || !(LIST.test(next) || ROW.test(next)))) lines[i] = null;
  }
  const body = lines.filter((x) => x !== null).join('\n').replace(/\n{3,}/g, '\n\n').replace(/(?:\n\s*-{3,}\s*)+$/, '').trim();
  const short = (s: string) => '「' + s.replace(/\s*\|\s*/g, ' ').replace(/\*\*/g, '').trim().replace(/^(.{40}).+$/s, '$1…') + '」';
  // 核对后又被去掉或改写的不列
  const open = [...new Set(unchecked)].filter((s) => s && body.includes(s));
  // 和原文矛盾而换成原文的表格行：点出是哪几行，否则读者不知道表里少了数
  const swapped = body.split('\n').flatMap((x) => (ROW.test(x) ? x.match(/^\s*\|([^|]+)\|\s*原文记载“/)?.[1].replace(/\*\*/g, '').trim() ?? [] : []));
  const notes = [
    swapped.length ? '表格里' + swapped.map((x) => '「' + x + '」').join('、') + '这几行的内容可能和资料不一致，已换成原文，请按原文核对。' : '',
    dropped ? '有 ' + dropped + ' 处说法在资料里没有找到依据，没有列出。' : '',
    open.length ? '有 ' + open.length + ' 处没能和资料逐句核对，使用前请对照原文：' + open.slice(0, 5).map(short).join('、') + (open.length > 5 ? '等' : '') + '。' : '',
  ].filter(Boolean);
  if (!notes.length) return text;
  return (body || '资料里没有找到能回答这个问题的依据。') + '\n\n> 核对说明：' + notes.join('');
}

type Review = (text: string) => Promise<string>;

// 只核对可见文字，不能把模型改写的字符串当作 HTML、图形、布局参数或可执行代码。
export async function reviewHtml(content: string, review: Review) {
  const tree = parseDocument(content, { withStartIndices: true, withEndIndices: true });
  const changes: { start: number; end: number; value: string }[] = [];
  async function walk(node: (typeof tree.children)[number]) {
    if (node.type === 'text' && node.data.trim() && node.startIndex != null && node.endIndex != null) {
      const value = await review(node.data);
      if (value !== node.data) changes.push({ start: node.startIndex, end: node.endIndex + 1,
        value: value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') });
    } else if (node.type === 'tag' && !['svg','pre','code','template','noscript'].includes(node.name)) {
      for (const child of DomUtils.getChildren(node)) await walk(child);
    }
  }
  for (const child of tree.children) await walk(child);
  for (const { start, end, value } of changes.reverse()) content = content.slice(0, start) + value + content.slice(end);
  return content;
}

export async function reviewFields(value: unknown, review: Review): Promise<unknown> {
  const fields = new Set(['heading', 'paragraphs', 'bullets', 'title', 'subtitle', 'statement', 'points', 'notes', 'quote', 'text', 'description']);
  async function visit(item: unknown, key: string): Promise<unknown> {
    if (typeof item === 'string' && fields.has(key)) return review(item);
    if (Array.isArray(item)) {
      const items = [];
      for (const child of item) items.push(await visit(child, key));
      return items;
    }
    if (item && typeof item === 'object') {
      const entries = [];
      for (const [name, child] of Object.entries(item)) entries.push([name, await visit(child, name)]);
      return Object.fromEntries(entries);
    }
    return item;
  }
  if (typeof value !== 'string') return visit(value, '');
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { return value; }
  return JSON.stringify(await visit(parsed, ''));
}
