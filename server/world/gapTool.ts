/**
 * 给模型用的 record_gap 工具，以及"本轮分析的世界调用证据"收集器。
 *
 * record_gap 只写本机的缺口账本，不碰任何外部世界，所以不违反"Agent 不对外写"的原则；
 * 但它写全局状态，所以对照实验里默认被拦（compareGuard 白名单里没有它）。
 *
 * 证据不是模型自己说的：harness 每次执行 world 工具后调用 collector.observe()，由这里
 * 根据真实结果（成功 / 空 / 错误码）登记。模型提交缺口时，账本拿这份证据去核对。
 */
import { type FunctionDeclaration, Type } from '@google/genai';
import { getWorldRegistry } from './config.ts';
import { type GapKind, getGapLedger, type WorldCallEvidence } from './gaps.ts';
import type { WorldToolName } from './tools.ts';

export const RECORD_GAP_DECLARATION: FunctionDeclaration = {
  name: 'record_gap',
  description:
    'Record a DATA GAP of the connected external systems (worlds) so their maintainers can fill it later. Writes only a local ledger; it does not change any external system. ' +
    'Use it ONLY after you actually checked, and only when the user\'s question cannot be fully answered because of the world, not because of your own search: ' +
    '(a) kind="supply": the capability card (world_describe) does not offer this kind of data at all — or no world covers this business domain (omit world_id, after world_list); ' +
    '(b) kind="availability": the card offers it but the read failed or came back empty this time (world_id required). For empty world_query require query_audit.verified=true and closest_operation_id; never record invalid parameters or access failures. ' +
    'Do NOT record when the data exists but you did not look hard enough, when the question is just hard, or to note something "nice to have". ' +
    'A world_query error NOT_VISIBLE ("not found or not visible to you", deliberately indistinguishable) is NOT evidence of a gap — the user may simply have mistyped an id; never record an availability gap for it. ' +
    'One call per distinct missing thing; repeating the same gap in one analysis is harmless. Do not put any data values from the world into the fields.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      kind: { type: Type.STRING, description: '"supply" (card has no such data) or "availability" (card has it but the read failed or was empty).' },
      world_id: { type: Type.STRING, description: 'World id from world_list. Required for availability; for supply omit it only when no world covers the domain.' },
      need: { type: Type.STRING, description: 'What is missing, in one short noun phrase, e.g. "设备停机原因（按班次）". No data values.' },
      question: { type: Type.STRING, description: 'The user question this blocked, in one sentence.' },
      closest_operation_id: { type: Type.STRING, description: 'Optional: the card operation id closest to what was needed (must exist in the card).' },
    },
    required: ['kind', 'need', 'question'],
  },
};

/** 一次分析（一次 runHarnessSession）内的世界调用证据。 */
export class GapEvidenceCollector {
  readonly analysisId = `ana_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  private readonly items: WorldCallEvidence[] = [];

  /** 登记一次世界工具调用的结果。只看"成没成、空不空、错误码"，不保存任何业务数据。 */
  observe(tool: WorldToolName, args: Record<string, unknown>, res: Record<string, unknown>): void {
    const worldId = tool === 'world_list' ? '' : String(args.world_id ?? '');
    if (res.ok !== true) {
      this.items.push({ tool, worldId, ...(tool==='world_query' && typeof args.operation==='string' ? {operation:args.operation}:{}), outcome: 'error', code: typeof res.code === 'string' ? res.code : 'ERROR' });
      return;
    }
    if (tool === 'world_query' && typeof args.operation === 'string' && res.query_audit) {
      const audit = res.query_audit as {empty:boolean; verified:boolean};
      this.items.push({tool,worldId,operation:args.operation,
        outcome:audit.empty && audit.verified && !res.truncated && !res.source_changed ? 'empty' : 'ok'});
      return;
    }
    const empty = (tool === 'world_observe' || tool === 'world_poll') && res.count === 0;
    // world_poll 空页是正常的（没有新事件），不算"读回为空"的缺口证据
    this.items.push({ tool, worldId, outcome: empty && tool === 'world_observe' ? 'empty' : 'ok' });
  }

  private rejected = new Map<string,number>();
  wasRejected(key:string) { return this.rejected.get(key) === this.items.length; }
  reject(key:string) { this.rejected.set(key,this.items.length); }

  get evidence(): readonly WorldCallEvidence[] {
    return this.items;
  }
}

/** 执行 record_gap。永不抛异常，结果回给模型。 */
export async function runRecordGap(args: Record<string, unknown>, collector: GapEvidenceCollector): Promise<Record<string, unknown>> {
  const kind = args.kind === 'supply' || args.kind === 'availability' ? (args.kind as GapKind) : null;
  if (!kind) return { ok: false, error: 'kind 必须是 "supply" 或 "availability"。' };
  try {
    const key = JSON.stringify([kind,args.world_id,args.closest_operation_id]);
    if (collector.wasRejected(key)) return {ok:false,error:'没有新的读取证据，勿重复登记。',retry:false};
    const reg = getWorldRegistry();
    const worlds = await reg.list();
    const knownWorldIds = new Set(worlds.map((w) => w.worldId));
    const worldId = typeof args.world_id === 'string' && args.world_id.trim() ? args.world_id.trim() : undefined;

    let world;
    if (worldId && knownWorldIds.has(worldId)) {
      const { caps, operations } = await reg.visibleOperations(worldId);
      world = {
        worldId,
        domainLabel: caps.card?.domain.label,
        sourceLabel: caps.card ? (caps.card.source.instance ? `${caps.card.source.label}（${caps.card.source.instance}）` : caps.card.source.label) : undefined,
        operationIds: new Set(operations.map((o) => o.id)),
      };
    }

    const r = getGapLedger().record(
      {
        kind,
        worldId,
        need: String(args.need ?? ''),
        question: String(args.question ?? ''),
        closestOperationId: typeof args.closest_operation_id === 'string' ? args.closest_operation_id : undefined,
      },
      { analysisId: collector.analysisId, evidence: collector.evidence, world, knownWorldIds },
    );
    if (!r.ok) {
      collector.reject(key);
      return { ok: false, error: r.reason, retry:false };
    }
    return {
      ok: true,
      gap_id: r.gap.id,
      kind: r.gap.kind,
      need: r.gap.need,
      recorded: r.created ? 'new' : r.countedThisAnalysis ? 'merged' : 'already_recorded_this_analysis',
      blocked_count: r.gap.blockedCount,
      ...(r.note ? { note: r.note } : {}),
      message: '已记录，用户可在设置的「缺口」里看到。请继续用已有数据回答用户，并如实说明缺了什么。',
    };
  } catch {
    return { ok: false, error: '记录缺口失败（本机存储错误）。不影响回答，请继续。' };
  }
}
