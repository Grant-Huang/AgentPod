/**
 * A2UI 统一视觉令牌（前后端/沙箱/React 渲染器共享，纯数据无 DOM / Node 依赖）。
 *
 * 设计原则：
 *  1. 分类色板（A2UI_SERIES_COLORS）与语义状态色（A2UI_STATUS_COLORS）分离，
 *     兼顾色觉无障碍与白底 WCAG AA 对比度。
 *  2. 字体栈与字号阶梯与 index.css / desktopBlueprint.ts 单源对齐：
 *     Plus Jakarta Sans（标题）、DM Sans（正文与坐标轴）统一追加中文字体回退栈，JetBrains Mono（等宽数字与指标）。
 *  3. React 渲染器（A2UISurfaceRenderer.tsx）与 G-UI 沙箱运行态（desktopWidgetRuntime.ts）
 *     共用同一套色板、字号、边框与阴影令牌，保证两套渲染链路风格一致。
 */
import {
  DENSITY_TOKENS,
  RECOMMENDED_FONT_STACK,
  TYPOGRAPHY_SCALES,
  type DensityMode,
  type TypographyScalePreset,
} from './desktopBlueprint.ts';

export const A2UI_SERIES_COLORS = [
  '#1D4ED8', // Deep Cobalt（主系列，白底对比度 6.7:1）
  '#0F766E', // Deep Teal（与主蓝强色相区分，5.4:1）
  '#D97706', // Warm Amber-Ochre（冷暖对照）
  '#4F46E5', // Indigo（高辨识度冷紫）
  '#0284C7', // Ocean Sky（次级浅冷色）
  '#7C3AED', // Muted Violet
  '#BE123C', // Deep Rose（与告警红 #DC2626 区分）
  '#475569', // Slate Steel（中性基线 / 其他）
] as const;

export const A2UI_STATUS_COLORS = {
  positive: {
    mark: '#16A34A',
    text: '#15803D',
    soft: '#F0FDF4',
    border: '#BBF7D0',
  },
  warning: {
    mark: '#D97706',
    text: '#B45309',
    soft: '#FFFBEB',
    border: '#FDE68A',
  },
  danger: {
    mark: '#DC2626',
    text: '#B91C1C',
    soft: '#FEF2F2',
    border: '#FECACA',
  },
  info: {
    mark: '#1D4ED8',
    text: '#1E40AF',
    soft: '#EFF6FF',
    border: '#BFDBFE',
  },
  neutral: {
    mark: '#64748B',
    text: '#475569',
    soft: '#F8FAFC',
    border: '#E2E8F0',
  },
} as const;

export const A2UI_INK = {
  primary: '#0F172A',
  secondary: '#334155',
  axis: '#475569',
  muted: '#64748B',
} as const;

export const A2UI_SURFACE = {
  card: '#FFFFFF',
  subtle: '#F8FAFC',
  divider: '#F1F5F9',
  grid: '#E2E8F0',
  axisLine: '#CBD5E1',
  areaHighlight: '#EFF6FF',
} as const;

export const A2UI_FONTS = {
  display: `"Plus Jakarta Sans", ${RECOMMENDED_FONT_STACK}`,
  sans: `"DM Sans", ${RECOMMENDED_FONT_STACK}`,
  mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
} as const;

export const A2UI_TYPOGRAPHY_SCALES = TYPOGRAPHY_SCALES;
export const A2UI_DENSITY_TOKENS = DENSITY_TOKENS;

export function a2uiTypeScale(scale: TypographyScalePreset = 'standard') {
  return TYPOGRAPHY_SCALES[scale];
}

export function a2uiDensityTokens(density: DensityMode = 'comfortable') {
  return DENSITY_TOKENS[density];
}

export const A2UI_TOOLTIP_STYLE = {
  backgroundColor: A2UI_SURFACE.card,
  border: `1px solid ${A2UI_SURFACE.grid}`,
  borderRadius: '8px',
  boxShadow: '0 8px 20px -4px rgba(15, 23, 42, 0.08)',
  padding: '8px 12px',
  fontSize: '12px',
  color: A2UI_INK.primary,
  fontFamily: A2UI_FONTS.sans,
} as const;

export const A2UI_TOOLTIP_LABEL_STYLE = {
  color: A2UI_INK.primary,
  fontWeight: 600,
  fontSize: '12px',
  marginBottom: '4px',
  fontFamily: A2UI_FONTS.display,
} as const;

export const A2UI_TOOLTIP_ITEM_STYLE = {
  color: A2UI_INK.secondary,
  fontSize: '11.5px',
  fontFamily: A2UI_FONTS.mono,
  padding: '1px 0',
} as const;

export const A2UI_LEGEND_STYLE = {
  fontSize: '11px',
  color: A2UI_INK.secondary,
  paddingTop: '8px',
  fontFamily: A2UI_FONTS.sans,
} as const;

export const A2UI_AXIS_TICK = {
  fontSize: 11,
  fill: A2UI_INK.axis,
  fontFamily: A2UI_FONTS.sans,
} as const;

export const A2UI_MONO_AXIS_TICK = {
  fontSize: 11,
  fill: A2UI_INK.axis,
  fontFamily: A2UI_FONTS.mono,
} as const;

export const A2UI_GRID_PROPS = {
  strokeDasharray: '3 3',
  stroke: A2UI_SURFACE.grid,
  vertical: false,
} as const;

export const A2UI_AXIS_LINE = {
  stroke: A2UI_SURFACE.axisLine,
} as const;

export function a2uiRefLabel(
  value: string,
  color: string,
  position: 'insideTopRight' | 'insideTopLeft' | 'insideBottomRight' | 'top' = 'insideTopRight'
) {
  return {
    value,
    position,
    fill: color,
    fontSize: 11,
    fontFamily: A2UI_FONTS.mono,
    fontWeight: 500,
  } as const;
}

export function a2uiRightAxisTick(color: string) {
  return {
    fontSize: 11,
    fill: color,
    fontFamily: A2UI_FONTS.mono,
  } as const;
}
