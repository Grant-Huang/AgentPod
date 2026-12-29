import { documentSearch } from '../harness/documentSearch.ts';

const correction = /我(?:说的|指的|的意思)是|你误解了|更正为|纠正一下|此前.{0,20}有误|应改为|改为以|以.{1,60}为准，原|I meant|correction:/i;
const unknown = /(?:尚未|暂未|没有|未能|未)(?:发现|找到|查到|收到|确认|核实|验证|检索到)|无法(?:确认|确定)|不清楚|未有证据|no evidence|not found|not confirmed/i;
const expectation = /期待|预期|希望|有望|预计|计划|拟于|expect(?:s|ed)?\b/i;
const conditional = /假设|如果|若是|仅当|前提是|条件下|除非|假如|provided that|assuming/i;
const tentative = /可能|也许|推测|或许|倾向于|建议|拟定|或将|\b(may|might|could|suggest)\b/i;
const restricted = /部分|个别|一些|少数|仅限|只在|目前|截至|some of|only if/i;
const strong = /确实|确定|已(?:经|确认|完成|批准|决定|签字)|均已|全部|所有|普遍|一定|必然|不存在|尚无|没有|未实现|拒绝|实际(?:发生|成交|付)|支付|付费|付钱|成交|导致|证明|仍停留|确定于|如期上线|always|all |confirmed|does not exist/i;
const role = /^(?:#{1,6}\s*)?(Prompt|Response|User|Assistant|用户|提问者|回答者|助手|发言人\s*\d+|[\u4e00-\u9fff]{1,6}(?:总|经理|方))[：:]/i;
function speakerName(name:string) {
  const id = name.toLowerCase();
  return ['prompt','user','用户'].includes(id) ? '提问者' : ['response','assistant','助手'].includes(id) ? '回答者' : name;
}

export function attributes(quote: string) {
  const kind = correction.test(quote) ? '纠偏' : unknown.test(quote) ? '认知边界' :
    expectation.test(quote) ? '预期' : conditional.test(quote) ? '假设' : /建议|提议/.test(quote) ? '建议' :
    /推断|推论|推测/.test(quote) ? '推论' : /认为|观点|我看/.test(quote) ? '观点' :
    /决定|批准|同意/.test(quote) ? '决策' : '陈述';
  const modality = unknown.test(quote) ? '未知' : expectation.test(quote) ? '预期' :
    tentative.test(quote) ? '可能' : conditional.test(quote) ? '有条件' : '明示';
  return { kind, modality,
    condition: quote.match(/(?:如果|假设|仅当|除非|在[^。；，]{1,35}条件下|前提是)[^，。；]{0,60}/)?.[0],
    scope: quote.match(/(?:部分|个别|一些|少数|仅限|只在|目前|截至)[^，。；]{0,32}/)?.[0] };
}
export type SemanticEvidence = ReturnType<typeof attributes> & {
  offset: number; quote: string; speaker: string;
  relation?: { type: 'clarifies' | 'corrects'; before: number; after?: number };
};

// Offsets belong to a single immutable document, independent of chunk boundaries.
export function semanticEvidence(text: string) {
  const rows: SemanticEvidence[] = [];
  let speaker = '原文', previous = -1, turn = -1;
  let pending: SemanticEvidence | undefined;
  for (const line of text.matchAll(/[^\n]+/g)) {
    const prefix = line[0].trim().match(role);
    if (prefix) {
      speaker = speakerName(prefix[1]);
      turn = line.index;
    }
    for (const m of line[0].matchAll(/[^。！？；\n]+[。！？；]?/g)) {
      const quote = m[0].trim();
      if (!quote || quote === prefix?.[0] || /^\d{4}\/\d+\/\d+ /.test(quote)) continue;
      const offset = line.index + m.index + m[0].indexOf(quote);
      if (pending?.relation && (turn > pending.offset || /明白了|你指的是|更正后/.test(quote))) {
        pending.relation.after = offset;
        pending = undefined;
      }
      const info = attributes(quote);
      if (quote.length <= 600 && (info.kind !== '陈述' || info.modality !== '明示' || info.scope || strong.test(quote))) {
        const row: SemanticEvidence = { ...info, quote, offset, speaker };
        if (info.kind === '纠偏' && previous >= 0) {
          row.relation = { type: /更正|改为|有误|纠正/.test(quote) ? 'corrects' : 'clarifies', before: previous };
          pending = row;
        }
        rows.push(row);
      }
      if (quote.length > 5 && !/^#+\s*(Prompt|Response)/.test(quote)) previous = offset;
    }
  }
  return rows;
}

export const fidelityGuide = '严格区分原话、期待、假设、建议、已确认事实和你的推论（标明“分析推论”）。保留主体、否定、时间、范围和条件。检索未果仅说明未知，期待不能变成实际行为，问句和标题也不得预设事实。在边界部分明确列出检索未果的对象及其对分析的影响。遇到澄清，交代谁纠正了谁、旧理解、新定义及对后续判断的影响。按原文先后分别列出旧分类和新分类，不得混用两者，不得把回答者的话归给提问者。';
export function risk(row: SemanticEvidence) {
  return row.relation ? 10 : row.modality === '未知' ? 9 : row.modality === '预期' ? 8 :
    row.condition || row.scope ? 6 : row.modality === '可能' ? 5 : 1;
}
export function semanticNotes(text: string, rows: SemanticEvidence[], limit = 1100) {
  const notes: string[] = [];
  let left = limit;
  for (const r of [...rows].sort((a,b) => risk(b) - risk(a))) {
    if (risk(r) < 5 || notes.length >= 8) break;
    const rel = r.relation;
    const note = [r.offset, r.speaker, r.kind, r.modality, r.quote];
    if (rel) note.push('前文', text.slice(rel.before, Math.min(rel.before + 130,r.offset)),
      '澄清上下文', text.slice(r.offset, Math.min(r.offset + 490,(rel.after ?? r.offset) + 180)));
    const line = JSON.stringify(note);
    if (line.length > left) continue;
    notes.push(line);
    left -= line.length;
  }
  return notes;
}

export function overstates(claim: string, quote: string) {
  const a = attributes(quote), b = attributes(claim);
  return (a.modality === '未知' && b.modality !== '未知') ||
    (a.modality === '预期' && b.modality !== '预期' && !tentative.test(claim)) ||
    (a.modality === '可能' && b.modality === '明示') ||
    (conditional.test(quote) && !conditional.test(claim) && !tentative.test(claim)) ||
    (restricted.test(quote) && /全部|所有|一律|普遍|无一例外|\ball\b/i.test(claim) && !restricted.test(claim));
}

export function evidenceIndex(docs: {fullText:string}[]) {
  const pool = docs.flatMap((doc,i) => {
    const rows = semanticEvidence(doc.fullText);
    const anchors = new Map(rows.map(r => [r.offset,r]));
    return Array.from(doc.fullText.matchAll(/[^。！？；\n]{1,480}[。！？；]?/g), m => {
      const text = m[0].trim(), offset = m.index + m[0].indexOf(text);
      return { doc: i + 1, offset, text, row: anchors.get(offset) };
    }).filter(x => x.text.length > 3);
  });
  const search = documentSearch(pool.map(({ text }, id) => ({ id, text, file:'', headings:[] })));
  return (claim: string) => search(claim.replace(/\d+/g," ")).slice(0, 4).map(hit => pool[hit.id]);
}
export const sensitive = (s: string) => strong.test(s) || correction.test(s) || unknown.test(s) || expectation.test(s) || /认定|否决|误解|同意|延期|决议|决定|已获|所有人|转为事实|推断|确认|不再|取消|推论/.test(s);

export function changeNotes(docs: {fullText:string}[], prompt:string) {
  if (!/演进|演变|变化|纠偏|转折|变更|修正|澄清|evolution/i.test(prompt)) return [];
  return docs.flatMap(({fullText},i) => semanticEvidence(fullText).flatMap(r => {
    if (!r.relation) return [];
    const {before,after} = r.relation;
    const prior = fullText.slice(before,Math.min(before+160,r.offset)).split('\n')[0];
    const clarification = after == null ? r.quote : fullText.slice(r.offset,Math.min(after,r.offset+560))
      .split('\n').filter((line,i) => i === 0 || (!role.test(line.trim()) && !/^\d{4}\//.test(line.trim())))
      .join('\n').trim();
    const next = after == null ? '' : fullText.slice(after,after+320).split(/\n\s*\n/).slice(0,2).join('\n').trim();
    return ['资料' + (i+1) + ' · 字符 ' + (r.offset+1) + ' · 前文摘录「' + prior +
      '」 → ' + r.speaker + (r.relation.type === 'corrects' ? '更正' : '澄清') + '「' + clarification +
      '」' + (next ? ' → 后续回应「' + next + '」' : '')];
  })).slice(0,6);
}

// Keep short primary statements visible even when a synthesis omits the qualification.
export function boundaryNotes(docs: {fullText:string}[]) {
  return docs.flatMap(({fullText},i) => {
    const rows = semanticEvidence(fullText);
    const candidates = [
      rows.find(r => r.modality === '预期' && r.speaker === '提问者'),
      rows.find(r => r.modality === '未知' && !r.condition && !/^#+|^\|/.test(r.quote)),
    ];
    return candidates.flatMap(r => r ? ['资料' + (i+1) + ' · 字符 ' + (r.offset+1) +
      ' · ' + r.speaker + '（' + r.kind + '）「' + r.quote + '」'] : []);
  }).slice(0,6);
}

// Never infer attribution from a nearby heading in another document or a repeated quote.
export function quoteOwner(docs: {fullText:string}[]) {
  const clean = (s:string) => s.replace(/[\s*_~`]/g,'');
  const turns: {who:string;body:string}[] = [];
  for (const {fullText} of docs) {
    let who = '';
    for (const line of fullText.split('\n')) {
      const header = line.trim().match(role);
      if (header) who = speakerName(header[1]);
      if (who && line.length >= 8) turns.push({who,body:clean(line)});
    }
  }
  return (text:string) => {
    if (!turns.length) return text;
    const resolve = (quote:string) => {
      const key = clean(quote);
      const owners = new Set(turns.filter(t => t.body.includes(key)).map(t => t.who));
      return owners.size === 1 ? [...owners][0] : undefined;
    };
    return text.replace(/([「『“'"])([^「『“'”」』"\n]{8,240})[」』”'"](\s*[—，,：: ]*\s*(?:此句|这句|该句)(?:是|为|出自))(?:提问者|用户|回答者|助手|AI)(?:Prompt|Response)?(原文|原话)?/gi,
      (all,_start,quote,join,end) => {
        const owner = resolve(quote);
        return owner ? '「' + quote + '」' + join + owner + (end ?? '') : all;
      }).replace(/(提问者|用户|回答者|助手|AI)((?:原话|提出|指出|表示|说|写道|回应|追问)[：: ]*[「『“'"])([^「『“'”」』"\n]{8,240})([」』”'"])/g,
      (all,_who,link,quote,end) => {
        const owner = resolve(quote);
        return owner ? owner + link + quote + end : all;
      });
  };
}
