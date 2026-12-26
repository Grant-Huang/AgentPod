/**
 * 看板参数（emit_report_ui 的 components）写坏了没有。
 *
 * 为什么需要：模型偶尔把 JSON 的标点写进键名，例如 `"xKey\": "`、`"items': []}, {"`，内容随之错位。
 * 归一化会用默认值把缺的补上，结果是一张看似正常、其实画错的图（例如按订单号画、标题是默认文字）。
 * 核对结构和查询列名，业务含义仍由数据源提供。
 */
import { resolveA2UIChartSpec } from '../src/shared/a2uiCharts.ts';

type Raw = Record<string, unknown>;

/**
 * 写坏后给模型的下一步。不让它用同一个工具重试：实测 qwen3.8-27b（Groq）的长参数反复写坏或被截断，
 * 而同样的内容写在正文代码块里是完整的。
 */
export const BOARD_IN_TEXT = [
  '不要再调用 emit_report_ui。先用一两句话回答，再在正文里写一个 ```composite 代码块作为看板，保留异常、限制和明确索取的明细，格式：',
  '{"title":"…","children":[{"kind":"chart","chartType":"bar","title":"…","xKey":"region","data":[{"region":"华东","数量":3}]},{"kind":"table","columns":["region"],"rows":[{"region":"华东"}]},{"kind":"figure","figure":{…与 ```diagram 相同…}}]}',
  '要讲流程、步骤时才加 figure。数字只用已查到的结果，没查到的写明“未查到”。',
].join('\n');

/** 正常的键名里不会出现的 JSON 标点。圆括号不算，避免误伤“金额(元)”这类写法 */
const BROKEN_KEY = /["'`{}[\]\\,，\n]/;

/** 图型名或预设名（含别名）；resolveA2UIChartSpec 认不出时一律退回 bar，所以要排除 */
const isChartName = (name: unknown) => {
  if (typeof name !== 'string') return false;
  const spec = resolveA2UIChartSpec({ chartType: name });
  return spec.preset !== undefined || spec.chartType !== 'bar' || name.trim().toLowerCase() === 'bar';
};

/**
 * 模型常见的小笔误：
 *  - 键名写成 "title : " 或 "xKey:"：去掉末尾的冒号和空格，否则标题、横轴会丢。已有正确键名时不覆盖
 *  - 图型写进了 kind，例如 {"kind":"horizontal_bar"}：当作图表
 *  - 漏写 kind，但有 figure 内容：当作图示
 */
export function cleanComponentKeys(raw: Raw): Raw {
  const item: Raw = {};
  for (const [key, value] of Object.entries(raw)) {
    const name = key.replace(/[\s:：]+$/, '');
    if (name && (name === key || !(name in raw))) item[name] = value;
  }
  if (isChartName(item.kind)) {
    item.chartType ??= item.kind;
    item.kind = 'chart';
  }
  if (!item.kind && isChartName(item.chartType)) item.kind = 'chart';
  if (!item.kind && isObject(item.figure)) item.kind = 'figure';
  return item;
}

const isObject = (v: unknown): v is Raw => Boolean(v && typeof v === 'object' && !Array.isArray(v));

/**
 * 取出组合面板的子组件：children 或 childrenJson，数组和 JSON 文本都接受；解析不了返回 undefined。
 * 数组里单独冒出的 `kind": "figure` 是键值写散了，内容在相邻的对象里，去掉即可。
 */
export function readChildren(item: Raw): unknown[] | undefined {
  let list: unknown = item.children ?? item.childrenJson;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      return undefined;
    }
  }
  return Array.isArray(list) ? list.filter((c) => !(typeof c === 'string' && /^\s*kind\\?"?\s*:/.test(c))) : undefined;
}

/** 键名混进了标点，或去掉冒号空格后什么都不剩 */
const brokenKeys = (raw: Raw) => Object.keys(raw).filter((k) => BROKEN_KEY.test(k) || !k.replace(/[\s:：]+$/, ''));

/**
 * 找出写坏的组件，返回给模型看的原因；没有问题时返回空数组。
 * 图表自带数据，或横轴对得上最近一次查询的列时，仍能画对，不算写坏。
 * 数据行（data / rows）的键是用户的列名，什么字符都可能有，不检查。
 */
export function findBrokenComponents(components: unknown[], sqlColumns: string[], at = 'components'): string[] {
  return components.flatMap((raw, i) => {
    const where = `${at}[${i}]`;
    if (!isObject(raw)) return [`${where} 不是对象`];
    const item = cleanComponentKeys(raw);
    const bad = brokenKeys(raw);
    const listKeys = item.kind === 'chart' ? ['series'] : ['items'];
    for (const key of listKeys) {
      if (Array.isArray(item[key])) bad.push(...item[key].filter(isObject).flatMap(brokenKeys));
    }
    const drawable =
      item.kind === 'chart' &&
      (Array.isArray(item.data) || Array.isArray(item.dataJson) || typeof item.dataJson === 'string' || sqlColumns.includes(String(item.xKey)));
    const reasons = bad.length > 0 && !drawable
      ? [`${where} 的键名混入了 JSON 标点：${bad.slice(0, 3).map((k) => JSON.stringify(k.slice(0, 30))).join('、')}`]
      : [];

    // 未自带数据时图表沿用最后一次查询。避免把样例列名画成整列缺失。
    if (item.kind === 'chart' && sqlColumns.length && !item.data && !item.dataJson) {
      const series = Array.isArray(item.series) ? item.series.filter(isObject) : [];
      const keys = [item.xKey, ...series.map(s => s.dataKey)];
      if (keys.some(k => typeof k === 'string' && k && !sqlColumns.includes(k))) {
        reasons.push(`${where} 的图表字段不在查询结果中，请从 ${sqlColumns.slice(0, 12).join('、')} 选择`);
      }
    }
    const children = readChildren(item);
    if (!children && typeof item.childrenJson === 'string') reasons.push(`${where} 的 childrenJson 不是合法 JSON`);
    return children ? [...reasons, ...findBrokenComponents(children, sqlColumns, `${where}.children`)] : reasons;
  });
}
