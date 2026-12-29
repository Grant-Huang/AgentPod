/**
 * 声明式桌面布局清单（DesktopLayoutManifest v1）— P3 合流模块。
 *
 * 定位（docs/DESKTOP_LAYOUT_SPEC.md × docs/DESKTOP_DATA_GOAL_COMPONENT_SPEC.md）：
 *  - 桌面是数据，不是代码：由 DesktopDesignBlueprint 确定性派生布局清单，无需模型写 HTML；
 *  - 单一事实来源：DesktopManifest（世界、只读操作、意图、接收参数、刷新档位、必需区块）
 *    直接由布局清单推导，不可能漂移；
 *  - 零外部依赖、零 Node 内置模块、不读取运行环境变量（兼容 Node 22 strip-types）。
 */
import {
  COMPONENT_CATALOG,
  COMPONENT_LAYOUT_SPECS,
  type GridSpan,
  type MappedComponentKind,
} from './desktopEligibility.ts';
import type {
  AccentPaletteId,
  ContentThemeGroup,
  DensityMode,
  DesktopDesignBlueprint,
  DisplayStylePreset,
  LayoutPresetId,
  LayoutStrategyMode,
  TypographyScalePreset,
} from './desktopBlueprint.ts';
import type {
  DesktopBlockChart,
  DesktopBlockChartKind,
  DesktopBlockColumn,
  DesktopRequiredBlock,
} from './desktopBlocks.ts';
import type { DesktopManifest, DesktopOperationBinding, DesktopWorldOption } from './desktopTypes.ts';

/** 固定刷新档位（不允许模型任意填秒数） */
export type LayoutRefreshTier = 'manual' | '30s' | '60s' | '300s';

export const LAYOUT_REFRESH_SECONDS: Record<LayoutRefreshTier, number | undefined> = {
  manual: undefined,
  '30s': 30,
  '60s': 60,
  '300s': 300,
};

export const LAYOUT_MANIFEST_LIMITS = {
  sources: 12,
  controls: 12,
  rows: 16,
  cellsPerRow: 4,
  text: 120,
  noteText: 200,
  intents: 8,
  columns: 12,
} as const;

/** 数据来源声明（仅只读绑定） */
export interface LayoutSourceDecl {
  id: string;
  binding: string;
  worldId: string;
  operationId: string;
  label: string;
  path: string;
  params: Record<string, string | number | boolean | string[] | { control: string }>;
  refresh: LayoutRefreshTier;
}

/** 筛选控件声明（类型与边界均由宿主按世界卡片生成） */
export interface LayoutControlDecl {
  id: string;
  label: string;
  sourceId: string;
  paramName: string;
}

/** 跨桌面联动跳转声明 */
export interface LayoutNavigationTarget {
  intent: string;
  paramFieldMap: Record<string, string>;
}

/** 单个声明式组件声明 */
export interface LayoutComponentDecl {
  id: string;
  kind: MappedComponentKind;
  title: string;
  sourceId: string;
  blockId?: string;
  /** 已确认的区块声明。有它时按它计算，不用来源路径和组件类型反推：同一来源的区块路径各不相同，展开、派生也只写在声明里 */
  block?: DesktopRequiredBlock;
  /** 由对齐行推导的字段槽位绑定 */
  slots: Record<string, string | string[]>;
  /** 可选表格列 */
  columns?: DesktopBlockColumn[];
  /** 可选图表声明（仅 9 类 verifiableInHost 图型） */
  chart?: DesktopBlockChart;
  /** 可选行点击跳转（仅允许声明过的 intent） */
  onRowClick?: LayoutNavigationTarget;
  /** 诚实性状态标签（设计态派生值，运行态以实时核验为准） */
  trialState?: 'ok' | 'empty' | 'missing_path' | 'type_error' | 'all_null' | 'zero_denominator' | 'untested';
  partialCoverage?: boolean;
  /** 面向用户的短说明（纯文本，不允许 HTML 或 URL） */
  note?: string;
}

export interface LayoutCellDecl {
  span: GridSpan;
  component: LayoutComponentDecl;
}

export interface LayoutRowDecl {
  id: string;
  themeId?: string;
  themeTitle?: string;
  cells: LayoutCellDecl[];
}

/** 声明式桌面布局清单 v1：零 HTML、零脚本、零外部地址 */
export interface DesktopLayoutManifest {
  version: 1;
  title: string;
  scopeHint: string;
  layoutMode: LayoutStrategyMode;
  presetId: LayoutPresetId;
  maxWidthPx?: number;
  style: {
    preset: DisplayStylePreset;
    accent: AccentPaletteId;
    inlineDataBars: boolean;
    showSparklines: boolean;
  };
  typography: {
    scale: TypographyScalePreset;
    density: DensityMode;
    tabularNums: true;
  };
  sources: LayoutSourceDecl[];
  controls: LayoutControlDecl[];
  rows: LayoutRowDecl[];
  themes: ContentThemeGroup[];
  intents: string[];
  acceptsParams: string[];
  refresh: LayoutRefreshTier;
  /** 固化的 Taste 规则 ID 快照 */
  tasteRuleIds: string[];
  /** 源蓝图拦截/待确认状态提示 */
  warnings: string[];
}

export interface LayoutValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

const SAFE_ID_RE = /^[A-Za-z][A-Za-z0-9_:-]{0,63}$/;
const SAFE_FIELD_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const SAFE_INTENT_RE = /^[a-z][a-z0-9_]{0,47}$/;
const VALID_SPANS = new Set<number>([3, 4, 6, 8, 12]);
const VALID_REFRESH = new Set<string>(['manual', '30s', '60s', '300s']);
const VERIFIABLE_CHART_KINDS = new Set<DesktopBlockChartKind>([
  'timeline',
  'andon',
  'pareto',
  'trend',
  'vsm',
  'spc_control',
  'histogram',
  'scatter',
  'combo',
]);
const VERIFIABLE_COMPONENT_MAP = new Map(COMPONENT_CATALOG.map((c) => [c.kind, c.verifiableInHost]));

/** 拒绝任何原始 HTML 标签、脚本协议或外部 URL（宪章红线：宿主 React 纯文本渲染） */
export function hasUnsafeText(value: string): string | null {
  if (!value) return null;
  if (/<\s*\/?\s*[a-zA-Z][^>]*>/.test(value)) return '包含不允许的 HTML 标签';
  if (/(?:javascript|vbscript|data):/i.test(value)) return '包含不允许的脚本或 data: 协议';
  if (/(?:https?:)?\/\/[^\s"'<>]+/i.test(value)) return '包含不允许的外部 URL';
  return null;
}

function sanitizePlainText(input: string, max: number = LAYOUT_MANIFEST_LIMITS.text): string {
  return input
    .replace(/<[^>]*>/g, '')
    .replace(/(?:javascript|vbscript|data):/gi, '')
    .replace(/(?:https?:)?\/\/[^\s"'<>]+/gi, '')
    .trim()
    .slice(0, max);
}

function safeId(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_:-]/g, '_').slice(0, 48);
  return SAFE_ID_RE.test(cleaned) ? cleaned : fallback;
}

function safeField(raw: string): string | null {
  const s = raw.trim();
  return SAFE_FIELD_RE.test(s) ? s : null;
}

function firstSlot(slots: Record<string, string | string[]>, key: string): string | undefined {
  const v = slots[key];
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (Array.isArray(v) && typeof v[0] === 'string' && v[0].trim()) return v[0].trim();
  return undefined;
}

function slotList(slots: Record<string, string | string[]>, key: string): string[] {
  const v = slots[key];
  if (typeof v === 'string' && v.trim()) return [v.trim()];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string' && Boolean(x.trim()));
  return [];
}

/** 从槽位映射构造可核验图表声明（仅针对已转正的 9 类图） */
function buildChartDeclFromSlots(
  kind: MappedComponentKind,
  slots: Record<string, string | string[]>,
): DesktopBlockChart | undefined {
  if (!VERIFIABLE_CHART_KINDS.has(kind as DesktopBlockChartKind)) return undefined;
  const chartKind = kind as DesktopBlockChartKind;
  if (chartKind === 'histogram') {
    const value = firstSlot(slots, 'value');
    if (!value) return undefined;
    const limit = firstSlot(slots, 'limit');
    return { kind: 'histogram', label: value, value, ...(limit ? { usl: limit } : {}) };
  }
  if (chartKind === 'scatter') {
    const values = slotList(slots, 'value');
    const x = firstSlot(slots, 'x') ?? values[0];
    const y = firstSlot(slots, 'y') ?? values[1];
    if (!x || !y) return undefined;
    const label = firstSlot(slots, 'label');
    return { kind: 'scatter', label: label ?? x, x, y };
  }
  const label = firstSlot(slots, 'label');
  if (!label) return undefined;
  if (chartKind === 'timeline') {
    const state = firstSlot(slots, 'state');
    const start = firstSlot(slots, 'start');
    const end = firstSlot(slots, 'end');
    return state && start && end ? { kind: 'timeline', label, state, start, end } : undefined;
  }
  if (chartKind === 'andon') {
    const state = firstSlot(slots, 'state');
    const order = firstSlot(slots, 'order');
    return state ? { kind: 'andon', label, state, ...(order ? { order } : {}) } : undefined;
  }
  if (chartKind === 'pareto') {
    const value = firstSlot(slots, 'value');
    const detail = firstSlot(slots, 'detail');
    return { kind: 'pareto', label, ...(value ? { value } : {}), ...(detail ? { detail } : {}) };
  }
  if (chartKind === 'trend') {
    const series = slotList(slots, 'series').map((key) => ({ key }));
    return series.length ? { kind: 'trend', label, series } : undefined;
  }
  if (chartKind === 'vsm') {
    const process = firstSlot(slots, 'process');
    const wait = firstSlot(slots, 'wait');
    if (!process || !wait) return undefined;
    const move = firstSlot(slots, 'move');
    const wip = firstSlot(slots, 'wip');
    const count = firstSlot(slots, 'count');
    const order = firstSlot(slots, 'order');
    const takt = firstSlot(slots, 'takt');
    return {
      kind: 'vsm',
      label,
      process,
      wait,
      ...(move ? { move } : {}),
      ...(wip ? { wip } : {}),
      ...(count ? { count } : {}),
      ...(order ? { order } : {}),
      ...(takt ? { takt } : {}),
    };
  }
  if (chartKind === 'spc_control') {
    const value = firstSlot(slots, 'value');
    if (!value) return undefined;
    const limit = firstSlot(slots, 'limit');
    return { kind: 'spc_control', label, value, ...(limit ? { ucl: limit } : {}) };
  }
  if (chartKind === 'combo') {
    const value = firstSlot(slots, 'value');
    const series = slotList(slots, 'series').map((key) => ({ key }));
    if (!value || !series.length) return undefined;
    return { kind: 'combo', label, value, series };
  }
  return undefined;
}

/**
 * 由 DesktopDesignBlueprint 确定性派生声明式布局清单（无需模型写 HTML）。
 * 注意：仅保留具备明确数据源与组件映射且 verifiableInHost 的对齐行；缺口项记入 warnings。
 */
export function deriveLayoutManifestFromBlueprint(
  blueprint: DesktopDesignBlueprint,
  options?: {
    title?: string;
    refresh?: LayoutRefreshTier;
    declaredIntents?: string[];
  },
): DesktopLayoutManifest {
  const refresh: LayoutRefreshTier = options?.refresh && VALID_REFRESH.has(options.refresh) ? options.refresh : '60s';
  const title = sanitizePlainText(options?.title || blueprint.goal.summary || '工作桌面', 80) || '工作桌面';
  const scopeHint = sanitizePlainText(blueprint.goal.scopeHint || '', 120);
  const warnings: string[] = [];

  const sourceMap = new Map<string, LayoutSourceDecl>();
  const componentByAlignment = new Map<string, LayoutComponentDecl>();
  const declaredIntents = new Set<string>(
    (options?.declaredIntents ?? blueprint.goal.targetIntents)
      .map((x) => x.trim())
      .filter((x) => SAFE_INTENT_RE.test(x))
      .slice(0, LAYOUT_MANIFEST_LIMITS.intents),
  );

  for (const row of blueprint.alignment.rows) {
    if (!row.source || !row.component) {
      warnings.push(`对齐项「${sanitizePlainText(row.question, 40)}」缺少数据源或组件映射，未加入声明式清单`);
      continue;
    }
    const verifiable = VERIFIABLE_COMPONENT_MAP.get(row.component.kind) ?? false;
    if (!verifiable) {
      warnings.push(`组件「${row.component.kind}」尚未纳入宿主核验内核，未加入声明式清单`);
      continue;
    }
    if (sourceMap.size >= LAYOUT_MANIFEST_LIMITS.sources && !sourceMap.has(`${row.source.worldId}::${row.source.operationId}`)) {
      warnings.push(`数据来源已达上限（${LAYOUT_MANIFEST_LIMITS.sources} 个），跳过「${row.component.title}」`);
      continue;
    }
    const sourceKey = `${row.source.worldId}::${row.source.operationId}`;
    let source = sourceMap.get(sourceKey);
    if (!source) {
      const idx = sourceMap.size + 1;
      const binding = safeId(row.source.operationId, `src_${idx}`);
      source = {
        id: `src_${idx}`,
        binding,
        worldId: row.source.worldId,
        operationId: row.source.operationId,
        label: sanitizePlainText(row.component.title || row.source.operationId, 60),
        path: row.source.path || 'data.items',
        params: {},
        refresh,
      };
      sourceMap.set(sourceKey, source);
    }

    const columns: DesktopBlockColumn[] | undefined =
      row.component.kind === 'table'
        ? slotList(row.component.slots, 'columns')
            .slice(0, LAYOUT_MANIFEST_LIMITS.columns)
            .map((key) => ({ key, label: key }))
        : undefined;

    const chart = buildChartDeclFromSlots(row.component.kind, row.component.slots);
    const navIntent = row.component.navigateOnRowClick?.intent;
    const onRowClick =
      navIntent && declaredIntents.has(navIntent)
        ? { intent: navIntent, paramFieldMap: { ...row.component.navigateOnRowClick!.paramFieldMap } }
        : undefined;

    const comp: LayoutComponentDecl = {
      id: safeId(row.component.blockId || row.id, `cmp_${componentByAlignment.size + 1}`),
      kind: row.component.kind,
      title: sanitizePlainText(row.component.title || row.question, 80),
      sourceId: source.id,
      ...(row.component.blockId ? { blockId: row.component.blockId } : {}),
      slots: { ...row.component.slots },
      ...(columns?.length ? { columns } : {}),
      ...(chart ? { chart } : {}),
      ...(onRowClick ? { onRowClick } : {}),
      trialState: row.source.trialState,
      ...(row.source.partialCoverage ? { partialCoverage: true } : {}),
      ...(row.notes[0] ? { note: sanitizePlainText(row.notes[0], LAYOUT_MANIFEST_LIMITS.noteText) } : {}),
    };
    componentByAlignment.set(row.id, comp);
  }

  // 按蓝图主题或建议分行骨架排布 12 列网格
  const themeByAlignment = new Map<string, ContentThemeGroup>();
  for (const theme of blueprint.themes) {
    for (const id of theme.alignmentIds) themeByAlignment.set(id, theme);
  }

  const rows: LayoutRowDecl[] = [];
  for (const suggested of blueprint.alignment.suggestedRows) {
    if (rows.length >= LAYOUT_MANIFEST_LIMITS.rows) break;
    const cells: LayoutCellDecl[] = [];
    for (const cell of suggested.cells) {
      const comp = componentByAlignment.get(cell.alignmentId);
      if (!comp) continue;
      const fallbackSpan = COMPONENT_LAYOUT_SPECS[comp.kind]?.defaultSpan ?? 12;
      const span = VALID_SPANS.has(cell.span) ? cell.span : fallbackSpan;
      cells.push({ span, component: comp });
    }
    if (!cells.length) continue;
    const firstAlignId = suggested.cells.find((c) => componentByAlignment.has(c.alignmentId))?.alignmentId;
    const theme = firstAlignId ? themeByAlignment.get(firstAlignId) : undefined;
    rows.push({
      id: `row_${rows.length + 1}`,
      ...(theme ? { themeId: theme.id, themeTitle: sanitizePlainText(theme.title, 40) } : {}),
      cells: cells.slice(0, LAYOUT_MANIFEST_LIMITS.cellsPerRow),
    });
  }

  // 若 suggestedRows 为空但已有映射组件，兜底按组件默认宽度逐行排布
  if (rows.length === 0 && componentByAlignment.size > 0) {
    for (const [alignId, comp] of componentByAlignment.entries()) {
      if (rows.length >= LAYOUT_MANIFEST_LIMITS.rows) break;
      const theme = themeByAlignment.get(alignId);
      rows.push({
        id: `row_${rows.length + 1}`,
        ...(theme ? { themeId: theme.id, themeTitle: sanitizePlainText(theme.title, 40) } : {}),
        cells: [{ span: COMPONENT_LAYOUT_SPECS[comp.kind]?.defaultSpan ?? 12, component: comp }],
      });
    }
  }

  return {
    version: 1,
    title,
    scopeHint,
    layoutMode: blueprint.layout.mode,
    presetId: blueprint.layout.presetId,
    ...(blueprint.layout.maxWidthPx ? { maxWidthPx: blueprint.layout.maxWidthPx } : {}),
    style: { ...blueprint.style },
    typography: { ...blueprint.typography },
    sources: [...sourceMap.values()],
    controls: [],
    rows,
    themes: blueprint.themes.map((t) => ({
      ...t,
      title: sanitizePlainText(t.title, 40),
      ...(t.note ? { note: sanitizePlainText(t.note, 80) } : {}),
    })),
    intents: [...declaredIntents],
    acceptsParams: [],
    refresh,
    tasteRuleIds: [...blueprint.taste.appliedRuleIds],
    warnings,
  };
}

/**
 * 确定性安全与结构校验（红线测试与服务端入口共用）：
 *  1. 结构上限、合法 ID 与字段字符集；
 *  2. 禁止 HTML 标签、脚本协议、外部 URL；
 *  3. 仅允许只读操作且必须存在于世界卡片（传入 worlds 时）；
 *  4. 仅允许已转正 verifiableInHost 的组件；
 *  5. 刷新档位与 12 列网格合法性；
 *  6. 跨桌面联动目标意图与参数字段合法性。
 */
export function validateLayoutManifest(
  manifest: DesktopLayoutManifest,
  worlds?: ReadonlyArray<DesktopWorldOption>,
): LayoutValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!manifest || manifest.version !== 1) {
    return { ok: false, errors: ['布局清单版本号必须是 1'], warnings };
  }

  const checkText = (label: string, value: string | undefined) => {
    if (!value) return;
    const issue = hasUnsafeText(value);
    if (issue) errors.push(`${label}${issue}`);
  };

  checkText('桌面标题', manifest.title);
  checkText('范围说明', manifest.scopeHint);

  if (!VALID_REFRESH.has(manifest.refresh)) {
    errors.push(`刷新档位「${String(manifest.refresh)}」不在允许范围内（manual / 30s / 60s / 300s）`);
  }

  if (manifest.sources.length > LAYOUT_MANIFEST_LIMITS.sources) {
    errors.push(`数据来源超过上限 ${LAYOUT_MANIFEST_LIMITS.sources}`);
  }
  if (manifest.controls.length > LAYOUT_MANIFEST_LIMITS.controls) {
    errors.push(`筛选控件超过上限 ${LAYOUT_MANIFEST_LIMITS.controls}`);
  }
  if (manifest.rows.length > LAYOUT_MANIFEST_LIMITS.rows) {
    errors.push(`布局行数超过上限 ${LAYOUT_MANIFEST_LIMITS.rows}`);
  }

  const intentSet = new Set<string>();
  for (const intent of manifest.intents) {
    if (!SAFE_INTENT_RE.test(intent)) errors.push(`联动意图名「${intent}」不符合字符集要求`);
    intentSet.add(intent);
  }

  const worldMap = worlds ? new Map(worlds.map((w) => [w.worldId, w])) : null;
  const sourceIds = new Set<string>();
  for (const src of manifest.sources) {
    if (!SAFE_ID_RE.test(src.id)) errors.push(`来源 ID「${src.id}」无效`);
    if (sourceIds.has(src.id)) errors.push(`来源 ID「${src.id}」重复`);
    sourceIds.add(src.id);
    if (!SAFE_ID_RE.test(src.binding)) errors.push(`绑定名「${src.binding}」无效`);
    if (!VALID_REFRESH.has(src.refresh)) errors.push(`来源「${src.id}」刷新档位无效`);
    checkText(`来源「${src.id}」名称`, src.label);
    if (src.path && !safeField(src.path)) errors.push(`来源「${src.id}」路径「${src.path}」无效`);
    for (const [k, v] of Object.entries(src.params ?? {})) {
      if (typeof v === 'string') checkText(`来源「${src.id}」参数 ${k}`, v);
    }

    if (worldMap) {
      const world = worldMap.get(src.worldId);
      if (!world) {
        errors.push(`来源「${src.id}」引用的世界「${src.worldId}」不存在或未启用`);
        continue;
      }
      const op = world.operations.find((o) => o.id === src.operationId);
      if (!op) {
        errors.push(`来源「${src.id}」引用的操作「${src.worldId}.${src.operationId}」不存在`);
        continue;
      }
      if (op.kind === 'write') {
        errors.push(`来源「${src.id}」禁止绑定写操作「${src.operationId}」`);
      }
      if (op.status !== 'enabled' || op.disabledByPolicy) {
        errors.push(`来源「${src.id}」操作「${src.operationId}」未启用或已被策略禁用`);
      }
    }
  }

  for (const ctrl of manifest.controls) {
    if (!SAFE_ID_RE.test(ctrl.id)) errors.push(`控件 ID「${ctrl.id}」无效`);
    if (!sourceIds.has(ctrl.sourceId)) errors.push(`控件「${ctrl.id}」引用了不存在的来源「${ctrl.sourceId}」`);
    checkText(`控件「${ctrl.id}」标签`, ctrl.label);
  }

  const seenCompIds = new Set<string>();
  for (const row of manifest.rows) {
    checkText(`行「${row.id}」主题名`, row.themeTitle);
    if (row.cells.length > LAYOUT_MANIFEST_LIMITS.cellsPerRow) {
      errors.push(`行「${row.id}」超过单行最大格数 ${LAYOUT_MANIFEST_LIMITS.cellsPerRow}`);
    }
    const spanSum = row.cells.reduce((acc, cell) => acc + cell.span, 0);
    if (spanSum > 12) errors.push(`行「${row.id}」列宽总和为 ${spanSum}，超过 12 列`);
    for (const cell of row.cells) {
      if (!VALID_SPANS.has(cell.span)) errors.push(`行「${row.id}」存在非法列宽 ${cell.span}`);
      const c = cell.component;
      if (!SAFE_ID_RE.test(c.id)) errors.push(`组件 ID「${c.id}」无效`);
      if (seenCompIds.has(c.id)) errors.push(`组件 ID「${c.id}」重复`);
      seenCompIds.add(c.id);
      if (!sourceIds.has(c.sourceId)) errors.push(`组件「${c.id}」引用了不存在的来源「${c.sourceId}」`);
      if (!VERIFIABLE_COMPONENT_MAP.get(c.kind)) {
        errors.push(`组件「${c.id}」类型「${c.kind}」尚未纳入宿主确定性核验`);
      }
      checkText(`组件「${c.id}」标题`, c.title);
      checkText(`组件「${c.id}」说明`, c.note);
      if (c.columns) {
        for (const col of c.columns) {
          if (!safeField(col.key)) errors.push(`组件「${c.id}」列名「${col.key}」无效`);
          checkText(`组件「${c.id}」列标题`, col.label);
        }
      }
      if (c.onRowClick) {
        if (!intentSet.has(c.onRowClick.intent)) {
          errors.push(`组件「${c.id}」联动目标意图「${c.onRowClick.intent}」未在清单 intents 中声明`);
        }
        for (const [param, field] of Object.entries(c.onRowClick.paramFieldMap)) {
          if (!safeField(param) || !safeField(field)) {
            errors.push(`组件「${c.id}」联动参数映射 ${param}=${field} 字符集无效`);
          }
        }
      }
    }
  }

  for (const theme of manifest.themes) {
    checkText(`主题「${theme.id}」标题`, theme.title);
    checkText(`主题「${theme.id}」说明`, theme.note);
  }

  if (manifest.rows.length === 0) {
    warnings.push('布局清单当前不包含可渲染的组件行');
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
  };
}

/**
 * 由声明式布局清单确定性推导 DesktopManifest（单一事实来源，杜绝布局与权限清单不一致）。
 */
export function deriveDesktopManifestFromLayout(
  layout: DesktopLayoutManifest,
  worlds?: ReadonlyArray<DesktopWorldOption>,
): DesktopManifest {
  const worldMap = worlds ? new Map(worlds.map((w) => [w.worldId, w])) : null;
  const worldIds = [...new Set(layout.sources.map((s) => s.worldId))];
  const sourceById = new Map(layout.sources.map((s) => [s.id, s]));

  const operations: DesktopOperationBinding[] = layout.sources.map((src) => {
    const world = worldMap?.get(src.worldId);
    const op = world?.operations.find((o) => o.id === src.operationId);
    const mode: DesktopOperationBinding['mode'] =
      op?.kind === 'observe' ? (op.mode === 'get' ? 'observe_get' : 'observe_list') : 'query';
    return {
      id: src.binding,
      worldId: src.worldId,
      operationId: src.operationId,
      label: sanitizePlainText(op?.label || src.label, 80),
      mode,
      ...(op?.objectType ? { objectType: op.objectType } : {}),
      ...(op?.parameters?.length ? { parameterNames: op.parameters.map((p) => p.name) } : {}),
      access: 'read',
    };
  });

  const blocks: DesktopRequiredBlock[] = [];
  for (const row of layout.rows) {
    for (const cell of row.cells) {
      const c = cell.component;
      const src = sourceById.get(c.sourceId);
      if (!src) continue;
      const blockId = safeId(c.blockId || c.id, `blk_${blocks.length + 1}`).replace(/[:-]/g, '_');
      blocks.push({
        id: blockId,
        label: c.title,
        worldId: src.worldId,
        operationId: src.operationId,
        type: c.kind === 'kpi_stat' ? 'number' : 'list',
        path: src.path || 'data.items',
        ...(c.columns?.length ? { columns: c.columns } : {}),
        ...(c.chart ? { chart: c.chart } : {}),
      });
    }
  }

  const refreshIntervalSec = LAYOUT_REFRESH_SECONDS[layout.refresh];
  return {
    worldIds,
    operations,
    intents: [...layout.intents],
    acceptsParams: [...layout.acceptsParams],
    ...(refreshIntervalSec ? { refreshIntervalSec } : {}),
    blocks,
  };
}

function inferComponentKindFromBlock(block: DesktopRequiredBlock): MappedComponentKind {
  if (block.chart?.kind && VERIFIABLE_CHART_KINDS.has(block.chart.kind)) {
    return block.chart.kind;
  }
  if (block.type === 'number') return 'kpi_stat';
  if (block.columns?.length) return 'table';
  return block.type === 'list' ? 'table' : 'kpi_stat';
}

function buildSlotsFromBlock(block: DesktopRequiredBlock): Record<string, string | string[]> {
  if (block.chart) {
    const c = block.chart;
    const out: Record<string, string | string[]> = {};
    if ('label' in c && typeof c.label === 'string') out.label = c.label;
    if ('value' in c && typeof c.value === 'string') out.value = c.value;
    if ('state' in c && typeof c.state === 'string') out.state = c.state;
    if ('start' in c && typeof c.start === 'string') out.start = c.start;
    if ('end' in c && typeof c.end === 'string') out.end = c.end;
    if ('x' in c && typeof c.x === 'string') out.x = c.x;
    if ('y' in c && typeof c.y === 'string') out.y = c.y;
    if ('process' in c && typeof c.process === 'string') out.process = c.process;
    if ('wait' in c && typeof c.wait === 'string') out.wait = c.wait;
    if ('series' in c && Array.isArray(c.series)) out.series = c.series.map((s) => s.key);
    return out;
  }
  if (block.columns?.length) return { columns: block.columns.map((c) => c.key) };
  return {};
}

function refreshTierFromSeconds(sec?: number): LayoutRefreshTier {
  if (!sec || sec <= 0) return 'manual';
  if (sec <= 30) return '30s';
  if (sec <= 60) return '60s';
  return '300s';
}

/**
 * 将已有 DesktopManifest（激活桌面、归档版本、直连启动桌面或预览候选）确定性转换为声明式布局清单，
 * 让宿主 React 渲染器直接接管渲染，彻底脱离旧版 HTML/iframe 运行时。
 */
export function deriveLayoutManifestFromDesktopManifest(
  manifest: DesktopManifest,
  meta?: {
    title?: string;
    scopeHint?: string;
    style?: Partial<DesktopLayoutManifest['style']>;
    typography?: Partial<DesktopLayoutManifest['typography']>;
    presetId?: LayoutPresetId;
    layoutMode?: LayoutStrategyMode;
    tasteRuleIds?: string[];
  },
): DesktopLayoutManifest {
  const refresh = refreshTierFromSeconds(manifest.refreshIntervalSec);
  const title = sanitizePlainText(meta?.title || '运营工作桌面', 80) || '运营工作桌面';
  const scopeHint = sanitizePlainText(meta?.scopeHint || '', 120);
  const warnings: string[] = [];

  const sourceMap = new Map<string, LayoutSourceDecl>();
  const opByKey = new Map<string, DesktopOperationBinding>();
  for (const op of manifest.operations) {
    if (op.access !== 'read' || op.mode === 'write' || op.mode === 'subscribe') continue;
    const key = `${op.worldId}::${op.operationId}`;
    opByKey.set(key, op);
  }

  const ensureSource = (worldId: string, operationId: string, label: string, path: string, args?: Record<string, string | number | boolean | string[]>): LayoutSourceDecl => {
    const sortedArgs = args
      ? Object.fromEntries(Object.keys(args).sort().map((k) => [k, args[k]]))
      : undefined;
    const key = `${worldId}::${operationId}::${JSON.stringify(sortedArgs ?? {})}`;
    const existing = sourceMap.get(key);
    if (existing) return existing;
    const idx = sourceMap.size + 1;
    const op = opByKey.get(`${worldId}::${operationId}`);
    const binding = safeId(op?.id || operationId, `src_${idx}`);
    const src: LayoutSourceDecl = {
      id: `src_${idx}`,
      binding,
      worldId,
      operationId,
      label: sanitizePlainText(op?.label || label || operationId, 60),
      path: path || 'data.items',
      params: sortedArgs ? { ...sortedArgs } : {},
      refresh,
    };
    sourceMap.set(key, src);
    return src;
  };

  const rows: LayoutRowDecl[] = [];
  const blocks = manifest.blocks ?? [];
  for (const block of blocks) {
    if (rows.length >= LAYOUT_MANIFEST_LIMITS.rows) break;
    const op = opByKey.get(`${block.worldId}::${block.operationId}`);
    const effectiveArgs = block.arguments ?? op?.confirmedArguments;
    const sortedArgs = effectiveArgs
      ? Object.fromEntries(Object.keys(effectiveArgs).sort().map((k) => [k, effectiveArgs[k]]))
      : undefined;
    const srcKey = `${block.worldId}::${block.operationId}::${JSON.stringify(sortedArgs ?? {})}`;
    if (sourceMap.size >= LAYOUT_MANIFEST_LIMITS.sources && !sourceMap.has(srcKey)) {
      warnings.push(`数据来源已达上限（${LAYOUT_MANIFEST_LIMITS.sources} 个），跳过「${sanitizePlainText(block.label, 40)}」`);
      continue;
    }
    const src = ensureSource(
      block.worldId,
      block.operationId,
      block.label,
      block.path,
      effectiveArgs,
    );
    const kind = inferComponentKindFromBlock(block);
    // 图和明细都要显示时占满整行，否则明细放不下
    const span = block.chart && block.columns?.length ? 12 : COMPONENT_LAYOUT_SPECS[kind]?.defaultSpan ?? 12;
    const comp: LayoutComponentDecl = {
      id: safeId(block.id, `cmp_${rows.length + 1}`),
      kind,
      title: sanitizePlainText(block.label || block.id, 80),
      sourceId: src.id,
      blockId: block.id,
      block,
      slots: buildSlotsFromBlock(block),
      ...(block.columns?.length ? { columns: block.columns } : {}),
      ...(block.chart && VERIFIABLE_CHART_KINDS.has(block.chart.kind) ? { chart: block.chart } : {}),
      trialState: 'untested',
    };
    rows.push({
      id: `row_${rows.length + 1}`,
      cells: [{ span, component: comp }],
    });
  }

  // 若无显式 blocks（如直连 World 启动桌面），为只读操作生成默认只读表格卡片，零占位数据
  if (rows.length === 0) {
    const readOps = manifest.operations.filter((op) => op.access === 'read' && op.mode !== 'write' && op.mode !== 'subscribe');
    for (const op of readOps.slice(0, LAYOUT_MANIFEST_LIMITS.sources)) {
      const src = ensureSource(op.worldId, op.operationId, op.label, 'data.items', op.confirmedArguments);
      const comp: LayoutComponentDecl = {
        id: safeId(op.id, `cmp_${rows.length + 1}`),
        kind: 'table',
        title: sanitizePlainText(op.label || op.operationId, 80),
        sourceId: src.id,
        slots: {},
        trialState: 'untested',
        note: '直连只读视图（宿主 React 渲染）',
      };
      rows.push({
        id: `row_${rows.length + 1}`,
        cells: [{ span: 12, component: comp }],
      });
    }
  }

  return {
    version: 1,
    title,
    scopeHint,
    layoutMode: meta?.layoutMode ?? 'preset',
    presetId: meta?.presetId ?? 'kpi_command',
    style: {
      preset: meta?.style?.preset ?? 'clean_workbench',
      accent: meta?.style?.accent ?? 'cobalt',
      inlineDataBars: meta?.style?.inlineDataBars ?? true,
      showSparklines: meta?.style?.showSparklines ?? true,
    },
    typography: {
      scale: meta?.typography?.scale ?? 'standard',
      density: meta?.typography?.density ?? 'comfortable',
      tabularNums: true,
    },
    sources: [...sourceMap.values()],
    controls: [],
    rows,
    themes: [],
    intents: manifest.intents.filter((x) => SAFE_INTENT_RE.test(x)).slice(0, LAYOUT_MANIFEST_LIMITS.intents),
    acceptsParams: [...manifest.acceptsParams],
    refresh,
    tasteRuleIds: meta?.tasteRuleIds ? [...meta.tasteRuleIds] : [],
    warnings,
  };
}

