/** 右侧栏正在显示的产物；新生成的产物自动打开。 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SessionStore } from './useSessionStore';

export function useOpenArtifact({ activeSessionId, isCompareSession, messages }: Pick<SessionStore, 'activeSessionId' | 'isCompareSession' | 'messages'>) {
  /** 右侧栏正在显示的产物；只在当前会话里能找到它时才显示 */
  const [openArtifactId, setOpenArtifactId] = useState<string | undefined>();
  const sessionArtifacts = useMemo(
    () => (isCompareSession ? [] : messages.flatMap((m) => m.artifacts ?? []).filter((a) => a.previewContent)),
    [isCompareSession, messages],
  );
  const openArtifact = sessionArtifacts.find((a) => a.artifactId === openArtifactId);
  // 当前会话里新生成的产物自动在右侧打开；切换会话或刷新页面时已有的产物不算新的
  const seenArtifactsRef = useRef<{ sessionId: string; ids: Set<string> } | null>(null);
  useEffect(() => {
    const seen = seenArtifactsRef.current;
    const fresh = seen?.sessionId === activeSessionId ? sessionArtifacts.filter((a) => !a.companion && !seen.ids.has(a.artifactId)) : [];
    seenArtifactsRef.current = { sessionId: activeSessionId, ids: new Set(sessionArtifacts.map((a) => a.artifactId)) };
    // 窄屏的右侧栏会盖住整个对话，不自动弹出
    if (fresh.length > 0 && window.matchMedia('(min-width: 1024px)').matches) {
      setOpenArtifactId(fresh[fresh.length - 1].artifactId);
    }
  }, [activeSessionId, sessionArtifacts]);

  return { openArtifact, setOpenArtifactId };
}
