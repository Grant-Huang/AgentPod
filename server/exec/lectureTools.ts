import fs from 'node:fs';
import path from 'node:path';
import { FIGURE_NAMES, type FigureSpec } from '../../src/shared/figureLayout.ts';
import { DIAGRAM_SCHEMA, normalizeSchemaForOpenAi } from '../gateway.ts';
import { checkPageScripts } from '../pageScriptCheck.ts';
import { figureSvg, parseChapterFigure } from './chapterFigure.ts';
import { htmlToText } from './sourceFidelity.ts';

/**
 * 关系图在写作期间只以规格（JSON）存在页面里，交付时才排版成 SVG。
 * 这样模型回读文件、断点存档都不会带上大段 SVG 坐标。
 */
const FIGURE = /<pre class="auto-diagram">([\s\S]*?)<\/pre>/g;
const MAX_FILE_BYTES = 512_000;
/** 排版后的 SVG 每张约 10–20 KB，成品上限相应放宽，仍低于产物回收的 5 MB */
const MAX_RENDERED_BYTES = 4_000_000;
/** 窄屏下保持文字可读，改为横向滚动；打印时缩到页宽 */
const FIGURE_CSS =
  '<style>.auto-diagram{margin:1.5em 0;overflow-x:auto}.auto-diagram svg{margin:auto}' +
  '@media print{.auto-diagram svg{min-width:0!important}}</style>';

/** 各图型共用一个参数对象，按 type 填对应字段；具体要求由 parseFigureSpec 校验 */
const items = (properties: Record<string, unknown>) => ({ type: 'array', items: { type: 'object', properties } });
const TEXT = { type: 'string' };
const TEXTS = { type: 'array', items: TEXT };
const FIGURE_SCHEMA = {
  type: 'object',
  description: 'Auto-laid-out figure. Pick type by content structure and fill only the fields of that type; never coordinates.',
  properties: {
    type: { type: 'string', enum: Object.keys(FIGURE_NAMES) },
    ...DIAGRAM_SCHEMA.properties,
    stages: items({ title: TEXT, time: TEXT, points: TEXTS, gate: TEXT }),
    columns: TEXTS, rows: items({ title: TEXT, cells: TEXTS }), highlight: TEXT,
    checks: items({ title: TEXT, detail: TEXT, fail: TEXT }), result: TEXT,
    steps: items({ title: TEXT, detail: TEXT }), center: TEXT,
  },
  required: ['title'],
};
const packFigure = (spec: FigureSpec) =>
  '<pre class="auto-diagram">' + JSON.stringify(spec).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</pre>';
const unpackFigure = (raw: string) =>
  JSON.parse(raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
/** 去掉图的规格：核对引文、数量和正文字数时，JSON 不能算作正文 */
export const withoutFigures = (html: string) => html.replace(FIGURE, '');

/** 一段 HTML 里最外层的内容块；嵌套在列表、引用、表格里的不单独列出 */
function outerBlocks(html: string): { start: number; end: number }[] {
  const blocks: { start: number; end: number }[] = [];
  const open: string[] = [];
  let start = 0;
  for (const m of html.matchAll(/<(\/?)(p|ul|ol|table|blockquote|pre|figure)\b[^>]*>/gi)) {
    const tag = m[2].toLowerCase();
    if (!m[1]) {
      // <p> 可以省略结束标签，后一个块开始时它就结束了
      if (open.at(-1) === 'p') open.pop();
      if (!open.length) start = m.index;
      open.push(tag);
    } else if (open.includes(tag)) {
      open.length = open.lastIndexOf(tag);
      if (!open.length) blocks.push({ start, end: m.index + m[0].length });
    }
  }
  return blocks;
}

/**
 * 把图放进页面：给了章节标题就放进那一章，否则放进整页。
 * after 是所跟段落里的一小段原文，图紧跟在那一段后面；不填则放在那一章最后一个内容块之后，两者都没给时接在尚未结束的文件末尾。
 */
function placeFigure(html: string, block: string, heading = '', after = ''): string {
  const plain = (x: string) => htmlToText(x).replace(/\s+/g, '');
  const heads = [...html.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)];
  let start = 0;
  let chapter = html;
  if (heading.trim()) {
    const wanted = plain(heading);
    const at = heads.findIndex((h) => plain(h[2]) === wanted);
    const found = at >= 0 ? at : heads.findIndex((h) => plain(h[2]).includes(wanted));
    if (found < 0) throw Error('找不到章节标题「' + heading.slice(0, 40) + '」，现有：' + heads.map((h) => htmlToText(h[2]).trim()).slice(0, 12).join('；'));
    start = heads[found].index + heads[found][0].length;
    // 本章到下一个同级或更高级标题为止；分节标签先结束的以它为准
    const next = heads.slice(found + 1).find((h) => h[1] <= heads[found][1]);
    const rest = html.slice(start, next?.index);
    chapter = rest.slice(0, /<\/(?:section|article|main|body)>/i.exec(rest)?.index);
  } else if (!after.trim()) {
    if (!/<\/body>/i.test(html)) return html + block;
    throw Error('文件已经结束，请用 heading 指明放到哪一章：' + heads.map((h) => htmlToText(h[2]).trim()).slice(0, 12).join('；'));
  }
  const insert = (end: number) => html.slice(0, start + end) + block + html.slice(start + end);
  if (after.trim()) {
    const blocks = outerBlocks(chapter);
    const isFigure = (b?: { start: number; end: number }) => !!b && chapter.startsWith('<pre class="auto-diagram">', b.start);
    let at = blocks.findIndex((b) => !isFigure(b) && plain(chapter.slice(b.start, b.end)).includes(plain(after)));
    if (at < 0) throw Error('找不到 after 里的原文「' + after.slice(0, 40) + '」，请从要跟随的那一段里原样抄一小段，不要跨段');
    // 引出语（以冒号结尾）和它引出的内容不拆开
    while (at + 1 < blocks.length && !isFigure(blocks[at + 1]) && /[：:]$/.test(plain(chapter.slice(blocks[at].start, blocks[at].end)))) at++;
    if (isFigure(blocks[at + 1])) throw Error('这一段后面已经有一张图，请放到别处');
    return insert(blocks[at].end);
  }
  // 下一章可能包在自己的 div 里，所以贴着本章最后一个内容块放，不贴着下一个标题放
  const last = [...chapter.matchAll(/<\/(?:p|ul|ol|table|blockquote|pre|figure)>/gi)].at(-1);
  return insert(last ? last.index + last[0].length : 0);
}

/** 画了实际图形的 SVG */
const DRAWN_SVG = /<svg\b[^>]*>[\s\S]*?<(?:g|circle|rect|path|text|line|polygon|ellipse|polyline|use)\b/i;
/**
 * 空壳图片：Pi 没有生成图片的工具，外链和相对路径在成品里也打不开；
 * 只有内嵌且有实际内容的图片才算图。实测模型会塞 1×1 像素的图来通过验收。
 */
const hollowImages = (html: string) =>
  [...html.matchAll(/<img\b[^>]*>/gi)].filter((m) => !/src\s*=\s*["']data:image\/[^"']{1000,}/i.test(m[0]));

export function inspectLecture(html: string, visual: boolean) {
  const visible = html.replace(/<!--[\s\S]*?-->|<(script|style|head|template)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  const errors = [];
  if (!/<html\b/i.test(visible) || !/<body\b/i.test(visible) || !/<\/body>\s*<\/html>\s*$/i.test(visible))
    errors.push('HTML 文档不完整');
  if (withoutFigures(visible).replace(/<[^>]*>|\s/g, '').length < 180) errors.push('讲稿正文不足');
  if (
    visual &&
    !DRAWN_SVG.test(visible) &&
    !/<img\b[^>]*src\s*=\s*["']data:image\/[^"']{1000,}|<ol\b[^>]*>[\s\S]*?<li\b[\s\S]*?<li\b|<(?:canvas|table)\b|class=["'][^"']*(?:diagram|flow|chart)/i.test(
      visible,
    )
  )
    errors.push('缺少图示');
  if (checkPageScripts(html).length) errors.push('脚本语法错误');
  return errors;
}

export function lectureTools(root: string, visual: boolean) {
  /** chunk：追加；edit：整体改写；都不给则只读 */
  function access(name: string, chunk?: string, edit?: (old: string) => string, limit = MAX_FILE_BYTES) {
    if (typeof name !== 'string' || !/^[^./\\\0][^/\\\0]*\.html?$/i.test(name))
      throw Error('仅限根目录 HTML 文件');
    const { O_NOFOLLOW, O_NONBLOCK, O_RDONLY, O_RDWR, O_WRONLY, O_APPEND, O_CREAT } = fs.constants;
    const fd = fs.openSync(
      path.join(root, name),
      O_NOFOLLOW | O_NONBLOCK | (edit ? O_RDWR : chunk === undefined ? O_RDONLY : O_WRONLY | O_APPEND | O_CREAT),
      0o600,
    );
    try {
      const s = fs.fstatSync(fd);
      if (!s.isFile() || s.nlink !== 1 || s.size + Buffer.byteLength(chunk ?? '') > limit)
        throw Error('文件类型或大小不支持');
      if (edit) {
        const next = Buffer.from(edit(fs.readFileSync(fd, 'utf8')));
        if (next.length > limit) throw Error('文件类型或大小不支持');
        fs.ftruncateSync(fd, 0);
        // 读取后文件位置在末尾，必须指定从头写
        fs.writeSync(fd, next, 0, next.length, 0);
        return '已更新';
      }
      if (chunk === undefined) return fs.readFileSync(fd, 'utf8');
      fs.writeFileSync(fd, chunk);
      return '已追加 ' + chunk.length + ' 字符';
    } finally {
      fs.closeSync(fd);
    }
  }
  const validate = (name: string) => inspectLecture(access(name), visual);
  /** 图的问题单独列出：只要求修一次，修不掉就在交付说明里写明，不让整篇讲稿失败 */
  const figureIssues = (name: string) => {
    const html = access(name);
    const page = htmlToText(withoutFigures(html));
    const hollow = visual ? hollowImages(html).length : 0;
    return [
      ...(visual && !html.match(FIGURE) && !DRAWN_SVG.test(html) ? ['还没有关系图，请用 figure_append 添加'] : []),
      ...(hollow ? ['有 ' + hollow + ' 张占位或打不开的图片，请删掉，改用 figure_append'] : []),
      ...[...html.matchAll(FIGURE)].flatMap((m, i) => {
      try {
        parseChapterFigure(unpackFigure(m[1]), page);
        return [];
      } catch (e) {
        return ['第 ' + (i + 1) + ' 张关系图：' + (e instanceof Error ? e.message : String(e)).slice(0, 300)];
      }
    })];
  };
  /** 交付前把规格排版成 SVG、去掉空壳图片，返回要告诉用户的说明 */
  const renderFigures = (name: string): string[] => {
    let dropped = 0;
    let hollow = 0;
    access(name, undefined, (html) => {
      const page = htmlToText(withoutFigures(html));
      let n = 0;
      const body = html.replace(FIGURE, (_, raw: string) => {
        try {
          const spec = parseChapterFigure(unpackFigure(raw), page);
          return '<figure class="auto-diagram">' + figureSvg(spec, 'fig' + ++n + '-') + '</figure>';
        } catch {
          dropped++;
          return '';
        }
      });
      const images = visual ? hollowImages(body) : [];
      hollow = images.length;
      const cleaned = images.reduce((text, m) => text.replace(m[0], ''), body);
      if (!n) return cleaned;
      return /<\/head>/i.test(cleaned)
        ? cleaned.replace(/<\/head>/i, (tag) => FIGURE_CSS + tag)
        : cleaned.replace('<figure class="auto-diagram">', (tag) => FIGURE_CSS + tag);
    }, MAX_RENDERED_BYTES);
    return [
      dropped ? '有 ' + dropped + ' 张关系图不合格，已去掉' : '',
      hollow ? '有 ' + hollow + ' 张图片是空白占位或打不开，已去掉' : '',
      visual && !DRAWN_SVG.test(access(name, undefined, undefined, MAX_RENDERED_BYTES)) ? '这份讲稿没有画出关系图' : '',
    ].filter(Boolean);
  };
  const figureTool = {
    name: 'figure_append',
    label: 'figure_append',
    description:
      '给 HTML 讲稿加一张图：按内容选图型（type），只填内容，不写坐标，交付时自动排版。填 heading（页面里已有的章节标题）指明章节，填 after（要跟随的那一段里原样抄 8 字以上）让图紧跟那一段；不填 after 放到那一章末尾，都不填则接在尚未写完的文件末尾。',
    parameters: normalizeSchemaForOpenAi({
      type: 'object',
      properties: { path: { type: 'string' }, heading: { type: 'string' }, after: { type: 'string' }, diagram: FIGURE_SCHEMA },
      required: ['path', 'diagram'],
    }),
    async execute(_: string, args: { path: string; heading?: string; after?: string; diagram: unknown }) {
      access(args.path, undefined, (html) => {
        // 图里的数字要在已写好的正文里出现过，所以必须先写正文再画图
        const spec = parseChapterFigure(args.diagram, htmlToText(withoutFigures(html)));
        // 先完整排一次版，有问题当场退回给模型改
        figureSvg(spec, '');
        return placeFigure(html, packFigure(spec), args.heading, args.after);
      });
      return { content: [{ type: 'text', text: '已加入关系图，交付时自动排版' }], details: {} };
    },
  };
  const tools: any[] = ['file_append', 'artifact_validate'].map((name) => {
    const append = name === 'file_append';
    return {
      name,
      label: name,
      description: append ? '按顺序追加 HTML 片段到根目录文件，可新建' : '检查 HTML 讲稿完整性、图示和脚本',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, ...(append ? { content: { type: 'string' } } : {}) },
        required: append ? ['path', 'content'] : ['path'],
      },
      async execute(_: string, args: { path: string; content?: string }) {
        if (append && !args.content) throw Error('缺少追加内容');
        const text = append ? access(args.path, args.content) : [...validate(args.path), ...figureIssues(args.path)].join('，') || '检查通过';
        return { content: [{ type: 'text', text }], details: {} };
      },
    };
  });
  if (visual) tools.push(figureTool);
  return { tools, validate, figureIssues, renderFigures };
}

// Line coordinates refer to the original materialized text, including fenced examples.
export function outlineTool(docs: { fileName: string; fullText: string }[]) {
  const entries = docs.flatMap((d, i) => {
    let fence = false;
    const lines = d.fullText.split('\n');
    return [
      '资料 ' + (i + 1) + ' ' + d.fileName + ' 共 ' + lines.length + ' 行',
      ...lines.flatMap((line, n) => {
        if (/^\s*(?:```|~~~)/.test(line)) fence = !fence;
        return !fence && /^#{1,6}\s/.test(line)
          ? ['资料 ' + (i + 1) + ' L' + (n + 1) + ' ' + line.slice(0, 100)]
          : [];
      }),
    ];
  });
  return {
    name: 'document_outline',
    label: '附件索引',
    description: '分页列出 Markdown 标题与原文行号。offset 从 0 开始，可用 grep 搜索及 read 核对。',
    parameters: { type: 'object', properties: { offset: { type: 'integer', minimum: 0 } } },
    async execute(_: string, { offset = 0 }: { offset?: number }) {
      const text = entries.slice(offset, offset + 32).join('\n') + '\n共 ' + entries.length + ' 条索引';
      return { content: [{ type: 'text', text }], details: {} };
    },
  };
}
