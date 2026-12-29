/**
 * 按“已接入的能力”给出工作桌面的分析建议。
 *
 * 每个主题自带一份规格配方：读哪个操作、取哪些字段、画什么图。服务端（server/desktopSuggestions.ts）
 * 用真实数据按固化时的同一套区块核验逐条试读，通过的才展示给用户；点开后直接使用这份已核验的规格。
 * 这样“能分析什么”由数据证明，不靠提示词承诺。
 *
 * 一个主题需要的操作必须来自同一个世界，不跨来源拼口径。
 * 本文件同时给前端和 Node 加载，不能引用环境变量或 Node 内置模块。
 */
import type { DesktopBlockChart, DesktopBlockDerived, DesktopBlockType } from './desktopBlocks.ts';
import { formatInstantWithSampleOffset } from './worldTime.ts';
import type { DesktopWorldOperation, DesktopWorldOption } from './desktopTypes.ts';

export const TOPIC_GROUPS = ['生产', '精益', '质量', '库存', '设备'] as const;
export type TopicGroup = (typeof TOPIC_GROUPS)[number];

export interface TopicBlock {
  id: string;
  label: string;
  /** 来自哪项读取：与主题的 reads 键一致 */
  read: string;
  type: DesktopBlockType;
  path: string;
  /** 把每行里的嵌套数组逐项展开成一行 */
  expand?: string;
  /** 字段路径 → 列标题 */
  columns?: Record<string, string>;
  /** 字段路径 → 来源代码的说明文字 */
  values?: Record<string, Record<string, string>>;
  derived?: DesktopBlockDerived;
  chart?: DesktopBlockChart;
}

/** 要用户给的信息：直接作为来源操作的参数，不经模型转述 */
export interface TopicInput {
  /** 来源操作的参数名 */
  name: string;
  label: string;
  /** instant：带时区偏移的时刻，仿真与实时来源写法相同 */
  kind: 'number' | 'text' | 'list' | 'instant';
  /** 告诉用户怎么填；有 optionsFrom 时会换成来源里的真实值 */
  example: string;
  /** 从同一来源读出可选值（字段路径经过数组时逐项展开），既当例子也当候选；read 可以不在主题的 reads 里 */
  optionsFrom?: {
    read: string;
    path: string;
    /** 候选是整行记录、一项对应多个来源参数时用：path 指向数组，这里把各行换成“显示文字 + 参数”。name 此时只是表单字段名 */
    pick?: (rows: Array<Record<string, unknown>>) => PickedOption[];
  };
}

export interface PickedOption {
  label: string;
  args: Record<string, string | number>;
}

/** 规格段最多逐个试算这么多，避免特性很多时拖慢清单、触发来源限频 */
const MAX_SEGMENTS = 12;

/**
 * 规格明细 → “特性 + 规格版本”候选。规格中途改版后，跨版本的数据不能合算过程能力，所以每段各算各的。
 * 较新的版本在前；每个特性的最新一段不写结束时刻，让它随业务滚动。
 */
export function specSegments(rows: Array<Record<string, unknown>>): PickedOption[] {
  const segments = rows.flatMap((r) => {
    const { characteristic: name, from, to } = r;
    if (typeof name !== 'string' || typeof from !== 'string' || typeof to !== 'string') return [];
    const [start, end] = [Date.parse(from), Date.parse(to)];
    return Number.isFinite(start) && Number.isFinite(end) ? [{ row: r, name, from, to, start, end }] : [];
  });
  segments.sort((a, b) => b.start - a.start || a.name.localeCompare(b.name));
  const out = new Map<string, PickedOption>();
  for (const s of segments) {
    const later = segments.filter((o) => o.name === s.name && o.start > s.start).map((o) => o.start);
    const { spec_revision: revision, lower, upper, unit } = s.row;
    const label = `${s.name} · 规格版本 ${revision ?? '未知'} · ${lower ?? '无下限'}～${upper ?? '无上限'}${unit ? ` ${unit}` : ''}`;
    // 窗口不含终点，加 1 分钟才能取到最后一条；但不能越过下一版的起点
    const end: Record<string, string> = later.length
      ? { to: formatInstantWithSampleOffset(Math.min(s.end + 60_000, ...later), s.to) } : {};
    if (!out.has(label)) out.set(label, { label, args: { characteristic: s.name, from: s.from, ...end } });
  }
  return [...out.values()].slice(0, MAX_SEGMENTS);
}

/**
 * 设备概览 → 可比较的工作中心：至少两台设备有首检记录。
 * 只在同一工作中心内比：每件都会经过检验台和装配工位，跨工作中心排名会把同一件不良重复算到它们头上。
 */
export function comparableCenters(rows: Array<Record<string, unknown>>): PickedOption[] {
  const counts = new Map<string, number>();
  for (const r of rows) {
    const inspected = (r.efficiency as { inspected_quantity?: unknown } | null | undefined)?.inspected_quantity;
    if (typeof r.work_center_id === 'string' && typeof inspected === 'number' && inspected > 0) counts.set(r.work_center_id, (counts.get(r.work_center_id) ?? 0) + 1);
  }
  return [...counts].filter(([, n]) => n > 1).map(([id]) => ({ label: id, args: { work_center_id: id } }));
}

/** “如果你能提供 X，我还能 Y”：一组要同时给出的信息，以及给出后新增的区块 */
export interface TopicUnlock {
  id: string;
  provide: string;
  gain: string;
  read: string;
  inputs: TopicInput[];
  blocks: TopicBlock[];
}

export interface DesktopTopic {
  id: string;
  group: TopicGroup;
  /** 给用户看的短标题：直接写要回答的问题 */
  label: string;
  /** 谁用、做什么决定 */
  goal: string;
  /** 必需的读取（来源卡片声明的产出契约）及默认参数。不写死时间窗口：由来源取最近一段，固化后才能随业务滚动 */
  reads: Record<string, Record<string, string | number>>;
  blocks: TopicBlock[];
  /** 不给就无法分析的信息，如班次、批次 */
  required?: { read: string; inputs: TopicInput[] };
  unlocks?: TopicUnlock[];
}

const num = (id: string, label: string, read: string, path: string): TopicBlock => ({ id, label, read, type: 'number', path });

/** 来源的损失状态与待机原因代码；没列出的代码照原样显示 */
const LOSS_STATES = { idle: '待机', fault: '故障', repair: '维修', changeover: '换型', waiting_material: '待料', blocked: '堵塞' };
const IDLE_REASONS = { no_dispatchable_order: '没有可派工单', dispatched_not_started: '已派工未开工' };
const CAUSE = 'losses.by_cause.items';

/** 量具的三个方差分量：重复性（同一人重复测）、再现性（换人测）、人与零件的交互 */
const GAUGE = ['repeatability_variance', 'reproducibility_variance', 'interaction_variance'];
/** 设备概览默认只取最近一段；故障和首检少时，用户可以给更早的起点 */
const SINCE: TopicInput = {
  name: 'from', label: '从什么时候开始看（写明时区偏移）', kind: 'instant', example: '2026-12-18 06:00 -08:00',
  optionsFrom: { read: 'equipment_overview@2', path: 'from' },
};

export const DESKTOP_TOPICS: DesktopTopic[] = [
  { id: 'shift-handover', group: '生产', label: '接班先处理什么', goal: '接班班长判断先看哪些设备、先处理哪些工单',
    reads: { 'equipment_state_intervals@2': {}, 'planning_overview@2': {}, 'planning_orders@2': { view: 'all' } },
    blocks: [
      num('overdue_open', '超期未完工单', 'planning_overview@2', 'data.backlog.overdue_open'),
      num('in_process', '在制工单', 'planning_overview@2', 'data.backlog.work_in_process'),
      { id: 'device_state', label: '设备状态时间轴', read: 'equipment_state_intervals@2', type: 'list', path: 'data.items',
        chart: { kind: 'timeline', label: 'equipment_id', state: 'state', start: 'start_at', end: 'end_at', alert: ['fault', 'repair'] } },
      { id: 'orders', label: '工单交期明细', read: 'planning_orders@2', type: 'list', path: 'data.items',
        columns: { work_order: '工单', phase: '阶段', due_at: '交期', delay_minutes: '延误分钟', planned_quantity: '计划数量' } },
    ] },
  { id: 'late-orders', group: '生产', label: '哪些工单会迟交', goal: '计划员判断先赶哪几张工单',
    reads: { 'planning_overview@2': {}, 'planning_orders@2': { view: 'all' } },
    blocks: [
      num('overdue_open', '超期未完工单', 'planning_overview@2', 'data.backlog.overdue_open'),
      num('awaiting_release', '待下达工单', 'planning_overview@2', 'data.backlog.awaiting_release'),
      num('in_process', '在制工单', 'planning_overview@2', 'data.backlog.work_in_process'),
      { id: 'due_load', label: '各时段到期与超期', read: 'planning_overview@2', type: 'list', path: 'data.buckets',
        columns: { to: '截至', due: '到期工单', overdue_open: '超期未完' },
        chart: { kind: 'trend', label: 'to', series: [{ key: 'due', label: '到期工单' }, { key: 'overdue_open', label: '超期未完' }] } },
      { id: 'orders', label: '工单交期结果', read: 'planning_orders@2', type: 'list', path: 'data.items',
        columns: { work_order: '工单', outcome: '交期结果', due_at: '交期', delay_minutes: '延误分钟', phase: '阶段' },
        chart: { kind: 'pareto', label: 'outcome' } },
    ] },
  { id: 'shift-gap', group: '生产', label: '这个班达标了吗', goal: '车间主任判断这个班差多少、差在哪个时段',
    reads: { 'shift_attainment@2': {} },
    required: { read: 'shift_attainment@2', inputs: [
      { name: 'line', label: '产线编号', kind: 'text', example: 'LINE-A', optionsFrom: { read: 'shift_plans@2', path: 'items.line' } },
      { name: 'shift', label: '班次编号', kind: 'text', example: 'WA-VMC-A', optionsFrom: { read: 'shift_plans@2', path: 'items.shift' } },
      { name: 'local_date', label: '开班日期', kind: 'text', example: '2026-01-15', optionsFrom: { read: 'shift_plans@2', path: 'items.local_date' } },
    ] },
    blocks: [
      num('attainment', '达成率', 'shift_attainment@2', 'data.attainment_rate'),
      num('gap', '与计划差额', 'shift_attainment@2', 'data.gap_quantity'),
      { id: 'hourly', label: '分时段合格产量', read: 'shift_attainment@2', type: 'list', path: 'data.buckets',
        columns: { start_at: '开始', end_at: '结束', qualified_quantity: '合格数量', available_minutes: '可用分钟' },
        chart: { kind: 'trend', label: 'end_at', series: [{ key: 'qualified_quantity', label: '合格数量' }] } },
    ] },
  { id: 'output-trend', group: '生产', label: '产出在变好还是变差', goal: '生产经理判断产出趋势、是否需要介入',
    reads: { 'planning_overview@2': {} },
    blocks: [
      { id: 'completions', label: '各时段到单与合格完工', read: 'planning_overview@2', type: 'list', path: 'data.buckets',
        columns: { to: '截至', arrivals: '到达工单', qualified_completions: '合格完工', work_in_process: '在制工单' },
        chart: { kind: 'trend', label: 'to', series: [{ key: 'qualified_completions', label: '合格完工' }, { key: 'arrivals', label: '到达工单' }, { key: 'work_in_process', label: '在制工单' }] } },
    ] },
  { id: 'flow-waiting', group: '精益', label: '时间都等在哪里', goal: '精益工程师找出等待最长的环节，决定先改善哪里',
    reads: { 'lean_overview@2': {}, 'lean_value_stream@2': {} },
    blocks: [
      num('wait_equipment', '等设备分钟', 'lean_overview@2', 'data.bottleneck.waiting_equipment_minutes'),
      num('wait_material', '等物料分钟', 'lean_overview@2', 'data.bottleneck.waiting_material_minutes'),
      num('wait_quality', '等检验分钟', 'lean_overview@2', 'data.bottleneck.waiting_quality_minutes'),
      num('rework', '返工分钟', 'lean_overview@2', 'data.bottleneck.rework_minutes'),
      { id: 'step_wait', label: '各工作中心等待', read: 'lean_value_stream@2', type: 'list', path: 'data.steps',
        columns: { work_center: '工作中心', waiting_minutes: '等待分钟', waiting_order_count: '等待过的工单', waiting_minutes_per_order: '单均等待分钟' },
        chart: { kind: 'pareto', label: 'work_center', value: 'waiting_minutes', unit: '分钟' } },
    ] },
  { id: 'value-stream', group: '精益', label: '价值流图（VSM）', goal: '精益工程师按流经顺序对比加工、等待和在制，找出最该改善的一段',
    reads: { 'lean_value_stream@2': {} },
    blocks: [
      { id: 'steps', label: '价值流图（按工单平均，不含返工；在制含加工中和运送途中的工单）', read: 'lean_value_stream@2', type: 'list', path: 'data.steps',
        chart: { kind: 'vsm', label: 'work_center', process: 'processing_minutes_per_order', wait: 'waiting_minutes_per_order',
          move: 'handling_minutes_per_order', wip: 'wip_order_count', count: 'order_count', order: 'sequence', takt: 'data.takt_minutes', unit: '分钟' } },
      { id: 'bottleneck', label: '累计等待最长的工作中心', read: 'lean_value_stream@2', type: 'string', path: 'data.bottleneck.work_center' },
      num('queue', '累计等待分钟', 'lean_value_stream@2', 'data.queue_minutes'),
      num('rework', '累计返工分钟', 'lean_value_stream@2', 'data.rework_minutes'),
    ],
    unlocks: [
      { id: 'takt', provide: '同一时间段的客户需求量和净可用工作时间', gain: '算出客户节拍，对照各工序快慢', read: 'lean_value_stream@2',
        inputs: [
          { name: 'demand_quantity', label: '客户需求量（件）', kind: 'number', example: '400' },
          { name: 'net_available_minutes', label: '净可用工作时间（分钟，已扣休息和计划停机）', kind: 'number', example: '900' },
        ],
        blocks: [num('takt', '客户节拍（分钟/件）', 'lean_value_stream@2', 'data.takt_minutes')] },
      { id: 'value-add', provide: '哪些阶段算增值', gain: '算出增值时间占比', read: 'lean_value_stream@2',
        inputs: [{ name: 'value_add_stages', label: '算作增值的阶段（processing 是加工，rework 是返工）', kind: 'list', example: 'processing' }],
        blocks: [num('value_add', '增值时间占比', 'lean_value_stream@2', 'data.value_add_ratio')] },
      // 选了产品族后整张图都只算这一族，这里再显示一次，免得看图的人误当成全部产品
      { id: 'family', provide: '只想看的产品族', gain: '单独画出这一族的价值流图', read: 'lean_value_stream@2',
        inputs: [{ name: 'product_family', label: '产品族', kind: 'text', example: 'SHAFT', optionsFrom: { read: 'lean_value_stream@2', path: 'product_families.family' } }],
        blocks: [{ id: 'family', label: '当前只看的产品族', read: 'lean_value_stream@2', type: 'string', path: 'data.product_family' }] },
    ] },
  { id: 'family-compare', group: '精益', label: '哪类产品流得慢', goal: '精益工程师比较各产品族的加工、搬运和等待，决定先画哪一族的价值流',
    reads: { 'lean_value_stream@2': {} },
    blocks: [
      { id: 'families', label: '各产品族累计等待与单均用时', read: 'lean_value_stream@2', type: 'list', path: 'data.product_families',
        columns: { family: '产品族', order_count: '工单数', processing_minutes_per_order: '单均加工分钟', handling_minutes_per_order: '单均搬运分钟',
          waiting_minutes_per_order: '单均等待分钟', waiting_minutes: '累计等待分钟', cycle_p50_minutes: '周期中位数（分钟）', cycle_p90_minutes: '周期 P90（分钟）' },
        chart: { kind: 'pareto', label: 'family', value: 'waiting_minutes', unit: '分钟' } },
    ] },
  { id: 'quick-changeover', group: '精益', label: '换型能省多少停机', goal: '精益工程师看哪些换型准备可以挪到停机前做',
    reads: { 'lean_value_stream@2': {} },
    blocks: [
      num('changeover', '换型停机分钟', 'lean_value_stream@2', 'data.changeover_minutes'),
      num('external', '其中可提前准备的分钟', 'lean_value_stream@2', 'data.changeover_external_minutes'),
      num('internal', '必须停机做的分钟', 'lean_value_stream@2', 'data.changeover_internal_minutes'),
      { id: 'changeovers', label: '每次换型', read: 'lean_value_stream@2', type: 'list', path: 'data.changeovers',
        columns: { equipment_id: '设备', from_part_number: '换前产品', to_part_number: '换后产品', minutes: '停机分钟', external_minutes: '可提前准备的分钟' } },
    ] },
  { id: 'rework-loss', group: '精益', label: '返工吃掉多少时间', goal: '精益工程师判断返工值不值得专项改善、先从哪类产品入手',
    reads: { 'quality_overview@2': {}, 'quality_yield@2': {}, 'lean_value_stream@2': {} },
    blocks: [
      // 按返工记录的次数算，待复检的不计入。不能用两次合格数相减：会混入仍在返工的件
      { id: 'rework_success', label: '返工成功率（按次数，待复检不计）', read: 'quality_overview@2', type: 'number', path: 'data.rework.outcomes',
        derived: { agg: 'sum_ratio', parts: ['passed'], whole: ['passed', 'failed'], scale: 100, unit: '%' } },
      num('rework_passed', '返工后通过次数', 'quality_overview@2', 'data.rework.outcomes.passed'),
      num('rework_failed', '返工后未通过次数', 'quality_overview@2', 'data.rework.outcomes.failed'),
      num('first_inspected', '首检数量', 'quality_yield@2', 'data.funnel.first_inspected_quantity'),
      num('first_passed', '首检合格数量', 'quality_yield@2', 'data.funnel.first_passed_quantity'),
      num('rework_quantity', '返工数量', 'quality_yield@2', 'data.funnel.rework_quantity'),
      num('final_passed', '最终合格数量', 'quality_yield@2', 'data.funnel.final_passed_quantity'),
      num('scrapped', '报废数量', 'quality_yield@2', 'data.funnel.scrap_quantity'),
      num('rework_minutes', '返工阶段分钟（不含等待和复检）', 'lean_value_stream@2', 'data.rework_minutes'),
      { id: 'families', label: '返工时间在哪类产品', read: 'lean_value_stream@2', type: 'list', path: 'data.product_families',
        columns: { family: '产品族', order_count: '工单数', rework_minutes: '返工分钟' },
        chart: { kind: 'pareto', label: 'family', value: 'rework_minutes', unit: '分钟' } },
    ] },
  { id: 'wip-aging', group: '精益', label: '哪些在制拖得久', goal: '生产主管找出停留过久的在制工单，决定先推哪几张',
    reads: { 'lean_value_stream@2': {}, 'planning_orders@2': { view: 'work_in_process' } },
    blocks: [
      num('open', '在制工单', 'lean_value_stream@2', 'data.wip_age.open_order_count'),
      num('age_p50', '在制已停留中位数（分钟）', 'lean_value_stream@2', 'data.wip_age.p50_minutes'),
      num('age_p90', '在制已停留 P90（分钟）', 'lean_value_stream@2', 'data.wip_age.p90_minutes'),
      num('cycle_p50', '已完工周期中位数（分钟）', 'lean_value_stream@2', 'data.cycle_quantiles.p50_minutes'),
      num('cycle_p90', '已完工周期 P90（分钟）', 'lean_value_stream@2', 'data.cycle_quantiles.p90_minutes'),
      { id: 'orders', label: '在制工单停在哪个阶段（到达时刻越早停留越久）', read: 'planning_orders@2', type: 'list', path: 'data.items',
        columns: { work_order: '工单', arrived_at: '到达时刻', current_stage: '当前阶段', work_center: '工作中心', due_at: '交期', planned_quantity: '计划数量' },
        chart: { kind: 'pareto', label: 'current_stage' } },
    ] },
  { id: 'defect-focus', group: '质量', label: '不良集中在哪', goal: '质量工程师判断先攻哪类不良',
    reads: { 'quality_yield@2': {} },
    blocks: [
      num('inspected', '检验数量', 'quality_yield@2', 'data.inspected_quantity'),
      num('defective', '不良数量', 'quality_yield@2', 'data.defective_quantity'),
      num('defective_rate', '不良率', 'quality_yield@2', 'data.defective_rate'),
      { id: 'pareto', label: '缺陷帕累托', read: 'quality_yield@2', type: 'list', path: 'data.pareto',
        columns: { defect_code: '缺陷特性', defect_count: '次数', share: '占比' }, chart: { kind: 'pareto', label: 'defect_code', value: 'defect_count', unit: '次' } },
      { id: 'by_shift', label: '各班次不良', read: 'quality_yield@2', type: 'list', path: 'data.layers.shift',
        columns: { key: '班次', inspected_quantity: '检验数量', defective_quantity: '不良数量' } },
    ] },
  // 单独成一条，不并进“不良集中在哪”：没有登记缺陷现象的来源仍能看尺寸排行
  { id: 'defect-phenomena', group: '质量', label: '缺陷长什么样', goal: '质量工程师按划伤、毛刺等现象判断先攻哪一种、集中在哪类产品',
    reads: { 'quality_yield@2': {} },
    blocks: [
      num('inspections', '首检次数', 'quality_yield@2', 'data.phenomena.first_inspections'),
      { id: 'phenomena', label: '缺陷现象排行（一次首检可记多种，合格件也可能有外观缺陷）', read: 'quality_yield@2', type: 'list', path: 'data.phenomena.pareto',
        columns: { phenomenon_name: '缺陷现象', phenomenon_code: '代码', defect_count: '次数', share: '占比' },
        chart: { kind: 'pareto', label: 'phenomenon_name', value: 'defect_count', unit: '次' } },
      { id: 'by_product', label: '各产品的缺陷现象', read: 'quality_yield@2', type: 'list', path: 'data.phenomena.layers.product', expand: 'pareto',
        columns: { key: '产品', first_inspections: '首检次数', 'pareto.phenomenon_name': '缺陷现象', 'pareto.defect_count': '次数' } },
      { id: 'by_shift', label: '各检验班次的缺陷现象', read: 'quality_yield@2', type: 'list', path: 'data.phenomena.layers.shift', expand: 'pareto',
        columns: { key: '班次', first_inspections: '首检次数', 'pareto.phenomenon_name': '缺陷现象', 'pareto.defect_count': '次数' } },
    ] },
  { id: 'process-control', group: '质量', label: '过程是否受控', goal: '质量工程师判断过程是否受控、要不要停线调整',
    reads: { 'quality_spc@2': {}, 'quality_measurements@2': {} },
    blocks: [
      { id: 'p_chart', label: '不良率控制图', read: 'quality_spc@2', type: 'list', path: 'data.attributes.p.points',
        columns: { at: '时刻', work_order: '工单', value: '不良率', ucl: '控制上限', beyond_limit: '超限' },
        chart: { kind: 'trend', label: 'at', series: [{ key: 'value', label: '不良率' }, { key: 'ucl', label: '控制上限' }] } },
      { id: 'specs', label: '各特性规格与样本量', read: 'quality_measurements@2', type: 'list', path: 'data.specs',
        columns: { characteristic: '特性', lower: '规格下限', upper: '规格上限', count: '样本量', unit: '单位' } },
    ],
  },
  // 单独成一条，不并进“过程是否受控”：两者读同一个接口，合在一起会把不良率控制图也锁在某一段规格的时间里
  { id: 'process-capability', group: '质量', label: '尺寸做得稳吗（Cpk）', goal: '质量工程师判断某个尺寸在这版规格下能不能稳定做合格',
    reads: { 'quality_spc@2': {} },
    required: { read: 'quality_spc@2', inputs: [
      { name: 'spec_segment', label: '尺寸特性和规格版本', kind: 'text', example: 'width · 规格版本 1 · 9980～10020 um', optionsFrom: { read: 'quality_measurements@2', path: 'specs', pick: specSegments } },
    ] },
    blocks: [
      num('cpk', 'Cpk（组内波动）', 'quality_spc@2', 'data.capability.cpk'),
      num('ppk', 'Ppk（整体波动）', 'quality_spc@2', 'data.capability.ppk'),
      num('mean', '均值', 'quality_spc@2', 'data.capability.mean'),
      num('lcl', '控制下限', 'quality_spc@2', 'data.control_limits.lcl'),
      num('ucl', '控制上限', 'quality_spc@2', 'data.control_limits.ucl'),
      { id: 'subgroups', label: '各子组均值', read: 'quality_spc@2', type: 'list', path: 'data.chart.points',
        columns: { subgroup: '子组', value: '均值', n: '样本数', beyond_limit: '超限' },
        chart: { kind: 'trend', label: 'subgroup', series: [{ key: 'value', label: '子组均值' }] } },
    ] },
  { id: 'gauge-capability', group: '质量', label: '量具测得准吗（MSA）', goal: '质量工程师判断测量结果能不能用来判合格和算 Cpk',
    reads: { 'quality_measurements@2': {} },
    blocks: [
      { id: 'characteristic', label: '研究的尺寸特性', read: 'quality_measurements@2', type: 'string', path: 'data.msa.characteristic' },
      // %GRR 与可区分类别数都由来源的方差分量算出；判定界限由用户的质量规范决定，这里不下结论
      { id: 'grr', label: '量具变差占总变差（%GRR）', read: 'quality_measurements@2', type: 'number', path: 'data.msa.components',
        derived: { agg: 'sd_ratio', parts: GAUGE, whole: [...GAUGE, 'part_variance'], scale: 100, unit: '%' } },
      { id: 'ndc', label: '可区分类别数（ndc）', read: 'quality_measurements@2', type: 'number', path: 'data.msa.components',
        derived: { agg: 'sd_ratio', parts: ['part_variance'], whole: GAUGE, scale: 1.41, floor: true } },
      num('repeatability', '重复性方差（同一人重复测）', 'quality_measurements@2', 'data.msa.components.repeatability_variance'),
      num('reproducibility', '再现性方差（换人测）', 'quality_measurements@2', 'data.msa.components.reproducibility_variance'),
      { id: 'records', label: '研究的测量记录', read: 'quality_measurements@2', type: 'list', path: 'data.msa.records',
        columns: { part: '零件', appraiser: '测量人', trial: '次数', value: '测量值' } },
    ] },
  { id: 'defect-machine', group: '质量', label: '不良跟着哪台机床', goal: '质量工程师在同类机床里找出首检合格率偏低的，决定先查哪台',
    reads: { 'equipment_overview@2': {} },
    required: { read: 'equipment_overview@2', inputs: [
      { name: 'center', label: '工作中心', kind: 'text', example: 'WA-VMC', optionsFrom: { read: 'equipment_overview@2', path: 'items', pick: comparableCenters } },
    ] },
    blocks: [
      { id: 'machines', label: '各机床加工件的首检合格率（件数少时差异可能只是偶然）', read: 'equipment_overview@2', type: 'list', path: 'data.items',
        columns: { equipment_id: '机床', 'efficiency.inspected_quantity': '首检数量', 'efficiency.first_pass_quantity': '首检合格数量', 'efficiency.quality': '首检合格率' },
        derived: { agg: 'ratio', field: 'efficiency.first_pass_quantity', denominator: 'efficiency.inspected_quantity', grain: '本工作中心合计' } },
    ],
    unlocks: [{ id: 'since', provide: '更早的起始时刻', gain: '按更长时间比较，减少偶然差异', read: 'equipment_overview@2', inputs: [SINCE], blocks: [] }] },
  { id: 'lot-trace', group: '质量', label: '问题批次影响了谁', goal: '质量主管从一个批次查上下游，决定隔离范围',
    reads: { 'lot_genealogy@2': {} },
    required: { read: 'lot_genealogy@2', inputs: [
      { name: 'lot_id', label: '批次号', kind: 'text', example: '批次号', optionsFrom: { read: 'lot_genealogy@2', path: 'lots.lot_id' } },
    ] },
    blocks: [
      { id: 'edges', label: '上下游记录', read: 'lot_genealogy@2', type: 'list', path: 'data.edges',
        columns: { work_order: '工单', kind: '关系', status: '状态' } },
      { id: 'lots', label: '关联批次', read: 'lot_genealogy@2', type: 'list', path: 'data.lots',
        columns: { lot_id: '批次', quantity: '数量', impact: '影响判定', held: '已隔离', rejected: '不合格数量' } },
    ] },
  { id: 'material-risk', group: '库存', label: '哪些料会断', goal: '仓库主管判断先催哪几项物料',
    reads: { 'inventory_operations@2': {} },
    blocks: [
      // 是否断料看预计结存：为负才是缺。uncovered_demand 只表示还没预留物料的需求，不是缺口
      { id: 'projection', label: '已登记需求扣完后还剩多少（负数为断料）', read: 'inventory_operations@2', type: 'list', path: 'data.projections',
        columns: { item_id: '物料', projected_available: '预计结存' } },
      { id: 'materials', label: '物料可用与周转', read: 'inventory_operations@2', type: 'list', path: 'data.items',
        columns: { item_id: '物料', location: '库位', available: '可用', closing: '期末', consumption: '期间消耗', average_inventory: '平均库存' } },
      { id: 'demand', label: '逐笔需求与预计结存', read: 'inventory_operations@2', type: 'list', path: 'data.demand_buckets',
        columns: { item_id: '物料', at: '需求时刻', available_before: '需求前可用', uncovered_demand: '未预留的需求', projected_available: '预计结存' } },
    ] },
  { id: 'replenish-point', group: '库存', label: '该不该补货了', goal: '仓库主管判断现在要给哪几项物料下单',
    reads: { 'inventory_operations@2': {} },
    blocks: [
      // 只有来源登记了提前期和服务水平才算得出；未登记时来源返回空，这条建议不会展示
      { id: 'levels', label: '各物料安全库存与再订货点', read: 'inventory_operations@2', type: 'list', path: 'data.stock_policy.items',
        columns: { item_id: '物料', available: '可用', safety_stock: '安全库存', reorder_point: '再订货点', days_of_cover: '可用天数', below_reorder_point: '已到补货点', daily_demand: '日均需求', service_level: '服务水平' } },
    ] },
  { id: 'stock-accuracy', group: '库存', label: '账实差在哪里', goal: '仓库主管判断先复盘哪些物料和库位',
    reads: { 'inventory_window@2': {}, 'inventory_cycle_count@2': {} },
    blocks: [
      { id: 'counts', label: '盘点差异', read: 'inventory_cycle_count@2', type: 'list', path: 'data.items',
        columns: { count_id: '盘点单', 'position.item_id': '物料', 'position.location': '库位', book: '账面', counted: '实盘', physical_variance: '差异' } },
      { id: 'movements', label: '期间收发存', read: 'inventory_window@2', type: 'list', path: 'data.items',
        columns: { 'position.item_id': '物料', 'position.location': '库位', 'window.opening': '期初', 'window.received': '收入', 'window.issued': '发出', 'window.closing': '期末' } },
    ] },
  { id: 'downtime-loss', group: '设备', label: '停机损失在哪台设备', goal: '设备主管判断先查哪台设备，损失是设备问题还是没有工单可做',
    reads: { 'equipment_losses@2': {} },
    blocks: [
      { id: 'losses', label: '各设备可用率损失', read: 'equipment_losses@2', type: 'list', path: 'data.items',
        columns: { equipment_id: '设备', availability_loss_minutes: '可用率损失分钟', 'losses.fault_minutes': '故障', 'losses.repair_minutes': '维修', 'losses.changeover_minutes': '换型', 'losses.unallocated_minutes': '其余（待机等）', 'losses.by_cause.unrecorded_minutes': '其中没有状态记录', 'losses.speed_loss_minutes': '速度损失', oee: 'OEE' },
        chart: { kind: 'pareto', label: 'equipment_id', value: 'availability_loss_minutes', unit: '分钟' } },
      { id: 'causes', label: '损失按原因（只写“待机”的是来源没有记录原因）', read: 'equipment_losses@2', type: 'list', path: 'data.items', expand: CAUSE,
        columns: { equipment_id: '设备', [`${CAUSE}.state`]: '状态', [`${CAUSE}.idle_reason`]: '待机原因', [`${CAUSE}.minutes`]: '分钟' },
        values: { [`${CAUSE}.state`]: LOSS_STATES, [`${CAUSE}.idle_reason`]: IDLE_REASONS },
        chart: { kind: 'pareto', label: `${CAUSE}.state`, detail: `${CAUSE}.idle_reason`, value: `${CAUSE}.minutes`, unit: '分钟' } },
    ],
    // 多短算小停机由现场定，不设默认值
    unlocks: [{ id: 'micro-stop', provide: '多少分钟以内的待机算小停机', gain: '列出每台设备的小停机次数和分钟', read: 'equipment_losses@2',
      inputs: [{ name: 'micro_stop_threshold_minutes', label: '小停机时长上限（整数分钟）', kind: 'number', example: '5' }],
      blocks: [{ id: 'micro_stops', label: '小停机（待机的一部分，不要与待机分钟相加）', read: 'equipment_losses@2', type: 'list', path: 'data.items',
        columns: { equipment_id: '设备', 'losses.micro_stop.starts': '次数', 'losses.micro_stop.minutes': '分钟', 'losses.micro_stop.threshold_minutes': '时长上限（分钟）' },
        chart: { kind: 'pareto', label: 'equipment_id', value: 'losses.micro_stop.minutes', unit: '分钟' } }] }] },
  { id: 'measured-oee', group: '设备', label: '已监控设备的 OEE', goal: '设备主管判断该先抓可用率、性能还是质量',
    reads: { 'equipment_losses@2': {} },
    blocks: [
      // 只覆盖证据完整的设备，所以计入台数与总台数是必需区块，不能只展示 OEE
      num('oee', 'OEE（仅计入设备）', 'equipment_losses@2', 'data.measured.oee'),
      num('availability', '可用率', 'equipment_losses@2', 'data.measured.availability'),
      num('performance', '性能率', 'equipment_losses@2', 'data.measured.performance'),
      num('quality', '首检合格率', 'equipment_losses@2', 'data.measured.quality'),
      num('covered', '计入设备数', 'equipment_losses@2', 'data.measured.equipment_count'),
      num('total', '设备总数', 'equipment_losses@2', 'data.measured.total_equipment_count'),
      // 不用未计入清单作区块：全部设备都计入时它是空的，空列表会被判为没有数据
      { id: 'devices', label: '逐台三因子（空白为缺依据、未计入）', read: 'equipment_losses@2', type: 'list', path: 'data.items',
        columns: { equipment_id: '设备', oee: 'OEE', 'availability.value': '可用率', 'performance.value': '性能率', 'quality.value': '首检合格率' } },
    ] },
  { id: 'maintenance-overdue', group: '设备', label: '保养逾期的设备在出故障吗', goal: '设备主管决定先补哪台设备的保养',
    reads: { 'equipment_overview@2': {}, 'equipment_losses@2': {} },
    blocks: [
      { id: 'overdue', label: '逾期的预防保养', read: 'equipment_overview@2', type: 'list', path: 'data.items', expand: 'maintenance.preventive_backlog',
        columns: { equipment_id: '设备', 'maintenance.preventive_backlog.task_id': '保养任务', 'maintenance.preventive_backlog.due_at': '到期时刻', 'maintenance.preventive_backlog.overdue_minutes': '逾期分钟' },
        chart: { kind: 'pareto', label: 'equipment_id', value: 'maintenance.preventive_backlog.overdue_minutes', unit: '分钟' } },
      { id: 'reliability', label: '各设备故障与维修（先后出现不等于因果）', read: 'equipment_losses@2', type: 'list', path: 'data.items',
        columns: { equipment_id: '设备', fault_starts: '故障次数', 'losses.repair_minutes': '维修分钟', mtbf_minutes: '平均故障间隔（分钟）', mttr_minutes: '平均修复（分钟）' } },
    ],
    unlocks: [{ id: 'faults', provide: '故障要从什么时候看起', gain: '列出每次故障的部件、类型和时间，对照保养到期时间', read: 'equipment_overview@2', inputs: [SINCE],
      blocks: [{ id: 'faults', label: '每次故障', read: 'equipment_overview@2', type: 'list', path: 'data.items', expand: 'reliability.faults',
        columns: { equipment_id: '设备', 'reliability.faults.component_id': '部件', 'reliability.faults.fault_type': '故障类型', 'reliability.faults.start_at': '开始时刻', 'reliability.faults.end_at': '结束时刻' },
        chart: { kind: 'pareto', label: 'reliability.faults.fault_type' } }] }] },
  { id: 'energy', group: '设备', label: '能耗高在哪里', goal: '设备工程师判断先查哪台设备的能耗',
    reads: { 'energy_efficiency@2': {} },
    blocks: [
      num('energy', '总用电（kWh）', 'energy_efficiency@2', 'data.energy_kwh'),
      num('per_piece', '每件良品用电（kWh）', 'energy_efficiency@2', 'data.kwh_per_good_piece'),
      { id: 'meters', label: '各电表用电', read: 'energy_efficiency@2', type: 'list', path: 'data.meters',
        columns: { meter_id: '电表', consumed_kwh: '用电 kWh' }, chart: { kind: 'pareto', label: 'meter_id', value: 'consumed_kwh', unit: 'kWh' } },
    ] },
];

/** 一条已匹配到来源的建议；status 与 unlocks 由服务端试读后填写 */
export interface DesktopSuggestion {
  id: string;
  group: TopicGroup;
  label: string;
  goal: string;
  worldId: string;
  worldLabel: string;
  /** 来源的业务域编号；来源没有声明时为空 */
  domain?: string;
  /**
   * verified：已用真实数据通过全部区块核验；
   * needs_input：必须先由用户给出信息，来源又没有可读的候选值，所以还没试读；
   * no_data：读取已接入，但现在核验不过，reason 写原因。
   */
  status: 'verified' | 'needs_input' | 'no_data';
  reason?: string;
  required?: SuggestionInput[];
  /** 有候选项算不出、没有列入时的说明 */
  note?: string;
  /** 只列用示例值真实算出过结果的 */
  unlocks?: Array<{ id: string; provide: string; gain: string; inputs: SuggestionInput[] }>;
}

export interface SuggestionInput {
  name: string;
  label: string;
  kind: TopicInput['kind'];
  example: string;
  options?: string[];
  /** 示例对应的来源参数；选项一项对应多个参数时才有，供设计模型直接填写 */
  exampleArgs?: Record<string, string | number>;
}

/** 模型提出、已由服务端试读通过的分析。规格留在服务端，点开时按 id 取出并重新试读 */
export interface DesktopProposal {
  id: string;
  label: string;
  goal: string;
  worldId: string;
  worldLabel: string;
  domain?: string;
}

export interface DesktopProposals {
  generatedAt: string;
  items: DesktopProposal[];
  /** 模型提了但没通过核验的，写明原因 */
  rejected: Array<{ label: string; reason: string }>;
}

export interface DesktopSuggestions {
  /** 用户点过生成、且来源之后没有变化时才有 */
  proposals?: DesktopProposals;
  ready: DesktopSuggestion[];
  /** 已连接同一业务域的部分读取，但还缺一些 */
  missing: Array<{ id: string; group: TopicGroup; label: string; needs: string[] }>;
}

export interface TopicMatch {
  topic: DesktopTopic;
  world: DesktopWorldOption;
  /** reads 键 → 该来源的操作编号 */
  operations: Record<string, string>;
}

export const readable = (op: DesktopWorldOperation) => op.status === 'enabled' && !op.disabledByPolicy && op.kind === 'query';
/** 只认来源声明的契约，不认操作编号：编号是某个系统自己的命名（设计宪章第 11 条） */
export const findOperation = (ops: DesktopWorldOperation[], need: string) => ops.find((op) => op.produces === need);

/** 只按卡片匹配，不读数据：哪些主题在哪个来源里读取齐全，哪些还缺 */
export function matchDesktopTopics(worlds: DesktopWorldOption[]): { matches: TopicMatch[]; missing: DesktopSuggestions['missing'] } {
  const sources = worlds.filter((w) => !w.unavailable).map((world) => ({ world, ops: world.operations.filter(readable) }));
  const matches: TopicMatch[] = [];
  const missing: DesktopSuggestions['missing'] = [];
  let recognized = false;
  for (const topic of DESKTOP_TOPICS) {
    const needs = Object.keys(topic.reads);
    const found = sources.map(({ world, ops }) => ({ world, hits: needs.map((n) => findOperation(ops, n)) }));
    if (found.some((f) => f.hits.some(Boolean))) recognized = true;
    const full = found.filter((f) => f.hits.every(Boolean));
    for (const f of full) matches.push({ topic, world: f.world, operations: Object.fromEntries(needs.map((n, i) => [n, f.hits[i]!.id])) });
    if (!full.length) {
      // 取最接近的来源说明还缺什么；卡片里有标签就用标签，没有就写契约名
      const best = found.reduce<(typeof found)[number] | undefined>(
        (a, b) => (!a || b.hits.filter(Boolean).length > a.hits.filter(Boolean).length ? b : a), undefined);
      missing.push({ id: topic.id, group: topic.group, label: topic.label,
        needs: needs.filter((_, i) => !best?.hits[i])
          .map((n) => worlds.flatMap((w) => w.operations).find((op) => op.produces === n)?.label ?? n) });
    }
  }
  // 只有认得出的来源才提示“还缺什么”，否则一长串缺项与用户的系统无关
  return { matches, missing: recognized ? missing : [] };
}

/** 入口处先列几条：已试读通过的排在需要补信息的前面，没有数据的不算可用。text、domain 用于资产中心筛选。 */
export function pickSuggestions(
  s: DesktopSuggestions,
  query: { text?: string; domain?: string; limit?: number } = {},
): { usable: DesktopSuggestion[]; proposals: DesktopProposal[]; total: number; blocked: Array<{ id: string; group: TopicGroup; label: string; reason: string }> } {
  const text = query.text?.trim().toLowerCase() ?? '';
  const domain = query.domain && query.domain !== 'all' ? query.domain : undefined;
  const hit = (...words: string[]) => !text || words.join(' ').toLowerCase().includes(text);
  const shown = s.ready.filter((r) => (!domain || r.domain === domain) && hit(r.group, r.label, r.goal, r.worldLabel));
  const usable = [...shown.filter((r) => r.status === 'verified'), ...shown.filter((r) => r.status === 'needs_input')];
  const proposals = (s.proposals?.items ?? []).filter((p) => (!domain || p.domain === domain) && hit(p.label, p.goal, p.worldLabel));
  const limit = query.limit ?? usable.length + proposals.length;
  return {
    usable: usable.slice(0, limit),
    // 预设主题在前，AI 提议只补剩下的位置
    proposals: proposals.slice(0, Math.max(0, limit - usable.length)),
    total: usable.length + proposals.length,
    blocked: [
      ...shown.filter((r) => r.status === 'no_data').map((r) => ({ id: r.id, group: r.group, label: r.label, reason: r.reason ?? '没有读到可用数据' })),
      // 没接入的读取不属于任何来源，按业务域筛选时不列
      ...(domain ? [] : s.missing.filter((m) => hit(m.group, m.label)).map((m) => ({ id: m.id, group: m.group, label: m.label, reason: `来源还没接入 ${m.needs.join('、')}` }))),
    ],
  };
}

/** 给设计模型的同一份建议：与界面一致，避免模型另编一套或承诺做不到的事。 */
export function formatSuggestionsForPrompt(s: DesktopSuggestions): string {
  const usable = s.ready.filter((r) => r.status !== 'no_data');
  if (!usable.length) return '';
  const ask = (inputs: SuggestionInput[]) => inputs.map((i) => `${i.label}（${i.exampleArgs ? `例如 ${i.example}，对应参数 ${JSON.stringify(i.exampleArgs)}` : `参数 ${i.name}，例如 ${i.example}`}）`).join('、');
  return [
    '## 按已接入能力可做的分析（服务端已用真实数据核验）',
    ...usable.flatMap((r) => [
      `- ${r.group}｜${r.label}：${r.goal}${r.required ? `；要先问用户 ${ask(r.required)}` : ''}`,
      ...(r.unlocks ?? []).map((u) => `  - 如果用户能提供${u.provide}，还能${u.gain}：${ask(u.inputs)}`),
    ]),
    ...(s.missing.length ? [`尚缺读取、暂不能做：${s.missing.map((m) => `${m.label}（缺 ${m.needs.join('、')}）`).join('；')}`] : []),
    ...(s.ready.length > usable.length ? [`已接入但现在没有可用数据，不要承诺：${s.ready.filter((r) => r.status === 'no_data').map((r) => r.label).join('、')}`] : []),
  ].join('\n');
}
