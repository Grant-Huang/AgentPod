/**
 * 从提问里认出“问哪几天的产量”，换算成来源站点日期的范围。只做日历加减，不涉及时区，也不看本机时间。
 *
 * 认得：今天、昨天、前天、当班；上周、本周；上周三、周五；12月24日、24号、2026-12-24、12/24、去年12月24日；
 * 上个月、本月、12月、十二月、2026年12月（按自然月，当月算到今天）；近 7 天、最近两周、近一个月（含今天往回数，一个月按 30 天）；
 * 本季度、上季度、四季度、2026年Q3；今年、去年、2025年、年初至今（自然季度、自然年，当期算到今天）；周末、上周末（周六和周日，只写“周末”取最近已开始的）；
 * 上半年、去年下半年；前三季度、一到三季度、今年前 11 个月；月底、上个月底、11月底（按最后 3 天算，作为区间的一端时算最后一天）；
 * 以及“A 到 B”“A 以来”“A 至今”。一周从周一算起。没写年份或月份时，日子取离站点日期最近的，月份取最近已开始的。
 * 上旬、下旬、年底、季度末、“截至某日”等不认，交给模型自己查。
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
/** 中文数字开头：“本月二十四日”“今年十二月二十四日”。“一共”“一个”不算；“本季度十一月”另按月份认 */
const CN_DIGIT = '(?:[二三四五六七八九十]|一(?![共个]))';
const CN = `(?!(?:十[一二]?|[一二三四五六七八九])月(?!\\s*(?:\\d|${CN_DIGIT})))${CN_DIGIT}`;
/** 后面跟着这些字时说的只是一个月里的某一段 */
const WHOLE = `(?!\\s*的?(?:底|初|末|中(?!班)|上旬|下旬|前|后|第|最后|最初|同期|头|[上下]半|${CN}))`;
/** “今年上半年”“今年前三季度”“今年一二季度”“去年同期”说的不是整年 */
const WHOLE_YEAR = `(?!\\s*的?(?:底|初|末|年|中(?!班)|前|后|第|同期|头|最后|最初|[上下]半|${CN}|\\d|[Qq]\\d|[春夏秋冬暑寒]|国庆|五一|元旦))`;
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
  // 月底。“到月底”“下个月底”“每月底”说的是以后或好几次，不认；“月末班”是末班
  `(?<mend>(?:(?:(?:(?<ey>(?<!\\d)\\d{4})年|(?<erel>去年|今年)的?)?(?<![\\d第一二三四五六七八九十])(?<em>\\d{1,2}|十[一二]?|[一二三四五六七八九])月(?:份)?|(?<erel2>上+个?月|本月|当月|这个?月))(?:的?月)?|(?<![\\d第一二三四五六七八九十上本当这下每个各])月)[底末](?!班))`,
  // 整月。“上个月底”“上个月前三天”“比上个月同期”说的不是整月，不认
  `(?<mon>(?:(?<ym>(?<!\\d)\\d{4})年|(?<rel3>去年|今年)的?)?(?<![\\d第一二三四五六七八九十])(?<m6>\\d{1,2}|十[一二]?|[一二三四五六七八九])月(?:份)?(?!\\s*\\d|龄)${WHOLE}|(?<relm2>上+个?月|本月|当月|这个?月)${WHOLE})`,
  // 季度。“前三季度”“一二季度”“Q2型号”不认
  `(?<qtr>(?:(?:(?<qy>(?<!\\d)\\d{4})年?|(?<qrel>去年|今年))的?|(?<![前近后\\d一二三四]))第?(?<qn>[一二三四1-4])季度${WHOLE}`
    + `|(?:(?:(?<qy2>(?<!\\d)\\d{4})年?|(?<qrel2>去年|今年))的?|(?<![A-Za-z0-9_-]))[Qq](?<qn2>[1-4])(?![\\w-]|\\s*(?:型|产品|线|机|系列|级))${WHOLE}`
    + `|(?<qrel3>上+一?个?|[本这]一?个?|当)季度${WHOLE})`,
  // 从年初累计的几个季度、几个月，和半年。“前三个月”没写年份时可能是最近三个月，不认
  `(?<cum>(?:(?<cy>(?<!\\d)\\d{4})年?|(?<crel>去年|今年))?的?(?:前(?<cq>[一二两三四1-4])个?季度|第?(?<![\\dQq前近后一二三四])(?<qa>[一二三四1-4])\\s*(?:到|至|[~～—–-])\\s*第?(?<qb>[一二三四1-4])季度)${WHOLE}`
    + `|(?:(?<cy2>(?<!\\d)\\d{4})年?|(?<crel2>去年|今年))的?前(?<cm>\\d{1,2}|十[一二]?|[一二两三四五六七八九])个月`
    + `|(?:(?<cy3>(?<!\\d)\\d{4})年?|(?<crel3>去年|今年))?的?(?<half>[上下])半年度?(?!\\s*的?(?:底|初|末|前|后|第|最后|同期)))`,
  // 年。“年初”只在“年初至今”“年初以来”里认
  '(?<ystart>(?:今年?|(?<![去今前明后年\\d]))年初(?=\\s*(?:至|到|以来|起(?!来)|开始)))',
  `(?<yr>(?:今年|本年|去年|(?<!\\d)(?<yy>\\d{4})年)度?${WHOLE_YEAR})`,
  // 周末。“本周末班”是本周的末班，不认
  `(?<wend>(?:(?<rw3>上+一?个?|[本这]一?个?)|(?<![下每个两几次]|[每下]周))周末(?!班))`,
  // “近 7 天”“过去两周”“最近一个月”
  '(?<roll>(?<!附)(?:最近|近|过去)的?\\s*(?<rn>\\d{1,2}|[一二两三四五六七八九十]{1,3}|半)\\s*个?(?<ru>天|日|周|星期|礼拜|月)(?![均龄末]))',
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
    const cnDangling = /[一二三四五六七八九十]\s*[、，,和与到至~～—–-]\s*$/.test(text.slice(last?.end ?? 0, start));
    if (g.now) {
      // “12月24日至今”“本周到目前”接在前一个日子后面；单独出现才表示今天
      if (last && gap!.trim() === '' && last.from <= today) Object.assign(last, { to: today, end, name: last.to === today ? last.name : `${last.name}至今` });
      else if (!last && /[年初底末月季度周]\s*$/.test(text.slice(0, start))) return []; // “去年初至今”：起点没认出
      else if (!last) spans.push({ name: '今天', from: today, to: today, start, end });
      continue;
    }
    let from: string | undefined;
    let to: string | undefined;
    let name = '';
    let week: number | undefined;
    const monday = addDays(today, -weekday(today));
    /** 正在进行的一段算到今天 */
    const clip = (a: string | undefined, b: string) => (a && a <= today && b > today ? today : b);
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
    } else if (g.mend) {
      if (/(?:到|至|离|距离?)\s*$/.test(text.slice(0, start)) && !ranged) return [];
      let y = year;
      let mm = month - (g.erel2 ? back(g.erel2) : 0);
      if (g.em) {
        mm = count(g.em) ?? 0;
        if (dangling || cnDangling || mm < 1 || mm > 12) return [];
        y = g.ey ? +g.ey : g.erel ? year - (g.erel === '去年' ? 1 : 0) : mm > month ? year - 1 : year;
      }
      const lastDay = (n: number) => addDays(iso(Date.UTC(y, n, 1)), -1);
      // 只写“月底”：这个月的最后 3 天还没到，就是上个月底
      if (!g.em && !g.erel2 && addDays(lastDay(mm), -2) > today) mm -= 1;
      const after = text.slice(end);
      // 作为区间的一端（“上个月底至今”“年初到上个月底”）或“月底那天”是最后一天；“月底五天”按说的天数
      const single = ranged || /^\s*(?:的?(?:那一?天|当[天日])|以来|开始|起(?!来)|至|到)/.test(after);
      const said = after.match(/^\s*的?(?:最后|后)?的?\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*天/);
      const n = single ? 1 : said ? count(said[1]) ?? 0 : 3;
      if (n < 1 || n > 15) return [];
      from = addDays(lastDay(mm), 1 - n);
      to = single ? from : clip(from, lastDay(mm));
      name = single ? m[0] : `${m[0]}（按最后 ${n} 天算）`;
    } else if (g.cum) {
      const num = (t: string) => count(t) ?? 0;
      const [abs, rel] = [g.cy ?? g.cy2 ?? g.cy3, g.crel ?? g.crel2 ?? g.crel3];
      // 换成起止月份
      const [first, final] = g.half ? (g.half === '上' ? [1, 6] : [7, 12]) : g.cm ? [1, num(g.cm)] : g.cq ? [1, 3 * num(g.cq)] : [3 * num(g.qa) - 2, 3 * num(g.qb)];
      if (final < first || final > 12) return [];
      // 没写年份：最后一段还没开始就是上一年的。1 月问“前三季度”“下半年”说的是去年
      const y = abs ? +abs : rel ? year - (rel === '去年' ? 1 : 0) : (g.half ? first : final - 2) > month ? year - 1 : year;
      from = iso(Date.UTC(y, first - 1, 1));
      to = clip(from, addDays(iso(Date.UTC(y, final, 1)), -1));
      name = m[0];
    } else if (g.mon) {
      let y = year;
      let mm = month - (g.relm2 ? back(g.relm2) : 0);
      if (g.m6) {
        if (dangling || cnDangling) return [];
        mm = count(g.m6) ?? 0;
        if (mm < 1 || mm > 12) return [];
        // 没写年份：取最近已开始的那个月（1 月问“12月”是上一年的）
        y = g.ym ? +g.ym : g.rel3 ? year - (g.rel3 === '去年' ? 1 : 0) : mm > month ? year - 1 : year;
      }
      from = make(y, mm, 1);
      const end = addDays(iso(Date.UTC(y, mm, 1)), -1);
      to = clip(from, end);
      name = m[0];
    } else if (g.qtr) {
      if (/[一二三四1-4]\s*[、，,和与到至~～—–-]\s*$/.test(text.slice(last?.end ?? 0, start)) && !g.qrel3) return [];
      const current = Math.ceil(month / 3);
      const q = g.qrel3 ? current - back(g.qrel3) : +(g.qn2 ?? ('一二三四'.indexOf(g.qn) + 1 || g.qn));
      const [abs, rel] = [g.qy ?? g.qy2, g.qrel ?? g.qrel2];
      // 没写年份：取最近已开始的那个季度
      const y = g.qrel3 ? year : abs ? +abs : rel ? year - (rel === '去年' ? 1 : 0) : q > current ? year - 1 : year;
      from = iso(Date.UTC(y, 3 * q - 3, 1));
      to = clip(from, addDays(iso(Date.UTC(y, 3 * q, 1)), -1));
      name = m[0];
    } else if (g.ystart) {
      from = make(year, 1, 1);
      name = '年初';
    } else if (g.yr) {
      if (g.yy && dangling) return [];
      const y = g.yy ? +g.yy : g.yr.startsWith('去年') ? year - 1 : year;
      from = make(y, 1, 1);
      to = clip(from, make(y, 12, 31)!);
      name = m[0];
    } else if (g.wend) {
      // 只写“周末”：本周六还没到就是上一个周末
      week = g.rw3 ? back(g.rw3) : weekday(today) >= 5 ? 0 : 1;
      from = addDays(monday, 5 - 7 * week);
      to = clip(from, addDays(from, 1));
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
    // “前年三季度”“明年上半年”：只认得后半截会算错年份
    if (/[前明后]年的?\s*$/.test(text.slice(0, start))) return [];
    // “今年不算12月”“周末以外”：要的正好不是这几天
    if (/(?:除了?|不含|不算|不包括|不包含|扣除|去掉|排除)\s*$/.test(text.slice(0, start)) || /^\s*(?:以外|之外|除外|外(?=的|产|，|,|$))/.test(text.slice(end))) return [];
    if (/^\s*(?:之后|以后|之前|以前|前|后)/.test(text.slice(end))) return [];
    if (/^\s*(?:以来|开始|起(?!来))/.test(text.slice(end)) && from <= today) { span.to = today; span.name += '以来'; }
    // “今年上周”“本季度的12月”说的是后面那段；“本月周末”是好几个周末，不认
    if (last && last.from !== last.to && /^\s*的?\s*$/.test(gap!)) {
      if (from < last.from || to > last.to || (g.wend && eachDay(last).length > 7) || (g.mend && eachDay(last).length > 31)) return [];
      spans.pop();
    }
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
  /上个?月|本月|这个?月|下个?月|\d月|季度|[Qq][1-4](?![\w-])|半年|半月|年[初底末]|同比|环比|[去今前明全]年|\d{4}年|同期|近\s*[\d一二两三四五六七八九十几]|最近|过去|周末|大前[天日]|下个?(?:周|星期|礼拜)|截[至止]/.test(withoutDates(text).replace(/[各每]个?(?:季度|月)|全年/g, ''));

/** 去掉认得的日期写法后还剩什么 */
export const withoutDates = (text: string) => text.replace(TOKEN, '');
