/**
 * 图表数据的写法转换：把“标签一列、数值一列”改成图表组件要的逐行数组。
 *
 * 约定的格式是 `[{ "地区": "华东", "退货": 3 }]`，但模型常按别的图表库的习惯写成
 * `{ labels: [...], values: [...] }` 或 `{ labels, series: [{ name, values }] }`。
 * 对不上长度的不猜，原样返回，由调用方提示画不出来。
 * 前后端共用，不能引用 Node 内置模块。
 */
type Raw = Record<string, unknown>;

const isObject = (v: unknown): v is Raw => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const X_KEY = 'label';

/** 一个系列的数值；元素也可以写成 { label, value } */
function readSeries(raw: unknown, fallbackName: string): { name: string; values: unknown[]; labels?: string[] } | null {
  if (!isObject(raw)) return null;
  const list = [raw.values, raw.data].find(Array.isArray) as unknown[] | undefined;
  if (!list || list.length === 0) return null;
  const name = [raw.name, raw.label].find((n) => typeof n === 'string' && n.trim()) as string | undefined;
  const paired = list.every((v) => isObject(v) && 'label' in v && 'value' in v);
  return {
    name: name ?? fallbackName,
    values: paired ? list.map((v) => (v as Raw).value) : list,
    labels: paired ? list.map((v) => String((v as Raw).label)) : undefined,
  };
}

/** 认得出按列写的数据就转成逐行数组，并让横轴和系列重新对应；否则原样返回 */
export function columnsToRows(chart: Raw): Raw {
  // 图表内容整个包在 chart 字段里：先展开
  if (isObject(chart.chart)) {
    const { chart: inner, ...outer } = chart;
    return columnsToRows({ ...outer, ...(inner as Raw) });
  }
  if (Array.isArray(chart.data) || Array.isArray(chart.dataJson)) return chart;
  let source: unknown = isObject(chart.data) ? chart.data : chart;
  for (const text of [chart.data, chart.dataJson]) {
    if (typeof text !== 'string') continue;
    try {
      source = JSON.parse(text);
    } catch {
      return chart;
    }
  }
  if (!isObject(source)) return chart;

  const valueName = [chart.yLabel, chart.yKey].find((n) => typeof n === 'string' && n.trim()) as string | undefined;
  const list = [source.series, source.datasets].find(Array.isArray) as unknown[] | undefined;
  const series = (Array.isArray(source.values) ? [{ name: valueName, values: source.values }] : list ?? [])
    .map((s, i) => readSeries(s, valueName && i === 0 ? valueName : `数值${i ? i + 1 : ''}`));
  const labels = ([source.labels, source.categories].find(Array.isArray) as unknown[] | undefined)?.map(String) ?? series[0]?.labels;
  if (!labels?.length || series.length === 0) return chart;
  if (series.some((s) => !s || s.values.length !== labels.length || (s.labels && s.labels.some((l, i) => l !== labels[i])))) return chart;

  const names = series.map((s) => (s!.name === X_KEY ? '数值' : s!.name));
  if (new Set(names).size !== names.length) return chart;
  return {
    ...chart,
    dataJson: undefined,
    data: labels.map((label, i) => ({ [X_KEY]: label, ...Object.fromEntries(series.map((s, k) => [names[k], s!.values[i]])) })),
    xKey: X_KEY,
    series: names.map((name) => ({ dataKey: name, name })),
  };
}

/** 表格的行写成数组时（[["华东", 3]]），按列名对应成对象；对象行原样保留 */
export function rowsToObjects(rows: unknown, columns: unknown): unknown {
  if (!Array.isArray(rows) || !Array.isArray(columns)) return rows;
  return rows.map((row) => (Array.isArray(row) ? Object.fromEntries(columns.map((c, i) => [String(c), row[i] ?? null])) : row));
}
