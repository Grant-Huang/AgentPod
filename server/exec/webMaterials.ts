/**
 * 取材：把联网搜到的网页转成“素材”，与上传附件同一种结构，交给同一套写作与审核流程。
 *
 * 这里只负责拿到材料，不写正文；写作器（chapterWriter.ts）只认素材，不关心来自上传还是网页。
 * 网页正文由 Tavily 随搜索结果返回，本机不直接访问搜到的网址，避免被引到内网地址。
 */
import type { GatewaySettings, GroundSource, ModelEndpointConfig, StreamEvent, TokenUsage, UploadedDocumentContext } from '../../src/shared/types.ts';
import { FOLLOW_UP_MARK } from '../../src/shared/followUpMerge.ts';
import { invokeGatewayModel, runSharedTavilyWebSearch } from '../gateway.ts';
import { localDateInfo } from '../clock.ts';
import { inferSearchOptions, normalizeUrl } from '../search.ts';
import { throwIfAborted } from './abort.ts';
import { MAX_WEB_MATERIALS, wantsWebSources, WEB_MATERIAL_CHARS } from './documentPlan.ts';
import { modelObject } from './modelOutput.ts';
import { wantsFresh } from './queryReuse.ts';
import { requestedStoryline } from './storyline.ts';

const MAX_QUERIES = 5;
/** 单个网页最多取这么多字符，避免一篇长文占满全部篇幅 */
const PAGE_CHARS = 6000;
/** 追问重做时，超过这个时间的网页素材重新搜索 */
const REUSE_MS = 30 * 60_000;

export interface WebMaterials {
  docs: UploadedDocumentContext[];
  /** 写进交付说明的取材问题，例如某个检索失败 */
  notes: string[];
}

/** “换主线”只改写法，复用上次的素材；只放内存，服务重启后会重新搜索 */
const recent = new Map<string, WebMaterials>();
const MAX_RECENT = 8;
const recentKey = (prompt: string, docs: UploadedDocumentContext[]) =>
  JSON.stringify([prompt.split('\n换主线：')[0], docs.map((d) => d.docId)]);

/** 追问合并重做能否沿用旧任务的网页素材：没有要求新资料，并且素材不太旧 */
export function reusableWeb(old: WebMaterials | undefined, prompt: string, now = Date.now()): WebMaterials | undefined {
  if (!old?.docs.length || wantsFresh(prompt)) return;
  const mark = prompt.lastIndexOf(FOLLOW_UP_MARK);
  if (mark >= 0 && wantsWebSources(prompt.slice(mark + FOLLOW_UP_MARK.length))) return;
  return old.docs.every((d) => now - Date.parse(d.uploadedAt) < REUSE_MS) ? old : undefined;
}

/** 去掉网页正文里的图片和只有链接的导航行，减少无用内容 */
export function cleanPage(raw: string): string {
  return raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => !/^\s*(?:[-*+]\s*)?\[[^\]]*\]\([^)]*\)\s*$/.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const isHttp = (url: string) => /^https?:\/\//i.test(url);

export async function gatherWebMaterials(p: {
  prompt: string;
  /** 已上传的附件：只把文件名交给检索词规划，正文不会发给搜索服务 */
  docs: UploadedDocumentContext[];
  settings: GatewaySettings;
  endpoint: ModelEndpointConfig;
  emit: (ev: StreamEvent) => void;
  signal?: AbortSignal;
  record: (usage: TokenUsage | undefined, endpoint: ModelEndpointConfig, tier: 'lightweight') => void;
}): Promise<WebMaterials> {
  const { docs, emit, signal, settings } = p;
  const prompt = p.prompt.split('\n换主线：')[0];
  const key = recentKey(p.prompt, docs);
  if (requestedStoryline(p.prompt)) {
    const found = recent.get(key);
    if (found) {
      emit({ type: 'sources', items: sourcesOf(found.docs, docs.length) });
      return structuredClone(found);
    }
  }

  // —— 规划检索词 ——
  throwIfAborted(signal);
  const planTrace = 'web_plan_' + Date.now();
  const planStart = Date.now();
  emit({ type: 'step', step: 0, maxSteps: 0, phase: 'model', modelId: p.endpoint.modelId, traceId: planTrace, status: '规划检索方向' });
  let queries: string[] = [];
  let planUsage: TokenUsage | undefined;
  try {
    const r = await invokeGatewayModel({
      endpoint: p.endpoint, tier: 'lightweight', signal, timeouts: settings.timeouts, allowTools: false, jsonMode: true, maxOutputTokens: 2048,
      systemInstruction: '你为一份报告规划联网检索词。今天是 ' + localDateInfo().isoDate + '。只输出单个 JSON 对象。',
      messages: [{ role: 'user', text:
        '返回单个 JSON 对象 {"queries":["检索词"]}，给 3 到 ' + MAX_QUERIES + ' 个互补的检索词，覆盖背景与现状、数据、案例、不同观点或争议。' +
        '每个不超过 60 字；有时间要求的写明年份；不要写入人名、公司内部编号等私有信息，除非提问点名要查它。\n' +
        '写作要求：' + prompt.slice(0, 2000) +
        (docs.length ? '\n已有附件（只给文件名）：' + docs.map((d) => d.fileName).join('、').slice(0, 500) : '') }],
    });
    planUsage = r.usage;
    p.record(r.usage, p.endpoint, 'lightweight');
    const data = modelObject(r.text) as { queries?: unknown };
    queries = Array.isArray(data.queries)
      ? [...new Set(data.queries.filter((q): q is string => typeof q === 'string').map((q) => q.trim().slice(0, 200)).filter(Boolean))].slice(0, MAX_QUERIES)
      : [];
  } catch {
    throwIfAborted(signal);
  }
  const planned = queries.length > 0;
  // 规划不可用时直接用提问检索，不让整个任务失败
  if (!planned) queries = [prompt.replace(/\s+/g, ' ').slice(0, 200)];
  emit({
    type: 'step_done', traceId: planTrace, ok: planned, usage: planUsage, durationMs: Date.now() - planStart,
    detail: planned ? '检索方向：' + queries.join('；') : '未能规划检索词，直接按提问检索',
  });

  // —— 并行检索 ——
  const errors: string[] = [];
  const found = await Promise.all(queries.map(async (query, i) => {
    const traceId = 'web_search_' + Date.now() + '_' + i;
    const start = Date.now();
    emit({ type: 'tool_call', step: 0, traceId, tool: 'web_search', query, purpose: '联网搜集素材' });
    try {
      const r = await runSharedTavilyWebSearch(query, p.endpoint, { ...inferSearchOptions(query), summarize: false, fullText: true });
      emit({
        type: 'tool_result', step: 0, traceId, tool: 'web_search', ok: true, durationMs: Date.now() - start,
        detail: '检索词「' + query.slice(0, 28) + '」· 获取 ' + r.sources.length + ' 条来源' + (r.meta.relaxed ? ' · 已放宽时间限制' : ''),
      });
      return r.pages ?? [];
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(message);
      emit({ type: 'tool_result', step: 0, traceId, tool: 'web_search', ok: false, durationMs: Date.now() - start, error: message });
      return [];
    }
  }));
  throwIfAborted(signal);

  // —— 去重成素材：各检索方向轮流取一条，避免第一个方向占满名额 ——
  const retrievedAt = new Date().toISOString();
  const seen = new Set<string>();
  const web: UploadedDocumentContext[] = [];
  let total = 0;
  for (let rank = 0; rank < Math.max(0, ...found.map((x) => x.length)); rank++) {
    for (const list of found) {
      const page = list[rank];
      if (!page || web.length >= MAX_WEB_MATERIALS || !isHttp(page.source.url)) continue;
      const id = normalizeUrl(page.source.url);
      if (seen.has(id)) continue;
      seen.add(id);
      const text = cleanPage(page.content).slice(0, Math.min(PAGE_CHARS, WEB_MATERIAL_CHARS - total));
      if (!text) continue;
      total += text.length;
      web.push({
        docId: 'web_' + (web.length + 1), fileName: page.source.title.replace(/\s+/g, ' ').slice(0, 120), fileType: 'html',
        sizeBytes: Buffer.byteLength(text), charCount: text.length, excerpt: text.slice(0, 200), fullText: text, uploadedAt: retrievedAt,
        web: { url: page.source.url, domain: page.source.domain, publishedDate: page.source.publishedDate },
      });
    }
  }

  const failure = errors.length ? errors[0] : '没有找到可用的网页';
  if (!web.length && !docs.length)
    throw Error('联网取材失败，没有材料可写，已停止，避免凭空编写。原因：' + failure);
  const notes = !web.length ? ['联网取材失败，本文只依据附件：' + failure]
    : [
        errors.length ? errors.length + '/' + queries.length + ' 个检索方向失败：' + failure : '',
        web.length < 3 ? '只找到 ' + web.length + ' 份网页素材，依据偏少' : '',
      ].filter(Boolean);
  if (web.length) emit({ type: 'sources', items: sourcesOf(web, docs.length) });
  const result = { docs: web, notes };
  if (web.length) {
    recent.delete(key);
    recent.set(key, structuredClone(result));
    if (recent.size > MAX_RECENT) recent.delete(recent.keys().next().value!);
  }
  return result;
}

/** 对话里的来源列表；编号接在附件之后，与写作时的“资料 N”一致 */
export function sourcesOf(web: UploadedDocumentContext[], offset: number): GroundSource[] {
  return web.map((d, i) => ({
    title: d.fileName, url: d.web!.url, index: offset + i + 1, domain: d.web!.domain,
    ...(d.web!.publishedDate ? { publishedDate: d.web!.publishedDate } : {}),
  }));
}
