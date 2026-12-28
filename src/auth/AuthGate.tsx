/**
 * 登录门（前端）：包在 <App /> 外面。
 *
 *  - 启动时问服务端 /api/auth/me：未启用登录（本机开发）直接放行；已登录放行；否则显示登录页，此时不挂载 App，
 *    避免一堆 401 请求。
 *  - 统一拦截 fetch：任何 /api/* 返回 401（会话过期、被踢下线）就弹出登录层。App 仍保持挂载，
 *    正在编辑的内容不丢，登录成功后遮罩消失，失败的那次请求需要手动重试。
 *  - 主动退出登录则卸载 App，屏幕上不再留着数据。
 *  - useAuth() 给其它组件读当前用户与退出登录方法（不用层层传 props）。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Loader2, LogIn } from 'lucide-react';

interface AuthContextValue {
  /** 服务端是否启用了登录 */
  authRequired: boolean;
  user: string | null;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({ authRequired: false, user: null, logout: async () => {} });

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}

const UNAUTHENTICATED_EVENT = 'agentpod:unauthenticated';

/** 把请求目标解析成路径；解析不了返回空串 */
function pathOf(input: RequestInfo | URL): string {
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return new URL(raw, window.location.origin).pathname;
  } catch {
    return '';
  }
}

let interceptorInstalled = false;
/** 全局只装一次：/api/* 返回 401（登录相关接口除外）就广播事件 */
function installFetchInterceptor(): void {
  if (interceptorInstalled) return;
  interceptorInstalled = true;
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  const original = window.fetch.bind(window);
  const wrappedFetch: typeof window.fetch = async (input, init) => {
    const res = await original(input, init);
    if (res.status === 401) {
      const p = pathOf(input);
      if (p.startsWith('/api/') && !p.startsWith('/api/auth/')) {
        window.dispatchEvent(new Event(UNAUTHENTICATED_EVENT));
      }
    }
    return res;
  };
  try {
    const desc = Object.getOwnPropertyDescriptor(window, 'fetch');
    if (desc && !desc.configurable) {
      if (desc.writable) {
        window.fetch = wrappedFetch;
      }
      return;
    }
    Object.defineProperty(window, 'fetch', {
      value: wrappedFetch,
      writable: true,
      configurable: true,
      enumerable: desc?.enumerable ?? true,
    });
  } catch {
    // Some sandboxed/iframe environments lock window.fetch as non-configurable getter-only.
    // Skip global interception rather than crashing the application.
  }
}

type Phase = 'loading' | 'error' | 'setup' | 'login' | 'ready';

export function AuthGate({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>('loading');
  const [authRequired, setAuthRequired] = useState(false);
  const [user, setUser] = useState<string | null>(null);
  /** 是否曾经放行过：过期时保留 App（只盖遮罩），主动退出才卸载 */
  const [keepApp, setKeepApp] = useState(false);

  const check = useCallback(async () => {
    setPhase('loading');
    try {
      const res = await fetch('/api/auth/me');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        authRequired: boolean;
        needsSetup?: boolean;
        authenticated: boolean;
        user: string | null;
      };
      setAuthRequired(data.authRequired);
      setUser(data.user);
      if (!data.authRequired || data.authenticated) {
        setKeepApp(true);
        setPhase('ready');
      } else if (data.needsSetup) {
        setPhase('setup');
      } else {
        setPhase('login');
      }
    } catch {
      setPhase('error');
    }
  }, []);

  useEffect(() => {
    installFetchInterceptor();
    void check();
    const onExpired = () => setPhase((p) => (p === 'ready' ? 'login' : p));
    window.addEventListener(UNAUTHENTICATED_EVENT, onExpired);
    return () => window.removeEventListener(UNAUTHENTICATED_EVENT, onExpired);
  }, [check]);

  const logout = useCallback(async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } finally {
      setUser(null);
      setKeepApp(false);
      setPhase('login');
    }
  }, []);

  const ctx = useMemo(() => ({ authRequired, user, logout }), [authRequired, user, logout]);

  if (phase === 'loading' && !keepApp) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-500 text-sm">
        <Loader2 className="w-4 h-4 mr-2 animate-spin" /> 正在连接…
      </div>
    );
  }
  if (phase === 'error' && !keepApp) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-slate-50 text-sm text-slate-600">
        <div>无法连接服务端，请确认服务正在运行。</div>
        <button type="button" onClick={() => void check()} className="px-3 py-1.5 rounded-md bg-blue-600 text-white text-xs">
          重试
        </button>
      </div>
    );
  }

  const showLogin = phase === 'login';
  const showSetup = phase === 'setup';
  return (
    <AuthContext.Provider value={ctx}>
      {(keepApp || phase === 'ready') && children}
      {showSetup && (
        <SetupScreen
          onSuccess={(name) => {
            setUser(name);
            setKeepApp(true);
            setPhase('ready');
          }}
        />
      )}
      {showLogin && (
        <LoginScreen
          overlay={keepApp}
          onSuccess={(name) => {
            setUser(name);
            setKeepApp(true);
            setPhase('ready');
          }}
        />
      )}
    </AuthContext.Provider>
  );
}

function SetupScreen({ onSuccess }: { onSuccess: (user: string) => void }) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (password.length < 10) {
      setError('密码至少 10 个字符');
      return;
    }
    if (password !== confirm) {
      setError('两次输入的密码不一致');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = (await res.json().catch(() => ({}))) as { user?: string; error?: string };
      if (res.ok) {
        setPassword('');
        setConfirm('');
        onSuccess(data.user ?? username.trim());
        return;
      }
      setError(data.error || '初始化失败');
    } catch {
      setError('无法连接服务端，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="min-h-screen bg-slate-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="初始化管理员账号"
    >
      <form onSubmit={submit} className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 shadow-lg space-y-4">
        <div>
          <div className="text-base font-semibold text-slate-900">首次设置管理员密码</div>
          <div className="mt-1 text-xs text-slate-500 leading-relaxed">
            仅首次保存一次，保存后自动锁定并仅以 scrypt 哈希存于服务端；如在 Settings → Secrets 配置了{' '}
            <code className="font-mono">AGENTPOD_USER</code> / <code className="font-mono">AGENTPOD_PASSWORD_HASH</code>{' '}
            将优先使用 Secrets。
          </div>
        </div>
        <label className="block text-xs text-slate-600">
          用户名
          <input
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-500"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            maxLength={256}
          />
        </label>
        <label className="block text-xs text-slate-600">
          密码（至少 10 位）
          <input
            type="password"
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-500"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            autoFocus
            maxLength={256}
          />
        </label>
        <label className="block text-xs text-slate-600">
          确认密码
          <input
            type="password"
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-500"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="new-password"
            maxLength={256}
          />
        </label>
        {error && (
          <div role="alert" className="text-xs text-red-600">
            {error}
          </div>
        )}
        <button
          type="submit"
          disabled={busy || !username.trim() || !password || !confirm}
          className="w-full inline-flex items-center justify-center gap-2 rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />}
          设置并进入工作台
        </button>
      </form>
    </div>
  );
}

function LoginScreen({ overlay, onSuccess }: { overlay: boolean; onSuccess: (user: string) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = (await res.json().catch(() => ({}))) as { user?: string; error?: string; retryAfterSec?: number };
      if (res.ok) {
        setPassword('');
        onSuccess(data.user ?? username);
        return;
      }
      if (res.status === 429) {
        const min = Math.max(1, Math.ceil((data.retryAfterSec ?? 60) / 60));
        setError(`尝试次数过多，请约 ${min} 分钟后再试`);
      } else {
        setError(data.error || '登录失败');
      }
    } catch {
      setError('无法连接服务端，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={`${overlay ? 'fixed inset-0 z-[1000] bg-slate-900/60 backdrop-blur-sm' : 'min-h-screen bg-slate-50'} flex items-center justify-center p-4`}
      role="dialog"
      aria-modal="true"
      aria-label="登录"
    >
      <form onSubmit={submit} className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 shadow-lg space-y-4">
        <div>
          <div className="text-base font-semibold text-slate-900">登录 AgentPod</div>
          {overlay && <div className="mt-1 text-xs text-slate-500">登录已过期，请重新登录。当前页面内容会保留。</div>}
        </div>
        <label className="block text-xs text-slate-600">
          用户名
          <input
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-500"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            autoFocus
            maxLength={256}
          />
        </label>
        <label className="block text-xs text-slate-600">
          密码
          <input
            type="password"
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-500"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            maxLength={256}
          />
        </label>
        {error && (
          <div role="alert" className="text-xs text-red-600">
            {error}
          </div>
        )}
        <button
          type="submit"
          disabled={busy || !username || !password}
          className="w-full inline-flex items-center justify-center gap-2 rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />}
          登录
        </button>
      </form>
    </div>
  );
}
