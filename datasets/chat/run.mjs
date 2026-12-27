import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { grade, extract } from './grade.mjs';
const root = new URL('./', import.meta.url);
const { cases } = JSON.parse(await fs.readFile(new URL('cases.json', root)));
const args = process.argv.slice(2);
for (const a of args)
  if (a !== '--all' && !cases.some((c) => c.id === a || c.group === a)) throw Error('未知参数 ' + a);
const selected = cases.filter((c) => args.includes('--all') || args.includes(c.group) || args.includes(c.id));
if (!selected.length) {
  console.log('传入场景 ID、组名或 --all', [...new Set(cases.map((c) => c.group))]);
  process.exit(args.length ? 2 : 0);
}
const base = new URL(process.env.CHAT_EVAL_URL || 'http://127.0.0.1:3000');
if (!['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) && base.protocol !== 'https:')
  throw Error('远端仅允许 HTTPS');
const settings = process.env.CHAT_EVAL_SETTINGS
  ? JSON.parse(await fs.readFile(process.env.CHAT_EVAL_SETTINGS))
  : {};
const headers = process.env.CHAT_EVAL_COOKIE ? { Cookie: process.env.CHAT_EVAL_COOKIE } : {};
async function request(path, options = {}) {
  const res = await fetch(new URL(path, base.origin), {
    signal: AbortSignal.timeout(90000),
    ...options,
    redirect: 'error',
    headers: { ...headers, ...options.headers },
  });
  if (!res.ok) throw Error('HTTP_' + res.status);
  return res;
}
const read = (name) => fs.readFile(new URL('files/' + name, root));
async function upload(c) {
  const ctx = { docIds: [] };
  for (const name of c.files) {
    const form = new FormData();
    form.append('file', new Blob([await read(name)]), name);
    const wb = name.endsWith('.xlsx');
    const data = await (
      await request(wb ? '/api/workbook/upload' : '/api/document/upload', { method: 'POST', body: form })
    ).json();
    if (wb && data.workbookId) ctx.workbookId = data.workbookId;
    else if (!wb && data.docId) ctx.docIds.push(data.docId);
    else throw Error('upload');
  }
  return ctx;
}
async function run(c) {
  const ctx = await upload(c);
  const session = () => ({ conversationId: randomUUID(), history: [] });
  async function turn(i, s, start) {
    const { prompt, expect: x } = c.turns[i];
    const question = prompt + (x.inline ? '\n' + (await read(x.inline)) : '');
    const events = [];
    const t = Date.now();
    let taskId,
      finished = false,
      first,
      artifact = '';
    try {
      const response = await request('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(c.timeoutMs ?? 600000),
        body: JSON.stringify({
          ...ctx,
          ...s,
          messageId: randomUUID(),
          prompt: question,
          settings: c.strategy ? { ...settings, routingStrategy: c.strategy } : settings,
        }),
      });
      let buf = '';
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        buf += chunk;
        const frames = buf.split(/\r?\n\r?\n/);
        buf = frames.pop();
        for (const frame of frames) {
          const data = frame.split(/\r?\n/).find((l) => l.startsWith('data: '));
          if (!data) continue;
          const e = JSON.parse(data.slice(6));
          events.push(e);
          if (e.type === 'task_created') {
            taskId = e.task.taskId;
            if (!e.detached) start?.();
            if (x.cancel)
              await request('/api/tasks/' + encodeURIComponent(taskId) + '/cancel', { method: 'POST' });
          }
          if (e.type === 'task_update' && ['completed', 'failed', 'cancelled'].includes(e.state))
            finished = true;
          if (e.type === 'text_delta' && e.delta.trim()) first ??= Date.now() - t;
        }
      }
      const ended = Date.now();
      if (x.artifact) {
        const a = events.find(
          (e) => e.type === 'artifact' && e.artifact.fileName.toLowerCase().endsWith('.' + x.artifact),
        )?.artifact;
        if (a) {
          const bytes = Buffer.from(
            await (
              await request('/api/artifacts/' + encodeURIComponent(a.artifactId) + '/download')
            ).arrayBuffer(),
          );
          artifact = await extract(x.artifact, bytes);
          // 默认不留正文；要人工复核或用 quality.mjs 再审时才指定目录
          if (process.env.CHAT_EVAL_ARTIFACTS) {
            await fs.mkdir(process.env.CHAT_EVAL_ARTIFACTS, { recursive: true });
            await fs.writeFile(process.env.CHAT_EVAL_ARTIFACTS + '/' + c.id + '-' + (i + 1) + '-' + Date.now() + '.' + x.artifact, bytes, { mode: 0o600 });
          }
        }
      }
      const { reply, ...result } = grade(x, events, artifact);
      s.history.push({ role: 'user', content: question }, { role: 'assistant', content: reply });
      return {
        turn: i + 1,
        ...result,
        traceId: response.headers.get('x-trace-id'),
        firstMs: first,
        ms: ended - t,
        start: t,
        end: ended,
      };
    } catch (error) {
      const { reply, ...result } = grade(x, events);
      return {
        turn: i + 1,
        ...result,
        failed: [...result.failed, /^HTTP_\d+$/.test(error.message) ? error.message : 'transport-or-file'],
        start: t,
        end: Date.now(),
      };
    } finally {
      if (taskId && !finished)
        await request('/api/tasks/' + encodeURIComponent(taskId) + '/cancel', { method: 'POST' }).then(
          async (r) => {
            if ((await r.json()).task?.state !== 'cancelled') throw Error('cancel');
          },
        );
    }
  }
  const s = session();
  if (c.schedule === 'parallel') {
    const b = session();
    const rows = [];
    for (const i of [0, 1]) {
      const [one, two] = await Promise.all([turn(i, s), turn(i + 2, b)]);
      if (Math.max(one.start, two.start) >= Math.min(one.end, two.end)) one.failed.push('no-overlap');
      rows.push(one, two);
    }
    return rows;
  }
  if (c.schedule === 'insert') {
    let inner;
    const inserted = { ...s, history: [{ role: 'user', content: c.turns[0].prompt }] };
    const outer = await turn(0, s, () => {
      inner ??= turn(1, inserted);
    });
    const second = inner ? await inner : await turn(1, s);
    if (!inner || second.end >= outer.end) second.failed.push('not-inserted');
    if (inner) s.history.splice(1, 0, ...inserted.history.slice(1));
    return [outer, second, await turn(2, s)];
  }
  const rows = [];
  for (let i = 0; i < c.turns.length; i++) rows.push(await turn(i, s));
  return rows;
}
const results = [];
for (const c of selected) {
  let turns;
  try {
    turns = await run(c);
  } catch {
    turns = [{ failed: ['setup-or-cleanup'] }];
  }
  const pass = turns.length === c.turns.length && turns.every((t) => !t.failed.length);
  results.push({
    strategy: c.strategy ?? settings.routingStrategy ?? 'auto',
    id: c.id,
    group: c.group,
    pass,
    gap: c.gap,
    turns,
  });
  console.log(c.id, pass ? 'PASS' : 'FAIL', turns.flatMap((t) => t.failed).join(','));
}
const failed = results.filter((r) => !r.pass).length;
const counts = {};
for (const r of results) {
  const g = (counts[r.group] ??= { total: 0, pass: 0 });
  g.total++;
  if (r.pass) g.pass++;
}
// Keep missing usage distinct from measured zero. Latency is reported only for observed turns.
for (const [key, g] of Object.entries(counts)) {
  const rows = results.filter((r) => r.group === key).flatMap((r) => r.turns);
  for (const field of ['firstMs', 'ms']) {
    const values = rows
      .map((r) => r[field])
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    const quantile = (q) => values[Math.ceil(values.length * q) - 1] ?? null;
    g[field] = { samples: values.length, p50: quantile(0.5), p95: quantile(0.95) };
  }
  g.turns = rows.length;
  g.tokens = {};
  for (const field of [
    'newInputTokens',
    'cacheReadTokens',
    'cacheWriteTokens',
    'completionTokens',
    'totalTokens',
  ]) {
    const values = rows.map((r) => r.usage?.[field]).filter(Number.isFinite);
    g.tokens[field] = {
      samples: values.length,
      observedSum: values.length ? values.reduce((a, b) => a + b, 0) : null,
    };
  }
}
const report = {
  version: 1,
  counts,
  mode: settings.routingStrategy ?? 'auto',
  at: new Date().toISOString(),
  selected: results.length,
  failed,
  results,
};
const file = process.env.CHAT_EVAL_REPORT || 'chat-eval-' + Date.now() + '.json';
await fs.writeFile(file, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
console.log('report', file);
if (failed) process.exitCode = 1;
