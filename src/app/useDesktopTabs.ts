/** 工作桌面的标签页与桌面管理：打开、关闭、置顶、归档、恢复、删除。 */
import React, { useCallback } from 'react';
import {
  getDesktopTabKey,
  type DesktopSummary,
  type DesktopTabState,
  type OperationsDesktop,
} from '../shared/desktopTypes';
import type { ChatSession } from '../shared/types';
import { createEmptySession } from './appStorage';

/** 由 App 传入的状态与函数 */
interface DesktopTabsDeps {
  setSidebarMode: React.Dispatch<React.SetStateAction<"desktop" | "sessions">>;
  setActiveDesktopTabId: React.Dispatch<React.SetStateAction<string | null>>;
  setLastRuntimeDesktopId: React.Dispatch<React.SetStateAction<string | null>>;
  setOpenDesktopTabs: React.Dispatch<React.SetStateAction<DesktopTabState[]>>;
  loadDesktopDetail: (desktopId: string) => Promise<void>;
  sessions: ChatSession[];
  openDesktopTabs: DesktopTabState[];
  setDesktopDetails: React.Dispatch<React.SetStateAction<Record<string, OperationsDesktop>>>;
  setArchivedDesktopCount: React.Dispatch<React.SetStateAction<number>>;
  setDesktops: React.Dispatch<React.SetStateAction<DesktopSummary[]>>;
  desktops: DesktopSummary[];
  setSessions: React.Dispatch<React.SetStateAction<ChatSession[]>>;
  setActiveDesktopSessionMap: React.Dispatch<React.SetStateAction<Record<string, string>>>;
}

/** 桌面标签与桌面管理操作 */
export function useDesktopTabs(deps: DesktopTabsDeps) {
  const {
    setSidebarMode,
    setActiveDesktopTabId,
    setLastRuntimeDesktopId,
    setOpenDesktopTabs,
    loadDesktopDetail,
    sessions,
    openDesktopTabs,
    setDesktopDetails,
    setArchivedDesktopCount,
    setDesktops,
    desktops,
    setSessions,
    setActiveDesktopSessionMap,
  } = deps;

  const handleOpenDesktopTab = useCallback(
    (
      desktopId: string,
      opts?: { params?: Record<string, string | number | boolean>; sourceDesktop?: DesktopSummary }
    ) => {
      setSidebarMode('desktop');
      setActiveDesktopTabId(desktopId);
      setLastRuntimeDesktopId(desktopId);
      try {
        localStorage.setItem('agentpod_last_runtime_desktop', desktopId);
      } catch {
        // 隐私模式下忽略
      }
      setOpenDesktopTabs((prev) => {
        const existing = prev.find((t) => getDesktopTabKey(t) === desktopId);
        if (existing) {
          return prev.map((t) =>
            getDesktopTabKey(t) === desktopId
              ? {
                  ...t,
                  ...(opts?.params
                    ? { params: opts.params, paramsRevision: (t.paramsRevision ?? 0) + 1 }
                    : {}),
                  ...(opts?.sourceDesktop
                    ? {
                        sourceDesktopId: opts.sourceDesktop.id,
                        sourceDesktopName: opts.sourceDesktop.name,
                      }
                    : {}),
                }
              : t
          );
        }
        return [
          ...prev,
          {
            desktopId,
            tabId: desktopId,
            kind: 'desktop',
            params: opts?.params,
            sourceDesktopId: opts?.sourceDesktop?.id,
            sourceDesktopName: opts?.sourceDesktop?.name,
            paramsRevision: opts?.params ? 1 : 0,
          },
        ];
      });
      void loadDesktopDetail(desktopId);
    },
    [loadDesktopDetail]
  );

  const handleOpenDesignSessionTab = useCallback(
    (sessionId: string) => {
      const target = sessions.find((s) => s.id === sessionId);
      const tabKey = `design:${sessionId}`;
      setSidebarMode('desktop');
      setActiveDesktopTabId(tabKey);
      setOpenDesktopTabs((prev) => {
        if (prev.some((t) => getDesktopTabKey(t) === tabKey)) return prev;
        return [
          ...prev,
          {
            desktopId: target?.desktopId || '',
            tabId: tabKey,
            kind: 'design',
            designSessionId: sessionId,
          },
        ];
      });
      const targetDeskId = target?.desktopDesignConfig?.targetDesktopId;
      if (targetDeskId) {
        void loadDesktopDetail(targetDeskId);
      }
    },
    [sessions, loadDesktopDetail]
  );

  const handleSelectWorkspaceTab = useCallback(
    (tabKey: string) => {
      setSidebarMode('desktop');
      setActiveDesktopTabId(tabKey);
      const tab = openDesktopTabs.find((t) => getDesktopTabKey(t) === tabKey);
      if (tab && tab.kind !== 'design' && tab.desktopId) {
        void loadDesktopDetail(tab.desktopId);
      }
    },
    [openDesktopTabs, loadDesktopDetail]
  );

  const handleCloseDesktopTab = useCallback((tabKey: string) => {
    setOpenDesktopTabs((prev) => {
      const idx = prev.findIndex((t) => getDesktopTabKey(t) === tabKey);
      const next = prev.filter((t) => getDesktopTabKey(t) !== tabKey);
      setActiveDesktopTabId((cur) => {
        if (cur !== tabKey) return cur;
        if (next.length === 0) return null;
        return getDesktopTabKey(next[Math.min(idx, next.length - 1)]);
      });
      return next;
    });
  }, []);

  const handleDesktopMutated = useCallback((updated: OperationsDesktop, nextArchivedCount?: number) => {
    setDesktopDetails((prev) => ({ ...prev, [updated.id]: updated }));
    if (typeof nextArchivedCount === 'number') {
      setArchivedDesktopCount(nextArchivedCount);
    }
    if (updated.archived) {
      setDesktops((prev) => prev.filter((d) => d.id !== updated.id));
      return;
    }
    const active = updated.versions.find((v) => v.id === updated.activeVersionId) ?? null;
    const manifest = active?.manifest;
    const summary: DesktopSummary = {
      id: updated.id,
      name: updated.name,
      description: updated.description,
      category: updated.category,
      pinned: updated.pinned,
      builtInSample: updated.builtInSample,
      archived: false,
      activeVersionId: updated.activeVersionId,
      activeVersionNumber: active?.versionNumber ?? null,
      activeVersionStarred: Boolean(active?.starred),
      hasWriteOps: Boolean(manifest?.operations.some((o) => o.access === 'write')),
      worldIds: manifest?.worldIds ?? [],
      intents: manifest?.intents ?? [],
      acceptsParams: manifest?.acceptsParams ?? [],
      versionCount: updated.versions.length,
      updatedAt: updated.updatedAt,
    };
    setDesktops((prev) => {
      const exists = prev.some((d) => d.id === updated.id);
      return exists ? prev.map((d) => (d.id === updated.id ? summary : d)) : [summary, ...prev];
    });
  }, []);

  const handleTogglePinDesktop = async (desktopId: string) => {
    const target = desktops.find((d) => d.id === desktopId);
    if (!target) return;
    try {
      const res = await fetch(`/api/desktops/${encodeURIComponent(desktopId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pinned: !target.pinned }),
      });
      const data = await res.json();
      if (res.ok && data.desktop) handleDesktopMutated(data.desktop as OperationsDesktop);
    } catch {
      // Ignore
    }
  };

  const handleArchiveDesktop = async (desktopId: string) => {
    const res = await fetch(`/api/desktops/${encodeURIComponent(desktopId)}/archive`, {
      method: 'POST',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '归档桌面失败');
    if (typeof data.archivedCount === 'number') {
      setArchivedDesktopCount(data.archivedCount);
    } else {
      setArchivedDesktopCount((n) => n + 1);
    }
    setDesktops((prev) => prev.filter((d) => d.id !== desktopId));
    setDesktopDetails((prev) => {
      const next = { ...prev };
      delete next[desktopId];
      return next;
    });
    handleCloseDesktopTab(desktopId);
  };

  const handleRestoreArchivedDesktop = async (desktopId: string, openAfterRestore: boolean) => {
    const res = await fetch(`/api/desktops/${encodeURIComponent(desktopId)}/restore`, {
      method: 'POST',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.desktop) throw new Error(data.error || '恢复桌面失败');
    handleDesktopMutated(
      data.desktop as OperationsDesktop,
      typeof data.archivedCount === 'number' ? data.archivedCount : undefined,
    );
    if (openAfterRestore) {
      handleOpenDesktopTab((data.desktop as OperationsDesktop).id);
    }
  };

  const handleDeleteDesktop = async (desktopId: string) => {
    const res = await fetch(`/api/desktops/${encodeURIComponent(desktopId)}`, { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '删除桌面失败');
    if (typeof data.archivedCount === 'number') {
      setArchivedDesktopCount(data.archivedCount);
    }
    setDesktops((prev) => prev.filter((d) => d.id !== desktopId));
    setDesktopDetails((prev) => {
      const next = { ...prev };
      delete next[desktopId];
      return next;
    });
    handleCloseDesktopTab(desktopId);
  };

  const createDesktopSessionFor = (desktop: Pick<OperationsDesktop, 'id' | 'name'>): ChatSession => {
    const sess = createEmptySession(`${desktop.name} · 专属会话`, {
      scope: 'desktop',
      desktopId: desktop.id,
    });
    setSessions((prev) => [sess, ...prev]);
    setActiveDesktopSessionMap((prev) => ({ ...prev, [desktop.id]: sess.id }));
    return sess;
  };

  return {
    handleDesktopMutated,
    handleOpenDesktopTab,
    handleTogglePinDesktop,
    createDesktopSessionFor,
    handleOpenDesignSessionTab,
    handleSelectWorkspaceTab,
    handleCloseDesktopTab,
    handleArchiveDesktop,
    handleDeleteDesktop,
    handleRestoreArchivedDesktop,
  };
}
