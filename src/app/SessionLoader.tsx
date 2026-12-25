/** 先从服务端读出会话再显示页面；读取失败时只给重试，不能用空列表继续，否则像是会话全丢了。 */
import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import App from '../App';
import type { ChatSession } from '../shared/types';
import { SessionSync } from './sessionSync';

export interface SessionBoot {
  sync: SessionSync;
  sessions: ChatSession[];
  notice: string | null;
}

export function SessionLoader() {
  const [boot, setBoot] = useState<SessionBoot | null>(null);
  const [failed, setFailed] = useState(false);
  const syncRef = useRef<SessionSync | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    const sync = new SessionSync({ fetch: (...args) => window.fetch(...args), storage: localStorage });
    syncRef.current = sync;
    try {
      const loaded = await sync.load();
      if (syncRef.current === sync) setBoot({ sync, ...loaded });
    } catch {
      if (syncRef.current === sync) setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      syncRef.current?.stop();
      syncRef.current = null;
    };
  }, [load]);

  if (boot) return <App boot={boot} />;
  if (failed) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-slate-50 text-sm text-slate-600">
        <div>会话没有读出来，请确认服务正在运行。已保存的会话不受影响。</div>
        <button type="button" onClick={() => void load()} className="px-3 py-1.5 rounded-md bg-blue-600 text-white text-xs">
          重试
        </button>
      </div>
    );
  }
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-500 text-sm">
      <Loader2 className="w-4 h-4 mr-2 animate-spin" /> 正在读取会话…
    </div>
  );
}
