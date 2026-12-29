/** 对照会话的内容：已跑过的实验卡；还没有实验时显示配置区。 */
import type { Catalog } from '../../app/useCatalog';
import type { ExperimentDraftState } from '../../app/useExperimentDraft';
import { useExperiments } from '../../app/useExperiments';
import type { SessionStore } from '../../app/useSessionStore';
import type { ExperimentDraft } from '../../shared/experiment';
import type { ChatFontSize, ChatSession, GatewaySettings } from '../../shared/types';
import { AssistantMessageView } from '../AssistantMessageView';
import { ExperimentCard } from '../compare/ExperimentCard';
import { ExperimentSetup } from '../compare/ExperimentSetup';
import type { SettingsModalTab } from '../UnifiedSettingsModal';

interface ExperimentListProps {
  store: SessionStore;
  draft: ExperimentDraftState;
  runs: ReturnType<typeof useExperiments>;
  catalog: Catalog;
  settings: GatewaySettings;
  chatFontSize: ChatFontSize;
  openSettings: (tab: SettingsModalTab) => void;
  onAdoptSide: (session: ChatSession, experimentId: string, side: 'a' | 'b') => void;
  focusComposer: () => void;
}

export function ExperimentList({ store, draft, runs, catalog, settings, chatFontSize, openSettings, onAdoptSide, focusComposer }: ExperimentListProps) {
  const { activeSession, isStreaming } = store;
  const { experiments, activeDraft, setActiveDraft } = draft;
  const { judgingIds, judgeErrors, judgeAbortRef, planRequests, runExperimentJudge, editPlanning, requestPlanning, retryExperimentSide } = runs;
  return (
    <>
      {experiments.map((exp, idx) => (
        <ExperimentCard
          onTasteRefresh={catalog.refreshCognition}
          key={exp.id}
          index={idx + 1}
          experiment={exp}
          settings={settings}
          providers={catalog.providers}
          judging={judgingIds.has(exp.id)}
          judgeError={judgeErrors[exp.id]}
          onJudge={(opts) => activeSession && void runExperimentJudge(activeSession.id, exp.id, opts)}
          onPlanEdit={p=>activeSession&&editPlanning(activeSession.id,exp.id,p)}
          onReplan={()=>activeSession&&void requestPlanning(activeSession.id,exp)}
          onStopPlan={()=>planRequests.current.get(exp.id)?.abort()}
          onCancelJudge={() => judgeAbortRef.current.get(exp.id)?.abort()}
          busy={isStreaming}
          onRetrySide={(side) => activeSession && void retryExperimentSide(activeSession.id, exp.id, side)}
          onAdopt={(side) => activeSession && onAdoptSide(activeSession, exp.id, side)}
          onReuse={() => {
            setActiveDraft({
              variable: exp.spec.a.variable as ExperimentDraft['variable'],
              a: exp.spec.a,
              b: exp.spec.b,
              // 运行方式也一并带过去（再来一次通常想保持同样的测法）
              run: exp.run ? { tokenPolicy: exp.run.tokenPolicy, serial: exp.run.mode === 'serial', shareToolResults: exp.run.shareToolResults } : undefined,
            });
            focusComposer();
          }}
          onJumpToKeys={() => openSettings('keys')}
          renderMessage={(msg, fallbackModelId) => (
            <AssistantMessageView
              message={msg}
              fontSize={chatFontSize}
              isStreaming={isStreaming}
              fallbackModelId={fallbackModelId}
              // 实验会话里点"追问"类建议只把文字放进输入框，不会直接运行一轮新实验
              onDrillDown={(drillPrompt) => store.setInput(drillPrompt)}
              onOpenSkillsSettings={() => openSettings('skills')}
              onOpenDagSettings={() => openSettings('dag')}
              onOpenCognitionSettings={() => openSettings('cognition')}
              hideCorrection
            />
          )}
        />
      ))}
      {experiments.length === 0 && (
        <ExperimentSetup
          draft={activeDraft}
          onChange={setActiveDraft}
          settings={settings}
          providers={catalog.providers}
          piStatus={catalog.piStatus}
          onJumpToKeys={() => openSettings('keys')}
          disabled={isStreaming}
        />
      )}
    </>
  );
}
