import { reportCount, reconcileSummary } from '../exec/reportContinuity.ts';
import { fidelityGuide } from '../exec/semanticEvidence.ts';
import { modelObject } from '../exec/modelOutput.ts';

export type ReadingSource = { file: string; offset: number; quote: string };

export function reportInstruction(count: number) {
  return '按用户的要求直接输出完整的独立 HTML 分析所需的中文内容。系统负责图文排版和文件交付。只返回 JSON，不写代码。' +
    '{"title":"简明标题","thesis":"先回答核心问题","stages":[{"name":"阶段名","turn":"什么问题迫使观点转向下一步","analysis":"原文具体论证、例子、限定条件和质疑","refs":[1,2]}],"limits":"关键反例或证据边界","conclusion":"最终判断与启示"}。' +
    '按材料组织 4–9 个环节，每环节分析约 120–180 字，形成有因果说明的路径图。区分作者提问、回应与推论。每条 refs 仅用支撑该环节的真实批号，所有环节合计覆盖 1 到 ' + count +
    ' 的每一批（包括末批）。提炼首中尾的独特内容和原有观点被修正之处，勿虚构数据或原文。' + fidelityGuide +
    '输出前自检 refs 合集应完整覆盖' + (count <= 60 ? JSON.stringify(Array.from({length:count},(_,i)=>i+1)) : '全部批号') + '，每个引用都须有对应分析。';
}

function escape(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw Error('HTML 报告缺少必要正文。');
  return value.trim().replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

export function referenceGap(raw: string, count: number) {
  const { stages } = modelObject(raw);
  if (!Array.isArray(stages)) return '缺少分析环节';
  const refs = new Set<number>();
  for (const stage of stages) {
    if (!Array.isArray(stage?.refs) || !stage.refs.length) return '分析环节缺少证据编号';
    for (const n of stage.refs) {
      if (!Number.isSafeInteger(n) || n < 1 || n > count) return '引用批次不在原文范围内';
      refs.add(n);
    }
  }
  const missing = Array.from({length:count},(_,i)=>i+1).filter(n=>!refs.has(n));
  return missing.length ? '报告未引用全部批次，缺少第 ' + missing.join('、') + ' 批' : '';
}

export async function readingReport(raw: string, sources: ReadingSource[], review: (text: string) => Promise<string>, batch?: (fields: string[]) => Promise<string[]>, changes: string[] = [], boundaries: string[] = [],
  order?: (text:string, previous:string)=>string) {
  const data = modelObject(raw);
  const gap = referenceGap(raw,sources.length);
  if (gap) throw Error(gap);
  escape(data.title);
  if (!Array.isArray(data.stages) || !data.stages.length) throw Error('HTML 报告缺少分析环节。');
  const nodes: (() => string)[] = [];
  const claims: string[] = [];
  function claim(text: unknown) {
    escape(text);
    return claims.push(text as string) - 1;
  }
  const size = data.stages.length;
  const reportTitle = reportCount(data.title,size,true);
  const heading = batch ? claim(reportTitle) : -1;
  const pairs: [number,number][] = [];
  const thesis = claim(data.thesis);
  const limits = claim(data.limits);
  const conclusion = claim(data.conclusion);
  const sections: (() => string)[] = data.stages.map((row: Record<string, unknown>, i: number) => {
    const links = (row.refs as number[]).map(n => {
      return '<a href="#ref-' + n + '">#' + n + '</a>';
    });
    const headingId = batch ? claim(row.name) : -1;
    const name = () => batch ? checked[headingId] : escape(row.name);
    const order = String(i + 1).padStart(2, '0');
    nodes.push(() => '<a href="#step-' + i + '"><small>' + order + '</small>' + name() + '</a>');
    const turn = claim(row.turn);
    const analysis = claim(row.analysis);
    pairs.push([turn,analysis]);
    return () => '<section id="step-' + i + '"><h2><small>' + order + '</small>' + name() +
      '</h2><strong>' + checked[turn] + '</strong><p>' + checked[analysis] + '</p><footer>原文批次 ' + links.join(' ') + '</footer></section>';
  });
  const values: string[] = [];
  if (batch) values.push(...await batch(claims));
  else for (const text of claims) values.push(await review(text));
  if (values.length !== claims.length) throw Error('报告核验字段不完整。');
  for (const [turn,analysis] of pairs) {
    if (order) values[analysis] = order(values[analysis],values[turn]);
  }
  const body = pairs.flatMap(([turn,analysis]) => [values[turn],values[analysis]]);
  for (const index of [thesis,conclusion]) {
    values[index] = reconcileSummary(reportCount(values[index],size),body);
  }
  const checked = values.map(value => {
    const omitted = value.match(/（原文依据不足，暂未核实）/g)?.length ?? 0;
    const body = value.replaceAll('（原文依据不足，暂未核实）','').trim();
    if (!body) return '原文证据不足，暂无法确认';
    return escape(body) + (omitted ? '（已略去 ' + omitted + ' 处未核实表述）' : '');
  });
  const title = batch ? checked[heading] : escape(reportTitle);
  const timeline = changes.length ? '<aside><h2>观点修正 · 原文对照</h2>' +
    changes.map(text => '<p>' + escape(text).replaceAll('\n','<br>') + '</p>').join('') + '</aside>' : '';
  const qualifications = boundaries.map(note => '<p class="qualification">' + escape(note) + '</p>').join('');
  const refs = sources.map((s, i) => '<li id="ref-' + (i + 1) + '"><b>#' + (i + 1) + ' ' +
    escape(s.file) + ' · 字符 ' + (s.offset + 1) + '</b><blockquote>' + escape(s.quote.slice(0, 140)) + '</blockquote></li>');
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    title + '</title><style>' + styles + '</style></head><body><main><header><small>长文精读 / 阅读路径</small><h1>' + title +
    '</h1><p>' + checked[thesis] + '</p></header><nav aria-label="论证路径">' + nodes.map(render=>render()).join('<span>→</span>') +
    '</nav>' + timeline + '<article>' + sections.map(render => render()).join('') + '</article><aside><h2>边界与反例</h2>' + qualifications + '<p>' + checked[limits] +
    '</p><h2>结论与启示</h2><p>' + checked[conclusion] + '</p></aside><h2>原文定位</h2><p>每批列出一处已核对的原文节选，供回查上下文。</p><ol>' +
    refs.join('') + '</ol></main></body></html>';
}

const styles = [
  '*{box-sizing:border-box}body{margin:0;background:#f6f5ef;color:#172f36;font:17px/1.8 system-ui;overflow-wrap:anywhere}',
  'main{max-width:1080px;margin:auto;padding:clamp(16px,4vw,54px)}header,aside{border-radius:20px;padding:clamp(22px,4vw,48px)}',
  'header{background:#103640;color:white}h1{font:700 clamp(30px,4vw,48px)/1.3 serif}header p{font-size:1.15em}header small{color:#99e9d7}',
  'nav{display:flex;align-items:center;gap:6px;margin:30px 0}nav a{flex:1;line-height:1.45;font-size:14px}nav small{display:block}',
  'small,a,strong{color:#006c64}a{font-weight:650;text-decoration:none}a:hover{text-decoration:underline}',
  'article{display:grid;grid-template-columns:1fr 1fr;gap:18px}section{background:white;border-top:4px solid #23887b;border-radius:10px;padding:24px}',
  'section:nth-child(2n){border-color:#c4783c}h2{line-height:1.4;font-size:1.35em}h2 small{margin-right:12px}footer{font-size:14px}',
  'aside{background:#e1eeea;margin:28px 0}ol{list-style:none;padding:0;font-size:14px}li{padding:12px;border-top:1px solid #bcc9cc}',
  '.qualification{border-left:3px solid #23887b;padding-left:14px;font-size:15px}',
  'blockquote{margin:8px 0;color:#47585d}:target{outline:3px solid #d18947}section,li{break-inside:avoid}',
  '@media(max-width:850px){article{grid-template-columns:1fr}nav{flex-direction:column;align-items:start}nav span{transform:rotate(90deg)}nav small{display:inline;margin-right:8px}}',
].join('');
