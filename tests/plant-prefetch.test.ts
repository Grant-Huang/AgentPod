/** 问某天或上一班的产量（单独问、和新闻一起问）：代码按来源登记的班次状态决定先读哪几班。不访问外网 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { claimsGapRecorded } from '../server/harness/finalAnswer.ts';
import { parseDates } from '../server/world/outputDates.ts';
import { asksAboutWorld, asksDatedOutput, asksSiteFact, isBareOutputQuestion, outputScope } from '../server/world/planAnswer.ts';
import { askedDates, dayTotals, monthTotals, periodTotals, shiftsToRead } from '../server/harness/plantPrefetch.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const row = (shift: string, local_date: string, status: string, line = 'L1') => ({ line, shift, local_date, status });
const list = (items: ReturnType<typeof row>[], previous: ReturnType<typeof row> | null, over = {}) => ({
  ok: true, relative_window: { today: { date: '2026-12-27' } },
  registered_shifts: { lines: [{ line: 'L1', current_shift: null, previous_shift: previous }] }, data: { items }, ...over,
});

const CURRENT = '今天和上一班的产量';
const labels = (r: ReturnType<typeof shiftsToRead>) => r.reads.map((x) => x.label);

it('早班进行中：读当班和昨天的晚班，不读还没开始的今天晚班', () => {
  const prev = row('B', '2026-12-26', 'ended');
  const items = [row('B', '2026-12-27', 'upcoming'), row('A', '2026-12-27', 'in_progress'), prev, row('A', '2026-12-26', 'ended')];
  assert.deepEqual(labels(shiftsToRead(list(items, prev), CURRENT)), ['今天，当班（2026-12-27 A）', '上一班（2026-12-26 B）']);
  assert.deepEqual(labels(shiftsToRead(list(items, prev), '上一班产量')), ['上一班（2026-12-26 B）'], '只问上一班就只读一班');
});

it('昨天按来源站点日期取，读当天全部班次；没有登记班次的日子单独列出', () => {
  const prev = row('B', '2026-12-26', 'ended');
  const items = [row('A', '2026-12-27', 'in_progress'), prev, row('A', '2026-12-26', 'ended')];
  assert.deepEqual(labels(shiftsToRead(list(items, prev), '昨天产量')), ['昨天，已结束（2026-12-26 B）', '昨天，已结束（2026-12-26 A）']);
  assert.deepEqual(shiftsToRead(list(items, prev), '前天产量').missing, ['前天（2026-12-25，没有登记班次）']);
  assert.deepEqual(shiftsToRead(list([row('A', '2026-12-27', 'upcoming'), prev], prev), '今天产量').missing, ['今天（2026-12-27，班次还没开始）']);
  assert.deepEqual(shiftsToRead(list([row('A', '2026-12-31', 'ended')], null, { relative_window: { today: { date: '2027-01-01' } } }), '昨天产量').reads[0].args.local_date, '2026-12-31', '跨年');
});

it('晚班进行中：上一班就是今天早班，只读一次并写明两个身份', () => {
  const prev = row('A', '2026-12-27', 'ended');
  assert.deepEqual(labels(shiftsToRead(list([row('B', '2026-12-27', 'in_progress'), prev], prev), CURRENT)),
    ['今天，当班（2026-12-27 B）', '今天，已结束；上一班（2026-12-27 A）']);
});

it('多条产线、清单被截断、没有登记状态或没有站点日期时不替模型决定', () => {
  const prev = row('A', '2026-12-26', 'ended');
  const items = [row('A', '2026-12-27', 'in_progress'), prev];
  const none = { reads: [], missing: [], spans: [] };
  assert.deepEqual(shiftsToRead(list([...items, row('A', '2026-12-27', 'in_progress', 'L2')], prev), CURRENT), none);
  assert.deepEqual(shiftsToRead(list(items, prev, { truncated: true }), CURRENT), none);
  assert.deepEqual(shiftsToRead(list(items, prev, { registered_shifts: undefined }), CURRENT), none);
  assert.deepEqual(shiftsToRead(list(items, prev, { relative_window: {} }), CURRENT), none);
  assert.deepEqual(shiftsToRead(list(items, prev, { data: { items, next_offset: 20 } }), CURRENT), none, '还有下一页时可能有别的产线');
  assert.equal(shiftsToRead(list(items, prev, { data: { items, next_offset: null } }), CURRENT).reads.length, 2);
  assert.deepEqual(shiftsToRead(undefined, CURRENT), none);
});

it('点名清单之外的对象、状态不认识或班太多时不预读；同一班多行只读一次；点名班次只读那一班', () => {
  const a = row('WA-A', '2026-12-26', 'ended', 'LINE-A');
  const of = (items: ReturnType<typeof row>[], prompt = '昨天产量') =>
    shiftsToRead(list(items, null, { registered_shifts: { lines: [{ line: 'LINE-A', previous_shift: null }] } }), prompt).reads.length;
  assert.equal(of([a], 'LINE-A昨天产量是多少'), 1);
  assert.equal(of([a, row('WA-B', '2026-12-26', 'ended', 'LINE-A')], 'line-a 昨天 WA-A 的产量'), 1);
  assert.equal(of([a], 'LINE-B昨天产量是多少'), 0);
  assert.equal(of([a], '3号线昨天产量是多少'), 0);
  assert.equal(of([a], '工单 WO-1 昨天做了多少件'), 0);
  assert.equal(of([a, { ...a }]), 1, '重复读会让合计翻倍');
  assert.equal(of([a, row('WA-B', '2026-12-26', 'cancelled', 'LINE-A')]), 0);
  const many = Array.from({ length: 20 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`).flatMap((d) => ['A', 'B', 'C'].map((x) => row(x, d, 'ended', 'LINE-A')));
  assert.equal(of(many, '12月1日到12月20日产量'), 60);
  const month = Array.from({ length: 27 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`).flatMap((d) => ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map((x) => row(x, d, 'ended', 'LINE-A')));
  assert.equal(of(month, '本月产量'), 0, '超过上限');
  assert.equal(shiftsToRead(list(month, null, { registered_shifts: { lines: [{ line: 'LINE-A', previous_shift: null }] } }), '本月产量').tooMany, 216, '要告诉模型为什么没读');
  assert.equal(of(many, '上周产量'), 21);
});

it('上周、指定日期：按来源站点日期取班；没有记录和还没到的日子分开写明', () => {
  // 2026-12-27 是周日，上周是 12-14 至 12-20，清单只从 12-20 开始
  const items = [row('A', '2026-12-27', 'in_progress'), row('B', '2026-12-24', 'ended'), row('A', '2026-12-24', 'ended'), row('B', '2026-12-20', 'ended')];
  const of = (q: string) => shiftsToRead(list(items, null), q);
  assert.deepEqual(labels(of('我们工厂上周一共做了多少件')), ['上周，已结束（2026-12-20 B）']);
  assert.deepEqual(of('我们工厂上周一共做了多少件').missing, ['上周（2026-12-14 至 2026-12-19，没有登记班次）']);
  assert.equal(labels(of('我们工厂12月24日做了多少件')).length, 2);
  assert.deepEqual(of('12月25日和12月29日的产量').missing, ['2026-12-25（2026-12-25，没有登记班次）', '2026-12-29（2026-12-29，还没到，来源的站点日期是 2026-12-27）']);
});

it('写明提问说的是哪几天：“上周一共”是整周', () => {
  const of = (q: string) => askedDates(q, parseDates(q, '2026-12-27'));
  assert.match(of('上周一共做了多少件'), /上周（2026-12-14 至 2026-12-20，共 7 天）.*不是周一/);
  assert.equal(of('上周一做了多少件'), '提问说的日子是上周一（2026-12-14）');
  for (const q of ['本季度十一月的产量', '今年各季度的产量', '今年每个月的产量', '今年全年产量']) assert.doesNotMatch(of(q), /还有别的时间范围/, q);
  for (const q of ['上周和下个月初的产量', '今天和去年同期的产量', '今天比上个月同期的产量', '昨天和下个月的产量', '本季度同比产量']) assert.match(of(q), /还有别的时间范围没有读/, q);
  for (const q of ['上周的产量', '12月24日到26日的产量', '去年12月24日的产量', '本周至今产量']) assert.doesNotMatch(of(q), /还有别的时间范围/, q);
});

it('认日期：写法、跨月跨年和区间；说不准的不认', () => {
  const of = (q: string, today = '2026-12-27') => parseDates(q, today).map((s) => (s.from === s.to ? s.from : `${s.from}~${s.to}`)).join(' ');
  const cases: Array<[string, string]> = [
    ['上周一共做了多少件', '2026-12-14~2026-12-20'], ['上周五个班做了多少件', '2026-12-14~2026-12-20'], ['上周一做了多少件', '2026-12-14'],
    ['上周三到周五的产量', '2026-12-16~2026-12-18'], ['本周到目前做了多少件', '2026-12-21~2026-12-27'], ['上上周产量', '2026-12-07~2026-12-13'],
    ['周三和周四的产量', '2026-12-23 2026-12-24'], ['12月24日到26日产量', '2026-12-24~2026-12-26'], ['12月24日至今产量', '2026-12-24~2026-12-27'],
    ['从12月24日开始的产量', '2026-12-24~2026-12-27'], ['24号的产量', '2026-12-24'], ['上个月24号产量', '2026-11-24'], ['12/24 产量', '2026-12-24'],
    ['2026年12月24日产量', '2026-12-24'], ['2026-12-24产量', '2026-12-24'], ['去年12月24日产量', '2025-12-24'], ['昨天到今天产量', '2026-12-26~2026-12-27'],
    ['12月20日-26日产量', '2026-12-20~2026-12-26'], ['2026/12/20-2026/12/26产量', '2026-12-20~2026-12-26'], ['12月24、25日产量', '2026-12-24 2026-12-25'],
    ['上个月产量', '2026-11-01~2026-11-30'], ['上上个月产量', '2026-10-01~2026-10-31'], ['本月产量', '2026-12-01~2026-12-27'], ['12月产量', '2026-12-01~2026-12-27'],
    ['11月份产量', '2026-11-01~2026-11-30'], ['去年12月产量', '2025-12-01~2025-12-31'], ['2026年2月产量', '2026-02-01~2026-02-28'], ['11月到12月产量', '2026-11-01~2026-12-27'],
    ['近7天产量', '2026-12-21~2026-12-27'], ['最近 7 天产量', '2026-12-21~2026-12-27'], ['过去3日产量', '2026-12-25~2026-12-27'], ['近一周产量', '2026-12-21~2026-12-27'],
    ['最近两周产量', '2026-12-14~2026-12-27'], ['近十四天产量', '2026-12-14~2026-12-27'], ['近一个月产量', '2026-11-28~2026-12-27'], ['近半个月产量', '2026-12-13~2026-12-27'],
    ['本季度产量', '2026-10-01~2026-12-27'], ['上季度产量', '2026-07-01~2026-09-30'], ['上上个季度产量', '2026-04-01~2026-06-30'], ['四季度产量', '2026-10-01~2026-12-27'],
    ['第三季度产量', '2026-07-01~2026-09-30'], ['去年Q4产量', '2025-10-01~2025-12-31'], ['2026年3季度产量', '2026-07-01~2026-09-30'], ['Q1到Q3产量', '2026-01-01~2026-09-30'],
    ['三季度和四季度产量', '2026-07-01~2026-09-30 2026-10-01~2026-12-27'], ['本季度至今产量', '2026-10-01~2026-12-27'],
    ['今年产量', '2026-01-01~2026-12-27'], ['今年一共做了多少件产量', '2026-01-01~2026-12-27'], ['今年每个月产量', '2026-01-01~2026-12-27'], ['去年产量', '2025-01-01~2025-12-31'],
    ['2025年产量', '2025-01-01~2025-12-31'], ['年初至今产量', '2026-01-01~2026-12-27'], ['今年以来产量', '2026-01-01~2026-12-27'], ['今年12月产量', '2026-12-01~2026-12-27'], ['今年上周产量', '2026-12-14~2026-12-20'],
    ['周末产量', '2026-12-26~2026-12-27'], ['这个周末产量', '2026-12-26~2026-12-27'], ['上周末产量', '2026-12-19~2026-12-20'], ['上个周末产量', '2026-12-19~2026-12-20'],
    ['今年五月产量', '2026-05-01~2026-05-31'], ['十二月产量', '2026-12-01~2026-12-27'], ['本季度十一月产量', '2026-11-01~2026-11-30'], ['十月到十二月产量', '2026-10-01~2026-12-27'],
    ['本周周末产量', '2026-12-26~2026-12-27'], ['本月一共做了多少件产量', '2026-12-01~2026-12-27'],
    ['月初产量', '2026-12-01~2026-12-03'], ['上个月初产量', '2026-11-01~2026-11-03'], ['12月初五天产量', '2026-12-01~2026-12-05'], ['月初至今产量', '2026-12-01~2026-12-27'], ['月初到12月24日产量', '2026-12-01~2026-12-24'],
    ['11月20日到月初产量', '2026-11-20~2026-12-01'], ['本季度初产量', '2026-10-01~2026-10-03'], ['年初产量', '2026-01-01~2026-01-31'], ['去年初至今产量', '2025-01-01~2026-12-27'], ['今年年初到年中产量', '2026-01-01~2026-06-30'],
    ['年中产量', '2026-06-01~2026-06-30'], ['去年年中产量', '2025-06-01~2025-06-30'], ['年中到年底产量', '2026-07-01~2026-12-31'],
    ['截至12月24日的产量', '2026-01-01~2026-12-24'], ['截至昨天产量', '2026-01-01~2026-12-26'], ['截止到上个月底产量', '2026-01-01~2026-11-30'], ['截至去年底产量', '2025-01-01~2025-12-31'], ['截至上周产量', '2026-01-01~2026-12-20'],
    ['到昨天为止产量', '2026-01-01~2026-12-26'], ['到昨天一共产量', '2026-01-01~2026-12-26'], ['截至目前产量', '2026-12-27'], ['截至当班产量', '2026-12-27'], ['截至12月24日当天产量', '2026-12-24'], ['本月累计截至昨天产量', '2026-12-01~2026-12-26'], ['月初一共产量', '2026-12-01~2026-12-03'], ['今天截至目前产量', '2026-12-27'], ['到目前产量', '2026-12-27'],
    ['截至今天产量', '2026-01-01~2026-12-27'], ['截至今年年中产量', '2026-01-01~2026-06-30'], ['从月初截至昨天产量', '2026-12-01~2026-12-26'], ['自12月20日起截至24日产量', '2026-12-20~2026-12-24'],
    ['截至昨天今年一共产量', '2026-01-01~2026-12-26'], ['到24日为止产量', '2026-01-01~2026-12-24'], ['月初前三天产量', '2026-12-01~2026-12-03'],
    ['本月截至24日产量', '2026-12-01~2026-12-24'], ['今年截至上周产量', '2026-01-01~2026-12-20'], ['截至昨天，本月产量', '2026-12-01~2026-12-26'], ['截至昨天，上周产量', '2026-12-14~2026-12-20'],
    ['上个月每周日均产量', '2026-11-01~2026-11-30'], ['今年每月产量', '2026-01-01~2026-12-27'], ['年初到年底产量', '2026-01-01~2026-12-31'], ['12月下旬产量', '2026-12-21~2026-12-27'], ['上个月上旬产量', '2026-11-01~2026-11-10'], ['11月中旬产量', '2026-11-11~2026-11-20'], ['本月中下旬产量', '2026-12-11~2026-12-27'], ['下旬产量', '2026-12-21~2026-12-27'],
    ['上个月上旬和下旬产量', '2026-11-01~2026-11-10 2026-11-21~2026-11-30'], ['11月上旬到12月上旬产量', '2026-11-01~2026-12-10'], ['二月下旬产量', '2026-02-21~2026-02-28'],
    ['上季度末产量', '2026-09-28~2026-09-30'], ['三季度末产量', '2026-09-28~2026-09-30'], ['季度末产量', '2026-09-28~2026-09-30'], ['去年四季度末产量', '2025-12-29~2025-12-31'], ['上季度末至今产量', '2026-09-30~2026-12-27'],
    ['年底产量', '2026-12-01~2026-12-27'], ['今年年底产量', '2026-12-01~2026-12-27'], ['去年底产量', '2025-12-01~2025-12-31'], ['2025年年末产量', '2025-12-01~2025-12-31'], ['去年底三天产量', '2025-12-29~2025-12-31'],
    ['去年底至今产量', '2025-12-31~2026-12-27'], ['10月到年底产量', '2026-10-01~2026-12-31'], ['10月20日到月底产量', '2026-10-20~2026-10-31'],
    ['上个月底至今产量', '2026-11-30~2026-12-27'], ['上个月底以来产量', '2026-11-30~2026-12-27'], ['月底五天产量', '2026-11-26~2026-11-30'], ['11月底最后两天产量', '2026-11-29~2026-11-30'],
    ['2025上半年产量', '2025-01-01~2025-06-30'], ['2025前三季度产量', '2025-01-01~2025-09-30'], ['上个月底最后一天产量', '2026-11-30'],
    ['上半年产量', '2026-01-01~2026-06-30'], ['今年下半年产量', '2026-07-01~2026-12-27'], ['去年下半年产量', '2025-07-01~2025-12-31'], ['2025年上半年产量', '2025-01-01~2025-06-30'],
    ['前三季度产量', '2026-01-01~2026-09-30'], ['去年前三个季度产量', '2025-01-01~2025-09-30'], ['一到三季度产量', '2026-01-01~2026-09-30'], ['2026年1-3季度产量', '2026-01-01~2026-09-30'],
    ['今年前11个月产量', '2026-01-01~2026-11-30'], ['前三季度和四季度产量', '2026-01-01~2026-09-30 2026-10-01~2026-12-27'],
    ['上个月底产量', '2026-11-28~2026-11-30'], ['11月底产量', '2026-11-28~2026-11-30'], ['上个月月底产量', '2026-11-28~2026-11-30'], ['十月末产量', '2026-10-29~2026-10-31'],
    ['月底产量', '2026-11-28~2026-11-30'], ['本月底产量', '2026-12-29~2026-12-31'], ['2026年2月底产量', '2026-02-26~2026-02-28'],
    ['年初到上个月底产量', '2026-01-01~2026-11-30'], ['上个月底到今天产量', '2026-11-30~2026-12-27'],
    ['上个月中班产量', '2026-11-01~2026-11-30'], ['当月产量', '2026-12-01~2026-12-27'], ['11月和12月产量', '2026-11-01~2026-11-30 2026-12-01~2026-12-27'],
    ['上周日均产量', '2026-12-14~2026-12-20'],
  ];
  for (const [q, want] of cases) assert.equal(of(q), want, q);
  assert.equal(of('12月30日产量', '2027-01-02'), '2026-12-30', '没写年份取最近的');
  assert.equal(of('30号产量', '2027-01-02'), '2026-12-30');
  assert.equal(of('周末产量', '2026-12-23'), '2026-12-19~2026-12-20', '周三说的周末是刚过去的那个');
  assert.equal(of('这周末产量', '2026-12-23'), '2026-12-26~2026-12-27', '还没到');
  assert.equal(of('周末产量', '2026-12-26'), '2026-12-26', '周日还没到');
  assert.equal(of('前三季度产量', '2027-01-04'), '2026-01-01~2026-09-30');
  assert.equal(of('年底产量', '2027-01-04'), '2026-12-01~2026-12-31');
  assert.equal(of('下旬产量', '2027-01-04'), '2026-12-21~2026-12-31');
  assert.equal(of('季度末产量', '2027-01-04'), '2026-12-29~2026-12-31');
  assert.equal(of('下半年产量', '2027-01-04'), '2026-07-01~2026-12-31');
  assert.equal(of('上半年产量', '2027-01-04'), '2027-01-01~2027-01-04');
  assert.equal(of('上个月底产量', '2027-01-04'), '2026-12-29~2026-12-31');
  assert.equal(of('月底产量', '2026-12-30'), '2026-12-29~2026-12-30', '正在月底');
  assert.equal(of('上季度产量', '2027-01-04'), '2026-10-01~2026-12-31', '跨年');
  assert.equal(of('四季度产量', '2027-01-04'), '2026-10-01~2026-12-31');
  assert.equal(of('上个月产量', '2027-01-04'), '2026-12-01~2026-12-31', '跨年');
  assert.equal(of('12月产量', '2027-01-04'), '2026-12-01~2026-12-31');
  assert.equal(of('上周产量', '2027-01-04'), '2026-12-28~2027-01-03', '周一问上周');
  for (const q of ['截至12月29日的产量', '截至年底产量', '截至24日和26日产量', '截至24日最近7天产量', '近7天截至昨天产量', '截至24日的前三天产量', '截至24日的一周产量', '月初一周产量', '年中三天产量', '年初三产量', '次月初产量', '12月24日截止产量', '截至24日上午产量', '截至24日早班产量', '截至24日，本月和上个月产量', '上周截至周三产量', '月初前产量', '到月底一共产量', '每月初产量', '下个月初产量', '年中无休产量', '一年中产量', '月初第一周产量', '12月24日之后的产量', '3号线产量', '2月30日产量', '计划达成 12/24 件',
    '6-08点产量', '下周末产量', '每个周末产量', '本周末班产量', '上个月周末产量', '本月周末产量', '近两个周末产量', '上周的周三产量', '本月二十四日产量', '上个月一日产量', '今年十二月二十四日产量', '十一、十二月产量', '今年最后一周产量',
    '周末以外产量', '今年不算12月产量', '今年除周末外产量', '每周周末产量', '上周周末产量', '前年三季度产量', '明年上半年产量', '前三个月产量', '上半年底产量', '今年前13个月产量', '一二季度产量', '一、二季度产量', '三到一季度产量', '十、十一月底产量', '本月上半月产量', '本季度月底产量', '到年底产量', '今年各月下旬产量', '上个月每周三产量', '本月每个周末产量', '今年每月底产量', '下旬最后三天产量', '年底最后一周产量', '11月上、中旬产量', '本季度下旬产量', '上半年底产量', '上年底产量', '每年年底产量', '前年年底产量', '每季度末产量', '下季度末产量', '下个月上旬产量', '每月下旬产量', '11月中上旬产量', '中上旬产量', '今年上旬产量', '去年同期产量', 'Q2型号产量', '2025、2026年产量', '下周三产量', '每周三产量', '24、25号产量', '3到5号产量', 'WO-2026-12-24 产量', '大前天产量',
    '到月底产量', '下个月底产量', '每月底产量', '本月底前产量', '上个月末班产量', '11、12月产量', '10到12月产量', '附近7天产量', '上个月前三天产量', '13月产量', '近几天产量', '最近产量', '近7日均线达成']) assert.equal(of(q), '', q);
});

it('合计：按天和整段相加，待检另列；少一班、没有合格数或产品不同就不给', () => {
  const read = (shift: string, day: string | undefined = '2026-12-26', product = 'P') => ({ label: '', day, product, args: { line: 'L1', shift, local_date: day } });
  const data = (qualified_quantity: number) => ({ qualified_quantity, plan_quantity: 100, pending_inspection_quantity: 5 });
  assert.deepEqual(dayTotals([{ read: read('A'), data: data(90) }, { read: read('B'), data: data(110) }]),
    [{ date: '2026-12-26', by_shift: { A: 90, B: 110 }, qualified_quantity: 200, pending_inspection_quantity: 10, plan_quantity: 200, attainment_rate: 1 }]);
  assert.deepEqual(dayTotals([{ read: read('A'), data: data(90) }, { read: read('B') }]), []);
  assert.deepEqual(dayTotals([{ read: read('A'), data: data(90) }, { read: read('B', '2026-12-26', 'Q'), data: data(110) }]), []);
  assert.deepEqual(dayTotals([{ read: { ...read('B'), day: undefined }, data: data(110) }]), [], '只作为上一班读到的不算当天合计');
  const spans = parseDates('12月25日到27日产量', '2026-12-27');
  const [period] = periodTotals([{ read: read('A', '2026-12-25'), data: data(90) }, { read: read('A'), data: data(110) }], spans);
  assert.equal(period.qualified_quantity, 200);
  assert.deepEqual([period.days, period.days_with_data], [3, 2]);
  assert.deepEqual(monthTotals([{ read: read('A', '2026-11-30'), data: data(90) }, { read: read('A', '2026-12-01'), data: data(110) }]).map((m) => [m.month, m.days_with_data, m.qualified_quantity]), [['2026-11', 1, 90], ['2026-12', 1, 110]]);
  assert.deepEqual(period.by_shift, { A: { shift_count: 2, qualified_quantity: 200, pending_inspection_quantity: 10, plan_quantity: 200, attainment_rate: 1 } }, '分班小计也由代码算');
  assert.match(String(period.partial), /只有 2 天有数据/);
  const [broken] = periodTotals([{ read: read('A', '2026-12-25'), data: data(90) }, { read: read('A') }], spans);
  assert.equal(broken.qualified_quantity, undefined);
  assert.match(String(broken.unavailable), /不要给整段合计/);
});

it('按提问定范围：新闻里的日子不算，上半年和质量问题不预读；没点名对象的产量提问也算问工厂', () => {
  const of = (q: string) => { const s = outputScope(q, '2026-12-27'); return s && [s.spans.map((x) => x.name).join(), s.previous]; };
  assert.deepEqual(of('今天有什么制造业新闻？另外，我们工厂今天到目前做了多少件，上一班达成怎么样'), ['今天', true]);
  assert.deepEqual(of('今天有什么制造业新闻？我们工厂上周做了多少件'), ['上周', false]);
  assert.deepEqual(of('我们工厂昨天和前天的产量'), ['昨天,前天', false]);
  assert.deepEqual(of('今天的制造业新闻和我们工厂今天的产量'), ['今天', false]);
  assert.deepEqual(of('我们工厂上一班达成率是多少？顺便看看半导体新闻'), ['', true]);
  for (const q of ['今天有什么新闻，我们工厂下个月的产量是多少', '今天有什么新闻？我们工厂今天不良率多少', '我们工厂大前天的产量']) assert.equal(asksDatedOutput(q), false, q);
  for (const q of ['上周产量是多少', '12月24日做了多少件？', '昨天和今天各生产了多少件']) assert.equal(isBareOutputQuestion(q), true, q);
  for (const q of ['中国上周汽车产量', '特斯拉上周产量是多少', '我昨天做了多少件', '上周天气怎么样']) assert.equal(isBareOutputQuestion(q), false, q);
});

it('说缺口已记录才算声称；没记录、可以记录不算', () => {
  for (const s of ['目前数据缺口已记录，建议联系管理员', '（缺口已记录）', '已登记为数据缺口', '已为你记录这个缺口']) assert.equal(claimsGapRecorded(s), true, s);
  for (const s of ['我可以记录这个缺口', '缺口未记录', '存在 45 件缺口', '计划已登记，缺口 45 件', '已登记计划缺口 45 件', '缺口 45 件已记录在班报', '已合格 50 件，缺口 45 件']) assert.equal(claimsGapRecorded(s), false, s);
});

it('没写“我们工厂”的日期产量提问也按问工厂处理', () => {
  for (const q of ['12月24日和12月29日各做了多少件？', '上周产量是多少', '我们工厂今天到目前做了多少件？上一班达成率是多少？']) {
    assert.equal(asksAboutWorld(q) && asksSiteFact(q), true, q);
  }
  assert.equal(asksAboutWorld('12月24日做了多少件', true), false, '带附件时多半在问附件');
});

/** 真实主循环 + 真实 stdio 假世界 + 假模型、假检索服务 */
it('主循环：第一次问模型时上一班已读好；直接答全不再提醒，只答新闻提醒一次', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plantprefetch-'));
  const cwd = process.cwd();
  process.chdir(dir);
  const env = { CARD: 'on', QUERY: 'on', INSTANCE: 'plant-a', ATTAINMENT: 'on', SHIFTS: 'on', SHIFT_HISTORY: 'on', TIME_CONTEXT: 'on', ATTAINMENT_JSON: '{"qualified_quantity":110,"planned_quantity":95}' };
  fs.writeFileSync('.agentpod_worlds.json', JSON.stringify({ worlds: [{ id: 'mes', label: '制造执行', type: 'mcp-world', command: process.execPath, args: [FAKE], env }] }));
  const bodies: any[] = [];
  let replies: string[] = [];
  // 同一个服务兼作模型和联网检索：带 messages 的是模型请求
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw);
      res.setHeader('content-type', 'application/json');
      if (!body.messages) return res.end(JSON.stringify({ results: [{ title: '新闻甲', url: 'https://news.example/a', content: '内容', score: 0.9 }] }));
      bodies.push(body);
      res.end(JSON.stringify({ choices: [{ message: { content: replies.shift() ?? '完成' } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const saved = { TAVILY_BASE_URL: process.env.TAVILY_BASE_URL, TAVILY_API_KEY: process.env.TAVILY_API_KEY };
  Object.assign(process.env, { TAVILY_BASE_URL: base, TAVILY_API_KEY: 'tvly-test' });
  const { runHarnessSession } = await import('../server/harness.ts');
  const { getWorldRegistry } = await import('../server/world/index.ts');
  const { resetWorldRegistryForTests } = await import('../server/world/config.ts');
  // 配置路径按加载时的目录确定，所以切换目录后才导入
  const { shouldBypassSmallModelRouter: route } = await import('../server/harness/route.ts');
  const ask = async (answers: string[], prompt = '今天有什么制造业新闻？我们工厂上一班产量是多少件？') => {
    replies = [...answers];
    bodies.length = 0;
    let text = '';
    const endpoint = { provider: 'local' as const, modelId: 'm', baseUrl: `${base}/v1` };
    await runHarnessSession({
      prompt, history: [], tokenLimit: 200_000,
      settings: { lightweight: endpoint, escalation: endpoint, maxSteps: 4, sqlErrorThreshold: 2, autoEscalate: false },
      emit: (e) => { if (e.type === 'text_delta') text += e.delta; },
    });
    return text;
  };
  try {
    // 实测小模型会把第二句分到“历史会话总结”，跳过预读
    for (const q of ['12月24日做了多少件？', '我们工厂今天到目前做了多少件？上一班达成率是多少？']) assert.equal(route(q, [], [], [], 0)?.reason, '直达工厂产量问答', q);
    assert.notEqual(route('把我们工厂今天的产量生成 PPT', [], [], [], 0)?.reason, '直达工厂产量问答');
    const full = await ask(['新闻甲 [1]。上一班（2026-12-26 B）合格 110 件。']);
    const results = bodies[0].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content).join('\n');
    assert.match(results, /"shift_role":"上一班（2026-12-26 B）"/);
    assert.match(results, /"line_scope":"班次清单只登记了 LINE-A 一条产线/);
    assert.match(results, /"qualified_quantity":110/);
    assert.doesNotMatch(JSON.stringify(bodies), /工厂部分还没有回答/);
    assert.match(full, /110 件/);
    assert.doesNotMatch(full, /没有执行查询|没有依据/);
    await ask(['AI 新闻甲，2026-12-26 发布 [1]。', '新闻甲 [1]。上一班合格 110 件。']);
    assert.equal(JSON.stringify(bodies).includes('工厂部分还没有回答'), true);
    // 单独问同样先读好，一次作答；没有记录过缺口却说记了，要更正
    const alone = await ask(['上一班合格 110 件，数据缺口已记录。'], '我们工厂上一班产量是多少件？');
    assert.match(JSON.stringify(bodies[0].messages), /shift_role/);
    assert.match(alone, /110 件[\s\S]*更正：本轮没有记录数据缺口/);
    // 只问产量时只给关键数，问原因时才给全部字段（planned_quantity 是假来源多带的字段）
    assert.doesNotMatch(JSON.stringify(bodies[0].messages), /planned_quantity/);
    await ask(['上一班合格 110 件。'], '我们工厂上一班产量是多少件？为什么是这个水平');
    assert.match(JSON.stringify(bodies[0].messages), /planned_quantity/);
    // 问一段日子：写明是哪几天，没有登记的日子单独列出
    await ask(['已答。'], '我们工厂1月12日到15日一共做了多少件？');
    assert.match(JSON.stringify(bodies[0].messages), /提问说的日子是2026-01-12到2026-01-15（2026-01-12 至 2026-01-15，共 4 天）[\s\S]*没有登记班次/);
    // 上个月（2025-12）62 班分在三页里：翻完再读，对话里只留合计
    await ask(['已答。'], '我们工厂上个月一共做了多少件？');
    const month = bodies[0].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
    assert.match(month.at(-1), /"period":"上个月（2025-12-01 至 2025-12-31）","days":31,"days_with_data":31,"shift_count":62,"qualified_quantity":6820/);
    assert.equal(month.length, 4, '列系统、看说明、班次清单首页、最后一班');
    assert.match(month[2], /后面几页班次已由程序读完/);
    // 上季度有 32 天数据：超过 31 天改按月合计，免得逐天写太长
    await ask(['已答。'], '我们工厂上季度一共做了多少件？');
    const quarter = bodies[0].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content).at(-1);
    assert.match(quarter, /"period":"上季度（2025-10-01 至 2025-12-31）","days":92,"days_with_data":32,"shift_count":64,"qualified_quantity":7040/);
    assert.match(quarter, /"month_totals":\[\{"month":"2025-11","days_with_data":1,/);
    assert.doesNotMatch(quarter, /day_totals/);
    // 来源太慢：读到一半停下，写明没有合计
    const now = Date.now;
    let skew = 0;
    Date.now = () => now() + (skew += 1_000);
    try { await ask(['来源较慢，没有合计。'], '我们工厂上季度一共做了多少件？'); } finally { Date.now = now; }
    const slow = JSON.stringify(bodies[0].messages);
    assert.match(slow, /来源较慢，64 个班只读了 \d+ 个就停了，没有合计/);
    assert.doesNotMatch(slow, /period_totals/);
    // 站点日期是 2026-01-15，清单里没有前一天的班：写明没有登记
    await ask(['昨天没有登记班次。'], '我们工厂昨天做了多少件？');
    assert.match(JSON.stringify(bodies[0].messages), /no_shift_to_read[^}]*昨天（2026-01-14，没有登记班次）/);
    // 代码已查明没有记录：模型仍写数字时提醒按“未知”重答；再写就直接给出查明的结论，不叫用户重试
    const fixed = await ask(['昨天做了 0 件。', '昨天没有登记班次，产量未知。'], '我们工厂昨天做了多少件？');
    assert.match(JSON.stringify(bodies[1].messages), /不用再查询，请重新回答/);
    assert.match(fixed, /产量未知/);
    // “没有记录”是查明后的正确答案，不能当成没查就弃答；混问漏答的那一半由代码补上
    assert.match(await ask(['暂无昨天的产量数据，没有登记班次。'], '我们工厂昨天做了多少件？'), /没有登记班次/);
    assert.equal(bodies.length, 1, '不再提醒重查');
    assert.match(await ask(['AI 新闻甲 [1]。'], '今天有什么制造业新闻？我们工厂昨天做了多少件？'), /昨天（2026-01-14，没有登记班次）/);
    const stated = await ask(['昨天做了 0 件。', '昨天做了 37 件。'], '我们工厂昨天做了多少件？');
    assert.match(stated, /昨天（2026-01-14，没有登记班次）[\s\S]*产量未知，不等于产量为零/);
    assert.doesNotMatch(stated, /37 件|请重试/);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    server.closeAllConnections();
    server.close();
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
