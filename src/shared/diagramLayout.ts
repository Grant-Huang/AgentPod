/**
 * 关系图自动排版：输入分区、节点和关系，输出一份 SVG 源码。
 *
 * 为什么需要：让模型自己写坐标，复杂图几乎必有框重叠、线穿框、标签被盖住的问题，
 * 收紧提示词也压不住。这里让模型只说“有什么、谁连谁”，位置和走线全部由代码计算。
 *
 * 不重叠靠结构保证，而不是画完再检查：
 *  - 分区从上到下排成横带（beside 的与上一个并排），节点在分区里按行列对齐；
 *  - 行与行之间是“通道”，横线只能走在通道的车道上，车道之间留足标签高度；
 *  - 跨行的竖线只能走“走廊”：避开沿途所有节点和分区标题的空档，或图的外侧；
 *  - 同一通道里的竖线互相错开，标签放在没有别的线经过的位置，放不下就改成编号加图下说明。
 *
 * 其他图型（时间线、对照表等）和统一入口见 figureLayout.ts。
 * 前后端共用，不能引用 Node 内置模块。输出仍要经过 svgSanitize.ts，不因为是自己生成的就跳过。
 */
import { estimateTextWidth, SvgRejectedError } from './svgSanitize.ts';

export type DiagramEdgeKind = 'main' | 'optional' | 'feedback' | 'support';

interface NodeSpec { id: string; title: string; detail: string }
interface ZoneSpec { id: string; title: string; beside: boolean; nodes: NodeSpec[] }
interface EdgeSpec { from: string; to: string; label: string; kind: DiagramEdgeKind }
export interface DiagramView {
  title: string;
  note: string;
  focusNodes: string[];
  /** 归一化后与当前 spec.edges 一一对应，可安全序列化后重读。 */
  focusEdges: number[];
}
export interface DiagramSpec { views?: DiagramView[]; title: string; subtitle: string; zones: ZoneSpec[]; edges: EdgeSpec[]; /** 文稿配图用：并排的框能直连就直连，没有名字的分区不画底色和边框。桌面蓝图等不传，画法不变 */ tidy?: boolean }

// ─────────────────────────── 尺寸与配色 ───────────────────────────

/** 节点宽度按最长的一行文字收缩，全图节点等宽；这里是上下限，文字按上限折行 */
const NODE_MAX_W = 184;
/** 加宽一点就能避免末行只剩一个字、栏宽又有余量时，框最多加宽到这里 */
const NODE_WIDE_W = 220;
const NODE_MIN_W = 112;
const NODE_PAD_X = 12;
const NODE_MIN_H = 56;
const MAX_COLS = 4;
const MIN_GAP_X = 44;
const MAX_GAP_X = 124;
const ZONE_PAD = 18;
const ZONE_GAP = 44;
/** 分区标题列宽的上限，刚好放下 5 个汉字；实际按最长的标题收缩 */
const TITLE_COL_MAX = 80;
const TITLE_GAP = 14;
const LANE_H = 30;
/** 同一通道里两条竖线的最小间距 */
const LINE_GAP = 14;
const LABEL_H = 22;
/** 排版时假定的正文字号；成品里图按 em 显示（见 chapterFigure.ts），正文字号变了图跟着变 */
export const BODY = 18;
/**
 * 各图型共用的字号，按正文的比例定：主体文字（框内标题、单元格、步骤）比正文略小，约 0.89 倍；
 * 说明再小一级；编号、连线文字和图例最小；图名略大于正文。成品里图不单独缩放，各图的字一样大。
 */
export const SIZE = { title: Math.round(BODY * 1.06), main: Math.round(BODY * 0.89), note: Math.round(BODY * 0.83), small: Math.round(BODY * 0.78) };
/** 整张图（含留白）的宽度上限，等于成品正文栏宽（48em）。内容太密就换行、多排几行，不靠缩小字塞下 */
export const CANVAS_W = 48 * BODY;
/** 图四周的留白 */
export const PAD = 28;
/** 内容较窄时，图名和副标题最多占这么宽，再长就折行，不把画布撑得太宽 */
export const HEADING_W = 480;
export const FONT = 'PingFang SC, Hiragino Sans GB, Microsoft YaHei UI, Noto Sans CJK SC, Segoe UI, sans-serif';

const LIMITS = { zones: 8, besides: 4, nodes: 30, edges: 45, nodeTitle: 24, detail: 48, zoneTitle: 16, label: 16, title: 40, subtitle: 60 };

const PALETTE = [
  { fill: '#eff6ff', stroke: '#3b82f6', text: '#1e40af' },
  { fill: '#fff7ed', stroke: '#ea580c', text: '#9a3412' },
  { fill: '#f5f3ff', stroke: '#8b5cf6', text: '#5b21b6' },
  { fill: '#f0fdfa', stroke: '#0d9488', text: '#115e59' },
];

const PLAIN = { fill: '#f8fafc', stroke: '#64748b', text: '#334155' };

const KINDS: Record<DiagramEdgeKind, { name: string; color: string; width: number; dash: string }> = {
  main: { name: '主路径', color: '#475569', width: 2, dash: '' },
  optional: { name: '可选路径', color: '#94a3b8', width: 1.5, dash: '6 4' },
  feedback: { name: '反馈', color: '#c2410c', width: 1.8, dash: '7 4' },
  support: { name: '支撑', color: '#0f766e', width: 1.5, dash: '2 4' },
};

// ─────────────────────────── 输入校验 ───────────────────────────

export function str(v: unknown): string {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : typeof v === 'number' ? String(v) : '';
}

export function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** 按显示宽度算的字数：英文字母、数字和半角符号两个算一个字。论文名、产品名按字母逐个算会平白超限 */
export const visualLength = (text: string): number => Math.ceil(Array.from(text).reduce((n, c) => n + (c.charCodeAt(0) < 0x250 ? 0.5 : 1), 0));

/** 超出字数时截断并加省略号，总长不超过 max */
export function clip(text: string, max: number): string {
  if (visualLength(text) <= max) return text;
  const chars = Array.from(text);
  while (chars.length && visualLength(chars.join('')) > max - 1) chars.pop();
  return `${chars.join('')}…`;
}

/** 视图是可选的阅读辅助。坏引用整步丢弃，绝不把焦点转移到另一条边。 */
function parseViews(raw: unknown, nodes: Map<string, string>, edgeIndices: Map<number, number>): DiagramView[] {
  if (!Array.isArray(raw)) return [];
  const views: DiagramView[] = [];
  for (const entry of raw.slice(0, 6)) {
    const v = obj(entry);
    const title = clip(str(v.title), 20);
    const ids = v.focusNodes ?? [];
    const indices = v.focusEdges ?? [];
    if (!title || title === '全貌' || views.some(view => view.title === title)) continue;
    if (!Array.isArray(ids) || !Array.isArray(indices) || !(ids.length + indices.length)) continue;
    if (ids.length > LIMITS.nodes || indices.length > LIMITS.edges ||
        ids.some(id => !nodes.has(id)) || indices.some(i => !edgeIndices.has(i))) continue;
    views.push({
      title, note: clip(str(v.note), 100),
      focusNodes: [...new Set<string>(ids)],
      focusEdges: [...new Set(indices.map(i => edgeIndices.get(i)!))],
    });
  }
  return views;
}

/**
 * 归一化并校验；所有问题一次列全，让模型一轮改完。接受对象或 JSON 字符串。
 * trim：超长文字截断而不是报错，用于没有机会让模型重写的地方（聊天里显示）。
 */
export function parseDiagramSpec(raw: unknown, label = '', trim = false): DiagramSpec {
  const errors: string[] = [];
  let data: unknown = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { throw reject([`${label}diagram 不是合法的 JSON`]); }
  }
  const root = obj(data);
  const limit = (text: string, max: number, where: string): string => {
    if (trim) return clip(text, max);
    if (visualLength(text) > max) errors.push(`${where}「${text.slice(0, 12)}…」超过 ${max} 个字，请缩短`);
    return text;
  };
  const ids = new Set<string>();
  const takeId = (v: unknown, where: string): string => {
    const id = str(v);
    if (!id) errors.push(`${where} 缺少 id`);
    else if (ids.has(id)) errors.push(`id「${id}」重复（分区和节点的 id 不能相同）`);
    ids.add(id);
    return id;
  };

  const rawZones = Array.isArray(root.zones) ? root.zones : [];
  if (rawZones.length === 0) errors.push('zones 为空：至少要有一个分区，每个分区写 id、title 和 nodes');
  if (rawZones.length > LIMITS.zones) errors.push(`分区最多 ${LIMITS.zones} 个`);
  const zones = rawZones.slice(0, LIMITS.zones).map((z, i): ZoneSpec => {
    const o = obj(z);
    const where = `第 ${i + 1} 个分区`;
    const nodes = Array.isArray(o.nodes) ? o.nodes : [];
    if (Array.isArray(o.edges) && o.edges.length) errors.push(`${where}的 edges 应与 zones 同级`);
    if (nodes.length === 0) errors.push(`${where} 没有节点`);
    return {
      id: takeId(o.id, where),
      title: limit(str(o.title), LIMITS.zoneTitle, `${where}的标题`),
      beside: i > 0 && (o.beside === true || o.beside === 'true'),
      nodes: nodes.map((n, j) => {
        const p = obj(n);
        const at = `${where}第 ${j + 1} 个节点`;
        if (Array.isArray(p.edges) && p.edges.length) errors.push(`${at}的 edges 应与 zones 同级`);
        if (Array.isArray(p.nodes) && p.nodes.length) errors.push(`${at} 包含子节点，请平铺到分区的 nodes 中`);
        const title = limit(str(p.title), LIMITS.nodeTitle, `${at}的标题`);
        if (!title) errors.push(`${at} 缺少 title`);
        return { id: takeId(p.id, at), title, detail: limit(str(p.detail), LIMITS.detail, `${at}的说明`) };
      }),
    };
  });
  if (zones.reduce((n, z) => n + z.nodes.length, 0) > LIMITS.nodes) errors.push(`节点最多 ${LIMITS.nodes} 个，请合并或拆成两张图`);
  let run = 0;
  for (const z of zones) {
    run = z.beside ? run + 1 : 1;
    if (run === LIMITS.besides + 1) errors.push(`并排的分区最多 ${LIMITS.besides} 个`);
  }

  const zoneOf = new Map<string, string>();
  for (const z of zones) for (const n of z.nodes) zoneOf.set(n.id, z.id);
  const rawEdges = Array.isArray(root.edges) ? root.edges : [];
  if (rawEdges.length > LIMITS.edges) errors.push(`关系最多 ${LIMITS.edges} 条；多个节点共用的关系可以直接连到分区 id`);
  const edgeIndices = new Map<number, number>();
  const kinds = new Set(rawEdges.slice(0, LIMITS.edges).map(e => {
    const kind = str(obj(e).kind);
    return Object.hasOwn(KINDS, kind) ? kind : 'main';
  }));
  const seen = new Set<string>();
  const edges: EdgeSpec[] = [];
  rawEdges.slice(0, LIMITS.edges).forEach((e, i) => {
    const o = obj(e);
    const from = str(o.from);
    const to = str(o.to);
    const where = `第 ${i + 1} 条关系（${from || '?'} → ${to || '?'}）`;
    const missing = [from, to].filter((id) => !id || !ids.has(id));
    if (missing.length > 0) { errors.push(`${where}引用了不存在的 id：${missing.map((x) => x || '空').join('、')}`); return; }
    if (from === to) { errors.push(`${where}起点和终点相同`); return; }
    if (zoneOf.get(from) === to || zoneOf.get(to) === from) { errors.push(`${where}连接了分区和它自己的节点`); return; }
    const kind = (Object.keys(KINDS) as DiagramEdgeKind[]).find((k) => k === str(o.kind)) ?? 'main';
    const labelText = limit(str(o.label), LIMITS.label, `${where}的文字`);
    // 图例已说明的线型先去掉重复文字，再去重，确保看板二次解析时边号不漂移。
    const text = kinds.size > 1 && labelText === KINDS[kind].name ? '' : labelText;
    // 完全相同的关系只画一次
    const key = JSON.stringify([from, to, kind, text]);
    if (seen.has(key)) return;
    edgeIndices.set(i, edges.length);
    seen.add(key);
    edges.push({ from, to, label: text, kind });
  });

  const views = parseViews(root.views, zoneOf, edgeIndices);
  const spec: DiagramSpec = {
    ...(views.length ? { views } : {}),
    title: limit(str(root.title), LIMITS.title, '图名'),
    subtitle: limit(str(root.subtitle), LIMITS.subtitle, '副标题'),
    zones,
    edges,
  };
  if (errors.length > 0) throw reject(errors.slice(0, 12).map((e) => label + e));
  return spec;
}

function reject(errors: string[]): SvgRejectedError {
  return new SvgRejectedError(`关系图未通过校验，请按下面的提示修改后重新调用：\n${errors.map((e, i) => `${i + 1}. ${e}`).join('\n')}`, errors);
}

// ─────────────────────────── 文字换行 ───────────────────────────

/** 估算宽度留 6% 余量，抵消不同设备字体的差异 */
export const textWidth = (text: string, size: number): number => estimateTextWidth(text, size) * 1.06;

/** 末行只剩一个字（标点不算） */
const orphaned = (lines: string[]): boolean => lines.length > 1 && lines[lines.length - 1].replace(/[^\p{L}\p{N}]/gu, '').length === 1;

/** 按宽度折行；末行只剩一个字时，从上一行匀一个字下来，不增加行数。上一行以英文单词结尾或太短时不动 */
export function wrap(text: string, size: number, width: number): string[] {
  const lines = breakLines(text, size, width);
  if (!orphaned(lines)) return lines;
  const [above, last] = lines.slice(-2);
  const tail = /^(.*[\p{L}\p{N}].*?)(\p{Script=Han}[，。、；：！？）」》]*)$/u.exec(above);
  return tail && textWidth(tail[2] + last, size) <= width ? [...lines.slice(0, -2), tail[1].trimEnd(), tail[2] + last] : lines;
}

/** 按宽度折行：英文单词和数字尽量不拆，标点不放行首 */
function breakLines(text: string, size: number, width: number): string[] {
  // 短括号整体不拆，前括号也不留在行尾
  const tokens = text.match(/[（(][^（）()\s]{1,10}[）)]|[（(《「]?[A-Za-z0-9_.%+\-/]+|\s+|[（《「]?[^\sA-Za-z0-9_.%+\-/]/g) ?? [];
  const lines: string[] = [];
  let line = '';
  for (const token of tokens) {
    // 单个词就超宽时按字符拆
    const parts = textWidth(token, size) > width ? Array.from(token) : [token];
    for (const part of parts) {
      const hanging = /^[，。、；：！？）」》,.;:!?)]$/.test(part);
      if (line && textWidth(line + part, size) > width && !hanging) {
        lines.push(line.trim());
        line = part.trimStart();
      } else line += part;
    }
  }
  if (line.trim()) lines.push(line.trim());
  return lines;
}

/**
 * 几段已折好行的文字里最宽一行的宽度，用来让框贴合文字。
 * 行尾悬挂的标点会略微超出折行宽度，所以用 max 封顶，不让框超过上限。
 */
export const widest = (blocks: string[][], size: number, max = Infinity): number =>
  Math.min(max, Math.ceil(Math.max(0, ...blocks.flat().map((l) => textWidth(l, size)))));

// ─────────────────────────── 排版 ───────────────────────────

/** 节点或分区在排版里的统一表示；y 在车道数确定后才填 */
interface Box { id: string; x0: number; x1: number; rowTop: number; rowBot: number; y0: number; y1: number; zone: number; isZone: boolean }
interface PlacedNode extends Box { spec: NodeSpec; titleLines: string[]; detailLines: string[] }
interface PlacedZone extends Box { spec: ZoneSpec; titleLines: string[]; band: number }

/** 通道里的一段竖线：从上方（top）或下方（bot）接到车道；box 为空表示接的是走廊 */
interface Stub { x: number; side: 'top' | 'bot'; box: Box | null }
/** 一条或一束共用车道的线 */
interface Net { channel: number; stubs: Stub[]; edges: number[]; lane: number; x0: number; x1: number; needsLane: boolean }
interface Route { nets: Array<{ net: Net; from: Stub; to: Stub }>; direct?: { x0: number; x1: number; y: number; row: number } }
interface Label { edge: number; text: string; x: number; y: number; w: number }

const center = (b: { x0: number; x1: number }): number => (b.x0 + b.x1) / 2;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const labelWidth = (text: string): number => textWidth(text, SIZE.small) + 14;

interface Band { zones: number[]; rows: number; cols: number[] }
/** 一条横带：并排的分区合计不超过 maxCols 列，多了就增加行数 */
function planBand(zones: ZoneSpec[], members: number[], maxCols: number): Band {
  let rows = 1;
  const colsAt = (r: number): number[] => members.map((i) => Math.ceil(zones[i].nodes.length / r));
  while (colsAt(rows).reduce((a, b) => a + b, 0) > Math.max(maxCols, members.length)) rows++;
  return { zones: members, rows, cols: colsAt(rows) };
}
/** 把分区分成横带 */
function planBands(zones: ZoneSpec[], maxCols: number): Band[] {
  const bands: number[][] = [];
  zones.forEach((z, i) => { if (z.beside && bands.length > 0) bands[bands.length - 1].push(i); else bands.push([i]); });
  return bands.map((members) => planBand(zones, members, maxCols));
}

/** 排版并输出 SVG 源码（未净化）；调用方应接着走 sanitizeSvg */
/** 最好的摆法仍有几处交叉 */
export const diagramCrossings = (spec: DiagramSpec): number => leastCrossings(spec).crossings;

export function layoutDiagram(spec: DiagramSpec): string {
  return prepareDiagram(spec, true)();
}

/** 布局时固定路径、标签、换行和画布。交互切换只改变已有元素的绘制属性。
 * 静态交付的步骤说明排在图例后，交互版由 React 在图外显示当前一步。 */
export function prepareDiagram(spec: DiagramSpec, staticNotes = false): (view?: DiagramView) => string {
  return leastCrossings(spec).render(staticNotes);
}

// ─────────────────────────── 减少交叉 ───────────────────────────

/** 一种摆法：节点顺序写在 spec 里；rows 有值时各分区并排成一列，值是节点所在的行 */
interface Placement { spec: DiagramSpec; maxCols?: number; rows?: Map<string, number> }
interface Drawing { crossings: number; /** 同一排的框之间没能直连、绕到框外的连线数；结果回流的不算 */ detours: number; canvas: number; /** 排版时用的内容宽度 */ limit: number; render: (staticNotes: boolean) => (view?: DiagramView) => string }

/** 找更好的摆法时最多试排多少次：每次都要完整走线，次数固定才能保证同样的输入得到同样的图 */
const MAX_TRIALS = 160;

/** 文字里写了序号、步骤、时间的分区，节点顺序有含义，不能调整 */
const numbered = (zone: ZoneSpec): boolean =>
  /步骤|流程|阶段|顺序|过程|时间|历程|排名|优先级/.test(zone.title)
    || zone.nodes.filter((n) => /^\s*(?:第\s*[一二三四五六七八九十\d]|[（(]?[\d一二三四五六七八九十]+[）)、.．]|[①-⑳]|步骤|阶段|首先|其次|然后|最后)|\d|周[一二三四五六日]|[今明后昨]天|[上下]午|[上下本]周|[上下本]月/.test(n.title)).length > 1;
/** 分区内部的连线 */
const within = (zone: ZoneSpec, edges: EdgeSpec[]): EdgeSpec[] => {
  const ids = new Set(zone.nodes.map((n) => n.id));
  return edges.filter((e) => ids.has(e.from) && ids.has(e.to));
};
/** 顺序有含义的分区：写了序号，或节点之间有先后连线 */
const ordered = (zone: ZoneSpec, edges: EdgeSpec[]): boolean => within(zone, edges).length > 0 || numbered(zone);
/** 按某个顺序排时，有多少条连线是从后往前的（反馈本来就往回，不算） */
const backward = (order: string[], edges: EdgeSpec[]): number => {
  const at = new Map(order.map((id, i) => [id, i] as const));
  return edges.filter((e) => e.kind !== 'feedback' && (at.get(e.from) as number) > (at.get(e.to) as number)).length;
};

/**
 * 各分区之间只有一一对应时，每组对应占一行，分区从左到右各成一列，连线全是水平直线。
 * 只处理 2～4 个分区、节点连线都在相邻分区之间的图；其他情况返回 undefined。
 * 分区整体之间的连线（例如“下一层反哺上一层”）不影响成对，走线时从分区下方绕。
 */
function pairedRows(spec: DiagramSpec): Placement | undefined {
  const { zones, edges } = spec;
  if (zones.length < 2 || zones.length > 4 || !edges.length) return undefined;
  if (zones.length > 2 && edges.some((e) => e.label && labelWidth(e.label) + 40 > MAX_GAP_X)) return undefined;
  const zoneOf = new Map(zones.flatMap((z, i) => z.nodes.map((n) => [n.id, i] as const)));
  /** 节点 → 右边（左边）分区里与它对应的节点 */
  const right = new Map<string, string>();
  const left = new Map<string, string>();
  const zoneIds = new Set(zones.map((z) => z.id));
  for (const e of edges) {
    if (zoneIds.has(e.from) && zoneIds.has(e.to)) continue;
    const a = zoneOf.get(e.from);
    const b = zoneOf.get(e.to);
    if (a === undefined || b === undefined || Math.abs(a - b) !== 1) return undefined;
    const [l, r] = a < b ? [e.from, e.to] : [e.to, e.from];
    if (right.has(l) || left.has(r)) return undefined;
    right.set(l, r);
    left.set(r, l);
  }
  if (!right.size) return undefined;
  const chains: Array<Array<string | undefined>> = [];
  zones.forEach((z, i) => z.nodes.forEach((n) => {
    if (left.has(n.id)) return;
    const chain: Array<string | undefined> = [];
    let id: string | undefined = n.id;
    for (let k = i; id; k++) { chain[k] = id; id = right.get(id); }
    chains.push(chain);
  }));
  // 行的先后跟着顺序有含义的分区走，都没有时跟着第一个分区；在那个分区里没有节点的行排在后面
  const locked = zones.map((z, i) => (ordered(z, edges) ? i : -1)).filter((i) => i >= 0);
  const lead = locked[0] ?? 0;
  const at = new Map(zones.flatMap((z) => z.nodes.map((n, j) => [n.id, j] as const)));
  const rank = (chain: Array<string | undefined>): number => (chain[lead] ? at.get(chain[lead] as string) as number : LIMITS.nodes);
  chains.sort((a, b) => rank(a) - rank(b));
  const rows = new Map(chains.flatMap((chain, r) => chain.flatMap((id): Array<[string, number]> => (id ? [[id, r]] : []))));
  const row = (n: NodeSpec): number => rows.get(n.id) as number;
  if (locked.some((i) => zones[i].nodes.some((n, j) => j > 0 && row(zones[i].nodes[j - 1]) > row(n)))) return undefined;
  return { rows, spec: { ...spec, zones: zones.map((z, i) => ({ ...z, beside: i > 0, nodes: [...z.nodes].sort((a, b) => row(a) - row(b)) })) } };
}

/**
 * 整张图就是一条从头连到尾的直链时，按先后排成一列；不是直链、不到三个框的返回 undefined。
 * 分区都没有名字的合成一个；有名字的保留，但链条来回穿过同一个分区的排不成一列，也返回 undefined
 */
function straightChain(spec: DiagramSpec): DiagramSpec | undefined {
  const { zones, edges } = spec;
  const nodes = new Map(zones.flatMap((z) => z.nodes.map((n) => [n.id, n] as const)));
  if (nodes.size < 3 || edges.length !== nodes.size - 1 || edges.some((e) => e.kind === 'feedback' || !nodes.has(e.from) || !nodes.has(e.to))) return undefined;
  const next = new Map(edges.map((e) => [e.from, e.to] as const));
  const ends = new Set(edges.map((e) => e.to));
  if (next.size !== edges.length || ends.size !== edges.length) return undefined;
  const order: string[] = [];
  for (let id = [...nodes.keys()].find((x) => !ends.has(x)); id; id = next.get(id)) order.push(id);
  if (order.length !== nodes.size) return undefined;
  if (zones.every((z) => !z.title)) return { ...spec, zones: [{ ...zones[0], beside: false, nodes: order.map((id) => nodes.get(id) as NodeSpec) }] };
  const at = (n: NodeSpec): number => order.indexOf(n.id);
  const sorted = zones.map((z) => ({ ...z, beside: false, nodes: [...z.nodes].sort((a, b) => at(a) - at(b)) })).sort((a, b) => at(a.nodes[0]) - at(b.nodes[0]));
  return sorted.flatMap((z) => z.nodes).every((n, i) => at(n) === i) ? { ...spec, zones: sorted } : undefined;
}

/**
 * 在几种摆法里取交叉最少的；一样少时保留原来的摆法。交叉按最终走线计算。
 * 关系一条也不删：关系本身避不开的交叉照样画出来。
 */
function leastCrossings(spec: DiagramSpec): Drawing {
  // 文稿配图：三个框以上的一条直链一律竖排直连，不看模型怎么分区
  const line = spec.tidy && straightChain(spec);
  const upright = line && draw({ spec: line, maxCols: 1 });
  if (upright && upright.canvas <= CANVAS_W && !upright.crossings && !upright.detours) return upright;
  // 分区要折行的一一对应，即使不交叉也要绕远路，直接成对排
  const paired = pairedRows(spec);
  const pairedDrawing = paired && draw(paired);
  if (pairedDrawing && pairedDrawing.canvas <= CANVAS_W && spec.zones.some((z) => z.nodes.length > MAX_COLS)) return pairedDrawing;
  let best = draw({ spec });
  // 文稿配图：同一排的框之间放不下文字、只好从框底绕的，改成竖排直连
  if (spec.tidy && best.detours) {
    const upright = draw({ spec, maxCols: 1 });
    if (upright.canvas <= CANVAS_W && upright.crossings <= best.crossings && upright.detours < best.detours) best = upright;
  }
  if (!best.crossings) return best;
  // 交付的图节点少，多试一些摆法；节点很多的图每次排版慢，少试
  const budget = spec.zones.reduce((sum, z) => sum + z.nodes.length, 0) <= 12 ? MAX_TRIALS * 3 : MAX_TRIALS;
  let trials = 0;
  const free = new Set(spec.zones.filter((z) => z.nodes.length > 1 && !ordered(z, spec.edges)).map((z) => z.id));
  /** 有先后连线的分区：原来往前的连线仍要往前，才能换 */
  const chained = new Map(spec.zones.filter((z) => z.nodes.length > 1 && !numbered(z) && !free.has(z.id)).map((z) =>
    [z.id, { edges: within(z, spec.edges), back: backward(z.nodes.map((n) => n.id), within(z, spec.edges)) }] as const));
  const movable = (id: string, nodes: NodeSpec[]): boolean => {
    const chain = chained.get(id);
    return chain ? backward(nodes.map((n) => n.id), chain.edges) <= chain.back : free.has(id);
  };

  /** 从给定顺序出发，逐对交换同一分区的节点，只留下能减少交叉的交换 */
  const improve = (from: DiagramSpec, maxCols: number): void => {
    if (trials >= budget) return;
    // 每种摆法各有份额，免得都花在第一种上
    const share = Math.min(budget, trials + MAX_TRIALS / 2);
    let now = draw({ spec: from, maxCols });
    trials++;
    let zones = from.zones;
    for (let improved = true; improved && now.crossings && trials < share;) {
      improved = false;
      for (let z = 0; z < zones.length; z++) {
        for (let i = 0; i < zones[z].nodes.length; i++) for (let j = i + 1; j < zones[z].nodes.length; j++) {
          if (!now.crossings || trials >= share) break;
          const nodes = [...zones[z].nodes];
          [nodes[i], nodes[j]] = [nodes[j], nodes[i]];
          if (!movable(zones[z].id, nodes)) continue;
          const next = zones.map((x, k) => (k === z ? { ...x, nodes } : x));
          const tried = draw({ spec: { ...from, zones: next }, maxCols }, now.limit);
          trials++;
          if (tried.crossings < now.crossings) { now = tried; zones = next; improved = true; }
        }
      }
    }
    // 先保证放得进正文栏，再比交叉
    if (now.crossings < best.crossings && now.canvas <= Math.max(CANVAS_W, best.canvas)) best = now;
  };

  improve(spec, MAX_COLS);
  // 先按“对端的平均位置”排一遍再交换，能走出逐对交换改不动的局面
  if (best.crossings && free.size) improve(byNeighbours(spec, spec.zones.map((z) => free.has(z.id))), MAX_COLS);
  // 分区折成两行时，线要绕过另一行；栏宽放得下就一行多排一个
  if (best.crossings && spec.zones.some((z) => z.nodes.length > MAX_COLS)) improve(spec, MAX_COLS + 1);
  if (pairedDrawing && best.crossings && pairedDrawing.canvas <= CANVAS_W) best = pairedDrawing;
  // 还有交叉：一行少排几个，再把并排的分区改成上下排，最后才调整分区的上下次序
  const stacked = { ...spec, zones: spec.zones.map((z) => ({ ...z, beside: false })) };
  const bases = [spec, ...(spec.zones.some((z) => z.beside) ? [stacked] : []), ...zoneOrders(stacked)];
  for (const base of bases) for (const cols of base === spec ? [3, 2, 1] : [MAX_COLS, 2]) if (best.crossings) improve(base, cols);
  return best;
}

/**
 * 分区的其他上下次序：主线的方向不能因此倒过来，写了序号或步骤的分区之间也不换。
 * 按改动大小排列，先试只换一对的
 */
function zoneOrders(spec: DiagramSpec): DiagramSpec[] {
  const { zones, edges } = spec;
  if (zones.length < 2 || zones.length > 4) return [];
  if (zones.filter((z) => /^\s*(?:第?\s*[一二三四五六七八九十\d]+|[①-⑳]|[（(])|步|阶段|层|期|[上中下]游|输入|输出|起点|终点|[之以事]前|[之以事]后|前端|后端/.test(z.title)).length > 1) return [];
  const owner = new Map(zones.flatMap((z, i) => [[z.id, i], ...z.nodes.map((n) => [n.id, i])] as Array<[string, number]>));
  const main = edges.filter((e) => e.kind === 'main').map((e) => [owner.get(e.from) as number, owner.get(e.to) as number]).filter(([a, b]) => a !== b);
  const orders = (left: number[]): number[][] => (left.length < 2 ? [left] : left.flatMap((x) => orders(left.filter((y) => y !== x)).map((rest) => [x, ...rest])));
  return orders(zones.map((_, i) => i))
    .map((order) => ({ order, moved: order.filter((x, i) => x !== i).length }))
    .filter(({ order, moved }) => moved > 0 && main.every(([a, b]) => (a < b) === (order.indexOf(a) < order.indexOf(b))))
    .sort((a, b) => a.moved - b.moved)
    .map(({ order }) => ({ ...spec, zones: order.map((i) => zones[i]) }));
}

/** 每个可调整的分区按“相连节点在各自分区里的平均位置”排序，来回两遍 */
function byNeighbours(spec: DiagramSpec, free: boolean[]): DiagramSpec {
  const zones = spec.zones.map((z) => ({ ...z, nodes: [...z.nodes] }));
  const at = new Map<string, number>();
  const note = (z: ZoneSpec): void => z.nodes.forEach((n, j) => at.set(n.id, (j + 0.5) / z.nodes.length));
  zones.forEach(note);
  const pass = (z: ZoneSpec, i: number): void => {
    if (!free[i]) return;
    const score = new Map(z.nodes.map((n) => {
      const near = spec.edges.flatMap((e) => (e.from === n.id ? [e.to] : e.to === n.id ? [e.from] : [])).flatMap((id) => at.get(id) ?? []);
      return [n.id, near.length ? near.reduce((a, b) => a + b, 0) / near.length : at.get(n.id) as number] as const;
    }));
    z.nodes.sort((a, b) => (score.get(a.id) as number) - (score.get(b.id) as number));
    note(z);
  };
  for (let k = 0; k < 2; k++) {
    zones.forEach(pass);
    for (let i = zones.length - 1; i >= 0; i--) pass(zones[i], i);
  }
  return { ...spec, zones };
}

/** 数不同连线相交的点；成束的线共用一段干线，同一个点只算一次 */
function countCrossings(lines: Array<Array<[number, number]>>): number {
  const flat: Array<{ line: number; y: number; lo: number; hi: number }> = [];
  const upright: Array<{ line: number; x: number; lo: number; hi: number }> = [];
  lines.forEach((pts, line) => pts.slice(1).forEach(([x, y], i) => {
    const [px, py] = pts[i];
    if (Math.abs(y - py) < 0.3) flat.push({ line, y, lo: Math.min(x, px), hi: Math.max(x, px) });
    else upright.push({ line, x, lo: Math.min(y, py), hi: Math.max(y, py) });
  }));
  const points = new Set<string>();
  for (const h of flat) for (const v of upright)
    if (h.line !== v.line && v.x > h.lo + 0.5 && v.x < h.hi - 0.5 && h.y > v.lo + 0.5 && h.y < v.hi - 0.5) points.add(Math.round(v.x) + ',' + Math.round(h.y));
  return points.size;
}

/** 按一种摆法排版；绕到两侧的线把图撑出正文栏时，收窄内容再排 */
function draw(placement: Placement, start = CANVAS_W - PAD * 2): Drawing {
  let limit = start;
  let best = drawWithin(placement, limit);
  // 收窄后走线会跟着变，不一定一次到位；换行后内容本来就窄了的，继续收也不再变
  for (let k = 0, over = best.canvas - CANVAS_W; k < 5 && over > 0; k++) {
    // 多收 4：文字标签和取整会再占一点
    limit -= over + 4;
    const next = drawWithin(placement, limit);
    over = next.canvas - CANVAS_W;
    if (next.canvas < best.canvas) best = next;
  }
  return best;
}

/** 完成排版和走线，内容尽量不超过 limit 宽；render 才放标签、生成 SVG */
function drawWithin({ spec, maxCols = MAX_COLS, rows: pairs }: Placement, limit: number): Drawing {
  const bands = pairs
    ? [{ zones: spec.zones.map((_, i) => i), rows: Math.max(...pairs.values()) + 1, cols: spec.zones.map(() => 1) }]
    : planBands(spec.zones, maxCols);
  // 成对排时分区标题放在本列最上面：放左侧会被水平的连线穿过
  const titleCol = pairs ? 0 : widest(spec.zones.map((z) => wrap(z.title, SIZE.note, TITLE_COL_MAX)), SIZE.note, TITLE_COL_MAX);
  /** 标题列连同右侧间距；全图都没有分区标题时不占位置 */
  const titleSpace = titleCol > 0 ? titleCol + TITLE_GAP : 0;
  // 连线多的节点要留出接线位置，否则竖线会挤在一起
  const degree = Math.max(0, ...spec.zones.flatMap((z) => z.nodes).map((n) => spec.edges.filter((e) => e.from === n.id || e.to === n.id).length));
  const nodeMin = Math.min(NODE_MAX_W, Math.max(NODE_MIN_W, 36 + LINE_GAP * (degree + 1)));

  // —— 行内相邻节点之间的线：短标签直接放在间隙里，间隙按最长的那个加宽 ——
  const cell = new Map<string, { zone: number; row: number; col: number }>();
  const fillCells = (): void => bands.forEach((band) => band.zones.forEach((zi, k) => spec.zones[zi].nodes.forEach((n, j) =>
    cell.set(n.id, { zone: zi, row: pairs?.get(n.id) ?? Math.floor(j / band.cols[k]), col: j % band.cols[k] }))));
  const directPairs = new Set<string>();
  /** 并排的两个分区里，左边一行的最后一个框正对右边同一行的第一个框，中间没有分区标题挡着 */
  const facing = (a: { zone: number; row: number; col: number }, b: { zone: number; row: number; col: number }): boolean => {
    const band = bands.find((x) => x.zones.includes(a.zone) && x.zones.includes(b.zone));
    if (!band) return false;
    const [l, r] = band.zones.indexOf(a.zone) < band.zones.indexOf(b.zone) ? [a, b] : [b, a];
    if (band.zones.indexOf(r.zone) - band.zones.indexOf(l.zone) !== 1 || r.col !== 0) return false;
    const last = Math.min(band.cols[band.zones.indexOf(l.zone)], spec.zones[l.zone].nodes.length - l.row * band.cols[band.zones.indexOf(l.zone)]) - 1;
    return l.col === last && (!spec.zones[r.zone].title || r.row > 0);
  };
  const isDirect = (e: EdgeSpec): boolean => {
    const a = cell.get(e.from);
    const b = cell.get(e.to);
    // 成对排时节点之间的线都连着同一行的左右两列
    if (pairs) return Boolean(a && b);
    if (!a || !b || a.row !== b.row) return false;
    if (a.zone !== b.zone ? !(spec.tidy && e.kind !== 'feedback' && facing(a, b)) : Math.abs(a.col - b.col) !== 1) return false;
    // 一排不超过三个框时地方够，间隙可以为长一点的说明加宽
    const roomy = spec.tidy && bands.some((x) => x.zones.includes(a.zone) && x.cols.reduce((n, c) => n + c, 0) <= 3);
    if (e.label && labelWidth(e.label) + 40 > (roomy ? MAX_GAP_X * 2 : MAX_GAP_X)) return false;
    // 同一间隙只放一条，其余改走通道，避免叠在一起
    const key = [e.from, e.to].sort().join('\n');
    if (directPairs.has(key)) return false;
    directPairs.add(key);
    return true;
  };
  let direct: boolean[] = [];
  const gapNow = (): number => spec.edges.reduce((g, e, i) => (direct[i] && e.label && !across(e) ? Math.max(g, labelWidth(e.label) + 40) : g), MIN_GAP_X);
  /** 连着并排两个分区的直线：文字放在分区之间，由分区间距让位 */
  const across = (e: EdgeSpec): boolean => !pairs && cell.get(e.from)?.zone !== cell.get(e.to)?.zone;
  const acrossNow = (): number => spec.edges.reduce((g, e, i) => (direct[i] && e.label && across(e) ? Math.max(g, labelWidth(e.label) + 40 - ZONE_PAD * 2) : g), ZONE_GAP);
  let gapX = MIN_GAP_X;
  /** 并排分区的间距；成对排时连线文字放在这里 */
  let zoneGap = ZONE_GAP;
  /** 一条横带里除节点外占的宽度 */
  const fixed = (b: Band): number => b.cols.reduce((w, c) => w + ZONE_PAD * 2 + titleSpace + (c - 1) * gapX, 0) + (b.zones.length - 1) * zoneGap;
  /** 栏宽里每个节点能分到的宽度 */
  let room = NODE_MAX_W;
  // 有一条横带放不下最窄的节点时，先给它增加行数，列数减到底了再把并排的分区拆成两排
  for (;;) {
    fillCells();
    directPairs.clear();
    direct = spec.edges.map(isDirect);
    gapX = gapNow();
    zoneGap = pairs ? Math.max(ZONE_GAP, gapX) : acrossNow();
    const rooms = bands.map((b) => (limit - fixed(b)) / b.cols.reduce((x, y) => x + y, 0));
    room = Math.min(...rooms);
    if (room >= nodeMin || pairs) break;
    const tight = rooms.indexOf(room);
    const band = bands[tight];
    const cols = band.cols.reduce((x, y) => x + y, 0);
    if (cols > band.zones.length) bands[tight] = planBand(spec.zones, band.zones, cols - 1);
    else if (band.zones.length > 1) {
      const half = Math.ceil(band.zones.length / 2);
      bands.splice(tight, 1, planBand(spec.zones, band.zones.slice(0, half), maxCols), planBand(spec.zones, band.zones.slice(half), maxCols));
    } else break;
  }

  // —— 节点与标题列的宽度：先按上限折行，再收缩到最长的一行。所有节点等宽，行列才能对齐 ——
  const orphans = (w: number): number => spec.zones.flatMap((z) => z.nodes).reduce((sum, n) => sum +
    Number(orphaned(breakLines(n.title, SIZE.main, w - NODE_PAD_X * 2))) + Number(orphaned(breakLines(n.detail ?? '', SIZE.note, w - NODE_PAD_X * 2))), 0);
  let nodeMax = Math.max(nodeMin, Math.min(NODE_MAX_W, Math.floor(room)));
  // 栏宽有余量时先加宽框，取孤字最少的宽度；仍有的由 wrap 从上一行匀字
  for (let w = nodeMax + 4, least = orphans(nodeMax); least && w <= Math.min(NODE_WIDE_W, room); w += 4) {
    const left = orphans(w);
    if (left < least) [nodeMax, least] = [w, left];
  }
  const innerMax = nodeMax - NODE_PAD_X * 2;
  const nodeText = new Map(spec.zones.flatMap((z) => z.nodes).map((n) =>
    [n.id, { title: wrap(n.title, SIZE.main, innerMax), detail: n.detail ? wrap(n.detail, SIZE.note, innerMax) : [] }] as const));
  const texts = [...nodeText.values()];
  const nodeW = Math.min(nodeMax, Math.max(
    nodeMin,
    NODE_PAD_X * 2 + Math.max(widest(texts.map((t) => t.title), SIZE.main, innerMax), widest(texts.map((t) => t.detail), SIZE.note, innerMax)),
  ));
  const headLines = pairs ? spec.zones.map((z) => (z.title ? wrap(z.title, SIZE.note, nodeW) : [])) : [];
  const headH = Math.max(0, ...headLines.map((l) => l.length * 20 + (l.length ? 8 : 0)));

  // —— 横向位置 ——
  const zoneWidth = (cols: number): number => ZONE_PAD * 2 + titleSpace + cols * nodeW + (cols - 1) * gapX;
  const bandWidths = bands.map((b) => b.cols.reduce((w, c) => w + zoneWidth(c), 0) + (b.zones.length - 1) * zoneGap);
  const width = Math.max(...bandWidths);
  const nodes: PlacedNode[] = [];
  const zones: PlacedZone[] = [];
  const rowHeights: number[] = [];
  /** 该行上方的通道是否在两条横带之间（否则在分区内部） */
  const outerChannel = new Set<number>();
  let row = 0;
  bands.forEach((band, bi) => {
    outerChannel.add(row);
    const extra = (width - bandWidths[bi]) / band.zones.length;
    let x = 0;
    for (let r = 0; r < band.rows; r++) rowHeights.push(NODE_MIN_H);
    band.zones.forEach((zi, k) => {
      const z = spec.zones[zi];
      const w = zoneWidth(band.cols[k]) + extra;
      const titleLines = headLines[k] ?? wrap(z.title, SIZE.note, TITLE_COL_MAX);
      if (!pairs) rowHeights[row] = Math.max(rowHeights[row], titleLines.length * 20);
      zones.push({ id: z.id, spec: z, titleLines, band: bi, x0: x, x1: x + w, rowTop: row, rowBot: row + band.rows - 1, y0: 0, y1: 0, zone: zi, isZone: true });
      const contentX = x + ZONE_PAD + titleSpace;
      const contentW = w - ZONE_PAD * 2 - titleSpace;
      z.nodes.forEach((n, j) => {
        const c = cell.get(n.id) as { row: number; col: number };
        // 最后一行不满时居中
        const inRow = pairs ? 1 : Math.min(band.cols[k], z.nodes.length - c.row * band.cols[k]);
        const rowW = inRow * nodeW + (inRow - 1) * gapX;
        const nx = contentX + (contentW - rowW) / 2 + (j % band.cols[k]) * (nodeW + gapX);
        const { title, detail } = nodeText.get(n.id) as { title: string[]; detail: string[] };
        const h = title.length * 23 + (detail.length > 0 ? 4 + detail.length * 21 : 0) + 20;
        rowHeights[row + c.row] = Math.max(rowHeights[row + c.row], h);
        nodes.push({ id: n.id, spec: n, titleLines: title, detailLines: detail, x0: nx, x1: nx + nodeW, rowTop: row + c.row, rowBot: row + c.row, y0: 0, y1: 0, zone: zi, isZone: false });
      });
      x += w + zoneGap;
    });
    row += band.rows;
  });
  const rowCount = row;
  outerChannel.add(rowCount);
  const boxes = new Map<string, Box>([...zones, ...nodes].map((b) => [b.id, b]));

  // —— 每条线走哪几个通道。通道 k 在第 k 行上方，通道 rowCount 在最后一行下方 ——
  interface Plan { edge: number; a: Box; b: Box; c1: number; c2: number; s1: 'top' | 'bot'; s2: 'top' | 'bot' }
  const routes: Route[] = spec.edges.map(() => ({ nets: [] }));
  const plans: Plan[] = [];
  spec.edges.forEach((e, i) => {
    const a = boxes.get(e.from) as Box;
    const b = boxes.get(e.to) as Box;
    if (direct[i]) {
      const right = a.x0 < b.x0;
      routes[i].direct = { x0: right ? a.x1 : a.x0, x1: right ? b.x0 : b.x1, y: 0, row: a.rowTop };
      return;
    }
    // 在下方：从底部出、从顶部进；在上方：反过来；同一行：都走下方通道
    if (a.rowBot < b.rowTop) plans.push({ edge: i, a, b, c1: a.rowBot + 1, c2: b.rowTop, s1: 'top', s2: 'bot' });
    else if (a.rowTop > b.rowBot) plans.push({ edge: i, a, b, c1: a.rowTop, c2: b.rowBot + 1, s1: 'bot', s2: 'top' });
    else plans.push({ edge: i, a, b, c1: a.rowBot + 1, c2: b.rowBot + 1, s1: 'top', s2: 'top' });
  });

  // —— 成束：没有文字、只过一个通道、同类型的线，共起点或共终点时合用一条干线 ——
  const bundles: Plan[][] = [];
  const pool = plans.filter((p) => p.c1 === p.c2 && !spec.edges[p.edge].label);
  const bundled = new Set<Plan>();
  const bundleBy = (key: (p: Plan) => string, list: Plan[]): void => {
    const groups = new Map<string, Plan[]>();
    for (const p of list) { const k = key(p); groups.set(k, [...(groups.get(k) ?? []), p]); }
    for (const g of groups.values()) if (g.length > 1) { bundles.push(g); g.forEach((p) => bundled.add(p)); }
  };
  const kindOf = (p: Plan): DiagramEdgeKind => spec.edges[p.edge].kind;
  bundleBy((p) => `${p.a.id}\n${kindOf(p)}\n${p.c1}\n${p.s1}\n${p.s2}`, pool);
  // 虚线汇入同一终点时各条的虚实相位不同，叠起来像实线，所以只对实线做汇入成束
  bundleBy((p) => `${p.b.id}\n${p.c1}\n${p.s1}\n${p.s2}`, pool.filter((p) => !bundled.has(p) && !KINDS[kindOf(p)].dash));
  for (const p of plans) if (!bundled.has(p)) bundles.push([p]);

  // —— 端口：先收集每个框每一侧有哪些线，再按对端位置从左到右摊开 ——
  interface Port { box: Box; channel: number; side: 'top' | 'bot'; toward: number; stub: Stub }
  const ports: Port[] = [];
  const usedX: number[][] = Array.from({ length: rowCount + 1 }, () => []);
  const free = (channel: number, x: number): boolean => usedX[channel].every((u) => Math.abs(u - x) >= LINE_GAP - 0.01);
  const nets: Net[] = [];
  const corridors: Array<{ plan: Plan; first: Net; second: Net; s1: Stub; s2: Stub }> = [];
  const addNet = (channel: number, stubs: Stub[], edges: number[]): Net => {
    const net: Net = { channel, stubs, edges, lane: 0, x0: 0, x1: 0, needsLane: true };
    nets.push(net);
    return net;
  };
  for (const g of bundles) {
    const made = new Map<string, Stub>();
    const port = (box: Box, channel: number, side: 'top' | 'bot', toward: number): Stub => {
      const known = made.get(box.id + side);
      if (known) return known;
      const stub: Stub = { x: 0, side, box };
      made.set(box.id + side, stub);
      ports.push({ box, channel, side, toward, stub });
      return stub;
    };
    if (g[0].c1 === g[0].c2) {
      const mid = (list: Box[]): number => list.reduce((s, b) => s + center(b), 0) / list.length;
      const ends = g.map((p) => ({
        p,
        from: port(p.a, p.c1, p.s1, mid(g.filter((q) => q.a === p.a).map((q) => q.b))),
        to: port(p.b, p.c2, p.s2, mid(g.filter((q) => q.b === p.b).map((q) => q.a))),
      }));
      const net = addNet(g[0].c1, [...made.values()], g.map((p) => p.edge));
      for (const { p, from, to } of ends) routes[p.edge].nets.push({ net, from, to });
    } else {
      const p = g[0];
      const from = port(p.a, p.c1, p.s1, center(p.b));
      const to = port(p.b, p.c2, p.s2, center(p.a));
      // 走廊端：往下走时从第一个通道的下方离开，进第二个通道的上方
      const down = p.c1 < p.c2;
      const s1: Stub = { x: 0, side: down ? 'bot' : 'top', box: null };
      const s2: Stub = { x: 0, side: down ? 'top' : 'bot', box: null };
      const first = addNet(p.c1, [from, s1], [p.edge]);
      const second = addNet(p.c2, [s2, to], [p.edge]);
      routes[p.edge].nets.push({ net: first, from, to: s1 }, { net: second, from: s2, to });
      corridors.push({ plan: p, first, second, s1, s2 });
    }
  }

  const sides = new Map<string, Port[]>();
  for (const p of ports) { const k = `${p.box.id}\n${p.side}`; sides.set(k, [...(sides.get(k) ?? []), p]); }
  const range = (b: Box): [number, number] => [b.x0 + 18, b.x1 - 18];
  const desired = new Map<Stub, number>();
  for (const list of sides.values()) {
    list.sort((p, q) => p.toward - q.toward);
    list.forEach((p, i) => {
      const [lo, hi] = range(p.box);
      desired.set(p.stub, p.box.isZone ? clamp(p.toward, lo, hi) : lo + ((hi - lo) * (i + 1)) / (list.length + 1));
    });
  }
  const place = (stub: Stub, channel: number, want: number, lo: number, hi: number): void => {
    for (let d = 0; d <= hi - lo; d += 2) {
      for (const x of d === 0 ? [want] : [want - d, want + d]) {
        if (x < lo || x > hi || !free(channel, x)) continue;
        stub.x = x;
        usedX[channel].push(x);
        return;
      }
    }
    // 一侧线太多、排不出规定间距时退而求其次，取离已有线最远的位置
    let best = want;
    let far = -1;
    for (let x = lo; x <= hi; x += 1) {
      const d = Math.min(...usedX[channel].map((u) => Math.abs(u - x)));
      if (d > far) { far = d; best = x; }
    }
    stub.x = best;
    usedX[channel].push(best);
  };
  // 上下对齐的一对一连线优先取同一个 x，画成一条直线
  const done = new Set<Stub>();
  for (const net of nets) {
    const [s, t] = net.stubs;
    if (net.stubs.length !== 2 || !s.box || !t.box || s.side === t.side) continue;
    const lo = Math.max(range(s.box)[0], range(t.box)[0]);
    const hi = Math.min(range(s.box)[1], range(t.box)[1]);
    if (lo > hi) continue;
    const anchor = s.box.isZone ? t : s;
    const want = clamp(desired.get(anchor) as number, lo, hi);
    const x = [0, 14, -14, 28, -28, 42, -42].map((d) => want + d).find((v) => v >= lo && v <= hi && free(net.channel, v));
    if (x === undefined) continue;
    s.x = x;
    t.x = x;
    usedX[net.channel].push(x);
    done.add(s);
    done.add(t);
  }
  for (const p of ports) {
    if (done.has(p.stub)) continue;
    const [lo, hi] = range(p.box);
    place(p.stub, p.channel, desired.get(p.stub) as number, lo, hi);
  }

  // —— 走廊：在沿途各行的空档里找竖线位置，找不到或是往回的反馈就走外侧 ——
  const blockers = (r: number): Array<[number, number]> => [
    ...nodes.filter((n) => n.rowTop === r).map((n): [number, number] => [n.x0 - 12, n.x1 + 12]),
    ...zones.filter((z) => r >= z.rowTop && r <= z.rowBot).flatMap((z): Array<[number, number]> => [
      [z.x0 - 8, z.x0 + (z.rowTop === r ? ZONE_PAD + titleCol + 6 : 8)],
      [z.x1 - 8, z.x1 + 8],
    ]),
    ...routes.flatMap((rt, i): Array<[number, number]> =>
      rt.direct && rt.direct.row === r && spec.edges[i].label
        ? [[Math.min(rt.direct.x0, rt.direct.x1), Math.max(rt.direct.x0, rt.direct.x1)]] : []),
  ];
  for (const { plan, s1, s2 } of corridors) {
    const lo = Math.min(plan.c1, plan.c2);
    const hi = Math.max(plan.c1, plan.c2);
    const blocked: Array<[number, number]> = [];
    for (let r = lo; r < hi; r++) blocked.push(...blockers(r));
    const from = routes[plan.edge].nets[0].from.x;
    const to = routes[plan.edge].nets[1].to.x;
    // 往回走的反馈绕外侧，一眼能看出是回路；其余走最近的空档
    const outer = spec.edges[plan.edge].kind === 'feedback' && plan.c1 > plan.c2;
    let best = 0;
    let bestCost = Infinity;
    const channels = Array.from({ length: hi - lo + 1 }, (_, k) => lo + k);
    for (let x = -40 * LINE_GAP; x <= width + 40 * LINE_GAP; x += LINE_GAP / 2) {
      const outside = x < -20 || x > width + 20;
      if (outer && !outside) continue;
      if (!outside && blocked.some(([p, q]) => x > p && x < q)) continue;
      if (outside && x > -20 - LINE_GAP / 2 && x < 0) continue;
      if (!channels.every((c) => free(c, x))) continue;
      const cost = Math.abs(x - from) + Math.abs(x - to) + (outside && !outer ? 60 : 0);
      if (cost < bestCost) { best = x; bestCost = cost; }
    }
    s1.x = best;
    s2.x = best;
    for (const c of channels) usedX[c].push(best);
  }

  // —— 端口再排一次：前面按对端的位置排，绕行的线其实是从竖线那边过来的。
  // 只在同一侧已占的位置之间对调，画成直线的不动 ——
  const cameFrom = new Map<Stub, number>();
  for (const n of nets) for (const s of n.stubs) {
    const others = n.stubs.filter((o) => o !== s);
    cameFrom.set(s, others.reduce((sum, o) => sum + o.x, 0) / others.length);
  }
  for (const list of sides.values()) {
    const movable = list.filter((q) => !done.has(q.stub));
    const slots = movable.map((q) => q.stub.x).sort((x, y) => x - y);
    movable.sort((q, r) => (cameFrom.get(q.stub) as number) - (cameFrom.get(r.stub) as number) || q.stub.x - r.stub.x)
      .forEach((q, i) => { q.stub.x = slots[i]; });
  }

  // —— 车道：互不相交的横段可以共用一条，再交换车道顺序减少交叉 ——
  const laneCount: number[] = Array.from({ length: rowCount + 1 }, () => 0);
  for (let c = 0; c <= rowCount; c++) {
    const here = nets.filter((n) => n.channel === c);
    for (const n of here) {
      const xs = n.stubs.map((s) => s.x);
      n.x0 = Math.min(...xs);
      n.x1 = Math.max(...xs);
      const text = n.edges.length === 1 ? spec.edges[n.edges[0]].label : '';
      n.needsLane = n.x1 - n.x0 > 0.5 || Boolean(text);
      const want = text ? labelWidth(text) + 20 : 0;
      if (n.x1 - n.x0 < want) { const m = (n.x0 + n.x1) / 2; n.x0 = m - want / 2; n.x1 = m + want / 2; }
    }
    const active = here.filter((n) => n.needsLane).sort((a, b) => a.x1 - a.x0 - (b.x1 - b.x0) || a.x0 - b.x0);
    const lanes: Net[][] = [];
    for (const n of active) {
      let k = lanes.findIndex((lane) => lane.every((o) => n.x0 > o.x1 + 16 || n.x1 < o.x0 - 16));
      if (k < 0) { lanes.push([]); k = lanes.length - 1; }
      lanes[k].push(n);
    }
    // 竖线从上方下来时会穿过更靠上的车道，从下方上来则相反
    const crossings = (): number => {
      let sum = 0;
      lanes.forEach((lane, i) => lane.forEach((n) => n.stubs.forEach((s) => lanes.forEach((other, j) => {
        if (s.side === 'top' ? j < i : j > i) sum += other.filter((o) => s.x > o.x0 && s.x < o.x1).length;
      }))));
      return sum;
    };
    let score = crossings();
    for (let pass = 0, improved = true; improved && pass < 6; pass++) {
      improved = false;
      for (let i = 0; i < lanes.length; i++) for (let j = i + 1; j < lanes.length; j++) {
        [lanes[i], lanes[j]] = [lanes[j], lanes[i]];
        const next = crossings();
        if (next < score) { score = next; improved = true; } else [lanes[i], lanes[j]] = [lanes[j], lanes[i]];
      }
    }
    lanes.forEach((lane, i) => lane.forEach((n) => { n.lane = i; }));
    laneCount[c] = lanes.length;
  }

  // —— 纵向位置 ——
  const headingW = Math.max(width, HEADING_W);
  const titleLines = spec.title ? wrap(spec.title, SIZE.title, headingW) : [];
  const subtitleLines = spec.subtitle ? wrap(spec.subtitle, SIZE.note, headingW) : [];
  let y = titleLines.length * 28 + subtitleLines.length * 22 + (titleLines.length + subtitleLines.length > 0 ? 16 : 0);
  const laneTop: number[] = [];
  const rowY: number[] = [];
  for (let c = 0; c <= rowCount; c++) {
    const lanes = laneCount[c];
    const edgeBand = c === 0 || c === rowCount;
    if (outerChannel.has(c)) {
      if (c > 0) y += ZONE_PAD;
      const h = edgeBand ? (lanes > 0 ? lanes * LANE_H + 12 : 0) : Math.max(36, lanes * LANE_H + 16);
      laneTop[c] = y + (h - lanes * LANE_H) / 2;
      y += h;
      if (c < rowCount) y += ZONE_PAD + headH;
    } else {
      const h = Math.max(32, lanes * LANE_H + 16);
      laneTop[c] = y + (h - lanes * LANE_H) / 2;
      y += h;
    }
    if (c < rowCount) { rowY[c] = y; y += rowHeights[c]; }
  }
  for (const n of nodes) { n.y0 = rowY[n.rowTop]; n.y1 = n.y0 + rowHeights[n.rowTop]; }
  for (const z of zones) { z.y0 = rowY[z.rowTop] - ZONE_PAD - headH; z.y1 = rowY[z.rowBot] + rowHeights[z.rowBot] + ZONE_PAD; }
  const laneY = (n: Net): number => laneTop[n.channel] + (n.lane + 0.5) * LANE_H;
  for (const r of routes) if (r.direct) r.direct.y = rowY[r.direct.row] + rowHeights[r.direct.row] / 2;

  // —— 走线定稿：每条线的折点，交叉也按它数 ——
  const attach = (s: Stub): number => (s.side === 'top' ? (s.box as Box).y1 : (s.box as Box).y0);
  const lines = routes.map((r): Array<[number, number]> => {
    if (r.direct) return [[r.direct.x0, r.direct.y], [r.direct.x1, r.direct.y]];
    return r.nets.flatMap(({ net, from, to }): Array<[number, number]> => [
      ...(from.box ? [[from.x, attach(from)] as [number, number]] : []),
      ...(net.needsLane ? [[from.x, laneY(net)], [to.x, laneY(net)]] as Array<[number, number]> : []),
      ...(to.box ? [[to.x, attach(to)] as [number, number]] : []),
    ]);
  });

  // 绕到两侧的线也占宽度；带文字的横段已按文字宽度加长
  const spanX = [0, width, ...nets.flatMap((n) => [n.x0, n.x1, ...n.stubs.map((s) => s.x)])];
  const canvas = Math.ceil(Math.max(...spanX)) - Math.floor(Math.min(...spanX)) + PAD * 2;

  const detours = plans.filter((x) => spec.edges[x.edge].kind !== 'feedback' && !x.a.isZone && !x.b.isZone && x.a.rowTop === x.b.rowTop).length;
  return { crossings: countCrossings(lines), detours, canvas, limit, render: (staticNotes) => {

  // —— 标签：沿横段找没有别的竖线和标签的位置；找不到就改用编号 ——
  const labels: Label[] = [];
  const notes: string[] = [];
  const hits = (edge: number, net: Net, x: number, w: number): number => {
    const ly = laneY(net);
    const lo = x - w / 2 - 5;
    const hi = x + w / 2 + 5;
    let bad = 0;
    for (const o of nets) {
      if (o === net || o.channel !== net.channel) continue;
      const oy = o.needsLane ? laneY(o) : null;
      for (const s of o.stubs) {
        const crosses = oy === null || (s.side === 'top' ? oy >= ly : oy <= ly);
        if (crosses && s.x > lo && s.x < hi) bad += 1;
      }
      if (oy !== null && Math.abs(oy - ly) < 1 && o.x1 > lo && o.x0 < hi) bad += 1;
    }
    // 只是路过这个通道的走廊
    for (const k of corridors) {
      const c0 = Math.min(k.plan.c1, k.plan.c2);
      const c1 = Math.max(k.plan.c1, k.plan.c2);
      if (net.channel > c0 && net.channel < c1 && k.plan.edge !== edge && k.s1.x > lo && k.s1.x < hi) bad += 1;
    }
    for (const l of labels) if (Math.abs(l.y - ly) < LABEL_H && Math.abs(l.x - x) < (l.w + w) / 2 + 6) bad += 1;
    return bad;
  };
  const tryLabel = (edge: number, w: number): { x: number; y: number; bad: number } => {
    let best = { x: 0, y: 0, bad: Infinity };
    let bestCost = Infinity;
    for (const { net, from, to } of routes[edge].nets) {
      const lo = Math.min(from.x, to.x);
      const hi = Math.max(from.x, to.x);
      const mid = (lo + hi) / 2;
      // 横段够长时标签不盖住拐角；不够长就以中点为准
      const reach = Math.max(0, (hi - lo) / 2 - w / 2 - 10);
      for (let d = 0; d <= reach; d += 6) for (const x of d === 0 ? [mid] : [mid - d, mid + d]) {
        const bad = hits(edge, net, x, w);
        const cost = bad * 1000 + d + (hi - lo < w + 20 ? 100 : 0);
        if (cost < bestCost) { bestCost = cost; best = { x, y: laneY(net), bad }; }
      }
    }
    return best;
  };
  spec.edges.forEach((e, i) => {
    if (!e.label) return;
    const d = routes[i].direct;
    if (d) { labels.push({ edge: i, text: e.label, x: (d.x0 + d.x1) / 2, y: d.y, w: labelWidth(e.label) }); return; }
    const w = labelWidth(e.label);
    const spot = tryLabel(i, w);
    if (spot.bad === 0) { labels.push({ edge: i, text: e.label, x: spot.x, y: spot.y, w }); return; }
    const number = String(notes.length + 1);
    const badge = tryLabel(i, LABEL_H);
    notes.push(`${number}  ${e.label}`);
    labels.push({ edge: i, text: number, x: badge.x, y: badge.y, w: LABEL_H });
  });

  // ─────────────────────────── 输出 ───────────────────────────

  const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const f = (v: number): string => String(Math.round(v * 10) / 10);
  const text = (x: number, ty: number, s: string, size: number, fill: string, extra = ''): string =>
    `<text x="${f(x)}" y="${f(ty)}" font-size="${size}" fill="${fill}"${extra}>${esc(s)}</text>`;
  const middle = ' text-anchor="middle"';
  const bold = ' font-weight="600"';
  type Focus = { nodes: Set<string>; edges: Set<number> };
  const out: Array<string | ((focus?: Focus) => string)> = [];
  const dim = (svg: string, opacity: number) => `<g opacity="${opacity}">${svg}</g>`;

  let ty = 0;
  for (const l of titleLines) { ty += 22; out.push(text(width / 2, ty, l, SIZE.title, '#0f172a', middle + bold)); ty += 6; }
  for (const l of subtitleLines) { ty += 18; out.push(text(width / 2, ty, l, 15, '#475569', middle)); ty += 4; }

  /** 没有名字的分区分色没有含义，一律用中性色 */
  const colorOf = (zone: number) => (spec.tidy && !spec.zones[zone].title ? PLAIN : PALETTE[zone % PALETTE.length]);
  for (const z of zones) {
    const c = colorOf(z.zone);
    // 连线直接连到分区的，框要留着，否则线的一头是空的
    if (c === PLAIN && !spec.edges.some((e) => e.from === z.id || e.to === z.id)) continue;
    out.push(focus => `<rect x="${f(z.x0)}" y="${f(z.y0)}" width="${f(z.x1 - z.x0)}" height="${f(z.y1 - z.y0)}" rx="12" fill="${c.fill}" stroke="${c.stroke}" ${focus?.nodes.has(z.id) ? 'stroke-width="3"' : 'stroke-opacity="0.45"'}/>`);
  }

  // 线：转角用小圆弧
  const path = (pts: Array<[number, number]>): string => {
    const p = pts.filter((q, i) => i === 0 || Math.abs(q[0] - pts[i - 1][0]) > 0.3 || Math.abs(q[1] - pts[i - 1][1]) > 0.3);
    let d = `M${f(p[0][0])} ${f(p[0][1])}`;
    for (let i = 1; i < p.length; i++) {
      const [x, py] = p[i];
      const next = p[i + 1];
      const before = Math.hypot(x - p[i - 1][0], py - p[i - 1][1]);
      const after = next ? Math.hypot(next[0] - x, next[1] - py) : 0;
      const r = next ? Math.min(7, before / 2, after / 2) : 0;
      if (!next || r < 0.5) { d += `L${f(x)} ${f(py)}`; continue; }
      const ax = x - ((x - p[i - 1][0]) / before) * r;
      const ay = py - ((py - p[i - 1][1]) / before) * r;
      d += `L${f(ax)} ${f(ay)}Q${f(x)} ${f(py)} ${f(x + ((next[0] - x) / after) * r)} ${f(py + ((next[1] - py) / after) * r)}`;
    }
    return d;
  };
  spec.edges.forEach((e, i) => {
    const k = KINDS[e.kind];
    const d = path(lines[i]);
    out.push(focus => {
      const selected = focus?.edges.has(i);
      const stroke = selected ? k.width + 1.5 : k.width;
      const line = `<path d="${d}" fill="none" stroke="${k.color}" stroke-width="${stroke}"${k.dash ? ` stroke-dasharray="${k.dash}"` : ''} marker-end="url(#arrow-${e.kind})"/>`;
      return focus && !selected ? dim(line, 0.32) : line;
    });
  });

  for (const z of zones) {
    const c = PALETTE[z.zone % PALETTE.length];
    const cy = pairs ? z.y0 + 10 : rowY[z.rowTop] + rowHeights[z.rowTop] / 2 - (z.titleLines.length * 20) / 2;
    z.titleLines.forEach((l, i) => out.push(text(z.x0 + ZONE_PAD, cy + i * 20 + 15, l, 15, c.text, bold)));
  }
  for (const n of nodes) {
    const c = colorOf(n.zone);
    out.push(focus => {
      const selected = focus?.nodes.has(n.id);
      const box = `<rect x="${f(n.x0)}" y="${f(n.y0)}" width="${f(nodeW)}" height="${f(n.y1 - n.y0)}" rx="8" fill="#ffffff" stroke="${selected ? '#1d4ed8' : c.stroke}" stroke-width="${selected ? 3 : 1.5}"/>`;
      return focus && !selected ? dim(box, 0.42) : box;
    });
    const h = n.titleLines.length * 23 + (n.detailLines.length > 0 ? 4 + n.detailLines.length * 21 : 0);
    let ny = (n.y0 + n.y1) / 2 - h / 2;
    for (const l of n.titleLines) { out.push(text(center(n), ny + 17, l, SIZE.main, '#0f172a', middle + bold)); ny += 23; }
    ny += 4;
    for (const l of n.detailLines) { out.push(text(center(n), ny + 15, l, SIZE.note, '#475569', middle)); ny += 21; }
  }
  for (const l of labels) {
    const k = KINDS[spec.edges[l.edge].kind];
    const badge = `<rect x="${f(l.x - l.w / 2)}" y="${f(l.y - LABEL_H / 2)}" width="${f(l.w)}" height="${LABEL_H}" rx="10" fill="#ffffff" stroke="${k.color}" stroke-opacity="0.5"/>` +
      text(l.x, l.y + 5, l.text, SIZE.small, k.color === '#94a3b8' ? '#475569' : k.color, middle);
    out.push(focus => focus && !focus.edges.has(l.edge) ? dim(badge, 0.7) : badge);
  }

  // 图下：编号说明，然后是图例（只列用到的线型，且多于一种时才列）
  let bottom = y + 8;
  const noteCols = Math.max(1, Math.floor(width / 260));
  let notesRight = 0;
  for (let i = 0; i < notes.length; i += noteCols) {
    bottom += 24;
    notes.slice(i, i + noteCols).forEach((n, k) => {
      const x = (width / noteCols) * k + 4;
      notesRight = Math.max(notesRight, x + textWidth(n, SIZE.small));
      out.push(text(x, bottom, n, SIZE.small, '#475569'));
    });
  }
  const kinds = (Object.keys(KINDS) as DiagramEdgeKind[]).filter((k) => spec.edges.some((e) => e.kind === k));
  if (kinds.length > 1) {
    const legendCols = Math.max(1, Math.floor(width / 140));
    kinds.forEach((kind, i) => {
      if (i % legendCols === 0) bottom += i === 0 ? 28 : 24;
      const k = KINDS[kind];
      const x = (i % legendCols) * 140 + 4;
      out.push(`<path d="M${x} ${f(bottom - 5)}L${x + 40} ${f(bottom - 5)}" fill="none" stroke="${k.color}" stroke-width="${k.width}"${k.dash ? ` stroke-dasharray="${k.dash}"` : ''} marker-end="url(#arrow-${kind})"/>`);
      out.push(text(x + 50, bottom, k.name, SIZE.small, '#475569'));
    });
  }

  // 图名、编号说明可能比内容宽，画布要一并容纳
  const headHalf = Math.max(widest([titleLines], SIZE.title), widest([subtitleLines], SIZE.note)) / 2;
  const xs = [0, width, width / 2 - headHalf, width / 2 + headHalf, notesRight, ...nets.flatMap((n) => n.stubs.map((s) => s.x)), ...labels.flatMap((l) => [l.x - l.w / 2, l.x + l.w / 2])];
  const pad = PAD;
  const left = Math.floor(Math.min(...xs) - pad);
  const w = Math.ceil(Math.max(...xs) + pad) - left;
  if (staticNotes) {
    spec.views?.forEach((view, i) => {
      const caption = `${i + 1}. ${view.title}${view.note ? ' · ' + view.note : ''}`;
      bottom += 8;
      for (const line of wrap(caption, 14, w - pad * 2)) {
        bottom += 21;
        out.push(text(left + pad, bottom, line, 14, '#334155'));
      }
    });
  }
  const h = Math.ceil(bottom + pad * 2);
  const markers = kinds.map((k) =>
    `<marker id="arrow-${k}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L10 5L0 10z" fill="${KINDS[k].color}"/></marker>`).join('');
  const header = `<svg viewBox="${left} ${-pad} ${w} ${h}" font-family="${FONT}">` +
    (spec.title ? `<title>${esc(spec.title)}</title>` : '') + (markers ? `<defs>${markers}</defs>` : '') +
    `<rect x="${left}" y="${-pad}" width="${w}" height="${h}" fill="#ffffff"/>`;
  return view => {
    const focus = view && { nodes: new Set(view.focusNodes), edges: new Set(view.focusEdges) };
    if (focus) for (const index of focus.edges) {
      const edge = spec.edges[index];
      focus.nodes.add(edge.from);
      focus.nodes.add(edge.to);
    }
    return header + out.map(part => typeof part === 'string' ? part : part(focus)).join('') + '</svg>';
  };
  } };
}
