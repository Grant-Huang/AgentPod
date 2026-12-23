/**
 * 会议词典：存储 + 标注。
 *
 * 关键约束（防污染）：
 *  - 预处理只读 status='confirmed' 的条目（getEffectiveEntries）。待确认区的词永远不参与标注，
 *    人工确认晋升之前，错误的 ASR 猜测不会影响下一次任务。
 *  - 标注而非替换：命中的原词保留，只在其后追加 ⟦原词→标准词⟧，原文可由 stripAnnotations 精确还原。
 */
import path from 'path';
import { isPlainObject, readJsonFile, writeJsonFile } from '../jsonFile.ts';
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

/** 一份词表：每条都要有标准写法和别名列表。读不懂的条目不能悄悄丢弃，否则下次保存就永久没了 */
const isScope = (v: unknown): boolean =>
  isPlainObject(v) &&
  Array.isArray(v.entries) &&
  v.entries.every((e) => isPlainObject(e) && typeof e.id === 'string' && typeof e.term === 'string' && Array.isArray(e.aliases));

const isStore = (raw: unknown): raw is Partial<GlossaryStoreData> =>
  isPlainObject(raw) &&
  (raw.global === undefined || isScope(raw.global)) &&
  (raw.customers === undefined || (isPlainObject(raw.customers) && Object.values(raw.customers).every(isScope)));

/** 管理界面和所有修改操作用：文件损坏时抛错，让人看到原因，也不会覆盖原件 */
export function readGlossaryStore(): GlossaryStoreData {
  const raw = readJsonFile(storeFile(), '会议词典', isStore);
  const store = { ...emptyStore(), ...raw };
  for (const [id, c] of Object.entries(store.customers)) c.name = String(c.name || id);
  return store;
}

let warnedCorruptStore = false;

/** 只用于预处理：文件损坏时按空词典处理，不让整份纪要失败 */
export function loadGlossaryStore(): GlossaryStoreData {
  try {
    return readGlossaryStore();
  } catch (e) {
    if (!warnedCorruptStore) {
      warnedCorruptStore = true;
      console.warn(`[glossary] ${e instanceof Error ? e.message : '词典读取失败'}；修复前会议转写不做词典标注`);
    }
    return emptyStore();
  }
}

function saveGlossaryStore(store: GlossaryStoreData): void {
  writeJsonFile(storeFile(), '会议词典', store);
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
  const store = readGlossaryStore();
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
    const mergedAliases = [...new Set([...existing.aliases, ...aliases])];
    // 写入后是已确认状态的，先做冲突校验：同一别名不能同时指向两个标准写法
    if ((input.status || existing.status) === 'confirmed') {
      assertNoConflicts(store, input.customerId ?? null, { id: existing.id, term, aliases: mergedAliases });
    }
    existing.aliases = mergedAliases;
    existing.kind = input.kind || existing.kind;
    existing.status = input.status || existing.status;
    existing.note = input.note ?? existing.note;
    existing.source = input.source ?? existing.source;
    existing.updatedAt = now;
    saveGlossaryStore(store);
    return existing;
  }
  if ((input.status || 'confirmed') === 'confirmed') {
    assertNoConflicts(store, input.customerId ?? null, { term, aliases });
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


// ───────────────────────── 词典管理（M2）：增删改 / 确认 / 迁移 / 客户词表 ─────────────────────────
//
// 管理操作的两条底线：
//  1. 只有 confirmed 条目会被预处理读取；pending 永远不参与。所以"确认"是唯一的晋升入口，
//     且确认时会做冲突校验——同一个别名不能同时指向两个不同的标准写法，否则标注结果不可预测；
//  2. 所有校验失败都抛出可读的中文错误，由接口原样返回给界面，不静默吞掉或自动修正。

/** null 表示全局词表；字符串是客户 id */
export type ScopeRef = string | null;

interface Located {
  entry: GlossaryEntry;
  scope: ScopeRef;
  list: GlossaryEntry[];
}

function locate(store: GlossaryStoreData, id: string): Located | null {
  const g = store.global.entries.find((e) => e.id === id);
  if (g) return { entry: g, scope: null, list: store.global.entries };
  for (const [cid, c] of Object.entries(store.customers)) {
    const e = c.entries.find((x) => x.id === id);
    if (e) return { entry: e, scope: cid, list: c.entries };
  }
  return null;
}

function entriesOf(store: GlossaryStoreData, scope: ScopeRef): GlossaryEntry[] {
  if (scope === null) return store.global.entries;
  const c = store.customers[scope];
  if (!c) throw new Error('客户词表不存在。');
  return c.entries;
}

const norm = (t: string) => t.trim().toLowerCase();

function cleanAliases(list: unknown, term: string): string[] {
  const arr = Array.isArray(list) ? list : [];
  return [...new Set(arr.map((a) => String(a).trim()).filter((a) => a && a !== term))];
}

/**
 * 与"同时生效"的已确认条目的冲突：全局与任一客户词表会同时生效，同一客户内也会同时生效；
 * 不同客户之间互不影响，不算冲突。返回冲突说明（空数组 = 无冲突）。
 */
export function findConflicts(
  store: GlossaryStoreData,
  scope: ScopeRef,
  cand: { id?: string; term: string; aliases: string[] }
): string[] {
  const pool: GlossaryEntry[] = [];
  if (scope === null) {
    pool.push(...store.global.entries);
    for (const c of Object.values(store.customers)) pool.push(...c.entries);
  } else {
    pool.push(...store.global.entries, ...(store.customers[scope]?.entries || []));
  }
  const out: string[] = [];
  const myTerm = norm(cand.term);
  for (const o of pool) {
    if (o.status !== 'confirmed' || o.id === cand.id || norm(o.term) === myTerm) continue;
    for (const a of cand.aliases) {
      const an = norm(a);
      if (o.aliases.some((x) => norm(x) === an)) out.push(`别名「${a}」已指向「${o.term}」，不能再指向「${cand.term}」。`);
      else if (an === norm(o.term)) out.push(`别名「${a}」与已确认的标准写法「${o.term}」相同。`);
    }
    if (o.aliases.some((x) => norm(x) === myTerm)) {
      out.push(`「${cand.term}」已是「${o.term}」的别名。`);
    }
  }
  return [...new Set(out)];
}

function assertNoConflicts(store: GlossaryStoreData, scope: ScopeRef, cand: { id?: string; term: string; aliases: string[] }) {
  const c = findConflicts(store, scope, cand);
  if (c.length) throw new Error(`与已确认的词条冲突：${c.join(' ')}`);
}

/** 每个条目的提示（任何状态都算），供管理界面展示；不阻止保存 */
export function lintGlossary(store: GlossaryStoreData): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const add = (id: string, msg: string) => (out[id] ||= []).push(msg);
  const visit = (scope: ScopeRef, list: GlossaryEntry[]) => {
    for (const e of list) {
      for (const a of e.aliases) {
        if (a.length < MIN_ALIAS_LEN) add(e.id, `别名「${a}」不足 ${MIN_ALIAS_LEN} 个字符，误命中太多，不会参与标注。`);
      }
      if (e.status === 'pending' && e.kind === 'asr_homophone') add(e.id, '疑似 ASR 谐音：确认时需要填写它对应的标准写法。');
      if (e.status === 'confirmed' && e.aliases.length === 0) add(e.id, '没有别名，目前不会产生任何标注（仅登记）。');
      for (const m of findConflicts(store, scope, e)) {
        add(e.id, e.status === 'confirmed' ? `冲突：${m}` : `确认前需先处理：${m}`);
      }
    }
  };
  visit(null, store.global.entries);
  for (const [cid, c] of Object.entries(store.customers)) visit(cid, c.entries);
  return out;
}

export interface GlossaryEntryPatch {
  term?: string;
  aliases?: string[];
  kind?: GlossaryKind;
  note?: string;
}

export function updateGlossaryEntry(id: string, patch: GlossaryEntryPatch): GlossaryEntry {
  const store = readGlossaryStore();
  const loc = locate(store, id);
  if (!loc) throw new Error('词条不存在或已被删除。');
  const { entry, scope, list } = loc;
  const term = patch.term !== undefined ? patch.term.trim() : entry.term;
  if (!term) throw new Error('词典条目的标准写法不能为空。');
  if (list.some((e) => e.id !== id && norm(e.term) === norm(term))) {
    throw new Error(`同一词表里已有标准写法「${term}」，请直接编辑那一条。`);
  }
  const aliases = cleanAliases(patch.aliases ?? entry.aliases, term);
  if (entry.status === 'confirmed') assertNoConflicts(store, scope, { id, term, aliases });
  entry.term = term;
  entry.aliases = aliases;
  if (patch.kind) entry.kind = patch.kind;
  if (patch.note !== undefined) entry.note = patch.note.trim() || undefined;
  entry.updatedAt = new Date().toISOString();
  saveGlossaryStore(store);
  return entry;
}

export function deleteGlossaryEntry(id: string): void {
  const store = readGlossaryStore();
  const loc = locate(store, id);
  if (!loc) throw new Error('词条不存在或已被删除。');
  loc.list.splice(loc.list.indexOf(loc.entry), 1);
  saveGlossaryStore(store);
}

/**
 * 待确认 → 已确认（唯一的晋升入口）。
 *  - 疑似 ASR 谐音（pending 且 kind=asr_homophone）必须给出标准写法：原来的"存疑词"会变成它的别名；
 *  - 同一词表里已有相同标准写法时合并到那一条；
 *  - 晋升前做冲突校验，冲突则拒绝。
 */
export function confirmGlossaryEntry(id: string, patch: GlossaryEntryPatch = {}): GlossaryEntry {
  const store = readGlossaryStore();
  const loc = locate(store, id);
  if (!loc) throw new Error('词条不存在或已被删除。');
  const { entry, scope, list } = loc;
  if (entry.status === 'confirmed') throw new Error('这条已经是已确认状态。');

  const suspectWord = entry.term;
  const newTerm = (patch.term ?? entry.term).trim();
  if (!newTerm) throw new Error('词典条目的标准写法不能为空。');
  if (entry.kind === 'asr_homophone' && norm(newTerm) === norm(suspectWord)) {
    throw new Error('这是疑似 ASR 谐音：请填写它对应的标准写法后再确认。');
  }
  const base = patch.aliases ?? entry.aliases;
  // 标准写法改了：原来的存疑词变成别名，之后转写里再出现就会被标注
  const aliases = cleanAliases(norm(newTerm) !== norm(suspectWord) ? [...base, suspectWord] : base, newTerm);
  assertNoConflicts(store, scope, { id, term: newTerm, aliases });

  const now = new Date().toISOString();
  const kind: GlossaryKind = patch.kind ?? (entry.kind === 'asr_homophone' ? 'term' : entry.kind);
  const twin = list.find((e) => e.id !== id && norm(e.term) === norm(newTerm));
  if (twin) {
    // 合并到已有同名词条：别名并集，状态取已确认，出处沿用先到的
    twin.aliases = cleanAliases([...twin.aliases, ...aliases], twin.term);
    twin.status = 'confirmed';
    twin.updatedAt = now;
    list.splice(list.indexOf(entry), 1);
    saveGlossaryStore(store);
    return twin;
  }
  entry.term = newTerm;
  entry.aliases = aliases;
  entry.kind = kind;
  entry.status = 'confirmed';
  if (patch.note !== undefined) entry.note = patch.note.trim() || undefined;
  entry.updatedAt = now;
  saveGlossaryStore(store);
  return entry;
}

/** 把词条挪到另一个词表（全局 ↔ 客户 / 客户 ↔ 客户）。目标已有同名词条则合并别名。 */
export function moveGlossaryEntry(id: string, to: ScopeRef): GlossaryEntry {
  const store = readGlossaryStore();
  const loc = locate(store, id);
  if (!loc) throw new Error('词条不存在或已被删除。');
  if (loc.scope === to) return loc.entry;
  const target = entriesOf(store, to);
  const e = loc.entry;
  if (e.status === 'confirmed') assertNoConflicts(store, to, e);
  loc.list.splice(loc.list.indexOf(e), 1);
  const twin = target.find((x) => norm(x.term) === norm(e.term));
  const now = new Date().toISOString();
  if (twin) {
    twin.aliases = cleanAliases([...twin.aliases, ...e.aliases], twin.term);
    // 状态取较"弱"的：任一方是待确认，合并结果仍待确认，避免未经确认的别名直接生效
    if (e.status === 'pending') twin.status = 'pending';
    twin.updatedAt = now;
    saveGlossaryStore(store);
    return twin;
  }
  e.updatedAt = now;
  target.push(e);
  saveGlossaryStore(store);
  return e;
}

export function createCustomer(name: string): { id: string; name: string } {
  const n = name.trim();
  if (!n) throw new Error('客户名称不能为空。');
  const store = readGlossaryStore();
  if (Object.values(store.customers).some((c) => norm(c.name) === norm(n))) throw new Error(`客户「${n}」已存在。`);
  const id = `c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  store.customers[id] = { name: n, entries: [] };
  saveGlossaryStore(store);
  return { id, name: n };
}

export function renameCustomer(id: string, name: string): { id: string; name: string } {
  const n = name.trim();
  if (!n) throw new Error('客户名称不能为空。');
  const store = readGlossaryStore();
  if (!store.customers[id]) throw new Error('客户词表不存在。');
  if (Object.entries(store.customers).some(([cid, c]) => cid !== id && norm(c.name) === norm(n))) throw new Error(`客户「${n}」已存在。`);
  store.customers[id].name = n;
  saveGlossaryStore(store);
  return { id, name: n };
}

/** 删除客户词表；词表里还有词条时必须 force，避免误删一整份积累 */
export function deleteCustomer(id: string, force = false): { removedEntries: number } {
  const store = readGlossaryStore();
  const c = store.customers[id];
  if (!c) throw new Error('客户词表不存在。');
  if (c.entries.length > 0 && !force) {
    throw new Error(`该客户词表还有 ${c.entries.length} 条词条，删除会一并丢弃，请确认后再删。`);
  }
  delete store.customers[id];
  saveGlossaryStore(store);
  return { removedEntries: c.entries.length };
}

// ───────────────────────── 流水线回写：存疑词 → 待确认区 ─────────────────────────

const SUSPECT_KIND: Record<'asr_homophone' | 'new_term' | 'new_system', GlossaryKind> = {
  asr_homophone: 'asr_homophone',
  new_term: 'term',
  new_system: 'system',
};
const SUSPECT_NOTE: Record<'asr_homophone' | 'new_term' | 'new_system', string> = {
  asr_homophone: '疑似 ASR 谐音，确认时请填写标准写法',
  new_term: '新出现的术语',
  new_system: '新出现的系统/表名/编码规则',
};

/**
 * 把一次纪要里的存疑词写进词典的"待确认区"（只增不改）：
 *  - 已存在于生效词表里的（任何状态的标准写法或别名）直接跳过，不重复打扰；
 *  - 只写 pending，预处理读不到，所以即使模型把词认错，也不会污染下一次任务。
 * 指定 customerId 时写入该客户词表，否则写入全局词表。
 */
export function addPendingSuspects(params: {
  suspects: Array<{ term: string; reason: 'asr_homophone' | 'new_term' | 'new_system'; context: string }>;
  meeting?: string;
  customerId?: string;
}): { added: number; skipped: number } {
  const store = readGlossaryStore();
  const scope: ScopeRef = params.customerId && store.customers[params.customerId] ? params.customerId : null;
  const target = entriesOf(store, scope);
  const known = new Set<string>();
  for (const list of [store.global.entries, ...(scope ? [store.customers[scope].entries] : [])]) {
    for (const e of list) {
      known.add(norm(e.term));
      e.aliases.forEach((a) => known.add(norm(a)));
    }
  }
  const now = new Date().toISOString();
  let added = 0;
  let skipped = 0;
  for (const s of params.suspects) {
    const term = s.term.trim();
    if (term.length < MIN_ALIAS_LEN || known.has(norm(term))) {
      skipped++;
      continue;
    }
    known.add(norm(term));
    target.push({
      id: `g_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      term,
      aliases: [],
      kind: SUSPECT_KIND[s.reason],
      status: 'pending',
      note: SUSPECT_NOTE[s.reason],
      source: { meeting: params.meeting, quote: s.context || undefined, at: now },
      createdAt: now,
      updatedAt: now,
    });
    added++;
  }
  if (added > 0) saveGlossaryStore(store);
  return { added, skipped };
}
