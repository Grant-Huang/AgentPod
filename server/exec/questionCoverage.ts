/** 取数结束前核对提问：模型逐个小问题写明由哪个查询的哪个字段回答，代码核实确实读过、确有这个字段、字段不全是空值 */
import { modelObject } from './modelOutput.ts';

/** 一个小问题和它的依据；operation 为空表示模型认为没有查询能回答；object 是逐个对象的名称或编号字段，问“哪个”时才需要 */
export type QuestionSource = { question: string; operation: string; object: string; field: string };
/** 已经读到的一份；value 缺省表示已登记、还没有取回 */
export type ReadValue = { operation: string; value?: unknown };
type Field = { name: string; meaning: string };
/** 来源能力卡片里的一个查询 */
export type QueryCard = { id: string; label: string; fields?: Field[] };

/** 字段含义的第一个分句；太长的不是名称，不取 */
export const shortMeaning = (meaning: string) => { const m = meaning.split(/[；;，,。：:（(]/)[0].trim(); return m.length <= 16 ? m : ''; };

const MAX_QUESTIONS = 10;

/** 模型没有按格式返回时给 undefined：这时没有可核实的内容，不能当作“都有依据” */
export function parseSources(text: string): QuestionSource[] | undefined {
  try {
    const { answers } = modelObject(text) as { answers?: unknown };
    if (!Array.isArray(answers)) return;
    const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '');
    const list = answers.slice(0, MAX_QUESTIONS).flatMap((a: Record<string, unknown> | null) =>
      (str(a?.question) ? [{ question: str(a?.question).slice(0, 80), operation: str(a?.operation), object: str(a?.object), field: str(a?.field) }] : []));
    return list.length ? list : undefined;
  } catch { return; }
}

const plain = (name: string) => name.replace(/\[\]/g, '');

/** 模型写的字段对应卡片里的哪些字段：完整路径、末尾几段、中文名称或照抄的含义都认；用顿号隔开写了几个时，逐个认 */
function matching(written: string, fields: Field[]): string[] {
  if (!written) return [];
  const wanted = written.split(/[、，,；;\s]+/).map(plain).filter(Boolean);
  return fields.filter((f) => wanted.some((w) => plain(f.name) === w || plain(f.name).endsWith('.' + w) || shortMeaning(f.meaning) === w) || f.meaning.startsWith(written)).map((f) => plain(f.name));
}

/** 问的是“哪个、哪台、哪些”：要有逐个对象的数据才能回答 */
const asksWhich = (question: string) => /哪(?!里|儿|怕)/.test(question);

/** 沿路径取出所有值，数组逐项展开 */
function valuesAt(value: unknown, path: string[]): unknown[] {
  if (Array.isArray(value)) return value.flatMap((x) => valuesAt(x, path));
  if (!path.length) return [value];
  if (!value || typeof value !== 'object' || !(path[0] in value)) return [];
  return valuesAt((value as Record<string, unknown>)[path[0]], path.slice(1));
}

/**
 * 这个小问题的依据哪里不成立；成立时返回 undefined。
 * missing 表示确实没有数据，可以告诉用户；其余只值得让模型再找一次：字段名可能只是写法不同，空值也可能就是答案（没有缺料时“首个缺料”为空）。
 */
export function sourceProblem(x: QuestionSource, operations: QueryCard[], reads: ReadValue[]): { why: string; missing: boolean } | undefined {
  const missing = (why: string) => ({ why, missing: true });
  const unsure = (why: string) => ({ why, missing: false });
  if (!x.operation) return missing('来源没有能回答它的查询');
  const op = operations.find((o) => o.id === x.operation);
  if (!op) return unsure('没有「' + x.operation.slice(0, 60) + '」这个查询');
  const names = matching(x.field, op.fields ?? []);
  const own = reads.filter((r) => r.operation === op.id);
  if (!own.length) return missing('「' + op.label + '」还没有读到');
  // 卡片没有登记字段的查询无从核对，只要求读过
  if (op.fields?.length && !names.length) return unsure('「' + op.label + '」里没有「' + x.field.slice(0, 40) + '」这个字段');
  if (asksWhich(x.question) && op.fields?.length) {
    const objects = matching(x.object, op.fields);
    // 对象和数值要在同一组明细里：设备编号取自甲表、数值取自乙表，对不上是哪台。两者在一行里的嵌套层级可以不同
    const shared = (o: string, n: string) => {
      const [a, b] = [o.split('.').slice(0, -1), n.split('.').slice(0, -1)];
      const end = a.findIndex((x, i) => x !== b[i]);
      return end < 0 ? a : a.slice(0, end);
    };
    const pairs = objects.flatMap((o) => names.filter((n) => n !== o).map((n) => ({ o, n, group: shared(o, n) }))).filter((p) => p.group.length);
    const label = '「' + op.label + '」';
    if (!pairs.length) return unsure(label + '的「' + x.field.slice(0, 40) + '」不是逐个对象的数据，看不出是哪一个');
    const counts = own.flatMap((r) => (r.value === undefined ? [] : pairs.map(({ o, n, group }) => {
      const rows = valuesAt(r.value, group);
      const has = (row: unknown, name: string) => valuesAt(row, name.split('.').slice(group.length)).filter((v) => v !== null);
      return rows.length ? new Set(rows.filter((row) => has(row, n).length).flatMap((row) => has(row, o))).size : undefined;
    })));
    if (counts.length && counts.every((n) => n !== undefined && n < 2)) {
      // 同一种对象的明细常在别的主题的查询里，直接指出来，模型自己找常常找不到
      const kinds = new Set(op.fields.filter((f) => objects.includes(plain(f.name))).map((f) => shortMeaning(f.meaning)).filter(Boolean));
      const others = operations.filter((o) => o !== op && o.fields?.some((f) => kinds.has(shortMeaning(f.meaning)))).map((o) => o.id + ' ' + o.label);
      return unsure(label + '的「' + x.field.slice(0, 40) + '」只有不到两个对象有数据，比不出是哪一个' + (others.length ? '。也有这种对象的查询：' + others.slice(0, 10).join('、') : ''));
    }
  }
  // 只有明确返回了空值才算缺；返回里找不到这个路径可能只是写法不同，不下结论
  const found = own.map((r) => (r.value === undefined ? undefined : names.flatMap((n) => valuesAt(r.value, n.split('.')))));
  if (found.every((v) => v?.length && v.every((y) => y === null))) return unsure('「' + op.label + '」的「' + x.field.slice(0, 40) + '」全是空值');
}
