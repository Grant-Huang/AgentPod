/**
 * 会话与服务端的同步。服务端保存全部会话；浏览器只暂存还没存上去的，
 * 这样断网或刚改完就关页面时，下次打开仍能补存。
 *
 * 判断“改过没有”靠对象引用：界面每次修改会话都会生成新对象。
 */
import type { ChatSession } from '../shared/types';
import { SESSIONS_STORAGE_KEY, createEmptySession, restoreSession, starterSessions } from './appStorage';

/** 流式输出时会话变化很快，合并到这个间隔保存一次 */
const SAVE_DELAY_MS = 1500;
const RETRY_DELAY_MS = 10_000;

interface SessionSyncDeps {
  fetch: typeof fetch;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
}

/** 前台流不会跨页面恢复，保存时一律记为已停 */
const toStored = (s: ChatSession): ChatSession => ({
  ...s,
  messages: s.messages.map((m) => ({ ...m, isStreaming: false })),
});

export class SessionSync {
  /** 保存失败时通知界面；同一次故障只通知一次，恢复后再出错会重新通知 */
  onProblem: ((text: string) => void) | null = null;
  private readonly deps: SessionSyncDeps;
  /** 服务端已有的会话，以及存上去的那一版 */
  private readonly saved = new Map<string, ChatSession>();
  private current: ChatSession[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private saving = false;
  private failing = false;
  private stopped = false;

  constructor(deps: SessionSyncDeps) {
    this.deps = deps;
  }

  /** 读出全部会话，并入浏览器里没存上去的。读取失败会抛错：不能当成“没有会话”继续 */
  async load(): Promise<{ sessions: ChatSession[]; notice: string | null }> {
    const res = await this.deps.fetch('/api/sessions');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { sessions: ChatSession[]; damaged: number; attachmentWarning?: string };
    const unsaved = new Map(this.readUnsaved().map((s) => [s.id, s]));
    const sessions = data.sessions.map((remote) => {
      const local = unsaved.get(remote.id);
      unsaved.delete(remote.id);
      if (local && local.updatedAt >= remote.updatedAt) {
        // 服务端是旧版本：登记为已有，但引用不同，稍后会补存
        this.saved.set(remote.id, remote);
        return restoreSession(local);
      }
      const restored = restoreSession(remote);
      this.saved.set(remote.id, restored);
      return restored;
    });
    sessions.unshift(...[...unsaved.values()].map(restoreSession));
    if (!sessions.length) sessions.push(...starterSessions());
    else if (sessions.every((s) => s.scope === 'desktop')) sessions.unshift(createEmptySession());
    const notice = [
      data.damaged ? `有 ${data.damaged} 个会话文件损坏，没有显示；原文件仍保留在服务器上` : '',
      data.attachmentWarning ?? '',
    ].filter(Boolean).join('。');
    return { sessions, notice: notice || null };
  }

  /** 会话有变化时调用：先暂存到浏览器，再安排保存到服务端 */
  update(sessions: ChatSession[]): void {
    this.current = sessions;
    this.stash();
    if (this.deleted().length) this.schedule(0);
    else if (this.unsaved().length) this.schedule(SAVE_DELAY_MS);
  }

  /** 页面卸载（例如退出登录）后不再保存；没存上去的留在浏览器，下次打开补存 */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private unsaved(): ChatSession[] {
    return this.current.filter((s) => this.saved.get(s.id) !== s);
  }

  private deleted(): string[] {
    const ids = new Set(this.current.map((s) => s.id));
    return [...this.saved.keys()].filter((id) => !ids.has(id));
  }

  private schedule(delay: number): void {
    if (this.stopped || this.saving) return;
    if (this.timer) {
      // 已有排队的保存就等它；只有删除需要提前
      if (delay > 0) return;
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, delay);
  }

  private async flush(): Promise<void> {
    this.saving = true;
    let problem = '';
    for (const id of this.deleted()) {
      const error = await this.send(id, { method: 'DELETE' });
      if (error) problem = error;
      else this.saved.delete(id);
    }
    for (const s of this.unsaved()) {
      if (this.stopped) break;
      const error = await this.send(s.id, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(toStored(s)),
      });
      if (error) problem = error;
      else this.saved.set(s.id, s);
    }
    this.saving = false;
    this.stash();
    if (problem && !this.failing && !this.stopped) this.onProblem?.(`会话没有保存到服务器，会自动重试。${problem}`);
    this.failing = Boolean(problem);
    if (this.deleted().length || this.unsaved().length) this.schedule(problem ? RETRY_DELAY_MS : SAVE_DELAY_MS);
  }

  /** 成功返回空串，失败返回原因 */
  private async send(id: string, init: RequestInit): Promise<string> {
    try {
      const res = await this.deps.fetch(`/api/sessions/${encodeURIComponent(id)}`, init);
      if (res.ok) return '';
      if (res.status === 413) return '会话内容过大';
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
      return typeof body?.error === 'string' ? body.error : `HTTP ${res.status}`;
    } catch {
      return '无法连接服务端';
    }
  }

  private readUnsaved(): ChatSession[] {
    try {
      const parsed: unknown = JSON.parse(this.deps.storage.getItem(SESSIONS_STORAGE_KEY) || '[]');
      return Array.isArray(parsed) ? (parsed as ChatSession[]) : [];
    } catch {
      return [];
    }
  }

  private stash(): void {
    const unsaved = this.unsaved();
    try {
      if (unsaved.length) this.deps.storage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(unsaved.map(toStored)));
      else this.deps.storage.removeItem(SESSIONS_STORAGE_KEY);
    } catch {
      // 浏览器空间不足：去掉过期的暂存，避免下次打开时盖掉服务端的新版本；内容仍会保存到服务端
      this.deps.storage.removeItem(SESSIONS_STORAGE_KEY);
    }
  }
}
