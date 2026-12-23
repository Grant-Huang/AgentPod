/**
 * 班次达成偏差分析（docs/SHIFT_ATTAINMENT_SCENARIO.md）。
 *
 * 读取顺序、门禁和结论分类都由这里的确定性代码决定，不交给模型：
 *   1. 按契约名 shift_attainment@1 读达成（翻完订单页）；
 *   2. 用同一时间窗读 equipment_losses@1、quality_yield@1（缺了照常出结论，并说明缺口）；
 *   3. 按门禁 G1–G7 给出事实、线索和缺口，每条带证据编号。
 * 只认契约名，不写任何外部系统的操作标识（设计宪章第 11 条）。
 */
import { createHash } from 'node:crypto';
import type { CardOperation, WorldCard } from './world/types.ts';
import type { WorldRegistry } from './world/registry.ts';
import { WorldError } from './world/errors.ts';
import { ReferenceLedger } from './world/queryGuard.ts';

export const ATTAINMENT_CONTRACT = 'shift_attainment@1';
export const LOSSES_CONTRACT = 'equipment_losses@1';
export const QUALITY_CONTRACT = 'quality_yield@1';

/** 订单明细每页条数（来源上限 50）与最多翻页数；超过就声明只覆盖部分 */
const PAGE_LIMIT = 50;
const MAX_PAGES = 20;
/** 来源的损失读取内部只取一页 100 台设备，读满 100 台时可能不完整 */
const LOSSES_DEVICE_PAGE = 100;
/** 线索里最多列出的设备数 */
const MAX_DEVICE_CLUES = 5;
/** 回包缺口里表示“工单没有产线归属”的代码：出现时合格量是运行级数值 */
const LINE_ALIAS_GAP = 'work_order_line_alias';

export interface AttainmentScope {
  line: string;
  shift: string;
  local_date: string;
}

export interface EvidenceRef {
  id: string;
  contract: string;
  operation: string;
  committedMinute: number | null;
  truncated: boolean;
  pages: number;
}

export interface AttainmentFact {
  key: string;
  label: string;
  value: number | string | null;
  unit?: string;
  /** line：本线数值；run：整个运行的数值（来源无法按产线归属） */
  coverage: 'line' | 'run' | 'shift';
  evidence: string;
}

export interface AttainmentClue {
  kind: 'equipment' | 'quality';
  subject: string;
  text: string;
  evidence: string;
}

export interface AttainmentReport {
  analysisId: string;
  version: number;
  scope: AttainmentScope;
  shiftEnded: boolean | null;
  window: { fromMinute: number; toMinute: number } | null;
  facts: AttainmentFact[];
  clues: AttainmentClue[];
  gaps: string[];
  notes: string[];
  evidence: EvidenceRef[];
}

type Data = Record<string, unknown>;

/** 来源对空求和可能给出 -0.0：统一成 0，空值保持空值（§7 第 4 条） */
export function num(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Object.is(value, -0) ? 0 : value;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function evidenceId(worldId: string, operation: string, args: unknown, data: unknown): string {
  return createHash('sha256').update(JSON.stringify([worldId, operation, args, data])).digest('hex').slice(0, 16);
}

/** 找出卡片里声明某契约、且已接入的查询；按契约名匹配，不认操作名 */
export function operationFor(card: WorldCard | undefined, contract: string): CardOperation | undefined {
  return card?.operations.find((op) => op.kind === 'query' && op.produces === contract && op.status !== 'not_connected');
}

interface Read { data: Data; evidence: EvidenceRef; }

/** 读达成并翻完订单页。各页的已提交分钟必须一致，否则整份作废重读（由调用方处理）。 */
async function readAttainment(registry: WorldRegistry, worldId: string, op: CardOperation, scope: AttainmentScope): Promise<Read> {
  const ledger = new ReferenceLedger();
  const orders: unknown[] = [];
  let first: Data | null = null;
  let truncated = false;
  let offset = 0;
  let pages = 0;
  let complete = false;
  const pageable = op.parameters?.some((p) => p.name === 'offset') && op.parameters?.some((p) => p.name === 'limit');
  while (pages < MAX_PAGES) {
    const args: Record<string, string | number> = { ...scope };
    if (pageable) Object.assign(args, { limit: PAGE_LIMIT, offset });
    const result = await registry.query(worldId, { operation: op.id, arguments: args }, { refs: ledger });
    pages += 1;
    truncated ||= result.truncated;
    const data = result.data;
    if (first && num(data.committed_minute) !== num(first.committed_minute)) {
      throw new WorldError('WORLD_UNAVAILABLE', '翻页期间来源推进了，请重试');
    }
    first ??= data;
    if (Array.isArray(data.orders)) orders.push(...data.orders);
    const next = num(data.next_offset);
    if (!pageable || next === null) { complete = true; break; }
    offset = next;
  }
  if (!first) throw new WorldError('INVALID_SOURCE_RESPONSE', '没有读到达成数据');
  const data = { ...first, orders };
  return {
    data,
    evidence: {
      id: evidenceId(worldId, op.id, scope, data),
      contract: ATTAINMENT_CONTRACT,
      operation: op.id,
      committedMinute: num(first.committed_minute),
      truncated: truncated || !complete,
      pages,
    },
  };
}

async function readWindow(registry: WorldRegistry, worldId: string, op: CardOperation, contract: string, from: number, to: number): Promise<Read> {
  const args = { from_minute: from, to_minute: to };
  const result = await registry.query(worldId, { operation: op.id, arguments: args }, { refs: new ReferenceLedger() });
  return {
    data: result.data,
    evidence: {
      id: evidenceId(worldId, op.id, args, result.data),
      contract,
      operation: op.id,
      committedMinute: num(result.data.committed_minute),
      truncated: result.truncated,
      pages: 1,
    },
  };
}

/** G1：回包的产线、班次、日期必须就是这次限定的范围 */
export function checkScope(data: Data, scope: AttainmentScope): void {
  const shift = data.shift && typeof data.shift === 'object' ? data.shift as Data : {};
  if (text(data.line) !== scope.line || text(shift.id) !== scope.shift || text(shift.local_date) !== scope.local_date) {
    throw new WorldError('INVALID_SOURCE_RESPONSE', '返回的产线、班次或日期不在这次限定范围内');
  }
}

/** 由读数生成事实、线索和缺口。纯函数，便于测试。 */
export function composeReport(input: {
  scope: AttainmentScope;
  attainment: Read;
  losses: Read | null;
  quality: Read | null;
  missing: string[];
  window: { fromMinute: number; toMinute: number } | null;
  sameCut: boolean;
}): Omit<AttainmentReport, 'analysisId' | 'version'> {
  const { scope, attainment, losses, quality, window } = input;
  const d = attainment.data;
  const ev = attainment.evidence.id;
  const sourceGaps = Array.isArray(d.gaps) ? d.gaps.filter((g): g is string => typeof g === 'string') : [];
  const runLevel = sourceGaps.includes(LINE_ALIAS_GAP);
  const committed = num(d.committed_minute);
  const to = num(d.to_minute);
  // G2：已提交分钟早于班次结束，差额不作最终结论（班次结束分钟是半开区间的右端）
  const shiftEnded = committed === null || to === null ? null : committed + 1 >= to;
  const notes: string[] = [];
  const gaps = [...sourceGaps];
  const plan = num(d.plan_quantity);
  const qualified = num(d.qualified_quantity);
  const rate = num(d.attainment_rate);

  const facts: AttainmentFact[] = [
    { key: 'plan_quantity', label: '计划量', value: plan, coverage: 'line', evidence: ev },
    {
      key: 'qualified_quantity',
      label: runLevel ? '合格量（整个运行，来源无法按产线归属）' : '合格量',
      value: qualified,
      coverage: runLevel ? 'run' : 'line',
      evidence: ev,
    },
    // §7 第 2 条：待检量不按班次窗口过滤，一律标为运行当前待检
    { key: 'pending_inspection_quantity', label: '待检量（运行当前，不限本班）', value: num(d.pending_inspection_quantity), coverage: 'run', evidence: ev },
  ];
  // G7：计划为零或来源没给达成率时不显示；运行级合格量也不配算本线达成率
  if (!runLevel && plan !== null && plan > 0 && rate !== null) {
    facts.push({ key: 'attainment_rate', label: '达成率', value: rate, coverage: 'line', evidence: ev });
    const gap = num(d.gap_quantity);
    if (gap !== null) facts.push({ key: 'gap_quantity', label: shiftEnded === false ? '差额（班次未结束）' : '差额', value: gap, coverage: 'line', evidence: ev });
  }
  if (runLevel) notes.push('来源无法把工单归到产线，合格量是整个运行的数值，因此不给本线达成率和差额。');
  if (plan === 0) notes.push('计划量为 0，不计算达成率。');
  if (shiftEnded === false) notes.push('班次尚未结束，数值截至已提交分钟，不是本班最终结果。');
  if (attainment.evidence.truncated) notes.push('订单明细没有全部读到，只覆盖部分。');
  const delivery = d.delivery && typeof d.delivery === 'object' ? d.delivery as Data : {};
  for (const [key, label] of [['overdue_open', '未完工逾期工单'], ['completed_late', '已完工迟交工单']] as const) {
    const value = num(delivery[key]);
    if (value !== null) facts.push({ key, label, value, unit: '张', coverage: runLevel ? 'run' : 'line', evidence: ev });
  }

  if (!window) notes.push('班次尚未开始，没有读取设备和质量数据。');
  for (const item of input.missing) gaps.push(item);
  if (!input.sameCut) notes.push('几次读取之间来源推进了，设备和质量线索与达成数据不是同一截面，不做对照。');

  const clues: AttainmentClue[] = [];
  if (losses && input.sameCut) {
    const items = Array.isArray(losses.data.items) ? losses.data.items as Data[] : [];
    // G6：来源只取一页 100 台
    if (items.length >= LOSSES_DEVICE_PAGE) notes.push('设备损失读满 100 台，可能没有覆盖全部设备。');
    const ranked = items
      .map((item) => {
        const l = item.losses && typeof item.losses === 'object' ? item.losses as Data : {};
        const fault = num(l.fault_minutes) ?? 0;
        const repair = num(l.repair_minutes) ?? 0;
        const changeover = num(l.changeover_minutes) ?? 0;
        const unallocated = num(l.unallocated_minutes);
        return { id: text(item.equipment_id) ?? '未知设备', fault, repair, changeover, unallocated, total: fault + repair + changeover };
      })
      .filter((row) => row.total > 0)
      .sort((a, b) => b.total - a.total)
      .slice(0, MAX_DEVICE_CLUES);
    for (const row of ranked) {
      const parts = [`故障 ${row.fault} 分钟`, `维修 ${row.repair} 分钟`, `换型 ${row.changeover} 分钟`];
      if (row.unallocated) parts.push(`未归类 ${row.unallocated} 分钟`);
      clues.push({ kind: 'equipment', subject: row.id, text: `${row.id}：${parts.join('，')}（整个运行，未按产线过滤）`, evidence: losses.evidence.id });
    }
    if (losses.evidence.truncated) notes.push('设备损失结果被截断。');
  }
  if (quality && input.sameCut) {
    const q = quality.data;
    const inspected = num(q.inspected_quantity);
    const defective = num(q.defective_quantity);
    if (inspected !== null && defective !== null) {
      clues.push({ kind: 'quality', subject: '首检', text: `受检 ${inspected} 件，不良 ${defective} 件（整个运行，未按产线过滤）`, evidence: quality.evidence.id });
    }
    if (Array.isArray(q.gaps)) for (const g of q.gaps) if (typeof g === 'string') gaps.push(`quality:${g}`);
    if (quality.evidence.truncated) notes.push('质量结果被截断。');
  }
  if (clues.length) notes.push('线索只是同一时间窗内的现象，不是根因；停机分钟不能直接换算成少做的件数。');

  return {
    scope,
    shiftEnded,
    window,
    facts,
    clues,
    gaps: [...new Set(gaps)],
    notes,
    evidence: [attainment, losses, quality].filter((r): r is Read => r !== null).map((r) => r.evidence),
  };
}

/** 运行一次分析。来源中途推进时整组重读一次（G3），仍不一致就不做对照。 */
export async function runShiftAttainment(params: {
  registry: WorldRegistry;
  worldId: string;
  scope: AttainmentScope;
  analysisId: string;
  version: number;
}): Promise<AttainmentReport> {
  const { registry, worldId, scope } = params;
  const card = await registry.card(worldId);
  const op = operationFor(card, ATTAINMENT_CONTRACT);
  if (!op) throw new WorldError('ACCESS_DENIED', '来源没有声明班次达成查询');
  const lossesOp = operationFor(card, LOSSES_CONTRACT);
  const qualityOp = operationFor(card, QUALITY_CONTRACT);
  const missing: string[] = [];
  if (!lossesOp) missing.push('未接入设备损失读取');
  if (!qualityOp) missing.push('未接入质量良率读取');

  let last: ReturnType<typeof composeReport> | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const attainment = await readAttainment(registry, worldId, op, scope);
    checkScope(attainment.data, scope);
    const from = num(attainment.data.from_minute);
    const end = num(attainment.data.to_minute);
    const committed = attainment.evidence.committedMinute;
    // 时间窗裁到已提交分钟：来源拒绝超过已提交分钟的窗口
    const window = from !== null && end !== null && committed !== null && committed >= from
      ? { fromMinute: from, toMinute: Math.min(end, committed + 1) }
      : null;
    const extra = [...missing];
    const optional = async (readOp: CardOperation | undefined, contract: string, label: string): Promise<Read | null> => {
      if (!readOp || !window) return null;
      try {
        return await readWindow(registry, worldId, readOp, contract, window.fromMinute, window.toMinute);
      } catch (error) {
        extra.push(`${label}读取失败（${error instanceof WorldError ? error.code : '未知错误'}）`);
        return null;
      }
    };
    const losses = await optional(lossesOp, LOSSES_CONTRACT, '设备损失');
    const quality = await optional(qualityOp, QUALITY_CONTRACT, '质量良率');
    const cuts = [attainment, losses, quality].filter((r): r is Read => r !== null).map((r) => r.evidence.committedMinute);
    const sameCut = cuts.every((c) => c === cuts[0]);
    last = composeReport({ scope, attainment, losses, quality, missing: extra, window, sameCut });
    if (sameCut) break;
  }
  return { analysisId: params.analysisId, version: params.version, ...last! };
}
