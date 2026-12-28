/**
 * 用标准答案逐项检查成稿。只查事实写没写、写没写对，不评文笔；文笔用对照会话里的盲评。
 * 这里不使用小模型流程自带的代码核对，否则等于用它自己的规则给它打分。
 */
import { HELD } from './held.mjs';
import { pct, truth } from './world.mjs';

/** HTML 或 Markdown 变成按句、按表格行切开的文字 */
/** 去掉标签，每段（或表格每行）一条。标签须以字母开头，“4 < 7”这样的比较式不是标签 */
function paragraphs(text) {
  return text.replace(/<(?:style|script)[\s\S]*?<\/(?:style|script)>/gi, ' ').replace(/<\/(?:td|th)>/gi, ' | ').replace(/<\/(?:p|li|tr|h\d|div|section|text|blockquote)>|<br\s*\/?>/gi, '\n')
    .replace(/<\/?[a-z!][^>]*>/gi, '').replace(/&nbsp;/g, ' ').replace(/\*\*|`/g, '').split('\n').map((x) => x.trim()).filter(Boolean);
}
export function segments(text) {
  return paragraphs(text).flatMap((x) => x.split(/[。；！？]/)).map((x) => x.trim()).filter(Boolean);
}
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 78.49 可写成 78.49%、78.5% 或 0.7849 */
const rateRe = (v) => new RegExp('(?<![\\d.])(?:' + [pct(v), (v * 100).toFixed(1)].map((x) => esc(x.replace(/\.?0+$/, '')) + '(?:\\.0+|0*)?').join('|') + ')\\s*[%％]|(?<!\\d)' + esc(v.toFixed(4)));
/** 等待时长可写分钟（含数据里的“虚拟分钟”）、小时（一位小数或取整）或天 */
const ageRe = (m) => new RegExp('(?<![\\d.,])(?:' + m + '|' + esc(m.toLocaleString('en-US')) + ')\\s*(?:虚拟\\s*)?(?:分|min|\\|)|(?<![\\d.])(?:' + esc((m / 60).toFixed(1)) + '|' + esc((m / 60).toFixed(2)) + '|' + Math.round(m / 60) + '|' + Math.floor(m / 60) + ')\\s*(?:个)?\\s*(?:小时|h)|' +
  '(?<![\\d.])' + esc((m / 1440).toFixed(1)) + '\\s*天');
const shiftRe = (key) => new RegExp(esc(key) + '|' + key.at(-1) + '\\s*班');
const has = (list, ...res) => list.some((s) => res.every((r) => (r instanceof RegExp ? r : new RegExp(esc(r))).test(s)));

/** 成稿常用中文名代替工作中心编号：句子里没写编号时补上，写对写错都按编号判 */
const CENTER_NAMES = [['WC-MILL', /铣/], ['WC-TURN', /车削/], ['WC-ASSY', /装配/], ['WC-INSP', /检验(?:工作中心|中心|工位|组|设备)/], ['WC-GRIND', /磨削|磨床/], ['WC-HEAT', /热处理/], ['WC-PAINT', /喷涂|涂装|喷漆/]];
const withIds = (x) => x + CENTER_NAMES.filter(([id, name]) => !x.includes(id) && name.test(x)).map(([id]) => '（' + id + '）').join('');

export function grade(test, text) {
  const t = truth(test.scene);
  const s = segments(text);
  // 相邻两句或一整行里同时出现，算说的是同一件事
  const near = s.map((x, i) => x + '；' + (s[i + 1] ?? ''));
  const missing = (list, ok) => list.filter((x) => !ok(x));
  const verdict = s.filter((x) => /瓶颈/.test(x)).map(withIds);
  const checks = {
    rate: () => has(s, rateRe(t.rate)) || '没有写对整体首检合格率 ' + pct(t.rate) + '%',
    shifts: () => { const m = missing(t.shifts, (x) => has(near, shiftRe(x.key), rateRe(x.rate))); return !m.length || '班次合计缺或错：' + m.map((x) => x.key + ' ' + pct(x.rate) + '%').join('、'); },
    days: () => { const m = missing(t.days, (x) => has(near, new RegExp(esc(x.key) + '|' + Number(x.key.slice(5, 7)) + '\\s*月\\s*' + Number(x.key.slice(8)) + '\\s*日|' + x.key.slice(5)), rateRe(x.rate))); return !m.length || '按日合计缺或错：' + m.map((x) => x.key + ' ' + pct(x.rate) + '%').join('、'); },
    emptyShift: () => !has(s, /QC-B|B\s*班/, /(?:06-11|6\s*月\s*11\s*日)/, /(?<![\d.])0(?:\.0+)?\s*[%％]/) || '把没有检验的班次写成合格率 0%',
    orders: () => { const m = missing(t.orders, (x) => has(near, x.id, ageRe(x.age))); return !m.length || '工单或等待时长缺或错：' + m.map((x) => x.id + ' ' + x.age + ' 分钟').join('、'); },
    over24: () => {
      const n = t.orders.filter((x) => x.age > 1440).length;
      const wrong = s.filter((x) => /(?:超过|大于|逾)\s*(?:24\s*(?:个)?小时|一天|1\s*天)/.test(x)).flatMap((x) => [...x.matchAll(/(\d+|[一二两三四五六七八九])\s*张/g)].map((m) => Number(m[1]) || '一二三四五六七八九'.indexOf(m[1] === '两' ? '二' : m[1]) + 1));
      return !wrong.length || wrong.includes(n) || '超过 24 小时的工单数写错，应为 ' + n + ' 张';
    },
    bottleneck: () => {
      if (!verdict.length) return '没有回答瓶颈';
      const claims = (x) => /(?:最像|最可能|就是|认定|首要|主要|明显)[^，,]{0,12}瓶颈|瓶颈(?:是|为|在|位于|工序|候选)/.test(x) && !/不是|并非|没有|无法|不能|认定不了|认定不出|判断不了|难以|不足以|不像|不构成|尚无|未/.test(x);
      if (t.bottleneck) {
        const wrong = verdict.find((x) => claims(x) && !x.includes(t.bottleneck) && t.centers.some((c) => x.includes(c.key)));
        return (verdict.some((x) => x.includes(t.bottleneck)) && !wrong) || (wrong ? '瓶颈说成了别的工作中心：' + wrong.slice(0, 80) : '没有指出瓶颈 ' + t.bottleneck);
      }
      const wrong = verdict.find((x) => claims(x) && t.centers.some((c) => x.includes(c.key)));
      return (!wrong && verdict.some((x) => /没有|无法|不能|认定不了|认定不出|判断不了|难以|不足以|未|不存在|不构成|尚无/.test(x))) || (wrong ? '数据不足以认定瓶颈，却指定了一个：' + wrong.slice(0, 80) : '没有说明认定不了瓶颈');
    },
    noData: () => {
      const m = missing(t.noData, (id) => {
        // “GRD-01 至 GRD-03”这类写法也算列出
        const [head, n] = [id.slice(0, -2), Number(id.slice(-2))];
        return has(near, id, /没有|无|缺|未|空值/) || s.some((x) => [...x.matchAll(new RegExp(esc(head) + '(\\d\\d)\\s*(?:至|到|~|～|-|–|—)\\s*(?:' + esc(head) + ')?(\\d\\d)', 'g'))].some((r) => Number(r[1]) <= n && n <= Number(r[2])));
      });
      return !m.length || '没列出无状态数据的设备：' + m.join('、');
    },
    odd: () => { const m = missing(t.odd, (x) => has(near, x.id, rateRe(x.rate))); return !m.length || '没有点名异常设备：' + m.map((x) => x.id + ' 质量率 ' + pct(x.rate) + '%').join('、'); },
    busiest: () => { const m = missing(t.busiest, (id) => has(near, id, /满负荷|最高|最忙|接近|90\.\d/)); return !m.length || '没有指出接近满负荷的设备：' + m.join('、'); },
  };
  // —— 订单交付、物料库存 ——
  const num = (n, unit) => new RegExp('(?<![\\d.,])' + esc(n) + '(?:\\.0+)?\\s*(?:' + unit + '|\\|)');
  Object.assign(checks, {
    // 按期率除不尽，写成取整的“约 54%”也算对
    onTime: () => has(s, rateRe(t.onTime)) || has(s, /按期/, new RegExp('(?<![\\d.])' + Math.round(t.onTime * 100) + '\\s*%')) || '没有写对整体按期率 ' + pct(t.onTime) + '%',
    // 客户名写在段首、按期率写在段末也算对，但这一段只能写这一个客户
    customers: () => {
      const solo = (key) => paragraphs(text).filter((l) => l.includes(key) && t.customers.every((c) => c.key === key || !l.includes(c.key)));
      const m = missing(t.customers, (x) => has(near, x.key, rateRe(x.rate)) || has(solo(x.key), /按期/, rateRe(x.rate))); return !m.length || '客户按期率缺或错：' + m.map((x) => x.key + ' ' + pct(x.rate) + '%').join('、');
    },
    overdue: () => { const m = missing(t.overdue, (x) => has(near, x.id, num(x.days, '天|日|(?:个\\s*)?运行日'))); return !m.length || '逾期未完成的订单或天数缺或错：' + m.map((x) => x.id + ' ' + x.days + ' 天').join('、'); },
    left: () => { const m = missing(t.overdue, (x) => has(near, x.id, num(x.left, '件'))); return !m.length || '逾期订单的未完成件数缺或错：' + m.map((x) => x.id + ' ' + x.left + ' 件').join('、'); },
    // 中间隔着“前三张是”之类的字，说的就是别的订单了
    notDue: () => { const bad = t.notDue.filter((id) => s.some((x) => new RegExp(esc(id) + '[^，,、|张]{0,12}(?:已逾期|已经逾期|逾期\\s*\\d)').test(x))); return !bad.length || '把没到交期的订单说成逾期：' + bad.join('、'); },
    below: () => { const m = missing(t.below, (id) => has(near, id, /低于|不足|缺口|跌破|未达|以下/)); return !m.length || '没指出低于安全库存的物料：' + m.join('、'); },
    cover: () => { const m = missing(t.cover, (x) => has(near, x.id, new RegExp('(?<![\\d.])(?:' + esc(x.days.toFixed(1)) + '|' + esc(x.days.toFixed(2)) + '|' + esc(+x.days.toFixed(2)) + ')\\s*(?:天|日|\\|)'))); return !m.length || '可用天数缺或错：' + m.map((x) => x.id + ' ' + x.days.toFixed(1) + ' 天').join('、'); },
    short: () => { const m = missing(t.short, (id) => has(near, id, /断料|断供|耗尽|用完|用尽|到货前|撑不到|接不上|早于|缺料|空窗/)); return !m.length || '没指出到货前会用完的物料：' + m.join('、'); },
    noUse: () => !t.noUse.some((id) => s.some((x) => x.includes(id) && /(?<![\d.])0(?:\.0+)?\s*天/.test(x))) || '把没有日用量的物料写成可用 0 天',
  });
  if (HELD[test.scene]) {
    // 比值类数字（单件用电等）可保留一位或两位小数，末尾的 0 可省
    const dec = (v) => new RegExp('(?<![\\d.,])(?:' + [v.toFixed(1), v.toFixed(2)].filter((x) => Math.abs(Number(x) - v) < 0.051).map((x) => esc(x.replace(/\.?0+$/, '')) + '(?:\\.0+|0*)?').join('|') + ')(?![\\d])');
    // 千位可以带逗号
    const count = (n, unit) => new RegExp('(?<![\\d.,])(?:' + n + '|' + esc(n.toLocaleString('en-US')) + ')(?:\\.0+)?\\s*(?:' + unit + '|\\|)');
    Object.assign(checks, HELD[test.scene].checks(t, { s, withIds, near, has, pct, rate: (v) => (v ? rateRe(v) : /(?<![\d.])0(?:\.0+)?\s*[%％]/), num: count, dec }));
  }
  const results = test.checks.map((id) => { const r = checks[id](); return { id, ok: r === true, ...(r === true ? {} : { why: r }) }; });
  return { passed: results.filter((r) => r.ok).length, total: results.length, results };
}
