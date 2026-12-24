/** 示例会话：首次打开时才载入示例工作簿。 */
import { useCallback, useState } from 'react';
import type { ChatSession, WorkbookSummary } from '../shared/types';
import { buildWorkbookIntroMessage } from './chatView';
import type { SessionStore } from './useSessionStore';

export function useSampleSession({ updateSession, setBannerError }: Pick<SessionStore, 'updateSession'> & {
  setBannerError: (text: string | null) => void;
}) {
  const [isLoadingSample, setIsLoadingSample] = useState(false);

  // Lazy-hydrate sample session if it has sampleKey and no workbook loaded yet
  const hydrateSampleIfNeeded = useCallback(
    async (session: ChatSession) => {
      if (!session.sampleKey) return;
      if (session.workbook && session.messages.length > 0) return;

      setIsLoadingSample(true);
      setBannerError(null);
      try {
        const res = await fetch('/api/workbook/sample', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sampleKey: session.sampleKey }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '示例工作簿加载失败');
        const wb = data as WorkbookSummary;
        const intro = buildWorkbookIntroMessage(wb);
        updateSession(session.id, (s) => ({
          ...s,
          workbook: wb,
          messages: s.messages.length === 0 ? [intro] : s.messages,
        }));
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : '示例数据加载失败');
      } finally {
        setIsLoadingSample(false);
      }
    },
    [updateSession]
  );

  return { isLoadingSample, hydrateSampleIfNeeded };
}
