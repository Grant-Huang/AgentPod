/**
 * 会议词典：存储 + 标注。
 *
 * 关键约束（防污染）：
 *  - 预处理只读 status='confirmed' 的条目（getEffectiveEntries）。待确认区的词永远不参与标注，
 *    人工确认晋升之前，错误的 ASR 猜测不会影响下一次任务。
 *  - 标注而非替换：命中的原词保留，只在其后追加 ⟦原词→标准词⟧，原文可由 stripAnnotations 精确还原。
 */
import fs from 'fs';
import path from 'path';
import type {
  GlossaryEntry,
  GlossaryHit,
  GlossaryKind,
  GlossaryStatus,
  GlossaryStoreData,
} from '../../src/shared/meeting.ts';

function storeFile(): string {
  // 测试用环境变量覆盖，避免污染真实词典
  return process.env.AGENTPOD_GLOSSARY_FILE || path.resolve(process.cwd(), '.agentpod_glossaries.json');
}

function emptyStore(): GlossaryStoreData {
  return { global: { entries: [] }, customers: {} };
}

export function loadGlossaryStore(): GlossaryStoreData {
  try {
    const file = storeFile();
    if (!fs.existsSync(file)) return emptyStore();
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<GlossaryStoreData>;
    const store = emptyStore();
    if (Array.isArray(parsed.global?.entries)) store.global.entries = parsed.global!.entries;
    if (parsed.customers && typeof parsed.customers === 'object') {
      for (const [id, c] of Object.entries(parsed.customers)) {
        if (c && Array.isArray(c.entries)) store.customers[id] = { name: String(c.name || id), entries: c.entries };
      }
    }
    return store;
  } catch {
    // 词典文件损坏时按空词典处理，不让预处理整体失败
    return emptyStore();
  }
}

function saveGlossaryStore(store: GlossaryStoreData): void {
  fs.writeFileSync(storeFile(), JSON.stringify(store, null, 2), 'utf8');
}

/** 预处理实际使用的条目：全局 + 指定客户，且只含已确认的 */
export function getEffectiveEntries(customerId?: string): GlossaryEntry[] {
  const store = loadGlossaryStore();
  const all = [...store.global.entries, ...(customerId ? store.customers[customerId]?.entries || [] : [])];
  return all.filter((e) => e.status === 'confirmed');
}

export function upsertGlossaryEntry(input: {
  /** 缺省为全局词表 */
  customerId?: string;
  customerName?: string;
  id?: string;
  term: string;
  aliases?: string[];
  kind?: GlossaryKind;
  status?: GlossaryStatus;
  note?: string;
  source?: GlossaryEntry['source'];
}): GlossaryEntry {
  const term = input.term.trim();
  if (!term) throw new Error('词典条目的标准写法不能为空。');
  const store = loadGlossaryStore();
  let scope = store.global;
  if (input.customerId) {
    store.customers[input.customerId] ||= { name: input.customerName || input.customerId, entries: [] };
    if (input.customerName) store.customers[input.customerId].name = input.customerName;
    scope = store.customers[input.customerId];
  }
  const now = new Date().toISOString();
  const aliases = [...new Set((input.aliases || []).map((a) => a.trim()).filter(Boolean))];
  // 同一标准写法在同一词表内只保留一条：存在则合并别名
  const existing = scope.entries.find((e) => (input.id && e.id === input.id) || e.term === term);
  if (existing) {
    existing.aliases = [...new Set([...existing.aliases, ...aliases])];
    existing.kind = input.kind || existing.kind;
    existing.status = input.status || existing.status;
    existing.note = input.note ?? existing.note;
    existing.source = input.source ?? existing.source;
    existing.updatedAt = now;
    saveGlossaryStore(store);
    return existing;
  }
  const entry: GlossaryEntry = {
    id: `g_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    term,
    aliases,
    kind: input.kind || 'term',
    status: input.status || 'confirmed',
    note: input.note,
    source: input.source,
    createdAt: now,
    updatedAt: now,
  };
  scope.entries.push(entry);
  saveGlossaryStore(store);
  return entry;
}

// ───────────────────────── 标注 ─────────────────────────

const OPEN = '⟦';
const CLOSE = '⟧';
/** 别名太短（单字）误命中太多，不参与标注 */
const MIN_ALIAS_LEN = 2;

/** 去掉标注，精确还原原文：⟦原词→标准词⟧ → 原词 */
export function stripAnnotations(text: string): string {
  return text.replace(/⟦([^→⟧]*)→[^⟧]*⟧/g, '$1');
}

export function hasAnnotationChars(text: string): boolean {
  return text.includes(OPEN) || text.includes(CLOSE);
}

interface AliasRule {
  alias: string;
  term: string;
  lowerAlias: string;
}

/**
 * 在文本里标注词典别名。更长的别名优先；已被较长别名覆盖的区间不会再被标注（不重叠）。
 * 别名与标准写法相同的不标注。纯 ASCII 别名不区分大小写。
 */
export function annotateText(
  text: string,
  entries: GlossaryEntry[]
): { text: string; count: number; hits: GlossaryHit[] } {
  const rules: AliasRule[] = [];
  for (const e of entries) {
    for (const a of e.aliases) {
      if (a.length < MIN_ALIAS_LEN || a === e.term) continue;
      rules.push({ alias: a, term: e.term, lowerAlias: a.toLowerCase() });
    }
  }
  if (rules.length === 0) return { text, count: 0, hits: [] };
  rules.sort((x, y) => y.alias.length - x.alias.length);

  const lower = text.toLowerCase();
  const taken: Array<[number, number, AliasRule]> = [];
  const overlaps = (s: number, e: number) => taken.some(([ts, te]) => s < te && e > ts);
  for (const r of rules) {
    let from = 0;
    for (;;) {
      const at = lower.indexOf(r.lowerAlias, from);
      if (at < 0) break;
      const end = at + r.alias.length;
      if (!overlaps(at, end)) taken.push([at, end, r]);
      from = at + 1;
    }
  }
  taken.sort((a, b) => a[0] - b[0]);

  let out = '';
  let cursor = 0;
  const hitMap = new Map<string, GlossaryHit>();
  for (const [s, e, r] of taken) {
    const original = text.slice(s, e); // 保留原文大小写
    out += text.slice(cursor, s) + `${OPEN}${original}→${r.term}${CLOSE}`;
    cursor = e;
    const key = `${r.alias}\u0000${r.term}`;
    const h = hitMap.get(key) || { alias: r.alias, term: r.term, count: 0 };
    h.count += 1;
    hitMap.set(key, h);
  }
  out += text.slice(cursor);
  return { text: out, count: taken.length, hits: [...hitMap.values()] };
}
