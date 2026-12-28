import type { BusinessTile, DraftItem } from './componentDraft.ts';
export type Columns = 4 | 8 | 12;
export type Tile = { id: string; x: number; y: number; w: number; h: number; fixed: boolean };
export const widthOf = (pixels: number): Columns => (pixels >= 1100 ? 12 : pixels >= 700 ? 8 : 4);
export type LayoutSpec = {
  id: string;
  group: string;
  priority: number;
  min: number;
  width: number;
  height: number;
};
export const pageTile='desktop-page';
export function compositionSpecs(items: DraftItem[], blocks?: BusinessTile[]): LayoutSpec[] {
  if (blocks?.length)
    return [
      ...blocks.map((b, i) => ({
        id: b.id,
        group: '',
        priority: -20 + i,
        min: 4,
        width: b.detail ? 8 : 4,
        height: b.detail ? 4 : 2,
      })),
      ...specs(items),
    ];
  return [{ id: pageTile, group: '', priority: -1, min: 4, width: 12, height: 6 }, ...specs(items)];
}
export function specs(items: DraftItem[]): LayoutSpec[] {
  return items.map((item) => {
    const kind = item.snapshot?.kind??item.kind;
    const detail = kind === 'table' || kind === 'scenario' || kind === 'composite';
    const metric = kind === 'metric_grid';
    return {
      id: item.id,
      group: item.object || item.source,
      priority: metric ? 0 : detail ? 2 : 1,
      min: detail ? 8 : 4,
      width: detail ? 12 : kind === 'chart' ? 8 : 4,
      height: detail ? 4 : kind === 'chart' ? 3 : 2,
    };
  });
}

export function arrange(
  input: LayoutSpec[],
  columns: Columns,
  previous: Tile[] = [],
  reset = false,
  manual = false,
): Tile[] {
  const byId = new Map(input.map((i) => [i.id, i]));
  if (byId.size !== input.length || new Set(previous.map((t) => t.id)).size !== previous.length)
    throw Error('组件编号重复');
  const result: Tile[] = [];
  const occupied = new Set<number>();
  function reserve(t: Tile) {
    if (
      ![t.x, t.y, t.w, t.h].every(Number.isInteger) ||
      t.x < 0 ||
      t.y < 0 ||
      t.y > 1000 ||
      t.w < Math.min(columns, byId.get(t.id)!.min) ||
      t.x + t.w > columns ||
      t.h < 1 ||
      t.h > 12
    )
      throw Error('尺寸或固定位置超出网格');
    const cells: number[] = [];
    for (let y = t.y; y < t.y + t.h; y++)
      for (let x = t.x; x < t.x + t.w; x++) {
        const k = y * columns + x;
        if (occupied.has(k)) return false;
        cells.push(k);
      }
    for (const k of cells) occupied.add(k);
    result.push({ ...t });
    return true;
  }
  const existing = previous.filter((t) => byId.has(t.id));
  for (const t of existing.filter((t) => t.fixed)) if (!reserve(t)) throw Error('固定位置冲突，请先解除固定');
  if (!reset)
    for (const t of existing.filter((t) => !t.fixed))
      if (!reserve(t)) throw Error('已有组件重叠，请重新排列');
  const placed = new Set(result.map((t) => t.id));
  const remaining = input.filter((i) => !placed.has(i.id));
  if (!manual && (!previous.length || reset))
    remaining.sort((a, b) => a.priority - b.priority || a.group.localeCompare(b.group, 'zh'));
  for (const i of remaining) {
    const w = input.length === 1 && !manual ? columns : Math.min(columns, Math.max(i.min, i.width));
    if (!Number.isInteger(w) || w < 1) throw Error('无效宽度');
    outer: for (let y = 0; ; y++)
      for (let x = 0; x <= columns - w; x++) {
        if (reserve({ id: i.id, x, y, w, h: i.height, fixed: false })) break outer;
      }
  }
  return result.sort((a, b) => a.y - b.y || a.x - b.x);
}
