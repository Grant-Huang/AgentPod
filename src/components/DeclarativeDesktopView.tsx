/**
 * 单一宿主 React 声明式桌面渲染器（P3）。
 *
 * 硬边界（docs/DESKTOP_LAYOUT_SPEC.md × docs/DESKTOP_DATA_GOAL_COMPONENT_SPEC.md）：
 *  - 零 iframe、零 dangerouslySetInnerHTML、零脚本注入、零外部 URL；
 *  - 所有文本（标题、说明、列标签、单元格）一律作为 React 纯文本节点渲染；
 *  - 图表几何与统计全部复用 desktopBlockEngine（desktopBlockCore.js），不二次计算；
 *  - 无实测数据时只显示诚实的「待读取 / 未验证 / 缺字段」状态，绝不伪造占位数字；
 *  - 基于容器宽度（ResizeObserver）执行 12 列响应式退化，零 pill 静态元信息。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  desktopBlockEngine,
  type DesktopBlockResult,
  type DesktopChartModel,
  type DesktopRequiredBlock,
} from '../shared/desktopBlocks';
import {
  DENSITY_TOKENS,
  TYPOGRAPHY_SCALES,
  type AccentPaletteId,
} from '../shared/desktopBlueprint';
import {
  validateLayoutManifest,
  type DesktopLayoutManifest,
  type LayoutComponentDecl,
  type LayoutSourceDecl,
} from '../shared/desktopLayoutManifest';

export interface DeclarativeSourcePayload {
  ok: boolean;
  data?: unknown;
  objects?: unknown[];
  time_context?: { business_as_of?: string; captured_at?: string; kind?: string; time_base?: string };
  truncated?: boolean;
  pageLimit?: number;
  error?: string;
}

export interface DeclarativeDesktopViewProps {
  layout: DesktopLayoutManifest;
  /** 拆分区块已由服务端按原路径计算，按区块 ID 直接展示。 */
  blockResults?: Record<string, DesktopBlockResult>;
  /** 可选实时回包（按 LayoutSourceDecl.id 索引）；缺省时诚实显示待读取状态 */
  sourcePayloads?: Record<string, DeclarativeSourcePayload>;
  /** 点击声明了 onRowClick 的表格行时触发，仅传声明过的 intent 与字段值 */
  onNavigate?: (intent: string, params: Record<string, string>) => void;
}

const ACCENT_HEX: Record<AccentPaletteId, string> = {
  cobalt: '#2563EB',
  teal: '#0F766E',
  indigo: '#4F46E5',
  slate: '#334155',
};

const STATE_TEXT: Record<string, string> = {
  ok: '已核验',
  empty: '无记录',
  missing_path: '路径缺失',
  type_error: '类型不符',
  all_null: '全为空值',
  zero_denominator: '分母为 0',
  metadata_only: '仅元数据',
  no_column: '列不存在',
  untested: '待实测读取',
};

export function DeclarativeDesktopView({
  layout,
  blockResults,
  sourcePayloads,
  onNavigate,
}: DeclarativeDesktopViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(1120);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setContainerWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const validation = useMemo(() => validateLayoutManifest(layout), [layout]);
  const sourceById = useMemo(
    () => new Map(layout.sources.map((s) => [s.id, s])),
    [layout.sources],
  );

  const accent = ACCENT_HEX[layout.style.accent] ?? ACCENT_HEX.cobalt;
  const scale = TYPOGRAPHY_SCALES[layout.typography.scale] ?? TYPOGRAPHY_SCALES.standard;
  const density = DENSITY_TOKENS[layout.typography.density] ?? DENSITY_TOKENS.comfortable;

  const isWide = containerWidth >= 1024;
  const isMedium = containerWidth >= 680 && containerWidth < 1024;

  const colSpanClass = (span: number): string => {
    if (!isWide && !isMedium) return 'col-span-12';
    if (isMedium) return span >= 8 ? 'col-span-12' : 'col-span-6';
    if (span === 3) return 'col-span-3';
    if (span === 4) return 'col-span-4';
    if (span === 6) return 'col-span-6';
    if (span === 8) return 'col-span-8';
    return 'col-span-12';
  };

  if (!validation.ok) {
    return (
      <div
        role="alert"
        className="rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-900 space-y-1.5"
      >
        <div className="font-semibold">声明式布局校验未通过，宿主已拒绝渲染</div>
        <ul className="list-disc pl-4 space-y-0.5">
          {validation.errors.map((err, i) => (
            <li key={i}>{err}</li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      data-ap-declarative="true"
      data-ap-scale={layout.typography.scale}
      data-ap-density={layout.typography.density}
      className="w-full min-h-full bg-slate-50/60 text-slate-900"
      style={{
        padding: `${density.gapPx + 4}px`,
        maxWidth: layout.maxWidthPx ? `${layout.maxWidthPx}px` : undefined,
        margin: layout.maxWidthPx ? '0 auto' : undefined,
      }}
    >
      {/* 顶部标题与诚实性元信息（零 pill） */}
      <header className="pb-3 mb-3 border-b border-slate-200 flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <h2
            className="font-semibold tracking-tight text-slate-900 truncate"
            style={{ fontSize: `${scale.pageTitle}px` }}
          >
            {layout.title}
          </h2>
          {layout.scopeHint && (
            <p className="text-slate-500 mt-0.5" style={{ fontSize: `${scale.meta}px` }}>
              {layout.scopeHint}
            </p>
          )}
        </div>
        <div
          className="flex flex-wrap items-center gap-2 text-slate-500 tabular-nums whitespace-nowrap"
          style={{ fontSize: `${scale.meta}px` }}
        >
          <span>{layout.sources.length} 个只读来源</span>
          <span aria-hidden="true">·</span>
          <span>刷新 {layout.refresh === 'manual' ? '手动' : layout.refresh}</span>
          <span aria-hidden="true">·</span>
          <span>{layout.tasteRuleIds.length} 条 Taste 约束</span>
        </div>
      </header>

      {layout.rows.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white px-4 py-10 text-center space-y-1">
          <div className="font-medium text-slate-700" style={{ fontSize: `${scale.cardTitle}px` }}>
            尚无可渲染的声明式组件
          </div>
          <p className="text-slate-500" style={{ fontSize: `${scale.meta}px` }}>
            请在左侧对话或上方蓝图条中完成数据源绑定与组件映射，再由宿主确定性渲染。
          </p>
        </div>
      ) : (
        <div className="flex flex-col" style={{ gap: `${density.gapPx}px` }}>
          {layout.rows.map((row) => (
            <section key={row.id} className="space-y-1.5">
              {row.themeTitle && (
                <h3
                  className="font-medium text-slate-600"
                  style={{ fontSize: `${scale.meta}px` }}
                >
                  {row.themeTitle}
                </h3>
              )}
              <div className="grid grid-cols-12" style={{ gap: `${density.gapPx}px` }}>
                {row.cells.map((cell) => {
                  const src = sourceById.get(cell.component.sourceId);
                  const payload = sourcePayloads?.[cell.component.sourceId];
                  return (
                    <div
                      key={cell.component.id}
                      className={`${colSpanClass(cell.span)} min-w-0`}
                    >
                      <ComponentCard
                        component={cell.component}
                        source={src}
                        payload={payload}
                        blockResult={cell.component.blockId ? blockResults?.[cell.component.blockId] : undefined}
                        accent={accent}
                        inlineDataBars={layout.style.inlineDataBars}
                        scale={scale}
                        density={density}
                        onNavigate={onNavigate}
                      />
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {layout.warnings.length > 0 && (
        <footer
          className="mt-4 pt-2 border-t border-slate-200 text-amber-800 space-y-0.5"
          style={{ fontSize: `${scale.meta}px` }}
        >
          {layout.warnings.map((w, i) => (
            <div key={i}>提示：{w}</div>
          ))}
        </footer>
      )}
    </div>
  );
}

interface ComponentCardProps {
  component: LayoutComponentDecl;
  source?: LayoutSourceDecl;
  payload?: DeclarativeSourcePayload;
  blockResult?: DesktopBlockResult;
  accent: string;
  inlineDataBars: boolean;
  scale: (typeof TYPOGRAPHY_SCALES)['standard'];
  density: (typeof DENSITY_TOKENS)['comfortable'];
  onNavigate?: (intent: string, params: Record<string, string>) => void;
}

function ComponentCard({
  component,
  source,
  payload,
  blockResult,
  accent,
  inlineDataBars,
  scale,
  density,
  onNavigate,
}: ComponentCardProps) {
  const evaluation = useMemo<DesktopBlockResult | null>(() => {
    if (blockResult) return blockResult;
    if (!source || !payload || !payload.ok) return null;
    const block: DesktopRequiredBlock = component.block ?? {
      id: component.blockId || component.id,
      label: component.title,
      worldId: source.worldId,
      operationId: source.operationId,
      type: component.kind === 'kpi_stat' ? 'number' : 'list',
      path: source.path || 'data.items',
      ...(component.columns?.length ? { columns: component.columns } : {}),
      ...(component.chart ? { chart: component.chart } : {}),
    };
    return desktopBlockEngine.evaluateBlock(block, desktopBlockEngine.buildRoot(payload));
  }, [component, source, payload, blockResult]);

  const effectiveState = payload && !payload.ok
    ? 'read_error'
    : evaluation
      ? evaluation.state
      : (component.trialState ?? 'untested');

  const isErrorState =
    effectiveState === 'read_error' ||
    effectiveState === 'missing_path' ||
    effectiveState === 'type_error' ||
    effectiveState === 'no_column' ||
    effectiveState === 'zero_denominator';

  const observedAt = payload?.time_context?.business_as_of || payload?.time_context?.captured_at;

  return (
    <article
      className={`h-full rounded-lg border bg-white flex flex-col justify-between ${
        isErrorState ? 'border-red-200' : 'border-slate-200'
      }`}
      style={{ padding: `${density.cardPaddingY}px ${density.cardPaddingX}px` }}
    >
      <div className="flex items-baseline justify-between gap-2 mb-2 min-w-0">
        <h4
          className="font-semibold text-slate-900 truncate"
          style={{ fontSize: `${scale.cardTitle}px` }}
        >
          {component.title}
        </h4>
        <span
          className={`shrink-0 whitespace-nowrap font-medium ${
            effectiveState === 'ok'
              ? 'text-emerald-700'
              : isErrorState
                ? 'text-red-700'
                : 'text-amber-700'
          }`}
          style={{ fontSize: `${scale.meta}px` }}
        >
          {effectiveState === 'read_error' ? '读取失败' : (STATE_TEXT[effectiveState] ?? effectiveState)}
        </span>
      </div>

      <div className="flex-1 min-w-0">
        {payload && !payload.ok ? (
          <p className="text-red-700" style={{ fontSize: `${scale.body}px` }}>
            {payload.error || '来源暂时不可用，未显示占位数据。'}
          </p>
        ) : evaluation && !evaluation.ok ? (
          <p className="text-red-700" style={{ fontSize: `${scale.body}px` }}>
            {evaluation.reason || STATE_TEXT[evaluation.state] || '数据校验未通过'}
          </p>
        ) : evaluation?.ok ? (
          <LiveContent
            component={component}
            result={evaluation}
            accent={accent}
            inlineDataBars={inlineDataBars}
            scale={scale}
            density={density}
            onNavigate={onNavigate}
          />
        ) : (
          <div className="text-slate-500 space-y-1 py-2" style={{ fontSize: `${scale.body}px` }}>
            <div>
              已绑定组件：<span className="text-slate-800 font-medium">{component.kind}</span>
              {source ? (
                <>
                  <span className="mx-1.5 text-slate-300" aria-hidden="true">·</span>
                  <span className="font-mono text-slate-700">{source.path}</span>
                </>
              ) : null}
            </div>
            {component.note && (
              <div className="text-slate-500" style={{ fontSize: `${scale.meta}px` }}>
                {component.note}
              </div>
            )}
          </div>
        )}
      </div>

      <footer
        className="mt-2 pt-1.5 border-t border-slate-100 text-slate-400 flex flex-wrap items-center gap-1.5 tabular-nums"
        style={{ fontSize: `${scale.meta}px` }}
      >
        {source && (
          <span className="font-mono truncate">
            {source.worldId}.{source.operationId}
          </span>
        )}
        {observedAt && (
          <>
            <span aria-hidden="true">·</span>
            <span>{observedAt}</span>
          </>
        )}
        {(component.partialCoverage || evaluation?.coverage) && (
          <>
            <span aria-hidden="true">·</span>
            <span className="text-amber-700">{evaluation?.coverage || '仅部分数据'}</span>
          </>
        )}
      </footer>
    </article>
  );
}

function LiveContent({
  component,
  result,
  accent,
  inlineDataBars,
  scale,
  density,
  onNavigate,
}: {
  component: LayoutComponentDecl;
  result: DesktopBlockResult;
  accent: string;
  inlineDataBars: boolean;
  scale: (typeof TYPOGRAPHY_SCALES)['standard'];
  density: (typeof DENSITY_TOKENS)['comfortable'];
  onNavigate?: (intent: string, params: Record<string, string>) => void;
}) {
  // 统计值、图、明细可以同时声明，声明了的都要显示
  const stat = component.kind === 'kpi_stat' || (component.kind === 'metric_grid' && !result.shown) || Boolean(component.block?.derived);
  const parts = [
    stat && (
      <div key="stat" className="py-1">
        <div
          className="font-semibold text-slate-900 tabular-nums"
          style={{ fontSize: `${scale.kpiValue}px`, lineHeight: 1.15 }}
        >
          {result.visible[0] ?? '—'}
        </div>
        {result.caption && (
          <div className="text-slate-500 mt-1" style={{ fontSize: `${scale.meta}px` }}>
            {result.caption}
          </div>
        )}
      </div>
    ),
    result.chart && <DeclarativeChartSvg key="chart" model={result.chart} accent={accent} scale={scale} />,
    renderTable(),
  ].filter(Boolean);
  if (parts.length === 1) return parts[0];
  if (parts.length) return <div className="space-y-3">{parts}</div>;

  return (
    <div className="text-slate-700 tabular-nums" style={{ fontSize: `${scale.body}px` }}>
      {result.visible.join(' · ') || '—'}
    </div>
  );

  function renderTable() {
    if (!result.shown || !result.columns) return null;
    const maxByCol = new Map<string, number>();
    if (inlineDataBars) {
      for (const col of result.columns) {
        let max = 0;
        for (const row of result.shown) {
          const val = row[col.key];
          if (typeof val === 'number' && Number.isFinite(val) && val > max) max = val;
        }
        if (max > 0) maxByCol.set(col.key, max);
      }
    }
    const nav = component.onRowClick;
    return (
      <div key="table">
        {/* 行数多时在卡片内滚动，不截掉后面的行 */}
        <div className="overflow-auto max-h-[28rem]">
        <table className="w-full border-collapse" style={{ fontSize: `${scale.body}px` }}>
          <thead>
            <tr className="border-b border-slate-200 text-slate-500">
              {result.columns.map((col) => {
                const isNumCol = maxByCol.has(col.key);
                return (
                  <th
                    key={col.key}
                    className={`font-medium px-2 whitespace-nowrap ${isNumCol ? 'text-right' : 'text-left'}`}
                    style={{ paddingTop: `${density.tableRowPaddingY}px`, paddingBottom: `${density.tableRowPaddingY}px` }}
                  >
                    {col.label}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {result.shown.map((row, idx) => (
              <tr
                key={idx}
                className={`border-b border-slate-100 last:border-b-0 ${
                  nav && onNavigate ? 'cursor-pointer hover:bg-slate-50' : ''
                }`}
                onClick={() => {
                  if (!nav || !onNavigate) return;
                  const params: Record<string, string> = {};
                  for (const [param, field] of Object.entries(nav.paramFieldMap)) {
                    const v = row[field];
                    if (v !== null && v !== undefined) params[param] = String(v);
                  }
                  onNavigate(nav.intent, params);
                }}
              >
                {result.columns!.map((col) => {
                  const val = row[col.key];
                  const max = maxByCol.get(col.key);
                  const isNum = typeof val === 'number' && Number.isFinite(val);
                  return (
                    <td
                      key={col.key}
                      className={`px-2 ${isNum ? 'text-right tabular-nums text-slate-900' : 'text-slate-700'}`}
                      style={{ paddingTop: `${density.tableRowPaddingY}px`, paddingBottom: `${density.tableRowPaddingY}px` }}
                    >
                      {isNum && max ? (
                        <div className="flex items-center justify-end gap-2">
                          <span className="h-1.5 w-14 rounded-sm bg-slate-100 overflow-hidden shrink-0">
                            <span
                              className="block h-full rounded-sm"
                              style={{
                                width: `${Math.max(4, Math.min(100, (val / max) * 100))}%`,
                                backgroundColor: accent,
                              }}
                            />
                          </span>
                          <span>{String(val)}</span>
                        </div>
                      ) : (
                        val === null || val === undefined ? '—' : String(val)
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        {(result.rows ?? 0) > result.shown.length && (
          <div className="text-slate-500 mt-1" style={{ fontSize: `${scale.meta}px` }}>
            {`先列 ${result.shown.length} 行，共 ${result.rows} 行`}
          </div>
        )}
      </div>
    );
  }
}

/** 宿主纯声明式 SVG 图表渲染（覆盖 9 类 verifiableInHost 图型） */
function DeclarativeChartSvg({
  model,
  accent,
  scale,
}: {
  model: DesktopChartModel;
  accent: string;
  scale: (typeof TYPOGRAPHY_SCALES)['standard'];
}) {
  const W = 520;
  const H = 176;
  const RED = '#DC2626';

  const summary = typeof model.summary === 'string'
    ? model.summary
    : Array.isArray(model.summary)
      ? model.summary.join(' · ')
      : typeof model.total === 'string'
        ? model.total
        : '';

  const notes: string[] = Array.isArray(model.notes) ? model.notes : [];

  return (
    <div className="space-y-1.5">
      {summary && (
        <div className="font-medium text-slate-800 tabular-nums" style={{ fontSize: `${scale.axis}px` }}>
          {summary}
        </div>
      )}

      {model.kind === 'pareto' && Array.isArray(model.items) && (
        <div className="space-y-1.5" style={{ fontSize: `${scale.axis}px` }}>
          {model.items.map((item: { label: string; h: number; text: string; cumText: string }, i: number) => (
            <div key={i} className="grid grid-cols-[minmax(72px,1fr)_2fr_auto] items-center gap-2">
              <span className="truncate text-slate-700">{item.label}</span>
              <span className="flex items-center gap-1.5 min-w-0">
                <span className="h-3 rounded-xs shrink-0" style={{ width: `${Math.max(3, item.h * 70)}%`, backgroundColor: accent }} />
                <span className="tabular-nums text-slate-600 whitespace-nowrap">{item.text}</span>
              </span>
              <span className="tabular-nums text-slate-500 whitespace-nowrap">{item.cumText}</span>
            </div>
          ))}
        </div>
      )}

      {model.kind === 'andon' && Array.isArray(model.tiles) && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5" style={{ fontSize: `${scale.axis}px` }}>
          {model.tiles.map((t: { label: string; text: string; alert?: boolean; state: string | null }, i: number) => (
            <div
              key={i}
              className={`rounded-md border px-2 py-1.5 ${
                t.alert
                  ? 'border-red-200 bg-red-50 text-red-900'
                  : t.state === null
                    ? 'border-slate-200 bg-slate-100 text-slate-600'
                    : 'border-slate-200 bg-slate-50 text-slate-800'
              }`}
            >
              <div className="font-semibold truncate">{t.label}</div>
              <div className="truncate opacity-85">{t.text}</div>
            </div>
          ))}
        </div>
      )}

      {model.kind === 'spc_control' && Array.isArray(model.points) && (
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="SPC 控制图">
          <line x1={42} y1={12 + (1 - model.uclY) * 134} x2={W - 10} y2={12 + (1 - model.uclY) * 134} stroke={RED} strokeDasharray="4 3" />
          <line x1={42} y1={12 + (1 - model.lclY) * 134} x2={W - 10} y2={12 + (1 - model.lclY) * 134} stroke={RED} strokeDasharray="4 3" />
          <line x1={42} y1={12 + (1 - model.meanY) * 134} x2={W - 10} y2={12 + (1 - model.meanY) * 134} stroke="#64748b" strokeDasharray="2 2" />
          <path
            d={model.points
              .map((p: { x: number; y: number }, i: number) => `${i ? 'L' : 'M'}${(42 + p.x * (W - 52)).toFixed(1)} ${(12 + (1 - p.y) * 134).toFixed(1)}`)
              .join(' ')}
            fill="none"
            stroke={accent}
            strokeWidth={1.8}
          />
          {model.points.map((p: { x: number; y: number; text: string; outOfControl?: boolean; outOfSpec?: boolean }, i: number) => (
            <circle
              key={i}
              cx={42 + p.x * (W - 52)}
              cy={12 + (1 - p.y) * 134}
              r={p.outOfControl || p.outOfSpec ? 4 : 2.8}
              fill={p.outOfControl || p.outOfSpec ? RED : accent}
              stroke="#fff"
            >
              <title>{p.text}</title>
            </circle>
          ))}
          <text x={36} y={16} textAnchor="end" fontSize={10} fill="#64748b">{model.range?.[1]}</text>
          <text x={36} y={148} textAnchor="end" fontSize={10} fill="#64748b">{model.range?.[0]}</text>
          <text x={42} y={166} fontSize={10} fill="#64748b">{model.axis?.[0]}</text>
          <text x={W - 10} y={166} textAnchor="end" fontSize={10} fill="#64748b">{model.axis?.[1]}</text>
        </svg>
      )}

      {model.kind === 'histogram' && Array.isArray(model.bins) && (
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="分布直方图">
          {model.bins.map((b: { label: string; count: number; h: number }, i: number) => {
            const bw = (W - 32) / Math.max(1, model.bins.length);
            const h = Math.max(b.count ? 2 : 0, b.h * 134);
            return (
              <rect
                key={i}
                x={16 + i * bw + 1}
                y={146 - h}
                width={Math.max(2, bw - 2)}
                height={h}
                rx={2}
                fill={accent}
                fillOpacity={0.82}
              >
                <title>{`${b.label}：${b.count}`}</title>
              </rect>
            );
          })}
          <line x1={16} y1={146} x2={W - 16} y2={146} stroke="#cbd5e1" />
          <text x={16} y={164} fontSize={10} fill="#64748b">{model.bins[0]?.label}</text>
          <text x={W - 16} y={164} textAnchor="end" fontSize={10} fill="#64748b">{model.bins[model.bins.length - 1]?.label}</text>
        </svg>
      )}

      {model.kind === 'scatter' && Array.isArray(model.points) && (
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="散点相关性图">
          <rect x={42} y={12} width={W - 56} height={134} fill="#f8fafc" stroke="#e2e8f0" />
          {model.lineStart !== null && model.lineEnd !== null && (
            <line
              x1={42}
              y1={12 + (1 - Math.max(0, Math.min(1, model.lineStart))) * 134}
              x2={W - 14}
              y2={12 + (1 - Math.max(0, Math.min(1, model.lineEnd))) * 134}
              stroke="#64748b"
              strokeDasharray="4 3"
            />
          )}
          {model.points.map((p: { nx: number; ny: number; text: string }, i: number) => (
            <circle key={i} cx={42 + p.nx * (W - 56)} cy={12 + (1 - p.ny) * 134} r={3.2} fill={accent} fillOpacity={0.78}>
              <title>{p.text}</title>
            </circle>
          ))}
          <text x={36} y={18} textAnchor="end" fontSize={10} fill="#64748b">{model.yRange?.[1]}</text>
          <text x={36} y={146} textAnchor="end" fontSize={10} fill="#64748b">{model.yRange?.[0]}</text>
          <text x={42} y={166} fontSize={10} fill="#64748b">{model.xRange?.[0]}</text>
          <text x={W - 14} y={166} textAnchor="end" fontSize={10} fill="#64748b">{model.xRange?.[1]}</text>
        </svg>
      )}

      {model.kind === 'combo' && Array.isArray(model.items) && Array.isArray(model.lineSeries) && (
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="柱折组合图">
          <line x1={42} y1={146} x2={W - 42} y2={146} stroke="#cbd5e1" />
          {model.items.map((item: { label: string; bar: number | null; barH: number; barText: string; x: number }, i: number) => {
            if (item.bar === null) return null;
            const slot = (W - 84) / Math.max(1, model.items.length);
            const bw = Math.min(34, slot * 0.56);
            const h = Math.max(2, item.barH * 134);
            return (
              <rect
                key={i}
                x={42 + item.x * (W - 84) - bw / 2}
                y={146 - h}
                width={bw}
                height={h}
                rx={2}
                fill={accent}
                fillOpacity={0.68}
              >
                <title>{`${item.label}：${item.barText}`}</title>
              </rect>
            );
          })}
          {model.lineSeries.map((s: { points: Array<{ x: number; y: number; text: string } | null> }, si: number) => {
            const lc = si === 0 ? '#0F766E' : '#475569';
            let d = '';
            let pen = false;
            for (const p of s.points) {
              if (!p) { pen = false; continue; }
              d += `${pen ? 'L' : 'M'}${(42 + p.x * (W - 84)).toFixed(1)} ${(12 + (1 - p.y) * 134).toFixed(1)} `;
              pen = true;
            }
            return <path key={si} d={d} fill="none" stroke={lc} strokeWidth={2} />;
          })}
          <text x={36} y={18} textAnchor="end" fontSize={10} fill="#64748b">{model.barRange?.[1]}</text>
          <text x={36} y={146} textAnchor="end" fontSize={10} fill="#64748b">{model.barRange?.[0]}</text>
          <text x={W - 36} y={18} fontSize={10} fill="#64748b">{model.lineRange?.[1]}</text>
          <text x={W - 36} y={146} fontSize={10} fill="#64748b">{model.lineRange?.[0]}</text>
          <text x={42} y={166} fontSize={10} fill="#64748b">{model.items[0]?.label}</text>
          <text x={W - 42} y={166} textAnchor="end" fontSize={10} fill="#64748b">{model.items[model.items.length - 1]?.label}</text>
        </svg>
      )}

      {model.kind === 'trend' && Array.isArray(model.series) && (
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="趋势图">
          <line x1={42} y1={146} x2={W - 14} y2={146} stroke="#cbd5e1" />
          {model.series.map((s: { points: Array<{ x: number; y: number } | null> }, si: number) => {
            const lc = si === 0 ? accent : '#0F766E';
            let d = '';
            let pen = false;
            for (const p of s.points) {
              if (!p) { pen = false; continue; }
              d += `${pen ? 'L' : 'M'}${(42 + p.x * (W - 56)).toFixed(1)} ${(12 + (1 - p.y) * 134).toFixed(1)} `;
              pen = true;
            }
            return <path key={si} d={d} fill="none" stroke={lc} strokeWidth={2} />;
          })}
          <text x={36} y={18} textAnchor="end" fontSize={10} fill="#64748b">{model.range?.[1]}</text>
          <text x={36} y={146} textAnchor="end" fontSize={10} fill="#64748b">{model.range?.[0]}</text>
          <text x={42} y={166} fontSize={10} fill="#64748b">{model.axis?.[0]}</text>
          <text x={W - 14} y={166} textAnchor="end" fontSize={10} fill="#64748b">{model.axis?.[1]}</text>
        </svg>
      )}

      {model.kind === 'timeline' && Array.isArray(model.lanes) && (
        <div className="space-y-1.5" style={{ fontSize: `${scale.axis}px` }}>
          {model.lanes.slice(0, 8).map((lane: { label: string; bars: Array<{ x: number; w: number; alert?: boolean; state: string | null }> }, i: number) => (
            <div key={i} className="grid grid-cols-[minmax(72px,22%)_1fr] items-center gap-2">
              <span className="truncate text-slate-700">{lane.label}</span>
              <div className="relative h-4 rounded-xs bg-slate-100 overflow-hidden">
                {lane.bars.map((b, bi) => (
                  <span
                    key={bi}
                    title={b.state ?? '未给出状态'}
                    className="absolute top-0 bottom-0"
                    style={{
                      left: `${b.x * 100}%`,
                      width: `${Math.max(0.8, b.w * 100)}%`,
                      backgroundColor: b.alert ? RED : b.state === null ? '#cbd5e1' : accent,
                    }}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {model.kind === 'vsm' && Array.isArray(model.steps) && (
        <div className="flex flex-wrap gap-2" style={{ fontSize: `${scale.axis}px` }}>
          {model.steps.map((s: { label: string; process: string; wait: string; longest?: boolean }, i: number) => (
            <div
              key={i}
              className={`rounded-md border px-2.5 py-1.5 min-w-[110px] ${
                s.longest ? 'border-slate-900 bg-slate-50' : 'border-slate-200 bg-white'
              }`}
            >
              <div className="font-semibold text-slate-900">{s.label}</div>
              <div className="text-slate-600 tabular-nums">加工 {s.process}</div>
              <div className="text-slate-600 tabular-nums">等待 {s.wait}</div>
            </div>
          ))}
        </div>
      )}

      {notes.length > 0 && (
        <div className="text-slate-500" style={{ fontSize: `${scale.meta}px` }}>
          {notes.join('；')}
        </div>
      )}
    </div>
  );
}
