import { DomUtils, parseDocument } from 'htmlparser2';
import { deliveryReviewer } from '../exec/factReview.ts';
import type { HarnessContext } from './context.ts';
import type { HarnessRun } from './runState.ts';

export function createReviewer(ctx: HarnessContext, run: HarnessRun, file = false) {
  const reviewer = deliveryReviewer({
    prompt: ctx.prompt, docs: ctx.docs, settings: ctx.settings, signal: ctx.signal,
    emit(event) {
      if (event.type === 'step') run.readingCalls++;
      ctx.emit(event);
    },
    remaining: () => (ctx.params.tokenLimit ?? 80000) - run.totalUsage.totalTokens,
    record: (usage, endpoint, tier) => run.recordUsage(endpoint, tier, usage),
  }, { endpoint: run.activeEndpoint, tier: run.activeTier }, false, file);
  return reviewer;
}

export function reviewDelivery(ctx: HarnessContext, run: HarnessRun, file = false) {
  const reviewer = createReviewer(ctx,run,file);
  if (!file) return Object.assign(reviewer.review, {prepare: reviewer.reviewMany});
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
