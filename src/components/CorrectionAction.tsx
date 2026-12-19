import { useState } from 'react';

export function CorrectionAction() {
  const [excerpt,setExcerpt]=useState<string|null>(null);
  const [status,setStatus]=useState('');
  const [busy,setBusy]=useState(false);
  async function submit(){
    if(!excerpt?.trim()||busy) return;
    setBusy(true);
    try{
      const response=await fetch('/api/knowledge/corrections',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({excerpt,persist:true})});
      if(!response.ok) throw Error();
      const data=await response.json();
      setStatus('已提交至知识采集 · '+data.taskId);
      setExcerpt(null);
    }catch{setStatus('提交失败，请重试')}finally{setBusy(false)}
  }
  return <div className="text-xs text-slate-500">
    {excerpt===null ? <button type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>{
      setStatus('');
      setExcerpt(window.getSelection()?.toString().trim().slice(0,1000)||'');
    }}>选段纠错</button> : <div className="space-y-2 rounded-lg border bg-white p-3">
      <p>仅提交下方片段用于知识核对。请删除敏感信息，提交后需另行审核。</p>
      <textarea className="w-full border rounded p-2" aria-label="纠错片段" value={excerpt} maxLength={1000} onChange={e=>setExcerpt(e.target.value)}/>
      <button type="button" className="mr-4 text-blue-700" disabled={!excerpt.trim()||busy} onClick={submit}>确认提交</button>
      <button type="button" disabled={busy} onClick={()=>setExcerpt(null)}>取消</button>
    </div>}
    <span role="status">{status}</span>
  </div>
}
