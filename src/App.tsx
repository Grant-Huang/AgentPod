import { ComponentActions, useComponentDraft } from './components/ComponentDraft';
import { HOME_ID, homeSummary } from './shared/componentDraft';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionBoot } from './app/SessionLoader';
import { useActiveDesktop } from './app/useActiveDesktop';
import { useAttachments } from './app/useAttachments';
import { useCatalog } from './app/useCatalog';
import { useComposer } from './app/useComposer';
import { useConversationViewport } from './app/useConversationViewport';
import { useDesktopDesign } from './app/useDesktopDesign';
import { useDesktopEntry } from './app/useDesktopEntry';
import { useDesktopStore } from './app/useDesktopStore';
import { useDesktopTabs } from './app/useDesktopTabs';
import { useExperimentDraft } from './app/useExperimentDraft';
import { useExperiments } from './app/useExperiments';
import { useFileUpload } from './app/useFileUpload';
import { useOpenArtifact } from './app/useOpenArtifact';
import { usePreferences } from './app/usePreferences';
import { useSampleSession } from './app/useSampleSession';
import { useSendMessage } from './app/useSendMessage';
import { useSessionActions } from './app/useSessionActions';
import { useSessionStore } from './app/useSessionStore';
import { useSessionTitles } from './app/useSessionTitles';
import { useSettingsSurfaces } from './app/useSettingsSurfaces';
import { useShiftLine } from './app/useShiftLine';
import { useTaskTracking } from './app/useTaskTracking';
import { useUsageStats } from './app/useUsageStats';
import { ChatHistorySidebar } from './components/ChatHistorySidebar';
import { CollapsedSidebarPeek } from './components/CollapsedSidebarPeek';
import { DEFAULT_CONTEXT_CONFIG } from './components/ContextDrawer';
import { DesktopArchiveModal } from './components/DesktopArchiveModal';
import { DesktopDraftOverlays, DesktopPane } from './components/DesktopPane';
import { DesktopRemoveModal } from './components/DesktopRemoveModal';
import { FileDropZone } from './components/FileDropZone';
import type { HeaderToastMessage } from './components/HeaderToast';
import { HeaderActions } from './components/session/HeaderActions';
import { SessionContextDrawer } from './components/session/SessionContextDrawer';
import { SessionWorkspace } from './components/session/SessionWorkspace';
import { SettingsSurfaces } from './components/SettingsSurfaces';
import { SidebarResizer } from './components/SidebarResizer';
import { useReplyMemory } from './components/useReplyMemory';
import { UserProfileModal } from './components/UserProfileModal';
import { applyAnalysisDraft, type EnterpriseAssetScope } from './shared/analysisCatalog';
import type { DesktopSummary } from './shared/desktopTypes';
import type { ChatSession } from './shared/types';

/** 可编辑上下文的条数：启用的表、文档和自定义指令。 */
function contextItemCount(session: ChatSession | undefined): number {
  const config = session?.contextConfig ?? DEFAULT_CONTEXT_CONFIG;
  return (
    (session?.workbook ? session.workbook.tables.length - (config.disabledTables?.length || 0) : 0) +
    (session?.documents.length ?? 0) +
    (config.customInstructions?.trim() ? 1 : 0)
  );
}

/** 页面组合层：创建各份状态，接好它们之间的依赖，再分给侧栏、会话区、工作桌面和弹窗。具体逻辑在 app/ 与各组件里。 */
export default function App({ boot }: { boot: SessionBoot }) {
  // ───────── 状态：每份数据只有一个持有者 ─────────
  const store = useSessionStore(boot);
  const {
    sessions,
    setSessions,
    activeSessionId,
    setActiveSessionId,
    activeSession,
    updateSession,
    input,
    setInput,
  } = store;
  const prefs = usePreferences();
  const { settings, sidebarOpen, setSidebarOpen, sidebarWidth, setSidebarWidth, expandSidebar } = prefs;
  const { usageStats, resetUsage, recordUsageIntoStats } = useUsageStats(setSessions);
  const catalog = useCatalog();
  const { cognition } = catalog;
  const desk = useDesktopStore();
  const { sidebarMode, setSidebarMode, desktops, archivedDesktopCount, setActiveDesktopSessionMap } = desk;
  const [headerToast, setHeaderToast] = useState<HeaderToastMessage | null>(null);
  const setBannerError = useCallback((text: string | null) => {
    setHeaderToast(text ? { type: 'err', text } : null);
  }, []);
  useEffect(() => {
    boot.sync.onProblem = setBannerError;
    if (boot.notice) setBannerError(boot.notice);
  }, [boot, setBannerError]);
  const [enterpriseAssets, setEnterpriseAssets] = useState<EnterpriseAssetScope>('auto');
  const [contextDrawerOpen, setContextDrawerOpen] = useState(false);
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [archiveModalOpen, setArchiveModalOpen] = useState(false);
  const [removeTargetDesktop, setRemoveTargetDesktop] = useState<DesktopSummary | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ───────── 会话 ─────────
  const viewport = useConversationViewport(store);
  const surfaces = useSettingsSurfaces(viewport);
  const { openAssetCenter, openUnifiedSettings } = surfaces;
  const shiftLine = useShiftLine(sidebarMode === 'sessions');
  const artifact = useOpenArtifact(store);
  const quickHome = useComponentDraft(
    HOME_ID,
    sidebarMode === 'sessions' && store.messages.some((m) => m.surfaces?.length)
  );
  const [addedHome, setAddedHome] = useState<string[]>();
  useEffect(() => {
    setAddedHome(undefined);
  }, [activeSessionId, sidebarMode]);
  const draft = useExperimentDraft({ ...store, settings });
  const { sessionAttachments, attachmentsReady, withoutStaleCopy } = useAttachments({
    ...store,
    enterpriseAssets,
    setBannerError,
  });
  const { isUploading, handleUploadFiles } = useFileUpload({
    activeSession,
    setBannerError,
    updateSession,
    withoutStaleCopy,
  });
  const { isLoadingSample, hydrateSampleIfNeeded } = useSampleSession({ updateSession, setBannerError });
  const saveMemoryFromMessage = useReplyMemory({
    sessions,
    setSessions,
    settings,
    onSnapshot: catalog.setCognition,
  });
  const {
    createAndActivateNewSession,
    createAndActivateCompareSession,
    handleTogglePin,
    handleToggleArchive,
    handleRenameSession,
    handleDeleteSession,
    handleAdoptSide,
  } = useSessionActions({ ...store, ...desk, settings, setBannerError });
  const { requestSessionTitle } = useSessionTitles({ sessions, updateSession, settings, recordUsageIntoStats });

  const handleSelectSession = (sessionId: string) => {
    setActiveSessionId(sessionId);
    const target = sessions.find((s) => s.id === sessionId);
    if (target) {
      hydrateSampleIfNeeded(target);
    }
  };

  // ───────── 发送、任务与对照实验 ─────────
  const { handleTaskAction, ...tracking } = useTaskTracking({
    ...store,
    ...catalog,
    recordUsageIntoStats,
    setBannerError,
  });
  /** 发一轮消息或实验都要用到的东西 */
  const runDeps = {
    ...store,
    ...catalog,
    ...tracking,
    settings,
    enterpriseAssets,
    recordUsageIntoStats,
    setBannerError,
    userMemoryNote: prefs.userMemoryNote,
  };
  const { sendMessageToSession } = useSendMessage(runDeps);
  const runs = useExperiments({ ...runDeps, requestSessionTitle });

  // ───────── 工作桌面 ─────────
  const active = useActiveDesktop(sessions, desk);
  const { activeRuntimeDesktopId, activeDesignSessionId, activeDesktopSession, activeDesignSessionObj } = active;
  const tabs = useDesktopTabs({ ...desk, sessions, setSessions });
  const {
    handleOpenDesktopTab,
    handleTogglePinDesktop,
    createDesktopSessionFor,
    handleOpenDesignSessionTab,
    handleArchiveDesktop,
    handleDeleteDesktop,
    handleRestoreArchivedDesktop,
  } = tabs;
  const design = useDesktopDesign({
    ...store,
    ...desk,
    settings,
    recordUsageIntoStats,
    setBannerError,
    handleDesktopMutated: tabs.handleDesktopMutated,
  });
  const entry = useDesktopEntry({
    sessions,
    desk,
    activeRuntimeDesktopId,
    designTarget: activeDesignSessionObj?.desktopDesignConfig?.targetDesktopId,
    hasUsableAssets: catalog.hasUsableAssets,
    assetCenterOpen: surfaces.assetCenterOpen,
    handleOpenDesktopTab,
    setBannerError,
  });
  const { changeSidebarMode, desktopFullscreen } = entry;

  const composer = useComposer({
    store,
    draft,
    setBannerError,
    attachmentsReady,
    sendMessageToSession,
    openDesktopHistory: entry.setHistoryRequest,
    sendExperimentToSession: runs.sendExperimentToSession,
    planRequests: runs.planRequests,
  });

  const handleHandoffToNewSession = (title: string, prompt: string) => {
    const newSess = createAndActivateNewSession(title);
    setTimeout(() => {
      sendMessageToSession(newSess, prompt);
    }, 30);
  };

  // ───────── 布局 ─────────
  /** 顶栏的用量、上下文针对谁：工作桌面里是当前设计会话或桌面会话 */
  const headerTargetSession =
    sidebarMode === 'desktop' ? (activeDesignSessionObj ?? activeDesktopSession ?? activeSession) : activeSession;
  const headerActions = (
    <HeaderActions
      tokenCount={headerTargetSession?.tokenUsage?.totalTokens ?? 0}
      showZeroTokens={sidebarMode === 'desktop'}
      contextCount={contextItemCount(headerTargetSession)}
      onOpenUsage={() => setUserModalOpen(true)}
      onOpenAssetCenter={() => openAssetCenter('world', 'analyses')}
      onOpenContext={() => setContextDrawerOpen(true)}
    />
  );
  const streamingSessionIds = Object.keys(store.streamCounts).filter((id) => (store.streamCounts[id] ?? 0) > 0);
  // 真实侧栏与“折叠后悬浮预览”共用同一组属性，避免两处重复
  const sidebarProps = {
    sessions,
    activeSessionId,
    streamingSessionIds,
    totalGlobalTokens: usageStats.totalTokens,
    sidebarMode,
    onChangeSidebarMode: changeSidebarMode,
    desktops,
    archivedDesktopCount,
    activeDesktopId: activeRuntimeDesktopId,
    activeDesignSessionId,

    activeDesktopSessionId: activeDesktopSession?.id || '',
    onSelectDesktop: (id: string) => handleOpenDesktopTab(id),
    onCreateDesktop: () => design.handleStartDesignSession(),
    onOpenArchiveLibrary: () => setArchiveModalOpen(true),
    onTogglePinDesktop: handleTogglePinDesktop,
    onRequestRemoveDesktop: (d: DesktopSummary) => setRemoveTargetDesktop(d),
    onCreateDesktopSession: (id: string) => {
      const desktop = id === HOME_ID ? homeSummary : desktops.find((d) => d.id === id);
      if (!desktop) return;
      handleOpenDesktopTab(id);
      createDesktopSessionFor(desktop);
    },
    onSelectDesktopSession: (sessionId: string, id: string) => {
      handleOpenDesktopTab(id);
      setActiveDesktopSessionMap((prev) => ({ ...prev, [id]: sessionId }));
    },
    onSelectDesignSession: (sessionId: string) => handleOpenDesignSessionTab(sessionId),
    onCreateNewSession: () => {
      setSidebarMode('sessions');
      createAndActivateNewSession();
    },
    onCreateCompareSession: () => {
      setSidebarMode('sessions');
      createAndActivateCompareSession();
    },
    onSelectSession: (id: string) => {
      setSidebarMode('sessions');
      handleSelectSession(id);
    },
    onTogglePinSession: handleTogglePin,
    onToggleArchiveSession: handleToggleArchive,
    onRenameSession: handleRenameSession,
    onDeleteSession: handleDeleteSession,
    onOpenSettings: () => openUnifiedSettings('gateway'),
    onOpenUserModal: () => setUserModalOpen(true),
  };
  /** 侧栏折叠后：悬停弹出默认宽度的预览，点击以默认宽度恢复侧栏 */
  const [focusDesign, setFocusDesign] = useState(false);
  const focused = focusDesign && sidebarMode === 'desktop' && !!activeDesignSessionId;
  useEffect(() => {
    if (!activeDesignSessionId || sidebarMode !== 'desktop') setFocusDesign(false);
  }, [activeDesignSessionId, sidebarMode]);
  useEffect(() => {
    if ((sidebarOpen && !focused) || desktopFullscreen) return;
    function reveal(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setFocusDesign(false);
        expandSidebar();
        requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-search-workspace]')?.click());
      }
    }
    window.addEventListener('keydown', reveal);
    return () => window.removeEventListener('keydown', reveal);
  }, [sidebarOpen, focused, desktopFullscreen, expandSidebar]);
  const sidebarPeek =
    sidebarOpen && !focused ? undefined : (
      <CollapsedSidebarPeek
        sidebarProps={sidebarProps}
        onExpand={() => {
          setFocusDesign(false);
          expandSidebar();
        }}
      />
    );

  return (
    <FileDropZone onFiles={handleUploadFiles}>
      {/* Unified Multi-Format File Picker triggered via '+' inside the composer */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".xlsx,.xls,.docx,.pptx,.pdf,.md,.markdown,.txt,.csv,.json,.html,.htm"
        className="hidden"
        onChange={(e) => {
          const picked = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (picked.length > 0) {
            handleUploadFiles(picked);
          }
        }}
      />

      {/* Left Column: AgentPod Session History Rail */}
      {sidebarOpen && !focused && !desktopFullscreen && (
        <ChatHistorySidebar
          {...sidebarProps}
          width={sidebarWidth}
          onCollapseSidebar={() => setSidebarOpen(false)}
        />
      )}
      {/* 侧栏与主会话区之间的分割线：拖拽调宽，点击折叠 / 展开 */}
      {!desktopFullscreen && !focused && (
        <SidebarResizer
          width={sidebarWidth}
          open={sidebarOpen}
          onResize={setSidebarWidth}
          onToggle={() => setSidebarOpen((v) => !v)}
        />
      )}

      <DesktopDraftOverlays desk={desk}
        store={store}
        entry={entry}
        showDraftButton={
          sidebarMode === 'desktop' && activeRuntimeDesktopId !== HOME_ID && Boolean(activeRuntimeDesktopId)
        }
      />

      {/* Right Column: Full-height Operations Desktop OR Conversation Workspace */}
      {sidebarMode === 'desktop' ? (
        <DesktopPane
          onContinue={(prompt) => {
            const next = createAndActivateNewSession('继续分析 · ' + (active.activeDesktop?.name ?? '工作桌面'));
            store.setDrafts((prev) => ({ ...prev, [next.id]: prompt }));
            setSidebarMode('sessions');
          }}
          focused={focused}
          toggleFocus={() => setFocusDesign((v) => !v)}
          store={store}
          desk={desk}
          active={active}
          entry={entry}
          tabs={tabs}
          design={design}
          streamingSessionIds={streamingSessionIds}
          headerActions={headerActions}
          sidebarPeek={sidebarPeek}
          onOpenAssetCenter={() => openAssetCenter('world', 'analyses')}
          focusComposer={viewport.focusComposer}
          handleUploadFiles={handleUploadFiles}
          handleTaskAction={handleTaskAction}
          sendMessageToSession={sendMessageToSession}
          stopSessionTasks={composer.stopSessionTasks}
        />
      ) : (
        <ComponentActions.Provider
          value={{
            open: artifact.openComponents,
            homeState: quickHome,
            savedSelection: artifact.savedSelection,
            saveSelection: artifact.saveSelection,
            busy: quickHome.busy || !quickHome.draft,
            home: () => handleOpenDesktopTab(HOME_ID),
            layout: async () => {
              if (await entry.draftState.reload()) entry.setPreviewLayout(true);
              else setBannerError('新桌面草稿读取失败，请重试');
            },
            design: (prompt, seeds) => design.handleStartDesignSession(undefined, prompt, seeds),
            save: async (add) => {
              const updated = await quickHome.change({ add });
              if (updated)
                setAddedHome(
                  updated.items
                    .filter((i) => !quickHome.draft?.items.some((old) => old.id === i.id))
                    .map((i) => i.id)
                );
            },
          }}
        >
          {(addedHome || quickHome.error) && (
            <div
              role="status"
              className="fixed z-50 top-16 left-1/2 -translate-x-1/2 flex flex-wrap gap-3 bg-slate-900 text-white text-sm px-4 py-3 rounded-xl shadow-lg"
            >
              {quickHome.error ? (
                <button onClick={quickHome.reload}>{quickHome.error} · 重新读取</button>
              ) : (
                <>
                  {addedHome?.length ? '已作为快照加入首页，不会自动更新' : '已在首页'}
                  <button
                    onClick={() => {
                      setAddedHome(undefined);
                      handleOpenDesktopTab(HOME_ID);
                    }}
                  >
                    查看首页
                  </button>
                  {!!addedHome?.length && (
                    <button
                      disabled={quickHome.busy}
                      onClick={async () => {
                        if (await quickHome.change({ remove: addedHome })) setAddedHome(undefined);
                      }}
                    >
                      撤销
                    </button>
                  )}
                </>
              )}
              <button
                onClick={() => {
                  quickHome.clearError();
                  setAddedHome(undefined);
                }}
              >
                关闭
              </button>
            </div>
          )}
          <SessionWorkspace
            store={store}
            prefs={prefs}
            catalog={catalog}
            surfaces={surfaces}
            viewport={viewport}
            composer={composer}
            draft={draft}
            runs={runs}
            artifact={artifact}
            desktops={desktops}
            attachments={sessionAttachments}
            enterpriseAssets={enterpriseAssets}
            setEnterpriseAssets={setEnterpriseAssets}
            isUploading={isUploading}
            isLoadingSample={isLoadingSample}
            shiftLine={shiftLine}
            toast={headerToast}
            setBannerError={setBannerError}
            sidebarPeek={sidebarPeek}
            headerActions={headerActions}
            onPickFiles={() => fileInputRef.current?.click()}
            onRenameSession={handleRenameSession}
            onAdoptSide={handleAdoptSide}
            onSaveMemory={saveMemoryFromMessage}
            onTaskAction={handleTaskAction}
          />
        </ComponentActions.Provider>
      )}

      <SessionContextDrawer
        sessions={sessions}
        open={contextDrawerOpen}
        session={headerTargetSession}
        updateSession={updateSession}
        onClose={() => setContextDrawerOpen(false)}
        onQuickPrompt={composer.handleSendMessage}
      />

      <SettingsSurfaces
        surfaces={surfaces}
        catalog={catalog}
        settings={settings}
        onSaveSettings={prefs.handleSaveSettings}
        onHandoffToNewSession={handleHandoffToNewSession}
        onStartAnalysis={(text) => {
          const next = applyAnalysisDraft(input, text);
          if (next.preserved) setBannerError('已有未发送草稿，分析问题没有覆盖它，也没有自动发送。');
          else setInput(next.text);
        }}
        onStartSuggestion={design.handleStartFromSuggestion}
        onProposeAnalyses={design.proposeAnalyses}
        onPostAnalysis={(markdown) => {
          // 服务端已核对过的分析叙述，作为助手消息进入当前会话，后续追问可以接着用
          updateSession(activeSessionId, (s) => ({
            ...s,
            messages: [
              ...s.messages,
              {
                id: `analysis_${Date.now()}`,
                role: 'assistant',
                createdAt: new Date().toISOString(),
                content: markdown,
              },
            ],
          }));
        }}
      />

      {/* User Profile & Token Usage Modal */}
      <UserProfileModal
        open={userModalOpen}
        usageStats={usageStats}
        currentSessionUsage={activeSession?.tokenUsage}
        userMemoryNote={prefs.userMemoryNote}
        chatFontSize={prefs.chatFontSize}
        cognitionSummary={{
          activeMemories: cognition.memories.filter((m) => m.status === 'active').length,
          disputedMemories: cognition.memories.filter((m) => m.status === 'disputed').length,
          pendingProposals: cognition.proposals.filter((p) => p.status === 'pending').length,
          activeTaste: cognition.tasteRules.filter((r) => r.enabled).length,
        }}
        onClose={() => setUserModalOpen(false)}
        onSaveMemoryNote={prefs.handleSaveUserMemory}
        onChangeChatFontSize={prefs.handleChangeChatFontSize}
        onResetUsage={resetUsage}
        onOpenCognitionCenter={() => {
          setUserModalOpen(false);
          openUnifiedSettings('cognition');
        }}
      />

      {removeTargetDesktop && (
        <DesktopRemoveModal
          desktop={removeTargetDesktop}
          onArchive={handleArchiveDesktop}
          onDelete={handleDeleteDesktop}
          onClose={() => setRemoveTargetDesktop(null)}
        />
      )}

      {archiveModalOpen && (
        <DesktopArchiveModal
          onRestore={handleRestoreArchivedDesktop}
          onDeletePermanent={handleDeleteDesktop}
          onClose={() => setArchiveModalOpen(false)}
        />
      )}
    </FileDropZone>
  );
}