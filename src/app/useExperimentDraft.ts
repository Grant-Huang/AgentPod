/** 对照实验的下一轮配置：每个会话一份草稿，附带是否可运行的检查结果。 */
import { useEffect, useMemo, useState } from 'react';
import { draftToSpec, makeDraft, validateExperiment, type ExperimentDraft } from '../shared/experiment';
import type { GatewaySettings } from '../shared/types';
import type { SessionStore } from './useSessionStore';

export type ExperimentDraftState = ReturnType<typeof useExperimentDraft>;

export function useExperimentDraft({ activeSession, activeSessionId, settings }: Pick<SessionStore, 'activeSession' | 'activeSessionId'> & { settings: GatewaySettings }) {
  /** 对照实验的配置草稿，按会话隔离；只在内存里，不记住上一次的实验配置 */
  const [experimentDrafts, setExperimentDrafts] = useState<Record<string, ExperimentDraft>>({});
  /** 已跑过实验后，底部输入框上方轻量「调整 A/B 变量」折叠区开关 */
  const [experimentSetupOpen, setExperimentSetupOpen] = useState(false);
  useEffect(() => {
    setExperimentSetupOpen(false);
  }, [activeSessionId]);

  const experiments = activeSession?.compareExperiments ?? [];
  /** 当前会话的"下一个实验"草稿；还没动过时是以全局设置为起点的"模型"对比 */
  const activeDraft: ExperimentDraft = activeSession
    ? (experimentDrafts[activeSession.id] ?? makeDraft('model', settings))
    : makeDraft('model', settings);
  const setActiveDraft = (next: ExperimentDraft) => {
    if (!activeSession) return;
    const id = activeSession.id;
    setExperimentDrafts((prev) => ({ ...prev, [id]: next }));
  };
  const activeDraftCheck = useMemo(() => validateExperiment(draftToSpec(activeDraft, settings)), [activeDraft, settings]);

  return { experiments, activeDraft, setActiveDraft, activeDraftCheck, experimentSetupOpen, setExperimentSetupOpen };
}
