/**
 * 图示的统一入口与非关系图图型的排版。
 *
 * 为什么需要：只有“分区框 + 连线”一种图型时，时间推进、方案对照、逐项检查都会被画成同一张框线图。
 * 这里按内容结构提供多种图型，模型只选图型、填内容，坐标仍全部由代码计算：
 *  - relation：分区、节点和连线，排版在 diagramLayout.ts；type 缺省时就是它
 *  - timeline：按先后推进的阶段，可带进入下一阶段的条件
 *  - compare ：同一组维度下比较几个对象
 *  - checks  ：依次通过的检查，各关写不通过的去向，个别可留空
 *  - cycle   ：首尾相接、反复进行的环节
 *
 * 宽度随内容收缩：先按上限折行，再把框收到最长的一行，同类的框始终等宽。整张图不超过正文栏宽，
 * 字号各图型共用一套（SIZE），成品按原尺寸显示，所以各图的字看起来一样大。
 * 新图型以中性灰为底，颜色只表示含义：蓝＝主线或重点，琥珀＝条件，红＝不通过，绿＝通过。
 * 前后端共用，不能引用 Node 内置模块。输出仍要经过 svgSanitize.ts。
 */
import { CANVAS_W, clip, FONT, HEADING_W, layoutDiagram, obj, PAD, parseDiagramSpec, SIZE, str, textWidth, widest, wrap, type DiagramSpec, visualLength } from './diagramLayout.ts';
import { SvgRejectedError } from './svgSanitize.ts';

interface Heading { title: string; subtitle: string }
export interface TimelineSpec extends Heading { type: 'timeline'; stages: Array<{ title: string; time: string; points: string[]; gate: string }> }
export interface CompareSpec extends Heading { type: 'compare'; columns: string[]; rows: Array<{ title: string; cells: string[] }>; highlight: string }
export interface ChecksSpec extends Heading { type: 'checks'; checks: Array<{ title: string; detail: string; fail: string }>; result: string }
export interface CycleSpec extends Heading { type: 'cycle'; steps: Array<{ title: string; detail: string }>; center: string }
export type FigureSpec = DiagramSpec | TimelineSpec | CompareSpec | ChecksSpec | CycleSpec;
export type FigureType = 'relation' | 'timeline' | 'compare' | 'checks' | 'cycle';

export const FIGURE_NAMES: Record<FigureType, string> = {
  relation: '关系图', timeline: '时间线', compare: '对照表', checks: '逐项检查', cycle: '循环图',
};

/** 各图型的主字段 */
export const MAIN_FIELD: Record<FigureType, string> = { relation: 'zones', timeline: 'stages', compare: 'rows', checks: 'checks', cycle: 'steps' };

export const figureType = (spec: FigureSpec): FigureType => ('type' in spec ? spec.type : 'relation');

/** 图里所有要显示的文字；用来核对数字是否出自正文，不含 id 等内部字段 */
export function figureTexts(spec: FigureSpec): string[] {
  const head = [spec.title, spec.subtitle];
  if (!('type' in spec)) {
    return [...head, ...spec.edges.map((e) => e.label), ...spec.zones.flatMap((z) => [z.title, ...z.nodes.flatMap((n) => [n.title, n.detail])])];
  }
  switch (spec.type) {
    case 'timeline': return [...head, ...spec.stages.flatMap((s) => [s.title, s.time, ...s.points, s.gate])];
    case 'compare': return [...head, ...spec.columns, ...spec.rows.flatMap((r) => [r.title, ...r.cells])];
    case 'checks': return [...head, ...spec.checks.flatMap((c) => [c.title, c.detail, c.fail]), spec.result];
    case 'cycle': return [...head, ...spec.steps.flatMap((s) => [s.title, s.detail]), spec.center];
  }
}

// ─────────────────────────── 输入校验 ───────────────────────────

/** 说明类文字的硬上限。会自动换行，放得比提示里的建议长度宽：聊天里没有重试机会，略长不该整张画不出来 */
export const PROSE = 60;

/** 模型偶尔用图型名多包一层：{"checks":{"checks":[…],"result":"…"},"title":"…"}。拆开并补上 type */
function unwrapType(root: Record<string, unknown>): Record<string, unknown> {
  const type = (Object.keys(MAIN_FIELD) as FigureType[]).find((t) => Array.isArray(obj(root[t])[MAIN_FIELD[t]]));
  return type ? { ...root, ...obj(root[type]), type } : root;
}

/** 归一化并校验；所有问题一次列全，让模型一轮改完。接受对象或 JSON 字符串；trim 见 parseDiagramSpec */
export function parseFigureSpec(raw: unknown, label = '', trim = false): FigureSpec {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { throw reject([`${label}diagram 不是合法的 JSON`]); }
  }
  const root = unwrapType(obj(data));
  // 模型偶尔漏写 type：各图型的主字段互不相同，可以据此判断
  const type = str(root.type) || (Object.keys(MAIN_FIELD) as FigureType[]).find((t) => Array.isArray(root[MAIN_FIELD[t]])) || 'relation';
  if (type === 'relation') return parseDiagramSpec(data, label, trim);

  const errors: string[] = [];
  /** 取一段文字并检查字数；required 时不能为空 */
  const take = (v: unknown, max: number, where: string, required = false): string => {
    const text = trim ? clip(str(v), max) : str(v);
    if (required && !text) errors.push(`${where}不能为空`);
    if (visualLength(text) > max) errors.push(`${where}「${text.slice(0, 12)}…」超过 ${max} 个字，请缩短`);
    return text;
  };
  /** 取一个数组并检查个数；超出的部分不再逐项检查 */
  const list = (v: unknown, min: number, max: number, where: string): unknown[] => {
    const items = Array.isArray(v) ? v : [];
    if (items.length < min || items.length > max) errors.push(`${where}要有 ${min}–${max} 个，现在是 ${items.length} 个`);
    return items.slice(0, max);
  };
  const head = { title: take(root.title, 40, '图名'), subtitle: take(root.subtitle, 60, '副标题') };

  let spec: FigureSpec;
  if (type === 'timeline') {
    spec = {
      type, ...head,
      stages: list(root.stages, 2, 6, 'stages（阶段）').map((s, i) => {
        const o = obj(s);
        const at = `第 ${i + 1} 个阶段的`;
        return {
          title: take(o.title, 16, at + ' title', true),
          time: take(o.time, 16, at + ' time'),
          points: (o.points === undefined ? [] : list(o.points, 0, 4, at + ' points')).map((p) => take(p, PROSE, at + '要点')).filter(Boolean),
          gate: take(o.gate, PROSE, at + ' gate'),
        };
      }),
    };
  } else if (type === 'compare') {
    // 把“维度”这一列也算进来的：每行的单元格都正好少一个，且第一列名就是“维度”之类，去掉它
    turnTable(root);
    const names = Array.isArray(root.columns) ? root.columns : [];
    const counts = (Array.isArray(root.rows) ? root.rows : []).map((r) => (Array.isArray(obj(r).cells) ? obj(r).cells as unknown[] : []).length);
    const extra = names.length > 2 && /^(?:比较|对比)?(?:维度|项目|方面|指标)$/.test(str(names[0])) && counts.length > 0 && counts.every((n) => n === names.length - 1);
    const columns = list(extra ? names.slice(1) : root.columns, 2, 4, 'columns（比较对象）').map((c, i) => take(c, 16, `第 ${i + 1} 列的名称`, true));
    // 重点列按列名指定；对不上列名就不突出，不为一个可选字段退回整张图
    const marked = trim ? clip(str(root.highlight), 16) : str(root.highlight);
    const highlight = columns.includes(marked) ? marked : '';
    spec = {
      type, ...head, columns, highlight,
      rows: list(root.rows, 2, 7, 'rows（比较维度）').map((r, i) => {
        const o = obj(r);
        const given = Array.isArray(o.cells) ? o.cells : [];
        // 把行名又写进了第一格：多出来的那一格与行名相同，去掉
        const cells = (given.length === columns.length + 1 && str(given[0]) === str(o.title) ? given.slice(1) : given).map((c) => take(c, PROSE, `第 ${i + 1} 行的单元格`));
        if (cells.length !== columns.length) errors.push(`第 ${i + 1} 行有 ${cells.length} 个单元格，应与 columns 一样是 ${columns.length} 个`);
        return { title: take(o.title, 24, `第 ${i + 1} 行的 title`, true), cells };
      }),
    };
  } else if (type === 'checks') {
    spec = {
      type, ...head,
      checks: list(root.checks, 2, 8, 'checks（检查项）').map((c, i) => {
        const o = obj(c);
        const at = `第 ${i + 1} 项检查的`;
        return { title: take(o.title, 20, at + ' title', true), detail: take(o.detail, PROSE, at + ' detail'), fail: take(NO_FAIL.test(str(o.fail)) ? '' : o.fail, PROSE, at + ' fail（不通过的去向）') };
      }),
      result: take(root.result, PROSE, 'result（全部通过后的结果）', true),
    };
    // 个别步骤本来就没有“不通过”的情形，可以留空；超过三分之一（至少两项）都没有就不是检查，应换图型
    const gates = spec.checks.filter((c) => c.fail).length;
    if (!gates) errors.push('checks 至少要有一项写 fail（不通过的去向）；没有的话改用 timeline');
    else if (spec.checks.length - gates > Math.max(1, spec.checks.length / 3)) errors.push(`checks 只有 ${gates} 项写了 fail（不通过的去向），其余没有，说明这些不是依次过关的检查；事项清单改用 compare 或 relation，或者不画`);
  } else if (type === 'cycle') {
    spec = {
      type, ...head,
      steps: list(root.steps, 3, 6, 'steps（环节）').map((s, i) => {
        const o = obj(s);
        return { title: take(o.title, 14, `第 ${i + 1} 个环节的 title`, true), detail: take(o.detail, PROSE, `第 ${i + 1} 个环节的 detail`) };
      }),
      center: take(root.center, 24, 'center'),
    };
  } else {
    throw reject([`${label}不支持的图型「${type.slice(0, 20)}」，可用：${Object.keys(FIGURE_NAMES).join('、')}`]);
  }
  if (errors.length > 0) throw reject(errors.slice(0, 12).map((e) => label + e));
  return spec;
}

/** 比较对象 5–7 个、维度 2–4 个：一行放不下这么多列，行列对调，内容一字不改。名称太长或格数不齐的不动，由后面的校验说明 */
function turnTable(root: Record<string, unknown>): void {
  const columns = Array.isArray(root.columns) ? root.columns.map(str) : [];
  const rows = Array.isArray(root.rows) ? root.rows.map(obj) : [];
  const even = rows.every((r) => Array.isArray(r.cells) && r.cells.length === columns.length);
  if (columns.length < 5 || columns.length > 7 || rows.length < 2 || rows.length > 4 || !even || columns.some((c) => visualLength(c) > 24)) return;
  root.columns = rows.map((r) => str(r.title));
  root.rows = columns.map((title, i) => ({ title, cells: rows.map((r) => (r.cells as unknown[])[i]) }));
  root.highlight = '';
}

/** 模型用“无”之类填空，意思就是没有不通过的去向 */
const NO_FAIL = /^(?:无|没有|不适用|暂无|[-—/]+|n\/?a)$/i;

function reject(errors: string[]): SvgRejectedError {
  return new SvgRejectedError(`图示未通过校验，请按下面的提示修改后重新调用：\n${errors.map((e, i) => `${i + 1}. ${e}`).join('\n')}`, errors);
}

// ─────────────────────────── 绘图零件 ───────────────────────────

/** 内容区宽度的上限；实际宽度由各图型按文字算出 */
const MAX_WIDTH = CANVAS_W - PAD * 2;
const INK = '#0f172a';
const MUTED = '#475569';
const LINE = '#cbd5e1';
const SOFT = '#f8fafc';
const MAIN = { fill: '#eff6ff', stroke: '#2563eb', text: '#1e40af' };
const GATE = { fill: '#fffbeb', stroke: '#d97706', text: '#92400e' };
const FAIL = { fill: '#fef2f2', stroke: '#dc2626', text: '#991b1b' };
const PASS = { fill: '#f0fdf4', stroke: '#16a34a', text: '#166534' };

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const f = (v: number): string => String(Math.round(v * 10) / 10);
const lineHeight = (size: number): number => Math.round(size * 1.4);

interface TextStyle { size: number; fill: string; bold?: boolean; middle?: boolean }

/** 从 top 往下逐行写字，返回写完后的纵坐标 */
function write(out: string[], lines: string[], x: number, top: number, s: TextStyle): number {
  const lh = lineHeight(s.size);
  lines.forEach((l, i) => out.push(
    `<text x="${f(x)}" y="${f(top + i * lh + s.size)}" font-size="${s.size}" fill="${s.fill}"${s.middle ? ' text-anchor="middle"' : ''}${s.bold ? ' font-weight="600"' : ''}>${esc(l)}</text>`));
  return top + lines.length * lh;
}
const heightOf = (lines: string[], size: number): number => lines.length * lineHeight(size);
const box = (x: number, y: number, w: number, h: number, fill: string, stroke: string, rx = 8): string =>
  `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`;
const arrow = (d: string, color: string, id: string): string =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="2" marker-end="url(#${id})"/>`;
const marker = (id: string, color: string): string =>
  `<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L10 5L0 10z" fill="${color}"/></marker>`;

/** 标题和主体内容合成一份 SVG；内容占横向 0–width，draw 从给定纵坐标开始画，返回底边 */
function frame(spec: Heading, width: number, draw: (out: string[], top: number) => number): string {
  const out: string[] = [];
  const mid = width / 2;
  const headingW = Math.max(width, HEADING_W);
  const title = wrap(spec.title, SIZE.title, headingW);
  const subtitle = wrap(spec.subtitle, SIZE.note, headingW);
  let y = write(out, title, mid, 0, { size: SIZE.title, fill: INK, bold: true, middle: true });
  if (subtitle.length) y = write(out, subtitle, mid, y + 2, { size: SIZE.note, fill: MUTED, middle: true });
  const bottom = draw(out, y > 0 ? y + 22 : 0);
  // 标题比内容宽时画布向两侧等量加宽，内容仍居中，框不会被标题撑宽
  const over = Math.max(0, Math.ceil((Math.max(widest([title], SIZE.title), widest([subtitle], SIZE.note)) - width) / 2));
  const left = -PAD - over;
  const w = Math.ceil(width) + (PAD + over) * 2;
  const h = Math.ceil(bottom + PAD * 2);
  return `<svg viewBox="${left} ${-PAD} ${w} ${h}" font-family="${FONT}">` +
    (spec.title ? `<title>${esc(spec.title)}</title>` : '') +
    `<defs>${marker('arrow-main', MAIN.stroke)}${marker('arrow-fail', FAIL.stroke)}</defs>` +
    `<rect x="${left}" y="${-PAD}" width="${w}" height="${h}" fill="#ffffff"/>${out.join('')}</svg>`;
}

// ─────────────────────────── 各图型 ───────────────────────────

/** 时间线：横轴串起各阶段，阶段之间的菱形表示进入下一阶段的条件；一行放不下就分成两行，序号接着数 */
function layoutTimeline(spec: TimelineSpec): string {
  const n = spec.stages.length;
  const gap = 24;
  // 每行最多 4 个，再多每个框只剩四五个字宽
  const perRow = n <= 4 ? n : Math.ceil(n / 2);
  const split = perRow < n;
  // 单框封顶 280：各框等宽，一句长话若不折行，会把其余的短框也撑空。分行时行尾多留一段放菱形
  const maxW = Math.min(280, (MAX_WIDTH - gap * (split ? perRow : perRow - 1)) / perRow);
  const inner = maxW - 24;
  const cols = spec.stages.map((s) => ({
    time: wrap(s.time, SIZE.small, maxW),
    title: wrap(s.title, SIZE.main, inner),
    points: s.points.map((p) => wrap(p, SIZE.note, inner - 14)),
    gate: s.gate ? wrap(s.gate, SIZE.note, inner) : [],
  }));
  // 各阶段等宽，取所有阶段里最长的一行；下限保证横轴上的序号和菱形不挤
  const w = Math.min(maxW, Math.max(
    112,
    widest(cols.map((c) => c.time), SIZE.small),
    24 + widest(cols.map((c) => c.title), SIZE.main),
    38 + widest(cols.flatMap((c) => c.points), SIZE.note),
    24 + widest(cols.map((c) => c.gate), SIZE.note),
  ));
  const width = perRow * w + (split ? perRow : perRow - 1) * gap;
  return frame(spec, width, (out, top) => {
    let rowTop = top;
    for (let start = 0; start < n; start += perRow) {
      const row = cols.slice(start, start + perRow);
      const timeH = Math.max(...row.map((c) => heightOf(c.time, SIZE.small)));
      const axis = rowTop + timeH + 18;
      const cardTop = axis + 26;
      const bodyH = Math.max(...row.map((c) => heightOf(c.title, SIZE.main) + c.points.reduce((h, p) => h + 6 + heightOf(p, SIZE.note), 0))) + 28;
      const gateH = Math.max(...row.map((c) => (c.gate.length ? heightOf(c.gate, SIZE.note) + 20 + 20 : 0)));
      // 后面还有一行时，横轴画到行尾的菱形之后，表示没有结束
      const axisEnd = start + perRow < n ? width : row.length * w + (row.length - 1) * gap;

      out.push(arrow(`M0 ${f(axis)}L${f(axisEnd)} ${f(axis)}`, MAIN.stroke, 'arrow-main'));
      row.forEach((c, k) => {
        const i = start + k;
        const x = k * (w + gap);
        const mid = x + w / 2;
        write(out, c.time, mid, rowTop + timeH - heightOf(c.time, SIZE.small), { size: SIZE.small, fill: MAIN.text, bold: true, middle: true });
        out.push(`<circle cx="${f(mid)}" cy="${f(axis)}" r="12" fill="${MAIN.stroke}"/>`);
        write(out, [String(i + 1)], mid, axis - 9, { size: SIZE.small, fill: '#ffffff', bold: true, middle: true });
        out.push(box(x, cardTop, w, bodyH, SOFT, LINE));
        let y = write(out, c.title, x + 12, cardTop + 12, { size: SIZE.main, fill: INK, bold: true });
        for (const p of c.points) {
          out.push(`<circle cx="${f(x + 16)}" cy="${f(y + 15)}" r="2.5" fill="${MUTED}"/>`);
          y = write(out, p, x + 26, y + 6, { size: SIZE.note, fill: MUTED });
        }
        if (c.gate.length) {
          const gy = cardTop + bodyH + 10;
          out.push(box(x, gy, w, gateH - 10, GATE.fill, GATE.stroke));
          const ty = write(out, ['进入下一阶段的条件'], x + 12, gy + 5, { size: SIZE.small, fill: GATE.text, bold: true });
          write(out, c.gate, x + 12, ty, { size: SIZE.note, fill: GATE.text });
          // 菱形落在本阶段与下一阶段之间；最后一个阶段没有下一段，不画
          if (i < n - 1) {
            const d = x + w + (k === perRow - 1 ? gap / 2 - 6 : gap / 2);
            out.push(`<path d="M${f(d)} ${f(axis - 9)}L${f(d + 9)} ${f(axis)}L${f(d)} ${f(axis + 9)}L${f(d - 9)} ${f(axis)}z" fill="${GATE.fill}" stroke="${GATE.stroke}" stroke-width="2"/>`);
          }
        }
      });
      rowTop = cardTop + bodyH + gateH + 28;
    }
    return rowTop - 28;
  });
}

/** 对照表：行是维度、列是对象，重点列用蓝色 */
function layoutCompare(spec: CompareSpec): string {
  // 先按上限折行，再收缩：首列贴合最长的维度名，其余各列等宽
  // 行名是英文论文名之类的长名称时，首列放宽，免得折成很多行
  // 行名里有一个英文长词就放不下时也放宽，免得从单词中间断开
  const longest = Math.max(0, ...spec.rows.flatMap((r) => r.title.match(/[A-Za-z0-9_.%+\-/]+/g) ?? []).map((x) => textWidth(x, SIZE.main)));
  const firstMax = spec.rows.some((r) => visualLength(r.title) > 12) || longest > 108 ? Math.min(240, Math.max(200, Math.ceil(longest) + 20)) : 128;
  const colMax = Math.min(320, (MAX_WIDTH - firstMax) / spec.columns.length);
  const heads = spec.columns.map((c) => wrap(c, SIZE.main, colMax - 28));
  const rows = spec.rows.map((r) => {
    const title = wrap(r.title, SIZE.main, firstMax - 20);
    const cells = r.cells.map((c) => wrap(c, SIZE.main, colMax - 28));
    return { title, cells, h: Math.max(heightOf(title, SIZE.main), ...cells.map((c) => heightOf(c, SIZE.main))) + 22 };
  });
  const first = 20 + widest(rows.map((r) => r.title), SIZE.main, firstMax - 20);
  const w = 28 + Math.min(colMax - 28, Math.max(72, widest(heads, SIZE.main), widest(rows.flatMap((r) => r.cells), SIZE.main)));
  const width = first + w * spec.columns.length;
  return frame(spec, width, (out, top) => {
    const headH = Math.max(...heads.map((h) => heightOf(h, SIZE.main))) + 22;
    const bottom = top + headH + rows.reduce((h, r) => h + r.h, 0);
    out.push(`<rect x="0" y="${f(top)}" width="${f(width)}" height="${f(headH)}" fill="#f1f5f9"/>`);
    spec.columns.forEach((c, i) => {
      if (c === spec.highlight) out.push(box(first + i * w, top, w, bottom - top, MAIN.fill, MAIN.stroke));
    });
    heads.forEach((h, i) => write(out, h, first + i * w + 14, top + (headH - heightOf(h, SIZE.main)) / 2,
      { size: SIZE.main, fill: spec.columns[i] === spec.highlight ? MAIN.text : INK, bold: true }));
    let y = top + headH;
    rows.forEach((r) => {
      out.push(`<path d="M0 ${f(y)}L${f(width)} ${f(y)}" fill="none" stroke="${LINE}" stroke-width="1"/>`);
      write(out, r.title, 4, y + (r.h - heightOf(r.title, SIZE.main)) / 2, { size: SIZE.main, fill: MUTED, bold: true });
      r.cells.forEach((c, i) => write(out, c, first + i * w + 14, y + (r.h - heightOf(c, SIZE.main)) / 2, { size: SIZE.main, fill: INK }));
      y += r.h;
    });
    return bottom;
  });
}

/** 逐项检查：左列自上而下依次通过，每一关不通过时向右离开 */
function layoutChecks(spec: ChecksSpec): string {
  // 上限不宜再宽：同列等宽，一句长话会把其余的短框也撑空
  const leftMax = 360;
  const rightMax = 260;
  const items = spec.checks.map((c) => ({
    title: wrap(c.title, SIZE.main, leftMax - 72),
    detail: c.detail ? wrap(c.detail, SIZE.note, leftMax - 72) : [],
    fail: c.fail ? wrap(c.fail, SIZE.note, rightMax - 28) : [],
  }));
  // 左列、右列各自等宽。结果框与左列同宽，但长结论最多把左列撑到 300，再长就折行
  const left = Math.min(leftMax, Math.max(
    160,
    72 + Math.max(widest(items.map((c) => c.title), SIZE.main), widest(items.map((c) => c.detail), SIZE.note)),
    Math.min(300, 32 + widest([[spec.result]], SIZE.main)),
  ));
  const right = Math.min(rightMax, Math.max(96, 28 + widest(items.map((c) => c.fail), SIZE.note)));
  // 两列之间留出箭头和“不通过”三个字的位置
  const rx = left + 104;
  return frame(spec, rx + right, (out, top) => {
    const mid = left / 2;
    const gap = 38;
    let y = top;
    items.forEach(({ title, detail, fail }, i) => {
      const textH = heightOf(title, SIZE.main) + heightOf(detail, SIZE.note);
      const h = Math.max(textH, heightOf(fail, SIZE.note)) + 24;
      const cy = y + h / 2;
      out.push(box(0, y, left, h, SOFT, LINE));
      out.push(`<circle cx="28" cy="${f(cy)}" r="13" fill="${MAIN.stroke}"/>`);
      write(out, [String(i + 1)], 28, cy - 9.5, { size: SIZE.small, fill: '#ffffff', bold: true, middle: true });
      const ty = write(out, title, 56, cy - textH / 2, { size: SIZE.main, fill: INK, bold: true });
      write(out, detail, 56, ty, { size: SIZE.note, fill: MUTED });
      if (fail.length) {
        out.push(arrow(`M${f(left)} ${f(cy)}L${f(rx - 2)} ${f(cy)}`, FAIL.stroke, 'arrow-fail'));
        write(out, ['不通过'], (left + rx) / 2 - 4, cy - 24, { size: SIZE.small, fill: FAIL.text, middle: true });
        out.push(box(rx, y, right, h, FAIL.fill, FAIL.stroke));
        write(out, fail, rx + 14, cy - heightOf(fail, SIZE.note) / 2, { size: SIZE.note, fill: FAIL.text });
      }
      out.push(arrow(`M${f(mid)} ${f(y + h)}L${f(mid)} ${f(y + h + gap - 2)}`, MAIN.stroke, 'arrow-main'));
      if (fail.length) write(out, ['通过'], mid + 12, y + h + gap / 2 - 11, { size: SIZE.small, fill: MAIN.text });
      y += h + gap;
    });
    const result = wrap(spec.result, SIZE.main, left - 32);
    const h = heightOf(result, SIZE.main) + 24;
    out.push(box(0, y, left, h, PASS.fill, PASS.stroke));
    write(out, result, mid, y + 12, { size: SIZE.main, fill: PASS.text, bold: true, middle: true });
    return y + h;
  });
}

/** 循环图：环节沿椭圆顺时针排列，箭头走椭圆弧，中间写循环的作用 */
function layoutCycle(spec: CycleSpec): string {
  const maxW = 200;
  const n = spec.steps.length;
  const items = spec.steps.map((s) => {
    const title = wrap(s.title, SIZE.main, maxW - 52);
    const detail = s.detail ? wrap(s.detail, SIZE.note, maxW - 24) : [];
    return { title, detail, h: heightOf(title, SIZE.main) + (detail.length ? 4 + heightOf(detail, SIZE.note) : 0) + 22 };
  });
  // 各环节等宽；标题前有序号圆点，要多留 28
  const w = Math.min(maxW, Math.max(112, 52 + widest(items.map((s) => s.title), SIZE.main), 24 + widest(items.map((s) => s.detail), SIZE.note)));
  const maxH = Math.max(...items.map((i) => i.h));
  // 横向半径跟着框宽走，左右相邻的框之间留出箭头的长度
  const a = w + 95;
  // 上下相邻的两个框最近时纵向相距 b，留出箭头的长度
  const b = Math.max(130, maxH + 64);
  const angle = (i: number): number => -Math.PI / 2 + (i * 2 * Math.PI) / n;
  // 环节数不是 4 时，最靠边的框不在椭圆的左右端点上，按实际位置算半宽
  const cx = a * Math.max(...items.map((_, i) => Math.abs(Math.cos(angle(i))))) + w / 2;
  return frame(spec, cx * 2, (out, top) => {
    const cy = top + maxH / 2 + b;
    const point = (t: number): [number, number] => [cx + a * Math.cos(t), cy + b * Math.sin(t)];
    const inside = (i: number, [x, y]: [number, number], margin: number): boolean => {
      const [bx, by] = point(angle(i));
      return Math.abs(x - bx) < w / 2 + margin && Math.abs(y - by) < items[i].h / 2 + margin;
    };
    let bottom = 0;
    items.forEach((_, i) => {
      // 只保留两个框之间露在外面的那段弧
      const next = (i + 1) % n;
      const pts: Array<[number, number]> = [];
      for (let k = 0; k <= 120; k++) {
        const p = point(angle(i) + ((2 * Math.PI) / n) * (k / 120));
        if (!inside(i, p, 2) && !inside(next, p, 5)) pts.push(p);
      }
      // 环节数为奇数时弧线会低于最下面的框，画布要把它包进去
      bottom = Math.max(bottom, ...pts.map(([, y]) => y));
      out.push(arrow(pts.map(([x, y], k) => (k ? 'L' : 'M') + f(x) + ' ' + f(y)).join(''), MAIN.stroke, 'arrow-main'));
    });
    items.forEach((s, i) => {
      const [x, y] = point(angle(i));
      const y0 = y - s.h / 2;
      bottom = Math.max(bottom, y0 + s.h);
      out.push(box(x - w / 2, y0, w, s.h, SOFT, LINE));
      // 序号跟在标题前面，标题居中时一起居中
      const titleW = Math.max(...s.title.map((l) => textWidth(l, SIZE.main)));
      const start = x - (titleW + 28) / 2;
      out.push(`<circle cx="${f(start + 10)}" cy="${f(y0 + 11 + heightOf(s.title, SIZE.main) / 2)}" r="10" fill="${MAIN.stroke}"/>`);
      write(out, [String(i + 1)], start + 10, y0 + 1 + heightOf(s.title, SIZE.main) / 2, { size: SIZE.small, fill: '#ffffff', bold: true, middle: true });
      const ty = write(out, s.title, start + 28, y0 + 11, { size: SIZE.main, fill: INK, bold: true });
      write(out, s.detail, x, ty + 4, { size: SIZE.note, fill: MUTED, middle: true });
    });
    if (spec.center) {
      const lines = wrap(spec.center, SIZE.main, 200);
      write(out, lines, cx, cy - heightOf(lines, SIZE.main) / 2, { size: SIZE.main, fill: MAIN.text, bold: true, middle: true });
    }
    return bottom;
  });
}

/** 排版并输出 SVG 源码（未净化）；调用方应接着走 sanitizeSvg */
export function layoutFigure(spec: FigureSpec): string {
  if (!('type' in spec)) return layoutDiagram(spec);
  switch (spec.type) {
    case 'timeline': return layoutTimeline(spec);
    case 'compare': return layoutCompare(spec);
    case 'checks': return layoutChecks(spec);
    case 'cycle': return layoutCycle(spec);
  }
}

/** 从模型给的 JSON 直接得到 SVG 源码；不合格抛 SvgRejectedError */
export function figureToSvg(raw: unknown, label = '', trim = false): string {
  return layoutFigure(parseFigureSpec(raw, label, trim));
}
