/**
 * SVG 产物的服务端净化与校验（create_artifact 的 svg 格式）。
 *
 * 为什么必须由代码做、不能靠提示词：SVG 里可以夹 <script>、事件属性、外部图片和样式引用。
 * 浏览器用 <img> 渲染 SVG 时不会执行脚本，但文件被单独打开、被别处引用时就不一定了，
 * 所以这里不是“检查一下”，而是**解析 → 按白名单重建 → 再序列化**：输出里只可能出现白名单里的元素和属性，
 * 模型写了什么危险内容都带不过来。
 *
 * 分两类问题：
 *  - 拒绝（抛 SvgRejectedError，原因原样退给模型让它改了重试）：语法不合法、用了不支持的元素、缺 viewBox、
 *    路径数据含非法字符、引用外部地址等。
 *  - 警告（不拒绝，随结果返回）：忽略了不支持的属性、引用了不存在的 id、文字估计超出画布。
 *    布局类问题宁可提示也不硬拒，避免估算不准造成误杀。
 *
 * 只在服务端使用；不做 SVG 渲染，也不判断“好不好看”。
 */

export class SvgRejectedError extends Error {
  /** 逐条原因（不含“请按下面的提示修改”这类抬头），多张图汇总时使用 */
  errors: string[];
  constructor(message: string, errors: string[] = []) {
    super(message);
    this.name = 'SvgRejectedError';
    this.errors = errors;
  }
}

/** sanitizeSvg 的可选项；不传时行为与独立 SVG 产物一致 */
export interface SvgSanitizeOptions {
  /** 嵌入 HTML 时使用：所有 id 及其引用加上这个前缀，避免同一页里多张图互相串用 */
  idPrefix?: string;
  /** 给每条错误和警告加的前缀，例如“第 2 张图（id=flow）：” */
  label?: string;
}

export interface SvgSanitizeResult {
  /** 重建后的 SVG 源码（带 xmlns，根上写明 viewBox 与 width / height） */
  svg: string;
  width: number;
  height: number;
  warnings: string[];
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_CHARS = 200_000;
const MAX_ELEMENTS = 3000;
const MAX_DEPTH = 24;
const MAX_USE = 100;
const MAX_TEXT_CHARS = 20_000;
const MAX_WARNINGS = 8;
const MAX_ERRORS = 6;

/** 允许的元素。注意没有 script / style / image / foreignObject / a / animate* / filter / pattern / mask / symbol */
const ALLOWED_ELEMENTS = new Set([
  'svg', 'g', 'defs', 'title', 'desc',
  'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path',
  'text', 'tspan',
  'linearGradient', 'radialGradient', 'stop', 'clipPath', 'marker', 'use',
]);

/** 不允许的元素：给模型一句能照着改的话 */
const ELEMENT_HINTS: Record<string, string> = {
  script: '不允许脚本',
  style: '不支持 <style>，请把样式直接写成元素属性（fill、stroke、font-size 等）',
  foreignObject: '不支持内嵌网页元素，文字请用 <text> 和 <tspan>',
  image: '不支持图片，图标和插图请用基本图形与 <path> 画',
  a: '不支持链接',
  filter: '暂不支持滤镜，阴影可以用略偏移、低透明度的同形状叠一层代替',
  pattern: '暂不支持图案填充，请用渐变或重复的基本图形',
  mask: '暂不支持蒙版，请用 <clipPath>',
  symbol: '暂不支持 <symbol>，请用 <g> 加 <defs> 与 <use>',
  animate: '不支持动画', animateTransform: '不支持动画', animateMotion: '不支持动画', set: '不支持动画',
  iframe: '不支持内嵌网页', object: '不支持内嵌对象', embed: '不支持内嵌对象',
};

/** 允许保留的属性（其余丢弃并给警告）。href 另有专门的校验，只能出现在 <use> 上 */
const ALLOWED_ATTRS = new Set([
  'id', 'transform', 'opacity',
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap',
  'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset',
  'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'd', 'points', 'dx', 'dy',
  'viewBox', 'preserveAspectRatio',
  'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor', 'dominant-baseline',
  'letter-spacing', 'text-decoration',
  'gradientUnits', 'gradientTransform', 'spreadMethod', 'fx', 'fy', 'offset', 'stop-color', 'stop-opacity',
  'clip-path', 'clipPathUnits',
  'marker-start', 'marker-mid', 'marker-end', 'markerWidth', 'markerHeight', 'refX', 'refY', 'orient', 'markerUnits',
  'href', 'role', 'aria-label',
]);

/** style="..." 里允许折算成属性的样式属性（其余忽略并给警告） */
const STYLE_PROPS = new Set([
  'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin',
  'stroke-dasharray', 'opacity', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor',
  'dominant-baseline', 'letter-spacing', 'text-decoration', 'stop-color', 'stop-opacity',
  'marker-start', 'marker-mid', 'marker-end', 'clip-path',
]);

/** 可以直接包含文字的元素；其他元素里出现非空白文字就是写错了位置 */
const TEXT_PARENTS = new Set(['text', 'tspan', 'title', 'desc']);

interface Node {
  name: string;
  attrs: Array<[string, string]>;
  children: Array<Node | string>;
}

// ─────────────────────────── 解析 ───────────────────────────

const ENTITY_RE = /&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);/g;
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** 只认五个预定义实体和数字引用；其他（含自定义实体）直接拒绝 */
function decodeEntities(s: string): string {
  if (s.indexOf('&') === -1) return s;
  // 先检查有没有不合法的 &（既不是实体也不是引用）
  const stripped = s.replace(ENTITY_RE, '');
  if (stripped.indexOf('&') !== -1) throw new SvgRejectedError('存在没有写成 &amp; 的 & 字符（文字里的 & 要写成 &amp;）');
  return s.replace(ENTITY_RE, (_m, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0x20 && code !== 9 && code !== 10 && code !== 13 || code > 0x10ffff) {
        throw new SvgRejectedError(`不合法的字符引用 &${body};`);
      }
      return String.fromCodePoint(code);
    }
    const v = NAMED[body];
    if (v === undefined) throw new SvgRejectedError(`不支持的实体 &${body};（只允许 &amp; &lt; &gt; &quot; &apos; 和数字引用）`);
    return v;
  });
}

function parseXml(source: string): Node {
  let s = source.replace(/^\uFEFF/, '').trim();
  // 允许开头一个 XML 声明；其余处理指令一律拒绝
  s = s.replace(/^<\?xml[^>]*\?>\s*/i, '');
  if (!s.startsWith('<')) throw new SvgRejectedError('内容必须以 <svg …> 开头，不要在前面写说明文字');
  if (/<!DOCTYPE|<!ENTITY|<!\[CDATA\[/i.test(s)) throw new SvgRejectedError('不支持 DOCTYPE、实体声明和 CDATA');

  let i = 0;
  const n = s.length;
  const stack: Node[] = [];
  let root: Node | null = null;
  let elementCount = 0;

  const fail = (msg: string): never => {
    const line = s.slice(0, i).split('\n').length;
    throw new SvgRejectedError(`XML 语法错误（约第 ${line} 行）：${msg}`);
  };

  while (i < n) {
    if (s[i] !== '<') {
      // 文字
      const next = s.indexOf('<', i);
      const raw = s.slice(i, next === -1 ? n : next);
      i = next === -1 ? n : next;
      const top = stack[stack.length - 1];
      if (!top) {
        if (raw.trim()) fail('根元素外面有多余的文字');
        continue;
      }
      // 非文字元素里的文字先留着（空白除外），由校验阶段按元素给出更准确的提示——
      // 比如不允许的 <foreignObject> 里有 <div>，应当先说 <foreignObject> 不支持
      if (TEXT_PARENTS.has(top.name) || raw.trim()) top.children.push(decodeEntities(raw));
      continue;
    }
    if (s.startsWith('<!--', i)) {
      const end = s.indexOf('-->', i + 4);
      if (end === -1) fail('注释没有结束');
      i = end + 3;
      continue;
    }
    if (s.startsWith('<?', i) || s.startsWith('<!', i)) fail('不支持处理指令和声明');
    if (s.startsWith('</', i)) {
      const end = s.indexOf('>', i);
      if (end === -1) fail('结束标签没有闭合');
      const name = s.slice(i + 2, end).trim();
      const top = stack.pop();
      if (!top || top.name !== name) fail(`结束标签 </${name}> 与开始标签 <${top ? top.name : '无'}> 不匹配`);
      i = end + 1;
      continue;
    }
    // 开始标签
    i += 1;
    const nameMatch = /^[A-Za-z][A-Za-z0-9]*(?::[A-Za-z][A-Za-z0-9]*)?/.exec(s.slice(i, i + 64));
    if (!nameMatch) fail('标签名不合法');
    const name = (nameMatch as RegExpExecArray)[0];
    i += name.length;
    const node: Node = { name, attrs: [], children: [] };
    const seen = new Set<string>();
    let selfClose = false;
    for (;;) {
      while (i < n && /\s/.test(s[i])) i++;
      if (i >= n) fail(`<${name}> 标签没有闭合`);
      if (s[i] === '>') { i++; break; }
      if (s[i] === '/' && s[i + 1] === '>') { selfClose = true; i += 2; break; }
      const am = /^[A-Za-z_:][A-Za-z0-9_:.-]*/.exec(s.slice(i, i + 64));
      if (!am) fail(`<${name}> 的属性名不合法`);
      const aname = (am as RegExpExecArray)[0];
      i += aname.length;
      while (i < n && /\s/.test(s[i])) i++;
      if (s[i] !== '=') fail(`属性 ${aname} 缺少 =`);
      i++;
      while (i < n && /\s/.test(s[i])) i++;
      const q = s[i];
      if (q !== '"' && q !== "'") fail(`属性 ${aname} 的值必须用引号包起来`);
      const close = s.indexOf(q, i + 1);
      if (close === -1) fail(`属性 ${aname} 的引号没有结束`);
      const rawVal = s.slice(i + 1, close);
      if (rawVal.indexOf('<') !== -1) fail(`属性 ${aname} 的值里不能有 <`);
      i = close + 1;
      if (seen.has(aname)) fail(`<${name}> 的属性 ${aname} 重复`);
      seen.add(aname);
      node.attrs.push([aname, decodeEntities(rawVal)]);
    }
    elementCount++;
    if (elementCount > MAX_ELEMENTS) fail(`元素超过 ${MAX_ELEMENTS} 个，请简化`);
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
    else if (root) fail('只能有一个根元素 <svg>');
    else root = node;
    if (stack.length >= MAX_DEPTH) fail(`嵌套超过 ${MAX_DEPTH} 层，请简化`);
    if (!selfClose) stack.push(node);
  }
  if (stack.length > 0) fail(`<${stack[stack.length - 1].name}> 没有结束标签`);
  if (!root) throw new SvgRejectedError('没有找到 <svg> 根元素');
  return root;
}

// ─────────────────────────── 校验与重建 ───────────────────────────

interface Ctx {
  errors: string[];
  warnings: string[];
  droppedAttrs: Set<string>;
  ids: Set<string>;
  refs: Set<string>;
  useCount: number;
  textChars: number;
  viewBox: { x: number; y: number; w: number; h: number };
  /** 错误与警告的统一前缀（多张图时指明是哪一张） */
  label: string;
}

function pushError(ctx: Ctx, msg: string): void {
  const text = ctx.label + msg;
  if (ctx.errors.length < MAX_ERRORS && !ctx.errors.includes(text)) ctx.errors.push(text);
}

const URL_LOCAL_RE = /url\(\s*(['"]?)#([A-Za-z][\w-]*)\1\s*\)/g;
const FORBIDDEN_RE = /javascript:|data:|https?:|@import|expression\s*\(|\/\//i;

/** 单个属性值的通用检查；返回 null 表示拒绝（已记错误） */
function checkValue(ctx: Ctx, el: string, name: string, value: string): string | null {
  const maxLen = name === 'd' || name === 'points' ? 20_000 : 600;
  if (value.length > maxLen) {
    pushError(ctx, `<${el}> 的属性 ${name} 太长（超过 ${maxLen} 个字符）`);
    return null;
  }
  const compact = value.replace(/[\s\u0000-\u001f]+/g, '');
  if (FORBIDDEN_RE.test(compact)) {
    pushError(ctx, `<${el}> 的属性 ${name} 含外部地址或脚本样式的内容，只允许同一张图内部的引用（url(#id)）`);
    return null;
  }
  if (/[{};]/.test(value) && name !== 'aria-label') {
    pushError(ctx, `<${el}> 的属性 ${name} 含不允许的符号`);
    return null;
  }
  if (/url\(/i.test(value)) {
    const rest = value.replace(URL_LOCAL_RE, (_m, _q, id: string) => { ctx.refs.add(id); return ''; });
    if (/url\(/i.test(rest)) {
      pushError(ctx, `<${el}> 的属性 ${name} 的 url(...) 只能写成 url(#某个id)`);
      return null;
    }
  }
  if (name === 'd' && !/^[MmLlHhVvCcSsQqTtAaZz0-9eE.,+\-\s]*$/.test(value)) {
    pushError(ctx, `<path> 的 d 含不合法的字符（只能是路径命令、数字、逗号、空格和正负号）`);
    return null;
  }
  if (name === 'points' && !/^[0-9eE.,+\-\s]*$/.test(value)) {
    pushError(ctx, `<${el}> 的 points 只能是数字、逗号、空格和正负号`);
    return null;
  }
  if ((name === 'transform' || name === 'gradientTransform') && !/^[A-Za-z0-9\s().,+\-]*$/.test(value)) {
    pushError(ctx, `<${el}> 的 ${name} 含不合法的字符`);
    return null;
  }
  return value;
}

/** 把 style="a:b;c:d" 折算成属性；已有同名属性的以属性为准 */
function expandStyle(ctx: Ctx, el: string, style: string, attrs: Array<[string, string]>): void {
  for (const decl of style.split(';')) {
    const idx = decl.indexOf(':');
    if (idx === -1) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const val = decl.slice(idx + 1).trim();
    if (!prop || !val) continue;
    if (!STYLE_PROPS.has(prop)) { ctx.droppedAttrs.add(`style 里的 ${prop}`); continue; }
    if (attrs.some(([k]) => k === prop)) continue;
    const ok = checkValue(ctx, el, prop, val);
    if (ok !== null) attrs.push([prop, ok]);
  }
}

function num(v: string | undefined): number | null {
  if (v === undefined) return null;
  const m = /^\s*(-?\d*\.?\d+(?:e[+-]?\d+)?)\s*(px)?\s*$/i.exec(v);
  return m ? Number(m[1]) : null;
}

function validate(ctx: Ctx, node: Node, depth: number, isRoot: boolean): Node | null {
  const name = node.name;
  if (name.indexOf(':') !== -1) {
    pushError(ctx, `不支持带命名空间前缀的元素 <${name}>`);
    return null;
  }
  // 根元素不是 <svg> 时先说这一点，比逐个指出“不允许的元素”更有用
  if (isRoot && name !== 'svg') {
    pushError(ctx, '根元素必须是 <svg>');
    return null;
  }
  if (!ALLOWED_ELEMENTS.has(name)) {
    pushError(ctx, `不允许的元素 <${name}>：${ELEMENT_HINTS[name] || '只支持基本图形、<path>、<text>/<tspan>、渐变、<clipPath>、<marker>、<g>、<defs> 与 <use>'}`);
    return null;
  }
  if (!isRoot && name === 'svg') {
    pushError(ctx, '不支持嵌套的 <svg>，请用 <g> 加 transform');
    return null;
  }
  if (name === 'use') ctx.useCount++;

  const attrs: Array<[string, string]> = [];
  let style: string | null = null;
  for (const [rawName, value] of node.attrs) {
    let aname = rawName;
    if (aname === 'xlink:href') aname = 'href';
    if (aname === 'xmlns' || aname.startsWith('xmlns:')) {
      if (aname === 'xmlns' && value !== SVG_NS) pushError(ctx, `xmlns 必须是 ${SVG_NS}`);
      continue; // 序列化时统一补
    }
    if (aname === 'style') { style = value; continue; }
    if (aname === 'href') {
      if (name !== 'use') { ctx.droppedAttrs.add('href（只有 <use> 可以带，且只能指向同一张图里的 #id）'); continue; }
      if (!/^#[A-Za-z][\w-]*$/.test(value)) {
        pushError(ctx, '<use> 的 href 只能写成 #某个id（指向同一张图里的元素）');
        continue;
      }
      ctx.refs.add(value.slice(1));
      attrs.push(['href', value]);
      continue;
    }
    if (!ALLOWED_ATTRS.has(aname)) { ctx.droppedAttrs.add(aname); continue; }
    if (isRoot && (aname === 'width' || aname === 'height')) continue; // 根的宽高由 viewBox 决定，序列化时重写
    const ok = checkValue(ctx, name, aname, value);
    if (ok === null) continue;
    if (aname === 'id') {
      if (!/^[A-Za-z][\w-]*$/.test(ok)) { pushError(ctx, `id「${ok}」不合法（字母开头，只含字母、数字、下划线、连字符）`); continue; }
      if (ctx.ids.has(ok)) { pushError(ctx, `id「${ok}」重复`); continue; }
      ctx.ids.add(ok);
    }
    attrs.push([aname, ok]);
  }
  if (style !== null) expandStyle(ctx, name, style, attrs);

  const out: Node = { name, attrs, children: [] };
  for (const child of node.children) {
    if (typeof child === 'string') {
      if (!TEXT_PARENTS.has(name) && child.trim()) {
        pushError(ctx, `<${name}> 里不能直接放文字，文字必须写在 <text> 里`);
        continue;
      }
      ctx.textChars += child.length;
      if (ctx.textChars > MAX_TEXT_CHARS) { pushError(ctx, `文字总量超过 ${MAX_TEXT_CHARS} 个字符`); break; }
      out.children.push(child);
    } else {
      const c = validate(ctx, child, depth + 1, false);
      if (c) out.children.push(c);
    }
  }
  return out;
}

function findRootViewBox(node: Node, ctx: Ctx): boolean {
  const raw = node.attrs.find(([k]) => k === 'viewBox')?.[1];
  if (!raw) {
    pushError(ctx, '根 <svg> 缺少 viewBox（例如 viewBox="0 0 1200 800"），没有它图无法按比例缩放');
    return false;
  }
  const parts = raw.trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isFinite(p)) || parts[2] <= 0 || parts[3] <= 0) {
    pushError(ctx, 'viewBox 必须是四个数字 “x y 宽 高”，宽高要大于 0');
    return false;
  }
  const [x, y, w, h] = parts;
  if (w < 100 || h < 100 || w > 5000 || h > 5000) {
    pushError(ctx, 'viewBox 的宽和高要在 100 到 5000 之间（常用 1200×800、800×1000）');
    return false;
  }
  ctx.viewBox = { x, y, w, h };
  return true;
}

// ─────────────────────────── 布局估算（只给警告） ───────────────────────────

function isWide(c: number): boolean {
  return (c >= 0x2e80 && c <= 0x9fff) || (c >= 0xff00 && c <= 0xffef) || (c >= 0x3000 && c <= 0x303f) || (c >= 0xac00 && c <= 0xd7af);
}

/** 粗略估算一行文字的宽度（不精确，只用来抓“明显超出画布”）。中日韩字符按 1 个字号宽 */
export function estimateTextWidth(text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0) as number;
    if (isWide(c)) w += fontSize;
    else if (ch === ' ') w += fontSize * 0.3;
    else if (/[A-Z0-9]/.test(ch)) w += fontSize * 0.62;
    else if (/[iljI.,:;'!|]/.test(ch)) w += fontSize * 0.3;
    else w += fontSize * 0.55;
  }
  return w;
}

function textOf(node: Node | string): string {
  if (typeof node === 'string') return node;
  return node.children.map(textOf).join('');
}

interface TextEnv { fontSize: number; anchor: string; transformed: boolean }

function attr(node: Node, key: string): string | undefined {
  return node.attrs.find(([k]) => k === key)?.[1];
}

function checkLayout(node: Node, env: TextEnv, ctx: Ctx): void {
  const fs = num(attr(node, 'font-size'));
  const next: TextEnv = {
    fontSize: fs !== null && fs > 0 ? fs : env.fontSize,
    anchor: attr(node, 'text-anchor') || env.anchor,
    transformed: env.transformed || attr(node, 'transform') !== undefined,
  };
  if (node.name === 'text' && !next.transformed) {
    // 每个带自己 x 的 tspan 是独立的一行；否则整个 text 当一行
    const tspansWithX = node.children.filter((c): c is Node => typeof c !== 'string' && c.name === 'tspan' && attr(c, 'x') !== undefined);
    const lines: Array<{ x: number; y: number | null; text: string; fontSize: number; anchor: string }> = [];
    if (tspansWithX.length > 0) {
      for (const t of tspansWithX) {
        const tfs = num(attr(t, 'font-size'));
        lines.push({
          x: num(attr(t, 'x')) as number,
          y: num(attr(t, 'y')) ?? num(attr(node, 'y')),
          text: textOf(t),
          fontSize: tfs !== null && tfs > 0 ? tfs : next.fontSize,
          anchor: attr(t, 'text-anchor') || next.anchor,
        });
      }
    } else {
      const x = num(attr(node, 'x'));
      if (x !== null) lines.push({ x, y: num(attr(node, 'y')), text: textOf(node), fontSize: next.fontSize, anchor: next.anchor });
    }
    const { x: vx, y: vy, w, h } = ctx.viewBox;
    const tol = w * 0.03;
    for (const ln of lines) {
      const tw = estimateTextWidth(ln.text.trim(), ln.fontSize);
      const left = ln.anchor === 'middle' ? ln.x - tw / 2 : ln.anchor === 'end' ? ln.x - tw : ln.x;
      const right = left + tw;
      const label = ln.text.trim().slice(0, 14);
      if (right > vx + w + tol) {
        pushWarning(ctx, `文字「${label}」估计超出画布右边界（估算宽约 ${Math.round(tw)}，画布宽 ${w}）：请换行、缩小字号或左移`);
      } else if (left < vx - tol) {
        pushWarning(ctx, `文字「${label}」估计超出画布左边界：请换行、缩小字号或右移`);
      }
      if (ln.y !== null && (ln.y > vy + h + ln.fontSize || ln.y < vy - ln.fontSize)) {
        pushWarning(ctx, `文字「${label}」的 y 坐标在画布之外`);
      }
    }
  }
  for (const c of node.children) if (typeof c !== 'string') checkLayout(c, next, ctx);
}

function pushWarning(ctx: Ctx, msg: string): void {
  const text = ctx.label + msg;
  if (ctx.warnings.length < MAX_WARNINGS && !ctx.warnings.includes(text)) ctx.warnings.push(text);
}

/** <use> 指向的元素里不能再有 <use>（防止嵌套展开成指数级） */
function checkUseTargets(root: Node, ctx: Ctx): void {
  const byId = new Map<string, Node>();
  const walk = (n: Node, fn: (x: Node) => void): void => { fn(n); for (const c of n.children) if (typeof c !== 'string') walk(c, fn); };
  walk(root, (n) => { const id = attr(n, 'id'); if (id) byId.set(id, n); });
  const containsUse = (n: Node): boolean => { let found = false; walk(n, (x) => { if (x.name === 'use') found = true; }); return found; };
  walk(root, (n) => {
    if (n.name !== 'use') return;
    const href = attr(n, 'href');
    const target = href ? byId.get(href.slice(1)) : undefined;
    if (target && containsUse(target)) pushError(ctx, `<use href="${href}"> 指向的元素里还有 <use>，不支持嵌套引用`);
  });
}

/** 给整棵树的 id 与对它们的引用（href="#x"、url(#x)）统一加前缀；只在校验通过后的树上做 */
function prefixIds(node: Node, prefix: string): void {
  node.attrs = node.attrs.map(([k, v]) => {
    if (k === 'id') return [k, prefix + v] as [string, string];
    if (k === 'href' && v.startsWith('#')) return [k, `#${prefix}${v.slice(1)}`] as [string, string];
    if (/url\(/i.test(v)) return [k, v.replace(URL_LOCAL_RE, (_m, q: string, id: string) => `url(${q}#${prefix}${id}${q})`)] as [string, string];
    return [k, v] as [string, string];
  });
  for (const c of node.children) if (typeof c !== 'string') prefixIds(c, prefix);
}

// ─────────────────────────── 序列化 ───────────────────────────

const escText = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function serialize(node: Node, rootExtras: Array<[string, string]> | null): string {
  const attrs = rootExtras ? [...rootExtras, ...node.attrs.filter(([k]) => k !== 'viewBox')] : node.attrs;
  const attrText = attrs.map(([k, v]) => ` ${k}="${escAttr(v)}"`).join('');
  if (node.children.length === 0) return `<${node.name}${attrText}/>`;
  const inner = node.children.map((c) => (typeof c === 'string' ? escText(c) : serialize(c, null))).join('');
  return `<${node.name}${attrText}>${inner}</${node.name}>`;
}

// ─────────────────────────── 入口 ───────────────────────────

/** 解析、按白名单重建并校验一份 SVG 源码；不合格抛 SvgRejectedError（message 可直接退给模型） */
export function sanitizeSvg(raw: string, options: SvgSanitizeOptions = {}): SvgSanitizeResult {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new SvgRejectedError('svg 内容为空：请在 content 里给出完整的 <svg …>…</svg> 源码');
  }
  if (raw.length > MAX_CHARS) throw new SvgRejectedError(`svg 源码超过 ${MAX_CHARS} 个字符，请简化`);

  const tree = parseXml(raw);
  const ctx: Ctx = {
    errors: [], warnings: [], droppedAttrs: new Set(), ids: new Set(), refs: new Set(),
    useCount: 0, textChars: 0, viewBox: { x: 0, y: 0, w: 0, h: 0 }, label: options.label || '',
  };
  const hasViewBox = findRootViewBox(tree, ctx);
  const clean = validate(ctx, tree, 0, true);
  if (ctx.useCount > MAX_USE) pushError(ctx, `<use> 超过 ${MAX_USE} 个，请简化`);
  if (clean) checkUseTargets(clean, ctx);
  if (ctx.errors.length > 0 || !clean || !hasViewBox) {
    const list = ctx.errors.length > 0 ? ctx.errors : ['svg 结构不合法'];
    throw new SvgRejectedError(`SVG 未通过校验，请按下面的提示修改后重新调用：\n${list.map((e, i) => `${i + 1}. ${e}`).join('\n')}`, list);
  }

  for (const id of ctx.refs) {
    if (!ctx.ids.has(id)) pushWarning(ctx, `引用了不存在的 #${id}（渐变、箭头或剪裁需要先在 <defs> 里定义并给 id）`);
  }
  if (ctx.droppedAttrs.size > 0) {
    pushWarning(ctx, `已忽略不支持的属性：${Array.from(ctx.droppedAttrs).slice(0, 8).join('、')}`);
  }
  checkLayout(clean, { fontSize: 16, anchor: 'start', transformed: false }, ctx);

  const { x, y, w, h } = ctx.viewBox;
  if (options.idPrefix) prefixIds(clean, options.idPrefix);
  // 嵌入网页时不写死宽高：按容器宽度缩放，但不超过画布原始宽度
  const rootExtras: Array<[string, string]> = options.idPrefix
    ? [['xmlns', SVG_NS], ['viewBox', `${x} ${y} ${w} ${h}`], ['width', '100%'], ['style', `max-width:${w}px;height:auto;display:block`], ['role', 'img']]
    : [['xmlns', SVG_NS], ['viewBox', `${x} ${y} ${w} ${h}`], ['width', String(w)], ['height', String(h)]];
  const svg = serialize(clean, rootExtras);
  return { svg, width: w, height: h, warnings: ctx.warnings };
}

// ─────────────────────────── 把若干张 SVG 嵌进 HTML ───────────────────────────

export interface InlineSvgInput { id: string; content: string }

const MAX_INLINE_SVGS = 12;
const PLACEHOLDER_RE = /<!--\s*svg:([A-Za-z][\w-]*)\s*-->/g;

/**
 * HTML 产物里的 SVG 占位符替换：HTML 里写 <!--svg:某个id-->，对应的 SVG 源码放在 svgs 里。
 * 每张图都走 sanitizeSvg（白名单重建），并给 id 加前缀后内联，所以同一页里多张图不会互相串用。
 * 只处理占位符，不碰 HTML 里本来就手写的 <svg>——那些可能带脚本交互，不归这里管。
 * 任何一张不合格就整体拒绝，所有图的原因一次性汇总返回，让模型一轮改完。
 */
export function inlineSvgsIntoHtml(html: string, svgs: InlineSvgInput[]): { html: string; warnings: string[] } {
  const problems: string[] = [];
  const warnings: string[] = [];
  if (svgs.length > MAX_INLINE_SVGS) problems.push(`svgs 最多 ${MAX_INLINE_SVGS} 张，请精简`);

  const byId = new Map<string, InlineSvgInput>();
  svgs.slice(0, MAX_INLINE_SVGS).forEach((item, i) => {
    const id = String(item?.id ?? '');
    if (!/^[A-Za-z][\w-]{0,31}$/.test(id)) { problems.push(`第 ${i + 1} 张图的 id「${id}」不合法（字母开头，只含字母、数字、下划线、连字符，最长 32 位）`); return; }
    if (byId.has(id)) { problems.push(`svgs 里 id「${id}」重复`); return; }
    byId.set(id, { id, content: String(item?.content ?? '') });
  });

  // 占位符：每个必须有对应的图，且只能出现一次（同一张图内联两次会让 id 重复）
  const seen = new Set<string>();
  for (const m of html.matchAll(PLACEHOLDER_RE)) {
    const id = m[1];
    if (!byId.has(id)) problems.push(`HTML 里的占位符 <!--svg:${id}--> 在 svgs 里找不到对应的图`);
    else if (seen.has(id)) problems.push(`占位符 <!--svg:${id}--> 出现了多次，每张图只能放一处；需要重复就给它另起一个 id`);
    seen.add(id);
  }
  for (const id of byId.keys()) if (!seen.has(id)) warnings.push(`svgs 里的图「${id}」没有在 HTML 里用 <!--svg:${id}--> 放置，已忽略`);

  const rendered = new Map<string, string>();
  let order = 0;
  for (const [id, item] of byId) {
    if (!seen.has(id)) continue;
    order++;
    try {
      const r = sanitizeSvg(item.content, { idPrefix: `${id}-`, label: `第 ${order} 张图（id=${id}）：` });
      rendered.set(id, r.svg);
      warnings.push(...r.warnings);
    } catch (err) {
      if (err instanceof SvgRejectedError) problems.push(...(err.errors.length > 0 ? err.errors : [`第 ${order} 张图（id=${id}）：${err.message}`]));
      else throw err;
    }
  }
  if (problems.length > 0) {
    throw new SvgRejectedError(
      `HTML 里的内联 SVG 未通过校验，请按下面的提示修改 svgs 或占位符后重新调用：\n${problems.map((e, i) => `${i + 1}. ${e}`).join('\n')}`,
      problems
    );
  }
  return { html: html.replace(PLACEHOLDER_RE, (_m, id: string) => rendered.get(id) ?? ''), warnings };
}

/** create_artifact 的 svgs 参数归一化：接受数组，也接受数组的 JSON 字符串（模型有时这样写）；没有就返回 undefined */
export function parseInlineSvgsArg(raw: unknown): InlineSvgInput[] | undefined {
  let v: unknown = raw;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return undefined; }
  }
  if (!Array.isArray(v) || v.length === 0) return undefined;
  return v.map((x) => {
    const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    return { id: String(o.id ?? ''), content: String(o.content ?? '') };
  });
}

// ─────────────────────────── HTML 里的 data URI SVG（issue #236） ───────────────────────────

const MAX_DATA_URI_SVGS = 24;
/** data:image/svg+xml[;参数…],载荷；载荷到引号、尖括号、右括号或空白为止（覆盖 <img src>、srcset、CSS url()） */
const DATA_URI_SVG_RE = /data:image\/svg\+xml((?:;[^,"'<>\s)]*)*),([^"'<>\s)]*)/gi;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * 解码一个 data URI 载荷成 SVG 源码；解不出来就抛带原因的 Error。
 * base64 必须字符合法且解出的字节是合法 UTF-8（否则图片在浏览器里是破图）；非 base64 按百分号编码解。
 */
function decodeSvgDataUri(params: string, payload: string): string {
  if (/;base64/i.test(params)) {
    const b64 = payload.replace(/\s+/g, '');
    if (!BASE64_RE.test(b64) || b64.length % 4 === 1) throw new Error('base64 内容不合法');
    const bytes = Buffer.from(b64, 'base64');
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new Error('base64 解码后不是合法的 UTF-8 文本（常见原因：手写 base64 时编码错误，或对中文按字节而非 UTF-8 编码）');
    }
  }
  try {
    return decodeURIComponent(payload);
  } catch {
    throw new Error('百分号编码不合法');
  }
}

/**
 * 净化 HTML 里以 data:image/svg+xml 嵌入的图片（<img src>、srcset、CSS url() 均覆盖）。
 * 这类图片绕开了占位符流程里的 sanitizeSvg，模型手写的 base64 经常是坏的（解码后非 UTF-8、viewBox 残缺），
 * 页面上就是破图。处理方式：解码 → 走同一套 sanitizeSvg 白名单重建 → 用重建结果重新编码为 base64 写回；
 * 解不出来或校验不过的，原因一次性汇总抛 SvgRejectedError，退给模型重试。
 */
export function sanitizeDataUriSvgs(html: string): { html: string; warnings: string[] } {
  if (!/data:image\/svg\+xml/i.test(html)) return { html, warnings: [] };
  const problems: string[] = [];
  const warnings: string[] = [];
  let order = 0;
  const out = html.replace(DATA_URI_SVG_RE, (_whole, params: string, payload: string) => {
    order++;
    const label = `data URI 图片第 ${order} 张：`;
    if (order > MAX_DATA_URI_SVGS) {
      if (order === MAX_DATA_URI_SVGS + 1) problems.push(`data URI 形式的 SVG 最多 ${MAX_DATA_URI_SVGS} 张，请精简`);
      return '';
    }
    try {
      const source = decodeSvgDataUri(params, payload);
      const r = sanitizeSvg(source, { label });
      warnings.push(...r.warnings);
      return `data:image/svg+xml;base64,${Buffer.from(r.svg, 'utf8').toString('base64')}`;
    } catch (err) {
      if (err instanceof SvgRejectedError) problems.push(...(err.errors.length > 0 ? err.errors : [`${label}${err.message}`])); // errors 已带 label
      else problems.push(`${label}${err instanceof Error ? err.message : String(err)}`);
      return '';
    }
  });
  if (problems.length > 0) {
    throw new SvgRejectedError(
      'HTML 里以 data URI 嵌入的 SVG 结构不合法，请按下面的提示修改后重新调用。更稳妥的做法：不要手写 base64，' +
        '改用 svgs 参数配合 <!--svg:id--> 占位符，或直接在 HTML 里内联 <svg>：\n' +
        problems.map((e, i) => `${i + 1}. ${e}`).join('\n'),
      problems
    );
  }
  return { html: out, warnings };
}
