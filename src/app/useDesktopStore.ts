import { HOME_ID } from '../shared/componentDraft';
/** 工作桌面的数据与标签：桌面清单、详情、已打开的标签。只负责持有和加载，操作在 useDesktopTabs / useDesktopDesign。 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { isCurrentDesktopListRequest } from '../shared/desktopEntry';
import { DESKTOP_TRACE_HEADER, newDesktopTraceId, reportDesktopStage } from '../shared/desktopTelemetry';
import type { DesktopSummary, DesktopTabState, OperationsDesktop } from '../shared/desktopTypes';

export type DesktopStore = ReturnType<typeof useDesktopStore>;

export function useDesktopStore() {
  const [sidebarMode, setSidebarMode] = useState<'sessions' | 'desktop'>('sessions');
  const [desktops, setDesktops] = useState<DesktopSummary[]>([]);
  const [desktopsLoaded, setDesktopsLoaded] = useState(false);
  const [archivedDesktopCount, setArchivedDesktopCount] = useState(0);
  const desktopLoadRequests = useRef(new Map<string, string>());
  const desktopListRequestRef = useRef('');
  const [desktopListFailure, setDesktopListFailure] = useState<{ traceId: string; error: string } | null>(null);
  const [lastRuntimeDesktopId, setLastRuntimeDesktopId] = useState<string | null>(() => {
    try {
      return localStorage.getItem('agentpod_last_runtime_desktop');
    } catch {
      return null;
    }
  });
  const [desktopLoads, setDesktopLoads] = useState<Record<string, { traceId: string; error?: string }>>({});
  const [desktopDetails, setDesktopDetails] = useState<Record<string, OperationsDesktop>>({});
  const [loadingDesktopId, setLoadingDesktopId] = useState<string | null>(null);
  const [openDesktopTabs, setOpenDesktopTabs] = useState<DesktopTabState[]>([]);
  const [activeDesktopTabId, setActiveDesktopTabId] = useState<string | null>(null);
  const [activeDesktopSessionMap, setActiveDesktopSessionMap] = useState<Record<string, string>>({});

  const refreshDesktops = useCallback(async () => {
    const traceId = newDesktopTraceId();
    const startedAt = performance.now();
    desktopListRequestRef.current = traceId;
    setDesktopsLoaded(false);
    try {
      const res = await fetch('/api/desktops', {
        headers: { [DESKTOP_TRACE_HEADER]: traceId },
        signal: AbortSignal.timeout(30_000),
      });
      const data = await res.json();
      if (!isCurrentDesktopListRequest(desktopListRequestRef.current, traceId)) return;
      if (!res.ok || !Array.isArray(data.desktops)) {
        setDesktopListFailure({
          traceId,
          error: typeof data.error === 'string' ? data.error : `加载桌面列表失败（HTTP ${res.status}）`,
        });
        return;
      }
      setDesktopListFailure(null);
      setDesktops(data.desktops as DesktopSummary[]);
      if (typeof data.archivedCount === 'number') {
        setArchivedDesktopCount(data.archivedCount);
      }
    } catch (err) {
      if (!isCurrentDesktopListRequest(desktopListRequestRef.current, traceId)) return;
      const timeout = err instanceof Error && err.name === 'TimeoutError';
      reportDesktopStage(traceId, timeout ? 'load_timeout' : 'load_network', startedAt);
      setDesktopListFailure({ traceId, error: timeout ? '加载桌面列表超时' : '无法加载桌面列表，请检查网络后重试' });
    } finally {
      if (isCurrentDesktopListRequest(desktopListRequestRef.current, traceId)) setDesktopsLoaded(true);
    }
  }, []);

  const loadDesktopDetail = useCallback(async (desktopId: string) => {
    if (desktopId === HOME_ID) return;
    const traceId = newDesktopTraceId();
    const startedAt = performance.now();
    desktopLoadRequests.current.set(desktopId, traceId);
    const isLatest = () => desktopLoadRequests.current.get(desktopId) === traceId;
    let error: string | undefined;
    setLoadingDesktopId(desktopId);
    try {
      const res = await fetch(`/api/desktops/${encodeURIComponent(desktopId)}`, {
        headers: { [DESKTOP_TRACE_HEADER]: traceId },
        signal: AbortSignal.timeout(30_000),
      });
      const data = await res.json();
      if (res.ok && data.desktop) {
        if (isLatest()) setDesktopDetails((prev) => ({ ...prev, [desktopId]: data.desktop as OperationsDesktop }));
      } else {
        error = typeof data.error === 'string' ? data.error : `加载工作桌面失败（HTTP ${res.status}）`;
      }
    } catch (err) {
      const timeout = err instanceof Error && err.name === 'TimeoutError';
      reportDesktopStage(traceId, timeout ? 'load_timeout' : 'load_network', startedAt);
      error = timeout ? '加载工作桌面超时' : '无法加载工作桌面，请检查网络后重试';
    } finally {
      if (isLatest()) {
        desktopLoadRequests.current.delete(desktopId);
        setDesktopLoads((previous) => ({ ...previous, [desktopId]: { traceId, error } }));
        setLoadingDesktopId((cur) => (cur === desktopId ? null : cur));
      }
    }
  }, []);

  // 初始化载入工作桌面清单
  useEffect(() => {
    refreshDesktops();
  }, [refreshDesktops]);

  const desktopListStatus: 'loading' | 'failed' | 'ready' = !desktopsLoaded
    ? 'loading'
    : desktopListFailure
      ? 'failed'
      : 'ready';

  return {
    sidebarMode, setSidebarMode,
    desktops, setDesktops, desktopsLoaded, archivedDesktopCount, setArchivedDesktopCount,
    desktopListFailure, desktopListStatus, refreshDesktops,
    lastRuntimeDesktopId, setLastRuntimeDesktopId,
    desktopLoads, desktopDetails, setDesktopDetails, loadingDesktopId, loadDesktopDetail,
    openDesktopTabs, setOpenDesktopTabs, activeDesktopTabId, setActiveDesktopTabId,
    activeDesktopSessionMap, setActiveDesktopSessionMap,
  };
}
