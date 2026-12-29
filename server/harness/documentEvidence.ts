import { semanticEvidence, type SemanticEvidence } from '../exec/semanticEvidence.ts';
import { createHash } from 'node:crypto';
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { loadAttachmentJson, saveAttachment } from '../attachmentStore.ts';
import { reconcileAction, stateEvidence } from '../stateReview.ts';
import { currentSharedScope } from '../sharedResults.ts';
import type { Finding } from './readingJournal.ts';
import { documentSearch } from './documentSearch.ts';

export type Passage = { id: number; docIndex: number; file: string; start: number; text: string; headings: string[] };
type Stored = { version: string; goal: string; cards: (Finding & { start: number; end: number; semantics: SemanticEvidence[] })[] };
const digest = (s: string) => createHash('sha256').update(s).digest('hex');

// One complete, locally versioned collection per attachment. Never store a conversation or credentials.
export function evidenceLibrary(doc: UploadedDocumentContext, parts: Passage[], model: string, goal: string) {
  if (currentSharedScope() || !parts.length || doc.web || doc.data) return;
  const version = digest(JSON.stringify([2, doc.docId, doc.fileName, model, doc.fullText]));
  const key = digest(goal);
  const semantics = semanticEvidence(doc.fullText);
  const byPart: SemanticEvidence[][] = parts.map(() => []);
  let cursor = 0;
  for (const row of semantics) {
    while (cursor+1 < parts.length && row.offset >= parts[cursor+1].start) cursor++;
    byPart[cursor].push(row);
  }
  const valid = (cards: Stored['cards']) => Array.isArray(cards) && cards.length === parts.length &&
    cards.every((c, i) => c && c.start === parts[i].start && c.end === c.start + parts[i].text.length &&
      c.start === (i ? cards[i - 1].end : 0) && typeof c.summary === 'string' && c.summary.trim() &&
      typeof c.quote === 'string' && c.quote.trim() && parts[i].text.includes(c.quote) &&
      JSON.stringify(c.semantics) === JSON.stringify(byPart[i])) &&
    cards.at(-1)?.end === doc.fullText.length;
  return {
    semantics,
    load() {
      const saved = loadAttachmentJson<Stored>(doc.docId, 'evidence.json');
      if (saved?.version !== version || saved.goal === key || /重新(?:阅读|通读|精读|分析)|从头读|不用缓存/.test(goal) || !valid(saved.cards)) return;
      return saved.cards.map(({ summary, quote }) => ({ summary, quote }));
    },
    save(findings: Finding[]) {
      if (findings.length !== parts.length) return;
      const cards = findings.map(({ summary, quote }, i) => ({ summary, quote, semantics: byPart[i],
        start: parts[i].start, end: parts[i].start + parts[i].text.length }));
      if (valid(cards)) saveAttachment(doc.docId, 'evidence.json', JSON.stringify({ version, goal: key, cards }));
    },
  };
}

// Search small original spans, including text which no summary mentioned.
export function focusPassages(parts: Passage[], query: string, count = 4) {
  const goal = query.replace(/附件[:：][^\n]+\n/g, '').replace(/请|分析|总结|精读|这份|材料|全文|文档|生成|报告|附件|重点|提炼|比较|对比|研究/g, ' ').trim();
  const hits = new Map<number, { start: number; text: string }>();
  if (!goal || count < 1) return hits;
  const spans = parts.flatMap(part => Array.from(part.text.matchAll(/.{1,320}/gsu), m => ({
    part, at: m.index, text: m[0], file: '', headings: [] as string[],
  })));
  const ranked = documentSearch(spans.map((span, id) => ({ ...span, id })))(goal);
  for (const hit of ranked) {
    const { part, at } = spans[hit.id];
    if (hits.has(part.id)) continue;
    const start = Math.max(0, at - 100);
    hits.set(part.id, { start: start + part.start, text: part.text.slice(start, at + 420) });
    if (hits.size === count) break;
  }
  return hits;
}

type Fact = { key: string; number: string; origin: string; quote: string };
function facts(text: string, origin: string) {
  const rows: Fact[] = [];
  for (const m of text.matchAll(/([\p{Script=Han}a-zA-Z_]{2,24}?)(?:\s*(?:调整为|变更为|改为|为|是|[:：=])\s*|\s+)([+-]?\d[\d,]*(?:\.\d+)?)\s*(万元|亿元|元|%|％|天|台|件|人|吨|套|年|小时|个)?/gu)) {
    const name = m[1].replace(/^(?:本次|本期|目前|最终|原定|其中)/, '');
    const key = name + (m[3] ?? '').replace('％', '%');
    rows.push({ key, number: m[2].replaceAll(',', ''), origin, quote: m[0] });
  }
  return rows;
}

// Differences are candidates, never silently choose a value across time periods or subjects.
export function auditEvidence(parts: Passage[], draft?: string) {
  const groups = new Map<string, Fact[]>();
  const topics = new Map<string, Set<string>>();
  for (const p of parts) {
    const origin = '资料' + (p.docIndex + 1) + ' #' + p.id;
    for (const row of facts(p.text, origin)) {
      const group = groups.get(row.key) ?? [];
      if (!group.some(r => r.number === row.number)) group.push(row);
      groups.set(row.key, group);
    }
    for (const m of p.text.matchAll(/^(?:#{1,6}\s+|第[一二三四五六七八九十\d]+章\s*|(?:核心观点|结论|例外|风险|限制条件)[：:])([^\n。]{2,60})/gm)) {
      const topic = m[1].trim();
      if (!/^第\s*\d+\s*页/.test(topic)) {
        if (!topics.has(topic)) topics.set(topic, new Set());
        topics.get(topic)!.add(origin);
      }
    }
  }
  const differences = [...groups.values()].filter(g => g.length > 1).map(g =>
    '数值差异，核对对象、时间与单位 ' + g.slice(0, 4).map(r => r.origin + ' ' + r.quote).join(' / '));
  const unknown = draft === undefined ? [] : facts(draft, '').flatMap(r =>
    groups.has(r.key) && !groups.get(r.key)?.some(v => v.number === r.number) ? ['原文同名指标未找到此值 ' + r.quote] : []);
  const missing = [...topics].filter(([topic]) => !draft?.includes(topic)).map(([topic, origins]) => [...origins].join('/') + ' ' + topic);
  const actions: string[] = [];
  if (draft && /待办|待处理|需|负责/.test(draft)) {
    const rows = stateEvidence(parts.map(p => ({ id: '资料' + (p.docIndex + 1) + ' #' + p.id, text: p.text })));
    for (const match of draft.matchAll(/(?:待办|待处理|需|负责)[：: \t]*([^。；;\n]{3,65})/gu)) {
      const hit = reconcileAction(match[1], rows, -1);
      if (hit) actions.push('复查待办「' + hit.subject + '」与 ' + hit.source + ' 的状态「' + hit.quote + '」');
    }
  }
  const checks = [...new Set([...unknown, ...actions, ...differences])];
  if (missing.length) checks.push((draft === undefined ? '逐项核对主题 ' : '未逐字提及，核对是否遗漏或已改述 ') + missing.slice(0, 10).join('、') +
    (missing.length > 10 ? ' 等 ' + missing.length + ' 项' : ''));
  return checks;
}
