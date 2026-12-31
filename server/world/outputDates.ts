/**
 * 从提问里认出“问哪几天的产量”，换算成来源站点日期的范围。只做日历加减，不涉及时区，也不看本机时间。
 *
 * 认得：今天、昨天、前天、当班；上周、本周；上周三、周五；12月24日、24号、2026-12-24、12/24、去年12月24日；
 * 上个月、本月、12月、2026年12月（按自然月，当月算到今天）；近 7 天、最近两周、近一个月（含今天往回数，一个月按 30 天）；
 * 以及“A 到 B”“A 以来”“A 至今”。一周从周一算起。没写年份或月份时，日子取离站点日期最近的，月份取最近已开始的。
 * 月底、上旬、周末、季度、“截至某日”等不认，交给模型自己查。
 */
export interface DateSpan { name: string; from: string; to: string }

const DAY = 86_400_000;
const at = (date: string) => Date.parse(`${date}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (date: string, n: number) => iso(at(date) + n * DAY);
/** 周一为 0 */
const weekday = (date: string) => (new Date(at(date)).getUTCDay() + 6) % 7;
export const eachDay = ({ from, to }: { from: string; to: string }) =>
  Array.from({ length: Math.max(0, Math.round((at(to) - at(from)) / DAY) + 1) }, (_, i) => addDays(from, i));

/** 拼出日期；2 月 30 日这类不存在的返回 undefined。月份可以越界（0 是上一年 12 月） */
function make(year: number, month: number, day: number): string | undefined {
  const ms = Date.UTC(year, month - 1, day);
  return new Date(ms).getUTCDate() === day ? iso(ms) : undefined;
}
const nearest = (dates: Array<string | undefined>, today: string) =>
  dates.filter((d): d is string => !!d).sort((a, b) => Math.abs(at(a) - at(today)) - Math.abs(at(b) - at(today)))[0];

const WEEK = '(?:周|星期|礼拜)';
/** 只写“24号”时，后面要像在说日期，免得把“3号线”“2号机”当成日子 */
const DAY_ONLY_TAIL = '(?=\\s*(?:$|[的到至和与、，,~～—–-]|产|达成|一共|总共|共|做|生产|完成|合格|多少|以来|开始|起))';
/** 后面跟着这些字时说的只是一个月里的某一段 */
const WHOLE = '(?!\\s*的?(?:底|初|末|中(?!班)|上旬|下旬|前|后|第|同期|头))';
/** “7”“十四”“两” → 数字；认不出返回 undefined */
function count(text: string): number | undefined {
  if (/^\d+$/.test(text)) return +text;
  const digit = (c: string) => '零一二三四五六七八九'.indexOf(c === '两' ? '二' : c);
  const m = text.match(/^([一二两三四五六七八九])?(十)?([一二两三四五六七八九])?$/);
  if (!m || (!m[2] && m[1] && m[3])) return undefined;
  return m[2] ? (m[1] ? digit(m[1]) : 1) * 10 + (m[3] ? digit(m[3]) : 0) : digit(m[1] ?? m[3] ?? '零');
}
const TOKEN = new RegExp([
  '(?<ymd>(?<![\\w.]|(?<!\\d)-)(?<y>\\d{4})(?:[-/.](?<m1>\\d{1,2})[-/.](?<d1>\\d{1,2})(?!\\w|-(?!\\d{4}))|年(?<m2>\\d{1,2})月(?<d2>\\d{1,2})[日号]?))',
  '(?<md>(?<rel>去年|今年)?的?(?<!\\d)(?<m3>\\d{1,2})月(?:份的?)?(?<d3>\\d{1,2})(?:[日号]|(?!\\d)))',
  // 纯数字的 12/24、12-24：两边不能再连着数字、字母，后面不能是单位
  '(?<slash>(?<![\\w./-])(?<m4>\\d{1,2})[-/](?<d4>\\d{2})(?!\\s*(?:[\\w./%％:：-]|[点时件台套个人班月号])))',
  `(?<dd>(?<![\\d第近前去连续月]|(?<![日号])-)(?:(?<relm>上个?月|本月|这个?月)的?)?(?<d5>\\d{1,2})[日号]${DAY_ONLY_TAIL})`,
  // 整月。“上个月底”“上个月前三天”“比上个月同期”说的不是整月，不认
  `(?<mon>(?:(?<ym>(?<!\\d)\\d{4})年|(?<rel3>去年|今年)的?)?(?<![\\d第])(?<m6>\\d{1,2})月(?:份)?(?!\\s*\\d|龄)${WHOLE}|(?<relm2>上+个?月|本月|当月|这个?月)${WHOLE})`,
  // “近 7 天”“过去两周”“最近一个月”
  '(?<roll>(?<!附)(?:最近|近|过去)的?\\s*(?<rn>\\d{1,2}|[一二两三四五六七八九十]{1,3}|半)\\s*个?(?<ru>天|日|周|星期|礼拜|月)(?![均龄]))',
  // “上周一共”“上周五个班”说的是整周
  `(?<wd>(?<rw>上+一?个?|[本这]一?个?)?(?<![下每])${WEEK}(?<w>[一二三四五六日天](?![共直起样个均]|\\s*条)))`,
  `(?<wk>(?<rw2>上+一?个?|[本这]一?个?)${WEEK}(?!末))`,
  '(?<today>今[天日]|当班|这[一个]*班)', '(?<yday>昨[天日晚])', '(?<yday2>(?<!大)前[天日](?!气))',
  '(?<now>至今|到?目前(?:为止)?|到?现在(?:为止)?)',
].join('|'), 'g');

/**
 * 认不出，或写法说的不是确定的某几天（“截至 12 月 24 日”“24 日之后”）时返回空。
 */
export function parseDates(text: string, today: string): DateSpan[] {
  const [year, month] = today.split('-').map(Number);
  const spans: Array<DateSpan & { start: number; end: number; week?: number }> = [];
  for (const m of text.matchAll(TOKEN)) {
    const g = m.groups!;
    const start = m.index;
    const end = start + m[0].length;
    const last = spans.at(-1);
    const gap = last ? text.slice(last.end, start) : undefined;
    const ranged = gap !== undefined && /^\s*(?:到|至|[~～—–-]+)\s*$/.test(gap);
    // “24、25号”“10到12月”前面还有一个没写单位的数：只认后一个会少算，整句都不认
    const dangling = /\d\s*[、，,和与到至~～—–-]\s*$/.test(text.slice(last?.end ?? 0, start));
    if (g.now) {
      // “12月24日至今”“本周到目前”接在前一个日子后面；单独出现才表示今天
      if (last && gap!.trim() === '' && last.from <= today) Object.assign(last, { to: today, end, name: last.to === today ? last.name : `${last.name}至今` });
      else if (!last) spans.push({ name: '今天', from: today, to: today, start, end });
      continue;
    }
    let from: string | undefined;
    let to: string | undefined;
    let name = '';
    let week: number | undefined;
    const monday = addDays(today, -weekday(today));
    const back = (rel: string | undefined) => (rel?.match(/上/g) ?? []).length;
    if (g.ymd) from = make(+g.y, +(g.m1 ?? g.m2), +(g.d1 ?? g.d2));
    else if (g.md || g.slash) {
      const [mm, dd] = [+(g.m3 ?? g.m4), +(g.d3 ?? g.d4)];
      if (mm < 1 || mm > 12) { if (g.slash) continue; return []; }
      from = g.rel ? make(year - (g.rel === '去年' ? 1 : 0), mm, dd) : nearest([year - 1, year, year + 1].map((y) => make(y, mm, dd)), today);
    } else if (g.dd) {
      const day = +g.d5;
      if (dangling) return [];
      // “12月24日到26日”的 26 日跟着前一个日子的年月
      const base = last && /^\s*(?:到|至|和|与|、|[~～—–-]+)\s*$/.test(gap!) ? last.to.split('-').map(Number) : undefined;
      if (g.relm) from = make(year, month - (g.relm.startsWith('上') ? 1 : 0), day);
      else if (base) from = make(base[0], base[1], day);
      else from = nearest([-1, 0, 1].map((n) => make(year, month + n, day)), today);
    } else if (g.wd) {
      const n = '一二三四五六日'.indexOf(g.w === '天' ? '日' : g.w);
      // “上周三到周五”的周五跟着上周；只写“周三”取最近已到的那个
      week = g.rw ? back(g.rw) : (ranged || /^\s*[和与、]\s*$/.test(gap ?? '')) ? last?.week : undefined;
      week ??= n <= weekday(today) ? 0 : 1;
      from = addDays(monday, n - 7 * week);
      name = m[0];
    } else if (g.wk) {
      week = back(g.rw2);
      from = addDays(monday, -7 * week);
      to = week ? addDays(from, 6) : today;
      name = m[0];
    } else if (g.mon) {
      let y = year;
      let mm = month - (g.relm2 ? back(g.relm2) : 0);
      if (g.m6) {
        if (dangling) return [];
        mm = +g.m6;
        if (mm < 1 || mm > 12) return [];
        // 没写年份：取最近已开始的那个月（1 月问“12月”是上一年的）
        y = g.ym ? +g.ym : g.rel3 ? year - (g.rel3 === '去年' ? 1 : 0) : mm > month ? year - 1 : year;
      }
      from = make(y, mm, 1);
      const end = addDays(iso(Date.UTC(y, mm, 1)), -1);
      to = from && from <= today && end > today ? today : end;
      name = m[0];
    } else if (g.roll) {
      const n = g.rn === '半' ? (g.ru === '月' ? 0.5 : undefined) : count(g.rn);
      const days = n && n * (g.ru === '月' ? 30 : /[天日]/.test(g.ru) ? 1 : 7);
      if (!days) return [];
      from = addDays(today, 1 - days);
      to = today;
      name = `${m[0]}（含今天）`;
    } else {
      from = addDays(today, g.today ? 0 : g.yday ? -1 : -2);
      name = g.today ? '今天' : g.yday ? '昨天' : '前天';
    }
    if (!from) return [];
    to ??= from;
    const span = { name: name || from, from, to, start, end, week };
    // “截至某日”“某日之后”不是确定的几天；“某日以来”算到今天
    if (/(?:截至|截止到?|自从?|早于|晚于)\s*$/.test(text.slice(0, start)) && !/^\s*(?:到|至|以来|起)/.test(text.slice(end))) return [];
    if (/^\s*(?:之后|以后|之前|以前|前|后)/.test(text.slice(end))) return [];
    if (/^\s*(?:以来|开始|起(?!来))/.test(text.slice(end)) && from <= today) { span.to = today; span.name += '以来'; }
    if (ranged) {
      if (to < last!.from) return [];
      Object.assign(last!, { name: `${last!.name}到${span.name}`, to: span.to, end, week });
    } else spans.push(span);
  }
  // 同一段说两遍只留一次
  return spans.filter((s, i) => spans.findIndex((o) => o.from === s.from && o.to === s.to) === i).map(({ name, from, to }) => ({ name, from, to }));
}

/** 提问里还有认不出的时间范围（“上周和上个月”的上个月） */
export const hasOtherPeriod = (text: string) =>
  /上个?月|本月|这个?月|下个?月|\d月|季度|[去今前明全]年|\d{4}年|同期|近\s*[\d一二两三四五六七八九十几]|最近|过去|周末|大前[天日]|下个?(?:周|星期|礼拜)|截[至止]/.test(withoutDates(text));

/** 去掉认得的日期写法后还剩什么 */
export const withoutDates = (text: string) => text.replace(TOKEN, '');
