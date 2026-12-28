import { HOME_ID } from '../shared/componentDraft';
/** 进入工作桌面：默认打开哪个桌面、待加入的组件草稿与布局预览、运行桌面的全屏。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useComponentDraft } from '../components/ComponentDraft';
import { decideDesktopEntry } from '../shared/desktopEntry';
import { historySessions } from '../shared/desktopHistory';
import type { LayoutCommand } from '../shared/desktopIntent';
import type { ChatSession } from '../shared/types';
import { pickSuggestions } from '../shared/desktopSuggestions';
import { useDesktopSuggestions } from './useDesktopSuggestions';
import type { DesktopStore } from './useDesktopStore';

export type DesktopEntry = ReturnType<typeof useDesktopEntry>;

export function useDesktopEntry({
  sessions,
  desk,
  activeRuntimeDesktopId,
  designTarget,
  hasUsableAssets,
  assetCenterOpen,
  handleOpenDesktopTab,
  setBannerError,
}: {
  sessions: ChatSession[];
  desk: DesktopStore;
  activeRuntimeDesktopId: string | null;
  designTarget?: string;
  hasUsableAssets: boolean;
  /** 资产中心盖在首页上；关闭后重新核对，刚接入或关闭的来源才会反映出来 */
  assetCenterOpen: boolean;
  handleOpenDesktopTab: (desktopId: string) => void;
  setBannerError: (text: string | null) => void;
}) {
  const {
    sidebarMode,
    setSidebarMode,
    desktops,
    desktopsLoaded,
    desktopListStatus,
    lastRuntimeDesktopId,
    activeDesktopTabId,
  } = desk;
  const pendingDesktopEntryRef = useRef(false);
  const [previewLayout, setPreviewLayout] = useState<boolean | LayoutCommand>(false);
  const [historyRequest, setHistoryRequest] = useState<string | null>(null);
  const [historyOff, setHistoryOff] = useState(() => {
    try {
      return localStorage.getItem('desktop-history-off') === '1';
    } catch {
      return true;
    }
  });
  const historyAvailable = useMemo(() => historySessions(sessions, historyOff).length > 0, [sessions, historyOff]);
  const draftState = useComponentDraft(
    sidebarMode === 'desktop' ? activeRuntimeDesktopId || designTarget || '' : '',
    sidebarMode === 'desktop' || historyRequest !== null || !!previewLayout,
    sidebarMode==='desktop' && activeRuntimeDesktopId===HOME_ID
  );
  const [showDraft, setShowDraft] = useState(false);
  const draftCount = draftState.draft?.items.length ?? 0;
  useEffect(() => {
    setShowDraft(false);
    setPreviewLayout(false);
  }, [sidebarMode, activeRuntimeDesktopId, designTarget]);
  // 只在没有桌面可打开的首页才核对，不为正常使用增加来源读取
  const suggestions = useDesktopSuggestions(
    sidebarMode === 'desktop' && desktopListStatus === 'ready' && desktops.length === 0 && !assetCenterOpen
  );
  const suggestionCount = typeof suggestions === 'string' ? 0 : pickSuggestions(suggestions).total;
  const desktopEntryDecision = useMemo(
    () =>
      decideDesktopEntry({
        listStatus: desktopListStatus,
        desktops,
        lastRuntimeId: lastRuntimeDesktopId,
        drafts: {
          historyAvailable,
          personalizationOff: historyOff,
          componentCount: draftCount,
          usableAssets: hasUsableAssets,
          suggestionCount,
        },
      }),
    [
      historyAvailable,
      historyOff,
      draftCount,
      desktopListStatus,
      desktops,
      lastRuntimeDesktopId,
      hasUsableAssets,
      suggestionCount,
    ]
  );

  const enterDefaultDesktopOrCreate = useCallback(() => {
    if (activeDesktopTabId) return;
    if (desktopEntryDecision.kind === 'loading' || desktopEntryDecision.kind === 'failed') return;
    if (lastRuntimeDesktopId === HOME_ID) handleOpenDesktopTab(HOME_ID);
    else if (desktopEntryDecision.kind === 'run') {
      handleOpenDesktopTab(desktopEntryDecision.desktopId);
    }
  }, [activeDesktopTabId, desktopEntryDecision, handleOpenDesktopTab, lastRuntimeDesktopId]);

  useEffect(() => {
    if (pendingDesktopEntryRef.current && desktopsLoaded && sidebarMode === 'desktop') {
      pendingDesktopEntryRef.current = false;
      enterDefaultDesktopOrCreate();
    }
  }, [desktopsLoaded, sidebarMode, enterDefaultDesktopOrCreate]);

  useEffect(() => {
    if (sidebarMode !== 'desktop' || activeDesktopTabId) return;
    if (desktopEntryDecision.kind === 'run') enterDefaultDesktopOrCreate();
  }, [sidebarMode, activeDesktopTabId, desktopEntryDecision, enterDefaultDesktopOrCreate]);

  // 运行桌面的两档显示：默认保留左侧栏和顶部标签栏；点标签栏最右侧按钮才进入完整全屏。
  // 全屏只决定“画不画”侧栏，不改 sidebarOpen / sidebarWidth，退出后用户原有偏好自然还在。
  const [desktopFullscreenWanted, setDesktopFullscreen] = useState(false);
  const runningDesktopShown = sidebarMode === 'desktop' && Boolean(activeRuntimeDesktopId);
  const desktopFullscreen = desktopFullscreenWanted && runningDesktopShown;
  // 离开运行桌面（回会话、切到设计标签、关掉最后一个标签）即退出，下次打开仍是默认档
  useEffect(() => {
    if (!runningDesktopShown) setDesktopFullscreen(false);
  }, [runningDesktopShown]);

  const changeSidebarMode = (nextMode: 'sessions' | 'desktop') => {
    setSidebarMode(nextMode);
    if (nextMode === 'desktop') {
      if (desktopsLoaded) {
        enterDefaultDesktopOrCreate();
      } else {
        pendingDesktopEntryRef.current = true;
      }
    }
  };

  /** 是否把历史会话用于桌面建议；存在本地 */
  const changeHistoryOff = (off: boolean) => {
    setHistoryOff(off);
    try {
      localStorage.setItem('desktop-history-off', off ? '1' : '0');
    } catch {
      setBannerError('偏好仅本次有效');
    }
  };

  return {
    openCreatedDesktop: (id: string, cleanupFailed?: boolean) => {
      handleOpenDesktopTab(id);
      if (cleanupFailed) setBannerError('桌面已创建，原草稿未清理，请勿重复创建。');
    },
    changeSidebarMode,
    desktopEntryDecision,
    suggestions,
    suggestionCount,
    desktopFullscreen,
    setDesktopFullscreen,
    historyOff,
    changeHistoryOff,
    historyRequest,
    setHistoryRequest,
    draftState,
    draftCount,
    showDraft,
    setShowDraft,
    previewLayout,
    setPreviewLayout,
  };
}
