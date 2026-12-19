import { useEffect, useState } from 'react';
import type { WorkflowTemplate, WorkflowTraceStep } from '../shared/workflowTemplates';

interface WorkflowRunView {
  id: string;
  templateId: string;
  version: number;
  status: string;
  reason: string;
  output: unknown;
  trace: WorkflowTraceStep[];
  sourceLabel: string;
}

export function WorkflowTemplatePanel() {
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [sourceLabel, setSourceLabel] = useState('');
  const [sop, setSop] = useState('1. 核对当班计划与报工（SOP §4.1）\n2. 现场确认交接事项');
  const [line, setLine] = useState('L1');
  const [shift, setShift] = useState('A');
  const [ticket, setTicket] = useState('WO-100');
  const [similar, setSimilar] = useState<Array<{ id: string; version: number; name: string; score: number }>>([]);
  const [run, setRun] = useState<WorkflowRunView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = () => {
    fetch('/api/workflows')
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || '工作流读取失败');
        setTemplates(Array.isArray(body.templates) ? body.templates : []);
        setSourceLabel(typeof body.sourceLabel === 'string' ? body.sourceLabel : '');
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '工作流读取失败'));
  };

  useEffect(() => { reload(); }, []);

  const post = async (url: string, body: unknown) => {
    setError(null);
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await response.json();
    if (data.run) setRun(data.run);
    if (!response.ok && !data.run) throw new Error(data.error || '操作失败');
    if (!response.ok && data.run) setError(data.run.reason || '运行已安全退出');
    reload();
    return data;
  };

  return (
    <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-4" data-testid="workflow-template-panel">
      <div>
        <h3 className="text-sm font-medium text-slate-900">可审核工作流</h3>
        <p className="text-xs text-slate-500">候选保留步骤来源。发布后固定依赖版本。{sourceLabel ? ` ${sourceLabel}。` : ''}</p>
      </div>
      {error && <p className="text-xs text-amber-700" data-testid="workflow-error">{error}</p>}
      <label className="block text-xs text-slate-600">
        SOP 步骤
        <textarea data-testid="workflow-sop" className="mt-1 w-full rounded-md border border-slate-200 p-2 text-xs" rows={3} value={sop} onChange={(event) => setSop(event.target.value)} />
      </label>
      <button type="button" data-testid="workflow-extract" className="rounded-md bg-slate-900 px-3 py-1.5 text-xs text-white" onClick={() => post('/api/workflows/extract', { source: 'sop', name: '交班核对候选', text: sop }).then((data) => setSimilar(Array.isArray(data.similar) ? data.similar : [])).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '提取失败'))}>
        提取候选
      </button>
      {similar.length > 0 && (
        <p className="text-xs text-slate-600" data-testid="workflow-similar">相似流程：{similar.map((item) => `${item.name}@${item.version}`).join('、')}</p>
      )}
      <div className="flex flex-wrap gap-2 text-xs">
        <label>产线 <input data-testid="workflow-line" className="rounded border border-slate-200 px-2 py-1" value={line} onChange={(event) => setLine(event.target.value)} /></label>
        <label>班次 <input data-testid="workflow-shift" className="rounded border border-slate-200 px-2 py-1" value={shift} onChange={(event) => setShift(event.target.value)} /></label>
        <label>工单 <input data-testid="workflow-ticket" className="rounded border border-slate-200 px-2 py-1" value={ticket} onChange={(event) => setTicket(event.target.value)} /></label>
      </div>
      <ul className="space-y-2">
        {templates.map((item) => (
          <li key={`${item.id}@${item.version}`} className="rounded-md border border-slate-100 p-2 text-xs" data-testid={`workflow-${item.id}-${item.version}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{item.name} · v{item.version} · {item.status}{item.fullyAutomatic ? '' : ' · 含人工或写入步骤'}</span>
              <span className="text-slate-500">依赖 {item.dependencies.map((dep) => `${dep.templateId}@${dep.version}`).join('、') || '无'}</span>
            </div>
            <p className="mt-1 text-slate-500">{item.steps.map((step) => `${step.name}（${step.source.locator}）`).join(' → ')}</p>
            <div className="mt-2 flex flex-wrap gap-3">
              {item.status === 'candidate' && <button type="button" className="underline" data-testid={`trial-${item.id}-${item.version}`} onClick={() => post(`/api/workflows/${item.id}/${item.version}/trial`, {}).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '试跑失败'))}>试跑</button>}
              {item.status === 'trialed' && <button type="button" className="underline" data-testid={`publish-${item.id}-${item.version}`} onClick={() => post(`/api/workflows/${item.id}/${item.version}/publish`, {}).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '发布失败'))}>发布</button>}
              {item.status === 'published' && <button type="button" className="underline" data-testid={`run-${item.id}-${item.version}`} onClick={() => post(`/api/workflows/${item.id}/${item.version}/run`, { params: { line, shift, ticket } }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '运行失败'))}>运行</button>}
              <button type="button" className="underline" data-testid={`derive-${item.id}-${item.version}`} onClick={() => post(`/api/workflows/${item.id}/${item.version}/derive`, {}).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '派生失败'))}>派生</button>
              {item.status === 'published' && <button type="button" className="underline" data-testid={`disable-${item.id}-${item.version}`} onClick={() => post(`/api/workflows/${item.id}/${item.version}/disable`, {}).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '停用失败'))}>停用</button>}
            </div>
          </li>
        ))}
      </ul>
      {run && (
        <pre className="overflow-auto rounded-md bg-slate-50 p-2 text-[11px] text-slate-700" data-testid="workflow-run-output">{JSON.stringify({ status: run.status, reason: run.reason, output: run.output, trace: run.trace, sourceLabel: run.sourceLabel }, null, 2)}</pre>
      )}
    </section>
  );
}
