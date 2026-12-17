import { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';

export interface HeaderToastMessage {
  type: 'ok' | 'err';
  text: string;
}

interface HeaderToastProps {
  message: HeaderToastMessage | null;
  onClose: () => void;
  /** Auto-dismiss delay in ms (default: 4000ms for ok, 6500ms for err; <= 0 disables auto-dismiss) */
  durationMs?: number;
  testId?: string;
}

/**
 * 页眉悬浮 Toast：挂载在带有 `relative` 的页眉容器内，
 * 浮于页眉顶部居中，不挤压正文布局、不随正文滚动消失。
 */
export function HeaderToast({ message, onClose, durationMs, testId }: HeaderToastProps) {
  const [paused, setPaused] = useState(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    setPaused(false);
  }, [message]);

  useEffect(() => {
    if (!message || paused) return;
    const delay = durationMs ?? (message.type === 'ok' ? 4000 : 6500);
    if (delay <= 0) return;
    const timer = setTimeout(() => {
      onCloseRef.current();
    }, delay);
    return () => clearTimeout(timer);
  }, [message, paused, durationMs]);

  if (!message) return null;

  const isErr = message.type === 'err';

  return (
    <div className="pointer-events-none absolute inset-x-3 top-2 z-50 flex justify-center">
      <div
        role={isErr ? 'alert' : 'status'}
        aria-live={isErr ? 'assertive' : 'polite'}
        data-testid={testId}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        className={`header-toast-enter pointer-events-auto inline-flex items-start gap-2 max-w-xl rounded-lg border px-3 py-2 text-xs shadow-lg backdrop-blur-xs ${
          isErr
            ? 'border-red-200 bg-red-50/95 text-red-900'
            : 'border-emerald-200 bg-emerald-50/95 text-emerald-900'
        }`}
      >
        {isErr ? (
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" strokeWidth={1.5} />
        ) : (
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" strokeWidth={1.5} />
        )}
        <span className="leading-relaxed break-words min-w-0 flex-1">{message.text}</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭提示"
          className={`p-0.5 rounded transition-colors shrink-0 ${
            isErr ? 'text-red-700/75 hover:text-red-950 hover:bg-red-100' : 'text-emerald-700/75 hover:text-emerald-950 hover:bg-emerald-100'
          }`}
        >
          <X className="w-3.5 h-3.5" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
}
