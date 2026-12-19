/**
 * 可审核工作流模板库（#268）。
 * 从 SOP、成功任务和已确认专家条件生成候选；发布后固定依赖版本。
 * 当班核查使用本机假源样例，不冒充真实 MOM 查询。
 */
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import {
  findWorkflowCycle,
  redactWorkflowTrace,
  workflowSimilarity,
  type ShiftRow,
  type WorkflowParam,
  type WorkflowSourceKind,
  type WorkflowStep,
  type WorkflowTemplate,
  type WorkflowTraceStep,
} from '../src/shared/workflowTemplates.ts';

interface WorkflowRun {
  id: string;
  templateId: string;
  version: number;
  status: 'completed' | 'blocked' | 'needs_manual' | 'failed';
  reason: string;
  params: Record<string, string>;
  queryParams: Record<string, string>[];
  output: unknown;
  trace: WorkflowTraceStep[];
  writes: number;
  sourceLabel: string;
}

interface WorkflowFile {
  templates: WorkflowTemplate[];
  runs: WorkflowRun[];
}

const DEFAULT_BUDGET = { maxSteps: 8, maxQueries: 3 };
const FAKE_SOURCE = '本机假源样例，不是真实 MOM 部署';

const BUILTIN_ROWS: ShiftRow[] = [
  { ticket: 'WO-100', line: 'L1', shift: 'A', planned: 10, reported: 6 },
  { ticket: 'WO-200', line: 'L1', shift: 'A', planned: 8, reported: 8 },
  { ticket: 'WO-300', line: 'L2', shift: 'A', planned: 5, reported: 1 },
];

export function workflowPath(): string {
  const fromEnv = process.env.AGENTPOD_WORKFLOW_FILE?.trim();
  if (fromEnv) return fromEnv;
  return path.resolve(process.cwd(), '.agentpod_workflow_templates.json');
}

function now(): string {
  return new Date().toISOString();
}

function builtinSource(locator: string, excerpt: string) {
  return { kind: 'builtin' as const, locator, excerpt };
}

function shiftParams(): WorkflowParam[] {
  return [
    { id: 'line', label: '产线', type: 'line', required: true },
    { id: 'shift', label: '班次', type: 'shift', required: true },
    { id: 'ticket', label: '工单', type: 'ticket', required: false },
  ];
}

function shiftCheckStep(): WorkflowStep {
  return {
    id: 'shift-check',
    name: '核对当班计划与报工',
    kind: 'query',
    source: builtinSource('内置当班核查', '按产线和班次重新查询计划与报工'),
    dependsOn: [],
    inputs: ['line', 'shift', 'ticket'],
    outputs: ['shiftRows'],
    query: { operation: 'shift_plan_report' },
  };
}

function seedTemplates(): WorkflowTemplate[] {
  const stamp = '2026-01-01T00:00:00.000Z';
  const shift: WorkflowTemplate = {
    id: 'wf-shift-check',
    version: 1,
    name: '核对当班计划与报工',
    status: 'published',
    fullyAutomatic: true,
    parent: null,
    dependencies: [],
    params: shiftParams(),
    steps: [shiftCheckStep()],
    budget: DEFAULT_BUDGET,
    trialPassed: true,
    sourceKind: 'builtin',
    updatedAt: stamp,
  };
  const sharedRef = {
    id: 'shift-check',
    name: '核对当班计划与报工',
    kind: 'query' as const,
    source: builtinSource('引用 wf-shift-check@1', '共享当班核查步骤'),
    dependsOn: [],
    inputs: ['line', 'shift', 'ticket'],
    outputs: ['shiftRows'],
    ref: { templateId: 'wf-shift-check', version: 1, stepId: 'shift-check' },
  };
  const handover: WorkflowTemplate = {
    id: 'wf-handover-brief',
    version: 1,
    name: '交班简报',
    status: 'published',
    fullyAutomatic: true,
    parent: null,
    dependencies: [{ templateId: 'wf-shift-check', version: 1, stepId: 'shift-check' }],
    params: shiftParams(),
    steps: [
      sharedRef,
      {
        id: 'handover',
        name: '整理交接说明',
        kind: 'compute',
        source: builtinSource('交班简报', '根据当班核查结果写交接说明'),
        dependsOn: ['shift-check'],
        inputs: ['shiftRows'],
        outputs: ['brief'],
        compute: 'handover_summary',
      },
    ],
    budget: DEFAULT_BUDGET,
    trialPassed: true,
    sourceKind: 'builtin',
    updatedAt: stamp,
  };
  const delay: WorkflowTemplate = {
    ...handover,
    id: 'wf-delay-analysis',
    name: '延期风险分析',
    steps: [
      sharedRef,
      {
        id: 'delay',
        name: '排出延期工单',
        kind: 'compute',
        source: builtinSource('延期分析', '根据当班核查结果排序延期'),
        dependsOn: ['shift-check'],
        inputs: ['shiftRows'],
        outputs: ['delays'],
        compute: 'delay_rank',
      },
    ],
  };
  return [shift, handover, delay];
}

function emptyFile(): WorkflowFile {
  return { templates: seedTemplates(), runs: [] };
}

export function loadWorkflows(): WorkflowFile {
  const file = workflowPath();
  if (!fs.existsSync(file)) {
    const seeded = emptyFile();
    saveWorkflows(seeded);
    return seeded;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<WorkflowFile>;
    const templates = Array.isArray(raw.templates) && raw.templates.length > 0 ? raw.templates : seedTemplates();
    return { templates, runs: Array.isArray(raw.runs) ? raw.runs : [] };
  } catch {
    throw new Error('工作流模板文件损坏，已停止写入');
  }
}

function saveWorkflows(data: WorkflowFile): void {
  const file = workflowPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function findTemplate(data: WorkflowFile, id: string, version: number): WorkflowTemplate {
  const found = data.templates.find((item) => item.id === id && item.version === version);
  if (!found) throw new Error('未找到该工作流版本');
  return found;
}

function nextVersion(data: WorkflowFile, id: string): number {
  return data.templates.filter((item) => item.id === id).reduce((max, item) => Math.max(max, item.version), 0) + 1;
}

function text(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} 必填`);
  return value.trim();
}

function stripSecrets(value: string): string {
  return redactWorkflowTrace(value)
    .replace(/\bWO-\d+\b/g, '{{ticket}}')
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, '{{date}}')
    .replace(/\bEQ-[A-Za-z0-9-]+\b/g, '{{device}}');
}

function slug(name: string): string {
  const cleaned = name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return cleaned || `wf-${Date.now()}`;
}

function classifyStep(line: string): Pick<WorkflowStep, 'kind' | 'manualReason' | 'compute' | 'query'> {
  if (/人工|现场确认|人工确认/.test(line)) return { kind: 'manual', manualReason: '需现场或人工确认，不能自动执行' };
  if (/写入|下发|提交工单|改写/.test(line)) return { kind: 'write' };
  if (/延期|风险/.test(line)) return { kind: 'compute', compute: 'delay_rank' };
  if (/交接|交班/.test(line)) return { kind: 'compute', compute: 'handover_summary' };
  if (/当班|报工|工单|班次|计划/.test(line)) return { kind: 'query', query: { operation: 'shift_plan_report' } };
  return { kind: 'manual', manualReason: '未识别的步骤需人工核对' };
}

function stepFromLine(line: string, index: number, kind: WorkflowSourceKind, locator: string): WorkflowStep {
  const classified = classifyStep(line);
  return {
    id: `step-${index + 1}`,
    name: line.replace(/^\d+[\.、)]\s*/, '').slice(0, 40),
    kind: classified.kind,
    source: { kind, locator, excerpt: stripSecrets(line) },
    dependsOn: index === 0 ? [] : [`step-${index}`],
    inputs: classified.kind === 'query' ? ['line', 'shift', 'ticket'] : ['previous'],
    outputs: [`out-${index + 1}`],
    query: classified.query,
    compute: classified.compute,
    manualReason: classified.manualReason,
  };
}

function collectParams(steps: WorkflowStep[]): WorkflowParam[] {
  const params = shiftParams();
  if (steps.some((step) => step.source.excerpt.includes('{{date}}'))) {
    params.push({ id: 'date', label: '日期', type: 'date', required: true });
  }
  if (steps.some((step) => step.source.excerpt.includes('{{device}}'))) {
    params.push({ id: 'device', label: '设备', type: 'text', required: true });
  }
  return params;
}

export function findSimilarWorkflows(name: string, stepNames: string[]): Array<{ id: string; version: number; name: string; score: number }> {
  return loadWorkflows().templates
    .map((item) => ({ id: item.id, version: item.version, name: item.name, score: workflowSimilarity(item, name, stepNames) }))
    .filter((item) => item.score >= 0.2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
}

function assertRunnableShape(template: WorkflowTemplate): void {
  const cycle = findWorkflowCycle(template.steps);
  if (cycle) throw new Error(`工作流存在循环依赖：${cycle}`);
  for (const step of template.steps) {
    if (step.onFailure && !template.steps.some((item) => item.id === step.onFailure)) {
      throw new Error(`失败分支指向不存在的步骤：${step.onFailure}`);
    }
  }
}

export function extractWorkflowCandidate(input: Record<string, unknown>): { candidate: WorkflowTemplate; similar: ReturnType<typeof findSimilarWorkflows> } {
  const source = input.source;
  if (source !== 'sop' && source !== 'task' && source !== 'expert') throw new Error('只支持从 SOP、成功任务或已确认专家条件提取');
  const name = stripSecrets(text(input.name, 'name'));
  let lines: Array<{ text: string; locator: string }> = [];
  if (source === 'sop') {
    const body = text(input.text, 'text');
    lines = body.split(/\n+/).map((line) => line.trim()).filter(Boolean).map((line, index) => {
      const locator = line.match(/SOP\s*§\s*[\d.]+/)?.[0] || `SOP 第 ${index + 1} 行`;
      return { text: stripSecrets(line), locator };
    });
  } else if (source === 'task') {
    const steps = Array.isArray(input.steps) ? input.steps : [];
    lines = steps.flatMap((raw, index) => {
      const step = raw as { name?: unknown; status?: unknown; args?: Record<string, unknown> };
      if (step.status !== 'success' || typeof step.name !== 'string') return [];
      const args = step.args && typeof step.args === 'object' ? step.args : {};
      const safeArgs = Object.entries(args)
        .filter(([key]) => !/token|secret|password|api[_-]?key|temp/i.test(key))
        .map(([key, value]) => `${key}=${stripSecrets(String(value))}`)
        .join(' ');
      return [{ text: stripSecrets(`${step.name} ${safeArgs}`.trim()), locator: `任务成功步骤 ${index + 1}` }];
    });
    if (lines.length === 0) throw new Error('没有可沉淀的成功步骤');
  } else {
    if (input.confirmed !== true) throw new Error('只有已确认的专家条件才能生成候选');
    const condition = text(input.condition, 'condition');
    lines = [{ text: stripSecrets(condition), locator: stripSecrets(text(input.locator || '专家确认', 'locator')) }];
  }
  const steps = lines.map((line, index) => stepFromLine(line.text, index, source, line.locator));
  if (source === 'expert') {
    steps[0].kind = 'branch';
    steps[0].compute = undefined;
    steps[0].query = undefined;
  }
  const data = loadWorkflows();
  const candidate: WorkflowTemplate = {
    id: `wf-${slug(name)}`,
    version: nextVersion(data, `wf-${slug(name)}`),
    name,
    status: 'candidate',
    fullyAutomatic: steps.every((step) => step.kind !== 'manual' && step.kind !== 'write'),
    parent: null,
    dependencies: [],
    params: collectParams(steps),
    steps,
    budget: DEFAULT_BUDGET,
    trialPassed: false,
    sourceKind: source,
    updatedAt: now(),
  };
  assertRunnableShape(candidate);
  data.templates.push(candidate);
  saveWorkflows(data);
  return { candidate, similar: findSimilarWorkflows(name, steps.map((step) => step.name)) };
}

export function saveWorkflowTemplate(template: WorkflowTemplate): WorkflowTemplate {
  assertRunnableShape(template);
  const data = loadWorkflows();
  data.templates = data.templates.filter((item) => !(item.id === template.id && item.version === template.version));
  data.templates.push(template);
  saveWorkflows(data);
  return template;
}

function resolveStep(data: WorkflowFile, step: WorkflowStep): WorkflowStep {
  if (!step.ref) return step;
  const dep = findTemplate(data, step.ref.templateId, step.ref.version);
  if (dep.status === 'disabled') throw new Error(`依赖 ${dep.id}@${dep.version} 已停用，不会隐式升级`);
  if (dep.status !== 'published') throw new Error(`依赖 ${dep.id}@${dep.version} 尚未发布`);
  const source = dep.steps.find((item) => item.id === step.ref?.stepId);
  if (!source) throw new Error(`依赖步骤 ${step.ref.stepId} 不存在`);
  return { ...source, id: step.id, dependsOn: step.dependsOn, ref: step.ref };
}

function loadRows(): ShiftRow[] {
  const fixture = process.env.AGENTPOD_WORKFLOW_FIXTURE?.trim();
  if (!fixture) return BUILTIN_ROWS;
  const parsed = JSON.parse(fs.readFileSync(fixture, 'utf8')) as ShiftRow[];
  if (!Array.isArray(parsed)) throw new Error('假源样例格式不正确');
  return parsed;
}

function readParams(template: WorkflowTemplate, raw: Record<string, unknown>): Record<string, string> {
  const params: Record<string, string> = {};
  for (const spec of template.params) {
    const value = raw[spec.id];
    if (spec.required && (typeof value !== 'string' || !value.trim())) {
      throw new Error(`缺少参数：${spec.label}`);
    }
    if (typeof value === 'string' && value.trim()) params[spec.id] = value.trim();
  }
  return params;
}

function pushTrace(trace: WorkflowTraceStep[], step: WorkflowStep, status: WorkflowTraceStep['status'], detail: string): void {
  trace.push({ stepId: step.id, name: step.name, status, detail: redactWorkflowTrace(detail) });
}

export function runWorkflow(id: string, version: number, rawParams: Record<string, unknown>, mode: 'run' | 'trial' | 'desktop_refresh' = 'run'): WorkflowRun {
  const data = loadWorkflows();
  const template = findTemplate(data, id, version);
  const trace: WorkflowTraceStep[] = [];
  const queryParams: Record<string, string>[] = [];
  const finish = (status: WorkflowRun['status'], reason: string, output: unknown): WorkflowRun => {
    const run: WorkflowRun = {
      id: `run-${Date.now()}-${data.runs.length + 1}`,
      templateId: id,
      version,
      status,
      reason: redactWorkflowTrace(reason),
      params: {},
      queryParams,
      output,
      trace,
      writes: 0,
      sourceLabel: FAKE_SOURCE,
    };
    if (mode !== 'trial') {
      data.runs.push(run);
      saveWorkflows(data);
    }
    return run;
  };

  try {
    if (mode === 'desktop_refresh') {
      pushTrace(trace, template.steps[0] || shiftCheckStep(), 'skipped', '桌面刷新只读取已有结果，不执行写入');
      return finish('completed', '桌面刷新未触发写入', { writes: 0 });
    }
    if (mode === 'run' && template.status !== 'published') throw new Error('只有已发布版本可以直接运行');
    assertRunnableShape(template);
    const params = readParams(template, rawParams);
    const resolved = template.steps.map((step) => resolveStep(data, step));
    if (resolved.length > template.budget.maxSteps) {
      pushTrace(trace, resolved[0], 'blocked', `步骤数 ${resolved.length} 超过预算 ${template.budget.maxSteps}`);
      return finish('blocked', '超出步骤预算，已安全退出', null);
    }
    let rows: ShiftRow[] = [];
    let queries = 0;
    const outputs: Record<string, unknown> = {};
    for (const step of resolved) {
      if (step.kind === 'manual') {
        pushTrace(trace, step, 'manual', step.manualReason || '该步骤需要人工确认');
        return finish('needs_manual', '遇到人工步骤，已暂停等待确认', { stoppedAt: step.id });
      }
      if (step.kind === 'write') {
        pushTrace(trace, step, 'blocked', '写入请求未获批准，没有执行');
        return finish('blocked', '写入请求已拦截', { writes: 0 });
      }
      if (step.kind === 'branch') {
        pushTrace(trace, step, 'ok', `专家条件：${step.source.excerpt}`);
        outputs[step.id] = { condition: step.source.excerpt };
        continue;
      }
      if (step.kind === 'query' || step.ref) {
        queries += 1;
        if (queries > template.budget.maxQueries) {
          pushTrace(trace, step, 'blocked', `查询次数超过预算 ${template.budget.maxQueries}`);
          return finish('blocked', '超出查询预算，已安全退出', null);
        }
        const query = { line: params.line || '', shift: params.shift || '', ticket: params.ticket || '' };
        queryParams.push(query);
        rows = loadRows().filter((row) => row.line === query.line && row.shift === query.shift && (!query.ticket || row.ticket === query.ticket));
        outputs[step.id] = rows.map((row) => ({ ...row, gap: row.planned - row.reported }));
        pushTrace(trace, step, 'ok', `按产线 ${query.line}、班次 ${query.shift}${query.ticket ? `、工单 ${query.ticket}` : ''} 重新查询，返回 ${rows.length} 条`);
        continue;
      }
      if (step.compute === 'handover_summary') {
        const brief = rows.map((row) => ({ ticket: row.ticket, planned: row.planned, reported: row.reported, gap: row.planned - row.reported }));
        outputs[step.id] = { kind: 'handover', tickets: brief.map((item) => item.ticket), items: brief };
        pushTrace(trace, step, 'ok', `交接说明覆盖 ${brief.length} 张工单`);
        continue;
      }
      if (step.compute === 'delay_rank') {
        const delays = rows
          .filter((row) => row.reported < row.planned)
          .map((row) => ({ ticket: row.ticket, gap: row.planned - row.reported }))
          .sort((a, b) => b.gap - a.gap);
        outputs[step.id] = { kind: 'delay', tickets: delays.map((item) => item.ticket), items: delays };
        pushTrace(trace, step, 'ok', `延期工单 ${delays.length} 张`);
        continue;
      }
      if (step.compute === 'record_failure') {
        outputs[step.id] = { recovered: true };
        pushTrace(trace, step, 'ok', '已记录失败分支');
        continue;
      }
      pushTrace(trace, step, 'failed', '步骤无法映射到受支持节点');
      if (step.onFailure) {
        const branch = resolved.find((item) => item.id === step.onFailure);
        if (branch) {
          pushTrace(trace, branch, 'ok', '转入失败分支');
          continue;
        }
      }
      return finish('failed', '步骤失败且没有可用的失败分支', null);
    }
    const last = resolved[resolved.length - 1];
    return { ...finish('completed', '运行完成', outputs[last.id] ?? outputs), params };
  } catch (error) {
    const reason = error instanceof Error ? error.message : '运行失败';
    pushTrace(trace, template.steps[0] || shiftCheckStep(), 'blocked', reason);
    return finish('blocked', reason, null);
  }
}

export function trialWorkflow(id: string, version: number): WorkflowTemplate {
  const data = loadWorkflows();
  const template = findTemplate(data, id, version);
  if (template.status === 'disabled') throw new Error('已停用版本不能试跑');
  assertRunnableShape(template);
  const sample: Record<string, string> = {};
  for (const param of template.params) {
    if (param.id === 'line') sample.line = 'L1';
    else if (param.id === 'shift') sample.shift = 'A';
    else if (param.required) sample[param.id] = param.type === 'date' ? '2026-03-08' : '样例';
  }
  if (template.status === 'published') throw new Error('已发布版本请派生后再试跑');
  const result = runWorkflow(id, version, sample, 'trial');
  const latest = loadWorkflows();
  const current = findTemplate(latest, id, version);
  current.status = result.status === 'completed' || result.status === 'needs_manual' ? 'trialed' : 'candidate';
  current.trialPassed = result.status === 'completed' || result.status === 'needs_manual';
  current.fullyAutomatic = result.status === 'completed' && current.steps.every((step) => step.kind !== 'manual' && step.kind !== 'write');
  current.updatedAt = now();
  if (!current.trialPassed) {
    saveWorkflows(latest);
    throw new Error(result.reason || '试跑未通过');
  }
  saveWorkflows(latest);
  return current;
}

export function publishWorkflow(id: string, version: number): WorkflowTemplate {
  const data = loadWorkflows();
  const template = findTemplate(data, id, version);
  if (template.status !== 'trialed' || !template.trialPassed) throw new Error('试跑通过后才能审核发布');
  assertRunnableShape(template);
  for (const step of template.steps) resolveStep(data, step);
  template.status = 'published';
  template.updatedAt = now();
  saveWorkflows(data);
  return template;
}

export function disableWorkflow(id: string, version: number): WorkflowTemplate {
  const data = loadWorkflows();
  const template = findTemplate(data, id, version);
  template.status = 'disabled';
  template.updatedAt = now();
  saveWorkflows(data);
  return template;
}

export function deriveWorkflow(id: string, version: number, name?: string): WorkflowTemplate {
  const data = loadWorkflows();
  const parent = findTemplate(data, id, version);
  const derived: WorkflowTemplate = {
    ...structuredClone(parent),
    version: nextVersion(data, id),
    name: stripSecrets(name?.trim() || '') || `${parent.name} 派生`,
    status: 'candidate',
    parent: { id: parent.id, version: parent.version },
    trialPassed: false,
    updatedAt: now(),
  };
  data.templates.push(derived);
  saveWorkflows(data);
  return derived;
}

export function workflowRouter(): express.Router {
  const router = express.Router();
  const fail = (res: express.Response, error: unknown) => {
    res.status(400).json({ error: error instanceof Error ? error.message : '工作流请求失败' });
  };
  router.get('/', (_req, res) => {
    try {
      const data = loadWorkflows();
      res.json({ templates: data.templates, runs: data.runs, sourceLabel: FAKE_SOURCE });
    } catch (error) {
      fail(res, error);
    }
  });
  router.post('/extract', (req, res) => {
    try { res.json(extractWorkflowCandidate(req.body ?? {})); } catch (error) { fail(res, error); }
  });
  router.post('/:id/:version/trial', (req, res) => {
    try { res.json({ template: trialWorkflow(req.params.id, Number(req.params.version)) }); } catch (error) { fail(res, error); }
  });
  router.post('/:id/:version/publish', (req, res) => {
    try { res.json({ template: publishWorkflow(req.params.id, Number(req.params.version)) }); } catch (error) { fail(res, error); }
  });
  router.post('/:id/:version/disable', (req, res) => {
    try { res.json({ template: disableWorkflow(req.params.id, Number(req.params.version)) }); } catch (error) { fail(res, error); }
  });
  router.post('/:id/:version/derive', (req, res) => {
    try { res.json({ template: deriveWorkflow(req.params.id, Number(req.params.version), typeof req.body?.name === 'string' ? req.body.name : undefined) }); } catch (error) { fail(res, error); }
  });
  router.post('/:id/:version/run', (req, res) => {
    try {
      const mode = req.body?.mode === 'desktop_refresh' ? 'desktop_refresh' : 'run';
      const run = runWorkflow(req.params.id, Number(req.params.version), req.body?.params ?? {}, mode);
      res.status(run.status === 'completed' ? 200 : 409).json({ run });
    } catch (error) { fail(res, error); }
  });
  return router;
}
