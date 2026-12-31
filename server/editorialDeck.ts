import { PPTX_ITEM_LIMITS, PPTX_STEP_LIMIT } from './pptxLimits.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import PptxGenJS from 'pptxgenjs';
import { editorialImage, installSvgFallbacks, type EditorialImage } from './editorialImages.ts';
import type { PptxRequest } from './pptxRequest.ts';

const THEMES = {
  classic: { accent: '1F4A3C', highlight: 'CE9455', pale: 'E8EEEA' },
  epichust: { accent: '1B2350', highlight: '109040', pale: 'F1F3F8' },
  navy: { accent: '0E3A5C', highlight: '0284C7', pale: 'ECF4F8' },
  violet: { accent: '46246E', highlight: 'D97706', pale: 'F2EDF7' },
  carbon: { accent: '23282E', highlight: 'E8590C', pale: 'EFF0F2' },
  teal: { accent: '0F5148', highlight: 'B4831F', pale: 'E8F3F1' },
} as const;
type Palette = { accent: string; highlight: string; pale: string };
type Slide = PptxGenJS.Slide;
type Box = { x: number; y: number; w: number; h: number };

interface Item {
  label: string;
  value: string;
  detail: string;
  tag: string;
  group: string;
}
const ZONE_TYPES = ['cards', 'flow', 'stats', 'banner', 'logo_wall'] as const;
type ZoneType = (typeof ZONE_TYPES)[number];
interface ZoneItem extends Item {
  images: EditorialImage[];
}
interface Zone {
  kind: ZoneType;
  weight: number;
  title: string;
  detail: string;
  accent: boolean;
  columns: number;
  items: ZoneItem[];
}
interface ZoneRow {
  weight: number;
  zones: Zone[];
}
interface Visual {
  label: string;
  detail: string;
  image?: EditorialImage;
  replaceable: boolean;
  steps: string[];
}
export interface EditorialSlideInput {
  title: string;
  subtitle?: string;
  bullets?: string[];
  notes?: string;
  table?: { headers: string[]; rows: string[][] };
}

const W = 13.333;
const LEFT = 0.9;
const WIDTH = W - 2 * LEFT;
const SANS = 'Microsoft YaHei';
const SERIF = 'SimSun';
const INK = '1A1A1A';
const MUTED = '6B716D';
const LINE = 'C9C8C3';
const WHITE = 'FFFFFF';
const BODY: Box = { x: LEFT, y: 2.05, w: WIDTH, h: 4.37 };
const PICTURE_PLACEHOLDER = {
  ratio: 16 / 9,
  data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkCAIAAAC2bqvFAAABKElEQVR42tWZMQ6DMAxFTfWPAcrAKbp06ME7dOkpGKKytVKv0CFV1CKgwbGDw4AAgf0eMUmA5vl6UM0LiOhyu1ZKfz6eELZc5/rW1UU/jJ6IDmGnb90w+nCoCvRh9P7uPyUUHaKW2db4xpsKGNdYQsLs2aY01jGwcuXuGimp8TfKLhrp6ZAYsZjG1hTYFD1qKDkwIoORJgwask3BDghePsGKygyCnNyZGiL+yG99hoZgBUKqiBM1xB8eyHYjKxpKXbCwwKyG6uihIlBm0FAXqLgFJsSq0xCooheYTaEAuqoGiqEraaAwurgGdkEX1ACPXrwzYQ8a2OvGS71pwAg6u6JgB52nAWvoWzVgEz1dA5bRUzRgH31J40cgfq0O6yoW1zkiamr/xfQGs5vgL9G8azoAAAAASUVORK5CYII=',
};
const LAYOUTS = [
  'cover', 'section', 'viewpoint', 'data_columns', 'number_grid', 'flow', 'formula', 'compare',
  'timeline', 'stats', 'table', 'image_hero', 'image_two_up', 'image_triptych',
  'compare_visual', 'group_cards', 'transform_columns', 'brand_cover', 'brand_composite', 'brand_closing',
] as const;
type Layout = (typeof LAYOUTS)[number] | 'content';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(textOf).filter(Boolean) : [];
}

function itemOf(raw: unknown): Item {
  const item = record(raw);
  return { label: textOf(item.label) || textOf(raw), value: textOf(item.value), detail: textOf(item.detail), tag: textOf(item.tag), group: textOf(item.group) };
}

function zoneWeight(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(6, Math.max(0.5, value)) : 1;
}

function zoneRows(value: unknown, pageIndex: number): ZoneRow[] {
  if (!Array.isArray(value) || !value.length || value.length > 5) {
    throw new Error(`第 ${pageIndex + 1} 页的 brand_composite 需要 1–5 个 zoneRows`);
  }
  return value.map(rawRow => {
    const row = record(rawRow);
    if (!Array.isArray(row.zones) || !row.zones.length || row.zones.length > 3) {
      throw new Error(`第 ${pageIndex + 1} 页每行需要 1–3 个 zones`);
    }
    const zones = row.zones.map((rawZone): Zone => {
      const zone = record(rawZone);
      const kind = ZONE_TYPES.find(type => type === zone.kind);
      if (!kind) throw new Error(`第 ${pageIndex + 1} 页含未识别的区块类型`);
      const items = Array.isArray(zone.items) ? zone.items : [];
      const limits = { cards: 6, flow: 5, stats: 6, banner: 0, logo_wall: 10 };
      if (items.length > limits[kind]) throw new Error(`第 ${pageIndex + 1} 页的 ${kind} 区块最多容纳 ${limits[kind]} 项`);
      if (zone.items !== undefined && !Array.isArray(zone.items)) throw new Error(`第 ${pageIndex + 1} 页 ${kind}.items 必须是数组`);
      if (kind === 'banner' ? !textOf(zone.title) && !textOf(zone.detail) : !items.length) {
        throw new Error(`第 ${pageIndex + 1} 页的 ${kind} 区块缺少内容`);
      }
      const usable: string[] = {
        cards: ['label', 'value', 'detail', 'tag'],
        flow: ['label', 'value', 'detail'],
        stats: ['label', 'value'],
        banner: [],
        logo_wall: ['label', 'detail', 'images'],
      }[kind];
      for (const raw of items) {
        const item = record(raw);
        const unused = Object.keys(item).find(key => !usable.includes(key) &&
          (textOf(item[key]) || (Array.isArray(item[key]) && item[key].length)));
        if (unused) throw new Error(`第 ${pageIndex + 1} 页 ${kind}.items.${unused} 不会显示，请换用支持该字段的区块`);
        if (!itemOf(raw).label) throw new Error(`第 ${pageIndex + 1} 页 ${kind}.items 每项需要 label`);
        if (kind === 'stats' && !/\d/.test(textOf(item.value))) {
          throw new Error(`第 ${pageIndex + 1} 页 stats.value 缺少数字，请填写原始数值和单位`);
        }
      }
      return {
        kind, weight: zoneWeight(zone.weight), title: textOf(zone.title), detail: textOf(zone.detail),
        accent: zone.tone === 'highlight',
        columns: Number.isInteger(zone.columns) && typeof zone.columns === 'number' ? Math.max(1, Math.min(6, zone.columns)) : 0,
        items: items.map(raw => ({
          ...itemOf(raw),
          images: kind === 'logo_wall' && Array.isArray(record(raw).images)
            ? (record(raw).images as unknown[]).slice(0, 5).flatMap(data => editorialImage(data) ?? [])
            : [],
        })),
      };
    });
    return { weight: zoneWeight(row.weight), zones };
  });
}

function normalize(value: unknown, title: string, index: number) {
  const input = record(value);
  const table = record(input.table);
  const headers = Array.isArray(table.headers) ? table.headers.map(textOf) : [];
  const rows = Array.isArray(table.rows) ? table.rows.filter(Array.isArray).map(row => row.map(textOf)) : [];
  const bullets = strings(input.bullets);
  const items = (Array.isArray(input.items) ? input.items : []).map(itemOf);
  if (items.some(item => !item.label && !item.value && !item.detail)) {
    throw new Error(`第 ${index + 1} 页有空白项目，请提供 label、value 或 detail`);
  }
  const visuals: Visual[] = (Array.isArray(input.visuals) ? input.visuals : []).map(raw => {
    const visual = record(raw);
    return { label: textOf(visual.label), detail: textOf(visual.detail), image: editorialImage(visual.imageData, visual.svg),
      replaceable: visual.placeholder === 'picture', steps: strings(visual.steps) };
  });
  const requested = textOf(input.layout);
  if (requested && !LAYOUTS.some(layout => layout === requested) && requested !== 'content') {
    throw new Error(`第 ${index + 1} 页包含未知的 layout：${requested}`);
  }
  if (input.zoneRows !== undefined && requested !== 'brand_composite') {
    throw new Error(`第 ${index + 1} 页的 zoneRows 只能用于 brand_composite`);
  }
  let statement = textOf(input.statement);
  let subtitle = textOf(input.subtitle);
  let heading = textOf(input.title);
  if (!heading || /^第\s*\d+\s*页$/.test(heading)) {
    heading = statement || subtitle || (!index ? title : '');
    if (!heading) throw new Error(`第 ${index + 1} 页缺少 title，请提供能说明本页内容的标题`);
    if (heading === statement) statement = '';
    if (heading === subtitle) subtitle = '';
  }
  // 有项目时不能落到不绘制 items 的封面。混合正文保留表格和要点。
  let layout: Layout = LAYOUTS.find(name => name === requested) ?? 'content';
  if (!requested) {
    if (items.length) layout = 'number_grid';
    else if (headers.length) layout = bullets.length || statement ? 'content' : 'table';
    else if (statement) layout = 'viewpoint';
    else if (!index && !bullets.length) layout = 'cover';
  }
  if (layout === 'timeline' && !items.length) items.push(...bullets.splice(0).map(itemOf));
  if (['number_grid', 'stats', 'data_columns', 'transform_columns', 'compare', 'timeline'].includes(layout)) {
    if (statement && !subtitle) {
      subtitle = statement;
      statement = '';
    }
    if (bullets.length || headers.length || statement) layout = 'content';
  }
  if (layout === 'content' || layout === 'viewpoint' || layout === 'image_hero') {
    if (layout === 'content' && statement) {
      bullets.unshift(statement);
      statement = '';
    }
    for (const item of items) bullets.push([item.group, item.label, item.value, item.detail, item.tag].filter(Boolean).join(' · '));
    items.length = 0;
  }
  return {
    layout, title: heading,
    subtitle, highlight: strings(input.highlight), quote: textOf(input.quote),
    notes: textOf(input.notes), tags: strings(input.tags), statement,
    eyebrow: textOf(input.eyebrow),
    zoneRows: layout === 'brand_composite' ? zoneRows(input.zoneRows, index) : [],
    bullets, items, visuals, headers, rows,
  };
}
type Page = ReturnType<typeof normalize>;

function text(slide: Slide, value: string | PptxGenJS.TextProps[], box: Box, options: PptxGenJS.TextPropsOptions = {}) {
  if (!value.length) return;
  slide.addText(value, { ...box, fontFace: SANS, fontSize: 14, color: INK, margin: 0, valign: 'middle', fit: 'shrink', ...options });
}

function mark(slide: Slide, value: string, box: Box, color: string, options: PptxGenJS.TextPropsOptions = {}) {
  const runs = value.split(/([+-]?\d+(?:\.\d+)?(?:%|％)?)/g);
  text(slide, runs.map((part, i) => ({ text: part, options: i % 2 ? { color, bold: true } : {} })), box, options);
}

function rule(slide: Slide, x1: number, y1: number, x2: number, y2: number, dashed = false) {
  slide.addShape('line', { x: x1, y: y1, w: x2 - x1, h: y2 - y1, line: { color: LINE, width: 0.75, dashType: dashed ? 'sysDash' : 'solid' } });
}

function rect(slide: Slide, box: Box, fill: string, border?: string, dashed = false) {
  slide.addShape('rect', { ...box, fill: { color: fill }, line: { color: border ?? fill, transparency: border ? 0 : 100, dashType: dashed ? 'sysDash' : 'solid' } });
}

function columns(box: Box, count: number, gap = 0.27): Box[] {
  const w = (box.w - (count - 1) * gap) / count;
  return Array.from({ length: count }, (_, i) => ({ ...box, x: box.x + i * (w + gap), w }));
}

function rows(box: Box, count: number, gap = 0.14): Box[] {
  const h = (box.h - (count - 1) * gap) / count;
  return Array.from({ length: count }, (_, i) => ({ ...box, y: box.y + i * (h + gap), h }));
}

function image(slide: Slide, visual: NonNullable<Visual['image']>, box: Box, label: string) {
  const w = Math.min(box.w, box.h * visual.ratio);
  const h = w / visual.ratio;
  slide.addImage({ data: visual.data, x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h, altText: label });
}

function titleRuns(page: Page, theme: Palette): PptxGenJS.TextProps[] {
  let runs: PptxGenJS.TextProps[] = [{ text: page.title }];
  for (const word of page.highlight.slice(0, 2)) {
    runs = runs.flatMap(run => run.options?.color ? [run] : (run.text ?? '').split(word).flatMap((part, index) =>
      index ? [{ text: word, options: { color: theme.highlight } }, { text: part }] : [{ text: part }]));
  }
  return runs.filter(run => run.text);
}

function chips(slide: Slide, tags: string[], theme: Palette, box: Box) {
  let x = box.x;
  for (const tag of tags) {
    const w = Math.max(0.62, Math.min(2.4, [...tag].length * 0.153 + 0.28));
    if (x + w > box.x + box.w) break;
    slide.addShape('roundRect', { x, y: box.y, w, h: box.h, rectRadius: 0.14, fill: { color: WHITE }, line: { color: theme.accent, width: 0.8 } });
    text(slide, tag, { x: x + 0.04, y: box.y, w: w - 0.08, h: box.h }, { color: theme.accent, fontSize: 11, align: 'center' });
    x += w + 0.13;
  }
}

/** 文字换行后大约要多高（英寸）；全角字按一个字宽算，其余按 0.55 个。宁可高估，低估就会压到下一条 */
function heightOf(value: string, width: number, size: number) {
  const em = size / 72;
  const units = (s: string) => [...s].reduce((n, c) => n + (c > '\u2e7f' || /[“”‘’…—]/.test(c) ? 1 : 0.55), 0);
  return value.split('\n').reduce((n, s) => n + Math.max(1, Math.ceil((units(s) * em * 1.03) / width)), 0) * em * 1.25;
}

function list(slide: Slide, values: string[], box: Box, theme: Palette) {
  if (!values.length) return;
  const lanes = values.length > 7 && box.w >= 8 ? columns(box, 2, 0.45) : [box];
  const perLane = Math.ceil(values.length / lanes.length);
  lanes.forEach((lane, n) => {
    const entries = values.slice(n * perLane, (n + 1) * perLane);
    const step = Math.min(0.73, lane.h / entries.length);
    // 有放不进固定行高的长文字时，按实际行数分配；整列还放不下就逐级缩小字号
    const width = lane.w - 0.2;
    let size = 16, heights = entries.map(() => step);
    if (entries.some((v) => heightOf(v, width, size) > step - 0.05)) {
      const need = () => entries.map((v) => heightOf(v, width, size) + 0.12);
      const total = () => heights.reduce((a, b) => a + b, 0);
      for (heights = need(); total() > lane.h && size > 10; heights = need()) size--;
      const scale = Math.min(1, lane.h / total());
      heights = heights.map((h) => h * scale);
    }
    entries.forEach((value, i) => {
      const y = lane.y + heights.slice(0, i).reduce((a, b) => a + b, 0);
      rect(slide, { x: lane.x, y: y + 0.14, w: 0.07, h: 0.07 }, theme.accent);
      mark(slide, value, { x: lane.x + 0.2, y, w: width, h: heights[i] - 0.05 }, theme.highlight, { valign: 'top', fontSize: size });
    });
  });
}

function table(slide: Slide, page: Page, box: Box, theme: Palette) {
  if (!page.headers.length) {
    list(slide, page.bullets, box, theme);
    return;
  }
  slide.addTable([
    page.headers.map(label => ({ text: label, options: { bold: true, color: WHITE, fill: { color: theme.accent } } })),
    ...page.rows.map((row, i) => page.headers.map((_label, col) => ({
      text: row[col] ?? '',
      options: { color: /^[-+]?\d/.test(row[col] ?? '') ? theme.highlight : INK, fill: { color: i % 2 ? theme.pale : WHITE } },
    }))),
  ], {
    ...box, fontFace: SANS, fontSize: 12, margin: 4, autoPage: false, border: { type: 'none' },
    rowH: Math.min(0.56, box.h / (page.rows.length + 1)),
  });
}

function cards(slide: Slide, items: Item[], boxes: Box[], theme: Palette) {
  boxes.forEach((box, i) => {
    const item = items[i];
    rect(slide, box, theme.pale);
    rect(slide, { x: box.x, y: box.y, w: 0.065, h: box.h }, theme.accent);
    const x = box.x + 0.18;
    const w = box.w - 0.36;
    const base = box.h > 2 ? 0.37 : 0.13;
    text(slide, item.label, { x, y: box.y + base, w, h: 0.36 }, { bold: true, color: theme.accent });
    let y = box.y + base + 0.41;
    if (item.value) {
      text(slide, item.value, { x, y, w, h: Math.min(0.72, box.h * 0.25) }, { bold: true, fontSize: box.h > 2 ? 27 : 15, color: theme.highlight });
      y += Math.min(0.72, box.h * 0.25);
    }
    const tagHeight = item.tag && box.h >= 1.3 ? 0.3 : 0;
    if (y < box.y + box.h - tagHeight - 0.11) {
      text(slide, item.detail, { x, y, w, h: box.y + box.h - y - tagHeight - 0.08 }, { fontSize: 12, valign: 'top' });
    }
    if (tagHeight) chips(slide, [item.tag], theme, { x, y: box.y + box.h - 0.34, w, h: 0.24 });
  });
}

function flow(slide: Slide, values: string[], box: Box, theme: Palette, formula = false) {
  const nodes = columns(box, values.length, 0.31);
  nodes.forEach((node, n) => {
    const fill = n === nodes.length - 1 ? theme.accent : theme.pale;
    rect(slide, node, fill);
    text(slide, values[n], { x: node.x + 0.06, y: node.y, w: node.w - 0.12, h: node.h },
      { fontSize: 15, bold: true, align: 'center', color: n === nodes.length - 1 ? WHITE : theme.accent });
    if (n) {
      const connector = formula ? (n === nodes.length - 1 ? '=' : '+') : '→';
      text(slide, connector, { x: node.x - 0.3, y: node.y, w: 0.28, h: node.h }, { color: theme.highlight, fontSize: 16, align: 'center' });
    }
  });
}

function figure(slide: Slide, visual: Visual, box: Box, theme: Palette, caption = true) {
  const label = visual.label || (visual.replaceable ? visual.detail : '');
  const inner = { ...box, h: box.h - (caption && label ? 0.38 : 0) };
  const picture = visual.image ?? (visual.replaceable ? PICTURE_PLACEHOLDER : undefined);
  if (picture) image(slide, picture, inner, label);
  else {
    rect(slide, inner, theme.pale, LINE, true);
    if (visual.steps.length > PPTX_STEP_LIMIT) {
      list(slide, visual.steps.map((step, i) => `${i + 1}. ${step}`),
        { x: inner.x + 0.16, y: inner.y + 0.16, w: inner.w - 0.32, h: inner.h - 0.32 }, theme);
    } else if (visual.steps.length) {
      flow(slide, visual.steps, { x: inner.x + 0.16, y: inner.y + inner.h / 2 - 0.44, w: inner.w - 0.32, h: 0.88 }, theme);
    } else {
      text(slide, visual.detail || '图片占位', { x: inner.x + 0.15, y: inner.y + 0.15, w: inner.w - 0.3, h: inner.h - 0.3 },
        { color: MUTED, align: 'center', fontSize: 12 });
    }
  }
  if (caption) text(slide, label, { x: box.x, y: inner.y + inner.h + 0.08, w: box.w, h: 0.26 }, { fontSize: 11, color: MUTED });
}

const DEFAULT_VISUAL: Visual = { label: '', detail: '', replaceable: false, steps: [] };

function body(slide: Slide, page: Page, theme: Palette) {
  const { items, bullets, visuals, layout } = page;
  switch (layout) {
    case 'viewpoint':
      text(slide, page.statement || page.subtitle, { ...BODY, y: 2.24, h: 1.25 }, { fontFace: SERIF, color: theme.accent, fontSize: 28 });
      chips(slide, page.tags, theme, { ...BODY, y: 3.68, h: 0.33 });
      list(slide, bullets, { ...BODY, y: 4.28, h: 2.1 }, theme);
      break;
    case 'table':
      table(slide, page, BODY, theme);
      break;
    case 'compare':
    case 'compare_visual': {
      const sides = columns(BODY, 2, 0.64);
      sides.forEach((box, i) => {
        const item = items[i];
        const visual = visuals[i] ?? { ...DEFAULT_VISUAL, detail: item?.detail || '' };
        const heading = item?.label || visual.label;
        rect(slide, { ...box, h: 0.5 }, i ? theme.accent : theme.pale);
        text(slide, heading, { ...box, x: box.x + 0.14, w: box.w - 0.28, h: 0.5 },
          { bold: true, color: i ? WHITE : theme.accent, fontFace: SERIF, fontSize: 17 });
        const content = { ...box, y: box.y + 0.68, h: box.h - 0.75 };
        if (layout === 'compare_visual') figure(slide, visual, content, theme, false);
        else list(slide, [item?.value, ...(item?.detail.split('\n') || [])].filter((v): v is string => Boolean(v)), content, theme);
      });
      rule(slide, W / 2, BODY.y + 0.06, W / 2, BODY.y + BODY.h, true);
      text(slide, '→', { x: W / 2 - 0.23, y: 3.6, w: 0.46, h: 0.5 },
        { align: 'center', bold: true, color: theme.highlight, fill: { color: WHITE }, fontSize: 20 });
      break;
    }
    case 'image_hero': {
      const main = { ...BODY, w: 7.25 };
      figure(slide, visuals[0] ?? DEFAULT_VISUAL, main, theme);
      const aside = { ...BODY, x: main.x + main.w + 0.4, w: BODY.w - main.w - 0.4 };
      text(slide, page.statement, { ...aside, h: 0.72 }, { fontFace: SERIF, fontSize: 19, color: theme.accent });
      list(slide, bullets, { ...aside, y: aside.y + 0.86, h: aside.h - 0.86 }, theme);
      break;
    }
    case 'image_two_up':
    case 'image_triptych':
      columns(BODY, layout === 'image_two_up' ? 2 : 3).forEach((box, i) =>
        figure(slide, visuals[i] ?? DEFAULT_VISUAL, box, theme));
      break;
    case 'flow':
    case 'formula':
      flow(slide, items.map(item => [item.label, item.value].filter(Boolean).join('\n')), { ...BODY, y: 2.98, h: 1.16 }, theme, layout === 'formula');
      list(slide, [...items.map(item => item.detail).filter(Boolean), ...bullets], { ...BODY, y: 4.54, h: 1.84 }, theme);
      break;
    case 'timeline': {
      const y = 4.13;
      rule(slide, LEFT, y, LEFT + WIDTH, y);
      columns(BODY, items.length, 0.14).forEach((box, i) => {
        const above = i % 2 === 0;
        const x = box.x + box.w / 2;
        const item = items[i];
        rule(slide, x, above ? y - 0.41 : y, x, above ? y : y + 0.41);
        slide.addShape('ellipse', { x: x - 0.069, y: y - 0.069, w: 0.138, h: 0.138, fill: { color: theme.highlight }, line: { transparency: 100 } });
        text(slide, item.label, { ...box, y: above ? y - 1.39 : y + 0.5, h: 0.32 }, { align: 'center', color: theme.accent, bold: true });
        text(slide, [item.value, item.detail].filter(Boolean).join('\n'), { ...box, y: above ? y - 1.03 : y + 0.87, h: 0.59 }, { align: 'center', fontSize: 11 });
      });
      break;
    }
    case 'stats':
    case 'data_columns':
    case 'transform_columns':
      columns(BODY, items.length).forEach((box, i) => {
        const item = items[i];
        rule(slide, box.x, box.y + 0.04, box.x + box.w, box.y + 0.04);
        text(slide, String(i + 1).padStart(2, '0'), { ...box, y: 2.22, h: 0.38 }, { fontSize: 15, color: MUTED });
        text(slide, item.label, { ...box, y: 2.78, h: 0.54 }, { fontFace: SERIF, color: theme.accent, fontSize: 20, bold: true });
        text(slide, item.value, { ...box, y: 3.52, h: 1.04 }, { color: theme.highlight, fontSize: layout === 'stats' ? 45 : 27, bold: true });
        text(slide, item.detail, { ...box, y: 4.79, h: 1.3 }, { fontSize: 14, valign: 'top' });
      });
      break;
    case 'number_grid':
    case 'group_cards': {
      if (layout === 'number_grid') {
        const count = items.length > 4 ? 3 : 2;
        const cells = rows(BODY, Math.ceil(items.length / count)).flatMap(row => columns(row, count));
        cards(slide, items, cells.slice(0, items.length), theme);
      } else {
        const groups = new Map<string, Item[]>();
        for (const item of items) groups.set(item.group, [...(groups.get(item.group) ?? []), item]);
        rows(BODY, groups.size).forEach((row, i) => {
          const [group, entries] = [...groups][i];
          const label = { ...row, w: 1.27 };
          text(slide, group, label, { align: 'center', color: theme.accent, fontFace: SERIF, bold: true });
          cards(slide, entries, columns({ ...row, x: row.x + 1.48, w: row.w - 1.48 }, entries.length), theme);
        });
      }
      break;
    }
    default:
      if (page.headers.length) {
        const [aside, grid] = columns(BODY, 2, 0.46);
        list(slide, bullets, aside, theme);
        table(slide, page, grid, theme);
      } else {
        list(slide, bullets, BODY, theme);
      }
  }
}

const ITEM_LIMITS: Partial<Record<Layout, number>> = PPTX_ITEM_LIMITS;

function preparePages(input: unknown[], title: string): Page[] {
  return input.flatMap((raw, index) => {
    const page = normalize(raw, title, index);
    let limit = ITEM_LIMITS[page.layout];
    if (limit && !page.items.length && page.layout !== 'compare_visual') {
      throw new Error(`第 ${index + 1} 页的 ${page.layout} 版式需要 items`);
    }
    // 纯文字或数字项目可换成网格，不能把公式或图文配对拆散。
    if (limit && page.items.length > limit && ['compare', 'stats', 'data_columns', 'transform_columns'].includes(page.layout)) {
      page.layout = 'number_grid';
      limit = PPTX_ITEM_LIMITS.number_grid;
    }
    if (limit && page.items.length > limit && page.layout !== 'number_grid' && page.layout !== 'timeline') {
      throw new Error(`第 ${index + 1} 页的 ${page.layout} 最多容纳 ${limit} 个项目，请拆成多页`);
    }
    if (page.items.length && !limit && page.layout !== 'brand_closing') {
      throw new Error(`第 ${index + 1} 页的 ${page.layout} 不展示 items，请改用 number_grid`);
    }
    if (page.layout === 'number_grid') {
      for (const item of page.items) if (item.group) item.label = item.group + ' · ' + item.label;
    }
    if (page.layout === 'group_cards') {
      const groups = new Map<string, number>();
      for (const item of page.items) groups.set(item.group, (groups.get(item.group) ?? 0) + 1);
      if (groups.size > 3 || [...groups.values()].some(count => count > 2)) {
        throw new Error(`第 ${index + 1} 页分组卡片最多三组，每组最多两张，请拆页`);
      }
    }
    if (page.layout === 'brand_closing' && page.items.length > 3) {
      throw new Error(`第 ${index + 1} 页的品牌封底最多容纳三个要点`);
    }
    const count = limit ? page.items.length : page.rows.length;
    const size = limit ?? 9;
    if (count <= size) return [page];
    return Array.from({ length: Math.ceil(count / size) }, (_, batch) => ({
      ...page,
      title: batch ? `${page.title}（续）` : page.title,
      notes: batch ? '' : page.notes,
      ...(limit ? { items: page.items.slice(batch * size, (batch + 1) * size) }
        : { rows: page.rows.slice(batch * size, (batch + 1) * size) }),
    }));
  });
}

const BRAND_AREA = { x: 0.64, y: 0, w: 12.05, h: 0 };
const BRAND_BG = 'F3F6FA';
const BRAND_EDGE = 'D7E1EB';
const BRAND_MUTED = '50627A';

function brandText(slide: Slide, value: string | PptxGenJS.TextProps[], box: Box, options: PptxGenJS.TextPropsOptions = {}) {
  text(slide, value, box, { fontFace: 'Noto Sans CJK SC', lang: 'zh-CN', ...options });
}

function epichustImage(file: 'logo' | 'cover-slogan' | 'closing-slogan') {
  const directory = process.env.AGENTPOD_EPICHUST_ASSET_DIR?.trim();
  if (!directory) return undefined;
  try {
    const bytes = readFileSync(join(directory, `${file}.png`));
    const image = editorialImage(`data:image/png;base64,${bytes.toString('base64')}`);
    if (image) return image;
  } catch {
    // Report the configured asset name to the operator without exposing the local path.
  }
  throw new Error(`无法读取 EpicHust 品牌素材 ${file}.png，请检查 AGENTPOD_EPICHUST_ASSET_DIR 配置和 PNG 文件`);
}

function splitByWeight(box: Box, weights: number[], axis: 'x' | 'y', gap: number): Box[] {
  const dimension = axis === 'x' ? 'w' : 'h';
  const unit = (box[dimension] - gap * (weights.length - 1)) / weights.reduce((sum, value) => sum + value, 0);
  let offset = box[axis];
  return weights.map(weight => {
    const length = weight * unit;
    const portion = { ...box, [axis]: offset, [dimension]: length };
    offset += length + gap;
    return portion;
  });
}

function brandPanel(slide: Slide, box: Box, color = WHITE, edge = BRAND_EDGE) {
  slide.addShape('roundRect', { ...box, rectRadius: Math.min(0.12, box.h / 4), fill: { color }, line: { color: edge, width: 0.65 } });
}

function brandCard(slide: Slide, item: Item, box: Box, color: string) {
  brandPanel(slide, box);
  const inset = { ...box, x: box.x + 0.13, w: box.w - 0.26 };
  const titleHeight = Math.min(0.32, box.h * 0.36);
  const y = box.y + Math.min(0.09, box.h * 0.1);
  brandText(slide, item.label, { ...inset, y, h: titleHeight }, { color, bold: true, fontSize: box.h < 0.7 ? 11 : 13 });
  const valueHeight = item.value ? Math.min(0.24, box.h * 0.17) : 0;
  brandText(slide, item.value, { ...inset, y: y + titleHeight, h: valueHeight }, { fontSize: 9, bold: true, color: BRAND_MUTED });
  const bodyY = y + titleHeight + valueHeight + 0.025;
  const tagHeight = item.tag && box.h >= 0.94 ? 0.21 : 0;
  brandText(slide, item.detail, { ...inset, y: bodyY, h: Math.max(0.05, box.y + box.h - bodyY - tagHeight - 0.055) },
    { fontSize: box.h > 1.3 ? 12 : 10, valign: 'top', color: BRAND_MUTED });
  if (tagHeight) {
    brandText(slide, item.tag, { ...inset, y: box.y + box.h - 0.25, h: tagHeight }, { color, fontSize: 9, bold: true });
  }
}

const FLOW_GAP = 0.22;
const FLOW_NODE_MIN_WIDTH = 1.18;
const FLOW_NODE_MIN_HEIGHT = 0.43;

function flowGrid(width: number, count: number) {
  const across = Math.min(count, Math.max(1, Math.floor((width + FLOW_GAP) / (FLOW_NODE_MIN_WIDTH + FLOW_GAP))));
  return { across, down: Math.ceil(count / across) };
}

function zoneHeading(zone: Zone, box: Box) {
  const pad = zone.kind === 'stats' ? 0 : Math.min(0.11, box.h * 0.1);
  const title = zone.title ? Math.min(0.31, box.h * 0.27) : 0;
  const detail = zone.detail ? Math.min(0.22, box.h * 0.19) : 0;
  return { pad, title, detail, inset: title + detail + (zone.title || zone.detail ? 0.05 : 0) };
}

function flowFits(zone: Zone, box: Box) {
  const { pad, inset } = zoneHeading(zone, box);
  const width = box.w - 2 * pad;
  const { down } = flowGrid(width, zone.items.length);
  return width >= FLOW_NODE_MIN_WIDTH &&
    box.h - 2 * pad - inset >= down * FLOW_NODE_MIN_HEIGHT + (down - 1) * FLOW_GAP;
}

function renderBrandFlow(slide: Slide, items: ZoneItem[], box: Box, color: string) {
  const { across, down } = flowGrid(box.w, items.length);
  const nodes = rows(box, down, FLOW_GAP).flatMap((row, index) => {
    const cells = columns(row, across, FLOW_GAP);
    return index % 2 ? cells.reverse() : cells;
  });
  const line = { color, width: 0.9, endArrowType: 'triangle' as const };
  items.forEach((item, index) => {
    const node = nodes[index];
    const previous = nodes[index - 1];
    if (previous) {
      if (previous.y !== node.y) {
        slide.addShape('line', { x: node.x + node.w / 2, y: previous.y + previous.h + 0.025,
          w: 0, h: FLOW_GAP - 0.05, line });
      } else {
        slide.addShape('line', { x: Math.min(node.x, previous.x) + node.w + 0.025,
          y: node.y + node.h / 2, w: FLOW_GAP - 0.05, h: 0, flipH: node.x < previous.x, line });
      }
    }
    brandPanel(slide, node);
    const label = [item.label, item.value, item.detail].filter(Boolean).join('\n');
    brandText(slide, label, { ...node, x: node.x + 0.055, w: node.w - 0.11 },
      { color, align: 'center', bold: true, fontSize: 10 });
  });
}

function brandRows(box: Box, zoneRows: ZoneRow[]) {
  if (!zoneRows.length) return [];
  const rowGap = 0.09;
  const zoneGap = 0.11;
  const place = (layout: ZoneRow[], minimums?: number[]) => {
    const reserved = minimums?.reduce((total, height) => total + height, 0) ?? 0;
    const shared = splitByWeight({ ...box, h: box.h - reserved }, layout.map(row => row.weight), 'y', rowGap);
    let extraY = 0;
    return shared.flatMap((row, i) => {
      const minimum = minimums?.[i] ?? 0;
      const frames = splitByWeight({ ...row, y: row.y + extraY, h: row.h + minimum }, layout[i].zones.map(zone => zone.weight), 'x', zoneGap);
      extraY += minimum;
      return layout[i].zones.map((zone, n) => ({ zone, box: frames[n], row: i }));
    });
  };
  const original = place(zoneRows);
  const tight = new Set(original.filter(frame => frame.zone.kind === 'flow' && !flowFits(frame.zone, frame.box)).map(frame => frame.row));
  if (!tight.size) return original;

  // Give constrained flows their own row and a minimum height before sharing the remaining space by weight.
  const reflowed = zoneRows.flatMap((row, i) => {
    if (!tight.has(i)) return [row];
    const segments: ZoneRow[] = [];
    for (const zone of row.zones) {
      const previous = segments.at(-1);
      if (zone.kind !== 'flow' && previous && previous.zones[0].kind !== 'flow') previous.zones.push(zone);
      else segments.push({ weight: row.weight, zones: [zone] });
    }
    return segments.map(segment => ({ ...segment, weight: row.weight / segments.length }));
  });
  const minimums = reflowed.map(row => {
    const widths = splitByWeight(box, row.zones.map(zone => zone.weight), 'x', zoneGap);
    return Math.max(0.55, ...row.zones.map((zone, i) => {
      if (zone.kind !== 'flow') return 0.55;
      const { down } = flowGrid(widths[i].w - 0.22, zone.items.length);
      return down * FLOW_NODE_MIN_HEIGHT + (down - 1) * FLOW_GAP + 0.22 +
        (zone.title ? 0.31 : 0) + (zone.detail ? 0.22 : 0) + (zone.title || zone.detail ? 0.05 : 0);
    }));
  });
  const required = minimums.reduce((total, height) => total + height, 0) + rowGap * (reflowed.length - 1);
  return required <= box.h ? place(reflowed, minimums) : original;
}

function renderZone(slide: Slide, zone: Zone, box: Box, theme: Palette) {
  const { kind, title, detail, items } = zone;
  const color = zone.accent ? theme.highlight : theme.accent;
  if (kind === 'banner') {
    brandPanel(slide, box, zone.accent ? theme.pale : color, zone.accent ? BRAND_EDGE : color);
    brandText(slide, [title, detail].filter(Boolean).join('  ｜  '), { ...box, x: box.x + 0.16, w: box.w - 0.32 },
      { color: zone.accent ? theme.accent : WHITE, bold: true, fontSize: box.h >= 0.42 ? 13 : 10, align: 'center' });
    return;
  }
  const framed = kind !== 'stats';
  if (framed) {
    brandPanel(slide, box, theme.pale);
    rect(slide, { ...box, h: 0.025 }, color);
  }
  const { pad, title: headingHeight, detail: detailHeight, inset } = zoneHeading(zone, box);
  const inside = { x: box.x + pad, w: box.w - 2 * pad, y: box.y + pad, h: box.h - 2 * pad };
  brandText(slide, title, { ...inside, h: headingHeight }, { color, bold: true, fontSize: box.h < 1 ? 11 : 14 });
  if (!items.length) {
    brandText(slide, detail, { ...inside, y: inside.y + headingHeight, h: inside.h - headingHeight }, { color: BRAND_MUTED, fontSize: 11, valign: 'top' });
    return;
  }
  if (detail) brandText(slide, detail, { ...inside, y: inside.y + headingHeight, h: detailHeight }, { color: BRAND_MUTED, fontSize: 10 });
  const contentBox = { ...inside, y: inside.y + inset, h: inside.h - inset };
  if (kind === 'flow') {
    if (!flowFits(zone, box)) throw new Error('流程区块空间不足，请减少同页区块或节点');
    renderBrandFlow(slide, items, contentBox, color);
    return;
  }
  const count = Math.min(items.length, zone.columns || (kind === 'cards' ? 1 : kind === 'logo_wall' ? 2 : 6));
  const grid = rows(contentBox, Math.ceil(items.length / count), 0.06).flatMap(row => columns(row, count, 0.075));
  if (grid[0].w < 0.66 || grid[0].h < (kind === 'logo_wall' ? 0.27 : 0.29)) {
    throw new Error(`${kind} 区块空间不足，请加大所在行列的 weight 或减少项目`);
  }
  items.forEach((item, i) => {
    const cell = grid[i];
    if (kind === 'stats') {
      brandPanel(slide, cell);
      rect(slide, { ...cell, h: 0.026 }, i % 2 ? theme.highlight : color);
      brandText(slide, item.value, { ...cell, y: cell.y + 0.035, h: cell.h * 0.54 },
        { color, fontSize: 23, bold: true, align: 'center' });
      brandText(slide, item.label, { ...cell, x: cell.x + 0.045, w: cell.w - 0.09, y: cell.y + cell.h * 0.57, h: cell.h * 0.35 },
        { color: BRAND_MUTED, fontSize: 9, align: 'center' });
    } else if (kind === 'logo_wall') {
      brandPanel(slide, cell);
      const labelHeight = Math.min(0.2, cell.h * 0.45);
      brandText(slide, item.label, { ...cell, x: cell.x + 0.085, w: cell.w - 0.17, y: cell.y + 0.015, h: labelHeight },
        { color, fontSize: 9, bold: true });
      const logoBox = { x: cell.x + 0.09, w: cell.w - 0.18, y: cell.y + labelHeight + 0.027, h: cell.h - labelHeight - 0.065 };
      if (item.images.length) {
        columns(logoBox, item.images.length, 0.055).forEach((frame, n) => image(slide, item.images[n], frame, item.label));
      } else {
        brandText(slide, item.detail, logoBox, { color: BRAND_MUTED, fontSize: 9 });
      }
    } else brandCard(slide, item, cell, color);
  });
}

function brandLine(slide: Slide, y: number, theme: Palette) {
  rect(slide, { x: 0, y, w: W * 0.62, h: 0.05 }, theme.accent);
  rect(slide, { x: W * 0.62, y, w: W * 0.38, h: 0.05 }, theme.highlight);
}

function coverMotif(slide: Slide, theme: Palette) {
  [1.32, 2.4, 3.4].forEach(d => slide.addShape('ellipse', { x: 10.38 - d / 2, y: 3.22 - d / 2, w: d, h: d,
    fill: { color: BRAND_BG, transparency: 100 }, line: { color: BRAND_EDGE, width: 0.8 } }));
  const nodes = [[9.02, 2.63], [9.73, 2.17], [10.35, 3.22], [10.99, 2.52], [11.82, 3.06], [10.9, 4.14], [9.55, 4.22]];
  const edges = [[0, 1], [1, 2], [2, 3], [3, 4], [2, 4], [2, 5], [0, 6], [6, 5]];
  edges.forEach(([a, b]) => {
    const [x1, y1] = nodes[a];
    const [x2, y2] = nodes[b];
    slide.addShape('line', { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1),
      flipV: (x2 - x1) * (y2 - y1) < 0, line: { color: 'BBCDDD', width: 1 } });
  });
  nodes.forEach(([x, y], i) => {
    const color = i % 2 ? theme.highlight : theme.accent;
    slide.addShape('ellipse', { x: x - 0.1, y: y - 0.1, w: 0.2, h: 0.2,
      fill: { color, transparency: 85 }, line: { transparency: 100 } });
    slide.addShape('ellipse', { x: x - 0.04, y: y - 0.04, w: 0.08, h: 0.08,
      fill: { color }, line: { transparency: 100 } });
  });
}

type BrandEvidence = PptxRequest['evidence'][number];

function normalizeMetric(value: string) {
  return value.normalize('NFKC').replace(/[\s,]/g, '').toUpperCase();
}

function metricMentions(text: string, metrics: BrandEvidence['metrics']) {
  if (!text) return text;
  const clauses = text.split(/([，。；！？\n])/u);
  for (let index = 0; index < clauses.length; index += 2) {
    const original = clauses[index];
    const words = normalizeMetric(original);
    for (const metric of metrics) {
      const label = normalizeMetric(metric.label).replace(/[^\p{Script=Han}]/gu, '');
      const pairs = [...new Set(Array.from({ length: Math.max(0, label.length - 1) }, (_, i) => label.slice(i, i + 2)))];
      const matchesLabel = label.length >= 2 && (words.includes(label) ||
        (pairs.length >= 2 && pairs.filter(pair => words.includes(pair)).length >= 2));
      if (!matchesLabel) continue;
      const value = metric.value.normalize('NFKC').replace(/[\s,]/g, '');
      const [number] = value.match(/^\d+/) ?? [];
      if (!number) continue;
      const wideDigits = [...number].map(digit => `[${digit}${String.fromCharCode(digit.charCodeAt(0) + 0xFEE0)}]`);
      const suffix = value.slice(number.length).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\+/g, '[+＋]\\s*');
      const chinese = value === '10大' ? '|十大' : '';
      // A different unit or a denominator makes this a different numeric fact.
      const distinctUnit = '万|萬|亿|億|千|百|元|台|件|人|次|天|年|月|大|[%％/／]|[KMGTP]B';
      const pattern = new RegExp(
        `(?<![0-9０-９.])(?:${wideDigits.join('[,，]?')}\\s*${suffix}${chinese})` +
        `(?![0-9０-９+＋]|\\.[0-9０-９]|\\s*(?:${distinctUnit}))(?:\\s*[项家条个])?\\s*`, 'giu',
      );
      clauses[index] = clauses[index].replace(pattern, '');
    }
  }
  return clauses.join('');
}

function metricCard(item: ZoneItem, metrics: BrandEvidence['metrics']): ZoneItem | undefined {
  const label = normalizeMetric(item.label);
  const withoutSeparator = (value: string) => normalizeMetric(value).replace(/[:：|｜·]/g, '');
  const sameValue = (candidate: string, source: string) => {
    const normalized = normalizeMetric(candidate);
    return normalized === source || normalized.replace(/[项家条个]$/, '') === source;
  };
  const matched = metrics.find(metric => {
    const sourceLabel = normalizeMetric(metric.label);
    const sourceValue = normalizeMetric(metric.value);
    return (label === sourceLabel && [item.value, item.detail].some(part => sameValue(part, sourceValue)))
      || withoutSeparator(item.label) === sourceLabel + sourceValue
      || withoutSeparator(item.label) === sourceValue + sourceLabel;
  });
  if (!matched) return { ...item, value: metricMentions(item.value, metrics), detail: metricMentions(item.detail, metrics) };
  const sourceValue = normalizeMetric(matched.value);
  const value = sameValue(item.value, sourceValue) ? '' : metricMentions(item.value, metrics);
  const detail = sameValue(item.detail, sourceValue) ? '' : metricMentions(item.detail, metrics);
  return value || detail || item.tag ? { ...item, label: matched.label, value, detail } : undefined;
}

function mergeBrandEvidence(page: Page, evidence: BrandEvidence): Page {
  if (page.layout !== 'brand_composite') return page;
  const { metrics, logos } = evidence;
  const zoneRows = page.zoneRows.map(row => ({
    ...row,
    zones: row.zones.flatMap(zone => {
      if (metrics.length && zone.kind === 'stats') {
        if (zone.items.some(item => !metrics.some(verified => normalizeMetric(item.value) === normalizeMetric(verified.value)
            && normalizeMetric(item.label) === normalizeMetric(verified.label)))) {
          throw new Error(`原稿第 ${evidence.page} 页的 stats 标签、数值或单位与原稿不符。请移除手写 stats，工具会插入全部原始指标。`);
        }
        return [];
      }
      if (logos.length && zone.kind === 'logo_wall') return [];
      if (metrics.length && zone.kind === 'cards') {
        const items = zone.items.flatMap(item => metricCard(item, metrics) ?? []);
        return items.length ? [{ ...zone, items, detail: metricMentions(zone.detail, metrics) }] : [];
      }
      return metrics.length ? [{ ...zone, detail: metricMentions(zone.detail, metrics) }] : [zone];
    }),
  })).filter(row => row.zones.length);
  return {
    ...page, zoneRows,
    subtitle: metricMentions(page.subtitle, metrics),
    quote: metricMentions(page.quote, metrics),
  };
}

function renderBrandPage(slide: Slide, page: Page, number: number, theme: Palette, assets: {
  logo?: EditorialImage; coverSlogan?: EditorialImage; closingSlogan?: EditorialImage; footer: string;
  evidence?: PptxRequest['evidence'][number];
}) {
  slide.background = { color: BRAND_BG };
  if (page.layout === 'brand_cover') {
    brandLine(slide, 0, theme);
    coverMotif(slide, theme);
    if (assets.logo) image(slide, assets.logo, { x: 0.65, y: 0.57, w: 2.0, h: 0.62 }, '品牌标志');
    brandText(slide, page.eyebrow, { x: 10.6, y: 0.65, w: 2.1, h: 0.22 }, { align: 'right', color: BRAND_MUTED, fontSize: 10, bold: true });
    brandText(slide, page.tags.join('  ×  '), { x: 0.69, y: 2.21, w: 8.0, h: 0.3 }, { color: theme.highlight, fontSize: 13, bold: true });
    brandText(slide, titleRuns(page, theme), { x: 0.66, y: 2.76, w: 8.05, h: 0.73 }, { color: theme.accent, fontSize: 35, bold: true });
    brandText(slide, page.subtitle, { x: 0.69, y: 3.55, w: 7.95, h: 0.44 }, { color: theme.accent, fontSize: 21, bold: true });
    rect(slide, { x: 0.69, y: 4.16, w: 1.9, h: 0.035 }, theme.highlight);
    brandText(slide, page.statement, { x: 0.69, y: 4.45, w: 7.3, h: 0.62 }, { color: BRAND_MUTED, fontSize: 13, valign: 'top' });
    if (assets.coverSlogan) image(slide, assets.coverSlogan, { x: 8.34, y: 6.1, w: 4.32, h: 0.91 }, '封面书法标语');
    brandText(slide, assets.footer, { x: 0.69, y: 7.06, w: 7.3, h: 0.19 }, { color: BRAND_MUTED, fontSize: 8 });
    return;
  }
  if (page.layout === 'brand_closing') {
    rect(slide, { x: 0, y: 0, w: W, h: 5.08 }, theme.accent);
    rect(slide, { x: 8.43, y: 0, w: W - 8.43, h: 5.08 }, '124B56');
    brandLine(slide, 0, theme);
    brandText(slide, page.eyebrow, { ...BRAND_AREA, y: 0.85, h: 0.23 }, { color: 'A5D9D0', fontSize: 12, bold: true });
    brandText(slide, titleRuns(page, { ...theme, highlight: '9FE1D3' }), { ...BRAND_AREA, y: 1.39, w: 7.45, h: 1.55 },
      { color: WHITE, bold: true, fontSize: 35 });
    brandText(slide, page.subtitle, { ...BRAND_AREA, y: 3.06, w: 7.1, h: 0.57 }, { color: 'CCDFEC', fontSize: 13, valign: 'top' });
    if (assets.closingSlogan) {
      const plate = { x: 8.95, y: 1.53, w: 3.71, h: 1.17 };
      brandPanel(slide, plate);
      image(slide, assets.closingSlogan, { x: 9.12, y: 1.68, w: 3.37, h: 0.85 }, '封底书法标语');
    }
    columns({ ...BRAND_AREA, y: 4.11, h: 2.65 }, page.items.length, 0.19).forEach((box, i) => {
      const item = page.items[i];
      brandPanel(slide, box);
      const inset = { ...box, x: box.x + 0.19, w: box.w - 0.38 };
      brandText(slide, String(i + 1).padStart(2, '0'), { ...inset, y: box.y + 0.15, h: 0.47 }, { color: 'A1BCCF', fontSize: 31, bold: true });
      brandText(slide, item.label, { ...inset, y: box.y + 0.69, h: 0.38 }, { color: theme.accent, fontSize: 17, bold: true });
      brandText(slide, item.detail, { ...inset, y: box.y + 1.16, h: 0.93 }, { color: BRAND_MUTED, fontSize: 13, valign: 'top' });
      brandText(slide, item.tag, { ...inset, y: box.y + 2.19, h: 0.26 }, { color: theme.highlight, fontSize: 10, bold: true });
    });
  } else {
    brandLine(slide, 0, theme);
    brandText(slide, page.eyebrow, { ...BRAND_AREA, y: 0.23, h: 0.21 }, { color: theme.highlight, fontSize: 10, bold: true });
    brandText(slide, titleRuns(page, theme), { ...BRAND_AREA, y: 0.49, h: 0.47 }, { color: theme.accent, fontSize: 25, bold: true });
    brandText(slide, page.subtitle, { ...BRAND_AREA, y: 1.01, h: 0.28 }, { color: BRAND_MUTED, fontSize: 11 });
    rect(slide, { ...BRAND_AREA, y: 1.34, h: 0.025 }, theme.highlight);
    const bodyArea = { ...BRAND_AREA, y: 1.51, h: page.quote ? 4.92 : 5.51 };
    const source = assets.evidence;
    const metricZone: Zone | undefined = source?.metrics.length ? {
      kind: 'stats', weight: 1, title: '', detail: '', accent: false, columns: 0,
      items: source.metrics.map(item => ({ ...itemOf(item), images: [] })),
    } : undefined;
    const logoZone: Zone | undefined = source?.logos.length ? {
      kind: 'logo_wall', title: '原稿客户标志', detail: '', weight: 1, accent: true, columns: 2,
      items: source.logos.map(item => ({ ...itemOf(item), images: item.images.flatMap(png => editorialImage(png) ?? []) })),
    } : undefined;
    if (metricZone) {
      renderZone(slide, metricZone, { ...bodyArea, h: 0.77 }, theme);
      bodyArea.y += 0.86;
      bodyArea.h -= 0.86;
    }
    if (logoZone) {
      const [textBox, logosBox] = splitByWeight(bodyArea, [2.2, 3], 'x', 0.13);
      renderZone(slide, logoZone, logosBox, theme);
      bodyArea.w = textBox.w;
    }
    if (!page.zoneRows.length && !metricZone && !logoZone) throw new Error(`第 ${number} 页没有可以渲染的正文区块`);
    brandRows(bodyArea, page.zoneRows).forEach(frame => renderZone(slide, frame.zone, frame.box, theme));
    if (page.quote) {
      rect(slide, { ...BRAND_AREA, y: 6.56, h: 0.43 }, 'E0EDF6');
      rect(slide, { ...BRAND_AREA, w: 0.045, y: 6.56, h: 0.43 }, theme.accent);
      brandText(slide, page.quote, { ...BRAND_AREA, x: BRAND_AREA.x + 0.14, w: BRAND_AREA.w - 0.28, y: 6.56, h: 0.43 },
        { color: theme.accent, fontSize: 11, bold: true, align: 'center' });
    }
  }
  rule(slide, BRAND_AREA.x, 7.09, BRAND_AREA.x + BRAND_AREA.w, 7.09);
  if (assets.logo) image(slide, assets.logo, { x: BRAND_AREA.x, y: 7.15, w: 0.85, h: 0.26 }, '品牌标志');
  brandText(slide, assets.footer, { ...BRAND_AREA, y: 7.16, h: 0.22 }, { color: BRAND_MUTED, fontSize: 8, align: 'center' });
  brandText(slide, String(number).padStart(2, '0'), { x: 12.12, y: 7.16, w: 0.56, h: 0.22 },
    { color: BRAND_MUTED, fontSize: 9, align: 'right' });
}

export interface CompositionBar { shares: number[]; caption: string }

export async function buildEditorialDeck(title: string, input: unknown, fallbackSlides: EditorialSlideInput[], request?: PptxRequest, bar?: CompositionBar) {
  const config = record(input);
  const source = Array.isArray(input) ? input : Array.isArray(config.slides) ? config.slides : [];
  const pages = preparePages(source.length ? source : fallbackSlides, title);
  if (request?.count && pages.length !== request.count) {
    throw new Error(`渲染会产生 ${pages.length} 页，但要求恰好 ${request.count} 页，请调整分页。`);
  }
  const themeName = textOf(config.theme);
  if (themeName && !Object.hasOwn(THEMES, themeName)) throw new Error(`未知的 PPTX theme：${themeName}`);
  const epichust = config.brand === 'epichust';
  const theme = Object.hasOwn(THEMES, themeName) ? THEMES[themeName as keyof typeof THEMES] : THEMES[epichust ? 'epichust' : 'classic'];
  const logo = editorialImage(config.logo, config.logoSvg);
  const brandAssets = {
    logo: logo ?? (epichust ? epichustImage('logo') : undefined),
    coverSlogan: editorialImage(config.coverSlogan) ?? (epichust ? epichustImage('cover-slogan') : undefined),
    closingSlogan: editorialImage(config.closingSlogan) ?? (epichust ? epichustImage('closing-slogan') : undefined),
    footer: textOf(config.footer),
  };
  const PptxCtor = (PptxGenJS as unknown as { default?: typeof PptxGenJS }).default || PptxGenJS;
  const deck = new PptxCtor();
  deck.layout = 'LAYOUT_WIDE';
  deck.title = title;
  deck.author = 'AgentPod';
  deck.theme = { headFontFace: SANS, bodyFontFace: SANS };
  const preview: string[] = [];
  pages.forEach((inputPage, i) => {
    const evidence = request?.evidence.find(item => item.page === request.sourcePages[i]);
    const page = evidence ? mergeBrandEvidence(inputPage, evidence) : inputPage;
    const slide = deck.addSlide();
    slide.background = { color: WHITE };
    const branded = page.layout === 'brand_cover' || page.layout === 'brand_composite' || page.layout === 'brand_closing';
    if (branded) {
      renderBrandPage(slide, page, i + 1, theme, { ...brandAssets, evidence });
    } else if (page.layout === 'cover' || page.layout === 'section') {
      rect(slide, { x: LEFT, y: 1.84, w: 0.11, h: 2.55 }, theme.accent);
      if (page.layout === 'section') text(slide, String(i + 1).padStart(2, '0'), { x: LEFT + 0.28, y: 1.06, w: 4, h: 0.63 }, { color: MUTED, fontSize: 42 });
      text(slide, titleRuns(page, theme), { x: LEFT + 0.28, y: 2.1, w: WIDTH - 0.28, h: 1.42 }, { bold: true, fontSize: 39 });
      text(slide, page.subtitle, { x: LEFT + 0.3, y: 3.66, w: WIDTH - 0.3, h: 0.69 }, { fontFace: SERIF, color: theme.accent, fontSize: 19 });
      chips(slide, page.tags, theme, { x: LEFT + 0.3, y: 4.65, w: WIDTH - 0.3, h: 0.32 });
      list(slide, page.bullets, { x: LEFT + 0.3, y: 5.18, w: WIDTH - 0.3, h: 1.5 }, theme);
    } else {
      text(slide, titleRuns(page, theme), { x: LEFT, y: 0.57, w: WIDTH, h: 0.85 }, { bold: true, fontSize: 28 });
      text(slide, page.subtitle, { x: LEFT, y: 1.48, w: WIDTH, h: 0.33 }, { fontFace: SERIF, color: theme.accent, fontSize: 14 });
      rule(slide, LEFT, 1.91, W - LEFT, 1.91, true);
      body(slide, page, theme);
      if (bar && i === 0) {
        const { shares } = bar;
        // 相同的顺序对应上方各栏。原生形状保留可编辑性。
        let x = LEFT;
        const colors = [theme.accent, theme.highlight, '94A9BC', '586B80'];
        const boxes = columns(BODY, shares.length);
        text(slide, bar.caption, { x: LEFT, y: 4.76, w: WIDTH, h: 0.6 }, { fontSize: 18, align: 'center' });
        shares.forEach((share, n) => {
          rect(slide, { x: boxes[n].x + 0.5, y: 2.3, w: 0.2, h: 0.2 }, colors[n]);
          const w = WIDTH * share;
          if (w > 0) rect(slide, { x, y: 5.67, w, h: 0.39 }, colors[n]);
          x += w;
        });
      }
      // 构成条下方留两行，避免完整行动句被挤到下一页。
      const footer = bar && i === 0 ? 6.22 : 6.74;
      rule(slide, LEFT, footer, W - LEFT, footer, true);
      text(slide, page.quote, { x: LEFT, y: bar ? footer + 0.13 : 6.87, w: WIDTH - 1, h: bar ? (i === 0 ? 0.9 : 0.45) : 0.26 },
        { color: bar ? theme.accent : MUTED, fontSize: bar ? 18 : 10 });
      text(slide, String(i + 1).padStart(2, '0'), { x: W - LEFT - 0.75, y: 6.87, w: 0.75, h: 0.26 }, { color: MUTED, fontSize: 10, align: 'right' });
    }
    if (logo && !branded) image(slide, logo, { x: W - LEFT - 1.34, y: 0.12, w: 1.34, h: 0.34 }, '品牌标志');
    if (page.notes) slide.addNotes(page.notes);
    preview.push(
      `### 第 ${i + 1} 页：${page.title}`, page.subtitle, page.statement, ...page.bullets.map(v => `- ${v}`),
      ...page.items.map(item => `- ${[item.label, item.value, item.detail].filter(Boolean).join(' · ')}`),
      ...(page.layout === 'brand_composite' ? evidence?.metrics.map(item => `- ${item.label} · ${item.value}`) ?? [] : []),
      ...page.zoneRows.flatMap(row => row.zones.flatMap(zone => [zone.title, zone.detail,
        ...zone.items.map(item => `- ${[item.label, item.value, item.detail].filter(Boolean).join(' · ')}`)])),
      ...page.visuals.map(visual => visual.label), page.headers.join(' · '), ...page.rows.map(row => row.join(' · ')),
      i === 0 ? bar?.caption ?? '' : '', page.quote, page.notes ? `> 备注：${page.notes}` : '',
    );
  });
  const buffer = (await deck.write({ outputType: 'nodebuffer', compression: true })) as Buffer;
  const fallbackImages = new Map<string, Buffer>();
  for (const image of [logo, ...pages.flatMap(page => page.visuals.map(visual => visual.image))]) {
    if (image?.svg) fallbackImages.set(image.svg.xml, image.svg.fallback);
  }
  return { buffer: await installSvgFallbacks(buffer, fallbackImages), previewText: preview.filter(Boolean).join('\n') };
}
