import { useEffect, useState } from 'react';
import type { KnowledgeRule } from '../shared/knowledgeRules';

interface InterviewTask {
  id: string;
  topic: string;
  purpose: string;
  status: string;
  notes: string[];
}

interface CorrectionRecord {
  id: string;
  excerpt: string;
  stored: boolean;
  taskId?: string;
  status?: string;
  verdict?: string | null;
  reason?: string;
}

export function KnowledgePanel() {
  const [rules, setRules] = useState<KnowledgeRule[]>([]);
  const [interviews, setInterviews] = useState<InterviewTask[]>([]);
  const [corrections, setCorrections] = useState<CorrectionRecord[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [topic, setTopic] = useState('停机口径');
  const [metric, setMetric] = useState('downtime');
  const [appliesTo, setAppliesTo] = useState('L1');
  const [unit, setUnit] = useState('min');
  const [threshold, setThreshold] = useState('30');
  const [boundary, setBoundary] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState('');

  const reload = () => {
    fetch('/api/knowledge')
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || '知识库读取失败');
        setRules(Array.isArray(body.rules) ? body.rules : []);
        setInterviews(Array.isArray(body.interviews) ? body.interviews : []);
        setCorrections(Array.isArray(body.corrections) ? body.corrections : []);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '知识库读取失败'));
  };

  useEffect(() => { reload(); }, []);

  const post = async (url: string, body: unknown) => {
    setError(null);
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '操作失败');
    reload();
  };

  return (
    <section className="space-y-4" data-testid="knowledge-panel">
      <p className="text-xs text-slate-500">会话里的纠错默认不进入知识库。确认后的规则才参与判定，撤回后相关判断失效。</p>
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex gap-2">
        <input value={topic} onChange={(event) => setTopic(event.target.value)} aria-label="访谈主题" className="flex-1 rounded-md border border-slate-200 px-3 py-1.5 text-xs" />
        <button type="button" data-testid="start-interview" className="rounded-md bg-slate-900 px-3 py-1.5 text-xs text-white" onClick={() => post('/api/knowledge/interviews', { topic, purpose: '核对适用范围和反例' }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '操作失败'))}>
          发起访谈
        </button>
      </div>
      <div className="space-y-2">
        {interviews.map((task) => (
          <article key={task.id} className="rounded-lg border border-slate-200 bg-white px-4 py-3" data-testid={`interview-${task.id}`}>
            <h3 className="text-sm font-semibold text-slate-900">{task.topic} · {task.id}</h3>
            {task.notes.map((n,i)=><p key={i} className="text-xs whitespace-pre-wrap">{n}</p>)}
            <p className="mt-1 text-xs text-slate-500">{task.purpose} · {task.status}</p>
            <div className="mt-2 flex gap-2">
              <button type="button" className="text-xs underline" onClick={() => {
                const note=window.prompt('请填写核对结果、适用范围或反例');
                if(note?.trim()) void post('/api/knowledge/interviews/'+task.id,{status:'paused',note}).catch(e=>setError(e.message));
              }}>续访</button>
              <button type="button" className="text-xs underline" onClick={() => post(`/api/knowledge/interviews/${task.id}`, { status: 'confirmed', note: '本人确认' })}>确认</button>
              <button type="button" className="text-xs underline" onClick={() => post(`/api/knowledge/interviews/${task.id}`, { status: 'withdrawn', note: '撤回' })}>撤回</button>
            </div>
          </article>
        ))}
      </div>
      <div className="space-y-2" data-testid="knowledge-review-queue">
        <h3 className="text-sm font-semibold text-slate-900">待审核片段</h3>
        {corrections.filter((item) => item.status !== 'confirmed' && item.status !== 'withdrawn').length === 0 && (
          <p className="text-xs text-slate-500">还没有提交到中心的纠错。</p>
        )}
        {corrections.filter((item) => item.status !== 'confirmed' && item.status !== 'withdrawn').map((item) => (
          <label key={item.id} className="flex items-start gap-2 rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs" data-testid={`correction-${item.id}`}>
            <input
              type="checkbox"
              checked={selected.includes(item.id)}
              onChange={(event) => setSelected((current) => event.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id))}
            />
            <span>
              <span className="block text-slate-900">{item.excerpt}</span>
              <span className="block text-slate-500">任务 {item.taskId ?? '无'} · {item.verdict ?? '未标注'} · {item.reason || '无原因'}</span>
            </span>
          </label>
        ))}
        <button type="button" data-testid="batch-annotate" className="rounded-md border border-slate-200 px-3 py-1.5 text-xs" onClick={() => post('/api/knowledge/corrections/annotate', { ids: selected, verdict: 'wrong', reason: '中心批量核对反例' }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '操作失败'))}>批量标为错误</button>
        <div className="grid grid-cols-2 gap-2">
          <input value={metric} onChange={(event) => setMetric(event.target.value)} aria-label="指标" className="rounded-md border border-slate-200 px-2 py-1.5 text-xs" />
          <input value={appliesTo} onChange={(event) => setAppliesTo(event.target.value)} aria-label="适用对象" className="rounded-md border border-slate-200 px-2 py-1.5 text-xs" />
          <input value={unit} onChange={(event) => setUnit(event.target.value)} aria-label="单位" className="rounded-md border border-slate-200 px-2 py-1.5 text-xs" />
          <input value={threshold} onChange={(event) => setThreshold(event.target.value)} aria-label="阈值" className="rounded-md border border-slate-200 px-2 py-1.5 text-xs" />
          <select aria-label="阈值边界" value={boundary} onChange={e=>setBoundary(e.target.value)}><option value="">选择边界</option><option value="inclusive">含等号</option><option value="exclusive">不含等号</option></select>
          <label>生效日（默认今天 UTC）<input type="date" value={effectiveFrom} onChange={e=>setEffectiveFrom(e.target.value)} /></label>
        </div>
        {corrections.filter((item) => item.status !== 'withdrawn').map((item) => (
          <div key={`confirm-${item.id}`} className="flex gap-2">
            {item.status !== 'confirmed' && (
              <button type="button" className="text-xs underline" data-testid={`confirm-${item.id}`} onClick={() => post(`/api/knowledge/corrections/${item.id}/confirm`, { metric, unit, threshold: threshold.trim() ? Number(threshold) : null, boundary, appliesTo, clause: item.excerpt, effectiveFrom }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '操作失败'))}>确认 {item.id}</button>
            )}
            <button type="button" className="text-xs underline" data-testid={`withdraw-${item.id}`} onClick={() => post(`/api/knowledge/corrections/${item.id}/withdraw`, {}).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '操作失败'))}>撤回 {item.id}</button>
          </div>
        ))}
      </div>
      <div className="space-y-2">
        {rules.map((rule) => (
          <article key={`${rule.id}-${rule.version}`} className="rounded-lg border border-slate-200 bg-white px-4 py-3">
            <h3 className="text-sm font-semibold text-slate-900">{rule.clause}</h3>
            <p className="mt-1 text-xs text-slate-500">{rule.id}@{rule.version} · {rule.status} · {rule.unit} {rule.threshold}</p>
            {rule.status === 'candidate' && (
              <button type="button" className="mt-2 text-xs underline" onClick={() => post(`/api/knowledge/rules/${encodeURIComponent(rule.id)}/${rule.version}/approve`, {})}>确认规则</button>
            )}
            {rule.status === 'approved' && (
              <button type="button" className="mt-2 text-xs underline" onClick={() => post(`/api/knowledge/rules/${encodeURIComponent(rule.id)}/${rule.version}/withdraw`, {})}>撤回规则</button>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
