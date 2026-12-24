/**
 * 看板参数（emit_report_ui 的 components）写坏了没有。
 *
 * 为什么需要：模型偶尔把 JSON 的标点写进键名，例如 `"xKey\": "`、`"items': []}, {"`，内容随之错位。
 * 归一化会用默认值把缺的补上，结果是一张看似正常、其实画错的图（例如按订单号画、标题是默认文字）。
 * 这里只认“写坏的痕迹”，不判断内容对不对。
 */

type Raw = Record<string, unknown>;

/** 正常的键名里不会出现的 JSON 标点。圆括号不算，避免误伤“金额(元)”这类写法 */
const BROKEN_KEY = /["'`{}[\]\\,，\n]/;

/** 模型偶尔把键名写成 "title : " 或 "xKey:"：去掉末尾的冒号和空格，否则标题、横轴会丢。已有正确键名时不覆盖 */
export function cleanComponentKeys(raw: Raw): Raw {
  const item: Raw = {};
  for (const [key, value] of Object.entries(raw)) {
    const name = key.replace(/[\s:：]+$/, '');
    if (name && (name === key || !(name in raw))) item[name] = value;
  }
  return item;
}

const isObject = (v: unknown): v is Raw => Boolean(v && typeof v === 'object' && !Array.isArray(v));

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

    let children = item.children;
    if (!Array.isArray(children) && typeof item.childrenJson === 'string') {
      try {
        children = JSON.parse(item.childrenJson);
      } catch {
        reasons.push(`${where} 的 childrenJson 不是合法 JSON`);
      }
    }
    return Array.isArray(children) ? [...reasons, ...findBrokenComponents(children, sqlColumns, `${where}.children`)] : reasons;
  });
}
