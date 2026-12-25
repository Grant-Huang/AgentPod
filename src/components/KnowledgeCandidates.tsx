/** 资产中心的知识候选：从会话里提候选，FDE 逐条改正、确认或忽略，确认后导出 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CANDIDATE_KINDS,
  type CandidateKind,
  type CandidateList,
  type CandidateScanResult,
  type CandidateStatus,
  type CandidateView,
} from '../shared/knowledgeCandidates';
import type { GatewaySettings } from '../shared/types';

const API = '/api/knowledge/candidates';
const STATUS: Record<CandidateStatus, string> = { pending: '待确认', confirmed: '已确认', dismissed: '已忽略' };
const FIELD = 'rounded-md border border-slate-200 px-2 py-1.5 text-xs';
const BUTTON = 'rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs disabled:opacity-50';

class CallError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function call<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new CallError(data.error || '操作失败', res.status);
  return data as T;
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : '操作失败');

function CandidateCard({ item, onDecide }: {
  item: CandidateView;
  onDecide: (id: string, action: string, body?: unknown) => Promise<void>;
}) {
  const [draft, setDraft] = useState({ kind: item.kind, title: item.title, content: item.content, scope: item.scope });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = item.status === 'pending';
  // 改过文字后才出现的同主题条目由服务端发现（409）
  const [clash, setClash] = useState(item.related.some((r) => r.status === 'confirmed'));

  const decide = async (action: string, body?: unknown) => {
    setBusy(true);
    setError('');
    try {
      await onDecide(item.id, action, body);
    } catch (e) {
      setError(messageOf(e));
      if (e instanceof CallError && e.status === 409) setClash(true);
      setBusy(false);
    }
  };

  const tags = [
    item.affectsNumbers && '会影响数字',
    item.corrected && '用户纠正过',
    item.sessionCount > 1 && `${item.sessionCount} 个会话提到`,
  ].filter(Boolean);

  return (
    <article className="space-y-2 rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs" data-testid="candidate">
      {tags.length > 0 && <p className="text-amber-700">{tags.join(' · ')}</p>}
      {pending ? (
        <div className="grid grid-cols-2 gap-2">
          <input aria-label="主题" className={FIELD} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
          <select aria-label="类别" className={FIELD} value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as CandidateKind })}>
            {Object.entries(CANDIDATE_KINDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <textarea aria-label="内容" rows={2} className={`${FIELD} col-span-2`} value={draft.content} onChange={(e) => setDraft({ ...draft, content: e.target.value })} />
          <input aria-label="适用范围" placeholder="适用范围（必填），例如：全厂、3 号线" className={`${FIELD} col-span-2`} value={draft.scope} onChange={(e) => setDraft({ ...draft, scope: e.target.value })} />
        </div>
      ) : (
        <div>
          <h4 className="font-semibold text-slate-900">{item.title}</h4>
          <p className="text-slate-900">{item.content}</p>
          <p className="text-slate-500">{CANDIDATE_KINDS[item.kind]} · {item.scope || '未写适用范围'}</p>
        </div>
      )}
      {item.related.length > 0 && (
        <div className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">
          同一主题的其他说法，请核对是否矛盾：
          {item.related.map((r) => <p key={r.id}>{STATUS[r.status]}：{r.content}（{r.scope || '未写适用范围'}）</p>)}
        </div>
      )}
      <details>
        <summary className="cursor-pointer text-slate-500">来源原话（{item.sources.length}）</summary>
        {item.sources.map((s) => (
          <p key={`${s.sessionId}-${s.messageId}`} className="mt-1 text-slate-600">
            “{s.quote}” · {s.sessionTitle} · {new Date(s.at).toLocaleString()}
          </p>
        ))}
      </details>
      {error && <p className="text-red-600" role="alert">{error}</p>}
      <div className="flex gap-2">
        {pending ? (
          <>
            <button type="button" disabled={busy} className="rounded-md bg-slate-900 px-3 py-1.5 text-white disabled:opacity-50" onClick={() => decide('confirm', { ...draft, acceptRelated: clash })}>
              {clash ? '仍要确认' : '确认'}
            </button>
            <button type="button" disabled={busy} className={BUTTON} onClick={() => decide('dismiss')}>忽略</button>
          </>
        ) : (
          <button type="button" disabled={busy} className={BUTTON} onClick={() => decide('reopen')}>退回待确认</button>
        )}
      </div>
    </article>
  );
}

export function KnowledgeCandidates({ settings }: { settings: GatewaySettings }) {
  const [list, setList] = useState<CandidateList | null>(null);
  const [status, setStatus] = useState<CandidateStatus>('pending');
  const [scanning, setScanning] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const stop = useRef(false);

  const reload = useCallback(async () => setList(await call<CandidateList>(API)), []);

  useEffect(() => {
    stop.current = false;
    reload().catch((e) => setError(messageOf(e)));
    // 离开页面就不再整理后面的会话；已整理的进度在服务端
    return () => { stop.current = true; };
  }, [reload]);

  const scan = async () => {
    stop.current = false;
    setScanning(true);
    setError('');
    setNote('正在整理…');
    const skip: string[] = [];
    let added = 0;
    let merged = 0;
    try {
      for (let remaining = 1; remaining > 0 && !stop.current; ) {
        const result = await call<CandidateScanResult>(`${API}/scan`, { settings, skip });
        added += result.added;
        merged += result.merged;
        remaining = result.remaining;
        if (result.failedSessionId) skip.push(result.failedSessionId);
        setNote(`正在整理，还剩 ${remaining} 个会话…`);
        await reload();
      }
      setNote(`${stop.current ? '已停止' : '整理完成'}：新增 ${added} 条，并入已有 ${merged} 条${skip.length ? `；${skip.length} 个会话模型没有给出有效结果，可再试` : ''}`);
    } catch (e) {
      setNote('');
      setError(messageOf(e));
    } finally {
      setScanning(false);
    }
  };

  const decide = async (id: string, action: string, body: unknown = {}) => {
    await call(`${API}/${id}/${action}`, body);
    await reload();
  };

  const count = (s: CandidateStatus) => list?.candidates.filter((c) => c.status === s).length ?? 0;
  const shown = list?.candidates.filter((c) => c.status === status) ?? [];

  return (
    <section className="space-y-3" data-testid="knowledge-candidates">
      <div>
        <h3 className="text-sm font-semibold text-slate-900">从会话提取的知识候选</h3>
        <p className="mt-1 text-xs text-slate-500">
          系统从会话里找出可复用的口径、名称对应、规则和经验，由 FDE 确认。未确认的不会用于计算。确认前请删去人名和客户数据：导出并导入 MOM-MCP 后，能查询这个来源的人都能看到，写报告时也会自动附上。
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {scanning ? (
          <button type="button" className={BUTTON} onClick={() => { stop.current = true; }}>停止</button>
        ) : (
          <button type="button" className="rounded-md bg-slate-900 px-3 py-1.5 text-xs text-white disabled:opacity-50" disabled={!list?.unscanned} onClick={() => void scan()}>
            {list && !list.unscanned ? '会话都已整理' : `整理会话（${list?.unscanned ?? '…'} 个有新内容）`}
          </button>
        )}
        {count('confirmed') > 0 && <a className={BUTTON} href={`${API}/export`} download="agentpod-knowledge.json">导出已确认（{count('confirmed')}）</a>}
        <span className="text-xs text-slate-500" role="status">{note}</span>
      </div>
      {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
      <div className="flex gap-3 text-xs" role="tablist" aria-label="候选状态">
        {(Object.keys(STATUS) as CandidateStatus[]).map((s) => (
          <button key={s} type="button" role="tab" aria-selected={s === status} className={s === status ? 'font-semibold text-blue-700' : 'text-slate-600'} onClick={() => setStatus(s)}>
            {STATUS[s]} {count(s)}
          </button>
        ))}
      </div>
      {list && shown.length === 0 && <p className="text-xs text-slate-500">没有{STATUS[status]}的条目。</p>}
      {shown.map((item) => <CandidateCard key={`${item.id}-${item.status}`} item={item} onDecide={decide} />)}
    </section>
  );
}
