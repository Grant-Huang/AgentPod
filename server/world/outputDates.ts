/**
 * 从提问里认出“问哪几天的产量”，换算成来源站点日期的范围。只做日历加减，不涉及时区，也不看本机时间。
 *
 * 认得：今天、昨天、前天、当班；上周、本周；上周三、周五；12月24日、24号、2026-12-24、12/24、去年12月24日；
 * 上个月、本月、12月、十二月、2026年12月（按自然月，当月算到今天）；近 7 天、最近两周、近一个月（含今天往回数，一个月按 30 天）；
 * 本季度、上季度、四季度、2026年Q3；今年、去年、2025年、年初至今（自然季度、自然年，当期算到今天）；周末、上周末（周六和周日，只写“周末”取最近已开始的）；
 * 上半年、去年下半年；前三季度、一到三季度、今年前 11 个月；月底、上个月底、11月底（按最后 3 天算，作为区间的一端时算最后一天）；
 * 上旬（1–10 日）、中旬、下旬（21 日到月末）；季度末（最后 3 天）、年底（12 月整月），作为区间的一端时也算最后一天；
 * 以及“A 到 B”“A 以来”“A 至今”。一周从周一算起。没写年份或月份时，日子取离站点日期最近的，月份取最近已开始的。
 * 月初、季度初（最前 3 天）、年初（1 月整月）、年中（6 月整月），作为区间的一端时算第一天（年中：起点 7 月 1 日，终点 6 月 30 日）；
 * “截至目前”和“到目前”一样指今天；“截至某日”“到某日为止”“到某日一共”：没说起点就从当年 1 月 1 日累计，“本月截至 24 日”从月初累计。
 * “月底前”“某日之后”“本季度下旬”等不认，交给模型自己查。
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
const DAY_ONLY_TAIL = '(?=\\s*(?:$|[的到至和与、，,~～—–-]|产|达成|一共|总共|总计|累计|为止|共|做|生产|完成|合格|多少|以来|开始|起))';
/** 中文数字开头：“本月二十四日”“今年十二月二十四日”。“一共”“一个”不算；“本季度十一月”另按月份认 */
const CN_DIGIT = '(?:[二三四五六七八九十]|一(?![共个]))';
const CN = `(?!(?:十[一二]?|[一二三四五六七八九])月(?!\\s*(?:\\d|${CN_DIGIT})))${CN_DIGIT}`;
/** 后面跟着这些字时说的只是一个月里的某一段 */
const WHOLE = `(?!\\s*的?(?:底|初|末|中(?!班)|上旬|下旬|前|后|第|最后|最初|同期|头|[上下]半|[上中下]\\s*[、，,和与到至]|${CN}))`;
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
  `(?<mend>(?:(?:(?:(?<ey>(?<!\\d)\\d{4})年|(?<erel>去年|今年)的?)?(?<![\\d第一二三四五六七八九十])(?<em>\\d{1,2}|十[一二]?|[一二三四五六七八九])月(?:份)?|(?<erel2>上+个?月|本月|当月|这个?月))(?:的?月)?|(?<![\\d第一二三四五六七八九十上本当这下每个各次])月)(?<mat>[底末初])(?!班))`,
  // 旬。“下个月上旬”“每月下旬”不认
  `(?<xun>(?:(?:(?:(?<xy>(?<!\\d)\\d{4})年|(?<xrel>去年|今年)的?)?(?<![\\d第一二三四五六七八九十])(?<xm>\\d{1,2}|十[一二]?|[一二三四五六七八九])月(?:份)?|(?<xrel2>上+个?月|本月|当月|这个?月))的?|(?<!月的?|[每各上中下]))(?<xa>[上中下])(?<xb>[中下])?旬(?!\\s*的?(?:末|最后|最初|头|第)))`,
  // 季度末、年底。“每季度末”“每年年底”“下季度末”不认
  `(?<qend>(?:(?:(?:(?<qey>(?<!\\d)\\d{4})年?|(?<qerel>去年|今年))的?|(?<![前近后\\d一二三四]))第?(?<qen>[一二三四1-4])季度|(?<qerel2>上+一?个?|[本这]一?个?|当)季度|(?<![前近后\\d一二三四每各个下])季度?)的?(?<qat>[底末初])(?!班))`,
  `(?<yend>(?:(?:(?<yey>(?<!\\d)\\d{4})年|(?<yerel>去年|今年|本年))的?年?|(?<![去今前明后本每上半次大\\d]|[每往历]年的?)年)(?<yat>[底末初])(?!班))`,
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
  // “今年中”多半是“今年之内”，“一年中”“年中无休”也不是六月
  `(?<ymid>(?:(?<my>(?<!\\d)\\d{4})年?|(?<mrel>去年|今年|本年)的?|(?<![去今前明后本每上半一两几全整这\\d]|[每往历]年的?))年中(?!班|无|间))`,
  `(?<yr>(?:今年|本年|去年|(?<!\\d)(?<yy>\\d{4})年)度?${WHOLE_YEAR})`,
  // 周末。“本周末班”是本周的末班，不认
  `(?<wend>(?:(?<rw3>上+一?个?|[本这]一?个?)|(?<![下每个两几次]|[每下]周))周末(?!班))`,
  // “近 7 天”“过去两周”“最近一个月”
  '(?<roll>(?<!附)(?:最近|近|过去)的?\\s*(?<rn>\\d{1,2}|[一二两三四五六七八九十]{1,3}|半)\\s*个?(?<ru>天|日|周|星期|礼拜|月)(?![均龄末]))',
  // “上周一共”“上周五个班”说的是整周
  `(?<wd>(?<rw>上+一?个?|[本这]一?个?)?(?<![下每])${WEEK}(?<w>[一二三四五六日天](?![共直起样个均]|\\s*条)))`,
  `(?<wk>(?<rw2>上+一?个?|[本这]一?个?)${WEEK}(?!末))`,
  '(?<today>今[天日]|当班|这[一个]*班)', '(?<yday>昨[天日晚])', '(?<yday2>(?<!大)前[天日](?!气))',
  '(?<now>至今(?![年天日])|到?目前(?:为止)?|到?现在(?:为止)?)',
].join('|'), 'g');

/**
 * 认不出，或写法说的不是确定的某几天（“24 日之后”“月底前”）时返回空。
 */
export function parseDates(text: string, today: string): DateSpan[] {
  // “今年各月下旬”“上个月每周三”只要其中一部分，不能给整段合计
  if (/[每各]个?(?:周末|(?:月|季度?|年|周|星期|礼拜)的?[年月]?(?:[上中下]{1,2}旬|[底末初]|[二三四五六天]|一(?!共)|日(?!均)))/.test(text)) return [];
  const [year, month] = today.split('-').map(Number);
  const spans: Array<DateSpan & { start: number; end: number; week?: number; asOf?: boolean }> = [];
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
    // “截至昨天”“到昨天为止”“到上个月底一共”：从头累计到这一天。“截至24日当天”只是那一天；“截至当班”“截至目前”和“到目前”一样指今天
    const before = text.slice(0, start);
    const cumulative = !/班/.test(m[0]) && !/^\s*的?当[天日]/.test(text.slice(end)) && (/截[至止]到?\s*$/.test(before) || (/(?:到|至)\s*$/.test(before) && !ranged && /^\s*(?:为止|一共|总共|总计|共|累计)/.test(text.slice(end))));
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
    } else if (g.mend || g.qend || g.yend) {
      // “月初一周”“年初三”“年底一个月”不是默认的那几天；“月底五天”“月初一共”照常
      if (new RegExp(`^\\s*的?(?!一共|[\\d一二两三四五六七八九十]+\\s*天)[\\d一二两三四五六七八九十${g.yend ? '几' : ''}]`).test(text.slice(end))) return [];
      // “到月底”“离年底”没有起点，说的是以后
      if (/(?:到|至|离|距离?)\s*$/.test(before) && !ranged && !cumulative) return [];
      const after = text.slice(end);
      // 作为区间的一端（“上个月底至今”“年初到上个月底”）或“月底那天”是最后一天；“月底五天”按说的天数
      const openStart = /^\s*(?:以来|开始|起(?!来)|至|到|截[至止])/.test(after);
      const head = (g.mat ?? g.qat ?? g.yat) === '初';
      const single = ranged || cumulative || openStart || /^\s*的?(?:那一?天|当[天日])/.test(after);
      const said = after.match(/^\s*的?(?:最后|后|头|前)?的?\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*天/);
      const days = single ? 1 : said ? count(said[1]) ?? 0 : g.yend ? 31 : 3;
      // “年底最后一周”说的是更短的一段
      if (days < 1 || days > 31 || (!said && /^\s*的?(?:最后|第|头|前)(?!一?个?月)/.test(after))) return [];
      const lastDay = (y: number, n: number) => addDays(iso(Date.UTC(y, n, 1)), -1);
      // 只写“月底”“季度末”“年底”：区间里跟着起点走，否则取最近已开始的那个
      const step = g.mend ? 1 : g.qend ? 3 : 12;
      const endOf = (y: number, n: number) => lastDay(y, Math.ceil(n / step) * step);
      const recent = (y: number, n: number) => {
        const d = endOf(y, n);
        if (head) return d;
        // “月底五天”是否已到，仍按最后 3 天判断：27 日问的是上个月底
        return addDays(d, 1 - (g.yend ? days : Math.min(days, 3))) > today ? endOf(y, n - step) : d;
      };
      let close: string;
      if (g.mend && (g.em || g.erel2)) {
        const mm = g.em ? count(g.em) ?? 0 : month - back(g.erel2);
        if (g.em && (dangling || cnDangling || mm < 1 || mm > 12)) return [];
        close = lastDay(!g.em ? year : g.ey ? +g.ey : g.erel ? year - (g.erel === '去年' ? 1 : 0) : mm > month ? year - 1 : year, mm);
      } else if (g.qend && (g.qen || g.qerel2)) {
        if (g.qen && (dangling || cnDangling)) return [];
        const current = Math.ceil(month / 3);
        const q = g.qerel2 ? current - back(g.qerel2) : '一二三四'.indexOf(g.qen) + 1 || +g.qen;
        close = lastDay(g.qerel2 ? year : g.qey ? +g.qey : g.qerel ? year - (g.qerel === '去年' ? 1 : 0) : q > current ? year - 1 : year, 3 * q);
      } else if (g.yend && (g.yey || g.yerel)) {
        if (g.yey && dangling) return [];
        close = lastDay(g.yey ? +g.yey : year - (g.yerel === '去年' ? 1 : 0), 12);
      } else if (ranged && (!/年初$/.test(last!.name) || g.yend)) {
        const [y, n] = last!.to.split('-').map(Number);
        // “11月20日到月初”的月初是下个月的
        close = endOf(y, head ? n + step : n);
      } else close = recent(year, month);
      // “到月底一共”问的是以后
      if (cumulative && !(g.em || g.erel2 || g.qen || g.qerel2 || g.yey || g.yerel)) return [];
      const [cy, cm] = close.split('-').map(Number);
      from = head ? iso(Date.UTC(cy, cm - step, 1)) : addDays(close, 1 - days);
      to = single ? from : clip(from, addDays(from, days - 1));
      name = single ? m[0] : g.yend && !said ? `${m[0]}（按 ${head ? 1 : 12} 月算）` : `${m[0]}（按最${head ? '前' : '后'} ${days} 天算）`;
    } else if (g.ymid) {
      if (/^\s*的?(?!一共)[\d一二两三四五六七八九十几]/.test(text.slice(end))) return [];
      const y = g.my ? +g.my : g.mrel ? year - (g.mrel === '去年' ? 1 : 0) : ranged ? +last!.to.slice(0, 4) : month < 6 ? year - 1 : year;
      const openStart = /^\s*(?:以来|开始|起(?!来)|至|到|截[至止])/.test(text.slice(end));
      from = openStart ? `${y}-07-01` : ranged || cumulative ? `${y}-06-30` : `${y}-06-01`;
      to = openStart ? from : clip(from, `${y}-06-30`);
      name = openStart || ranged || cumulative ? m[0] : `${m[0]}（按 6 月算）`;
    } else if (g.xun) {
      let y = year;
      let mm = month - back(g.xrel2);
      const [first, final] = ['上中下'.indexOf(g.xa), '上中下'.indexOf(g.xb ?? g.xa)];
      if (final < first) return [];
      // “11月上、中旬”只认得后一个；“本季度下旬”有好几个
      if (/(?:[上中下]\s*[、，,和与到至~～—–-]|(?:季度?|年|周)的?)\s*$/.test(text.slice(last?.end ?? 0, start))) return [];
      if (g.xm) {
        mm = count(g.xm) ?? 0;
        if (dangling || cnDangling || mm < 1 || mm > 12) return [];
        y = g.xy ? +g.xy : g.xrel ? year - (g.xrel === '去年' ? 1 : 0) : mm > month ? year - 1 : year;
      } else if (!g.xrel2) {
        // “上个月上旬和下旬”的下旬跟着上个月；单写“下旬”取最近已开始的
        if (last && /^\s*(?:到|至|和|与|、|，|,|[~～—–-]+)?\s*的?\s*$/.test(gap!) && last.from.slice(0, 7) === last.to.slice(0, 7)) [y, mm] = last.from.split('-').map(Number);
        else if (make(y, mm, first * 10 + 1)! > today) mm -= 1;
      }
      from = iso(Date.UTC(y, mm - 1, first * 10 + 1));
      to = clip(from, final === 2 ? addDays(iso(Date.UTC(y, mm, 1)), -1) : iso(Date.UTC(y, mm - 1, final * 10 + 10)));
      name = m[0];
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
      // “截至24日最近7天”不是从今天倒数
      if (/截[至止](?!到?(?:目前|现在|今[天日]))/.test(before)) return [];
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
    // “自某日”“某日之后”不是确定的几天；“某日以来”算到今天
    if (/(?:(?<!截)自从?|早于|晚于)\s*$/.test(before) && !/^\s*(?:到|至|以来|起)/.test(text.slice(end))) return [];
    // “前年三季度”“明年上半年”：只认得后半截会算错年份
    if (/[前明后]年的?\s*$/.test(text.slice(0, start))) return [];
    // “今年不算12月”“周末以外”：要的正好不是这几天
    if (/(?:除了?|不含|不算|不包括|不包含|扣除|去掉|排除)\s*$/.test(text.slice(0, start)) || /^\s*(?:以外|之外|除外|外(?=的|产|，|,|$))/.test(text.slice(end))) return [];
    // “月底前”不是确定的几天；“月初前三天”是
    if (/^\s*(?:之后|以后|之前|以前|前|后)/.test(text.slice(end)) && !(/初（按最前/.test(name) && /^\s*前\s*[\d一二两三四五六七八九十]+\s*天/.test(text.slice(end)))) return [];
    if (/^\s*(?:以来|开始|起(?!来))/.test(text.slice(end)) && from <= today) { span.to = today; span.name += '以来'; }
    // “12月24日截止”没说从哪天起
    if (!last && /^\s*截止?(?=的|产|一共|，|,|\s*$)/.test(text.slice(end))) return [];
    if (cumulative) {
      // 还没到的日子没有累计；“截至24日上午”“截至24日早班”只算到半天
      if (to > today || /^\s*(?:的?(?:前?(?:\d+|[一二两三四五六七八九十]+)个?(?:天|周|星期|月)|上午|中午|下午|早上|凌晨|[早中晚夜白]班)|\d+\s*[点时:：])/.test(text.slice(end))) return [];
      const label = `截至${name || to}`;
      // “本月截至24日”从月初累计；“12月20日截至24日”同理
      if (last?.asOf) return []; // “截至24日和26日”是两个累计，交给模型
      if (last && /^\s*(?:起|以来|开始)?(?:的?累计产量|的产量|产量|累计)?[，,]?\s*(?:截[至止]到?|到|至)\s*$/.test(gap!)) {
        // “上周截至周三”的周三不在上周里：说不准
        if (/含今天/.test(last.name) || to < last.from || (to > last.to && last.from !== last.to)) return [];
        Object.assign(last, { name: `${last.name.replace(/以来$/, '')}${label}`, to, end, week });
      } else spans.push({ name: `${label}（从 ${to.slice(0, 4)}-01-01 累计）`, from: `${to.slice(0, 4)}-01-01`, to, start, end, week, asOf: true });
      continue;
    }
    // “今年上周”“本季度的12月”说的是后面那段；“本月周末”是好几个周末，不认
    if (last?.asOf && /^\s*[和与、跟]\s*$/.test(gap!)) return [];
    if (last && !last.asOf && last.from !== last.to && /^\s*的?\s*$/.test(gap!)) {
      if (from < last.from || to > last.to || (g.wend && eachDay(last).length > 7) || ((g.mend || g.xun) && eachDay(last).length > 31) || (g.qend && eachDay(last).length > 92)) return [];
      spans.pop();
    }
    if (ranged) {
      if (to < last!.from) return [];
      Object.assign(last!, { name: `${last!.name}到${span.name}`, to: span.to, end, week });
    } else spans.push(span);
  }
  // “截至昨天，本月做了多少”从月初累计；“截至昨天，上周做了多少”问的只是上周
  const [cut, main] = spans;
  if (spans.length > 2 && spans.some((s) => s.asOf)) return [];
  if (spans.length === 2 && cut.asOf && !main.asOf && main.from < main.to) {
    // “截至24日最近7天”的 7 天从哪天数起说不准
    if (/含今天/.test(main.name)) return [];
    spans.shift();
    if (main.from <= cut.to && cut.to < main.to) Object.assign(main, { name: `${main.name}${cut.name.replace(/（从.*/, '')}`, to: cut.to });
  }
  // 同一段说两遍只留一次
  return spans.filter((s, i) => spans.findIndex((o) => o.from === s.from && o.to === s.to) === i).map(({ name, from, to }) => ({ name, from, to }));
}

/** 提问里还有认不出的时间范围（“上周和上个月”的上个月） */
export const hasOtherPeriod = (text: string) =>
  /上个?月|本月|这个?月|下个?月|\d月|季度|[Qq][1-4](?![\w-])|半年|半月|年[初底末]|旬|同比|环比|[去今前明全]年|\d{4}年|同期|近\s*[\d一二两三四五六七八九十几]|最近|过去|周末|大前[天日]|下个?(?:周|星期|礼拜)/.test(withoutDates(text).replace(/[各每]个?(?:季度|月)|全年/g, ''));

/** 去掉认得的日期写法后还剩什么 */
export const withoutDates = (text: string) => text.replace(TOKEN, '');
