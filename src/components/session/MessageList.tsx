/** 普通会话的消息列表。 */
import { FileSpreadsheet, FileText } from 'lucide-react';
import { CHAT_FONT_SCALE } from '../../app/chatView';
import type { SessionStore } from '../../app/useSessionStore';
import { useTaskTracking } from '../../app/useTaskTracking';
import type { DesktopSummary } from '../../shared/desktopTypes';
import type { ChatFontSize } from '../../shared/types';
import { AssistantMessageView } from '../AssistantMessageView';
import { CollectComponents } from '../ComponentDraft';
import type { SettingsModalTab } from '../UnifiedSettingsModal';
import { useReplyMemory } from '../useReplyMemory';

interface MessageListProps {
  store: SessionStore;
  desktops: DesktopSummary[];
  chatFontSize: ChatFontSize;
  fallbackModelId: string;
  openArtifactId: string | undefined;
  onOpenArtifact: (artifactId: string) => void;
  openSettings: (tab: SettingsModalTab) => void;
  onSend: (prompt: string) => void;
  onSaveMemory: ReturnType<typeof useReplyMemory>;
  onTaskAction: ReturnType<typeof useTaskTracking>['handleTaskAction'];
}

export function MessageList({ store, desktops, chatFontSize, fallbackModelId, openArtifactId, onOpenArtifact, openSettings, onSend, onSaveMemory, onTaskAction }: MessageListProps) {
  const { activeSession, messages, isStreaming } = store;
  return messages.map((msg, index) => (
    <div key={msg.id} className="space-y-2">
      {msg.role === 'user' ? (
        <div className="flex justify-end">
          <div className="max-w-[82%] space-y-1.5">
            {msg.attachments && msg.attachments.length > 0 && (
              <div className="flex flex-wrap justify-end gap-2 text-[11px] text-slate-500">
                {msg.attachments.map((att, idx) => (
                  <span key={idx} className="inline-flex items-center gap-1">
                    {att.kind === 'excel' ? (
                      <FileSpreadsheet
                        className="w-3 h-3 text-blue-600"
                        strokeWidth={1.5}
                      />
                    ) : (
                      <FileText
                        className="w-3 h-3 text-slate-500"
                        strokeWidth={1.5}
                      />
                    )}
                    <span>{att.name}</span>
                  </span>
                ))}
              </div>
            )}
            <div
              className={`rounded-2xl bg-[#EEF3FB] border border-blue-100/80 px-4 py-2.5 ${CHAT_FONT_SCALE[chatFontSize].body} text-slate-900 leading-relaxed whitespace-pre-wrap`}
            >
              {msg.content}
            </div>
          </div>
        </div>
      ) : (
        <div className="py-1">
          <AssistantMessageView
            message={msg}
            request={messages[index - 1]?.role === 'user' ? messages[index - 1].content : undefined}
            fontSize={chatFontSize}
            isStreaming={isStreaming}
            fallbackModelId={fallbackModelId}
            onOpenArtifact={onOpenArtifact}
            openArtifactId={openArtifactId}
            onDrillDown={(drillPrompt) => onSend(drillPrompt)}
            onOpenSkillsSettings={() => openSettings('skills')}
            onOpenDagSettings={() => openSettings('dag')}
            onOpenCognitionSettings={() => openSettings('cognition')}
            onSaveMemory={onSaveMemory}
            onTaskAction={(m, action) => onTaskAction(activeSession.id, m, action)}
          />
          {!msg.isStreaming && msg.surfaces?.some(s=>s.components.length) && <CollectComponents messages={messages} sessionId={activeSession.id} messageId={msg.id} workbookId={activeSession.workbook?.workbookId} desktops={desktops}/>}
        </div>
      )}
    </div>
  ));
}
