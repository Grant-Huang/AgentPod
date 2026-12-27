import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { qualityProblems } from './quality.mjs';
const strip = (s) =>
  s
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>|<script\b[^>]*>[\s\S]*?<\/script>|<!--[\s\S]*?-->/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim();
export async function extract(ext, buf) {
  if (!buf.length || buf.length > 20_000_000) throw Error('size');
  if (['docx', 'pptx', 'xlsx'].includes(ext)) {
    const zip = await JSZip.loadAsync(buf);
    const entries = Object.values(zip.files);
    if (
      entries.length > 2000 ||
      entries.reduce((a, f) => a + (f._data?.uncompressedSize || 0), 0) > 50_000_000 ||
      !zip.file('[Content_Types].xml')
    )
      throw Error('zip');
    if (ext === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf);
      const sheets = wb.worksheets.filter((s) => s.actualRowCount >= 2);
      if (sheets.length < 2) throw Error('sheets');
      return sheets
        .map((s) =>
          s
            .getSheetValues()
            .map((row) => row.map((x) => x?.text ?? x?.result ?? x).join(' '))
            .join('\n'),
        )
        .join('\n');
    }
    const docs = entries.filter((f) =>
      ext === 'docx' ? f.name === 'word/document.xml' : /^ppt\/slides\/slide\d+\.xml$/.test(f.name),
    );
    const texts = (await Promise.all(docs.map(async (f) => strip(await f.async('string'))))).filter(Boolean);
    if ((ext === 'pptx' && (!zip.file('ppt/presentation.xml') || texts.length < 4)) || !texts.length)
      throw Error('office');
    return texts.join('\n');
  }
  const s = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  if (ext === 'html' && !/<html\b[^>]*>[\s\S]*<body\b[\s\S]*<\/body>\s*<\/html>/i.test(s))
    throw Error('html');
  if (ext === 'svg' && !/<svg\b[\s\S]*<\/svg>/i.test(s)) throw Error('svg');
  if (ext === 'md' && (!/^#{1,6} +\S/m.test(s) || /<html\b/i.test(s))) throw Error('markdown');
  return s;
}
export function grade(x, events, artifact = '') {
  const failed = [];
  const check = (name, ok) => {
    if (!ok) failed.push(name);
  };
  const of = (type) => events.filter((e) => e.type === type);
  const route = of('direct_route').at(-1);
  const task = of('task_created').at(-1)?.task;
  const state = of('task_update').at(-1)?.state ?? task?.state;
  const reply = of('text_delta')
    .map((e) => e.delta)
    .join('')
    .replace(/^.*（后台执行中，你可以继续提问）\s*/, '')
    .trim();
  const body = x.artifact ? artifact : reply;
  const visible = ['html', 'svg'].includes(x.artifact) ? strip(body) : body;
  const plain = visible.replace(/(?<=\d),(?=\d{3}\b)/g, '').replace(/\s+%/g, '%');
  const ok = (tool) => of('tool_result').some((e) => e.tool === tool && e.ok);
  if (x.cancel) check('cancel', !!task && state === 'cancelled' && !of('artifact').length);
  else
    check(
      'terminal',
      !of('error').length &&
        !!route &&
        (x.approval
          ? state === 'awaiting_approval'
          : task
            ? state === 'completed'
            : route.target === 'complete' && of('done').length > 0),
    );
  if (x.approval)
    check(
      'approval',
      of('approval_required').length === 1 &&
        !of('tool_call').length &&
        !of('tool_result').length &&
        !of('artifact').length,
    );
  else if (!x.cancel) check('output', !!plain.trim() && !of('approval_required').length);
  if (x.noArtifact) check('noArtifact', !of('artifact').length);
  if (x.noTask) check('noTask', !task);
  if (x.noTools) check('noTools', !of('tool_call').length && !of('tool_result').length);
  if (x.route) check('route', route?.target === x.route);
  const piSteps = of('step').filter(e => e.traceId?.startsWith('pi_model_'));
  if (x.route === 'pi') check('piExecution', piSteps.length > 0 && !route?.degraded);
  if (x.sql) check('sql', ok('run_sql'));
  if (x.noSearch)
    check(
      'offline',
      !events.some((e) => e.tool === 'web_search' || (e.type === 'sources' && e.items?.length)),
    );
  if (x.chart)
    check(
      'bar',
      of('a2ui_surface').some((e) => /"chartType"\s*:\s*"[^"]*bar/i.test(JSON.stringify(e.surface))),
    );
  if (x.artifact)
    check(
      'download',
      !!artifact && of('artifact').some((e) => e.artifact.fileName.toLowerCase().endsWith('.' + x.artifact)),
    );
  if (x.sections)
    check(
      'sections',
      Math.max(
        ...['section', 'h2'].map((t) => (body.match(new RegExp('<' + t + '\\b', 'gi')) || []).length),
      ) >= x.sections,
    );
  if (x.visual) check('visual', /<svg\b|<img\b|<canvas\b|<ol\b[^>]*>[\s\S]*?<li\b[\s\S]*?<li\b/i.test(body));
  // 分篇长文按篇查字数、章数、配图和残留；同一类问题只记一次
  if (x.quality) for (const name of new Set(qualityProblems(artifact, x.quality).map((p) => p.check))) failed.push('quality-' + name);
  const urls = new Set(
    of('sources')
      .flatMap((e) => e.items.map((i) => i.url))
      .filter((u) => /^https?:\/\//i.test(u) && URL.canParse(u)),
  );
  if (x.sources) {
    check('web', ok('web_search'));
    const links = [...urls].filter((u) => body.replaceAll('&amp;', '&').includes(u));
    check('citations', links.length >= x.sources);
    check(
      'authority',
      links.some((u) => {
        const h = new URL(u).hostname;
        return h === x.domain || h.endsWith('.' + x.domain);
      }),
    );
  }
  if (x.json) {
    try {
      const obj = JSON.parse(reply);
      check(
        'json',
        Object.keys(obj).length === Object.keys(x.json).length &&
          Object.entries(x.json).every(([k, v]) => obj[k] === v),
      );
    } catch {
      failed.push('json');
    }
  }
  if (x.min) check('min', plain.length >= x.min);
  if (x.max) check('max', plain.length <= x.max);
  if (x.english) check('english', (plain.match(/[a-z]+/gi) || []).length >= x.english);
  if (x.han) check('han', (plain.match(/\p{Script=Han}/gu) || []).length >= x.han);
  for (const [i, re] of x.must.entries())
    check(
      'fact-' + (i + 1),
      new RegExp(/^\d+$/.test(re) ? '(?<![0-9.])' + re + '(?![0-9.]|%)' : re, 'i').test(plain),
    );
  for (const re of x.forbid ?? []) check('forbidden', !new RegExp(re, 'i').test(reply + ' ' + body));
  const usage = events
    .map((e) => e.cumulativeUsage ?? (e.type === 'task_update' || e.type === 'done' ? e.usage : null))
    .filter(Boolean)
    .at(-1);
  return {
    failed,
    reply,
    route: route?.target,
    usage,
    piRounds: piSteps.length,
    piReads: of('step').filter(e => /^Pi 工具 (read|grep|document_outline)/.test(e.status)).length,
    sourceCount: urls.size,
    tools: of('tool_result').length,
  };
}
