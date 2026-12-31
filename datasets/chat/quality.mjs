/**
 * 分篇长文的成品质量检查：只看交付的 HTML，不看过程记录，与写作流程的代码互不依赖。
 *
 *   node datasets/chat/quality.mjs 成品1.html 成品2.html --pieces 讲座:4:5000:2
 *   可选：--facts 必讲内容.json（{"说明":"正则"}，私人资料的必讲项放在本机，不提交）
 *        --judge 再请审核模型查前后矛盾、跨章重复和图文不符，需要 QUALITY_URL、QUALITY_MODEL，密钥放 QUALITY_KEY。
 *        思考过长会很慢，建议用 QUALITY_BODY 设低档，例如智谱 {"reasoning_effort":"low"}
 *        加 --request 用户原话 --audience 目标读者，再做读者验收：审核模型扮演没看过附件的读者，查对读者没用、看不懂的段落
 *
 * 前面几项能由代码判定；“说几项写几项”是保守的启发式，查不出来不等于没有问题。
 */
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const entities = { lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', amp: '&' };
const unescape = (s) =>
  s
    .replace(/&#(x?)([\da-f]+);/gi, (_, hex, n) => String.fromCodePoint(parseInt(n, hex ? 16 : 10)))
    .replace(/&(lt|gt|quot|apos|nbsp|amp);/g, (_, n) => entities[n]);
/** 块级标签换行，行内标签直接去掉，避免把一句话拆开 */
const text = (html) =>
  unescape(html.replace(/<\/(?:p|li|tr|h\d|blockquote|figure|table|aside)>|<br\s*\/?>/gi, '\n').replace(/<\/t[dh]>/gi, ' | ').replace(/<[^>]+>/g, ''))
    .replace(/[ \t]+/g, ' ')
    .trim();
/** 与产品的字数口径一致：汉字逐个算，外文和数字按词算 */
export const countWords = (s) => (s.match(/[\u4e00-\u9fa5]/g) ?? []).length + (s.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[a-zA-Z0-9_.-]+/g) ?? []).length;

/** 每章拆成章名、正文、结论和图里的文字；图和结论不计入正文字数 */
export function chapters(html) {
  const clean = html.replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, '');
  return [...clean.matchAll(/<section\b[^>]*>([\s\S]*?)<\/section>/gi)].map(([, s]) => {
    const figures = s.match(/<svg\b[\s\S]*?<\/svg>/gi) ?? [];
    const rest = s.replace(/<figure\b[\s\S]*?<\/figure>/gi, '').replace(/<svg\b[\s\S]*?<\/svg>/gi, '').replace(/<a\b[^>]*href="#top"[\s\S]*?<\/a>/gi, '');
    const heading = text(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i.exec(rest)?.[1] ?? '');
    const takeaway = [...rest.matchAll(/<aside\b[^>]*>([\s\S]*?)<\/aside>/gi)].map((m) => text(m[1])).join('\n');
    const prose = rest.replace(/<h2\b[\s\S]*?<\/h2>/i, '').replace(/<aside\b[\s\S]*?<\/aside>/gi, '');
    const body = text(prose);
    // 可读性只看版式：小标题个数和最长一段的字数
    const subheads = (prose.match(/<h[34]\b/gi) ?? []).length;
    let longest = 0;
    for (const m of prose.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) longest = Math.max(longest, countWords(text(m[1])));
    return { heading, body, takeaway, subheads, longest, figures: figures.map((f) => [...f.matchAll(/<(?:text|tspan)\b[^>]*>([^<]+)</gi)].map((m) => unescape(m[1]).trim()).filter(Boolean).join(' / ')) };
  });
}

/** 比对引文和重复句时忽略空白、引号和分隔符 */
const flat = (s) => String(s ?? '').replace(/[\s/|「」“”"]/g, '');
const DIGITS = '一二三四五六七八九十';
const number = (s) => (/^\d+$/.test(s) ? Number(s) : s === '两' ? 2 : DIGITS.indexOf(s) + 1);
const NOTES = /此处(?:列全|列出其中|不(?:再|做)?(?:作|做)?补全)|不做补全|资料(?:中)?未(?:完整)?列|未标注说话人|待核对|回查原文|本章后续章节|资料(?:中|里)?(?:直接|同时|还)?(?:给出|归纳|提醒)|以修正后的口径为准|旧标题|早期拟定|演讲逻辑|讲座[一二三四五六七八九十](?:建议时长|提出|建议|的(?:讨论素材|演讲))|讲座(?:可以|建议)改名|回答方|回答者认为|提问者|讨论中(?:先|提出|建议|出现过|把|曾)/;
const RESIDUE = [
  ['图形源码', /<svg|<rect|viewBox=|```/],
  ['没渲染的标题', /^#{1,6}\s*\S/m],
  ['没渲染的加粗', /\*\*/],
  ['内部行号', /(?<![A-Za-z0-9])L\d{2,}(?![A-Za-z0-9])|\[资料[-–]\d+\]/],
  // 清理行号时留下的短横；破折号“——”和“1–2”这样的范围不算
  ['多出的短横', /[\u4e00-\u9fa5）)”」][-–][。；，、]/],
];

/**
 * @param {string} html
 * @param {{pieces?: {name: string, count: number, words: number, chapters?: number}, facts?: Record<string, string>}} [options]
 * @returns {{check: string, where: string, detail: string}[]} 空数组表示没有查出问题
 */
export function qualityProblems(html, { pieces, facts = {} } = {}) {
  const list = chapters(html);
  const found = [];
  const add = (check, where, detail) => found.push({ check, where, detail });
  if (!list.length) return [{ check: 'chapters', where: '全文', detail: '没有章节' }];
  // 用户只要求“有图”时，不必每章都配：不适合画图的章硬画，容易画错。分篇的每篇至少一张，不分篇的全文至少一张
  if (!pieces && !list.some((c) => c.figures.length)) add('figure', '全文', '没有 SVG 图');
  if (pieces) {
    // 章名漏标的章节算进前一篇，另报漏标，不误报成字数不足；开头的导言和末尾的结语不属于任何一篇
    let current = 0;
    const owner = list.map((c, i) => {
      const k = Array.from({ length: pieces.count }, (_, n) => n + 1).find((n) => new RegExp(pieces.name + '\\s*(?:' + DIGITS[n - 1] + '|' + n + ')(?!\\d)').test(c.heading));
      if (k) return (current = k);
      if (!current || (i === list.length - 1 && /结语|总结|尾声|小结|收尾|收束/.test(c.heading))) return 0;
      add('piece-label', '第 ' + (i + 1) + ' 章', '章名没有标明属于哪个' + pieces.name);
      return current;
    });
    for (let k = 1; k <= pieces.count; k++) {
      const label = pieces.name + DIGITS[k - 1];
      const own = list.filter((_, i) => owner[i] === k);
      const words = own.reduce((n, c) => n + countWords(c.body), 0);
      if (words < pieces.words) add('words', label, words + ' 字，要求至少 ' + pieces.words);
      if (own.length < (pieces.chapters ?? 1)) add('piece-chapters', label, own.length + ' 章，要求至少 ' + pieces.chapters);
      if (own.length && !own.some((c) => c.figures.length)) add('figure', label, '没有 SVG 图');
    }
  }
  const seen = new Set();
  const crossed = [];
  const prose = flat(list.map((c) => c.body).join('\n'));
  list.forEach((c, i) => {
    const where = '第 ' + (i + 1) + ' 章';
    const all = c.body + '\n' + c.takeaway;
    for (const [name, re] of RESIDUE) if (re.test(all)) add('residue', where, name + '：' + re.exec(all)[0].trim());
    // 分篇长文要便于浏览：长章没有小标题、一段写到三百多字都算不合格
    if (pieces && countWords(c.body) >= 800 && c.subheads < 2) add('layout', where, '小标题 ' + c.subheads + ' 个，长章至少 2 个');
    if (pieces && c.longest > 300) add('layout', where, '最长一段 ' + c.longest + ' 字，不宜超过 300');
    const note = NOTES.exec(all);
    if (note) add('notes', where, note[0]);
    // 同一句话出现两次，包括整句被嵌进另一句里；结论概括正文，不比对
    const own = flat(c.body);
    for (const [s] of c.body.matchAll(/[^。！？\n|]{20,}[。！？]/g)) {
      const key = flat(s).replace(/[。！？]$/, '');
      if (seen.has(key) || prose.indexOf(key, prose.indexOf(key) + 1) < 0) continue;
      seen.add(key);
      if (own.indexOf(key, own.indexOf(key) + 1) >= 0) add('repeat', where, s.trim().slice(0, 40));
      else crossed.push(where + '：' + s.trim().slice(0, 40));
    }
    // 总说 N 项，之后用“第一、第二”或“其一、其二”只数到更小的数
    for (const m of c.body.matchAll(/(?:至少有|共有|分为|列出|归纳为)\s*(\d|[两二三四五六七八九十])\s*(?:个|种|类|项|条|篇|层)/g)) {
      const after = c.body.slice(m.index + m[0].length, m.index + m[0].length + 1500);
      // 同一句里已用顿号列全，后面的“第一、第二”说的是别的事
      if (after.split(/[。\n]/)[0].split('、').length >= number(m[1])) continue;
      // 紧跟着的表格或“名称：说明”各段已列全，再往后的“第一种、第二种”说的也是别的事
      const lead = after.split(/(?:^|[。；：\n]\s*)(?:第|其)一/)[0].split('\n');
      if (lead.filter((l) => l.includes(' | ')).length > number(m[1])) continue;
      if (lead.slice(1).filter((l) => /^\s*[^：。，\n]{2,16}：\S/.test(l)).length >= number(m[1])) continue;
      let reached = 0;
      for (const o of after.matchAll(/(?:^|[。；：\n]\s*)(?:第|其)([一二三四五六七八九十])(?:[，、：是]|种|个)/g)) if (number(o[1]) === reached + 1) reached++;
      if (reached >= 2 && reached < number(m[1])) add('count', where, '“' + m[0] + '”只写到第 ' + reached + ' 项');
    }
    // 结论里点到的外文名称，本章正文没有讲过
    for (const [term] of c.takeaway.matchAll(/(?<![A-Za-z])[A-Z][A-Za-z]{3,}(?![A-Za-z])/g))
      if (!c.body.includes(term)) add('unintroduced', where, '结论提到“' + term + '”，本章正文没有讲');
  });
  // 后面的章节回扣一两句核心观点是正常写法，三句以上才算照搬
  if (crossed.length >= 3) for (const x of crossed) add('repeat', '跨章', x);
  const whole = list.map((c) => c.body).join('\n');
  for (const [name, re] of Object.entries(facts)) if (!new RegExp(re, 'i').test(whole)) add('missing', '全文', '没有讲到：' + name);
  return found;
}

/** 一次流式请求，取回 JSON 对象；没写完或不是 JSON 就抛错，由调用处重试 */
async function ask(prompt, { url, model, key = 'none', body = {} }) {
  const res = await fetch(url.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(180_000),
    body: JSON.stringify({ model, stream: true, messages: [{ role: 'user', content: prompt }], max_tokens: 32_000, stream_options: { include_usage: true }, ...body }),
  });
  if (!res.ok) throw Error('HTTP ' + res.status);
  let raw = '', buf = '', tokens = 0, finish;
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    const lines = (buf += chunk).split('\n');
    buf = lines.pop();
    for (const l of lines) {
      if (!l.startsWith('data: {')) continue;
      const e = JSON.parse(l.slice(6));
      raw += e.choices?.[0]?.delta?.content ?? '';
      finish = e.choices?.[0]?.finish_reason ?? finish;
      tokens = e.usage?.total_tokens ?? tokens;
    }
  }
  const start = raw.indexOf('{');
  if (finish === 'length' || start < 0) throw Error('没有写完结论（' + finish + '）');
  return { tokens, issues: JSON.parse(raw.slice(start, raw.lastIndexOf('}') + 1)).issues ?? [] };
}

const REPLY = '拿不准的不报，措辞、文风、详略不报。只返回一个 JSON 对象 {"issues":[{"chapter":1,"quote":"有问题的文字，逐字复制 6 到 40 个字","against":"与它不符的正文，逐字复制 6 到 40 个字","why":"一句话"}]}，没有问题时 issues 为空数组。引用文字用「」，不要用英文双引号。';

/** 请审核模型查代码判断不了的问题；引用的句子由代码核实，成品里找不到的不采用 */
export async function judge(html, options) {
  const list = chapters(html);
  const name = (c, i) => '第' + (i + 1) + '章 ' + c.heading;
  const jobs = list.flatMap((c, i) => (c.figures.length ? [{ check: 'judge-figure', chapter: i + 1, prompt: name(c, i) + '\n' + c.body + '\n\n配图文字（按出现顺序）：\n' + c.figures.join('\n') +
    '\n\n逐个核对配图里每个名称和它下面的内容，在正文里是不是说的同一件事。只报配图与正文不符，例如把甲的内容标成乙；把“可能”画成确定、文字明确写错关联对象也算。仅提供文字，不推断图中连线方向；简写、概括不算。quote 填配图文字，against 填正文。' + REPLY }] : []));
  jobs.unshift({ check: 'judge-contradiction', prompt: list.map((c, i) => name(c, i) + '\n' + c.body + '\n结论：' + c.takeaway).join('\n\n') +
    '\n\n以上是一份成品。只报三类问题：一、前后说法互相矛盾；二、后文说前文讲过某内容，实际没有讲，against 留空；' +
    '三、两个不同的章把同一组内容（例如同样几条原因、同样几个概念的解释）都完整展开讲了一遍，换了措辞也算，quote 和 against 各填一章里的一句，同一组只报一次。后文用一两句话回扣前文不算。' + REPLY });
  // 读者验收：给出用户原话和受众时才查。审核模型只看成品，不看附件，和真正的读者一样
  if (options.request) jobs.push({ check: 'judge-reader', prompt: '用户的要求：' + options.request + '\n目标读者：' + (options.audience || '按用户的要求判断') + '\n\n' +
    list.map((c, i) => name(c, i) + '\n' + c.body + '\n结论：' + c.takeaway).join('\n\n') +
    '\n\n你就是目标读者，没有看过写作用的附件，也没有参加过之前的讨论。从头读到尾，只报三类问题：' +
    '一、这句话对你没用，它在介绍稿子或讲座怎么策划（时长、改名、分几场、演讲逻辑），或在说资料、讨论过程本身，而不是讲内容；' +
    '二、没看过附件就看不懂，例如突然出现没交代过的人、产品、实验，或“这句话”“上述案例”找不到所指；' +
    '三、这一章读完，没有回答章名提出的问题（quote 填章名）。' +
    '用户要的本来就是策划方案时，第一类不算；为引出下一部分而写的过渡句、对适用范围的说明不算。同一段只报最严重的一句，against 留空。' + REPLY });
  const source = flat(list.map((c) => c.heading + c.body + c.takeaway + c.figures.join('')).join(''));
  // 引文允许用省略号跳过中间内容，每一段都要在成品里找得到
  const quoted = (s, inText = source) => {
    const parts = String(s ?? '').split(/…+|\.{3,}/).map(flat).filter(Boolean);
    return parts.join('').length >= 4 && parts.every((part) => inText.includes(part));
  };
  /** @type {{tokens: number, dropped: number, problems: {check: string, where: string, detail: string}[]}} */
  const out = { tokens: 0, dropped: 0, problems: [] };
  // 同时最多 2 个请求；限流或没写完时隔 5、15、30 秒再试，仍失败就整份算没审完
  const retry = async (prompt, waits = [5, 15, 30]) => {
    try {
      return await ask(prompt, options);
    } catch (error) {
      if (!waits.length) throw error;
      await new Promise((done) => setTimeout(done, waits[0] * 1000));
      return retry(prompt, waits.slice(1));
    }
  };
  await Promise.all(Array.from({ length: 2 }, async () => {
    for (let job; (job = jobs.shift()); ) {
      const got = await retry(job.prompt);
      out.tokens += got.tokens;
      for (const x of got.issues) {
        const chapter = list[Number(x.chapter) - 1];
        const supported = job.check === 'judge-figure'
          ? Number(x.chapter) === job.chapter && chapter.figures.some((f) => quoted(x.quote, flat(f))) && quoted(x.against, flat(chapter.body))
          : quoted(x.quote) && (!x.against || quoted(x.against));
        if (!Number.isInteger(Number(x.chapter)) || !chapter || !supported) out.dropped++;
        else out.problems.push({ check: job.check, where: '第 ' + x.chapter + ' 章', detail: '「' + x.quote + '」' + (x.against ? ' 对照「' + x.against + '」' : '') + '：' + x.why });
      }
    }
  }));
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { parseArgs } = await import('node:util');
  const { values: o, positionals: files } = parseArgs({ allowPositionals: true, options: { pieces: { type: 'string' }, facts: { type: 'string' }, judge: { type: 'boolean' }, request: { type: 'string' }, audience: { type: 'string' } } });
  if (!files.length) throw Error('传入至少一份 HTML 成品');
  const [name, count, words, per] = o.pieces?.split(':') ?? [];
  const spec = {
    pieces: name ? { name, count: Number(count), words: Number(words), chapters: Number(per) || 1 } : undefined,
    facts: o.facts ? JSON.parse(await fs.readFile(o.facts, 'utf8')) : {},
  };
  const env = process.env;
  if (o.judge && !(env.QUALITY_URL && env.QUALITY_MODEL)) throw Error('--judge 需要 QUALITY_URL 和 QUALITY_MODEL');
  const rows = [];
  // 逐份审，避免几份同时跑触发限流
  for (const file of files) {
    const html = await fs.readFile(file, 'utf8');
    const problems = qualityProblems(html, spec);
    let note;
    if (o.judge) {
      try {
        const more = await judge(html, { url: env.QUALITY_URL, model: env.QUALITY_MODEL, key: env.QUALITY_KEY, request: o.request, audience: o.audience, body: JSON.parse(env.QUALITY_BODY || '{}') });
        problems.push(...more.problems);
        note = '审核模型 ' + more.tokens + ' Token，另有 ' + more.dropped + ' 条引文对不上，未采用';
      } catch (error) {
        // 没审成不能当作没问题
        problems.push({ check: 'judge', where: '全文', detail: '审核没有完成：' + error.message });
      }
    }
    rows.push({ file, problems, note });
  }
  for (const { file, problems, note } of rows) {
    console.log('\n' + (problems.length ? '不合格 ' : '合格 ') + file + (note ? '（' + note + '）' : ''));
    for (const x of problems) console.log('  ' + x.check + ' ' + x.where + ' ' + x.detail);
  }
  const passed = rows.filter((r) => !r.problems.length).length;
  console.log('\n合格 ' + passed + '/' + rows.length);
  if (passed < rows.length) process.exitCode = 1;
}
