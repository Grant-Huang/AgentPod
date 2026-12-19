import type { WorldTimeContext } from './worldTime.ts';
import type { EvidenceSource, PublicScope } from './worldEvidence.ts';
/**
 * A2UI `scenario / shift_capacity` 的类型与入口（计算本体在 `scenarioShiftCapacityCore.js`）。
 *
 * 为什么计算内核是独立的 .js 工厂函数：它要原样注入桌面沙箱 iframe，和会话报告、服务端用同一份代码，
 * 才能保证「相同快照 + 参数 + 模型版本 → 相同结果」。本文件只加类型，不含任何计算逻辑。
 * 约束：`src/shared/` 不得引用 Node 环境变量或 Node 内置模块。
 */
import { createShiftCapacityEngine } from './scenarioShiftCapacityCore.js';
import { createShiftCapacityViews } from './scenarioShiftCapacityViews.js';

/** 带单位的数值（节拍、标准工时）。value 缺失表示「缺数据」，不是 0 */
export interface ScenarioQuantity {
  value?: number | null;
  unit?: string;
}

/** 时间窗端点：数字 = 距班次开始的分钟数；字符串 = 带时区偏移的 ISO 时刻 */
export type ScenarioTime = number | string;

export interface ScenarioInterval {
  start: ScenarioTime;
  end: ScenarioTime;
  /** 扣减类型：outage / planned_downtime / breakdown 算停机；break / changeover 只是扣减 */
  kind?: string;
  reason?: string;
}

export interface ScenarioCalendar {
  /** 可用时段；缺省 = 整个班次窗口 */
  available?: ScenarioInterval[];
  /** 休息、计划停机、换型等扣减；重叠部分只扣一次 */
  deductions?: ScenarioInterval[];
}

export interface ShiftCapacityProcess {
  id: string;
  name?: string;
  kind: 'machine' | 'labor';
  /** machine：单台设备节拍（如 min/件） */
  cycleTime?: ScenarioQuantity;
  deviceIds?: string[];
  /** 工艺是否允许多台设备并行；缺省允许 */
  parallelDevices?: boolean;
  /** 每人同时照看的设备数；> 1 时需要 evidence（核验依据），否则人员可行性标「无法核验」 */
  devicesPerPerson?: { value?: number; evidence?: string };
  /** labor：人工标准工时（如 人分钟/件） */
  laborTime?: ScenarioQuantity;
  /** 工艺是否允许多人并行；缺省允许 */
  parallelPeople?: boolean;
  standardTimeSource?: string;
  /**
   * 效率系数（良率、速度损失等折减），(0, 1]。缺省 = 按名义节拍计算，结果的假设里会明说「不含损失」。
   * 它是事实或明确的假设，必须带 efficiencySource 说明来源。
   */
  efficiency?: number;
  efficiencySource?: string;
}

export interface ShiftCapacitySnapshot {
  snapshotId?: string;
  site?: string;
  line?: string;
  product?: { id?: string; routingVersion?: string; unit?: string };
  shift: { id?: string; start: string; end: string; timezone: string };
  demand: { quantity: number; unit?: string; planVersion?: string };
  asOf?: string;
  calendarVersion?: string;
  sources?: { name: string; ref?: string; asOf?: string }[];
  devices?: { id: string; name?: string; calendar?: ScenarioCalendar }[];
  personnel?: {
    roster?: { id: string; name?: string; skills?: string[]; calendar?: ScenarioCalendar }[];
    /**
     * 人数池（班组汇总）：只有班组、人数、可上的工序集合，没有姓名。默认推荐用它（不涉及个人信息，
     * 也更贴近真实系统能给出的去标识数据）；要做「同时段占用 / 在班」逐人核验再给 roster。
     * skills 缺省 = 没有资格记录（无法核验，不是「都能上」）。
     */
    pools?: { id: string; name?: string; headcount: number; skills?: string[]; calendar?: ScenarioCalendar }[];
    defaultCalendar?: ScenarioCalendar;
    qualificationSource?: string;
  };
  processes: ShiftCapacityProcess[];
  /**
   * 当前实际的分配（事实，来自世界）：试算的基线。会话报告里基线只能取它，不允许模型自己填；
   * 缺省时没有可信基线，会话里就不出试算组件。
   */
  currentAllocation?: ShiftCapacityParams;
}

export interface ShiftCapacityParams {
  processes: Record<string, { headcount: number; enabledDevices?: number; overtimeMinutes?: number }>;
  /** 情景需求目标；缺省用快照里的需求量 */
  demandQuantity?: number;
  /** 具体指派（可选）：给了才做「同时段占用 / 资格 / 在班」逐人核验 */
  assignments?: { personId: string; processId: string; start?: ScenarioTime; end?: ScenarioTime }[];
  /** 具体设备使用时段（可选）：给了才做「使用停机设备」核验 */
  deviceUse?: { deviceId: string; processId: string; start?: ScenarioTime; end?: ScenarioTime }[];
}

export type ShiftCapacityStatus = 'infeasible' | 'feasible_short' | 'feasible_meets' | 'cannot_compute';

export interface ShiftCapacityConstraint {
  code: string;
  severity: 'infeasible' | 'unverifiable';
  processId?: string;
  window?: { start: string; end: string };
  message: string;
}

export interface ShiftCapacityProcessResult {
  id: string;
  name: string;
  kind: 'machine' | 'labor';
  headcount: number;
  /** null = 缺关键数据，无法计算（不按 0 处理） */
  capacity: number | null;
  missing: string[];
  notes: string[];
  overtimeMinutes: number;
  effectiveMinutes?: number;
  rawUnits?: number;
  cycleMinPerUnit?: number;
  laborMinPerUnit?: number;
  devicesPerPerson?: number;
  enabledDevices?: number;
  terms: { resource: string; validMinutes: number; effectiveMinutes?: number }[];
  /** 本次采用的效率系数；1 = 名义 */
  efficiency?: number;
}

export interface ShiftCapacityResult {
  modelVersion: string;
  resultId: string | null;
  inputDigest: string | null;
  status: ShiftCapacityStatus;
  /** unverifiable = 有项目缺证据，只能给带假设的估算 */
  verification: 'verified' | 'unverifiable';
  demand: { quantity: number; unit?: string; planVersion: string | null } | null;
  lineCapacity: number | null;
  /** 需求 − 整线产能：正数缺口，负数富余 */
  gap: number | null;
  shortfall: number | null;
  surplus: number | null;
  bottlenecks: string[];
  processes: ShiftCapacityProcessResult[];
  constraints: ShiftCapacityConstraint[];
  inputErrors: { path: string; message: string }[];
  evidence: Record<string, unknown> | null;
}

export interface ScenarioOverrideRecord {
  path: string;
  /** 覆盖前的原值，永远保留 */
  original: unknown;
  value: unknown;
}

export interface ShiftCapacityEngine {
  MODEL_VERSION: string;
  computeShiftCapacity(snapshot: ShiftCapacitySnapshot, params: ShiftCapacityParams): ShiftCapacityResult;
  deriveScenario(
    baseline: ShiftCapacityParams,
    overrides: { processes?: ShiftCapacityParams['processes']; demandQuantity?: number }
  ): { params: ShiftCapacityParams; overrides: ScenarioOverrideRecord[] };
  compareResults(
    base: ShiftCapacityResult,
    scenario: ShiftCapacityResult
  ): {
    lineCapacityDelta: number | null;
    gapDelta: number | null;
    processes: { id: string; name: string; baseCapacity: number | null; scenarioCapacity: number | null; delta: number | null; baseHeadcount: number | null; scenarioHeadcount: number }[];
  };
  isStale(result: ShiftCapacityResult | null, snapshot: ShiftCapacitySnapshot, params: ShiftCapacityParams): boolean;
  createResultGate(): { begin(): number; accept(token: number): boolean; latest(): number };
  /** 键排序的稳定序列化，界面用它判断「草案是否和上次计算的参数一致」 */
  stableStringify(value: unknown): string;
}

/** 全站共用的单例；沙箱里则是同一个工厂函数在 iframe 内各自实例化 */
export const shiftCapacityEngine = createShiftCapacityEngine() as ShiftCapacityEngine;
/** 结果 → 展示描述（指标卡 / 图表 / 表格 / 洞察）。会话报告与桌面沙箱共用这一份，口径不会两边各写一份而漂移 */
export const shiftCapacityViews = createShiftCapacityViews();
export const computeShiftCapacity = shiftCapacityEngine.computeShiftCapacity;
export const deriveScenario = shiftCapacityEngine.deriveScenario;
export const compareResults = shiftCapacityEngine.compareResults;
export const isStale = shiftCapacityEngine.isStale;
export const createResultGate = shiftCapacityEngine.createResultGate;

// ───────────────────────── A2UI 组件形态与解析 ─────────────────────────

/** 已注册的试算计算器。首版只有 shift_capacity；未注册的类型一律拒绝，不猜 */
export const SCENARIO_TYPES = ['shift_capacity'] as const;
export type ScenarioType = (typeof SCENARIO_TYPES)[number];

/** 试算输入的来源：随组件一起展示，让用户看到「数据从哪个系统来、是哪一时刻的」 */
export interface ScenarioProvenance {
  evidenceVersion?: string;
  sourceFingerprint?: EvidenceSource | null;
  scope?: PublicScope | null;
  /** 服务端快照账本里的引用 id */
  snapshotId: string;
  worldId: string;
  operation: string;
  /** 来源系统显示名；卡片没给就是 null */
  source: string | null;
  /** 世界返回的观测时间；没有就是 null（界面如实显示「未提供」） */
  asOf: string | null;
  timeContext?: WorldTimeContext;
  receivedAt?: string;
}

/**
 * A2UI `scenario` 结构组件（渲染端收到的形态）。
 * 组件只携带「输入」（快照 + 基线参数 + 可选的初始方案参数），**不携带结果**：
 * 结果由渲染端用同一个确定性内核现算，所以会话报告和桌面沙箱永远一致，也不会出现存了旧结果的组件。
 *
 * 会话报告里的 snapshot / baseline 都是**服务端从本次分析的世界读取结果里取出来的**，不是模型写的
 * （见 docs/SCENARIO_SNAPSHOT_CONTRACT.md）；桌面里则由页面代码通过桥接读取后传入。
 */
export interface ScenarioComponent {
  id: string;
  kind: 'scenario';
  scenarioType: ScenarioType;
  title: string;
  subtitle?: string;
  layout?: 'full';
  snapshot: ShiftCapacitySnapshot;
  baseline: ShiftCapacityParams;
  /** 初始方案参数；缺省时方案 = 基线 */
  scenario?: ShiftCapacityParams;
  /** 输入来源（会话报告路径一定有；桌面页面代码自己传入时可没有） */
  provenance?: ScenarioProvenance;
}

/** 服务端按引用取回的一份快照及其出处 */
export interface ResolvedSnapshot {
  snapshot: ShiftCapacitySnapshot;
  /** 事实基线；null = 快照没给当前分配，不能出试算 */
  baseline: ShiftCapacityParams | null;
  provenance: ScenarioProvenance;
}
export type SnapshotResolver = (snapshotId: string) => ResolvedSnapshot | null;

/** 解析结果：失败时给固定短句原因（不回显模型给的任何内容），由调用方反馈给模型 */
export type ScenarioParseResult = { ok: true; component: ScenarioComponent } | { ok: false; reason: string };

/** 「要试的改动」是几行人数，不是快照：字符串形态也限得很小 */
const MAX_OVERRIDES_JSON_CHARS = 8_000;
/** 模型可以改的参数字段；指派、设备使用时段等具体时段不开放给会话里的试算 */
const OVERRIDABLE_FIELDS = ['headcount', 'enabledDevices', 'overtimeMinutes'] as const;

const isPlainObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** 读「要试的改动」：scenario 对象或 scenarioJson 字符串；缺省 = 不改；形状不对返回 null */
function readOverrides(item: Record<string, unknown>): Record<string, unknown> | undefined | null {
  let raw: unknown = item.scenario;
  if (raw === undefined && item.scenarioJson !== undefined) {
    if (typeof item.scenarioJson !== 'string' || item.scenarioJson.length > MAX_OVERRIDES_JSON_CHARS) return null;
    try {
      raw = JSON.parse(item.scenarioJson);
    } catch {
      return null;
    }
  }
  if (raw === undefined) return undefined;
  return isPlainObject(raw) ? raw : null;
}

/**
 * 把模型给出的原始项解析成 `scenario` 组件。
 *
 * 输入契约（见 docs/SCENARIO_SNAPSHOT_CONTRACT.md）：
 *  - 模型只给 `snapshotId`（本次分析里世界返回并由服务端保存的快照）和「要试的改动」；
 *  - 模型直接写进来的 snapshot / baseline 一律不接受——快照是事实，不是模型的产物；
 *  - 基线只取快照里的当前实际分配（currentAllocation），没有就不出试算。
 * 只做形状和引用检查；单位、范围、日历、可行性等业务校验由计算内核执行，错误在结果里逐条展示。
 */
export function parseScenarioComponent(item: Record<string, unknown>, id: string, resolve?: SnapshotResolver): ScenarioParseResult {
  const scenarioType = String(item.scenarioType || '');
  if (!(SCENARIO_TYPES as readonly string[]).includes(scenarioType)) return { ok: false, reason: '未注册的试算类型' };
  if (item.snapshot !== undefined || item.snapshotJson !== undefined || item.baseline !== undefined || item.baselineJson !== undefined) {
    return { ok: false, reason: '不接受直接写入的快照或基线：先用产出快照的世界查询取得 snapshot_id，再只传 snapshotId' };
  }
  if (typeof item.snapshotId !== 'string' || !item.snapshotId) return { ok: false, reason: '缺少 snapshotId' };
  const resolved = resolve ? resolve(item.snapshotId) : null;
  if (!resolved) return { ok: false, reason: '本次分析里没有这份快照（snapshotId 不存在或已失效）' };
  if (!resolved.baseline) return { ok: false, reason: '这份快照没有给出当前实际分配（currentAllocation），没有可信基线，不能做试算' };

  const overrides = readOverrides(item);
  if (overrides === null) return { ok: false, reason: '要试的改动（scenarioJson）形状不对' };
  let scenario: ShiftCapacityParams | undefined;
  if (overrides) {
    const known = new Set((resolved.snapshot.processes ?? []).map((p) => p.id));
    for (const k of Object.keys(overrides)) {
      if (k !== 'processes' && k !== 'demandQuantity') return { ok: false, reason: '改动里有不支持的字段（只能改各工序人数、启用设备数、加班分钟和需求目标）' };
    }
    const procs = overrides.processes;
    if (procs !== undefined) {
      if (!isPlainObject(procs)) return { ok: false, reason: '要试的改动（scenarioJson）形状不对' };
      for (const [pid, fields] of Object.entries(procs)) {
        if (!known.has(pid)) return { ok: false, reason: '改动里有快照中不存在的工序' };
        if (!isPlainObject(fields) || Object.keys(fields).some((f) => !(OVERRIDABLE_FIELDS as readonly string[]).includes(f))) {
          return { ok: false, reason: '改动里有不支持的字段（只能改各工序人数、启用设备数、加班分钟和需求目标）' };
        }
      }
    }
    scenario = shiftCapacityEngine.deriveScenario(resolved.baseline, overrides as { processes?: ShiftCapacityParams['processes']; demandQuantity?: number }).params;
  }
  return {
    ok: true,
    component: {
      id,
      kind: 'scenario',
      scenarioType: scenarioType as ScenarioType,
      title: typeof item.title === 'string' && item.title ? item.title : '班次产能与人员配置试算',
      subtitle: typeof item.subtitle === 'string' ? item.subtitle : undefined,
      layout: 'full',
      snapshot: resolved.snapshot,
      baseline: resolved.baseline,
      scenario,
      provenance: resolved.provenance,
    },
  };
}
