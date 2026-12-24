import test from 'node:test';
import assert from 'node:assert/strict';
import { unwrap } from '../server/world/wire.ts';
import { ReferenceLedger, validateQueryArguments } from '../server/world/queryGuard.ts';
import { noteOrCheckQueryFields } from '../server/world/callBudget.ts';
import type { CardOperation } from '../server/world/types.ts';

test('query 分页失效只传递受控恢复提示，订阅与未知码仍拒绝', () => {
  const raw = { ok: false, code: 'INVALID_CURSOR', message: 'secret' };
  assert.throws(() => unwrap(raw, 'world.query'), {
    code: 'INVALID_CURSOR', message: '分页游标已失效，请丢弃已读分页并从第一页重新读取',
  });
  assert.throws(() => unwrap(raw, 'world.subscribe'), { code: 'INVALID_SOURCE_RESPONSE' });
  assert.throws(() => unwrap({ ...raw, code: 'UNKNOWN' }, 'world.query'), { code: 'INVALID_SOURCE_RESPONSE' });
});

test('价值流接受有界字符串列表，拒绝嵌套、混合与超限参数', () => {
  const op: CardOperation = {
    id: 'mes.lean.read_value_stream', kind: 'query', capability: 'lean', label: '价值流', status: 'enabled',
    parameters: [{ name: 'value_add_stages', type: 'array' }],
  };
  const ctx = { worldId: 'mes', epoch: '1', refs: new ReferenceLedger() };
  const check = (value_add_stages: unknown) => validateQueryArguments(op, { value_add_stages }, ctx);
  for (const list of [[], ['processing'], Array(64).fill('a'.repeat(64))]) {
    assert.deepEqual(check(list).value_add_stages, list);
    assert.notEqual(check(list).value_add_stages, list);
  }
  for (const bad of ['processing', null, [1], [['x']], [{}], ['x'.repeat(65)], Array(65).fill('x')]) {
    assert.throws(() => check(bad), { code: 'INVALID_ARGUMENT' });
  }
});

test('阶段键可依声明省略，普通可空字段及必需字段继续检查', () => {
  const fields = [
    { name: 'waiting.rework', nullable: true, nullMeans: '当前窗口没有此阶段记录，键省略' },
    { name: 'metric', nullable: true, nullMeans: '缺少证据' }, { name: 'wip' },
  ];
  const read = (data: Record<string, unknown>) => noteOrCheckQueryFields('mes', 'lean', 'v1', fields, data);
  read({ waiting: { rework: 9 }, metric: 2, wip: 1 });
  read({ waiting: {}, metric: null, wip: 2 });
  assert.throws(() => read({ waiting: {}, wip: 2 }), /缺少字段 metric/);
  assert.throws(() => read({ waiting: {}, metric: null }), /缺少字段 wip/);
});

test('可空父对象返回 null 时子字段不算丢失，父对象存在却缺子字段仍拒绝', () => {
  const fields = [
    { name: 'postings', nullable: true, nullMeans: '过滤时不返回全局计数' }, { name: 'postings.posted' },
    { name: 'total' }, { name: 'total.count' },
  ];
  const read = (data: Record<string, unknown>) => noteOrCheckQueryFields('mes', 'warehouse', 'v1', fields, data);
  read({ postings: { posted: 0 }, total: { count: 1 } });
  read({ postings: null, total: { count: 1 } });
  assert.throws(() => read({ postings: {}, total: { count: 1 } }), /缺少字段 postings\.posted/);
  assert.throws(() => read({ total: { count: 1 } }), /缺少字段 postings/);
  // 未声明可空的父对象变成 null 仍是结构变化
  assert.throws(() => read({ postings: null, total: null }), /缺少字段 total\.count/);
});
