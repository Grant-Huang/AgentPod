/**
 * A2UI `scenario / shift_capacity` 的类型与入口（计算本体在 `scenarioShiftCapacityCore.js`）。
 *
 * 为什么计算内核是独立的 .js 工厂函数：它要原样注入桌面沙箱 iframe，和会话报告、服务端用同一份代码，
 * 才能保证「相同快照 + 参数 + 模型版本 → 相同结果」。本文件只加类型，不含任何计算逻辑。
 * 约束：`src/shared/` 不得引用 Node 环境变量或 Node 内置模块。
 */
import { createShiftCapacityEngine } from './scenarioShiftCapacityCore.js';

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
    defaultCalendar?: ScenarioCalendar;
    qualificationSource?: string;
  };
  processes: ShiftCapacityProcess[];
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
}

/** 全站共用的单例；沙箱里则是同一个工厂函数在 iframe 内各自实例化 */
export const shiftCapacityEngine = createShiftCapacityEngine() as ShiftCapacityEngine;
export const computeShiftCapacity = shiftCapacityEngine.computeShiftCapacity;
export const deriveScenario = shiftCapacityEngine.deriveScenario;
export const compareResults = shiftCapacityEngine.compareResults;
export const isStale = shiftCapacityEngine.isStale;
export const createResultGate = shiftCapacityEngine.createResultGate;
