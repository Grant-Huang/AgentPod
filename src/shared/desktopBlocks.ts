/**
 * 必需业务区块（#255）：类型与共享入口。前后端共用，不依赖 Node 内置模块。
 * 判定逻辑在 desktopBlockCore.js（同一份代码也被注入沙箱运行时），这里只提供类型和规整。
 */
import { createDesktopBlockEngine } from './desktopBlockCore.js';

export type DesktopBlockType = 'list' | 'number' | 'string' | 'boolean';
export type DesktopBlockAgg = 'count' | 'sum' | 'avg' | 'min' | 'max' | 'ratio' | 'sd_ratio' | 'sum_ratio';

export interface DesktopBlockDerived {
  agg: DesktopBlockAgg;
  /** 聚合输入字段（相对每一行的子路径）；count 不需要 */
  field?: string;
  /** 比率分母字段 */
  denominator?: string;
  /** sd_ratio、sum_ratio：分子与分母各含哪些分量（相对 path 指向的对象），以及倍数和是否向下取整 */
  parts?: string[];
  whole?: string[];
  scale?: number;
  floor?: boolean;
  unit?: string;
  /** 时间范围说明，原样展示 */
  window?: string;
  /** 聚合粒度说明，原样展示 */
  grain?: string;
}

/** list 区块的一列。values 把来源代码换成说明文字，没列出的代码照原样显示 */
export interface DesktopBlockColumn { key: string; label?: string; values?: Record<string, string> }

export type DesktopBlockChartKind =
  | 'timeline'
  | 'andon'
  | 'pareto'
  | 'trend'
  | 'vsm'
  | 'spc_control'
  | 'histogram'
  | 'scatter'
  | 'combo';

/** 由宿主绘制的图。字段都是相对每一行的子路径；统计与几何由共享内核计算，页面脚本不参与 */
export interface DesktopBlockChart {
  kind: DesktopBlockChartKind;
  /** 时间轴的行 / 安灯的对象 / 帕累托的类别 / 趋势的横轴 / 价值流的工序 / SPC 标签 / 组合图横轴 */
  label: string;
  state?: string;
  start?: string;
  /** 结束为 null 表示仍在持续 */
  end?: string;
  /** 安灯：同一对象有多条记录时，用它取最新一条；价值流：工序的流经顺序 */
  order?: string;
  /** 帕累托：求和字段；SPC/直方图：观测值；组合图：柱状度量 */
  value?: string;
  /** 帕累托：类别的细分字段，有值时与 label 合成一类，如“待机 · 没有可派工单” */
  detail?: string;
  /** 趋势 / 柱折组合图：一条或多条折线 */
  series?: Array<{ key: string; label?: string }>;
  /** 柱折组合图：单折线简写字段 */
  line?: string;
  /** 柱折组合图：次轴折线单位 */
  lineUnit?: string;
  /** 散点相关性图：横纵坐标数值字段 */
  x?: string;
  y?: string;
  /** SPC / 直方图：控制限与规格界限（行内子路径或 data.xxx） */
  ucl?: string;
  lcl?: string;
  usl?: string;
  lsl?: string;
  target?: string;
  /** 直方图：指定分箱数（3–20，省略则按 Sturges 规则） */
  bins?: number;
  /** 价值流：每道工序的加工时间、等待时间（必填），运入本工序的搬运时间、在制数、经过数量（可选） */
  process?: string;
  wait?: string;
  move?: string;
  wip?: string;
  count?: string;
  /** 价值流：客户节拍，从回包根开始的路径，如 data.takt_minutes */
  takt?: string;
  /** 视为异常的状态原值，由用户确认；宿主不按关键字猜 */
  alert?: string[];
  unit?: string;
}

/** 绘图模型：内核算好的几何与文字，运行时照着画 */
export type DesktopChartModel = { kind: DesktopBlockChartKind; unit: string; notes: string[] } & Record<string, any>;

/** 用户确认的规格里的一个必需业务区块；页面和模型都不能改它 */
export interface DesktopRequiredBlock {
  /** 区块 ID：页面里用 `<div data-ap-block="ID">` 占位，由宿主渲染 */
  id: string;
  label: string;
  worldId: string;
  operationId: string;
  type: DesktopBlockType;
  /** 回包里的字段路径：命名查询以 `data.` 开头，Observe 以 `objects` 开头 */
  path: string;
  /** 读取时使用的实参：由服务端按已确认的绑定写入，页面和模型给的值一律忽略 */
  arguments?: Record<string, string | number | boolean | string[]>;
  /** list：把每行里的这个嵌套数组逐项展开成一行；列与图表字段仍写从父行开始的完整子路径 */
  expand?: string;
  columns?: DesktopBlockColumn[];
  derived?: DesktopBlockDerived;
  chart?: DesktopBlockChart;
  /** 仅经用户明确确认的可选区块允许空状态，须写明原因 */
  allowEmpty?: { confirmed: true; reason: string };
}

export type DesktopBlockState =
  | 'ok' | 'empty' | 'missing_path' | 'type_error' | 'all_null' | 'metadata_only' | 'no_column' | 'zero_denominator';

export interface DesktopBlockResult {
  ok: boolean;
  state: DesktopBlockState;
  reason?: string;
  value?: unknown;
  rows?: number;
  shown?: Array<Record<string, unknown>>;
  columns?: Array<{ key: string; label: string }>;
  chart?: DesktopChartModel;
  visible: string[];
  caption?: string;
  /** 只读到一部分时的固定说明；读完整时没有 */
  coverage?: string;
  allowedEmpty?: boolean;
  /** 只含结构事实，数据随水位推进不会改变 */
  signature: string;
}

/** 一次读取的覆盖情况。more：来源表明还有更多；maybe：条数顶到上限而来源没有说明 */
export interface DesktopReadCoverage {
  kind: 'more' | 'maybe';
  /** 本次条数；回包里判断不出主列表时为 null */
  rows: number | null;
  /** 只有来源给出总数时才有 */
  total?: number;
  text: string;
}

interface BlockEngine {
  checkShape(block: unknown): string[];
  evaluateBlock(block: DesktopRequiredBlock, root: unknown): DesktopBlockResult;
  buildRoot(res: unknown): unknown;
  readCoverage(res: unknown, args?: unknown, path?: string): DesktopReadCoverage | null;
}

export const desktopBlockEngine = createDesktopBlockEngine() as BlockEngine;

export const BLOCK_LIMITS = { blocks: 12, text: 80, columns: 12, series: 4, alerts: 12,
  /** 页面上报的可见文本条数上限：1 个统计值 + 图上最多 8 条 + 全部展示列 + 1 条部分数据说明 */
  visible: 22 } as const;

const text = (v: unknown, max: number = BLOCK_LIMITS.text): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** 字段名列表：去掉空项，最多 6 个；一个都没有时返回 undefined */
const fieldList = (v: unknown): string[] | undefined => {
  const out = Array.isArray(v) ? v.slice(0, 6).map((x) => text(x, 120)).filter(Boolean) : [];
  return out.length ? out : undefined;
};

/** 代码对照表：最多 20 项，空项去掉；一项都没有时返回 undefined */
const codeTexts = (v: unknown): Record<string, string> | undefined => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out = Object.entries(v).slice(0, 20).flatMap(([code, label]) => (code && text(label) ? [[code, text(label)]] : []));
  return out.length ? Object.fromEntries(out) : undefined;
};

/** 区块状态的固定中文说明（给界面与阻止原因用） */
export const BLOCK_STATE_LABELS: Record<DesktopBlockState, string> = {
  ok: '已显示真实数据',
  empty: '必需明细为空',
  missing_path: '字段路径在真实回包里不存在',
  type_error: '字段类型与声明不符',
  all_null: '字段值全为空',
  metadata_only: '路径指向元数据而非业务值',
  no_column: '声明的列不存在',
  zero_denominator: '分母为 0，无法计算',
};

/**
 * 规整客户端/模型给出的区块声明。客户端回传的声明同样不可信：每次都重新规整。
 * 形状有问题的区块不会被悄悄丢弃或降级，而是记入 problems，由调用方变成阻止原因。
 */
export function normalizeBlocks(raw: unknown): { blocks: DesktopRequiredBlock[]; problems: string[] } {
  const blocks: DesktopRequiredBlock[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  const list = Array.isArray(raw) ? raw : [];
  if (list.length > BLOCK_LIMITS.blocks) problems.push(`必需区块最多 ${BLOCK_LIMITS.blocks} 个`);
  for (const item of list.slice(0, BLOCK_LIMITS.blocks)) {
    if (!item || typeof item !== 'object') { problems.push('存在无效的区块声明'); continue; }
    const o = item as Record<string, unknown>;
    const d = o.derived && typeof o.derived === 'object' ? (o.derived as Record<string, unknown>) : undefined;
    const ae = o.allowEmpty && typeof o.allowEmpty === 'object' ? (o.allowEmpty as Record<string, unknown>) : undefined;
    const cols = Array.isArray(o.columns)
      ? o.columns.slice(0, BLOCK_LIMITS.columns).flatMap((c): DesktopBlockColumn[] => {
          if (typeof c === 'string') return c.trim() ? [{ key: c.trim().slice(0, 120) }] : [];
          if (!c || typeof c !== 'object') return [];
          const key = text((c as Record<string, unknown>).key, 120);
          const label = text((c as Record<string, unknown>).label);
          const values = codeTexts((c as Record<string, unknown>).values);
          return key ? [{ key, ...(label ? { label } : {}), ...(values ? { values } : {}) }] : [];
        })
      : undefined;
    const chart = normalizeChart(o.chart, cols);
    const block: DesktopRequiredBlock = {
      id: text(o.id, 48),
      label: text(o.label) || text(o.id, 48),
      worldId: text(o.worldId, 120),
      operationId: text(o.operationId, 160),
      type: o.type as DesktopBlockType,
      path: text(o.path, 160),
      ...(text(o.expand, 120) ? { expand: text(o.expand, 120) } : {}),
      ...(cols?.length ? { columns: cols } : {}),
      ...(d ? {
        derived: {
          agg: d.agg as DesktopBlockAgg,
          ...(text(d.field, 120) ? { field: text(d.field, 120) } : {}),
          ...(text(d.denominator, 120) ? { denominator: text(d.denominator, 120) } : {}),
          ...(fieldList(d.parts) ? { parts: fieldList(d.parts) } : {}),
          ...(fieldList(d.whole) ? { whole: fieldList(d.whole) } : {}),
          ...(typeof d.scale === 'number' && Number.isFinite(d.scale) ? { scale: d.scale } : {}),
          ...(d.floor === true ? { floor: true } : {}),
          ...(text(d.unit, 24) ? { unit: text(d.unit, 24) } : {}),
          ...(text(d.window) ? { window: text(d.window) } : {}),
          ...(text(d.grain) ? { grain: text(d.grain) } : {}),
        },
      } : {}),
      ...(chart ? { chart } : {}),
      // 只有明确 confirmed 且写了原因才算数；其余一律视为必需
      ...(ae && ae.confirmed === true && text(ae.reason, 120) ? { allowEmpty: { confirmed: true as const, reason: text(ae.reason, 120) } } : {}),
    };
    const tag = '区块「' + (block.label || block.id || '未命名') + '」';
    const shape = desktopBlockEngine.checkShape(block);
    if (shape.length) { problems.push(tag + ' · ' + shape[0]); continue; }
    if (!block.worldId || !block.operationId) { problems.push(tag + ' · 缺少来源或操作'); continue; }
    if (seen.has(block.id)) { problems.push(tag + ' · 区块 ID 重复'); continue; }
    seen.add(block.id);
    blocks.push(block);
  }
  return { blocks, problems };
}

/** 除 label 外，相对每一行的单字段声明 */
const CHART_KEYS = [
  'state', 'start', 'end', 'order', 'value', 'detail',
  'line', 'x', 'y', 'ucl', 'lcl', 'usl', 'lsl', 'target',
  'process', 'wait', 'move', 'wip', 'count',
] as const;

/** 图表声明只留认识的字段；类型不认识或缺字段由内核的 checkShape 报出，不在这里悄悄丢弃 */
function normalizeChart(raw: unknown, cols?: ReadonlyArray<{ key: string; label?: string }>): DesktopBlockChart | undefined {
  if (raw === undefined || raw === null) return undefined;
  const c = { ...(typeof raw === 'object' ? raw : {}) } as Record<string, unknown>;
  // 模型有时写列标题（“工作中心”）而不是字段名。只在它不是字段名、且恰好对上本区块唯一一列标题时换回字段名。
  const keyOf = (v: unknown) => {
    const name = text(v, 120);
    if (!name || !cols || cols.some((col) => col.key === name)) return v;
    const hits = cols.filter((col) => col.label === name);
    return hits.length === 1 ? hits[0].key : v;
  };
  for (const k of ['label', ...CHART_KEYS]) c[k] = keyOf(c[k]);
  if (Array.isArray(c.series)) c.series = c.series.map((s) => (typeof s === 'string' ? keyOf(s) : s && typeof s === 'object' ? { ...s, key: keyOf((s as Record<string, unknown>).key) } : s));
  const out: DesktopBlockChart = { kind: c.kind as DesktopBlockChartKind, label: text(c.label, 120) };
  for (const k of [...CHART_KEYS, 'takt'] as const) if (text(c[k], 120)) out[k] = text(c[k], 120);
  if (typeof c.bins === 'number' && Number.isFinite(c.bins)) {
    out.bins = Math.max(3, Math.min(20, Math.floor(c.bins)));
  }
  if (text(c.lineUnit, 24)) out.lineUnit = text(c.lineUnit, 24);
  if (Array.isArray(c.series)) {
    out.series = c.series.slice(0, BLOCK_LIMITS.series).flatMap((s) => {
      const key = typeof s === 'string' ? text(s, 120) : text((s as Record<string, unknown> | null)?.key, 120);
      const label = typeof s === 'string' ? '' : text((s as Record<string, unknown> | null)?.label);
      return key ? [label ? { key, label } : { key }] : [];
    });
  }
  if (Array.isArray(c.alert)) {
    const alert = [...new Set(c.alert.slice(0, BLOCK_LIMITS.alerts).map((a) => text(a)).filter(Boolean))];
    if (alert.length) out.alert = alert;
  }
  if (text(c.unit, 24)) out.unit = text(c.unit, 24);
  return out;
}

const CHART_LABELS: Record<DesktopBlockChartKind, string> = {
  timeline: '状态时间轴',
  andon: '安灯墙',
  pareto: '帕累托图',
  trend: '趋势图',
  vsm: '价值流图',
  spc_control: 'SPC 控制图',
  histogram: '分布直方图',
  scatter: '散点相关性图',
  combo: '柱折组合图',
};

/** 给用户确认用的一句话：画什么图、用哪些字段、哪些状态算异常 */
export function describeBlockChart(chart: DesktopBlockChart): string {
  const fields = [chart.label, ...CHART_KEYS.map((k) => chart[k]), ...(chart.series ?? []).map((s) => s.key), chart.takt].filter(Boolean);
  const alert = chart.alert?.length ? '；异常状态 ' + chart.alert.join('、')
    : chart.kind === 'timeline' || chart.kind === 'andon' ? '；未声明异常状态' : '';
  return CHART_LABELS[chart.kind] + '（' + fields.join('、') + '）' + alert;
}

/** 页面排版用的宽度类，样式由沙箱运行时提供（desktopWidgetRuntime.ts 的 `.ap-row`） */
export type DesktopBlockWidth = 'ap-stat' | 'ap-w4' | 'ap-w6' | 'ap-w8' | 'ap-w12';

/**
 * 按区块类型给出建议的分行与宽度：不改变已确认的先后顺序，每一行都填满。
 * - 只有一个数的指标单独成行，每行最多 4 个，多行时尽量均分；
 * - 趋势图、时间轴占 8 份，帕累托占 4 份，能凑成一行就并排；
 * - 安灯墙、价值流图和带明细表的区块占整行，避免把旁边的矮卡片拉出大片空白。
 */
export function layoutBlocks(
  blocks: ReadonlyArray<DesktopRequiredBlock>,
): Array<Array<{ id: string; width: DesktopBlockWidth }>> {
  const units = (b: DesktopRequiredBlock): number => {
    const hasTable = b.type === 'list' && (b.columns?.length || (!b.derived && !b.chart));
    if (hasTable || b.chart?.kind === 'andon' || b.chart?.kind === 'vsm') return 12;
    if (b.chart) return b.chart.kind === 'pareto' ? 4 : 8;
    return 0; // 单个指标
  };
  const rows: Array<Array<{ id: string; width: DesktopBlockWidth }>> = [];
  for (let i = 0; i < blocks.length; ) {
    let end = i + 1;
    if (units(blocks[i]) === 0) {
      while (end < blocks.length && units(blocks[end]) === 0) end += 1;
      // 连续的指标均分到各行：5 个排成 3 + 2，而不是 4 + 1
      for (let left = Math.ceil((end - i) / 4); left > 0; left -= 1) {
        const take = Math.ceil((end - i) / left);
        rows.push(blocks.slice(i, i + take).map((b) => ({ id: b.id, width: 'ap-stat' })));
        i += take;
      }
      continue;
    }
    let sum = units(blocks[i]);
    while (end < blocks.length) {
      const next = units(blocks[end]);
      // 两张 8 份的图也并排，各占一半
      if (next === 0 || (sum + next > 12 && !(end === i + 1 && sum === 8 && next === 8))) break;
      sum += next;
      end += 1;
    }
    const row = blocks.slice(i, end);
    // 正好 12 份就按原比例，否则平分整行
    rows.push(row.map((b) => ({ id: b.id, width: `ap-w${sum === 12 ? units(b) : 12 / row.length}` as DesktopBlockWidth })));
    i = end;
  }
  return rows;
}

/** 页面里是否为每个必需区块放了占位 `data-ap-block="ID"`；返回缺失的区块 */
export function missingBlockPlaceholders(html: string, blocks: ReadonlyArray<DesktopRequiredBlock>): DesktopRequiredBlock[] {
  return blocks.filter((b) => !new RegExp(`data-ap-block\\s*=\\s*["']${b.id}["']`).test(html));
}

/** 页面运行时对一个区块的自报（不被信任，只用来和宿主自己算出的结果比对） */
export interface DesktopBlockPageReport {
  rendered?: boolean;
  signature?: string;
  visible?: string[];
  state?: string;
  reason?: string;
}

/**
 * 宿主对一个区块的核验：必须同时满足——宿主用服务端回包按已确认映射算出可显示、页面运行时报告已渲染、
 * 两边结构签名与可见文本一致。缺任何一项都是未通过，并写明原因。
 */
export function judgeBlockCheck(
  host: DesktopBlockResult | undefined,
  page: DesktopBlockPageReport | undefined,
): { ok: boolean; state: string; signature: string; reason?: string } {
  if (!host) return { ok: false, state: 'unread', signature: 'unread', reason: '页面还没有读到该区块的真实数据' };
  if (!host.ok) return { ok: false, state: host.state, signature: host.signature, reason: host.reason };
  if (!page?.rendered) {
    return {
      ok: false, state: 'not_rendered', signature: host.signature,
      reason: page?.reason === 'missing_placeholder' ? '页面缺少该区块的占位元素'
        : page?.reason === 'not_visible' ? '该区块的占位被页面隐藏或清除，用户看不到真实数据'
        : '页面没有显示该区块的真实数据',
    };
  }
  if (page.signature !== host.signature || host.visible.some((t, i) => page.visible?.[i] !== t)) {
    return { ok: false, state: 'mismatch', signature: host.signature, reason: '页面显示的内容与服务端真实回包不一致' };
  }
  return { ok: true, state: host.state, signature: host.signature };
}
