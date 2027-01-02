/** 数据的代码合计：只看结构，不认识业务字段；计数、排名、分组和没有记录的对象都由代码给出。 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { absentObjects, digestData, fitFacts } from '../server/exec/dataDigest.ts';
import { shareRoom, summaryFirst } from '../server/exec/dataMaterials.ts';

const text = (value: unknown, units = {}, partial = false) => digestData(value, { units, partial }).facts.join('\n');
const whole = (value: unknown, units = {}) => { const d = digestData(value, { units }); return [...d.facts, ...d.lines].join('\n'); };
const interval = (equipment_id: string, state: string | null, start_at: number, end_at: number | null) => ({ equipment_id, state, start_at, end_at, ongoing: end_at === null });
const window = { from_minute: 0, to_minute: 120 };

it('区间：按状态给对象排名，时长按窗口截断；没有状态的单独点名，不参加排名', () => {
  const items = [interval('A', 'running', -50, 30), interval('A', 'idle', 30, 100), interval('B', 'idle', 0, 60), interval('B', null, 60, null), interval('C', null, 0, null), interval('A', 'running', 100, 110)];
  const all = text({ ...window, items });
  assert.match(all, /按 state：idle 2 条，共 130 分钟；running 2 条，共 40 分钟。另有空值 2 条，共 180 分钟，不是一种取值/);
  assert.match(all, /state=idle 的 equipment_id 排名：A 70 分钟；B 60 分钟/);
  assert.match(all, /没有任何 state 记录的 equipment_id（1 个，情况未知，不参加排名）：C/);
  assert.doesNotMatch(all, /空值 的|排名：C/);
});

it('换行业、换语言、换列名写法，规则照样成立', () => {
  const beds = [['3 床', '占用', '08:00', '12:00'], ['3 床', '清洁', '12:00', '13:00'], ['5 床', '占用', '08:00', '09:00'], ['5 床', null, '09:00', '13:00'], ['7 床', null, '08:00', '13:00']]
    .map(([床位, 情况, a, b]) => ({ 床位, 情况, 开始时间: '2026-01-05T' + a + '+08:00', 结束时间: '2026-01-05T' + b + '+08:00' }));
  const ward = text({ beds });
  assert.match(ward, /情况=占用 的 床位 排名：3 床 240 分钟；5 床 60 分钟/);
  assert.match(ward, /没有任何 情况 记录的 床位（1 个[^\n]*：7 床/);
  const trips = text({ trips: [['T1', 'late'], ['T1', 'ok'], ['T2', 'ok'], ['T2', 'ok']].map(([truck, x], i) => ({ truck, x, startAt: `2026-01-0${i + 1}T00:00:00Z`, endAt: `2026-01-0${i + 1}T01:00:00Z` })) });
  assert.match(trips, /x=ok 的 truck 排名：T2 120 分钟；T1 60 分钟/);
});

it('列名改成没有含义的代号，分组、排名和点名的结果不变', () => {
  const rows = [['P-1', 'east', 'open', 5], ['P-2', 'east', null, -7], ['P-3', 'west', 'open', 5], ['P-4', 'west', 'closed', null]];
  const named = (keys: string[]) => {
    let out = text({ list: rows.map((r) => Object.fromEntries(r.map((v, i) => [keys[i], v]))) });
    keys.forEach((k, i) => { out = out.replaceAll(k, '#' + i); });
    return out;
  };
  const a = named(['parcel', 'region', 'status', 'variance']);
  assert.equal(a, named(['k_one', 'k_two', 'k_three', 'k_four']));
  assert.match(a, /按 #2：open 2 条，#3 合计 10（P-1、P-3）；closed 1 条（P-4）。另有空值 1 条/);
  assert.match(a, /#3 从大到小：P-1、P-3 并列 5；P-2 -7；从小到大：P-2 -7；P-1、P-3 并列 5。另有 1 条空值，不参加排名/);
});

it('写明单位的列才给总计；空值单独计数；像小计的行不混进合计；清单以外的合计值排在明细前面', () => {
  const items = [1, 2, 3].map((n) => ({ order: 'WO-' + n, stage: n < 3 ? 'wait' : 'run', quantity: n, delay: n === 3 ? null : n * 10, priority: 0 }));
  const { facts, lines } = digestData({ items, pass_rate: 0.847 }, { units: { 'items.delay': 'min', 'items.quantity': '件' } });
  assert.match(facts[0], /共 3 条，delay 合计 30（1 条为空，未计），quantity 合计 6$/);
  assert.match(facts[1], /以下数字列代码没有算总计：priority。.*按下面的明细计算/);
  assert.equal(lines[0], 'pass_rate：0.847');
  assert.ok(lines.some((r) => /各行都相同：priority=0/.test(r)));
  const rollup = text({ rows: [[null, 30], ['a', 10], ['b', 20], ['a', 10], ['b', 20]].map(([site, wait_minutes]) => ({ site, wait_minutes })) });
  assert.match(rollup, /可能是小计或总计/);
  assert.doesNotMatch(rollup, /合计 \d/);
});

it('合计放不下时跳过并说明还有几行；没有清单时没有合计', () => {
  assert.deepEqual(fitFacts(['12345', '678901234', 'abc'], 11), ['12345', 'abc', '合计：篇幅有限，另有 1 条分组或排名没有写出。这不表示数据缺了记录，需要时按明细计算']);
  assert.deepEqual(digestData({ total: 3 }), { facts: [], lines: ['total：3'], lead: new Set() });
});

it('按合计重算比率，不取各行平均；按天也能分组；换成没有含义的列名结果不变', () => {
  const rows = [['2030-01-01', 'A', 100, 90, 0.9], ['2030-01-02', 'A', 300, 210, 0.7], ['2030-01-01', 'B', 80, 78, 0.975], ['2030-01-02', 'B', 20, 13, 0.65]];
  const named = (keys: string[]) => text({ items: rows.map((r) => Object.fromEntries(r.map((v, i) => [keys[i], v]))) }, { ['items.' + keys[4]]: 'ratio' });
  const out = named(['day', 'shift', 'known', 'passed', 'rate']);
  assert.match(out, /shift=A：2 条，rate（passed÷known）=300÷400=75%/);
  assert.match(out, /按 day：.*2030-01-02 2 条，rate（passed÷known）=223÷320=69\.69%/);
  assert.match(named(['c1', 'c2', 'c3', 'c4', 'c5']), /c2=A：2 条，c5（c4÷c3）=300÷400=75%/);
});

it('只有单位相同的两列相除才写成百分数：单件用电不写', () => {
  const items = [['L1', 'a', 45, 100, 0.45], ['L2', 'a', 60, 80, 0.75], ['L3', 'b', 10, 40, 0.25]].map(([line, kind, energy, output, per_unit]) => ({ line, kind, energy, output, per_unit }));
  assert.match(text({ items }, { 'items.energy': 'kWh', 'items.output': '件' }), /按 kind：a 2 条，per_unit（energy÷output）=105÷180=0\.583（L1、L2）/);
  assert.match(text({ items }, { 'items.energy': '件', 'items.output': '件' }), /=105÷180=58\.33%/);
});

it('来源给的汇总行按数值认出来，不与明细相加，也不参加排名', () => {
  const groups = [[null, 43200, 15000], ['A', 21600, 9000], ['B', 21600, 6000]].map(([center, planned_minutes, running_minutes]) => ({ center, planned_minutes, running_minutes }));
  const out = text({ groups }, {}, true);
  assert.match(out, /共 2 条（不含 1 条来源汇总行，明细编号把它也排在内），planned_minutes 合计 43200，running_minutes 合计 15000/);
  assert.match(out, /running_minutes 从大到小：A 9000；B 6000/);
  assert.doesNotMatch(out, /86400|A.*15000/);
  assert.ok(out.split('\n').every((x) => x.includes('只算本次返回的 2 行，不是全部')), '分页时每行都写明');
  assert.match(whole({ groups }), /groups 第1条（汇总行，已包含其他行，不能再相加）/);
});

it('缺数据的对象逐个点名，不参加排名；嵌套字段保留上级名，相同或全空的列只写一次', () => {
  const items = ['M1', 'M2', 'G1', 'G2'].map((id, i) => ({ id, site: 'S', note: null, state: { use: i < 2 ? 0.5 + i / 10 : null, run: i < 2 ? 50 + i : null } }));
  const out = whole({ items }, { 'items.state.use': 'ratio' });
  assert.match(out, /没有数据（空值，不是 0）的有 2 个（G1、G2），缺 state\{use、run\}/);
  assert.match(out, /state\.use 从大到小：M2 60%；M1 50%。另有 2 条空值，不参加排名/);
  assert.match(out, /items 第1条：id=M1；state\{use=0\.5；run=50\}/);
  assert.match(out, /items 第3条：id=G1；其余 2 个字段没有数据/);
  assert.equal(out.match(/site=S/g)?.length, 1);
  assert.match(out, /各行都没有数据（空值，不是 0）：note/);
});

it('来源写明单位的才给总计；没写单位的只在同一对象或批次内相加，不断言来源没写单位', () => {
  const items = [['a1', 'P', 400, 1.5], ['a2', 'P', 120, 2], ['a3', 'Q', 130, 0.5]].map(([id, lot, used, weight]) => ({ id, lot, used, weight }));
  const out = text({ items }, { 'items.weight': 't' });
  assert.match(out, /^合计 items：共 3 条，weight 合计 4$/m);
  assert.match(out, /按 lot：P 2 条，weight 合计 3\.5，used 合计 520（a1、a2）；/);
  assert.doesNotMatch(out, /没有写单位/);
  assert.match(out, /以下数字列代码没有算总计：used。/);
});

it('比率、复合单位、小时天数、时间点、带小数或各行相同的无单位列都不相加', () => {
  const items = [['a1', 'P', 3, 9, 2.5, 5, 10, 0.4], ['a2', 'P', 5, 7, 1.5, 5, 20, 0.6], ['a3', 'Q', 8, 4, 3.5, 5, 30, 0.8]]
    .map(([id, kind, due_day, since, goal, level, speed, share]) => ({ id, kind, due_day, since, goal, level, speed, share }));
  assert.doesNotMatch(text({ items }, { 'items.since': 'h', 'items.speed': '件/天', 'items.share': 'ratio' }), /合计 \d/);
});

it('逐行写了单位时，单位一致的组才相加', () => {
  const items = [['a1', 'P', 3, '件'], ['a2', 'P', 5, '件'], ['a3', 'Q', 8, '件'], ['a4', 'Q', 9, '箱']].map(([id, kind, qty, unit]) => ({ id, kind, qty, unit }));
  const line = text({ items }).split('\n').find((x) => x.includes('按 kind'))!;
  assert.match(line, /P 2 条，qty 合计 8/);
  assert.doesNotMatch(line, /合计 17/);
});

it('整份放得下时合计一行不略，哪怕合计比明细长；放不下时写明略去的是汇总、不是记录', () => {
  const summary = ['合计 a：' + '甲'.repeat(100), '合计 b：' + '乙'.repeat(100)];
  const lines = ['items 第1条：id=a', 'items 第2条：id=b'];
  const all = summaryFirst(['来源'], summary, lines, 400);
  assert.equal(all, ['来源', ...summary, ...lines].join('\n'));
  const cut = summaryFirst(['来源'], summary, lines, 230);
  assert.match(cut, /另有 1 条分组或排名没有写出。这不表示数据缺了记录/);
});

it('篇幅先满足短素材，省下的留给长的，总数不超', () => {
  assert.deepEqual(shareRoom([1000, 30_000, 5000], 48_000), [1000, 30_000, 5000]);
  assert.deepEqual(shareRoom([1000, 90_000, 60_000], 49_000), [1000, 24_000, 24_000]);
  assert.deepEqual(shareRoom([], 100), []);
});

it('别的数据里有、这份没有记录的对象由代码点名；没取全或同一项查询换条件时不比', () => {
  const stock = { title: '台账', source: 'a', cut: false, value: { items: ['x', 'y', 'z'].map((sku) => ({ place: { sku, area: 'A1' }, qty: 5 })) } };
  const count = { title: '抽盘', source: 'b', cut: false, value: [{ sku: 'x', area: 'A1', counted: 0 }] };
  assert.match(absentObjects(count, [stock])!, /代码比对 sku：y、z 在「台账」里有，这里没有它们的记录/);
  assert.equal(absentObjects(stock, [count]), undefined);
  assert.equal(absentObjects({ ...count, cut: true }, [stock]), undefined);
  assert.equal(absentObjects({ ...count, source: 'a' }, [stock]), undefined);
});

it('逐行单位混杂或缺失时不能用字段单位强行汇总，同单位子组仍可合计', () => {
  const items = [{ lot: 'A', unit: '件', qty: 3 }, { lot: 'A', unit: '件', qty: 5 }, { lot: 'B', unit: '箱', qty: 9 }];
  const out = text({ items }, { 'items.qty': '件' });
  assert.doesNotMatch(out, /qty 合计 17/);
  assert.match(out, /lot=A：2 条，qty 合计 8/);
  assert.doesNotMatch(text({ items: items.map(r => ({ ...r, unit: null })) }), /qty 合计/);
});

it('比率不能引用自身，不能把缺失比率行补进分子分母，整数比率也须严格吻合', () => {
  assert.doesNotMatch(text({ items: [{ cost: 0.45, count: 1 }, { cost: 0.65, count: 1 }] }), /cost（cost÷count）/);
  const records = [{ a: 3, b: 4, rate: 0.75 }, { a: 2, b: 4, rate: 0.5 }];
  const units = { 'items.rate': 'ratio' };
  assert.doesNotMatch(text({ items: [...records, { a: 90, b: 100, rate: null }] }, units), /95÷108/);
  assert.doesNotMatch(text({ items: [...records, { a: 60, b: 100, rate: 1 }] }, units), /rate（a÷b）/);
});

it('空编号行逐条验算，不因一条总计排除其他明细', () => {
  const items = [{ id: 'A', a: 2, b: 3 }, { id: 'B', a: 3, b: 4 }, { id: null, a: 5, b: 7 }, { id: null, a: 8, b: 9 }];
  assert.doesNotMatch(whole({ items }), /第4条（汇总行/);
  assert.match(text({ items: [items[2], items[0], items[1], items[3]] }), /第4条 9/);
});

it('时间点即使明确标为 min 也不求和，普通数字字符串不按年月日期推算时长', () => {
  assert.doesNotMatch(text({ items: [{ first_minute: 5 }, { first_minute: 7 }] }, { 'items.first_minute': 'min' }), /first_minute 合计/);
  assert.doesNotMatch(text({ items: [{ from: 0, to: 5 }, { from: 5, to: '2026-01-01T00:00:00Z' }] }), /共 \d+ 分钟/);
  assert.doesNotMatch(text({ items: [{ from: '1', to: '5' }, { from: '5', to: '9' }] }), /共 \d+ 分钟/);
});

it('按十进制四舍五入：恰好一半的进位，不受二进制误差影响，也不重复舍入', () => {
  const units = { 'items.rate': 'ratio' };
  // 302÷320=0.94375，二进制里略小于一半，直接截断会写成 94.37%
  assert.match(text({ items: [{ ok: 141, all: 150, rate: 0.94 }, { ok: 161, all: 170, rate: 0.9471 }] }, units), /302÷320=94\.38%/);
  // 1235÷10000=0.1235；2469÷20000=0.12345 只舍入一次是 0.123，先留四位再留三位会变成 0.124
  assert.match(text({ items: [{ kwh: 1235, pcs: 10000, per: 0.1235 }, { kwh: 1234, pcs: 10000, per: 0.1234 }] }), /2469÷20000=0\.123(?!\d)/);
  // 负数同样按绝对值进位；大整数原样写出
  assert.match(text({ items: [{ gap: -1.0005 }, { gap: 2 }] }), /-1\.001/);
  assert.match(text({ items: [{ qty: 1234567890123456 }, { qty: 2 }] }, { 'items.qty': '件' }), /qty 合计 1234567890123458/);
});

it('没写单位、只有 0 和 1 或各行相同的列不相加，空值不算另一种取值', () => {
  const rows = (values: (number | null)[]) => ({ items: values.map((cover, i) => ({ shift: i % 2 ? 'B' : 'A', cover, pcs: 10 + i })) });
  for (const values of [[1, 1, 1, null], [1, 0, 1, 1], [100, 100, null, 100]]) {
    const out = text(rows(values));
    assert.doesNotMatch(out, /cover 合计/);
    assert.match(out, /没有算总计：[^。]*cover/, '写明没有算，由模型对照明细判断');
    assert.match(out, /shift=A：2 条，pcs 合计 22/, '其他件数照常合计');
  }
  // 来源写明了单位的计数照常相加
  assert.match(text(rows([1, 0, 1, 1]), { 'items.cover': '件' }), /cover 合计 3/);
});

it('排名行带上来源写明的字段含义；篇幅不够时先留逐个对象的比率排名，顺序不变', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ id: 'M' + i, site: i % 2 ? 'A' : 'B', good: 50 + i, total: 97, rate: (50 + i) / 97 }));
  const { facts, lead } = digestData({ list: rows }, { meanings: { 'list.rate': '合格率' } });
  const ranking = facts.find((x) => x.includes('rate（合格率） 从大到小'))!;
  assert.ok(lead.has(ranking));
  assert.ok(facts.indexOf(ranking) > 0);
  const limit = ranking.length + facts[0].length + 10;
  assert.ok(!fitFacts(facts, limit).includes(ranking), '不指定时按顺序放，排名会被挤掉');
  const kept = fitFacts(facts, limit, lead);
  assert.ok(kept.includes(ranking));
  assert.deepEqual(kept.filter((x) => facts.includes(x)), facts.filter((x) => kept.includes(x)));
});

it('比率排名写明每个对象的分子分母，样本大小看得出来；认不出由哪两列相除时不写', () => {
  const rows = [['M1', 10, 20], ['M2', 281, 390], ['M3', 1000, 2000]].map(([id, good, seen]) => ({ id, good, seen, rate: Number(good) / Number(seen) }));
  const line = (list: object[]) => digestData({ list }, { meanings: { 'list.good': '合格件数', 'list.seen': '检验件数' } }).facts.find((x) => x.includes('rate 从大到小'))!;
  assert.match(line(rows), /M2（281÷390） 0\.721；M1（10÷20）、M3（1000÷2000） 并列 0\.5/);
  assert.match(line(rows), /括号里是 good（合格件数）÷seen（检验件数），写某一个的比率时一并写出/);
  assert.doesNotMatch(line(rows.map(({ id, rate }) => ({ id, rate }))), /÷|括号/);
});
