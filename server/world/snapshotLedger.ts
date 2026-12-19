import { timeContextToWire, type WorldTimeContext } from '../../src/shared/worldTime.ts';
import { createHash } from 'node:crypto';
import type { EvidenceSource, PublicScope } from '../../src/shared/worldEvidence.ts';
/**
 * 快照账本：本次分析（一次 harness 运行）里，世界通过「产出快照的命名查询」真正返回过的试算快照。
 *
 * 为什么要有它（见 docs/SCENARIO_SNAPSHOT_CONTRACT.md）：
 *  - 试算的输入是**事实**，不能由模型逐字抄进工具参数——抄错、编造、费 token，而且页面上还会因为
 *    「确定性计算 + 版本号 + 证据」显得很权威。所以快照只在服务端保存，模型只拿到一个引用 id。
 *  - 引用只认本次分析里登记过的；换了来源系统（epoch 变了）、别的会话、编造的 id 一律查不到。
 *  - 和 `ReferenceLedger`（world_query 引用型参数）是同一个思路：账本只在内存里，不落盘、不跨会话。
 *
 * 约束：src/shared 不放这里（它只在服务端用）；不含任何计算，计算永远是内核做。
 */
import {
  computeShiftCapacity,
  type ShiftCapacityParams,
  type ShiftCapacitySnapshot,
} from '../../src/shared/scenarioShiftCapacity.ts';

/** 声明「这项查询返回的就是班次产能试算快照」的契约标识（卡片 operation.produces 的值） */
export const SHIFT_CAPACITY_SNAPSHOT_CONTRACT = 'shift_capacity_snapshot@1';

/** 一次分析里最多保留的快照数；超过就挤掉最早的，防止账本无限增长 */
const MAX_SNAPSHOTS = 8;
/** 单份快照序列化后的字符上限（与卡片上限同量级）；超过说明来源给的不是一份产线班次快照 */
const MAX_SNAPSHOT_CHARS = 400_000;

/** 登记成功后保存的内容：完整快照 + 它是怎么来的（来源与时点必须随快照走） */
export interface SnapshotEntry {
  sourceFingerprint: EvidenceSource | null;
  scope: PublicScope | null;
  evidenceVersion: string;
  id: string;
  worldId: string;
  operation: string;
  /** 来源系统的显示名（卡片里的 source.label / instance）；没有卡片就是 null */
  source: string | null;
  /** 世界返回的观测时间；没有就是 null（界面要如实显示「未提供」） */
  asOf: string | null;
  timeContext?: WorldTimeContext;
  receivedAt?: string;
  snapshot: ShiftCapacitySnapshot;
  /** 事实基线（snapshot.currentAllocation）；快照没给就是 null，此时不能出试算组件 */
  baseline: ShiftCapacityParams | null;
}

export type SnapshotRegisterResult =
  | { ok: true; entry: SnapshotEntry; summary: SnapshotSummary }
  | { ok: false; reason: string; errors?: { path: string; message: string }[] };

/** 返回给模型看的摘要：足够它决定「能不能做试算、想改哪些工序」，但不含逐项数据，所以没法照着抄 */
export interface SnapshotSummary {
  snapshot_id: string;
  site: string | null;
  line: string | null;
  shift: string | null;
  demand: string | null;
  as_of: string | null;
  time_context?: Record<string, unknown>;
  received_at?: string;
  processes: { id: string; name: string; kind: string }[];
  has_current_allocation: boolean;
  people_model: 'pools' | 'roster' | 'headcount_only';
  note: string;
}

export class SnapshotLedger {
  private readonly entries = new Map<string, SnapshotEntry>();
  private counter = 0;

  /**
   * 登记一份来自世界的快照。校验分两层：
   *  1. 形状：必须是对象、不超长；
   *  2. 内核能否用它算出基线——有输入错误就**不登记**，把错误原样（固定短句）告诉模型，
   *     由它如实报告，而不是让一份有毛病的快照进入试算。
   */
  register(input: { sourceFingerprint?: EvidenceSource | null; scope?: PublicScope | null; worldId: string; operation: string; source: string | null; asOf: string | null; timeContext?: WorldTimeContext; receivedAt?: string; data: unknown }): SnapshotRegisterResult {
    const data = input.data;
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return { ok: false, reason: '来源返回的不是一份快照对象' };
    let size = 0;
    try {
      size = JSON.stringify(data).length;
    } catch {
      return { ok: false, reason: '来源返回的快照无法序列化' };
    }
    if (size > MAX_SNAPSHOT_CHARS) return { ok: false, reason: '快照过大，请让来源按产线或班次缩小范围' };

    const snapshot = structuredClone(data) as ShiftCapacitySnapshot;
    const baseline = snapshot.currentAllocation && typeof snapshot.currentAllocation === 'object' ? snapshot.currentAllocation : null;
    // 用内核验一遍：没有基线就用空参数，只为暴露快照自身的输入错误（缺工序、日历坏等）
    const probe = computeShiftCapacity(snapshot, baseline ?? { processes: {} });
    const snapshotErrors = probe.inputErrors.filter((e) => !e.path.startsWith('params.'));
    if (snapshotErrors.length > 0) return { ok: false, reason: '快照本身有输入错误，不能用于试算', errors: snapshotErrors.slice(0, 5) };

    const id = `snap_${++this.counter}`;
    const sourceFingerprint = structuredClone(input.sourceFingerprint ?? null);
    const scope = structuredClone(input.scope ?? null);
    const evidenceVersion = createHash('sha256').update(JSON.stringify([
      SHIFT_CAPACITY_SNAPSHOT_CONTRACT, input.worldId, input.operation, sourceFingerprint, scope, input.asOf, snapshot,
    ])).digest('hex');
    const timeContext = input.timeContext ? structuredClone(input.timeContext) : undefined;
    const entry: SnapshotEntry = {
      id, worldId: input.worldId, operation: input.operation, source: input.source, asOf: input.asOf,
      sourceFingerprint, scope, evidenceVersion, snapshot, baseline,
      ...(timeContext ? { timeContext } : {}),
      ...(input.receivedAt ? { receivedAt: input.receivedAt } : {}),
    };
    this.entries.set(id, entry);
    if (this.entries.size > MAX_SNAPSHOTS) this.entries.delete(this.entries.keys().next().value as string);

    const people: SnapshotSummary['people_model'] = snapshot.personnel?.pools?.length ? 'pools' : snapshot.personnel?.roster?.length ? 'roster' : 'headcount_only';
    return {
      ok: true,
      entry,
      summary: {
        snapshot_id: id,
        site: snapshot.site ?? null,
        line: snapshot.line ?? null,
        shift: snapshot.shift ? `${snapshot.shift.start} ～ ${snapshot.shift.end}` : null,
        demand: snapshot.demand ? `${snapshot.demand.quantity}${snapshot.demand.unit ?? ''}` : null,
        as_of: input.asOf,
        ...(timeContext ? { time_context: timeContextToWire(timeContext) } : {}),
        ...(input.receivedAt ? { received_at: input.receivedAt } : {}),
        processes: (snapshot.processes ?? []).map((p) => ({ id: p.id, name: p.name ?? p.id, kind: p.kind })),
        has_current_allocation: baseline !== null,
        people_model: people,
        note: baseline
          ? '完整快照已由服务端保存，不会也不需要你复述。要做试算：调用 emit_report_ui，scenario 组件只填 snapshotId 和要试的改动（scenarioJson）。'
          : '这份快照没有给出当前实际分配（currentAllocation），没有可信基线，不能做试算；请如实告诉用户缺这项数据（可用 record_gap 记录）。',
      },
    };
  }

  /** 按引用取回；不存在（编造的、别的会话的、已被挤掉的）返回 null */
  get(id: unknown): SnapshotEntry | null {
    return typeof id === 'string' ? (this.entries.get(id) ?? null) : null;
  }

  size(): number {
    return this.entries.size;
  }
}
