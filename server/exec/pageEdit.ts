/**
 * 单个 HTML 产物的局部修改：把页面拆成可以改的文字，改完原样拼回。
 *
 * 分章文稿有结构化的定稿，其他流程（工具循环、内置工作流、Pi 沙箱）只留下一份 HTML，所以直接在源码上改：
 * - 正文、SVG 和表格里的文字逐段可改；标签、属性和排版不会被碰到；
 * - 图表数据常写在内联脚本里，按行可改，但只许换其中的文字和数字，代码结构变了就不采用；
 * - 按百分比画的条形写在 style 里，同样只许换数字。
 * 拆分只为定位文字，不是完整的 HTML 解析器：没拆出来的内容一律不动。
 */
import type { GeneratedArtifact, TaskRecord, UploadedDocumentContext } from '../../src/shared/types.ts';
import { createArtifactFile, getStoredArtifact, registerFileArtifact } from '../artifacts.ts';
import { checkPageScripts } from '../pageScriptCheck.ts';
import type { LatestFinal } from './finalDraft.ts';
import type { Applied, Unit } from './finalEdit.ts';

export const PAGE = 'page-v1\n';
/** 可改文字的总量上限：再大就放不进一次模型调用 */
export const MAX_PAGE_LISTING = 120_000;
/** 超过这个长度的脚本行多半是打包好的图表库，不列给模型 */
const MAX_SCRIPT_LINE = 3000;

export interface Page {
  title: string;
  html: string;
  fileName: string;
  /** file 表示沙箱产出的文件：只供下载，不在页面里渲染 */
  format: 'html' | 'file';
  /** 同一次任务交付的其他文件，局部修改不会动到它们 */
  others: string[];
}

export const isPage = (draft: string) => draft.startsWith(PAGE);
export const readPage = (draft: string) => JSON.parse(draft.slice(PAGE.length)) as Page;

/**
 * 任务交付的单个 HTML，包装成可以局部修改的定稿；没有 HTML，或有多个不同的 HTML（分不清要改哪个）时返回空。
 * 内容取自任务记录，不另外存盘。final 为空表示文件内容已经找不到。
 */
export function pageFinal(task: TaskRecord, docs: UploadedDocumentContext[]): LatestFinal | undefined {
  const files = task.outputs.flatMap((o) => (o.kind === 'data' && o.name === 'artifact' ? [o.payload as GeneratedArtifact] : []));
  const isHtml = (f: GeneratedArtifact) => f.format === 'html' || (f.format === 'file' && /\.html?$/i.test(f.fileName));
  // 模型返工时会用同一个文件名再生成一次，以最后一份为准
  const pages = new Map(files.filter(isHtml).map((f) => [f.fileName, f]));
  if (pages.size !== 1) return;
  const [file] = pages.values();
  // 沙箱文件的预览只有前 20KB，内容不全时只能用内存里的原件
  const whole = file.previewContent !== undefined && (file.format === 'html' || file.sizeBytes <= 20 * 1024);
  const html = getStoredArtifact(file.artifactId)?.buffer.toString('utf8') ?? (whole ? file.previewContent : undefined);
  if (!html) return { id: file.artifactId, prompt: task.prompt, page: true };
  const page: Page = { title: file.title, html, fileName: file.fileName, format: file.format as Page['format'],
    others: [...new Set(files.filter((f) => !isHtml(f)).map((f) => f.fileName))] };
  return { id: file.artifactId, prompt: task.prompt, page: true,
    final: { id: file.artifactId, title: file.title, chapters: 0, prompt: task.prompt, checkpoint: { docs, draft: PAGE + JSON.stringify(page) } } };
}

/** 导出改好的页面，保持原来的文件名和交付方式 */
export async function exportPage(draft: string): Promise<GeneratedArtifact> {
  const { title, html, fileName, format } = readPage(draft);
  return format === 'file' ? registerFileArtifact({ fileName, title, buffer: Buffer.from(html, 'utf8') })
    : createArtifactFile({ format: 'html', title, fileName, content: html });
}

// 只还原最常见的几个转义；&nbsp; 之类原样给模型看，写回时也原样保留
const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const encode = (s: string) => s.replace(/&(?!(?:[a-z][a-z0-9]*|#\d+|#x[\da-f]+);)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 代码去掉字符串内容、数字和中文之后的骨架；前后一致说明只换了数据 */
const skeleton = (code: string) => code
  .replace(/`(?:\\.|[^`\\])*`/g, (s) => '`' + (s.match(/\$\{[^}]*\}/g) ?? []).join('') + '`')
  .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, 'S')
  .replace(/(?<![\w$])\d+(?:\.\d+)?/g, 'N')
  .replace(/[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]+/g, '');
const tags = (s: string) => count(s, '<') + count(s, '>');
const count = (s: string, part: string) => s.split(part).length - 1;
const sameCode = (before: string) => (after: string) =>
  skeleton(before) !== skeleton(after) || tags(after) > tags(before) ? '只能换其中的文字和数字，不能改代码结构' : '';
/** 样式只许换数字，不许换成别的声明 */
const sameStyle = (before: string) => (after: string) =>
  before.replace(/\d+(?:\.\d+)?/g, 'N') !== after.replace(/\d+(?:\.\d+)?/g, 'N') ? '只能换其中的数字' : '';

/** 注释、脚本和样式整块取出，其余按标签切开；属性值里的 > 不会截断标签 */
const TOKEN = /<!--[\s\S]*?-->|<(script|style)\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?<\/\1\s*>|<[!/]?[a-z](?:"[^"]*"|'[^']*'|[^'">])*>/gi;
/** 这些标签不换行：同一行里的文字一起列给模型，它才看得出“18”说的是什么 */
const INLINE = /^<\/?(?:a|abbr|b|big|cite|code|del|em|font|i|ins|kbd|label|mark|q|s|small|span|strong|sub|sup|td|th|time|tspan|u|var)\b/i;
/** 按数值画的样式：宽高、渐变和自定义变量里的百分比 */
const DATA_STYLE = /(\sstyle\s*=\s*)("[^"]*\d%[^"]*"|'[^']*\d%[^']*')/i;
const LABELS = /(\s(?:alt|title|aria-label|placeholder|data-(?:value|label|title|name|count|percent|target))\s*=\s*)("[^"]*"|'[^']*')/gi;

/** 列出页面里可以改的文字。改动通过 set 直接写回 page.html */
export function pageUnits(page: Page): Unit[] {
  const units: Unit[] = [];
  /** 页面切成的片段，依次相连就是原文；只有登记过的片段会被改写 */
  const parts: string[] = [];
  let line = 0;
  let heading = '';
  let inHeading = false;
  let inSvg = 0;
  let pre = 0;
  let n = 0;
  const where = (suffix = '') => (heading ? '「' + heading.slice(0, 20) + '」部分' : '页面开头') + (inSvg ? '的图' : '') + suffix;
  const add = (raw: string, unit: Pick<Unit, 'where'> & Partial<Unit>, read: (s: string) => string, write: (s: string) => string) => {
    const at = parts.push(raw) - 1;
    units.push({ id: 't' + ++n, chapter: -1, figure: inSvg > 0, line, ...unit, get: () => read(parts[at]), set: (s) => { parts[at] = write(s); page.html = parts.join(''); } });
  };
  const text = (raw: string) => {
    const core = raw.trim();
    if (!core) { parts.push(raw); return; }
    const from = raw.indexOf(core);
    parts.push(raw.slice(0, from));
    const shown = (s: string) => (pre ? decode(s) : decode(s).replace(/\s+/g, ' '));
    if (inHeading) heading += shown(core);
    add(core, { where: inHeading ? '标题' : where() }, shown, encode);
    parts.push(raw.slice(from + core.length));
  };
  /** 标签本身：只登记说明文字和按百分比画的样式，其余原样保留 */
  const tag = (raw: string) => {
    let last = 0;
    const found = [...raw.matchAll(LABELS)].map((m) => ({ m, style: false }));
    const style = DATA_STYLE.exec(raw);
    if (style) found.push({ m: style as RegExpExecArray, style: true });
    for (const { m, style: isStyle } of found.sort((a, b) => a.m.index - b.m.index)) {
      const start = m.index + m[1].length + 1;
      const value = m[2].slice(1, -1);
      if (start < last || !value.trim()) continue;
      parts.push(raw.slice(last, start));
      if (isStyle) add(value, { where: where('的样式'), code: true, figure: true, check: sameStyle(value) }, (s) => s, (s) => s);
      else add(value, { where: where('的说明文字') }, decode, (s) => encode(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;'));
      last = start + value.length;
    }
    parts.push(raw.slice(last));
  };
  const script = (raw: string) => {
    const open = /^<script\b(?:"[^"]*"|'[^']*'|[^'">])*>/i.exec(raw)![0];
    const close = raw.lastIndexOf('</');
    parts.push(open);
    raw.slice(open.length, close).split(/(\n)/).forEach((code) => {
      const core = code.trim();
      // 没有数字也没有中文的行不会是数据
      if (/\ssrc\s*=/i.test(open) || !core || core.length > MAX_SCRIPT_LINE || !/[\d\u3400-\u9fff]/.test(core)) { parts.push(code); return; }
      line++;
      const from = code.indexOf(core);
      parts.push(code.slice(0, from));
      add(core, { where: '脚本里的数据', code: true, figure: true, check: sameCode(core) }, (s) => s, (s) => s);
      parts.push(code.slice(from + core.length));
    });
    parts.push(raw.slice(close));
  };

  units.push({ id: 'title', chapter: -1, where: '文件标题', figure: false, line: line++, get: () => page.title, set: (s) => { page.title = s; } });
  let last = 0;
  for (const m of page.html.matchAll(TOKEN)) {
    text(page.html.slice(last, m.index));
    last = m.index + m[0].length;
    const raw = m[0];
    if (m[1]?.toLowerCase() === 'script') { script(raw); line++; continue; }
    if (m[1] || /^<!/.test(raw)) { parts.push(raw); continue; }
    if (!INLINE.test(raw)) line++;
    const step = raw.startsWith('</') ? -1 : raw.endsWith('/>') ? 0 : 1;
    if (/^<\/?h[1-6]\b/i.test(raw)) { inHeading = step > 0; if (inHeading) heading = ''; }
    if (/^<\/?svg\b/i.test(raw)) inSvg = Math.max(0, inSvg + step);
    if (/^<\/?(?:pre|textarea)\b/i.test(raw)) pre = Math.max(0, pre + step);
    tag(raw);
  }
  text(page.html.slice(last));
  return units;
}

/** 改完后脚本是否还能解析；原来就有的语法问题不算这次改坏的 */
export function pageProblem(before: Page, after: Page): string {
  const now = checkPageScripts(after.html);
  return now.length > checkPageScripts(before.html).length ? '改完后页面脚本有语法错误：' + now[0].message : '';
}

/** 代码查不出、需要用户看一眼的地方 */
export function pageNotes(before: Page, applied: Applied[]): string[] {
  const { html, others } = before;
  const drawn = applied.some((x) => x.where.endsWith('的图') && /\d/.test(x.old + x.new));
  const long = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)].some((m) => m[1].split('\n').some((l) => l.trim().length > MAX_SCRIPT_LINE));
  return [
    drawn ? '图里的数字已经改了，但图形本身没有重画；如果它的长短、高低或位置是按数值画的，请看一下是否还对得上' : '',
    /<img\b|<canvas\b|url\(\s*["']?data:image/i.test(html) ? '页面里有图片或画布，其中直接画出来的文字没有检查' : '',
    long ? '页面里有过长的脚本行，没有检查其中的数据' : '',
    others.length ? '同一次交付的其他文件没有改：' + others.slice(0, 5).join('、') : '',
  ].filter(Boolean);
}

/** 改样式、版面、交互或换图型：不是换文字，仍按普通流程重新生成 */
export const changesDesign = (prompt: string) =>
  /颜色|配色|背景|主题色|字体|字号|加粗|布局|版式|排版|样式|风格|动画|交互|按钮|功能|宽度|高度|大小|位置|间距|速度|难度|柱状图|柱形图|条形图|折线图|饼图|雷达图/.test(prompt);
