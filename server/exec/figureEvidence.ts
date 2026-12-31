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
export interface Claim { id: number; figure: number; kind: 'text' | 'blank' | 'subtitle'; text: string }
export type Evidence = { id: number; source: string; fits: boolean };
type Drawn = FigureSpec | { steps: string[] };

/** 说到“每个”“都”的图名和副标题，要对每一项都成立 */
export const EVERY = /每|(?<!首|大)都|均(?!衡|匀)|各有|全部|所有/;

/** 列出图里所有要核对的地方。图名是概括，只有说到“每个”“都”的才查；副标题没有依据时由代码去掉，不必重画 */
export function figureClaims(specs: Drawn[]): Claim[] {
  const out: Claim[] = [];
  specs.forEach((spec, k) => {
    const add = (text: string, kind: Claim['kind'] = 'text') => { out.push({ id: out.length + 1, figure: k, kind, text }); };
    const says = (name: string, detail: string, as = '') => { if (detail) add('「' + name + '」' + as + '：' + detail); };
    // 步骤图只有一串文字，没有图名
    if (!('title' in spec)) {
      spec.steps.forEach((x, i) => { add(x); if (i) add('「' + spec.steps[i - 1] + '」之后是「' + x + '」'); });
      return;
    }
    if (EVERY.test(spec.title)) add('图名：' + spec.title);
    if (spec.subtitle) add('副标题：' + spec.subtitle, 'subtitle');
    if ('rows' in spec) {
      for (const r of spec.rows) r.cells.forEach((c, i) => {
        add('「' + r.title + '」×「' + spec.columns[i] + '」这一格：' + c, c === UNSAID ? 'blank' : 'text');
      });
    } else if ('stages' in spec) {
      spec.stages.forEach((s, i) => {
        if (i) add('「' + spec.stages[i - 1].title + '」之后是「' + s.title + '」');
        says(s.title, s.time, '的时间');
        s.points.forEach((x) => says(s.title, x));
        says(s.title, s.gate, '进入下一阶段的条件');
      });
    } else if ('checks' in spec) {
      for (const c of spec.checks) { says(c.title, c.detail, '通过的标准'); says(c.title, c.fail, '不通过时'); }
      says('全部通过后', spec.result);
    } else if ('steps' in spec) {
      spec.steps.forEach((s, i) => {
        says(s.title, s.detail);
        const next = spec.steps[(i + 1) % spec.steps.length];
        add('「' + s.title + '」' + (next === spec.steps[0] ? '之后又回到' : '之后是') + '「' + next.title + '」');
      });
      says('循环的作用', spec.center);
    } else {
      const names = new Map(spec.zones.flatMap((z) => [[z.id, z.title] as const, ...z.nodes.map((n) => [n.id, n.title] as const)]));
      for (const z of spec.zones) for (const x of z.nodes) says(x.title, x.detail);
      for (const e of spec.edges) add('连线「' + names.get(e.from) + '」→「' + names.get(e.to) + '」' + (e.label ? '，说明是「' + e.label + '」' : '') + (e.kind === 'feedback' ? '（结果回到前面的环节）' : ''));
    }
  });
  return out;
}

/** 请求里的编号清单与回答格式 */
export const claimLines = (claims: Claim[]): string =>
  'checks 逐条回答下面每个编号，一条不漏：source 逐字抄正文里直接说明这一处的原句（要两句才说得清的，用“……”隔开，不改写、不概括）；' +
  'fits 写这句原文能不能直接说明这一处。先看问的是谁的哪一方面，再看原句说的是不是它：「甲」×「边界」问的是甲的边界，原句说的是乙，或说的是甲的原理、背景，都写 false；' +
  '“之后是”“又回到”和连线，要原句写明这个先后、回流或关系，只是两件事都提到了不算，两种情形各用一种做法也不是先后；找不到原句的 source 留空，fits 写 false。图名、副标题里的“每个”“都”“全部”，有一项不成立就写 false。' +
  '写着“' + UNSAID + '”的格子，正文确实没说就写 true，source 留空；正文其实说了的写 false，source 抄那一句。只是漏了“可能”“理论上”这类限定的，fits 仍写 true，另在 problems 里写 certainty。\n' +
  claims.map((x) => x.id + '. ' + '图 ' + (x.figure + 1) + ' ' + x.text).join('\n') + '\n';

/** 上次没答到，或抄的依据在正文里找不到的，单独再问一次 */
export const evidenceRequest = (claims: Claim[], paragraphs: string[], takeaway: string): string =>
  '为图示的这几处补上正文依据。返回单个 JSON 对象 {"checks":[{"id":1,"source":"正文里的原句","fits":true}]}。上次这几条没有回答，或抄的原句在正文里找不到。' +
  claimLines(claims) + '正文\n' + paragraphs.join('\n') + '\n结论：' + takeaway;

/** 没有写 checks 的返回 undefined，算作没有核对 */
export function parseEvidence(data: any): Evidence[] | undefined {
  if (!Array.isArray(data?.checks)) return undefined;
  const found = data.checks.map((x: any) => ({ id: Number(x?.id), source: typeof x?.source === 'string' ? x.source.trim() : '', fits: x?.fits === true }))
    .filter((x: Evidence) => Number.isInteger(x.id) && x.id > 0);
  return found.length ? found : undefined;
}

/** 依据是否真的在正文里。允许标点出入和抄漏个别字；用省略号隔开的几句，每句都要找得到 */
export function inChapter(source: string, paragraphs: string[]): boolean {
  const pieces = source.replace(/^\s*(?:结论|\[\d+\])[：:]?\s*/, '').split(/…+|\.{3,}|\n/).map(normalizeQuote).filter(Boolean);
  const own = paragraphs.map(normalizeQuote);
  return pieces.length > 0 && pieces.some((x) => x.length >= 6)
    && pieces.every((x) => own.some((p) => p.includes(x) || (x.length >= 12 && sharedIn(x, p) >= 0.9)));
}

/** wrong：依据说明不了这一处；unsure：没有回答，或依据是编的 */
export function judgeClaims(claims: Claim[], given: Evidence[], paragraphs: string[]): { wrong: Claim[]; unsure: Claim[] } {
  const wrong: Claim[] = [];
  const unsure: Claim[] = [];
  for (const claim of claims) {
    const own = given.filter((x) => x.id === claim.id);
    const answer = own.at(-1);
    if (answer && !answer.fits) wrong.push(claim);
    else if (!answer || (claim.kind !== 'blank' && !inChapter(answer.source, paragraphs))) unsure.push(claim);
  }
  return { wrong, unsure };
}

/** 退回重画的理由 */
export const claimReason = (claims: Claim[]): string => claims.length
  ? '这几处在正文里没有对应的依据：' + claims.slice(0, 6).map((x) => (x.kind === 'blank' ? x.text + '（正文其实说了，照正文填）' : x.text)).join('；') +
    '。照正文改；对照表里正文没说的格子写“' + UNSAID + '”；先后、循环和连线正文没写明的，换图型'
  : '';
