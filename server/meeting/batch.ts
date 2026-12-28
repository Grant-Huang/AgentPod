import type { TranscriptChunk } from '../../src/shared/meeting.ts';
import type { ModelEndpointConfig } from '../../src/shared/types.ts';
import { currentDagBudget, estimateDagInput } from '../exec/dagBudget.ts';
import { extractChunk, extractionPrompt, MEETING_EXTRACT_POLICY, runPool } from './extract.ts';

export async function extractBatch(chunks: TranscriptChunk[], endpoint: ModelEndpointConfig,
  concurrency: number, compact: boolean, signal?: AbortSignal) {
  const budget = currentDagBudget();
  const costs = chunks.map(chunk => estimateDagInput(extractionPrompt(2400, compact)
    + JSON.stringify(chunk.text)) + 100);
  const sum = costs.reduce((a, b) => a + b, 0);
  const max = MEETING_EXTRACT_POLICY.maxOutputTokens;
  if (budget) {
    budget.keep = 20000;
    budget.provision(sum + chunks.length * 900);
    if (sum + chunks.length * 320 > budget.available()) {
      budget.fail('会议转写预计超出抽取预算，已保留归并和渲染额度。请按议题拆分文档。');
    }
  }

  // The gateway already holds the reservations for in-flight calls. Only forecast
  // unstarted inputs, correcting their cost from provider usage as workers return.
  let pending = sum;
  let predicted = 0;
  let actual = 0;
  const stop = new AbortController();
  const batchSignal = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const results = await runPool(chunks, concurrency, async (chunk, i) => {
    pending -= costs[i];
    const ratio = predicted ? Math.min(1.2, Math.max(0.55, actual / predicted * 1.08)) : 1;
    const fair = budget ? Math.floor((budget.available() - costs[i] - pending * ratio) / (chunks.length - i)) : max;
    const limit = compact ? Math.min(endpoint.provider === 'zhipu' ? 4800 : max, Math.max(320, fair)) : max;
    try {
      const result = await extractChunk({ chunk, endpoint, maxOutputTokens: limit, compact, signal: batchSignal });
      budget?.progress(result.extraction.items.filter(x => x.verified).map(x => x.quote).join('；'), chunk.id);
      if (result.usage?.promptTokens) {
        predicted += costs[i];
        actual += result.usage.promptTokens;
      }
      return { extraction: result.extraction, attempts: result.attempts, clipped: result.attempts.at(-1)?.finishReason === 'length' };
    } catch (err) {
      stop.abort(err);
      throw err;
    }
  }, batchSignal);

  // Recover empty chunks first. Never let retries take the next chunk's first pass.
  if (compact && budget) {
    const indices = results.map((_, i) => i).sort((a, b) =>
      results[a].extraction.items.length - results[b].extraction.items.length);
    for (const i of indices) {
      const first = results[i];
      if (first.attempts[0]?.finishReason !== 'length') continue;
      const limit = Math.min(6000, budget.available() - costs[i]);
      if (limit < (first.attempts[0].completionTokens ?? 0) + 512) continue;
      const retry = await extractChunk({ chunk: chunks[i], endpoint, maxOutputTokens: limit, compact, signal });
      first.attempts.push(...retry.attempts);
      if (retry.extraction.items.length && (retry.attempts[0]?.finishReason === 'stop'
        || retry.extraction.items.length > first.extraction.items.length)) {
        first.extraction = retry.extraction;
        first.clipped = retry.attempts.at(-1)?.finishReason === 'length';
      }
    }
  }
  return results;
}
