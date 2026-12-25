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
  store, desk, active, entry, tabs, design, streamingSessionIds, headerActions, sidebarPeek, onOpenAssetCenter,
  focusComposer, handleUploadFiles, handleTaskAction, sendMessageToSession, stopSessionTasks,
}: DesktopPaneProps) {
  const { sessions, updateSession, sessionBusy } = store;
  const {
    setSidebarMode, desktops, desktopListFailure, desktopListStatus, refreshDesktops, desktopLoads,
    desktopDetails, loadingDesktopId, openDesktopTabs, setOpenDesktopTabs, activeDesktopTabId,
    setActiveDesktopSessionMap,
  } = desk;
  const {
    activeRuntimeDesktopId, activeDesktop, activeDesktopSessions, activeDesktopSession,
  } = active;
  const {
    desktopEntryDecision, suggestions, suggestionCount, desktopFullscreen, setDesktopFullscreen, historyOff, changeHistoryOff,
    setHistoryRequest, draftState, setPreviewLayout,
  } = entry;
  const {
    handleOpenDesktopTab, createDesktopSessionFor, handleSelectWorkspaceTab, handleCloseDesktopTab,
  } = tabs;
  const {
    handleStartDesignSession, handleStartFromSuggestion, handleUpdateDesignConfig, handleSubmitDesignMessage, handleRunDesignRound,
    handleRegenerateDesignRound, handleAbortDesignRound, handleSolidifyDesignRound, designTurnPendingIds,
  } = design;
  return (
    <DesktopWorkspace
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
        if (suggestion === 'assets' || suggestion === 'organize' || suggestion === 'layout' || suggestion === 'preview') {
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
      desktopSessions={activeDesktopSessions}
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
      onLayoutRequest={command=>{
        const draft=draftState.draft;
        if (!draft || draft.stale || draft.base!==desktopDetails[draft.target]?.activeVersionId) return '请重新核对目标桌面及草稿版本';
        if (draft.items.filter(i=>i.title===command.title).length!==1) return '请提供草稿中的唯一完整标题，原桌面未修改';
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
      onCreateDesktopSession={(desk) => createDesktopSessionFor(desk)}
      onSendDesktopChat={async (desktop, session, prompt, canvasContext = '') => {
        await sendMessageToSession(withDesktopContext(desktop, session, canvasContext), prompt);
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
export function DesktopDraftOverlays({ store, showDraftButton, entry }: { store: SessionStore; showDraftButton: boolean; entry: DesktopEntry }) {
  const { sessions, updateSession } = store;
  const { draftCount, draftState, historyOff, historyRequest, setHistoryRequest, previewLayout, setPreviewLayout, showDraft, setShowDraft } = entry;
  return (
    <>
      {showDraftButton && draftCount>0 && <button className="fixed top-16 right-5 z-30 bg-white shadow rounded-lg px-3 py-2 text-sm" onClick={()=>setShowDraft(true)}>有 {draftCount} 项待加入</button>}
      {historyRequest!==null && <HistoryPicker sessions={sessions} off={historyOff} explicit={historyRequest||undefined}
        state={draftState} close={()=>setHistoryRequest(null)}
        exclude={id=>updateSession(id,s=>({...s,excludeDesktopHistory:true}))}
        preview={()=>{setHistoryRequest(null);setPreviewLayout(true)}}/>}
      {previewLayout && draftState.draft && <LayoutPreview command={typeof previewLayout==='object'?previewLayout:undefined} manage={()=>{setPreviewLayout(false);setShowDraft(true)}} draft={draftState.draft} close={()=>setPreviewLayout(false)}/>}
      {showDraft && <DraftList preview={()=>{setShowDraft(false);setPreviewLayout(true)}} state={draftState} close={()=>setShowDraft(false)}/>}
    </>
  );
}
