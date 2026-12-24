/** 会话区的滚动位置与输入焦点。 */
import { useEffect, useRef } from 'react';
import type { SessionStore } from './useSessionStore';

export type ConversationViewport = ReturnType<typeof useConversationViewport>;

export function useConversationViewport({ messages, isStreaming }: Pick<SessionStore, 'messages' | 'isStreaming'>) {
  const sessionReturnRef = useRef<{ scrollTop: number; restoreFocus: boolean } | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const sc = scrollContainerRef.current;
    if (sc) {
      sc.scrollTo({ top: sc.scrollHeight, behavior: 'smooth' });
    } else {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, isStreaming]);

  const rememberSessionReturn = () => {
    sessionReturnRef.current = {
      scrollTop: scrollContainerRef.current?.scrollTop ?? 0,
      restoreFocus: true,
    };
  };

  const restoreSessionReturn = () => {
    const saved = sessionReturnRef.current;
    sessionReturnRef.current = null;
    if (!saved) return;
    // 等全页中心卸掉后再恢复，避免关闭按钮把焦点留在 body
    window.setTimeout(() => {
      if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = saved.scrollTop;
      if (saved.restoreFocus) textareaRef.current?.focus();
    }, 0);
  };

  const focusComposer = () => {
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  return { messagesEndRef, scrollContainerRef, textareaRef, rememberSessionReturn, restoreSessionReturn, focusComposer };
}
