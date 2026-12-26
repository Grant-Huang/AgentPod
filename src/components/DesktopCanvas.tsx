import { BLOCK_LIMITS, desktopBlockEngine, judgeBlockCheck } from '../shared/desktopBlocks';
import { canvasText, coverageLines, readByListBlock, recordCoverage, sortedParams, type CanvasCoverage } from '../shared/desktopCoverage';
import { DesktopReadShare, readShareKey } from '../shared/desktopReadShare';
import { previewHasData } from '../shared/desktopData';
import { parseTimeContextWire } from '../shared/worldTime.ts';
import { DESKTOP_TRACE_HEADER, newDesktopTraceId, reportDesktopStage } from '../shared/desktopTelemetry';
import { describeEvidence } from '../shared/worldEvidence';
import { appendReadRecord, buildReadRecord, type DesktopReadRecord } from '../shared/desktopReadLog';
import { normalizeMaturity, type EvidenceEntry } from '../shared/desktopEvidenceView';
import { sanitizeControls, sanitizeQuote, type DesktopControlValue, type DesktopQuote } from '../shared/desktopQuote';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DESKTOP_WRITE_NOT_ENABLED_CODE,
  extractTimeBasis,
  findMatchingDesktops,
  mergeTimeBases,
  sanitizeScalarParams,
  wrapDesktopHtmlWithBridge,
  type DesktopBlockCheck,
  type DesktopInvokeResult,
  type DesktopLiveStatus,
  type DesktopManifest,
  type DesktopNavigationRequest,
  type DesktopSummary,
  type DesktopTabState,
  type DesktopTimeBasis,
  type DesktopVersion,
  type OperationsDesktop,
} from '../shared/desktopTypes';

interface DesktopCanvasProps {
  desktop: OperationsDesktop;
  traceId?: string;
  tabState: DesktopTabState;
  /** 要渲染的版本：运行态传激活版；设计会话的候选原型传候选版本 */
  version: DesktopVersion | null;
  /** 若传入预览 Manifest（用于设计会话单轮原型），invoke 走无状态 /api/desktops/preview-invoke */
  previewManifest?: DesktopManifest;
  allDesktops: DesktopSummary[];
  refreshSeq: number;
  onStatusUpdate: (status: DesktopLiveStatus) => void;
  /** 仅运行态使用：画布最近读取记录有变化时回传（换版本/来源变化时回传空数组），供专属会话作上下文 */
  onReadLogChange?: (records: DesktopReadRecord[]) => void;
  /** 仅运行态使用：用户点了选区旁的"问问这个"，或组件上的"问问这个"。内容是页面自报，已校验并截到 800 字 */
  onQuote?: (quote: DesktopQuote) => void;
  /** 仅运行态使用：页面上筛选/输入控件的当前值有变化时回传（页面自报，已校验）；换版本时回传空数组 */
  onControlsChange?: (controls: DesktopControlValue[]) => void;
  /** 仅设计会话的候选原型需要：收集页面运行异常，用于固化前的健康检查 */
  onRuntimeError?: (msg: string) => void;
  /** 仅设计会话的候选原型需要：展示被 Dry-run 拦截的写操作 */
  onDryRunPreview?: (preview: NonNullable<DesktopInvokeResult['payloadPreview']>) => void;
  onNavigateDesktop: (target: DesktopSummary, params: Record<string, string | number | boolean>) => void;
  onPickNavigationCandidate: (
    candidates: DesktopSummary[],
    params: Record<string, string | number | boolean>,
  ) => void;
  onNavigateError: (msg: string) => void;
}

export function DesktopCanvas({
  desktop,
  traceId,
  tabState,
  version,
  previewManifest,
  allDesktops,
  refreshSeq,
  onStatusUpdate,
  onReadLogChange,
  onQuote,
  onControlsChange,
  onRuntimeError,
  onDryRunPreview,
  onNavigateDesktop,
  onPickNavigationCandidate,
  onNavigateError,
}: DesktopCanvasProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const runSessionIdRef = useRef<string>(`run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`);

  const [generation, setGeneration] = useState(0);
  // 按操作名记最新一次读取的来源与限制说明；回传给外壳，在顶栏「数据范围」里显示
  const evidenceRef = useRef<Record<string, EvidenceEntry>>({});
  // 各操作的成熟度（服务端原值）；整体回传给外壳，由顶栏统一显示一个说明清楚的标签
  const maturityRef = useRef<Record<string, string>>({});
  const [notice, setNotice] = useState('');
  // 页面脚本自己读取的列表只拿到一部分时，由外壳固定提示；预览与运行态是同一段代码
  const [coverage, setCoverage] = useState<CanvasCoverage[]>([]);
  const sessions = useRef(new Map<string, string>());
  const successful = useRef(new Set<string>());
  /** 区块与页面脚本同时读同一接口时只发一次请求 */
  const readShare = useRef(new DesktopReadShare<DesktopInvokeResult>());

  const targetVersion = version;

  // 本画布读到的各来源时间基（按来源分别记）。由宿主从服务端返回的结果里取，不经过页面。
  const previewReads = useRef(new Set<string>());
  // 必需区块：宿主用服务端回包自己算出的期望结果（区块 ID → 结果）与页面运行时的自报；两者一致才算核验通过
  const hostBlocks = useRef(new Map<string, ReturnType<typeof desktopBlockEngine.evaluateBlock>>());
  const blockReports = useRef(new Map<string, { rendered?: boolean; signature?: string; visible?: string[]; state?: string; reason?: string }>());
  const timeBasesRef = useRef<DesktopTimeBasis[]>([]);
  // 本画布最近的读取记录（运行态）：只由宿主从服务端返回结果生成，页面改不了；经 onReadLogChange 交给专属会话
  const readLogRef = useRef<DesktopReadRecord[]>([]);
  const onReadLogChangeRef = useRef(onReadLogChange);
  onReadLogChangeRef.current = onReadLogChange;
  const onQuoteRef = useRef(onQuote);
  onQuoteRef.current = onQuote;
  const onControlsChangeRef = useRef(onControlsChange);
  onControlsChangeRef.current = onControlsChange;
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  // 选区旁的"问问这个"按钮：由宿主绘制（页面样式伪造不了），位置按 iframe 内选区矩形换算到画布容器坐标
  const [selectionAsk, setSelectionAsk] = useState<{ left: number; top: number; quote: DesktopQuote } | null>(null);
  // 写入被拒绝时的说明：由外壳显示，不依赖页面自己有没有把错误展示出来（页面是模型写的）
  const [writeNotice, setWriteNotice] = useState<string | null>(null);
  // onStatusUpdate 在父组件里每次渲染都是新函数；重置副作用只想在版本/模式变化时跑，所以用 ref 拿最新的
  const onStatusUpdateRef = useRef(onStatusUpdate);
  onStatusUpdateRef.current = onStatusUpdate;
  // 有 previewManifest 即设计会话里的候选原型（固定 Dry-run）；否则是运行态，只读激活版本
  const viewMode: 'runtime' | 'preview' = previewManifest ? 'preview' : 'runtime';

  // 每次版本或模式切换生成独立 bridgeToken，严防跨实例串扰
  const bridgeToken = useMemo(
    () => `bt_${desktop.id}_${targetVersion?.id ?? 'none'}_${viewMode}_${Math.random().toString(36).slice(2, 10)}`,
    [desktop.id, targetVersion?.id, viewMode, generation],
  );

  // 换桌面、换版本或切模式时，之前版本读到的时间基不再适用：清空，并让副顶栏也清掉
  useEffect(() => {
    sessions.current.clear();
    successful.current.clear();
    previewReads.current.clear();
    hostBlocks.current.clear();
    blockReports.current.clear();
    evidenceRef.current = {};
    maturityRef.current = {};
    timeBasesRef.current = [];
    readLogRef.current = [];
    onReadLogChangeRef.current?.([]);
    onControlsChangeRef.current?.([]);
    setSelectionAsk(null);
    setCoverage([]);
    onStatusUpdateRef.current({ source: undefined, asOf: undefined, timeContext: undefined, receivedAt: undefined, previewReads: [], evidence: [], timeBases: [], readMaturity: {} });
    onStatusUpdateRef.current({ blockChecks: {} });
  }, [bridgeToken]);

  useEffect(() => { setNotice(''); }, [desktop.id, targetVersion?.id, viewMode]);

  const canvasTraceId = useMemo(() => traceId ?? newDesktopTraceId(), [traceId, bridgeToken]);
  const canvasStartedAt = useMemo(() => performance.now(), [bridgeToken]);
  const canvasDone = useRef<number | null>(null);
  const lastScriptReport = useRef<number | null>(null);
  const [diagnostic, setDiagnostic] = useState<{ traceId: string; message: string } | null>(null);
  useEffect(() => {
    if (!targetVersion) return;
    const timer = window.setTimeout(() => {
      if (canvasDone.current === canvasStartedAt) return;
      reportDesktopStage(canvasTraceId, 'canvas_timeout', canvasStartedAt);
      setDiagnostic({ traceId: canvasTraceId, message: '桌面页面加载超时' });
    }, 15_000);
    return () => window.clearTimeout(timer);
  }, [canvasTraceId, canvasStartedAt, targetVersion]);

  // 初始挂载参数快照（后续变化通过 params_changed 增量推送，不重装整个 iframe）
  const initialParamsRef = useRef(tabState.params ?? {});
  useEffect(() => {
    initialParamsRef.current = tabState.params ?? {};
  }, [desktop.id, targetVersion?.id, viewMode]);

  const wrappedHtml = useMemo(() => {
    if (!targetVersion?.html) return '';
    const manifest = previewManifest ?? targetVersion.manifest;
    return wrapDesktopHtmlWithBridge(targetVersion.html, {
      desktopId: desktop.id,
      bridgeToken,
      mode: viewMode,
      initialParams: initialParamsRef.current,
      blocks: manifest.blocks,
      bindings: manifest.operations,
    });
  }, [targetVersion?.html, desktop.id, bridgeToken, viewMode]);

  // 汇总必需区块核验：每个区块必须同时满足——宿主按真实回包算出可显示、页面运行时报告已渲染、
  // 两边的结构签名与首行可见文本一致。缺任何一项都是未通过，并写明原因。
  const publishBlockChecks = () => {
    if (!previewManifest) return;
    const out: Record<string, DesktopBlockCheck> = {};
    for (const block of previewManifest.blocks ?? []) {
      out[block.id] = judgeBlockCheck(hostBlocks.current.get(block.id), blockReports.current.get(block.id));
    }
    onStatusUpdateRef.current({ blockChecks: out });
  };

  // 处理来自 sandbox iframe 的受控 postMessage 请求
  useEffect(() => {
    const onMessage = async (ev: MessageEvent) => {
      if (ev.source !== iframeRef.current?.contentWindow) return;
      const msg = ev.data;
      if (!msg || msg.__agentpodDesktop !== true || msg.token !== bridgeToken) return;

      const reply = (reqId: string | undefined, result: unknown) => {
        if (!reqId || !iframeRef.current?.contentWindow) return;
        iframeRef.current.contentWindow.postMessage(
          { __agentpodHost: true, token: bridgeToken, type: 'rpc_reply', reqId, result },
          '*',
        );
      };

      if (msg.type === 'status') {
        // Generated pages may report a generic status. Typed evidence always comes from the read response.
        if (!successful.current.size) {
          onStatusUpdate({
            source: typeof msg.status?.source === 'string' ? msg.status.source : undefined,
            asOf: typeof msg.status?.asOf === 'string' ? msg.status.asOf : undefined,
          });
        }
        return;
      }
      // 划选 / 组件引用 / 控件值：只在运行态处理（设计预览里没有专属会话）。内容是页面自报，
      // 这里只做校验与截断；宿主据此告诉 agent"用户指向哪里"，不据此判定任何事实。
      if (msg.type === 'selection' || msg.type === 'pick' || msg.type === 'controls') {
        if (previewManifest) return;
        if (msg.type === 'controls') {
          onControlsChangeRef.current?.(sanitizeControls(msg.payload));
          return;
        }
        if (msg.type === 'pick') {
          const q = sanitizeQuote({ ...(msg.payload ?? {}), kind: 'component' });
          if (q) onQuoteRef.current?.(q);
          return;
        }
        const q = sanitizeQuote({ ...(msg.payload ?? {}), kind: 'selection' });
        const rect = msg.payload?.rect;
        const frame = iframeRef.current?.getBoundingClientRect();
        const wrap = wrapperRef.current?.getBoundingClientRect();
        if (!q || !frame || !wrap || !rect || ![rect.x, rect.y, rect.w, rect.h].every((n) => typeof n === 'number' && Number.isFinite(n))) {
          setSelectionAsk(null);
          return;
        }
        // 按钮放在选区下方居中；贴边时收进画布内
        const left = Math.min(Math.max(frame.left - wrap.left + rect.x + rect.w / 2 - 36, 4), Math.max(4, wrap.width - 84));
        const top = Math.min(Math.max(frame.top - wrap.top + rect.y + rect.h + 6, 4), Math.max(4, wrap.height - 32));
        setSelectionAsk({ left, top, quote: q });
        return;
      }
      if (msg.type === 'block_report') {
        const p = msg.payload;
        if (previewManifest && p && typeof p.id === 'string') {
          blockReports.current.set(p.id, {
            rendered: p.rendered === true,
            signature: typeof p.signature === 'string' ? p.signature : undefined,
            // 宿主会逐项比对全部可见值，上限须容纳统计值、图上文字和所有展示列，否则必然误判为不一致
            visible: Array.isArray(p.visible) ? p.visible.filter((x: unknown) => typeof x === 'string').slice(0, BLOCK_LIMITS.visible) : [],
            state: typeof p.state === 'string' ? p.state : undefined,
            reason: typeof p.reason === 'string' ? p.reason : undefined,
          });
          publishBlockChecks();
        }
        return;
      }
      if (msg.type === 'runtime_error') {
        if (lastScriptReport.current !== canvasStartedAt) {
          lastScriptReport.current = canvasStartedAt;
          reportDesktopStage(canvasTraceId, 'script_error', canvasStartedAt);
        }
        setDiagnostic({ traceId: canvasTraceId, message: '桌面脚本运行异常' });
        if (typeof msg.message === 'string' && msg.message) onRuntimeError?.(msg.message);
        return;
      }
      if (msg.type === 'invoke_timeout') {
        const elapsed = typeof msg.durationMs === 'number' && Number.isFinite(msg.durationMs) ? msg.durationMs : 30_000;
        reportDesktopStage(canvasTraceId, 'bridge_timeout', performance.now() - elapsed);
        setDiagnostic({ traceId: canvasTraceId, message: '桌面桥接响应超时' });
        return;
      }
      if (msg.type === 'invoke') {
        const invokeStartedAt = performance.now();
        const bindingId = typeof msg.payload?.bindingId === 'string' ? msg.payload.bindingId : '';
        // upstreamReads：服务端为取参数顺带读到的上游接口。它们没有自己的区块，也要算作已在预览里读过，否则无法固化（#434）
        const updateRead = (ok: boolean, upstreamReads: string[] = []) => {
          if (!previewManifest) return;
          const op = previewManifest.operations.find(o => o.id === bindingId) ??
            previewManifest.operations.find(o => o.operationId === bindingId);
          if (!op) return;
          if (ok) for (const id of [op.id, ...upstreamReads]) previewReads.current.add(id);
          else previewReads.current.delete(op.id);
          onStatusUpdate({ previewReads: [...previewReads.current] });
        };
        try {
          const url = previewManifest
            ? '/api/desktops/preview-invoke'
            : `/api/desktops/${encodeURIComponent(desktop.id)}/invoke`;
          const payload = previewManifest
            ? {
                manifest: previewManifest,
                bindingId,
                params: msg.payload?.params ?? {},
                runSessionId: runSessionIdRef.current,
              }
            : {
                bindingId,
                params: msg.payload?.params ?? {},
                runSessionId: runSessionIdRef.current,
              };
          const post = async () => {
            const res = await fetch(url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', [DESKTOP_TRACE_HEADER]: canvasTraceId },
              body: JSON.stringify(payload),
            });
            return (await res.json()) as DesktopInvokeResult;
          };
          const request = async () => {
            let data = await post();
            // 服务端对相同调用有最短间隔。等待很短（如连点两次“刷新”）时由宿主静默等待并重试一次，
            // 页面不会收到错误；等待较长（页面在高频轮询）则把 RATE_LIMITED 原样交给页面，由它自己退避。
            if (data.code === 'RATE_LIMITED' && typeof data.retry_after_sec === 'number' && data.retry_after_sec <= 6) {
              await new Promise((r) => setTimeout(r, data.retry_after_sec! * 1000 + 50));
              data = await post();
            }
            return data;
          };
          const declared = (previewManifest ?? targetVersion?.manifest)?.operations.find(o => o.id === bindingId || o.operationId === bindingId);
          // 写操作（含 Dry-run）每次都要单独核对参数，不共用
          const data = declared && declared.access !== 'write' && declared.mode !== 'write'
            ? await readShare.current.read(readShareKey(payload.runSessionId, bindingId, payload.params), request)
            : await request();
          // 来源变更时丢弃旧页面内的记录、游标和引用，由新页面重新发起读取。
          if (ev.source !== iframeRef.current?.contentWindow || payload.runSessionId !== runSessionIdRef.current) return;
          const old = data.worldId && sessions.current.get(data.worldId);
          // 临时网络/来源不可用及限流由页面提示，保留已显示的结果。
          const invalidated = !data.ok && ['ACCESS_DENIED', 'CURSOR_EXPIRED', 'NOT_VISIBLE', 'UNSUPPORTED_CAPABILITY'].includes(data.code ?? '');
          const changedSource = data.ok && old && data.readSession && old !== data.readSession;
          if (changedSource || (invalidated && successful.current.has(bindingId))) {
            runSessionIdRef.current = `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
            setNotice('来源或权限已变化，已清除旧页面并重新读取。历史试算仍使用原快照。');
            // 旧来源的读取记录不能再当作当前桌面的上下文
            readLogRef.current = [];
            onReadLogChangeRef.current?.([]);
            maturityRef.current = {};
            previewReads.current.clear();
            onStatusUpdate({
              source: undefined,
              asOf: undefined,
              timeContext: undefined,
              receivedAt: undefined,
              timeBases: [],
              readMaturity: {}, previewReads: [],
            });
            setGeneration((n) => n + 1);
            return;
          }
          if (previewManifest) updateRead(previewHasData(data), data.upstreamReads);
          // 必需区块：用服务端回包按已确认的映射自己算一遍（实参必须与规格一致才算该区块的读取）
          if (previewManifest && data.ok) {
            const op = previewManifest.operations.find((o) => o.id === bindingId);
            for (const block of previewManifest.blocks ?? []) {
              if (!op || op.worldId !== block.worldId || op.operationId !== block.operationId) continue;
              if (JSON.stringify(sortedParams(msg.payload?.params)) !== JSON.stringify(sortedParams(block.arguments))) continue;
              hostBlocks.current.set(block.id, desktopBlockEngine.evaluateBlock(block, desktopBlockEngine.buildRoot(data)));
            }
            publishBlockChecks();
          }
          if (data.ok && data.worldId && data.readSession) {
            sessions.current.set(data.worldId, data.readSession);
            successful.current.add(bindingId);
            if (data.sourceChanged) setNotice('当前来源与确认基线不同。实时桌面使用当前来源，历史证据保持不变。');
            const params: Record<string, unknown> = msg.payload?.params && typeof msg.payload.params === 'object' ? msg.payload.params : {};
            // 读单个对象时回包仍带每页条数，但不存在“更多”
            const partial = data.dryRun || declared?.mode === 'observe_get' ? null : desktopBlockEngine.readCoverage(data, params);
            // 没有要说明的也记一笔（text 为 null），用来替换上一次读取留下的提示
            if (!data.dryRun) {
              const text = canvasText(partial, readByListBlock((previewManifest ?? targetVersion?.manifest)?.blocks, declared, params));
              setCoverage((prev) => recordCoverage(prev, { bindingId, label: declared?.label || bindingId, params, text, at: Date.now() }));
            }
            const entry: EvidenceEntry = { bindingId, source: String(data.source ?? data.worldId),
              evidence: [describeEvidence(data), partial?.text].filter(Boolean).join(' · '),
              truncated: data.truncated === true, ...(partial ? { partial: partial.kind } : {}), scoped: Boolean(data.scope?.limits.length) };
            evidenceRef.current = { ...evidenceRef.current, [bindingId]: entry };
            onStatusUpdate({ evidence: Object.values(evidenceRef.current) });
            // 成熟度取服务端返回的值；缺失或不认识按"未验证"，不猜成已验证
            const maturity = normalizeMaturity(data.maturity);
            if (maturityRef.current[bindingId] !== maturity) {
              maturityRef.current = { ...maturityRef.current, [bindingId]: maturity };
              onStatusUpdate({ readMaturity: maturityRef.current });
            }
            // 运行态才记录；设计预览是无状态的原型，不属于使用现场
            if (!previewManifest && !data.dryRun) {
              readLogRef.current = appendReadRecord(
                readLogRef.current,
                buildReadRecord(bindingId, sanitizeScalarParams(data.resolvedArguments ?? msg.payload?.params), data),
              );
              onReadLogChangeRef.current?.(readLogRef.current);
            }
          }
          if (data.code === DESKTOP_WRITE_NOT_ENABLED_CODE && typeof data.error === 'string') {
            setWriteNotice(data.error);
          }
          if (data.dryRun && data.payloadPreview) {
            onDryRunPreview?.(data.payloadPreview);
          }
          if (data.as_of || data.source || data.time_context || data.received_at) {
            onStatusUpdate({
              asOf: data.as_of,
              source: data.source,
              timeContext: parseTimeContextWire(data.time_context) ?? undefined,
              receivedAt: data.received_at,
            });
          }
          // 来源在读取结果里声明了时间基（如 run_virtual_minute）：由外壳在副顶栏固定显示，
          // 不依赖模型生成的页面有没有写出来。只认服务端返回的结果，页面伪造不了。
          const basis = extractTimeBasis(data);
          if (basis) {
            timeBasesRef.current = mergeTimeBases(timeBasesRef.current, basis);
            onStatusUpdate({ timeBases: timeBasesRef.current });
          } else if (data.ok && data.worldId) {
            timeBasesRef.current = timeBasesRef.current.filter((item) => item.worldId !== data.worldId);
            onStatusUpdate({ timeBases: timeBasesRef.current });
          }
          if (data.ok) setDiagnostic(null);
          else if (data.code !== DESKTOP_WRITE_NOT_ENABLED_CODE) setDiagnostic({
            traceId: canvasTraceId, message: data.error || '桌面读取失败',
          });
          reply(msg.reqId, data);
        } catch {
          updateRead(false);
          reportDesktopStage(canvasTraceId, 'bridge_network', invokeStartedAt);
          setDiagnostic({ traceId: canvasTraceId, message: '无法连接 AgentPod 桥接接口' });
          reply(msg.reqId, { ok: false, code: 'NETWORK_ERROR', error: '无法连接 AgentPod 桥接接口' });
        }
        return;
      }

      if (msg.type === 'navigate') {
        const rawReq = (msg.payload || {}) as DesktopNavigationRequest;
        const cleanParams = sanitizeScalarParams(rawReq.params);
        const matches = findMatchingDesktops(
          allDesktops,
          { targetDesktopId: rawReq.targetDesktopId, intent: rawReq.intent, params: cleanParams },
          desktop.id,
        );
        if (matches.length === 0) {
          const err = '未找到匹配的可跳转工作桌面（请检查目标桌面是否已声明接收参数或意图）';
          onNavigateError(err);
          reply(msg.reqId, { ok: false, error: err });
          return;
        }
        if (matches.length === 1) {
          onNavigateDesktop(matches[0], cleanParams);
          reply(msg.reqId, { ok: true, targetDesktopId: matches[0].id });
          return;
        }
        onPickNavigationCandidate(matches, cleanParams);
        reply(msg.reqId, { ok: true, pendingSelection: true });
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [
    bridgeToken,
    canvasTraceId,
    canvasStartedAt,
    desktop.id,
    viewMode,
    previewManifest,
    allDesktops,
    onStatusUpdate,
    onRuntimeError,
    onDryRunPreview,
    onNavigateDesktop,
    onPickNavigationCandidate,
    onNavigateError,
  ]);

  // 推送跨桌面联动参数更新
  useEffect(() => {
    if (!tabState.paramsRevision || !iframeRef.current?.contentWindow) return;
    iframeRef.current.contentWindow.postMessage(
      { __agentpodHost: true, token: bridgeToken, type: 'params_changed', params: tabState.params ?? {} },
      '*',
    );
  }, [tabState.paramsRevision, tabState.params, bridgeToken]);

  // 推送手动或切回刷新信号
  useEffect(() => {
    if (refreshSeq === 0 || !iframeRef.current?.contentWindow) return;
    iframeRef.current.contentWindow.postMessage(
      { __agentpodHost: true, token: bridgeToken, type: 'refresh' },
      '*',
    );
  }, [refreshSeq, bridgeToken]);

  if (!targetVersion) {
    return (
      <div className="h-full flex items-center justify-center text-sm text-slate-500 bg-slate-50">
        当前模式没有可展示的版本内容
      </div>
    );
  }

  return (
    <div ref={wrapperRef} className="relative w-full h-full flex flex-col">
      {notice && <div role="status" className="px-3 py-1 text-xs bg-amber-50 text-amber-900">{notice}</div>}
      {coverageLines(coverage).length > 0 && (
        <div role="status" data-testid="desktop-partial-notice" className="px-3 py-1 text-xs bg-amber-50 text-amber-900 border-b border-amber-200">
          {coverageLines(coverage).map((line) => <div key={line}>{line}</div>)}
        </div>
      )}
      {diagnostic?.traceId === canvasTraceId && (
        <div role="status" className="px-3 py-1 text-xs bg-amber-50 text-amber-900">
          {diagnostic.message}（追踪编号：{canvasTraceId}）
        </div>
      )}
      <iframe
        onLoad={() => {
          canvasDone.current = canvasStartedAt;
          reportDesktopStage(canvasTraceId, 'canvas_ready', canvasStartedAt);
        }}
        ref={iframeRef}
        key={bridgeToken}
        title={desktop.name}
        srcDoc={wrappedHtml}
        sandbox="allow-scripts"
        className="w-full flex-1 min-h-0 border-0 bg-white block"
      />
      {selectionAsk && (
        <button
          type="button"
          data-testid="desktop-selection-ask"
          // mousedown 默认会让 iframe 失焦并清掉选区，按钮点下去之前选区要保持
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            onQuote?.(selectionAsk.quote);
            setSelectionAsk(null);
          }}
          style={{ left: selectionAsk.left, top: selectionAsk.top }}
          className="absolute z-20 h-7 rounded-md bg-blue-600 px-2.5 text-xs font-medium text-white shadow-md hover:bg-blue-700"
        >
          问问这个
        </button>
      )}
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
