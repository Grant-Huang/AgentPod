import { useState } from 'react';

export function CorrectionAction() {
  const [excerpt, setExcerpt] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [submitToCenter, setSubmitToCenter] = useState(false);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!excerpt?.trim() || busy) return;
    setBusy(true);
    try {
      const response = await fetch('/api/knowledge/corrections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ excerpt, persist: submitToCenter, reason, verdict: 'wrong' }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '提交失败，请重试');
      setStatus(submitToCenter ? `已提交至知识采集 · ${data.taskId}` : '已留在本次会话，未进入知识库');
      setExcerpt(null);
      setSubmitToCenter(false);
      setReason('');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '提交失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="text-xs text-slate-500" data-testid="correction-action">
      {excerpt === null ? (
        <button
          type="button"
          data-testid="select-correction"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            setStatus('');
            setExcerpt(window.getSelection()?.toString().trim().slice(0, 1000) || '');
          }}
        >
          选段纠错
        </button>
      ) : (
        <div className="space-y-2 rounded-lg border bg-white p-3" data-testid="correction-form">
          <p>仅提交下方片段。默认留在本次会话，不进入知识库。请删除敏感信息。</p>
          <textarea className="w-full border rounded p-2" aria-label="纠错片段" value={excerpt} maxLength={1000} onChange={(event) => setExcerpt(event.target.value)} />
          <input className="w-full border rounded p-2" aria-label="纠错原因" value={reason} placeholder="原因与依据" onChange={(event) => setReason(event.target.value)} />
          <label className="flex items-center gap-2">
            <input type="checkbox" data-testid="submit-correction-center" checked={submitToCenter} onChange={(event) => setSubmitToCenter(event.target.checked)} />
            提交到知识采集中心核对
          </label>
          <button type="button" className="mr-4 text-blue-700" data-testid="confirm-correction" disabled={!excerpt.trim() || busy} onClick={() => void submit()}>确认提交</button>
          <button type="button" disabled={busy} onClick={() => setExcerpt(null)}>取消</button>
        </div>
      )}
      <span role="status">{status}</span>
    </div>
  );
}
