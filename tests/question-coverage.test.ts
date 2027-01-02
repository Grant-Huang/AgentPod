// 提问依据的核实：查询读过没有、字段有没有、是不是全空
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { parseSources, sourceProblem } from '../server/exec/questionCoverage.ts';

const cards = [
  { id: 'a.overview', label: '总览', fields: [{ name: 'items.rate.pass', meaning: '合格率；没有检验时为空' }, { name: 'items[].name', meaning: '名称' }, { name: 'total', meaning: '合计' }] },
  { id: 'a.free', label: '无字段说明' },
];
const at = (operation: string, field: string) => ({ question: '合格率多少', operation, object: '', field });

it('依据成立：完整路径、末段、中文名称、带方括号的写法都认', () => {
  const reads = [{ operation: 'a.overview', value: { items: [{ name: 'A', rate: { pass: null } }, { name: 'B', rate: { pass: 0 } }], total: 3 } }];
  for (const field of ['items.rate.pass', 'items[].rate.pass', 'pass', '合格率', '名称、合格率', '合格率；没有检验时为空']) assert.equal(sourceProblem(at('a.overview', field), cards, reads), undefined, field);
  // 登记了还没取回、返回里找不到这个路径：不下结论
  assert.equal(sourceProblem(at('a.overview', '合格率'), cards, [{ operation: 'a.overview' }]), undefined);
  assert.equal(sourceProblem(at('a.overview', '合格率'), cards, [{ operation: 'a.overview', value: { rows: [] } }]), undefined);
  assert.equal(sourceProblem(at('a.free', '随便'), cards, [{ operation: 'a.free', value: {} }]), undefined);
});

it('依据不成立：没有查询、没读过、没有这个字段、全是空值', () => {
  const empty = [{ operation: 'a.overview', value: { items: [{ rate: { pass: null } }, { rate: { pass: null } }] } }];
  assert.match(sourceProblem(at('', ''), cards, empty)!.why, /没有能回答它的查询/);
  assert.match(sourceProblem(at('a.none', 'x'), cards, empty)!.why, /没有「a\.none」这个查询/);
  assert.match(sourceProblem(at('a.overview', '合格率'), cards, [])!.why, /还没有读到/);
  assert.match(sourceProblem(at('a.overview', '利润'), cards, empty)!.why, /里没有「利润」这个字段/);
  assert.match(sourceProblem(at('a.overview', '合格率'), cards, empty)!.why, /全是空值/);
  // 只有“没有查询”和“没读到”算确实没有数据，才会写给用户
  const missing = (...x: Parameters<typeof sourceProblem>) => sourceProblem(...x)!.missing;
  assert.deepEqual([missing(at('', ''), cards, empty), missing(at('a.overview', '合格率'), cards, []), missing(at('a.overview', '利润'), cards, empty), missing(at('a.overview', '合格率'), cards, empty)], [true, true, false, false]);
  // 同一个查询读过两次，有一次有值就算
  assert.equal(sourceProblem(at('a.overview', '合格率'), cards, [...empty, { operation: 'a.overview', value: { items: [{ rate: { pass: 1 } }] } }]), undefined);
});

it('模型回复不合格式时返回空，不当成都有依据', () => {
  for (const text of ['完成', '{"required":["R1"]}', '{"answers":[]}', '{"answers":[null,{"operation":"a"}]}']) assert.equal(parseSources(text), undefined, text);
  assert.deepEqual(parseSources('{"answers":[{"question":"合格率多少","operation":"a.overview","field":"合格率"}],"required":["R1"]}'), [at('a.overview', '合格率')]);
});

it('问“哪个”时要有逐个对象的数据：对象和数值在同一组明细里，至少两个对象有值', () => {
  const which = (object: string, field: string) => ({ question: '哪台最差', operation: 'b.list', object, field });
  const list = [{ id: 'b.list', label: '明细', fields: [{ name: 'items[].id', meaning: '设备编号' }, { name: 'items[].rate', meaning: '合格率' }, { name: 'items[].detail.rate2', meaning: '复检率' }, { name: 'causes[].name', meaning: '原因' }, { name: 'causes[].count', meaning: '次数' }, { name: 'rate_all', meaning: '总合格率' }] }];
  const reads = (...items: object[]) => [{ operation: 'b.list', value: { items, causes: [{ name: 'X', count: 1 }], rate_all: 0.9 } }];
  // 编号在同一行的下一层，也算同一组
  const nested = [{ id: 'b.list', label: '明细', fields: [{ name: 'items.part.id', meaning: '物料编号' }, { name: 'items.days', meaning: '可用天数' }] }];
  assert.equal(sourceProblem(which('物料编号', '可用天数'), nested, reads({ part: { id: 'A' }, days: 1 }, { part: { id: 'B' }, days: 2 })), undefined);
  const two = reads({ id: 'A', rate: 0.5, detail: { rate2: 1 } }, { id: 'B', rate: 0.9, detail: { rate2: 1 } });
  assert.equal(sourceProblem(which('设备编号', '合格率'), list, two), undefined);
  assert.equal(sourceProblem(which('设备编号', '复检率'), list, two), undefined);
  for (const [object, field] of [['', '合格率'], ['设备编号', '次数'], ['设备编号', '总合格率']]) assert.match(sourceProblem(which(object, field), list, two)!.why, /不是逐个对象/, object + field);
  for (const items of [[{ id: 'A', rate: 0.5 }], [{ id: 'A', rate: 0.5 }, { id: 'B', rate: null }], [{ id: 'A', rate: 0.5 }, { id: 'A', rate: 0.6 }]]) {
    const bad = sourceProblem(which('设备编号', '合格率'), list, reads(...items))!;
    assert.match(bad.why, /不到两个对象/);
    assert.equal(bad.missing, false, '只有一个对象也可能就是答案，不写给用户');
  }
  // 指出还有哪些查询有同一种对象；没有同种对象的不提
  const more = [...list, { id: 'c.devices', label: '设备总览', fields: [{ name: 'rows.device', meaning: '设备编号' }] }, { id: 'd.other', label: '物料', fields: [{ name: 'rows.item', meaning: '物料编号' }] }];
  assert.match(sourceProblem(which('设备编号', '合格率'), more, reads({ id: 'A', rate: 0.5 }))!.why, /也有这种对象的查询：c\.devices 设备总览$/);
  // 还没取回的不下结论；没问“哪个”的不需要对象
  assert.equal(sourceProblem(which('设备编号', '合格率'), list, [{ operation: 'b.list' }]), undefined);
  assert.equal(sourceProblem({ ...which('', '总合格率'), question: '总体怎么样' }, list, two), undefined);
});
