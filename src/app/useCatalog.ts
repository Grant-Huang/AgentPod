/** 服务端目录数据：服务商与密钥状态、技能、工作流、工具、认知和冲突策略，以及各自的刷新。 */
import { useCallback, useEffect, useState } from 'react';
import type {
  CognitionSnapshotView,
  ConflictPolicy,
  DagWorkflowDefinition,
  KeyConnectionStatus,
  PiRuntimeStatus,
  ProviderStatus,
  SkillDefinition,
  SkillTemplate,
  ToolDefinition,
} from '../shared/types';
import { EMPTY_COGNITION_SNAPSHOT } from './appStorage';

export type Catalog = ReturnType<typeof useCatalog>;

export function useCatalog() {
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [keyStatuses, setKeyStatuses] = useState<KeyConnectionStatus[]>([]);
  const [piStatus, setPiStatus] = useState<PiRuntimeStatus | null>(null);
  const [dags, setDags] = useState<DagWorkflowDefinition[]>([]);
  const [conflictPolicy, setConflictPolicy] = useState<ConflictPolicy>('replace');
  const [skills, setSkills] = useState<SkillDefinition[]>([]);
  const [skillTemplates, setSkillTemplates] = useState<SkillTemplate[]>([]);
  const [tools, setTools] = useState<ToolDefinition[]>([]);
  const [cognition, setCognition] = useState<CognitionSnapshotView>(EMPTY_COGNITION_SNAPSHOT);
  const [usableAssetCount, setUsableAssetCount] = useState(0);

  const refreshDags = useCallback(async () => {
    try {
      const res = await fetch('/api/dags');
      const data = await res.json();
      if (Array.isArray(data.dags)) setDags(data.dags);
    } catch {
      // Ignore
    }
  }, []);

  const refreshSkills = useCallback(async () => {
    try {
      const res = await fetch('/api/skills');
      const data = await res.json();
      if (Array.isArray(data.skills)) setSkills(data.skills);
      if (Array.isArray(data.templates)) setSkillTemplates(data.templates);
    } catch {
      // Ignore
    }
  }, []);

  const refreshTools = useCallback(async () => {
    try {
      const res = await fetch('/api/tools');
      const data = await res.json();
      if (Array.isArray(data.tools)) setTools(data.tools);
    } catch {
      // Ignore
    }
  }, []);

  const refreshCognition = useCallback(async (snapshot?: CognitionSnapshotView) => {
    if (snapshot?.soul && Array.isArray(snapshot.memories)) { setCognition(snapshot); return; }
    try {
      const res = await fetch('/api/cognition');
      const data = await res.json();
      if (res.ok && data && typeof data === 'object' && Array.isArray(data.memories) && data.soul) {
        setCognition(data as CognitionSnapshotView);
      }
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetch('/api/world/overview')
      .then((res) => res.json())
      .then((data: { worlds?: unknown[] }) => {
        if (!cancelled && Array.isArray(data.worlds)) setUsableAssetCount(data.worlds.length);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  /** 保存冲突策略；失败时抛错，由设置页提示原因，界面保持原来的选择 */
  const handleChangeConflictPolicy = useCallback(async (policy: ConflictPolicy) => {
    const res = await fetch('/api/workspace/prefs', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conflictPolicy: policy }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.prefs?.conflictPolicy) throw new Error(data?.error || '保存冲突策略失败');
    setConflictPolicy(data.prefs.conflictPolicy);
  }, []);

  useEffect(() => {
    fetch('/api/gateway/providers')
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data.providers)) {
          setProviders(data.providers);
        }
        if (Array.isArray(data.keys)) {
          setKeyStatuses(data.keys);
        }
        if (data.piStatus && typeof data.piStatus === 'object') {
          setPiStatus(data.piStatus as PiRuntimeStatus);
        }
      })
      .catch(() => {});
    fetch('/api/workspace/prefs')
      .then((res) => res.json())
      .then((data) => {
        if (data.prefs?.conflictPolicy) {
          setConflictPolicy(data.prefs.conflictPolicy);
        }
      })
      .catch(() => {});
    refreshDags();
    refreshSkills();
    refreshTools();
    refreshCognition();
  }, [refreshDags, refreshSkills, refreshTools, refreshCognition]);

  /** 设置页保存密钥后，一并更新服务商与密钥状态 */
  const applyKeys = (nextProviders: ProviderStatus[], nextKeys: KeyConnectionStatus[]) => {
    setProviders(nextProviders);
    setKeyStatuses(nextKeys);
  };

  return {
    providers, keyStatuses, piStatus, dags, skills, skillTemplates, tools, cognition, setCognition, conflictPolicy,
    /** 是否有可用于工作桌面的来源、技能或工作流 */
    hasUsableAssets: usableAssetCount > 0 || skills.length > 0 || dags.length > 0,
    refreshDags, refreshSkills, refreshTools, refreshCognition, handleChangeConflictPolicy, applyKeys,
  };
}
