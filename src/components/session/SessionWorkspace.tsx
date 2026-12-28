import { Picker } from '../ComponentDraft';
/** 会话工作区：顶栏、消息区、输入区和产物右侧栏。各块的状态由传入的分组对象提供。 */
import { Loader2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { Catalog } from '../../app/useCatalog';
import type { ComposerState } from '../../app/useComposer';
import type { ConversationViewport } from '../../app/useConversationViewport';
import type { ExperimentDraftState } from '../../app/useExperimentDraft';
import { useExperiments } from '../../app/useExperiments';
import { useOpenArtifact } from '../../app/useOpenArtifact';
import type { Preferences } from '../../app/usePreferences';
import type { SessionStore } from '../../app/useSessionStore';
import type { SettingsSurfacesState } from '../../app/useSettingsSurfaces';
import { useTaskTracking } from '../../app/useTaskTracking';
import { applyAnalysisDraft, type EnterpriseAssetScope } from '../../shared/analysisCatalog';
import type { DesktopSummary } from '../../shared/desktopTypes';
import type { ChatSession } from '../../shared/types';
import { ArtifactCard } from '../ArtifactCard';
import { AdoptedBanner } from '../compare/AdoptedBanner';
import { HeaderToast, type HeaderToastMessage } from '../HeaderToast';
import type { SessionAttachment } from '../SessionAttachments';
import { useReplyMemory } from '../useReplyMemory';
import { Composer } from './Composer';
import { ExperimentList } from './ExperimentList';
import { MessageList } from './MessageList';
import { SessionTitle } from './SessionTitle';
import { WelcomePanel } from './WelcomePanel';

interface SessionWorkspaceProps {
  store: SessionStore;
  prefs: Preferences;
  catalog: Catalog;
  surfaces: SettingsSurfacesState;
  viewport: ConversationViewport;
  composer: ComposerState;
  draft: ExperimentDraftState;
  runs: ReturnType<typeof useExperiments>;
  artifact: ReturnType<typeof useOpenArtifact>;
  desktops: DesktopSummary[];
  attachments: SessionAttachment[];
  enterpriseAssets: EnterpriseAssetScope;
  setEnterpriseAssets: (scope: EnterpriseAssetScope) => void;
  isUploading: boolean;
  isLoadingSample: boolean;
  shiftLine: string;
  toast: HeaderToastMessage | null;
  setBannerError: (text: string | null) => void;
  /** 侧栏折叠时显示的悬停预览 */
  sidebarPeek: ReactNode;
  headerActions: ReactNode;
  onPickFiles: () => void;
  onRenameSession: (sessionId: string, title: string) => void;
  onAdoptSide: (session: ChatSession, experimentId: string, side: 'a' | 'b') => void;
  onSaveMemory: ReturnType<typeof useReplyMemory>;
  onTaskAction: ReturnType<typeof useTaskTracking>['handleTaskAction'];
}

export function SessionWorkspace({
  store, prefs, catalog, surfaces, viewport, composer, draft, runs, artifact, desktops, attachments, enterpriseAssets,
  setEnterpriseAssets, isUploading, isLoadingSample, shiftLine, toast, setBannerError, sidebarPeek, headerActions,
  onPickFiles, onRenameSession, onAdoptSide, onSaveMemory, onTaskAction,
}: SessionWorkspaceProps) {
  const { activeSession, sessions, updateSession, setActiveSessionId, input, setInput, messages, isCompareSession } = store;
  const { settings, chatFontSize } = prefs;
  const { openUnifiedSettings } = surfaces;
  const { openArtifact, setOpenArtifactId, selectedMessage, closeComponents, openComponents, sessionArtifacts } =
    artifact;
  const { scrollContainerRef, messagesEndRef, textareaRef, focusComposer } = viewport;
  const [composerSpacerHeight, setComposerSpacerHeight] = useState(148);

  /** 把“最近发现”带进输入框；已有草稿时不覆盖 */
  const followFinding = (text: string) => {
    const next = applyAnalysisDraft(input, text);
    if (next.preserved) {
      setBannerError('输入框已有草稿，请先处理原内容再带入发现。');
      return;
    }
    setInput(next.text);
    textareaRef.current?.focus();
  };

  return (
    <>
      <main className="flex-1 flex flex-col min-w-0 bg-white relative overflow-hidden">
        {/* Session Title Header Bar (h-12 aligned identically with Left Sidebar Top Row) */}
        <div className="relative h-12 shrink-0 px-4 border-b border-slate-200 bg-white flex items-center justify-between gap-4">
          <HeaderToast message={toast} onClose={() => setBannerError(null)} testId="app-header-toast" />
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            {sidebarPeek && (
              <div className="flex items-center gap-2 shrink-0 pr-2 border-r border-slate-200">{sidebarPeek}</div>
            )}
            <SessionTitle
              key={activeSession?.id}
              session={activeSession}
              isCompareSession={isCompareSession}
              shiftLine={shiftLine}
              onRename={onRenameSession}
            />
          </div>
          <div className="flex items-center gap-2 shrink-0">{headerActions}</div>
        </div>

        {activeSession?.adoptedFrom && (
          <AdoptedBanner
            adopted={activeSession.adoptedFrom}
            overridden={Boolean(activeSession.settingsOverride)}
            canOpenSource={sessions.some((s) => s.id === activeSession.adoptedFrom?.sessionId)}
            onUseGlobal={() =>
              updateSession(activeSession.id, (s) => ({ ...s, settingsOverride: undefined }), false)
            }
            onOpenSource={() => {
              const src = activeSession.adoptedFrom?.sessionId;
              if (src) setActiveSessionId(src);
            }}
          />
        )}

        {/* Conversation Scroll Viewport (bottom padding dynamically reserved for floating composer) */}
        <div
          ref={scrollContainerRef}
          className="flex-1 overflow-y-auto px-4 sm:px-6 pt-6"
          // scrollPaddingBottom：scrollIntoView 要把底部浮动输入框占的高度算作不可见
          style={{ paddingBottom: `${composerSpacerHeight}px`, scrollPaddingBottom: `${composerSpacerHeight}px` }}
        >
          <div className={`mx-auto space-y-6 ${isCompareSession ? 'max-w-[1440px]' : 'max-w-[900px]'}`}>
            {isCompareSession ? (
              <ExperimentList
                store={store}
                draft={draft}
                runs={runs}
                catalog={catalog}
                settings={settings}
                chatFontSize={chatFontSize}
                openSettings={openUnifiedSettings}
                onAdoptSide={onAdoptSide}
                focusComposer={focusComposer}
              />
            ) : isLoadingSample && messages.length === 0 ? (
              <div className="py-20 flex items-center justify-center gap-2.5 text-sm text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin text-blue-600" strokeWidth={1.5} />
                <span>正在载入该会话的多表分析环境...</span>
              </div>
            ) : messages.length === 0 ? (
              <WelcomePanel onFollow={followFinding} onSend={composer.handleSendMessage} />
            ) : (
              <MessageList
                store={store}
                desktops={desktops}
                chatFontSize={chatFontSize}
                fallbackModelId={settings.lightweight.modelId}
                openArtifactId={openArtifact?.artifactId}
                onOpenArtifact={(id) => {
                  closeComponents();
                  setOpenArtifactId(id);
                }}
                openSettings={openUnifiedSettings}
                onSend={composer.handleSendMessage}
                onSaveMemory={onSaveMemory}
                onTaskAction={onTaskAction}
              />
            )}
            <div ref={messagesEndRef} />
          </div>
        </div>

        <Composer
          store={store}
          composer={composer}
          draft={draft}
          catalog={catalog}
          settings={settings}
          chatFontSize={chatFontSize}
          textareaRef={textareaRef}
          sessionAttachments={attachments}
          enterpriseAssets={enterpriseAssets}
          setEnterpriseAssets={setEnterpriseAssets}
          isUploading={isUploading}
          onPickFiles={onPickFiles}
          openKeySettings={() => openUnifiedSettings('keys')}
          onHeight={setComposerSpacerHeight}
        />
      </main>
      {/* 产物右侧栏：窄屏改为覆盖显示 */}
      {(selectedMessage || openArtifact) && (
        <aside
          aria-label="成果"
          className="fixed inset-0 z-40 bg-white flex flex-col min-h-0 lg:static lg:z-auto lg:w-[46%] lg:max-w-[960px] lg:shrink-0 lg:border-l lg:border-slate-200"
        >
          <div className="flex gap-4 p-3 text-sm text-slate-600 border-b border-slate-200">
            <button
              className={selectedMessage ? 'text-blue-700' : ''}
              disabled={!!selectedMessage || !messages.some((m) => m.surfaces?.length && !m.isStreaming)}
              onClick={() => {
                const m = messages
                  .slice()
                  .reverse()
                  .find(
                    (m) => m.surfaces?.some((s) => s.components.some((c) => c.kind !== 'figure')) && !m.isStreaming
                  );
                if (m) openComponents(m.id);
              }}
            >
              组件
            </button>
            <select
              aria-label="文件产物"
              className="min-w-0"
              value={selectedMessage ? '' : openArtifact?.artifactId}
              onChange={(e) => {
                closeComponents();
                setOpenArtifactId(e.target.value);
              }}
            >
              <option value="" disabled>
                文件 · {sessionArtifacts.length}
              </option>
              {sessionArtifacts.map((a) => (
                <option key={a.artifactId} value={a.artifactId}>
                  {a.title}
                </option>
              ))}
            </select>
          </div>
          <div className="flex-1 min-h-0 overflow-auto">
            {selectedMessage && activeSession ? (
              <Picker
                key={selectedMessage}
                desktops={desktops}
                messages={messages}
                messageId={selectedMessage}
                sessionId={activeSession.id}
                workbookId={activeSession.workbook?.workbookId}
                close={() => {
                  closeComponents();
                  setOpenArtifactId(undefined);
                }}
              />
            ) : (
              openArtifact && (
                <ArtifactCard
                  key={openArtifact.artifactId}
                  artifact={openArtifact}
                  onClose={() => setOpenArtifactId(undefined)}
                />
              )
            )}
          </div>
        </aside>
      )}
    </>
  );
}
