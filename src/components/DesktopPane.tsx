import { A2UIComponentGroup } from './A2UISurfaceRenderer';
import { HOME_ID } from '../shared/componentDraft';
/** 工作桌面区：把桌面数据、标签操作和设计会话接到 DesktopWorkspace，并挂上草稿与布局预览的浮层。 */
import type { ReactNode } from 'react';
import { withDesktopContext } from '../app/desktopChat';
import type { ActiveDesktop } from '../app/useActiveDesktop';
import type { ComposerState } from '../app/useComposer';
import { useDesktopDesign } from '../app/useDesktopDesign';
import type { DesktopEntry } from '../app/useDesktopEntry';
import type { DesktopStore } from '../app/useDesktopStore';
import { useDesktopTabs } from '../app/useDesktopTabs';
import { useFileUpload } from '../app/useFileUpload';
import { useSendMessage } from '../app/useSendMessage';
import type { SessionStore } from '../app/useSessionStore';
import { useTaskTracking } from '../app/useTaskTracking';
import { getDesktopTabKey } from '../shared/desktopTypes';
import { DraftList } from './ComponentDraft';
import { DesktopWorkspace } from './DesktopWorkspace';
import { HistoryPicker } from './HistoryPicker';
import { LayoutPreview } from './LayoutPreview';

interface DesktopPaneProps {
  onContinue: (prompt: string) => void;
  focused: boolean;
  toggleFocus: () => void;
  store: SessionStore;
  desk: DesktopStore;
  active: ActiveDesktop;
  entry: DesktopEntry;
  tabs: ReturnType<typeof useDesktopTabs>;
  design: ReturnType<typeof useDesktopDesign>;
  streamingSessionIds: string[];
  headerActions: ReactNode;
  sidebarPeek: ReactNode;
  onOpenAssetCenter: () => void;
  focusComposer: () => void;
  handleUploadFiles: ReturnType<typeof useFileUpload>['handleUploadFiles'];
  handleTaskAction: ReturnType<typeof useTaskTracking>['handleTaskAction'];
  sendMessageToSession: ReturnType<typeof useSendMessage>['sendMessageToSession'];
  stopSessionTasks: ComposerState['stopSessionTasks'];
}

export function DesktopPane({
  onContinue,
  focused,
  toggleFocus,
  store,
  desk,
  active,
  entry,
  tabs,
  design,
  streamingSessionIds,
  headerActions,
  sidebarPeek,
  onOpenAssetCenter,
  focusComposer,
  handleUploadFiles,
  handleTaskAction,
  sendMessageToSession,
  stopSessionTasks,
}: DesktopPaneProps) {
  const { sessions, updateSession, sessionBusy } = store;
  const {
    setSidebarMode,
    desktops,
    desktopListFailure,
    desktopListStatus,
    refreshDesktops,
    desktopLoads,
    desktopDetails,
    loadingDesktopId,
    openDesktopTabs,
    setOpenDesktopTabs,
    activeDesktopTabId,
    setActiveDesktopSessionMap,
  } = desk;
  const { activeRuntimeDesktopId, activeDesktop, activeDesktopSessions, activeDesktopSession } = active;
  const {
    desktopEntryDecision,
    suggestions,
    suggestionCount,
    desktopFullscreen,
    setDesktopFullscreen,
    historyOff,
    changeHistoryOff,
    setHistoryRequest,
    draftState,
    setPreviewLayout,
  } = entry;
  const { handleOpenDesktopTab, createDesktopSessionFor, handleSelectWorkspaceTab, handleCloseDesktopTab } = tabs;
  const {
    handleStartDesignSession,
    handleStartFromSuggestion,
    handleUpdateDesignConfig,
    handleSubmitDesignMessage,
    handleRunDesignRound,
    handleRegenerateDesignRound,
    handleAbortDesignRound,
    handleSolidifyDesignRound,
    designTurnPendingIds,
  } = design;
  return (
    <DesktopWorkspace
      homeState={draftState}
      onContinue={onContinue}
      drafts={store.drafts}
      setDrafts={store.setDrafts}
      focusButton={
        <button className="text-blue-700" onClick={toggleFocus}>
          {focused ? '退出专注' : '专注模式'}
        </button>
      }
      designComponents={
        <div className="p-4 space-y-4 text-sm overflow-auto">
          <div className="flex flex-wrap gap-3 text-blue-700">
            <button onClick={() => setHistoryRequest('')}>从历史会话选择</button>
            <button
              disabled={
                !draftState.draft?.items.length && !draftState.draft?.layout && !draftState.draft?.blocks?.length
              }
              onClick={() => entry.setShowDraft(true)}
            >
              管理草稿
            </button>
            <button
              disabled={
                !draftState.draft?.items.length && !draftState.draft?.layout && !draftState.draft?.blocks?.length
              }
              onClick={() => setPreviewLayout(true)}
            >
              布局预览
            </button>
          </div>
          <p className="text-xs text-slate-500">待加入的静态快照仅供布局预览，不会自动写入生成页面。</p>
          {draftState.error && <button onClick={draftState.reload}>{draftState.error} · 重试</button>}
          {draftState.draft?.items.map((i) => (
            <div key={i.id} className="border rounded-lg p-3 bg-white">
              {i.binding ? (
                i.title + ' · 动态组件，进入布局预览验证和固化'
              ) : i.snapshot ? (
                <A2UIComponentGroup components={[i.snapshot]} />
              ) : (
                i.issue
              )}
            </div>
          ))}
        </div>
      }
      fullscreen={desktopFullscreen}
      onFullscreenChange={setDesktopFullscreen}
      allDesktops={desktops}
      openTabs={openDesktopTabs}
      activeTabId={activeDesktopTabId}
      activeDesktop={activeDesktop}
      desktopDetails={desktopDetails}
      desktopLoad={activeRuntimeDesktopId ? desktopLoads[activeRuntimeDesktopId] : undefined}
      desktopListFailure={desktopListFailure}
      desktopListStatus={desktopListStatus}
      entryDecision={desktopEntryDecision}
      suggestions={suggestionCount > 0 ? suggestions : undefined}
      onStartSuggestion={handleStartFromSuggestion}
      onRetryDesktopList={() => {
        void refreshDesktops();
      }}
      headerActions={headerActions}
      historyOff={historyOff}
      onHistoryOff={changeHistoryOff}
      onDesktopSuggestion={(suggestion) => {
        if (
          suggestion === 'assets' ||
          suggestion === 'organize' ||
          suggestion === 'layout' ||
          suggestion === 'preview'
        ) {
          if (suggestion === 'layout') setPreviewLayout(true);
          else if (suggestion === 'organize') setHistoryRequest('');
          else if (suggestion === 'assets') onOpenAssetCenter();
          else setSidebarMode('sessions');
          return;
        }
        setSidebarMode('sessions');
        focusComposer();
      }}
      sessions={sessions}
      loadingDesktop={Boolean(activeRuntimeDesktopId && loadingDesktopId === activeRuntimeDesktopId)}
      streamingSessionIds={streamingSessionIds}
      designTurnPendingIds={designTurnPendingIds}
      collapsedSidebarPeek={sidebarPeek}
      desktopSessions={activeDesktopSessions.filter((s) => !s.archived)}
      activeDesktopSession={activeDesktopSession}
      chatBusy={activeDesktopSession ? sessionBusy(activeDesktopSession) : false}
      onSelectTab={handleSelectWorkspaceTab}
      onCloseTab={handleCloseDesktopTab}
      onOpenDesktopTab={handleOpenDesktopTab}
      onClearTabRefresh={(tabKey) =>
        setOpenDesktopTabs((prev) =>
          prev.map((t) => (getDesktopTabKey(t) === tabKey ? { ...t, needsRefresh: false } : t))
        )
      }
      onDraftChanged={() => void draftState.reload()}
      onLayoutRequest={(command) => {
        const draft = draftState.draft;
        if (!draft || draft.stale || draft.base !== desktopDetails[draft.target]?.activeVersionId)
          return '请重新核对目标桌面及草稿版本';
        if (draft.items.filter((i) => i.title === command.title).length !== 1)
          return '请提供草稿中的唯一完整标题，原桌面未修改';
        setPreviewLayout(command);
        return '';
      }}
      onStartDesignSession={handleStartDesignSession}
      onUpdateDesignConfig={handleUpdateDesignConfig}
      onSubmitDesignMessage={handleSubmitDesignMessage}
      onGenerateDesign={handleRunDesignRound}
      onRegenerateDesignRound={handleRegenerateDesignRound}
      onAbortDesignRound={handleAbortDesignRound}
      onSolidifyDesignRound={handleSolidifyDesignRound}
      onUploadDesignDocuments={(sid, files) => handleUploadFiles(files, sid)}
      onRemoveDesignDocument={(sid, docId) =>
        updateSession(sid, (s) => ({
          ...s,
          documents: s.documents.filter((d) => d.docId !== docId),
        }))
      }
      onSelectDesktopSession={(sessionId) => {
        if (activeRuntimeDesktopId) {
          setActiveDesktopSessionMap((prev) => ({ ...prev, [activeRuntimeDesktopId]: sessionId }));
        }
      }}
      onCreateDesktopSession={(desktop, keepInput) => {
        const created = createDesktopSessionFor(desktop);
        const key = 'pending:' + desktop.id;
        if (keepInput && !activeDesktopSession && store.drafts[key])
          store.setDrafts((prev) => {
            const next = { ...prev, [created.id]: prev[key] };
            delete next[key];
            return next;
          });
        return created;
      }}
      onSendDesktopChat={async (desktop, session, prompt, canvasContext = '') => {
        await sendMessageToSession(
          withDesktopContext(
            desktop,
            session,
            desktop.id === HOME_ID
              ? '首页包含快照或动态组件，以下仅为标题和保存时间，不能据此推断当前数值。' +
                  JSON.stringify(
                    draftState.draft?.items.filter((i) => i.snapshot).map((i) => [i.title, i.savedAt])
                  )
              : canvasContext
          ),
          prompt
        );
      }}
      onStopDesktopChat={stopSessionTasks}
      onRetryDesktopTask={(session, message) => void handleTaskAction(session.id, message, 'retry')}
      onUploadDesktopDocuments={(sid, files) => handleUploadFiles(files, sid)}
      onRemoveDesktopDocument={(sid, docId) =>
        updateSession(sid, (s) => ({
          ...s,
          documents: s.documents.filter((d) => d.docId !== docId),
        }))
      }
    />
  );
}

/** 组件草稿、历史挑选和布局预览的浮层；会话里说“做个桌面”时也会打开，所以不随工作桌面区卸载 */
export function DesktopDraftOverlays({ desk,store, showDraftButton, entry }: { desk:DesktopStore;store: SessionStore; showDraftButton: boolean; entry: DesktopEntry }) {
  const { sessions, updateSession } = store;
  const { draftCount, draftState, historyOff, historyRequest, setHistoryRequest, previewLayout, setPreviewLayout, showDraft, setShowDraft } = entry;
  return (
    <>
      {showDraftButton && (draftCount > 0 || !!draftState.draft?.blocks?.length||draftState.draft?.layout) && (
        <button
          className="fixed top-16 right-5 z-30 bg-white shadow rounded-lg px-3 py-2 text-sm"
          onClick={() => setShowDraft(true)}
        >
          组件布局 · {draftCount+(draftState.draft?.blocks?.length||0)}
        </button>
      )}
      {historyRequest !== null && (
        <HistoryPicker
          sessions={sessions}
          off={historyOff}
          explicit={historyRequest || undefined}
          state={draftState}
          close={() => setHistoryRequest(null)}
          exclude={(id) => updateSession(id, (s) => ({ ...s, excludeDesktopHistory: true }))}
          preview={() => {
            setHistoryRequest(null);
            if (draftState.draft?.target !== HOME_ID) setPreviewLayout(true);
          }}
        />
      )}
      {previewLayout && draftState.draft && (
        <LayoutPreview
          desk={desk}
          command={typeof previewLayout === 'object' ? previewLayout : undefined}
          manage={() => {
            setPreviewLayout(false);
            setShowDraft(true);
          }}
          draft={draftState.draft}
          close={(id, cleanupFailed) => {
            setPreviewLayout(false);
            if (id) entry.openCreatedDesktop(id, cleanupFailed);
            else void draftState.reload();
          }}
        />
      )}
      {showDraft && (
        <DraftList
          preview={() => {
            setShowDraft(false);
            setPreviewLayout(true);
          }}
          state={draftState}
          close={() => setShowDraft(false)}
        />
      )}
    </>
  );
}
