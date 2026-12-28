/**
 * 工作桌面「数据源 × 组件资格矩阵」共享纯函数模块（P0）。
 *
 * 边界（docs/DESKTOP_DATA_GOAL_COMPONENT_SPEC.md）：
 *  - 零外部依赖、零 Node 内置模块、绝不读取 process.env（前后端共用）；
 *  - 不识别任何具体外部系统名（宪章第 11 条），仅基于能力卡片的通用字段与契约 produces；
 *  - 区分显式声明（card_declared）、试读证实（trial_verified）与启发式（heuristic）。
 */
import type { DesktopBlockChartKind, DesktopBlockDerived, DesktopBlockType } from './desktopBlocks.ts';
import type { DesktopDesignSpec } from './desktopSpec.ts';
import type { DesktopWorldOperation } from './desktopTypes.ts';

/** 字段的通用语义角色（与具体外部系统解耦） */
export type FieldRole =
  | 'entity_id'
  | 'timestamp'
  | 'interval_start'
  | 'interval_end'
  | 'status_enum'
  | 'category'
  | 'measure'
  | 'ratio'
  | 'spec_limit'
  | 'sequence'
  | 'nested_array'
  | 'text_label';

/** 试读摘要（可选）：由服务端试读后传入，纯函数不发起任何 IO */
export interface TrialFieldSummary {
  verified: boolean;
  partialCoverage?: boolean;
  /** 每个字段路径的非空/缺失状态 */
  fieldStates?: Record<string, 'present' | 'all_null' | 'missing'>;
  /** 每个列表路径是否有多条记录（用于安灯最新态判断） */
  duplicateEntityRows?: Record<string, boolean>;
}

/** 单字段画像：保留来源卡片原始声明 + 确定性推导角色 */
export interface FieldProfile {
  path: string;
  containerPath?: string;
  rawType: string;
  unit?: string;
  meaning: string;
  nullable?: boolean;
  nullMeans?: string;
  identifierKind?: string;
  roles: FieldRole[];
  evidence: 'card_declared' | 'trial_verified' | 'heuristic';
  navigable?: boolean;
  orderable?: boolean;
  enumValues?: Array<string | number | boolean>;
  sampleStatus?: 'present' | 'all_null' | 'missing' | 'untested';
}

/** 从操作参数推导出的确定性筛选控件 */
export interface DerivedControlSlot {
  paramName: string;
  label: string;
  inputKind: 'select' | 'number' | 'text' | 'boolean' | 'instant' | 'upstream_ref';
  required: boolean;
  options?: Array<string | number | boolean>;
  minValue?: number;
  maxValue?: number;
  maxLength?: number;
  upstream?: { operationId: string; field: string };
}

/** 一个已启用只读操作的统一数据画像 */
export interface DataSourceProfile {
  worldId: string;
  operationId: string;
  label: string;
  produces?: string;
  kind: Extract<DesktopWorldOperation['kind'], 'query' | 'observe'>;
  mode?: 'get' | 'list';
  listPaths: string[];
  scalarFields: FieldProfile[];
  listFields: Record<string, FieldProfile[]>;
  controls: DerivedControlSlot[];
  trialVerified: boolean;
  partialCoverage?: boolean;
  duplicateEntityRows?: Record<string, boolean>;
}

/** 12 列网格的统一标准宽度（替代 5/7 与 4/8 并存） */
export type GridSpan = 3 | 4 | 6 | 8 | 12;

/** 面向数据源映射的统一组件类型 */
export type MappedComponentKind =
  | 'kpi_stat'
  | 'metric_grid'
  | 'table'
  | 'insight'
  | 'scenario'
  | DesktopBlockChartKind
  | 'bar'
  | 'combo'
  | 'spc_control'
  | 'histogram'
  | 'scatter'
  | 'gauge';

export interface ComponentLayoutSpec {
  defaultSpan: GridSpan;
  minWidthPx: number;
  comfortableWidthPx: [number, number];
  defaultHeightPx: number;
  narrowBehavior: 'full_width' | 'pair_half' | 'horizontal_scroll' | 'two_col_grid';
}

export interface ComponentSlotRule {
  slot:
    | 'label'
    | 'value'
    | 'series'
    | 'state'
    | 'start'
    | 'end'
    | 'order'
    | 'process'
    | 'wait'
    | 'move'
    | 'wip'
    | 'count'
    | 'takt'
    | 'limit'
    | 'columns'
    | 'detail';
  label: string;
  required: boolean;
  acceptRoles: FieldRole[];
  multiple?: boolean;
}

export type EligibilityStatus = 'eligible' | 'needs_input' | 'ineligible';

export interface ComponentEligibility {
  kind: MappedComponentKind;
  title: string;
  status: EligibilityStatus;
  layout: ComponentLayoutSpec;
  matchedSlots: Record<string, string[]>;
  missingSlots: Array<{ slot: string; label: string; acceptRoles: FieldRole[] }>;
  requiredInputs: DerivedControlSlot[];
  reasons: string[];
  verifiableInHost: boolean;
  suggestedDerived?: DesktopBlockDerived[];
  /** 建议使用的列表路径（标量组件为空） */
  sourcePath?: string;
}

/** 从会话「成果 · 组件」发起设计时传递的结构化种子（仅作起点，服务端必须重验） */
export interface VerifiedComponentSeed {
  sourceSessionId: string;
  sourceMessageId: string;
  suggestedTitle: string;
  componentKind: 'metric_grid' | 'chart' | 'table' | 'insight' | 'scenario';
  sourceRef?: {
    worldId: string;
    operationId: string;
    arguments?: Record<string, string | number | boolean | string[]>;
    fields: string[];
    unit?: string;
  };
  metadataOnly?: {
    sourceLabel?: string;
    unit?: string;
    windowLabel?: string;
    grainLabel?: string;
  };
}

/** 统一组件尺寸与退化契约（设计态与运行态共用） */
export const COMPONENT_LAYOUT_SPECS: Record<MappedComponentKind, ComponentLayoutSpec> = {
  kpi_stat: { defaultSpan: 3, minWidthPx: 160, comfortableWidthPx: [200, 280], defaultHeightPx: 100, narrowBehavior: 'two_col_grid' },
  metric_grid: { defaultSpan: 12, minWidthPx: 320, comfortableWidthPx: [640, 1400], defaultHeightPx: 116, narrowBehavior: 'two_col_grid' },
  table: { defaultSpan: 12, minWidthPx: 480, comfortableWidthPx: [720, 1600], defaultHeightPx: 320, narrowBehavior: 'horizontal_scroll' },
  insight: { defaultSpan: 12, minWidthPx: 280, comfortableWidthPx: [320, 840], defaultHeightPx: 96, narrowBehavior: 'full_width' },
  scenario: { defaultSpan: 12, minWidthPx: 560, comfortableWidthPx: [840, 1200], defaultHeightPx: 360, narrowBehavior: 'full_width' },
  timeline: { defaultSpan: 8, minWidthPx: 460, comfortableWidthPx: [640, 1080], defaultHeightPx: 260, narrowBehavior: 'full_width' },
  andon: { defaultSpan: 12, minWidthPx: 320, comfortableWidthPx: [640, 1400], defaultHeightPx: 220, narrowBehavior: 'two_col_grid' },
  pareto: { defaultSpan: 4, minWidthPx: 280, comfortableWidthPx: [320, 460], defaultHeightPx: 260, narrowBehavior: 'full_width' },
  trend: { defaultSpan: 8, minWidthPx: 460, comfortableWidthPx: [640, 960], defaultHeightPx: 260, narrowBehavior: 'full_width' },
  vsm: { defaultSpan: 12, minWidthPx: 640, comfortableWidthPx: [960, 1440], defaultHeightPx: 280, narrowBehavior: 'horizontal_scroll' },
  bar: { defaultSpan: 6, minWidthPx: 320, comfortableWidthPx: [420, 680], defaultHeightPx: 240, narrowBehavior: 'full_width' },
  combo: { defaultSpan: 8, minWidthPx: 460, comfortableWidthPx: [640, 960], defaultHeightPx: 260, narrowBehavior: 'full_width' },
  spc_control: { defaultSpan: 8, minWidthPx: 460, comfortableWidthPx: [640, 1040], defaultHeightPx: 260, narrowBehavior: 'full_width' },
  histogram: { defaultSpan: 4, minWidthPx: 300, comfortableWidthPx: [340, 520], defaultHeightPx: 260, narrowBehavior: 'pair_half' },
  scatter: { defaultSpan: 6, minWidthPx: 340, comfortableWidthPx: [440, 680], defaultHeightPx: 260, narrowBehavior: 'full_width' },
  gauge: { defaultSpan: 4, minWidthPx: 220, comfortableWidthPx: [260, 380], defaultHeightPx: 200, narrowBehavior: 'two_col_grid' },
};

interface CatalogEntry {
  kind: MappedComponentKind;
  title: string;
  verifiableInHost: boolean;
  requiresList: boolean;
  slots: ComponentSlotRule[];
}

export const COMPONENT_CATALOG: ReadonlyArray<CatalogEntry> = [
  {
    kind: 'kpi_stat',
    title: '关键指标卡',
    verifiableInHost: true,
    requiresList: false,
    slots: [{ slot: 'value', label: '指标数值', required: true, acceptRoles: ['measure', 'ratio'] }],
  },
  {
    kind: 'metric_grid',
    title: '指标卡组',
    verifiableInHost: true,
    requiresList: false,
    slots: [{ slot: 'value', label: '指标数值组', required: true, acceptRoles: ['measure', 'ratio'], multiple: true }],
  },
  {
    kind: 'trend',
    title: '趋势图',
    verifiableInHost: true,
    requiresList: true,
    slots: [
      { slot: 'label', label: '时间横轴', required: true, acceptRoles: ['timestamp', 'interval_start'] },
      { slot: 'series', label: '趋势指标', required: true, acceptRoles: ['measure', 'ratio'], multiple: true },
    ],
  },
  {
    kind: 'timeline',
    title: '状态时间轴',
    verifiableInHost: true,
    requiresList: true,
    slots: [
      { slot: 'label', label: '对象名称', required: true, acceptRoles: ['entity_id', 'category'] },
      { slot: 'state', label: '状态字段', required: true, acceptRoles: ['status_enum', 'category'] },
      { slot: 'start', label: '开始时刻', required: true, acceptRoles: ['interval_start', 'timestamp'] },
      { slot: 'end', label: '结束时刻', required: true, acceptRoles: ['interval_end', 'timestamp'] },
    ],
  },
  {
    kind: 'andon',
    title: '安灯墙',
    verifiableInHost: true,
    requiresList: true,
    slots: [
      { slot: 'label', label: '对象名称', required: true, acceptRoles: ['entity_id', 'category'] },
      { slot: 'state', label: '当前状态', required: true, acceptRoles: ['status_enum', 'category'] },
      { slot: 'order', label: '排序/最新键', required: false, acceptRoles: ['timestamp', 'sequence', 'interval_start'] },
    ],
  },
  {
    kind: 'pareto',
    title: '帕累托图',
    verifiableInHost: true,
    requiresList: true,
    slots: [
      { slot: 'label', label: '分类维度', required: true, acceptRoles: ['category', 'status_enum', 'entity_id'] },
      { slot: 'value', label: '统计值（省略则计数）', required: false, acceptRoles: ['measure'] },
      { slot: 'detail', label: '细分原因', required: false, acceptRoles: ['category', 'status_enum'] },
    ],
  },
  {
    kind: 'vsm',
    title: '价值流图',
    verifiableInHost: true,
    requiresList: true,
    slots: [
      { slot: 'label', label: '工序名称', required: true, acceptRoles: ['category', 'entity_id', 'text_label'] },
      { slot: 'process', label: '加工时间', required: true, acceptRoles: ['measure'] },
      { slot: 'wait', label: '等待时间', required: true, acceptRoles: ['measure'] },
      { slot: 'order', label: '工序顺序', required: false, acceptRoles: ['sequence'] },
      { slot: 'move', label: '搬运时间', required: false, acceptRoles: ['measure'] },
      { slot: 'wip', label: '在制数量', required: false, acceptRoles: ['measure'] },
      { slot: 'count', label: '经过数量', required: false, acceptRoles: ['measure'] },
      { slot: 'takt', label: '客户节拍', required: false, acceptRoles: ['measure', 'spec_limit'] },
    ],
  },
  {
    kind: 'table',
    title: '明细表',
    verifiableInHost: true,
    requiresList: true,
    slots: [
      {
        slot: 'columns',
        label: '展示列',
        required: true,
        acceptRoles: ['entity_id', 'category', 'status_enum', 'timestamp', 'interval_start', 'interval_end', 'measure', 'ratio', 'text_label', 'sequence'],
        multiple: true,
      },
    ],
  },
  {
    kind: 'scenario',
    title: '班次产能试算卡',
    verifiableInHost: true,
    requiresList: false,
    slots: [],
  },
  {
    kind: 'bar',
    title: '分类柱状图',
    verifiableInHost: false,
    requiresList: true,
    slots: [
      { slot: 'label', label: '分类维度', required: true, acceptRoles: ['category', 'entity_id', 'status_enum'] },
      { slot: 'value', label: '数值度量', required: true, acceptRoles: ['measure', 'ratio'], multiple: true },
    ],
  },
  {
    kind: 'combo',
    title: '双轴组合图',
    verifiableInHost: true,
    requiresList: true,
    slots: [
      { slot: 'label', label: '时间或分类', required: true, acceptRoles: ['timestamp', 'category'] },
      { slot: 'value', label: '柱状量', required: true, acceptRoles: ['measure'] },
      { slot: 'series', label: '折线比率', required: true, acceptRoles: ['ratio', 'measure'] },
    ],
  },
  {
    kind: 'spc_control',
    title: 'SPC 控制图',
    verifiableInHost: true,
    requiresList: true,
    slots: [
      { slot: 'label', label: '样本序或时间', required: true, acceptRoles: ['timestamp', 'sequence'] },
      { slot: 'value', label: '过程度量', required: true, acceptRoles: ['measure', 'ratio'] },
      { slot: 'limit', label: '控制/规格界限', required: false, acceptRoles: ['spec_limit'] },
    ],
  },
  {
    kind: 'histogram',
    title: '分布直方图',
    verifiableInHost: true,
    requiresList: true,
    slots: [
      { slot: 'value', label: '观测度量', required: true, acceptRoles: ['measure'] },
      { slot: 'limit', label: '规格上下限', required: false, acceptRoles: ['spec_limit'] },
    ],
  },
  {
    kind: 'scatter',
    title: '散点相关性图',
    verifiableInHost: true,
    requiresList: true,
    slots: [
      { slot: 'value', label: '两个数值度量', required: true, acceptRoles: ['measure', 'ratio'], multiple: true },
      { slot: 'label', label: '对象标注', required: false, acceptRoles: ['entity_id', 'category'] },
    ],
  },
  {
    kind: 'gauge',
    title: '达成仪表盘',
    verifiableInHost: false,
    requiresList: false,
    slots: [
      { slot: 'value', label: '当前比率/值', required: true, acceptRoles: ['ratio', 'measure'] },
      { slot: 'limit', label: '目标基线', required: false, acceptRoles: ['spec_limit'] },
    ],
  },
];

type RawField = NonNullable<DesktopWorldOperation['fields']>[number];
type RawParam = NonNullable<DesktopWorldOperation['parameters']>[number];

const NUMERIC_TYPES = new Set(['number', 'integer', 'int', 'float', 'double', 'decimal']);
const TIME_TYPES = new Set(['datetime', 'timestamp', 'date', 'rfc3339', 'instant']);

function lastSegment(name: string): string {
  const parts = name.split('.');
  return parts[parts.length - 1] ?? name;
}

function isRatioUnit(unit: string | undefined): boolean {
  if (!unit) return false;
  return /%|percent|ratio|占比|比例|率/i.test(unit);
}

function splitContainer(path: string, allFieldNames: ReadonlySet<string>): { container?: string; local: string } {
  const parts = path.split('.');
  if (parts.length <= 1) return { local: path };
  // 找最深层已知数组前缀：例如 items.state -> container=items, local=state
  for (let i = parts.length - 1; i >= 1; i -= 1) {
    const prefix = parts.slice(0, i).join('.');
    if (allFieldNames.has(prefix)) return { container: prefix, local: parts.slice(i).join('.') };
  }
  return { local: path };
}

function addRole(roles: FieldRole[], role: FieldRole) {
  if (!roles.includes(role)) roles.push(role);
}

function classifySingleField(
  f: RawField,
  containerPath: string | undefined,
  trialSummary?: TrialFieldSummary,
): FieldProfile {
  const key = lastSegment(f.name).toLowerCase();
  const rawType = (f.type || 'unknown').toLowerCase();
  const meaning = f.meaning ?? '';
  const text = `${key} ${meaning}`;
  const roles: FieldRole[] = [];
  let evidence: FieldProfile['evidence'] = 'heuristic';
  let navigable = false;
  let orderable = false;

  if (rawType === 'array') {
    addRole(roles, 'nested_array');
    evidence = 'card_declared';
  }

  if (f.identifierKind) {
    addRole(roles, 'entity_id');
    evidence = 'card_declared';
    navigable = true;
  } else if (/(?:^|_)(?:id|no|number|code)$|工单|设备|批次|工位|产线|对象/.test(text) && !NUMERIC_TYPES.has(rawType)) {
    addRole(roles, 'entity_id');
    navigable = true;
  }

  const looksTime =
    TIME_TYPES.has(rawType) ||
    /(?:_at|_time|_date|^from$|^to$|^timestamp$|^start$|^end$)|时刻|时间|日期/.test(key);
  if (looksTime) {
    if (TIME_TYPES.has(rawType)) evidence = 'card_declared';
    orderable = true;
    if (/(?:^|_)(?:start|from|begin)(?:_|$)|开始|起点/.test(text)) addRole(roles, 'interval_start');
    else if (/(?:^|_)(?:end|to|finish)(?:_|$)|结束|终点/.test(text)) addRole(roles, 'interval_end');
    else addRole(roles, 'timestamp');
  }

  if (/(?:lsl|usl|ucl|lcl|target|spec_limit|takt)|下限|上限|目标|节拍|规格界限|控制限/i.test(text)) {
    if (NUMERIC_TYPES.has(rawType)) {
      addRole(roles, 'spec_limit');
      addRole(roles, 'measure');
    }
  }

  if (/(?:seq|sequence|order|step_index|rank|position)|顺序|序号|步骤/i.test(key) && NUMERIC_TYPES.has(rawType)) {
    addRole(roles, 'sequence');
    orderable = true;
  }

  if (NUMERIC_TYPES.has(rawType)) {
    if (isRatioUnit(f.unit) || /(?:rate|ratio|pct|percent|yield|fpy|oee|pce|占比|良率|达成率|比率)/i.test(text)) {
      addRole(roles, 'ratio');
      if (isRatioUnit(f.unit)) evidence = 'card_declared';
    }
    if (!roles.includes('sequence') && !roles.includes('spec_limit')) {
      addRole(roles, 'measure');
      if (f.unit) evidence = 'card_declared';
    } else {
      addRole(roles, 'measure');
    }
  }

  if (rawType === 'string' || rawType === 'enum' || rawType === 'boolean') {
    if (/(?:status|state|outcome|phase|result|level|severity)|状态|结果|阶段|等级/.test(text)) {
      addRole(roles, 'status_enum');
    }
    if (/(?:reason|cause|category|type|group|shift|line|center|station|defect|mode|phenomenon|operation|process)|原因|分类|工序|班次|产线|缺陷|现象|工作中心/.test(text)) {
      addRole(roles, 'category');
    }
    if (roles.length === 0) addRole(roles, 'text_label');
  }

  const trialState = trialSummary?.fieldStates?.[f.name];
  if (trialState === 'present' && evidence === 'heuristic') evidence = 'trial_verified';

  return {
    path: f.name,
    ...(containerPath ? { containerPath } : {}),
    rawType,
    ...(f.unit ? { unit: f.unit } : {}),
    meaning,
    ...(f.nullable !== undefined ? { nullable: f.nullable } : {}),
    ...(f.nullMeans ? { nullMeans: f.nullMeans } : {}),
    ...(f.identifierKind ? { identifierKind: f.identifierKind } : {}),
    roles,
    evidence,
    ...(navigable ? { navigable: true } : {}),
    ...(orderable ? { orderable: true } : {}),
    sampleStatus: trialState ?? 'untested',
  };
}

/** 确定性推导一个操作卡片内所有字段的语义画像 */
export function inferFieldProfiles(
  op: Pick<DesktopWorldOperation, 'fields'>,
  trialSummary?: TrialFieldSummary,
): FieldProfile[] {
  const fields = op.fields ?? [];
  const arrayNames = new Set(fields.filter((f) => f.type?.toLowerCase() === 'array').map((f) => f.name));
  return fields.map((f) => {
    const { container } = splitContainer(f.name, arrayNames);
    return classifySingleField(f, container, trialSummary);
  });
}

function classifyControl(p: RawParam): DerivedControlSlot {
  let inputKind: DerivedControlSlot['inputKind'] = 'text';
  if (p.fromOperation && p.fromField) inputKind = 'upstream_ref';
  else if (p.enum?.length) inputKind = 'select';
  else if (p.type === 'boolean') inputKind = 'boolean';
  else if (NUMERIC_TYPES.has(p.type.toLowerCase())) inputKind = 'number';
  else if (TIME_TYPES.has(p.type.toLowerCase()) || /(?:^from$|^to$|_at$|_date$)/.test(p.name.toLowerCase())) {
    inputKind = 'instant';
  }
  return {
    paramName: p.name,
    label: p.description?.trim() || p.name,
    inputKind,
    required: Boolean(p.required),
    ...(p.enum?.length ? { options: [...p.enum] } : {}),
    ...(p.minValue !== undefined ? { minValue: p.minValue } : {}),
    ...(p.maxValue !== undefined ? { maxValue: p.maxValue } : {}),
    ...(p.maxLength !== undefined ? { maxLength: p.maxLength } : {}),
    ...(p.fromOperation && p.fromField ? { upstream: { operationId: p.fromOperation, field: p.fromField } } : {}),
  };
}

/** 将一个已启用的只读操作规整为统一的 DataSourceProfile */
export function buildDataSourceProfile(
  worldId: string,
  op: DesktopWorldOperation,
  trialSummary?: TrialFieldSummary,
): DataSourceProfile {
  const allProfiles = inferFieldProfiles(op, trialSummary);
  const scalarFields: FieldProfile[] = [];
  const listFields: Record<string, FieldProfile[]> = {};
  const listPathsSet = new Set<string>();

  for (const fp of allProfiles) {
    if (fp.rawType === 'array') {
      listPathsSet.add(fp.path);
      listFields[fp.path] = listFields[fp.path] ?? [];
      continue;
    }
    if (fp.containerPath) {
      listPathsSet.add(fp.containerPath);
      const bucket = listFields[fp.containerPath] ?? [];
      bucket.push(fp);
      listFields[fp.containerPath] = bucket;
    } else {
      scalarFields.push(fp);
    }
  }

  // observe list 场景即使未声明数组容器，本身也是列表
  if (op.kind === 'observe' && op.mode === 'list' && listPathsSet.size === 0) {
    listPathsSet.add('objects');
    listFields.objects = scalarFields.slice();
  }

  const kind: DataSourceProfile['kind'] = op.kind === 'observe' ? 'observe' : 'query';
  return {
    worldId,
    operationId: op.id,
    label: op.label,
    ...(op.produces ? { produces: op.produces } : {}),
    kind,
    ...(op.mode ? { mode: op.mode } : {}),
    listPaths: [...listPathsSet],
    scalarFields,
    listFields,
    controls: (op.parameters ?? []).map(classifyControl),
    trialVerified: Boolean(trialSummary?.verified),
    ...(trialSummary?.partialCoverage !== undefined ? { partialCoverage: trialSummary.partialCoverage } : {}),
    ...(trialSummary?.duplicateEntityRows ? { duplicateEntityRows: trialSummary.duplicateEntityRows } : {}),
  };
}

function fieldScore(fp: FieldProfile, roleHint?: string): number {
  let score = 0;
  if (fp.sampleStatus === 'present') score += 40;
  else if (fp.sampleStatus === 'untested') score += 15;
  else if (fp.sampleStatus === 'all_null' || fp.sampleStatus === 'missing') score -= 100;

  if (fp.evidence === 'card_declared') score += 15;
  else if (fp.evidence === 'trial_verified') score += 10;

  if (roleHint) {
    const key = lastSegment(fp.path).toLowerCase();
    const text = `${key} ${fp.meaning}`.toLowerCase();
    if (roleHint === 'process' && /process|machin|加工|工时/.test(text)) score += 30;
    if (roleHint === 'wait' && /wait|queue|idle|等待|排队/.test(text)) score += 30;
    if (roleHint === 'move' && /move|transit|搬运|转运/.test(text)) score += 30;
    if (roleHint === 'wip' && /wip|在制/.test(text)) score += 30;
    if (roleHint === 'count' && /count|qty|quantity|数量|件数/.test(text)) score += 20;
    if (roleHint === 'takt' && /takt|节拍/.test(text)) score += 30;
  }
  return score;
}

function usableField(fp: FieldProfile): boolean {
  return fp.sampleStatus !== 'all_null' && fp.sampleStatus !== 'missing';
}

function pickBestListPath(profile: DataSourceProfile, entry: CatalogEntry): string | undefined {
  if (!entry.requiresList) return undefined;
  let bestPath: string | undefined;
  let bestMatches = -1;
  for (const listPath of profile.listPaths) {
    const fields = profile.listFields[listPath] ?? [];
    if (!fields.length) continue;
    const matches = entry.slots.filter(
      (rule) => rule.required && fields.some((fp) => usableField(fp) && fp.roles.some((r) => rule.acceptRoles.includes(r))),
    ).length;
    if (matches > bestMatches) {
      bestMatches = matches;
      bestPath = listPath;
    }
  }
  return bestPath ?? profile.listPaths[0];
}

function matchSlotsForEntry(
  pool: FieldProfile[],
  scalarPool: FieldProfile[],
  entry: CatalogEntry,
): { matched: Record<string, string[]>; missing: ComponentEligibility['missingSlots'] } {
  const matched: Record<string, string[]> = {};
  const missing: ComponentEligibility['missingSlots'] = [];
  const usedSingle = new Set<string>();

  for (const rule of entry.slots) {
    const searchPool = rule.slot === 'takt' || rule.slot === 'limit' ? [...pool, ...scalarPool] : pool;
    const candidates = searchPool
      .filter((fp) => usableField(fp) && fp.roles.some((r) => rule.acceptRoles.includes(r)))
      .sort((a, b) => fieldScore(b, rule.slot) - fieldScore(a, rule.slot));

    const minNeeded = entry.kind === 'scatter' && rule.slot === 'value' ? 2 : 1;
    if (rule.multiple) {
      const unique = [...new Set(candidates.map((c) => c.path))];
      if (unique.length >= minNeeded) matched[rule.slot] = unique.slice(0, entry.kind === 'table' ? 12 : 4);
      else if (rule.required) missing.push({ slot: rule.slot, label: rule.label, acceptRoles: rule.acceptRoles });
    } else {
      const picked = candidates.find((c) => !usedSingle.has(c.path)) ?? candidates[0];
      if (picked) {
        matched[rule.slot] = [picked.path];
        // VSM 的 process / wait、时间轴的 start / end 等不要重复选中同一字段
        if (['process', 'wait', 'move', 'start', 'end', 'label', 'state'].includes(rule.slot)) {
          usedSingle.add(picked.path);
        }
      } else if (rule.required) {
        missing.push({ slot: rule.slot, label: rule.label, acceptRoles: rule.acceptRoles });
      }
    }
  }

  return { matched, missing };
}

function buildSuggestedDerived(fields: FieldProfile[], isList: boolean): DesktopBlockDerived[] {
  if (!isList) return [];
  const measures = fields.filter((fp) => usableField(fp) && fp.roles.includes('measure')).slice(0, 3);
  const out: DesktopBlockDerived[] = [{ agg: 'count' }];
  for (const m of measures) {
    out.push({ agg: 'sum', field: m.path, ...(m.unit ? { unit: m.unit } : {}) });
    out.push({ agg: 'avg', field: m.path, ...(m.unit ? { unit: m.unit } : {}) });
  }
  return out;
}

/** 确定性判定数据源对组件目录中每个组件的可用性、槽位映射与缺口原因 */
export function evaluateComponentEligibility(
  profile: DataSourceProfile,
  catalog: ReadonlyArray<CatalogEntry> = COMPONENT_CATALOG,
): ComponentEligibility[] {
  const requiredParams = profile.controls.filter((c) => c.required && c.inputKind !== 'upstream_ref');

  return catalog.map((entry) => {
    const layout = COMPONENT_LAYOUT_SPECS[entry.kind];
    const reasons: string[] = [];
    const requiredInputs: DerivedControlSlot[] = requiredParams.slice();

    // 特殊契约组件：班次产能试算卡仅认 shift_capacity_snapshot@2
    if (entry.kind === 'scenario') {
      const ok = profile.produces === 'shift_capacity_snapshot@2';
      return {
        kind: entry.kind,
        title: entry.title,
        status: ok ? (requiredParams.length ? 'needs_input' : 'eligible') : 'ineligible',
        layout,
        matchedSlots: {},
        missingSlots: [],
        requiredInputs: ok ? requiredInputs : [],
        reasons: ok ? [] : ['需要数据源声明 produces: shift_capacity_snapshot@2'],
        verifiableInHost: entry.verifiableInHost,
      };
    }

    const listPath = pickBestListPath(profile, entry);
    if (entry.requiresList && !listPath) {
      return {
        kind: entry.kind,
        title: entry.title,
        status: 'ineligible',
        layout,
        matchedSlots: {},
        missingSlots: entry.slots.filter((s) => s.required).map((s) => ({ slot: s.slot, label: s.label, acceptRoles: s.acceptRoles })),
        requiredInputs: [],
        reasons: ['当前数据源不包含列表明细'],
        verifiableInHost: entry.verifiableInHost,
      };
    }

    const pool = entry.requiresList ? (profile.listFields[listPath!] ?? []) : profile.scalarFields;
    const { matched, missing } = matchSlotsForEntry(pool, profile.scalarFields, entry);

    // 特殊完整度规则：安灯墙有重复对象且分页未读全时不能判断最新态
    const hasDuplicates = listPath ? Boolean(profile.duplicateEntityRows?.[listPath]) : false;
    if (entry.kind === 'andon' && hasDuplicates && profile.partialCoverage) {
      reasons.push('分页未读全且存在重复对象记录，无法确认最新状态');
    }
    if (entry.kind === 'vsm' && profile.partialCoverage) {
      reasons.push('工序列表未读全，价值流图拒绝显示不完整链路');
    }
    if (entry.kind === 'vsm' && missing.length === 0 && matched.process?.[0] === matched.wait?.[0]) {
      reasons.push('加工时间与等待时间不能映射为同一字段');
    }
    if (entry.kind === 'table' && (matched.columns?.length ?? 0) < 2 && missing.length === 0) {
      reasons.push('明细表至少需要 2 个可读字段');
    }

    // 缺必填字段或违反硬完整性约束 → 不可用
    if (missing.length > 0 || reasons.length > 0) {
      const missingText = missing.map((m) => `缺少「${m.label}」`).join('；');
      return {
        kind: entry.kind,
        title: entry.title,
        status: 'ineligible',
        layout,
        matchedSlots: matched,
        missingSlots: missing,
        requiredInputs: [],
        reasons: [...reasons, ...(missingText ? [missingText] : [])],
        verifiableInHost: entry.verifiableInHost,
        ...(listPath ? { sourcePath: listPath } : {}),
      };
    }

    const needsAlertConfirm = entry.kind === 'timeline' || entry.kind === 'andon';
    const noteReasons: string[] = [];
    if (requiredParams.length > 0) {
      noteReasons.push(`需要补充必填参数：${requiredParams.map((p) => p.label).join('、')}`);
    }
    if (needsAlertConfirm) {
      noteReasons.push('需要用户确认哪些状态原值算作异常（宿主不按关键字猜）');
    }
    if (!entry.verifiableInHost) {
      noteReasons.push('该图型为扩展候选，尚未纳入宿主确定性核验内核');
    }

    const status: EligibilityStatus = requiredParams.length > 0 ? 'needs_input' : 'eligible';
    return {
      kind: entry.kind,
      title: entry.title,
      status,
      layout,
      matchedSlots: matched,
      missingSlots: [],
      requiredInputs,
      reasons: noteReasons,
      verifiableInHost: entry.verifiableInHost,
      ...(listPath ? { sourcePath: listPath } : {}),
      ...(entry.kind === 'kpi_stat' || entry.kind === 'metric_grid'
        ? { suggestedDerived: buildSuggestedDerived(profile.listPaths[0] ? (profile.listFields[profile.listPaths[0]] ?? []) : [], Boolean(profile.listPaths[0])) }
        : {}),
    };
  });
}

/** 把会话组件种子无损转为初始设计规格草稿（不携带历史数值，绑定待服务端重验） */
export function seedSpecFromComponents(seeds: ReadonlyArray<VerifiedComponentSeed>): DesktopDesignSpec {
  const bindings: DesktopDesignSpec['bindings'] = [];
  const bindingKeys = new Set<string>();
  const sections: string[] = [];
  const metrics: string[] = [];
  const assumptions: string[] = [];

  for (const seed of seeds) {
    const title = seed.suggestedTitle.trim() || '未命名组件';
    if (!sections.includes(title) && sections.length < 8) sections.push(title);
    if (seed.componentKind === 'metric_grid' && !metrics.includes(title) && metrics.length < 8) {
      metrics.push(title);
    }

    if (seed.sourceRef) {
      const key = `${seed.sourceRef.worldId}::${seed.sourceRef.operationId}`;
      if (!bindingKeys.has(key)) {
        bindingKeys.add(key);
        bindings.push({
          worldId: seed.sourceRef.worldId,
          operationId: seed.sourceRef.operationId,
          label: title,
          reason: `来自会话组件「${title}」（待重新试读核验）`,
          ...(seed.sourceRef.arguments ? { arguments: seed.sourceRef.arguments } : {}),
        });
      }
      assumptions.push(`已带入候选引用「${title}」（字段：${seed.sourceRef.fields.slice(0, 6).join('、') || '待核对'}），生成前须重新试读。`);
    } else {
      assumptions.push(`组件「${title}」无动态绑定，仅参考其口径信息（未带入历史数值）。`);
    }
  }

  return {
    goal: '',
    sections,
    metrics,
    bindings,
    blocks: [],
    dataGaps: [],
    questions: [],
    assumptions: assumptions.slice(0, 8),
  };
}

/** 工具函数：把 MappedComponentKind 转为对应的区块基础类型 */
export function blockTypeForComponent(kind: MappedComponentKind): DesktopBlockType {
  if (kind === 'kpi_stat') return 'number';
  return 'list';
}
