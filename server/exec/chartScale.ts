/**
 * 手绘 SVG 条形图的比例核对。
 * 只认两种能确定读法的横向条形：同一行首尾相接的分段条，以及左端对齐、每行一项的条形。
 * 只判断大小次序是否画反，不要求严格成比例；坐标读不准（transform、百分比、嵌套 svg）时一律不判断。
 */
export interface ChartIssues {
  /** 数值更大的项画得更短，读者会得到相反的结论 */
  reversed: string[];
  /** 带标签的条超出画布，数据会被裁掉 */
  clipped: string[];
}

interface Bar { label: string; value: number; x: number; y: number; w: number; h: number }

// 差距小于 2% 视为画得一样长，避免取整误差
const TOLERANCE = 0.02;

const attr = (tag: string, name: string) => {
  const raw = new RegExp('\\s' + name + '\\s*=\\s*["\']([^"\']*)["\']').exec(tag)?.[1].trim();
  return raw === undefined ? undefined : /^-?\d+(?:\.\d+)?(?:px)?$/.test(raw) ? parseFloat(raw) : NaN;
};

function barsOf(svg: string, parts: [string, number][]): Bar[][] {
  const rects = [...svg.matchAll(/<rect\b[^>]*>/g)].map(([tag]) =>
    ({ x: attr(tag, 'x') ?? 0, y: attr(tag, 'y') ?? 0, w: attr(tag, 'width') ?? NaN, h: attr(tag, 'height') ?? NaN }))
    .filter(r => [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.w > 0 && r.h > 0);
  const texts = [...svg.matchAll(/(<text\b[^>]*>)([\s\S]*?)<\/text>/g)]
    .map(([, tag, body]) => ({ x: attr(tag, 'x') ?? NaN, y: attr(tag, 'y') ?? NaN, body: body.replace(/<[^>]*>/g, '').replace(/\s/g, '') }))
    .filter(t => Number.isFinite(t.x) && Number.isFinite(t.y));
  // 一段文字只点到一个分项时才算它的标签；“故障 > 换型 + 待料”这类说明不算
  const labelled = (match: (t: { x: number; y: number }) => boolean) => {
    const hit = new Set(texts.filter(match).flatMap(t => {
      const named = parts.filter(([label]) => t.body.includes(label));
      return named.length === 1 ? named : [];
    }));
    return hit.size === 1 ? [...hit][0] : undefined;
  };
  const rows = new Map<string, typeof rects>();
  for (const r of rects) rows.set(r.y + '/' + r.h, [...(rows.get(r.y + '/' + r.h) ?? []), r]);
  const stacks: Bar[][] = [];
  const aligned = new Map<number, Bar[]>();
  for (const row of rows.values()) {
    const sorted = [...row].sort((a, b) => a.x - b.x);
    const inBand = (t: { y: number }) => t.y >= sorted[0].y && t.y <= sorted[0].y + sorted[0].h;
    if (sorted.length > 1 && sorted.every((r, i) => !i || r.x >= sorted[i - 1].x + sorted[i - 1].w - 0.5)) {
      // 分段条：标签必须落在自己那一段里
      stacks.push(sorted.flatMap(r => {
        const part = labelled(t => inBand(t) && t.x >= r.x && t.x <= r.x + r.w);
        return part ? [{ label: part[0], value: part[1], ...r }] : [];
      }));
    } else if (sorted.length <= 2 && sorted.every(r => r.x === sorted[0].x)) {
      // 单行条形：同起点的较宽矩形是底槽，较窄的才是数据
      const part = labelled(inBand);
      if (part) aligned.set(sorted[0].x, [...(aligned.get(sorted[0].x) ?? []),
        { label: part[0], value: part[1], ...sorted.reduce((a, b) => (b.w < a.w ? b : a)) }]);
    }
  }
  return [...stacks, ...aligned.values()];
}

export function checkChartScale(content: string, parts: [string, number][]): ChartIssues {
  const reversed = new Set<string>(), clipped = new Set<string>();
  for (const [svg] of content.matchAll(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi)) {
    if (/\stransform\s*=/.test(svg) || /<svg\b/i.test(svg.slice(4))) continue;
    const box = /\sviewBox\s*=\s*["']([^"']+)["']/i.exec(svg)?.[1].trim().split(/[\s,]+/).map(Number);
    const canvas = box?.length === 4 && box.every(Number.isFinite) && !/overflow\s*[:=]\s*["']?visible/.test(svg) ? box : undefined;
    for (const bars of barsOf(svg, parts)) {
      for (const a of bars) {
        for (const b of bars)
          if (a.value > b.value && a.w < b.w * (1 - TOLERANCE)) reversed.add(`${a.label}（${a.value}）画得比${b.label}（${b.value}）短`);
        if (canvas && (a.x < canvas[0] - a.w * TOLERANCE || a.x + a.w > canvas[0] + canvas[2] + a.w * TOLERANCE)) clipped.add(a.label);
      }
    }
  }
  return { reversed: [...reversed], clipped: [...clipped] };
}
