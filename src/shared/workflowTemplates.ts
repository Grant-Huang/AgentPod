/**
 * 可审核工作流模板的共享类型与纯校验（#268）。
 * 前后端共用，不能读取环境变量或 Node 内置模块。
 */

export type WorkflowParamType = 'text' | 'number' | 'date' | 'line' | 'shift' | 'ticket';
export type WorkflowStepKind = 'query' | 'compute' | 'manual' | 'write' | 'branch';
export type WorkflowStatus = 'candidate' | 'trialed' | 'published' | 'disabled';
export type WorkflowSourceKind = 'sop' | 'task' | 'expert' | 'builtin';

export interface WorkflowParam {
  id: string;
  label: string;
  type: WorkflowParamType;
  required: boolean;
}

export interface WorkflowSource {
  kind: WorkflowSourceKind;
  locator: string;
  excerpt: string;
}

export interface WorkflowStepRef {
  templateId: string;
  version: number;
  stepId: string;
}

export interface WorkflowStep {
  id: string;
  name: string;
  kind: WorkflowStepKind;
  source: WorkflowSource;
  dependsOn: string[];
  inputs: string[];
  outputs: string[];
  ref?: WorkflowStepRef;
  query?: { operation: 'shift_plan_report' };
  compute?: 'handover_summary' | 'delay_rank' | 'record_failure';
  onFailure?: string;
  manualReason?: string;
}

export interface WorkflowDependency {
  templateId: string;
  version: number;
  stepId: string;
}

export interface WorkflowTemplate {
  id: string;
  version: number;
  name: string;
  status: WorkflowStatus;
  fullyAutomatic: boolean;
  parent: { id: string; version: number } | null;
  dependencies: WorkflowDependency[];
  params: WorkflowParam[];
  steps: WorkflowStep[];
  budget: { maxSteps: number; maxQueries: number };
  trialPassed: boolean;
  sourceKind: WorkflowSourceKind;
  updatedAt: string;
}

export interface ShiftRow {
  ticket: string;
  line: string;
  shift: string;
  planned: number;
  reported: number;
}

export interface WorkflowTraceStep {
  stepId: string;
  name: string;
  status: 'ok' | 'skipped' | 'blocked' | 'failed' | 'manual';
  detail: string;
}

/** 步骤依赖成环时返回环上的一个步骤 id，否则返回 null。 */
export function findWorkflowCycle(steps: Array<Pick<WorkflowStep, 'id' | 'dependsOn'>>): string | null {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const walk = (id: string): string | null => {
    if (visiting.has(id)) return id;
    if (visited.has(id)) return null;
    visiting.add(id);
    const step = byId.get(id);
    for (const dep of step?.dependsOn || []) {
      const hit = walk(dep);
      if (hit) return hit;
    }
    visiting.delete(id);
    visited.add(id);
    return null;
  };
  for (const step of steps) {
    const hit = walk(step.id);
    if (hit) return hit;
  }
  return null;
}

/** 运行轨迹里去掉密钥、令牌、临时路径和邮箱，业务参数名保留。 */
export function redactWorkflowTrace(text: string): string {
  return text
    .replace(/\bsk-[A-Za-z0-9_-]{6,}\b/g, '[已隐藏密钥]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [已隐藏]')
    .replace(/\b(token|api[_-]?key|password|secret)\s*[:=]\s*\S+/gi, '$1=[已隐藏]')
    .replace(/\/tmp\/[^\s"'，。]+/g, '[已隐藏临时路径]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[已隐藏邮箱]');
}

export function workflowSimilarity(left: WorkflowTemplate, rightName: string, rightSteps: string[]): number {
  const tokens = (value: string) => value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((part) => part.length >= 2);
  const leftTokens = new Set([...tokens(left.name), ...left.steps.flatMap((step) => tokens(step.name))]);
  const rightTokens = new Set([...tokens(rightName), ...rightSteps.flatMap((name) => tokens(name))]);
  if (leftTokens.size === 0 || rightTokens.size === 0) return 0;
  let hit = 0;
  for (const token of rightTokens) if (leftTokens.has(token)) hit += 1;
  return hit / Math.max(leftTokens.size, rightTokens.size);
}
