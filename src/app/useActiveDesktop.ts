/** 当前标签对应的桌面、设计会话和桌面会话（全部由清单与会话推算，不另存状态）。 */
import { useMemo } from 'react';
import { getDesktopTabKey } from '../shared/desktopTypes';
import type { ChatSession } from '../shared/types';
import type { DesktopStore } from './useDesktopStore';

export type ActiveDesktop = ReturnType<typeof useActiveDesktop>;

export function useActiveDesktop(
  sessions: ChatSession[],
  { openDesktopTabs, activeDesktopTabId, desktopDetails, activeDesktopSessionMap }: DesktopStore,
) {
  const activeDesktopTabObj = useMemo(
    () => openDesktopTabs.find((t) => getDesktopTabKey(t) === activeDesktopTabId) ?? null,
    [openDesktopTabs, activeDesktopTabId]
  );

  const activeRuntimeDesktopId =
    activeDesktopTabObj && activeDesktopTabObj.kind !== 'design'
      ? activeDesktopTabObj.desktopId
      : null;

  const activeDesignSessionId =
    activeDesktopTabObj?.kind === 'design' ? activeDesktopTabObj.designSessionId ?? null : null;

  const activeDesktop = activeRuntimeDesktopId ? desktopDetails[activeRuntimeDesktopId] ?? null : null;

  const activeDesktopSessions = useMemo(
    () =>
      activeRuntimeDesktopId
        ? sessions.filter(
            (s) => s.scope === 'desktop' && s.mode !== 'desktop_design' && s.desktopId === activeRuntimeDesktopId
          )
        : [],
    [sessions, activeRuntimeDesktopId]
  );

  const sidebarDesktopSessions = useMemo(
    () =>
      sessions.filter(
        (s) =>
          s.scope === 'desktop' &&
          (s.mode === 'desktop_design' ||
            (activeRuntimeDesktopId && s.desktopId === activeRuntimeDesktopId))
      ),
    [sessions, activeRuntimeDesktopId]
  );

  const activeDesktopSession = useMemo(() => {
    if (!activeRuntimeDesktopId) return null;
    const mappedId = activeDesktopSessionMap[activeRuntimeDesktopId];
    return (
      activeDesktopSessions.find((s) => s.id === mappedId) ||
      activeDesktopSessions.find((s) => !s.archived) ||
      null
    );
  }, [activeRuntimeDesktopId, activeDesktopSessionMap, activeDesktopSessions]);

  const activeDesignSessionObj = activeDesignSessionId
    ? sessions.find((s) => s.id === activeDesignSessionId) ?? null
    : null;

  return {
    activeRuntimeDesktopId, activeDesignSessionId, activeDesktop, activeDesktopSessions,
    sidebarDesktopSessions, activeDesktopSession, activeDesignSessionObj,
  };
}
