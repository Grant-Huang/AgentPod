/**
 * 单一宿主 React 实时声明式桌面运行器。
 *
 * 边界与特性（docs/DESKTOP_LAYOUT_SPEC.md）：
 *  - 零 iframe、零 postMessage、零 srcDoc、零 dangerouslySetInnerHTML；
 *  - 由宿主直接调用 /api/desktops/:id/invoke 或 /api/desktops/preview-invoke 读取真实只读数据；
 *  - 时间基、证据标签、成熟度、部分数据覆盖提示、读取记录、必需区块核验全部由宿主直接从服务端回包计算；
 *  - 换桌面/换版本/切模式时完整清空旧时间基、成熟度与读取记录，杜绝跨版本串扰。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { desktopBlockEngine, judgeBlockCheck } from '../shared/desktopBlocks';
import {
  canvasText,
  coverageLines,
  readByListBlock,
  recordCoverage,
  sortedParams,
  type CanvasCoverage,
} from '../shared/desktopCoverage';
import { previewHasData } from '../shared/desktopData';
import { normalizeMaturity, type EvidenceEntry } from '../shared/desktopEvidenceView';
import {
  deriveLayoutManifestFromDesktopManifest,
  type DesktopLayoutManifest,
} from '../shared/desktopLayoutManifest';
import { appendReadRecord, buildReadRecord, type DesktopReadRecord } from '../shared/desktopReadLog';
import { DesktopReadShare, readShareKey } from '../shared/desktopReadShare';
import { DESKTOP_TRACE_HEADER, newDesktopTraceId, reportDesktopStage } from '../shared/desktopTelemetry';
import {
  DESKTOP_WRITE_NOT_ENABLED_CODE,
  extractTimeBasis,
  findMatchingDesktops,
  mergeTimeBases,
  sanitizeScalarParams,
  type DesktopBlockCheck,
  type DesktopInvokeResult,
  type DesktopLiveStatus,
  type DesktopManifest,
  type DesktopSummary,
  type DesktopTabState,
  type DesktopTimeBasis,
  type DesktopVersion,
  type OperationsDesktop,
} from '../shared/desktopTypes';
import type { DesktopControlValue, DesktopQuote } from '../shared/desktopQuote';
import { describeEvidence } from '../shared/worldEvidence';
import { parseTimeContextWire } from '../shared/worldTime.ts';
import { DeclarativeDesktopView, type DeclarativeSourcePayload } from './DeclarativeDesktopView';

export interface DeclarativeLiveDesktopProps {
  desktop: OperationsDesktop;
  traceId?: string;
  tabState: DesktopTabState;
  version: DesktopVersion | null;
  previewManifest?: DesktopManifest;
  /** 可选显式声明式清单；缺省时自动从 version/preview manifest 派生 */
  layoutOverride?: DesktopLayoutManifest;
  allDesktops: DesktopSummary[];
  refreshSeq: number;
  onStatusUpdate: (status: DesktopLiveStatus) => void;
  onReadLogChange?: (records: DesktopReadRecord[]) => void;
  onQuote?: (quote: DesktopQuote) => void;
  onControlsChange?: (controls: DesktopControlValue[]) => void;
  onDryRunPreview?: (preview: NonNullable<DesktopInvokeResult['payloadPreview']>) => void;
  onNavigateDesktop: (target: DesktopSummary, params: Record<string, string | number | boolean>) => void;
  onPickNavigationCandidate: (
    candidates: DesktopSummary[],
    params: Record<string, string | number | boolean>,
  ) => void;
  onNavigateError: (msg: string) => void;
}

/** 来源声明的绑定对到清单里的操作 ID；读取记录和组件引用必须用同一个名字，才能互相核对 */
function resolveBindingId(manifest: DesktopManifest, sourceBinding: string, worldId: string, operationId: string): string {
  const exact = manifest.operations.find((o) => o.id === sourceBinding);
  if (exact) return exact.id;
  return manifest.operations.find((o) => o.worldId === worldId && o.operationId === operationId)?.id ?? sourceBinding;
}

export function DeclarativeLiveDesktop({
  desktop,
  traceId,
  tabState,
  version,
  previewManifest,
  layoutOverride,
  allDesktops,
  refreshSeq,
  onStatusUpdate,
  onReadLogChange,
  onQuote,
  onControlsChange,
  onDryRunPreview,
  onNavigateDesktop,
  onPickNavigationCandidate,
  onNavigateError,
}: DeclarativeLiveDesktopProps) {
  const runSessionIdRef = useRef('');
  const [generation, setGeneration] = useState(0);
  const [sourcePayloads, setSourcePayloads] = useState<Record<string, DeclarativeSourcePayload>>({});
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState('');
  const [writeNotice, setWriteNotice] = useState<string | null>(null);
  const [coverage, setCoverage] = useState<CanvasCoverage[]>([]);
  const [diagnostic, setDiagnostic] = useState<{ traceId: string; message: string } | null>(null);

  const evidenceRef = useRef<Record<string, EvidenceEntry>>({});
  const maturityRef = useRef<Record<string, string>>({});
  const sessions = useRef(new Map<string, string>());
  const successful = useRef(new Set<string>());
  const timeBasesRef = useRef<DesktopTimeBasis[]>([]);
  const readLogRef = useRef<DesktopReadRecord[]>([]);
  const readShare = useRef(new DesktopReadShare<DesktopInvokeResult>());

  const onStatusUpdateRef = useRef(onStatusUpdate);
  onStatusUpdateRef.current = onStatusUpdate;
  const onReadLogChangeRef = useRef(onReadLogChange);
  onReadLogChangeRef.current = onReadLogChange;
  const onControlsChangeRef = useRef(onControlsChange);
  onControlsChangeRef.current = onControlsChange;
  const onDryRunPreviewRef = useRef(onDryRunPreview);
  onDryRunPreviewRef.current = onDryRunPreview;

  const viewMode: 'runtime' | 'preview' = previewManifest ? 'preview' : 'runtime';
  const effectiveManifest = previewManifest ?? version?.manifest ?? null;

  const layout = useMemo<DesktopLayoutManifest | null>(() => {
    if (layoutOverride) return layoutOverride;
    if (!effectiveManifest) return null;
    return deriveLayoutManifestFromDesktopManifest(effectiveManifest, {
      title: version?.title || desktop.name,
      scopeHint: version?.summary || desktop.description,
    });
  }, [layoutOverride, effectiveManifest, version?.title, version?.summary, desktop.name, desktop.description]);

  const instanceKey = useMemo(
    () => `${desktop.id}::${version?.id ?? 'none'}::${viewMode}::${generation}`,
    [desktop.id, version?.id, viewMode, generation],
  );
  const canvasTraceId = useMemo(() => traceId ?? newDesktopTraceId(), [traceId, instanceKey]);

  // 换桌面、换版本或切模式时清空旧状态与时间基，杜绝跨版本串扰
  useEffect(() => {
    // 预览与运行不能共享同参缓存或服务端引用账本。
    runSessionIdRef.current = `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
    readShare.current = new DesktopReadShare<DesktopInvokeResult>();
    sessions.current.clear();
    successful.current.clear();
    evidenceRef.current = {};
    maturityRef.current = {};
    timeBasesRef.current = [];
    readLogRef.current = [];
    setSourcePayloads({});
    setCoverage([]);
    setNotice('');
    setWriteNotice(null);
    setDiagnostic(null);
    onReadLogChangeRef.current?.([]);
    onControlsChangeRef.current?.([]);
    onStatusUpdateRef.current({ source: undefined, asOf: undefined, timeContext: undefined, receivedAt: undefined, previewReads: [], evidence: [], timeBases: [], readMaturity: {} });
    onStatusUpdateRef.current({ blockChecks: {} });
  }, [instanceKey]);

  // 由宿主直接并行读取声明式清单中的所有只读来源
  useEffect(() => {
    if (!version || !effectiveManifest || !layout) return;
    const sources = layout.sources;
    if (sources.length === 0) {
      onStatusUpdateRef.current({ blockChecks: {}, previewReads: [] });
      return;
    }

    let cancelled = false;
    const startedAt = performance.now();
    const runSessionId = runSessionIdRef.current;
    const tabParams = sanitizeScalarParams(tabState.params);

    const run = async () => {
      setLoading(true);
      const nextPayloads: Record<string, DeclarativeSourcePayload> = {};
      // 固化依据仅属于本轮，读取期间和断网后均不能沿用上轮证明。
      const previewReads = new Set<string>();
      if (previewManifest) onStatusUpdateRef.current({ previewReads: [], blockChecks: {} });
      const hostChecks: Record<string, DesktopBlockCheck> = {};

      await Promise.all(
        sources.map(async (src) => {
          const bindingId = resolveBindingId(effectiveManifest, src.binding, src.worldId, src.operationId);
          const declared = effectiveManifest.operations.find((o) => o.id === bindingId || o.operationId === bindingId);
          const baseParams: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(src.params ?? {})) {
            if (v && typeof v === 'object' && 'control' in v) continue;
            baseParams[k] = v;
          }
          // 若操作声明了对应接收参数，合并跨桌面联动传入的标量参数
          for (const [k, v] of Object.entries(tabParams)) {
            if (!declared?.parameterNames?.length || declared.parameterNames.includes(k)) {
              baseParams[k] = v;
            }
          }

          const url = previewManifest
            ? '/api/desktops/preview-invoke'
            : `/api/desktops/${encodeURIComponent(desktop.id)}/invoke`;
          const body = previewManifest
            ? { manifest: previewManifest, bindingId, params: baseParams, runSessionId }
            : { bindingId, params: baseParams, runSessionId };

          const post = async (): Promise<DesktopInvokeResult> => {
            const res = await fetch(url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', [DESKTOP_TRACE_HEADER]: canvasTraceId },
              body: JSON.stringify(body),
            });
            return (await res.json()) as DesktopInvokeResult;
          };

          const request = async (): Promise<DesktopInvokeResult> => {
            let data = await post();
            if (data.code === 'RATE_LIMITED' && typeof data.retry_after_sec === 'number' && data.retry_after_sec <= 6) {
              await new Promise((r) => setTimeout(r, data.retry_after_sec! * 1000 + 50));
              data = await post();
            }
            return data;
          };

          try {
            const data =
              declared && declared.access !== 'write' && declared.mode !== 'write'
                ? await readShare.current.read(readShareKey(runSessionId, bindingId, baseParams), request)
                : await request();

            if (cancelled || runSessionId !== runSessionIdRef.current) return;

            const old = data.worldId && sessions.current.get(data.worldId);
            const invalidated =
              !data.ok &&
              ['ACCESS_DENIED', 'CURSOR_EXPIRED', 'NOT_VISIBLE', 'UNSUPPORTED_CAPABILITY'].includes(data.code ?? '');
            const changedSource = data.ok && old && data.readSession && old !== data.readSession;
            if (changedSource || (invalidated && successful.current.has(bindingId))) {
              runSessionIdRef.current = `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
              setNotice('来源或权限已变化，已重新读取实时数据。历史试算仍使用原快照。');
              readLogRef.current = [];
              onReadLogChangeRef.current?.([]);
              maturityRef.current = {};
              onStatusUpdateRef.current({
                source: undefined,
                asOf: undefined,
                timeContext: undefined,
                receivedAt: undefined,
                timeBases: [],
                readMaturity: {},
                previewReads: [],
              });
              setGeneration((n) => n + 1);
              return;
            }

            nextPayloads[src.id] = {
              ok: data.ok,
              data: data.data,
              objects: data.objects,
              time_context: data.time_context,
              truncated: data.truncated,
              error: data.error,
            };

            if (previewManifest && previewHasData(data)) {
              for (const id of [bindingId, ...(data.upstreamReads ?? [])]) previewReads.add(id);
            }

            if (data.ok) {
              // 宿主直接渲染并直接核验必需区块，不再依赖 iframe 同 window 自报
              const root = desktopBlockEngine.buildRoot(data);
              for (const block of effectiveManifest.blocks ?? []) {
                if (block.worldId !== src.worldId || block.operationId !== src.operationId) continue;
                if (JSON.stringify(sortedParams(baseParams)) !== JSON.stringify(sortedParams(block.arguments))) continue;
                const evaluated = desktopBlockEngine.evaluateBlock(block, root);
                hostChecks[block.id] = judgeBlockCheck(evaluated, {
                  rendered: evaluated.ok,
                  signature: evaluated.signature,
                  visible: evaluated.visible,
                  state: evaluated.state,
                  reason: evaluated.reason,
                });
              }

              if (data.worldId && data.readSession) {
                sessions.current.set(data.worldId, data.readSession);
                successful.current.add(bindingId);
                if (data.sourceChanged) {
                  setNotice('当前来源与确认基线不同。实时桌面使用当前来源，历史证据保持不变。');
                }
                const partial =
                  data.dryRun || declared?.mode === 'observe_get'
                    ? null
                    : desktopBlockEngine.readCoverage(data, baseParams);
                if (!data.dryRun) {
                  const text = canvasText(partial, readByListBlock(effectiveManifest.blocks, declared, baseParams));
                  setCoverage((prev) =>
                    recordCoverage(prev, {
                      bindingId,
                      label: declared?.label || bindingId,
                      params: baseParams,
                      text,
                      at: Date.now(),
                    }),
                  );
                }
                const entry: EvidenceEntry = {
                  bindingId,
                  source: String(data.source ?? data.worldId),
                  evidence: [describeEvidence(data), partial?.text].filter(Boolean).join(' · '),
                  truncated: data.truncated === true,
                  ...(partial ? { partial: partial.kind } : {}),
                  scoped: Boolean(data.scope?.limits.length),
                };
                evidenceRef.current = { ...evidenceRef.current, [bindingId]: entry };
                onStatusUpdateRef.current({ evidence: Object.values(evidenceRef.current) });

                const maturity = normalizeMaturity(data.maturity);
                if (maturityRef.current[bindingId] !== maturity) {
                  maturityRef.current = { ...maturityRef.current, [bindingId]: maturity };
                  onStatusUpdateRef.current({ readMaturity: maturityRef.current });
                }

                if (!previewManifest && !data.dryRun) {
                  readLogRef.current = appendReadRecord(
                    readLogRef.current,
                    buildReadRecord(bindingId, sanitizeScalarParams(baseParams), data),
                  );
                  onReadLogChangeRef.current?.(readLogRef.current);
                }
              }
            }

            if (data.code === DESKTOP_WRITE_NOT_ENABLED_CODE && typeof data.error === 'string') {
              setWriteNotice(data.error);
            }
            if (data.dryRun && data.payloadPreview) {
              onDryRunPreviewRef.current?.(data.payloadPreview);
            }
            if (data.as_of || data.source || data.time_context || data.received_at) {
              onStatusUpdateRef.current({
                asOf: data.as_of,
                source: data.source,
                timeContext: parseTimeContextWire(data.time_context) ?? undefined,
                receivedAt: data.received_at,
              });
            }

            const basis = extractTimeBasis(data);
            if (basis) {
              timeBasesRef.current = mergeTimeBases(timeBasesRef.current, basis);
              onStatusUpdateRef.current({ timeBases: timeBasesRef.current });
            } else if (data.ok && data.worldId) {
              timeBasesRef.current = timeBasesRef.current.filter((item) => item.worldId !== data.worldId);
              onStatusUpdateRef.current({ timeBases: timeBasesRef.current });
            }

            if (!data.ok && data.code !== DESKTOP_WRITE_NOT_ENABLED_CODE) {
              setDiagnostic({ traceId: canvasTraceId, message: data.error || '桌面读取失败' });
            }
          } catch {
            if (cancelled) return;
            nextPayloads[src.id] = { ok: false, error: '无法连接 AgentPod 读取接口' };
            setDiagnostic({ traceId: canvasTraceId, message: '无法连接 AgentPod 读取接口' });
          }
        }),
      );

      if (cancelled || runSessionId !== runSessionIdRef.current) return;
      setSourcePayloads(nextPayloads);
      onStatusUpdateRef.current({ blockChecks: hostChecks, previewReads: [...previewReads] });
      setLoading(false);
      reportDesktopStage(canvasTraceId, 'canvas_ready', startedAt);
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [
    instanceKey,
    refreshSeq,
    tabState.paramsRevision,
    canvasTraceId,
    desktop.id,
    version,
    effectiveManifest,
    layout,
    previewManifest,
  ]);

  if (!version || !layout) {
    return (
      <div className="h-full flex items-center justify-center text-sm text-slate-500 bg-slate-50">
        当前模式没有可展示的版本内容
      </div>
    );
  }

  return (
    <div className="relative w-full h-full flex flex-col min-h-0 overflow-hidden bg-slate-50/60">
      {notice && (
        <div role="status" className="shrink-0 px-3 py-1 text-xs bg-amber-50 text-amber-900 border-b border-amber-200">
          {notice}
        </div>
      )}
      {coverageLines(coverage).length > 0 && (
        <div
          role="status"
          data-testid="desktop-partial-notice"
          className="shrink-0 px-3 py-1 text-xs bg-amber-50 text-amber-900 border-b border-amber-200"
        >
          {coverageLines(coverage).map((line) => (
            <div key={line}>{line}</div>
          ))}
        </div>
      )}
      {diagnostic?.traceId === canvasTraceId && (
        <div role="status" className="shrink-0 px-3 py-1 text-xs bg-amber-50 text-amber-900 border-b border-amber-200">
          {diagnostic.message}（追踪编号：{canvasTraceId}）
        </div>
      )}
      {loading && (
        <div role="status" className="shrink-0 px-3 py-1 text-[11px] text-slate-500 bg-white border-b border-slate-100">
          正在直连只读来源核验数据…
        </div>
      )}
      <div className="flex-1 min-h-0 overflow-auto">
        <DeclarativeDesktopView
          layout={layout}
          sourcePayloads={sourcePayloads}
          onQuote={onQuote}
          bindingOf={(src) => effectiveManifest === null ? src.binding : resolveBindingId(effectiveManifest, src.binding, src.worldId, src.operationId)}
          onNavigate={(intent, params) => {
            const cleanParams = sanitizeScalarParams(params);
            const matches = findMatchingDesktops(allDesktops, { intent, params: cleanParams }, desktop.id);
            if (matches.length === 0) {
              onNavigateError('未找到匹配的可跳转工作桌面（请检查目标桌面是否已声明接收参数或意图）');
              return;
            }
            if (matches.length === 1) {
              onNavigateDesktop(matches[0], cleanParams);
              return;
            }
            onPickNavigationCandidate(matches, cleanParams);
          }}
        />
      </div>
      {writeNotice && (
        <div
          role="status"
          data-testid="desktop-write-not-enabled"
          className="absolute top-2 left-2 right-2 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 shadow-sm"
        >
          <span className="flex-1">{writeNotice}</span>
          <button
            type="button"
            aria-label="关闭说明"
            className="shrink-0 text-amber-700 hover:text-amber-900"
            onClick={() => setWriteNotice(null)}
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
