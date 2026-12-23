/**
 * SVG 的服务端处理：嵌入 HTML、净化 HTML 里的 data URI、检查 Markdown 里的 ```svg 代码块。
 * 解析和白名单重建在 src/shared/svgSanitize.ts，前端渲染 ```svg 代码块也用那一份。
 */
import { diagramToSvg } from '../src/shared/diagramLayout.ts';
import { sanitizeSvg, SvgRejectedError } from '../src/shared/svgSanitize.ts';

// ─────────────────────────── 把若干张 SVG 嵌进 HTML ───────────────────────────

/** 一张图：content 是 SVG 源码；给了 diagram（分区、节点、关系）时由服务端排版，忽略 content */
export interface InlineSvgInput { id: string; content: string; diagram?: unknown }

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
    byId.set(id, { id, content: String(item?.content ?? ''), diagram: item?.diagram });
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
      const label = `第 ${order} 张图（id=${id}）：`;
      const source = item.diagram ? diagramToSvg(item.diagram, label) : item.content;
      const r = sanitizeSvg(source, { idPrefix: `${id}-`, label });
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
    return { id: String(o.id ?? ''), content: String(o.content ?? ''), ...(o.diagram ? { diagram: o.diagram } : {}) };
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

// ─────────────────────────── Markdown 里的 ```svg / ```diagram 代码块 ───────────────────────────

/** 行首的 ```svg 或 ```diagram 围栏（允许缩进），到对应的结束围栏为止 */
const MARKDOWN_SVG_RE = /^[ \t]*```(svg|diagram)[^\n]*\n([\s\S]*?)^[ \t]*```[ \t]*$/gim;

/**
 * 检查 Markdown 里的 ```svg 和 ```diagram 代码块，返回给模型的警告。
 * 不改写也不拒绝：文档可能就是在讲解 SVG 片段；画不出来的块在预览里会显示源码。
 */
export function checkMarkdownSvgs(markdown: string): string[] {
  const warnings: string[] = [];
  let order = 0;
  for (const match of markdown.matchAll(MARKDOWN_SVG_RE)) {
    order += 1;
    const lang = match[1].toLowerCase();
    const label = `第 ${order} 个图示代码块（${lang}）：`;
    try {
      const source = lang === 'diagram' ? diagramToSvg(match[2], label) : match[2];
      warnings.push(...sanitizeSvg(source, { label }).warnings);
    } catch (err) {
      if (!(err instanceof SvgRejectedError)) throw err;
      const reasons = err.errors.length > 0 ? err.errors : [label + err.message];
      warnings.push(...reasons.map((r) => `${r}（预览里会显示成源码）`));
    }
  }
  return warnings.slice(0, 12);
}
