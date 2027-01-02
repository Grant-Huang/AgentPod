/**
 * 基于附件写作时的“忠于原文”：写作规则、原文分段，以及交付前的确定性检查。
 * 检查只覆盖能机械判定的问题（引文、数量、提问轮次）；意思是否写反，代码查不出来。
 */
import type { UploadedDocumentContext } from '../../src/shared/types.ts';

/** 技能指令与各写作路径共用的一份规则 */
/** 给模型看的原文带 L123 这样的行号，读者看不懂；资料里本来就有的编号（如产线 L12）除外 */
const LINE_MARK = /(?<![A-Za-z0-9])L\d{2,}(?![A-Za-z0-9])/g;
/** 一位数的行号只在括号里认，避免误伤正文里的编号 */
const BOXED_MARK = /(?<=[\[【（(]\s*(?:资料\s*\d*\s*)?)L\d(?![A-Za-z0-9])/g;
export const lineMarks = (s: string, docs: UploadedDocumentContext[]): string[] =>
  docs.length ? [...new Set([...(s.match(LINE_MARK) ?? []), ...(s.match(BOXED_MARK) ?? [])])].filter((x) => !docs.some((d) => d.fullText.includes(x))) : [];
/** 去掉正文里的内部行号：括号里只有行号的整个去掉，句中的改成“资料” */
export function dropLineMarks(s: string, docs: UploadedDocumentContext[]): string {
  const marks = lineMarks(s, docs);
  if (!marks.length) return s;
  // 区间的后半常省掉 L（L12-15）
  const one = '(?:' + marks.join('|') + ')(?![A-Za-z0-9])(?:\\s*[-–~～]\\s*\\d+(?![A-Za-z0-9]))?';
  const run = '第?\\s*' + one + '(?:\\s*[-–~～、，,和至到]\\s*' + one + ')*\\s*行?';
  const boxed = '[（(\\[【]\\s*(?:见|依据|来源|资料\\s*\\d*)?[：:\\s]*' + run + '\\s*[）)\\]】]';
  // “[L12]-[L15]”要连中间的短横一起去掉
  return s.replace(new RegExp('\\s*' + boxed + '(?:\\s*[-–~～、，,和至到]?\\s*' + boxed + ')*', 'g'), '')
    .replace(new RegExp('(?:资料|原文)?[ \\t]*(?<![A-Za-z0-9])' + run + '[ \\t]*(的)?[ \\t]*', 'g'), (_m, of?: string) => (of ? '资料里的' : '资料'));
}

export const SOURCE_FIDELITY_RULES = [
  '基于附件写作时：',
  '1. 动笔前读完全文；没读完就在文首写明读了哪些部分。',
  '2. 引号「」“”内的话必须是原文原句；做不到就改成转述，不加引号。',
  '3. 保留限定词和例外（可能、未必、不能直接解释为……）。',
  '4. 同一问题前后说法不同时，以后面的为准，并说明变化。',
  '5. 写了“N 种”就列全 N 项；节选时写明“共 N 种，此处列 M 种”。原文只有总数、没有列出是哪几种时，只照写总数，不要自己凑名单，也不要换成别的数量。',
  '6. 用户在原文中追问过的问题，每个都要有对应章节。',
  '7. 自己归纳的建议标明“本文建议”，不要当成原文结论；自己归纳的提法（例如“三条底线”）不要写成原文或某人的说法。',
  '8. 原文没有标明说话人时，不写“客户说”“客户原话”，写“讨论中提出”；靠上下文推断的，用“应该是”这类说法写进句子，不要在正文里加“原文未标注说话人”这类备注。',
].join('\n');

/** 通读每段字符数及额外检索索引的启用阈值，通读不截段 */
export const READ_BLOCK_CHARS = 8000;
export const MAX_READ_BLOCKS = 24;

export type ReadBlock = { doc: number; start: number; end: number; text: string };

/** 按行把资料切成不超过 READ_BLOCK_CHARS 的段，行号从 1 开始 */
/** blockChars 可以按模型窗口调小；缺省 READ_BLOCK_CHARS */
export function readBlocks(docs: UploadedDocumentContext[], blockChars = READ_BLOCK_CHARS): ReadBlock[] {
  const blocks: ReadBlock[] = [];
  docs.forEach((d, i) => {
    let lines: string[] = [];
    let size = 0;
    let start = 1;
    const flush = (end: number) => {
      if (lines.join('').trim()) blocks.push({ doc: i + 1, start, end, text: lines.join('\n') });
      lines = [];
      size = 0;
      start = end + 1;
    };
    d.fullText.split('\n').forEach((line, n) => {
      // 单行超长时切成几段分别读，不丢内容（同一行号会出现在多段里）
      for (let at = 0; at === 0 || at < line.length; at += blockChars) {
        const part = line.slice(at, at + blockChars);
        if (size + part.length > blockChars && lines.length) {
          flush(n);
          // 切在行中间时，下一段仍从这一行开始
          if (at) start = n + 1;
        }
        lines.push(part);
        size += part.length + 1;
      }
    });
    flush(d.fullText.split('\n').length);
  });
  return blocks;
}

/** 不超过这个长度的资料算短资料：分段更细，好多提取几条依据；也不必另做全文通读 */
export const SHORT_SOURCE_CHARS = 12_000;
/** 原文写作通读时的分段 */
export const readingBlocks = (docs: UploadedDocumentContext[], limit = READ_BLOCK_CHARS): ReadBlock[] =>
  readBlocks(docs, docs.reduce((n, d) => n + d.fullText.length, 0) <= SHORT_SOURCE_CHARS ? Math.min(limit, 4000) : limit);

/** 比较引文时忽略空白、Markdown 记号、HTML 实体和中英标点差异 */
// \u2010-\u2015 是各种连字符和破折号：模型常把普通连字符写成不换行连字符
export const normalizeQuote = (s: string) =>
  s
    .replace(/&(?:lt|gt|amp|quot|nbsp|#39);/g, '')
    .replace(/[\s*_`#>|“”‘’「」『』"'，,。.；;：:！!？?、（）()…\u2010-\u2015-]/g, '')
    .toLowerCase();

const QUOTE = /“([^”\n]{1,300})”|「([^」\n]{1,300})」/g;
/** 短于这个长度的引号多是术语或强调，不当引文核对 */
const MIN_QUOTE = 12;

/** 引文中间的省略号；省略处两侧分别核对 */
const ELLIPSIS = /(?:…+|⋯+|\.{3,}|。{3,})/;
/** 省略掉的部分最长多少字符（归一化后）；隔得更远的拼接不算同一段引文 */
const MAX_OMITTED = 300;

function quoted(source: string, parts: string[]) {
  for (let from = source.indexOf(parts[0]); from >= 0; from = source.indexOf(parts[0], from + 1)) {
    let end = from + parts[0].length;
    const found = parts.slice(1).every((part) => {
      const at = source.indexOf(part, end);
      if (at < 0 || at - end > MAX_OMITTED) return false;
      end = at + part.length;
      return true;
    });
    if (found) return true;
  }
  return false;
}

/** 判断一段引号内容是否在原文里找不到；短引号视作术语，不算 */
function quoteChecker(docs: UploadedDocumentContext[]) {
  const sources = docs.map((d) => normalizeQuote(d.fullText));
  return (quote: string) => {
    const parts = quote.split(ELLIPSIS).map(normalizeQuote).filter(Boolean);
    // 按省略号两侧的总长度判断是否需要核对
    return parts.join('').length >= MIN_QUOTE && !sources.some((source) => quoted(source, parts));
  };
}

export function unverifiedQuotes(output: string, docs: UploadedDocumentContext[]) {
  if (!docs.length) return [];
  const missing = quoteChecker(docs);
  const quotes = [...output.matchAll(QUOTE)].map((m) => (m[1] ?? m[2]).trim());
  return [...new Set(quotes.filter(missing))];
}

/**
 * 引号里有好几个分句、后面又接着同一句话的（比读一句“甲，乙”更重要），去掉引号就读不通，留着。
 * 前面写明是谁说的、资料里怎么写的仍要去掉：那是在假称原话
 */
const embedded = (inner: string, text: string, at: number, size: number): boolean =>
  /[，,；;。！？]/.test(inner.trim().slice(0, -1)) && /^[\p{Script=Han}A-Za-z]/u.test(text.slice(at + size)) && !/(?:说|说道|表示|指出|认为|写道|提到|写着|写的是|原话|原文|强调|称|[：:])[^，。；！？\n]{0,3}$/.test(text.slice(Math.max(0, at - 12), at));
/**
 * 去掉“假引文”的引号，文字原样保留，按转述处理；能在原文找到的引文和短术语不动。
 * 返回处理后的文字和被去掉引号的内容，后者要写进交付说明。
 */
export function unquoteUnverified(output: string, docs: UploadedDocumentContext[]) {
  const removed: string[] = [];
  if (!docs.length) return { text: output, removed };
  const missing = quoteChecker(docs);
  const strip = (s: string): string =>
    s.replace(QUOTE, (whole, ...rest) => {
      const inner: string = rest[0] ?? rest[1] ?? '';
      if (!missing(inner.trim())) return whole;
      const at = rest.findIndex((x) => typeof x === 'number');
      if (embedded(inner, String(rest[at + 1]), Number(rest[at]), whole.length)) return whole;
      removed.push(inner.trim());
      // 外层引号去掉后，里面嵌套的另一种引号也要核对
      return strip(inner);
    });
  const text = strip(output);
  return { text, removed };
}

const SUPERSCRIPT = '⁰¹²³⁴⁵⁶⁷⁸⁹';
/** 文字里的阿拉伯数字；unit 是紧跟的“万、亿、%”。上标、化学式和型号里的数字不算 */
const NUMBER = new RegExp('(?<![\\w.₀-₉' + SUPERSCRIPT + ']|[A-Za-z]-)(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)(?![\\d₀-₉⁻⁺' + SUPERSCRIPT + '])\\s*([万亿%％])?', 'g');
/** 资料里的数除以这些数后（四舍五入）与成稿相同，就算对得上；带“万、亿”时兼顾英文的 million、billion */
const SCALES: Record<string, number[]> = { '': [1], '%': [1, 0.01], 万: [1, 1e4, 0.01], 亿: [1, 1e8, 100, 0.1] };

/** 去掉时间里秒以下的小数：22:27:43.728 → 22:27:43 */
const wholeSeconds = (t: string) => t.replace(/(\d{2}:\d{2}:\d{2})\.\d+/g, '$1');

/** 数字后面的计量单位归成几类；同一个数在资料里带的是另一类单位，就不算出处（“30kWh”不能给“30%”作证） */
const UNITS: [string, RegExp][] = [
  ['比例', /^\s*(?:[%％]|个?百分点)/],
  ['电能', /^\s*(?:[kMGT]?Wh\b|千瓦时|度电)/],
  ['电导', /^\s*m?S\s*(?:\/|·|⋅)?\s*cm/],
  ['金额', /^\s*[万亿]?\s*(?:美元|元|欧元|USD\b|RMB\b|CNY\b|EUR\b)/i],
  ['温度', /^\s*(?:°\s*[CF]|℃|℉|摄氏度)/],
  ['时长', /^\s*(?:小时|分钟|秒|天|周|hours?\b|minutes?\b|seconds?\b|days?\b)/i],
];
const unitOf = (after: string) => UNITS.find(([, re]) => re.test(after))?.[0];
/** 紧跟在元素符号后面的是化学式的下标（Al0.5、Li10），不是资料给出的数量；时间戳里的 T08 除外 */
const subscript = (before: string) => /(?<![A-Z])[A-Z][a-z]?$/.test(before) && !/\dT$/.test(before);

/**
 * 成稿里有、资料全文和提问里都找不到的数字，连同前后文字返回；单位对不上的也算找不到。
 * 只能说明“资料里没有这个数”，可能是模型推算的，也可能是编的，由调用方决定删除还是提示。
 * 不带单位的个位数多是序号或计数，不核对。
 * 时间戳的秒以下小数不算业务数字：否则 22:27:43.728 会让编造的 43.7% 看起来有出处。
 */
export function unsourcedNumbers(output: string, docs: UploadedDocumentContext[], prompt = ''): string[] {
  if (!docs.length) return [];
  return numbersOutsideSources(output, docs, prompt);
}

/** 普通会话可直接用提问和服务端计算值作依据，附件路径仍按原有范围检查。 */
export function numbersOutsideSources(output: string, docs: UploadedDocumentContext[], prompt: string): string[] {
  const known = [...docs.map((d) => d.fullText), ...docs.map((d) => d.fileName), prompt].flatMap((t) => {
    const s = wholeSeconds(t);
    // 资料写“百分之三十”“三十元”，成稿写成 30%、30 元，也算对得上；后面没有单位或量词的“一”“十分”不算数字
    const written = [...s.matchAll(/(百分之)?([一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])/g)].flatMap((m) => {
      const after = s.slice(m.index + m[0].length, m.index + m[0].length + 12);
      const unit = m[1] ? '比例' : unitOf(after);
      return unit || (m[2].includes('十') && /^[个种天年月人次条项章]/.test(after)) ? [{ value: toNumber(m[2]), unit }] : [];
    });
    return [...written, ...[...s.matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)]
      .filter((m) => !subscript(s.slice(Math.max(0, m.index - 3), m.index)))
      .map((m) => ({ value: Number(m[0].replace(/,/g, '')), unit: unitOf(s.slice(m.index + m[0].length, m.index + m[0].length + 12)) }))];
  });
  const found = new Map<string, string>();
  // 10⁻⁴ 这类数量级单独比对：上标在资料里可能写成 10-4 或 10^-4
  const plain = (t: string) => t.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (c) => String('⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(c))).replace(/[⁻−–‑]/g, '-').replace(/\^/g, '');
  const powers = new Set([...docs.map((d) => d.fullText), prompt].flatMap((t) => plain(t).match(/10-?\d+/g) ?? []));
  for (const m of output.matchAll(/10[⁻−]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+[^，。；\n]{0,12}/g)) {
    const power = /^10-?\d+/.exec(plain(/^10[⁻−]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+/.exec(m[0])![0]))![0];
    if (!powers.has(power)) found.set(power, m[0].trim());
  }
  // 行首序号不核对；点号后面紧跟数字的是小数（“91.63% 是……”），要整个核对
  const text = wholeSeconds(output).replace(/\[资料[^\]]*\]/g, '').replace(/^\s*(?:#+\s*)?\d+(?:\.(?!\d)|[、)])\s*/gm, '');
  for (const m of text.matchAll(NUMBER)) {
    const raw = m[1].replace(/,/g, '');
    const n = Number(raw);
    const at = m.index + m[1].length;
    const unit = unitOf(text.slice(at, at + 12));
    if ((n < 10 && !m[2] && (!unit || unit === '时长') && !raw.includes('.')) || found.has(m[0].trim())) continue;
    // 资料没写单位（例如表格单元格）时不能排除，算对得上
    const usable = known.filter((k) => !unit || !k.unit || k.unit === unit);
    const digits = Math.min(100, raw.split('.')[1]?.length ?? 0);
    if (usable.some((k) => k.value === n || SCALES[(m[2] ?? '').replace('％', '%')].some((s) => (k.value / s).toFixed(digits) === n.toFixed(digits)))) continue;
    // 从所在分句的开头截起，太长时取最近的 24 字
    const before = text.slice(Math.max(0, m.index - 24), m.index).split(/[，。；：、\n]/).at(-1)!;
    found.set(m[0].trim(), (before + text.slice(m.index, m.index + m[0].length + 10).split(/[，。；\n]/)[0]).replace(/[\s*]+/g, ' ').trim());
  }
  return [...found.values()];
}

const DIGITS = '一二三四五六七八九';
export function toNumber(s: string) {
  if (/^\d+$/.test(s)) return Number(s);
  const [head, tail] = s.split('十');
  const digit = (c: string) => (c === '两' ? 2 : DIGITS.indexOf(c) + 1);
  if (tail === undefined) return digit(head);
  return (head ? digit(head) : 1) * 10 + (tail ? digit(tail) : 0);
}
// 只认明显在“预告清单”的说法，避免把“第一年有三个方向”之类的叙述当成承诺
const PROMISE = /(?:以下|下面|如下|分为|分成|包括|归纳为|共有|共)[^。\n]{0,12}?(\d{1,2}|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])\s*(?:大类|种|类|层|项|步|条|个)|(\d{1,2}|[一二两三四五六七八九]?十[一二三四五六七八九]?)\s*(?:种|类|大类)/;
// 一行里可能同时出现几个数量（“把二十种资产归纳为：……三种”），用来判断清单对应的是不是其中另一个
const COUNT = /(\d{1,2}|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])\s*(?:大类|种|类|层|项|步|条|个)/g;
const ITEM = /^\s*(?:[-*+]|\d+[.、)])\s+/;

/** 预告了 N 项、紧接着的清单或表格却不是 N 项。“节选”写法（此处列 M 种）不算 */
export function countMismatches(markdown: string) {
  const lines = markdown.split('\n');
  const found: string[] = [];
  lines.forEach((line, i) => {
    if (ITEM.test(line) || line.trim().startsWith('|') || /此处|节选|仅列|部分/.test(line)) return;
    // “第五类”“第五个方向”是序号，不是总数，先去掉再找
    // 引出清单的是最后一句；前面“需要分成两个阶段”之类说的是别的事
    const last = line.trim().replace(/[：:。；;]+$/, '').split(/[。！？；]/).at(-1)!;
    const counted = last.replace(/第(?:\d{1,2}|[一二两三四五六七八九十]{1,3})/g, '第');
    const m = PROMISE.exec(counted);
    if (!m) return;
    let j = i + 1;
    while (j < lines.length && !lines[j].trim()) j++;
    const table = lines[j]?.trim().startsWith('|') ?? false;
    let items = 0;
    for (; j < lines.length; j++) {
      const row = lines[j];
      if (table) {
        if (!row.trim().startsWith('|')) break;
        items++;
      } else if (ITEM.test(row) && !/^\s{2,}/.test(row)) items++;
      else if (row.trim() && !/^\s{2,}/.test(row)) break;
    }
    if (table) items -= 2; // 表头与分隔行
    const promised = [toNumber(m[1] ?? m[2]), ...[...counted.matchAll(COUNT)].map((x) => toNumber(x[1]))];
    if (items >= 2 && !promised.includes(items)) found.push('“' + line.trim().slice(0, 40) + '”实际列了 ' + items + ' 项');
  });
  return found;
}

/**
 * 章名写“五种”、正文却一直说“六项”。只在正文完全没提章名里的数量，
 * 并且另一个数量既总说过、全章又至少出现两次时才报，避免把另一件事的数量当成矛盾
 */
export function headingCountProblems(heading: string, prose: string): string[] {
  // “第五项”是序号，不是总数
  const all = (s: string) => [...s.matchAll(COUNT)].filter((m) => s[m.index - 1] !== '第').map((m) => toNumber(m[1])).filter((n) => n >= 2);
  const said = all(prose);
  const promised = all(heading);
  const intro = /(?:列举为|归纳为|归为|分为|分成|共有|包括|以下|下面|如下)[^，。；\n]{0,8}?(\d{1,2}|[一二两三四五六七八九]?十[一二三四五六七八九]?|[二两三四五六七八九])\s*(?:大类|种|类|层|项|步|条|个)[^，。；：:\n]{0,12}[：:]/g;
  const totals = [...new Set([...prose.matchAll(intro)].map((m) => toNumber(m[1])))].filter((n) => !promised.includes(n) && said.filter((x) => x === n).length >= 2);
  return promised.filter((n) => !said.includes(n)).flatMap((n) => totals.slice(0, 1).map((m) => '章名「' + heading + '」写的是 ' + n + '，正文总说是 ' + m));
}

/** 对话导出类资料里的每一轮提问（ChatGPT Exporter 的 “## Prompt:” 段） */
export function promptRounds(docs: UploadedDocumentContext[]) {
  return docs.flatMap((d, i) => {
    const lines = d.fullText.split('\n');
    const starts = lines.flatMap((l, n) => (/^## Prompt:\s*$/.test(l) ? [n + 1] : []));
    return starts.map((start, k) => ({
      doc: i + 1,
      start,
      end: (starts[k + 1] ?? lines.length + 1) - 1,
      question: lines.slice(start, start + 4).find((l) => l.trim())?.trim().slice(0, 60) ?? '',
    }));
  });
}

/** 把网页成品转成接近 Markdown 的纯文本，便于用同一套规则检查 */
export function htmlToText(html: string) {
  return html
    .replace(/<!--[\s\S]*?-->|<(script|style|head|template|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    // 第一行之后补一行分隔线，和 Markdown 表格的行数口径一致
    .replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_, body: string) =>
      '\n' + body.split(/<\/tr>/i).filter((r) => /<t[dh]\b/i.test(r))
        .map((r, i) => '| ' + r.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() + (i ? '' : '\n|---|')).join('\n') + '\n')
    .replace(/<\/(p|h[1-6]|div|section|ul|ol|blockquote|aside)>|<br\s*\/?>/gi, '\n\n')
    .replace(/<[^>]*>/g, '');
}

/** 把检查结果写成给模型或用户看的一段话；没有问题时为空串 */
export function fidelityReport(content: string, docs: UploadedDocumentContext[]) {
  if (!docs.length) return '';
  const output = /<(html|body)\b/i.test(content) ? htmlToText(content) : content;
  const quotes = unverifiedQuotes(output, docs);
  const counts = countMismatches(output);
  return [
    quotes.length ? '原文中找不到这些引文：' + quotes.slice(0, 5).map((q) => '“' + q.slice(0, 40) + '”').join('、') : '',
    counts.length ? '数量不一致：' + counts.slice(0, 5).join('；') : '',
  ]
    .filter(Boolean)
    .join('。');
}
