/** 会话列表操作：新建、采用对照一侧、置顶、归档、改名与删除。 */
import React from 'react';
import { DEFAULT_CONTEXT_CONFIG } from '../components/ContextDrawer';
import { getDesktopTabKey, type DesktopTabState } from '../shared/desktopTypes';
import { adoptExperimentSide } from '../shared/experiment';
import type { ChatSession, GatewaySettings } from '../shared/types';
import { createEmptySession } from './appStorage';

/** 由 App 传入的状态与函数 */
interface SessionActionsDeps {
  setSessions: React.Dispatch<React.SetStateAction<ChatSession[]>>;
  setActiveSessionId: React.Dispatch<React.SetStateAction<string>>;
  setEditingHeaderTitle: React.Dispatch<React.SetStateAction<boolean>>;
  setBannerError: (text: string | null) => void;
  settings: GatewaySettings;
  updateSession: (sessionId: string, updater: (prev: ChatSession) => ChatSession, touchTimestamp?: boolean) => void;
  setDrafts: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  setOpenDesktopTabs: React.Dispatch<React.SetStateAction<DesktopTabState[]>>;
  setActiveDesktopTabId: React.Dispatch<React.SetStateAction<string | null>>;
  activeSessionId: string;
}

/** 会话列表的各项操作 */
export function useSessionActions(deps: SessionActionsDeps) {
  const {
    setSessions,
    setActiveSessionId,
    setEditingHeaderTitle,
    setBannerError,
    settings,
    updateSession,
    setDrafts,
    setOpenDesktopTabs,
    setActiveDesktopTabId,
    activeSessionId,
  } = deps;

  const createAndActivateNewSession = (title = '新会话'): ChatSession => {
    const newSess = createEmptySession(title);
    setSessions((prev) => [newSess, ...prev]);
    setActiveSessionId(newSess.id);
    setEditingHeaderTitle(false);
    setBannerError(null);
    return newSess;
  };

  /** 新建对照实验会话：和"新会话"一样立刻进入，配置直接嵌在会话开头，没有弹窗 */
  const createAndActivateCompareSession = () => {
    const compareSess: ChatSession = {
      ...createEmptySession('对照实验'),
      mode: 'compare',
      compareExperiments: [],
    };
    setSessions((prev) => [compareSess, ...prev]);
    setActiveSessionId(compareSess.id);
    setEditingHeaderTitle(false);
    setBannerError(null);
  };

  /**
   * 采用对照实验的某一侧并继续：新建一个普通（单栏）会话，带上问题与该侧的回答作为历史，
   * 该侧设置与全局不同时作为会话级覆盖；附件沿用，提示追加转成会话规则。
   * 原对照会话原样保留，另一侧的结果只留在实验卡里，不带入新会话。
   */
  const handleAdoptSide = (sourceSession: ChatSession, expId: string, side: 'a' | 'b') => {
    const idx = (sourceSession.compareExperiments ?? []).findIndex((e) => e.id === expId);
    const exp = sourceSession.compareExperiments?.[idx];
    if (!exp) return;
    const result = adoptExperimentSide(exp, side, {
      sessionId: sourceSession.id,
      experimentIndex: idx + 1,
      globalSettings: settings,
      newId: () => `m_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    });
    if (!result.ok) {
      setBannerError(`无法采用：${result.reason}`);
      return;
    }
    const routeTraceId = (side === 'a' ? exp.responseA : exp.responseB).routeTraceId;
    if (routeTraceId) void fetch('/api/routing/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ traceId: routeTraceId, action: 'adopted' }),
    }).catch(() => {});
    const { adopted } = result;
    const base = createEmptySession(exp.userMessage.content.trim().slice(0, 24) || '对照实验后续');
    const baseCtx = sourceSession.contextConfig || DEFAULT_CONTEXT_CONFIG;
    const newSess: ChatSession = {
      ...base,
      workbook: sourceSession.workbook,
      documents: sourceSession.documents,
      contextConfig: {
        ...baseCtx,
        customInstructions: [baseCtx.customInstructions.trim(), adopted.instructions].filter(Boolean).join('\n\n'),
      },
      messages: adopted.messages,
      tokenUsage: adopted.usage ?? base.tokenUsage,
      settingsOverride: adopted.settingsOverride,
      adoptedFrom: adopted.adoptedFrom,
    };
    // 在原实验上记下"已采用"，卡片据此显示；新会话排在最前并激活
    updateSession(
      sourceSession.id,
      (s) => ({
        ...s,
        compareExperiments: (s.compareExperiments ?? []).map((e) => (e.id === expId ? { ...e, adopted: { side, sessionId: newSess.id } } : e)),
      }),
      false
    );
    setSessions((prev) => [newSess, ...prev]);
    setActiveSessionId(newSess.id);
    setEditingHeaderTitle(false);
    setBannerError(null);
  };

  const handleDeleteSession = (sessionId: string) => {
    // 会话删除后同步清理其输入草稿
    setDrafts((prev) => {
      if (!(sessionId in prev)) return prev;
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
    setSessions((prev) => {
      const deleted = prev.find((s) => s.id === sessionId);
      const filtered = prev.filter((s) => s.id !== sessionId);
      if (deleted?.scope === 'desktop') {
        if (deleted.mode === 'desktop_design') {
          const designKey = `design:${sessionId}`;
          setOpenDesktopTabs((tabs) => {
            const idx = tabs.findIndex((t) => getDesktopTabKey(t) === designKey);
            const nextTabs = tabs.filter((t) => getDesktopTabKey(t) !== designKey);
            setActiveDesktopTabId((cur) => {
              if (cur !== designKey) return cur;
              if (nextTabs.length === 0) return null;
              return getDesktopTabKey(nextTabs[Math.min(idx, nextTabs.length - 1)]);
            });
            return nextTabs;
          });
        }
        return filtered;
      }
      const generalRemaining = filtered.filter((s) => s.scope !== 'desktop');
      if (generalRemaining.length === 0) {
        const fresh = createEmptySession('新会话');
        setActiveSessionId(fresh.id);
        return [fresh, ...filtered];
      }
      if (sessionId === activeSessionId) {
        const nextPick = generalRemaining.find((s) => !s.archived) || generalRemaining[0];
        setActiveSessionId(nextPick.id);
      }
      return filtered;
    });
  };

  const handleTogglePin = (sessionId: string) => {
    updateSession(sessionId, (s) => ({ ...s, pinned: !s.pinned }), false);
  };

  const handleToggleArchive = (sessionId: string) => {
    setSessions((prev) => {
      const next = prev.map((s) =>
        s.id === sessionId ? { ...s, archived: !s.archived, pinned: s.archived ? s.pinned : false } : s
      );
      if (sessionId === activeSessionId) {
        const nextActive = next.find((s) => !s.archived);
        if (nextActive) {
          setActiveSessionId(nextActive.id);
        } else {
          const fresh = createEmptySession('新会话');
          setActiveSessionId(fresh.id);
          return [fresh, ...next];
        }
      }
      return next;
    });
  };

  const handleRenameSession = (sessionId: string, nextTitle: string) => {
    updateSession(
      sessionId,
      (s) => ({ ...s, title: nextTitle, titleAutoGenerated: true }),
      false
    );
  };

  return {
    createAndActivateNewSession,
    createAndActivateCompareSession,
    handleTogglePin,
    handleToggleArchive,
    handleRenameSession,
    handleDeleteSession,
    handleAdoptSide,
  };
}
