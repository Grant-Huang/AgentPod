/**
 * 图示逐处核对：把图里的每个单元格、每条连线、每处说明编上号，请审核模型逐条抄出正文依据，
 * 再由代码查这句依据是不是真的在正文里。
 *
 * 只问“图和正文一致吗”时，模型会整张放行（实测：两种情形各用一种做法被画成循环；边界一格写了别的内容）。
 * 代码只能确认依据存在；依据能不能说明这一格，仍由模型判断。
 */
import type { FigureSpec } from '../../src/shared/figureLayout.ts';
import { sharedIn } from './overlap.ts';
import { normalizeQuote } from './sourceFidelity.ts';

/** 对照表里正文没有说到的格子统一写成这样 */
export const UNSAID = '正文未说明';

/** 图里要逐条找依据的一处 */
export interface Claim { id: number; figure: number; kind: 'text' | 'blank' | 'subtitle'; text: string; /** 图里原来的文字，补限定时整处替换 */ value: string; /** 在图里的位置，修补时按它去掉：哪一部分、第几个 */ at: [string, ...number[]] }
/** yes：有依据；hedge：只漏了限定，补上 next 就对；no：没有依据，或原句说的是别的对象 */
export type Evidence = { id: number; source: string; verdict: 'yes' | 'hedge' | 'no'; next: string };
type Drawn = FigureSpec | { steps: string[] };

/** 说到“每个”“都”的图名和副标题，要对每一项都成立 */
export const EVERY = /每|(?<!首|大)都|均(?!衡|匀)|各有|全部|所有/;

/** 列出图里所有要核对的地方。图名是概括，只有说到“每个”“都”的才查；副标题没有依据时由代码去掉，不必重画 */
export function figureClaims(specs: Drawn[]): Claim[] {
  const out: Claim[] = [];
  specs.forEach((spec, k) => {
    const add = (at: Claim['at'], text: string, value = '', kind: Claim['kind'] = 'text') => { out.push({ id: out.length + 1, figure: k, kind, text, value, at }); };
    const says = (at: Claim['at'], name: string, detail: string, as = '') => { if (detail) add(at, '「' + name + '」' + as + '：' + detail, detail); };
    // 步骤图只有一串文字，没有图名
    if (!('title' in spec)) {
      spec.steps.forEach((x, i) => { add(['step', i], x, x); if (i) add(['order', i], '「' + spec.steps[i - 1] + '」之后是「' + x + '」'); });
      return;
    }
    if (EVERY.test(spec.title)) add(['title'], '图名：' + spec.title, spec.title);
    if (spec.subtitle) add(['subtitle'], '副标题：' + spec.subtitle, spec.subtitle, 'subtitle');
    if ('rows' in spec) {
      spec.rows.forEach((r, n) => r.cells.forEach((c, i) => {
        add(['cell', n, i], '「' + r.title + '」×「' + spec.columns[i] + '」这一格：' + c, c, c === UNSAID ? 'blank' : 'text');
      }));
    } else if ('stages' in spec) {
      spec.stages.forEach((s, i) => {
        if (i) add(['order', i], '「' + spec.stages[i - 1].title + '」之后是「' + s.title + '」');
        says(['time', i], s.title, s.time, '的时间');
        s.points.forEach((x, n) => says(['point', i, n], s.title, x));
        says(['gate', i], s.title, s.gate, '进入下一阶段的条件');
      });
    } else if ('checks' in spec) {
      spec.checks.forEach((c, i) => { says(['detail', i], c.title, c.detail, '通过的标准'); says(['fail', i], c.title, c.fail, '不通过时'); });
      says(['result'], '全部通过后', spec.result);
    } else if ('steps' in spec) {
      spec.steps.forEach((s, i) => {
        says(['detail', i], s.title, s.detail);
        const next = spec.steps[(i + 1) % spec.steps.length];
        add(['order', i], '「' + s.title + '」' + (next === spec.steps[0] ? '之后又回到' : '之后是') + '「' + next.title + '」');
      });
      says(['center'], '循环的作用', spec.center);
    } else {
      const names = new Map(spec.zones.flatMap((z) => [[z.id, z.title] as const, ...z.nodes.map((n) => [n.id, n.title] as const)]));
      spec.zones.flatMap((z) => z.nodes).forEach((x, i) => says(['detail', i], x.title, x.detail));
      spec.edges.forEach((e, i) => add(['edge', i], '连线「' + names.get(e.from) + '」→「' + names.get(e.to) + '」' + (e.kind === 'feedback' ? '（结果回到前面的环节）' : '')));
      // 关系和说明分开问：只是说明没有依据时去掉说明，连线留着
      spec.edges.forEach((e, i) => { if (e.label) add(['label', i], '连线「' + names.get(e.from) + '」→「' + names.get(e.to) + '」上的说明：' + e.label, e.label); });
    }
  });
  return out;
}

/** 请求里的编号清单与回答格式 */
export const claimLines = (claims: Claim[]): string =>
  'checks 逐条回答下面每个编号，一条不漏：source 逐字抄正文里说明这一处的原句，不改写、不概括；要几句合起来才说得清的（例如一格概括了几项），几句都抄，用“……”隔开。verdict 三选一：' +
  'yes：原句合起来说明了这一处，换了说法、缩写、概括都算；hedge：内容对，只是漏了“可能”“理论上”“多数”这类限定，new 写补上限定后的整处文字，别的字不动，副标题已经注明是假设的，格子仍要保留限定；no：找不到原句，或原句说的是别的对象、别的方面。' +
  '先看问的是谁的哪一方面，再看原句说的是不是它：「甲」×「边界」问的是甲的边界，原句说的是乙，或说的是甲的原理、背景，都写 no；' +
  '原句说的是“甲与乙的关系”，这一处只写了甲或只写了乙，意思就变了，写 no；行名、列名是“原因”“方法”“条件”这类的，内容要真的是原因、方法、条件，填的是结果、评价或研究主题也写 no；叫“起点”“原因”“条件”的，填成“从甲到乙”这样整个过程或最后结果的也写 no；' +
  '连线只问这两者有没有这个关系，线上的说明另有编号，说明不对不影响连线写 yes；“之后是”“又回到”和连线，要原句写明这个先后、回流或关系，只是两件事都提到了不算，两种情形各用一种做法也不是先后。图名、副标题里的“每个”“都”“全部”，有一项不成立就写 no；副标题还要拿图里的内容逐项对照，与图里任何一格矛盾的写 no。' +
  '写着“' + UNSAID + '”的格子，正文确实没说就写 yes，source 留空；正文其实说了的写 no。\n' +
  claims.map((x) => x.id + '. ' + '图 ' + (x.figure + 1) + ' ' + x.text).join('\n') + '\n';

const HEDGED = /(?<!不)可能(?!性)|理论上|或许|有时|往往|通常/;
/**
 * 这一格的原句带着“可能”这类限定，格子却没有。按分句比：限定的是别的分句时不算。
 * 模型抄原句时也会漏掉限定，所以回正文里找那一句
 */
export function lostHedge(cell: string, source: string, paragraphs: string[]): { word: string; clause: string } | undefined {
  if (HEDGED.test(cell) || /多数|未必|不一定|推测|有望|大约/.test(cell)) return undefined;
  for (const clause of paragraphs.flatMap((x) => x.split(/[，。！？；：\n]/))) {
    const word = HEDGED.exec(clause)?.[0];
    if (!word) continue;
    const bare = clause.replace(word, '');
    if (normalizeQuote(bare).length < 4 || !source.split(/…+|[，。！？；：\n]/).some((x) => normalizeQuote(x).length >= 4 && (sharedIn(bare, x) >= 0.75 || sharedIn(clause, x) >= 0.75))) continue;
    if (Math.max(sharedIn(cell, bare), sharedIn(bare, cell)) >= 0.5) return { word, clause };
  }
  return undefined;
}

/** 上次没答到，或抄的依据在正文里找不到的，单独再问一次 */
export const evidenceRequest = (claims: Claim[], paragraphs: string[], takeaway: string, lead = '上次这几条没有回答，或抄的原句在正文里找不到。'): string =>
  '为图示的这几处补上正文依据。返回单个 JSON 对象 {"checks":[{"id":1,"source":"正文里的原句","verdict":"yes","new":""}]}。' + lead +
  claimLines(claims) + '正文\n' + paragraphs.join('\n') + '\n结论：' + takeaway;

/** 没有写 checks 的返回 undefined，算作没有核对 */
export function parseEvidence(data: any): Evidence[] | undefined {
  if (!Array.isArray(data?.checks)) return undefined;
  const found = data.checks.map((x: any) => ({ id: Number(x?.id), source: typeof x?.source === 'string' ? x.source.trim() : '', verdict: x?.verdict, next: typeof x?.new === 'string' ? x.new.trim() : '' }))
    .filter((x: Evidence) => Number.isInteger(x.id) && x.id > 0 && ['yes', 'hedge', 'no'].includes(x.verdict));
  return found.length ? found : undefined;
}

/** 依据是否真的在正文里。允许标点出入和抄漏个别字；用省略号隔开的几句，每句都要找得到 */
export function inChapter(source: string, paragraphs: string[]): boolean {
  const pieces = source.replace(/^\s*(?:结论|\[\d+\])[：:]?\s*/, '').split(/…+|\.{3,}|\n/).map(normalizeQuote).filter(Boolean);
  const own = paragraphs.map(normalizeQuote);
  return pieces.length > 0 && pieces.some((x) => x.length >= 6)
    && pieces.every((x) => own.some((p) => p.includes(x) || (x.length >= 12 && sharedIn(x, p) >= 0.9)));
}

/** wrong：没有依据；unsure：没有回答，或依据是编的；hedged：只漏了限定 */
export function judgeClaims(claims: Claim[], given: Evidence[], paragraphs: string[]): { wrong: Claim[]; unsure: Claim[]; hedged: { claim: Claim; next: string; source: string }[] } {
  const wrong: Claim[] = [];
  const unsure: Claim[] = [];
  const hedged: { claim: Claim; next: string; source: string }[] = [];
  for (const claim of claims) {
    const answer = given.filter((x) => x.id === claim.id).at(-1);
    if (answer?.verdict === 'no') wrong.push(claim);
    else if (!answer || (claim.kind !== 'blank' && !inChapter(answer.source, paragraphs))) unsure.push(claim);
    else if (answer.verdict === 'hedge') hedged.push({ claim, next: answer.next, source: answer.source });
    else if (claim.at[0] === 'cell' && claim.kind === 'text') {
      // 核对模型说有依据，但原句里的限定丢了
      const lost = lostHedge(claim.value, answer.source, paragraphs);
      if (lost) hedged.push({ claim, next: '', source: lost.clause });
    }
  }
  return { wrong, unsure, hedged };
}

/** 去掉或退回重画的理由 */
export const claimReason = (claims: Claim[]): string => claims.length
  ? '这几处在正文里没有对应的依据：' + claims.slice(0, 6).map((x) => (x.kind === 'blank' ? x.text + '（正文其实说了，照正文填）' : x.text)).join('；') +
    '。照正文改；对照表里正文没说的格子写“' + UNSAID + '”；先后、循环和连线正文没写明的，换图型'
  : '';
