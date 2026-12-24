/** Token 用量：全局累计存在本地，同时记到对应会话。 */
import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import type { ChatSession, GlobalUsageStats, ModelTokenRecord, TokenUsage } from '../shared/types';
import { EMPTY_USAGE_STATS, USAGE_STORAGE_KEY, loadInitialUsageStats } from './appStorage';

export function useUsageStats(setSessions: Dispatch<SetStateAction<ChatSession[]>>) {
  const [usageStats, setUsageStats] = useState<GlobalUsageStats>(loadInitialUsageStats);

  useEffect(() => {
    try {
      localStorage.setItem(USAGE_STORAGE_KEY, JSON.stringify(usageStats));
    } catch {
      // Ignore
    }
  }, [usageStats]);

  const recordUsageIntoStats = useCallback(
    (sessionId: string, usage?: TokenUsage, breakdown?: ModelTokenRecord[]) => {
      if (!usage || usage.totalTokens <= 0) return;

      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s;
          const prevUsage = s.tokenUsage || {
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
          };
          return {
            ...s,
            tokenUsage: {
              promptTokens: prevUsage.promptTokens + usage.promptTokens,
              completionTokens: prevUsage.completionTokens + usage.completionTokens,
              totalTokens: prevUsage.totalTokens + usage.totalTokens,
            },
          };
        })
      );

      setUsageStats((prev) => {
        const nextByModel = { ...prev.byModel };
        if (breakdown && breakdown.length > 0) {
          for (const item of breakdown) {
            const key = `${item.provider}:${item.modelId}:${item.tier}`;
            const cur = nextByModel[key] || {
              provider: item.provider,
              modelId: item.modelId,
              tier: item.tier,
              promptTokens: 0,
              completionTokens: 0,
              totalTokens: 0,
              calls: 0,
            };
            nextByModel[key] = {
              ...cur,
              promptTokens: cur.promptTokens + item.promptTokens,
              completionTokens: cur.completionTokens + item.completionTokens,
              totalTokens: cur.totalTokens + item.totalTokens,
              calls: cur.calls + item.calls,
            };
          }
        }
        return {
          totalPromptTokens: prev.totalPromptTokens + usage.promptTokens,
          totalCompletionTokens: prev.totalCompletionTokens + usage.completionTokens,
          totalTokens: prev.totalTokens + usage.totalTokens,
          totalRequests: prev.totalRequests + 1,
          byModel: nextByModel,
          updatedAt: new Date().toISOString(),
        };
      });
    },
    []
  );

  return { usageStats, resetUsage: () => setUsageStats(EMPTY_USAGE_STATS), recordUsageIntoStats };
}
