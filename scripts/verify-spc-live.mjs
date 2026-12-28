// Node 22+, no packages. One ordinary turn, no automatic retries or configuration writes.
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const prompt = '按宽度/直径特性拉 SPC 控制图与 Cpk，判断是均值漂移还是波动变大';
const flash = { provider: 'zhipu', modelId: 'glm-5.3-flash' };
const settings = { lightweight: flash, native: flash, escalation: { provider: 'zhipu', modelId: 'glm-5.4' },
  routingStrategy: 'auto', maxSteps: 4, autoEscalate: true, sqlErrorThreshold: 2 };

export function summarize(events) {
  const of = type => events.filter(e => e.type === type);
  const task = of('task_created')[0]?.task;
  const last = of('task_update').at(-1);
  const usage = last?.usage;
  const limit = task?.budget?.maxTokens;
  const steps = of('step_done').map(e => {
    const start = of('step').find(s => s.traceId === e.traceId);
    return { phase: e.contextEstimate?.gate ? 'gate' : start?.phase, estimate:e.contextEstimate, model: start?.modelId, ms: e.durationMs, usage: e.usage,
      used: e.budget?.used, compressed: !!e.contextEstimate?.compacted || /已精简/.test(e.detail), stoppedForSummary: /剩余额度优先/.test(e.detail) };
  });
  const reads = of('tool_result').filter(e => e.tool === 'world_query');
  const spc = reads.filter(e => e.ok && /^查询 mes\.quality\.read_spc · mom-mes · mom-mcp ·/.test(e.detail));
  const answer = events.slice(events.findIndex(e => e.type === 'task_created') + 1)
    .filter(e => e.type === 'text_delta').map(e => e.delta).join('').trim();
  const charts = of('a2ui_surface').flatMap(e=>e.surface.components)
    .filter(c => c.kind==='chart' && c.chartType==='spc_control' && /^series_/.test(c.id))
    .map(c => {
      const receipt = spc.find(e => e.seriesEvidence?.ref === c.id)?.seriesEvidence;
      const feature = /diameter|直径/i.test(c.title) ? 'diameter' : /width|宽度/i.test(c.title) ? 'width' : 'unknown';
      const t = c.thresholds;
      return {feature,ref:c.id,rows:c.data.length,expected:receipt?.points,
        valid:!!receipt?.autoChart && receipt.points === c.data.length && c.data.length>0 &&
          [t?.target,t?.ucl,t?.lcl].every(Number.isFinite) && t.lcl<=t.target && t.target<=t.ucl &&
          c.data.every(p=>p[c.xKey]!=null && Number.isFinite(p.value))};
    });
  const flags = [];
  for (const key of ['width','diameter']) {
    if (!charts.some(c=>c.valid && c.feature===key)) flags.push(key+' 缺少完整的源端点列控制图，需核实');
  }
  if (!steps.some(s=>s.estimate && !s.estimate.gate)) flags.push('缺少第二阶段预算记录');
  const firstQuery=events.findIndex(e=>e.type==='tool_call' && e.tool==='world_query');
  const dispatch = firstQuery<0 ? undefined : events.slice(0,firstQuery)
    .filter(e=>e.type==='step_done' && e.usage && e.budget).at(-1);
  const beforeQuery=dispatch?.budget.used ?? null;
  const discovery=dispatch ? beforeQuery-dispatch.usage.totalTokens : null;
  const audits=spc.map(e=>e.queryAudit).filter(Boolean);
  const corrections=audits.reduce((n,a)=>n+a.corrections,0);
  const gaps=of('tool_result').filter(e=>e.tool==='record_gap');
  if (audits.length!==spc.length) flags.push('缺少查询参数核验记录');
  if (corrections>2 || audits.some(a=>a.corrections>1)) flags.push('纠错次数超限');
  if (gaps.length) flags.push('发生缺口登记尝试，请核实依据');

  if (!task || last?.tier !== 'native' || last?.state !== 'completed' || of('error').length) flags.push('未确认 Native 成功终态');
  if (limit !== 80000 || !(last?.tokens > 0 && last.tokens <= 80000)) flags.push('Native 预算或用量异常');
  if (!(usage?.totalTokens > 0 && usage.totalTokens <= 80000)) flags.push('整轮用量缺失或超过 80K');
  if (!spc.length) flags.push('未见指定 MOM-MCP 成功读取 SPC');
  const models = steps.filter(s => s.usage?.totalTokens && ['model','synth'].includes(s.phase)).map(s => s.model);
  if (models[0] !== flash.modelId || models.some(m => ![flash.modelId,settings.escalation.modelId].includes(m)))
    flags.push('实际模型需核查');
  if (!answer) flags.push('无回答正文');
  return { flags, state:last?.state, tier:last?.tier, limit, nativeTokens:last?.tokens, usage,
    charts, beforeQueryIncludingDispatch:beforeQuery, beforeDispatchTokens:discovery,
    mappedFields:audits.reduce((n,a)=>n+a.mapped,0), corrections,
    emptyResults:audits.filter(a=>a.empty).length,
    emptyAfterCorrection:audits.filter(a=>a.empty && a.corrections).length,
    gapAttempts:gaps.length, gapRejected:gaps.filter(e=>!e.ok).length,
    differenceFrom47464: usage?.totalTokens ? usage.totalTokens - 47464 : null,
    maxInput:Math.max(0,...steps.map(s=>s.usage?.promptTokens??0)),
    differenceFrom52884: usage?.totalTokens ? usage.totalTokens - 52884 : null,
    differenceFrom86823: usage?.totalTokens ? usage.totalTokens - 86823 : null,
    steps, escalations:of('escalation').length, queries:reads.length, spcReads:spc.length,
    truncatedSpc:spc.filter(e => e.detail.includes('已截断')).length, answer };
}

async function run() {
  const url = new URL(process.env.CHAT_EVAL_URL);
  if (url.username || url.password || url.href !== url.origin + '/' ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname))))
    throw Error('invalid origin');
  const dir = await mkdtemp(join(tmpdir(), 'agentpod-spc-'));
  const id = randomUUID();
  const events = [];
  const started = Date.now();
  let http, traceId, complete = false;
  try {
    const res = await fetch(new URL('/api/chat/stream', url), {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(600000),
      headers:{'Content-Type':'application/json', Accept:'text/event-stream', Origin:url.origin,
        ...(process.env.CHAT_EVAL_COOKIE ? {Cookie:process.env.CHAT_EVAL_COOKIE} : {})},
      body:JSON.stringify({prompt,settings,history:[],conversationId:id,messageId:randomUUID(),detach:false})
    });
    http = res.status;
    traceId = res.headers.get('x-trace-id');
    if (!res.ok || !res.headers.get('content-type')?.includes('text/event-stream')) throw Error();
    let buf = '';
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      const frames = (buf + chunk).split(/\r?\n\r?\n/);
      buf = frames.pop();
      for (const frame of frames) {
        const data = frame.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
        if (data && data !== '[DONE]') events.push(JSON.parse(data));
      }
    }
    complete = !buf.trim();
  } catch { /* Keep partial evidence. Never print request headers or raw errors. */ }
  const {answer,...report} = summarize(events);
  if (!complete) report.flags.push('HTTP 或事件流异常，检查后台任务状态，勿自动重跑');
  const file = join(dir,'private.json');
  await writeFile(file, JSON.stringify({id,traceId,prompt,settings,report,answer,events},null,2),{mode:0o600,flag:'wx'});
  console.log(JSON.stringify({http,elapsedMs:Date.now()-started,...report,privateFile:file,quality:'待人工对照原始数据'},null,2));
  if (report.flags.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length === 3 && process.argv[2] === '--live') {
    run().catch(() => {console.error('检查 CHAT_EVAL_URL、临时目录和本地权限。');process.exitCode=2;});
  } else console.log('Set CHAT_EVAL_URL and optionally CHAT_EVAL_COOKIE, then run node scripts/verify-spc-live.mjs --live');
}
