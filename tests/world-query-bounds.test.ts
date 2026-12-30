/**
 * World Card v1.2：integer / number 参数的数值边界（min_value / max_value，#142）。
 * 来源的 limit 上限是 100，页面里写了 limit: 200 时，要在发出前就被拦下，并说清楚是哪个参数、上限是多少。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ReferenceLedger, WorldError } from '../server/world/index.ts';
import { validateQueryArguments } from '../server/world/queryGuard.ts';
import { parameterSource, shiftMarks } from '../server/world/tools.ts';
import { decodeDescribe } from '../server/world/wire.ts';
import type { CardOperation } from '../server/world/types.ts';

const code = (c: string) => (e: unknown) => e instanceof WorldError && e.code === c;
const ctx = () => ({ worldId: 'w', epoch: '', refs: new ReferenceLedger() });

/** 线上格式的 v1.2 卡片：一项 query，参数按需给。 */
const wire = (parameters: unknown[]) =>
  decodeDescribe({
    ok: true,
    protocol_version: 1,
    capabilities: {
      access_mode: 'read_only', object_types: [], event_kinds: [], snapshot_consistency: 'per_source', actions: [],
      card_version: '1.2', card_revision: 'r1',
      domain: { id: 'mes', label: 'MES' },
      source: { system: 'mes-source', label: 'MES', version: '1', mapping_version: '1' },
      identifiers: [],
      operations: [{ id: 'mes.equipment.read_overview', label: '设备总览', capability: 'equipment', kind: 'query', status: 'enabled', tool: 't', parameters }],
    },
  }).card!;

describe('数值边界：卡片解码', () => {
  it('min_value / max_value 从线上格式读进来，原样保留', () => {
    const p = wire([{ name: 'limit', type: 'integer', min_value: 1, max_value: 100 }]).operations[0].parameters![0];
    assert.equal(p.minValue, 1);
    assert.equal(p.maxValue, 100);
  });

  it('没写边界的参数照旧：没有 minValue / maxValue', () => {
    const p = wire([{ name: 'limit', type: 'integer' }]).operations[0].parameters![0];
    assert.equal(p.minValue, undefined);
    assert.equal(p.maxValue, undefined);
  });

  it('不合格的边界只丢这一项，不连累整张卡片', () => {
    const bad: Array<[string, unknown[]]> = [
      ['string 不能设边界', [{ name: 'q', type: 'string', max_value: 5 }]],
      ['boolean 不能设边界', [{ name: 'b', type: 'boolean', min_value: 0 }]],
      ['不是数字', [{ name: 'n', type: 'integer', max_value: '100' }]],
      ['不是有限数', [{ name: 'n', type: 'number', max_value: null }]],
      ['integer 的边界不是整数', [{ name: 'n', type: 'integer', max_value: 10.5 }]],
      ['下限大于上限', [{ name: 'n', type: 'integer', min_value: 10, max_value: 1 }]],
      ['枚举值超出范围', [{ name: 'n', type: 'integer', max_value: 5, enum: [1, 9] }]],
    ];
    for (const [what, parameters] of bad) {
      const c = wire(parameters);
      assert.equal(c.operations.length, 0, what);
      assert.equal(c.ignoredOperations?.length, 1, what);
    }
  });

  it('number 参数可以用小数边界；integer 的整数边界合格', () => {
    assert.equal(wire([{ name: 'ratio', type: 'number', min_value: 0.5, max_value: 2.5 }]).operations.length, 1);
    assert.equal(wire([{ name: 'n', type: 'integer', min_value: -5, max_value: 5 }]).operations.length, 1);
  });
});

describe('数值边界：调用前预拦截', () => {
  const op = (parameters: unknown[]) => ({ id: 'o', label: 'o', capability: 'c', kind: 'query', status: 'enabled', parameters }) as unknown as CardOperation;
  const limit = op([{ name: 'limit', type: 'integer', required: true, minValue: 1, maxValue: 100 }]);

  it('边界内放行，含边界本身', () => {
    for (const v of [1, 50, 100]) assert.deepEqual(validateQueryArguments(limit, { limit: v }, ctx()), { limit: v });
  });

  it('超出上限：本地拒绝，说明点名参数和上限（#142 的 limit: 200）', () => {
    for (const v of [101, 200, 500]) {
      assert.throws(() => validateQueryArguments(limit, { limit: v }, ctx()), (e: unknown) => {
        assert.ok(e instanceof WorldError && e.code === 'INVALID_ARGUMENT');
        assert.match(e.message, /参数「limit」超出上限 100/);
        return true;
      });
    }
  });

  it('低于下限：本地拒绝，说明点名下限', () => {
    for (const v of [0, -1]) {
      assert.throws(() => validateQueryArguments(limit, { limit: v }, ctx()), (e: unknown) => e instanceof WorldError && /参数「limit」低于下限 1/.test(e.message));
    }
  });

  it('类型检查仍在边界检查之前：非整数先报“必须是整数”', () => {
    assert.throws(() => validateQueryArguments(limit, { limit: 50.5 }, ctx()), (e: unknown) => e instanceof WorldError && /必须是整数/.test(e.message));
  });

  it('number 参数同样检查（小数边界）', () => {
    const ratio = op([{ name: 'ratio', type: 'number', minValue: 0.5, maxValue: 2.5 }]);
    assert.deepEqual(validateQueryArguments(ratio, { ratio: 1.25 }, ctx()), { ratio: 1.25 });
    assert.throws(() => validateQueryArguments(ratio, { ratio: 2.6 }, ctx()), code('INVALID_ARGUMENT'));
    assert.throws(() => validateQueryArguments(ratio, { ratio: 0.4 }, ctx()), code('INVALID_ARGUMENT'));
  });

  it('卡片没声明边界的参数不受影响（旧卡片行为不变）', () => {
    const free = op([{ name: 'limit', type: 'integer' }]);
    assert.deepEqual(validateQueryArguments(free, { limit: 100000 }, ctx()), { limit: 100000 });
  });
});

describe('缺必填参数：一次说全，并指出从哪里取', () => {
  const need = (name: string) => ({ name, type: 'string', required: true });
  const op = (id: string, parameters: unknown[], fields: string[]) =>
    ({ id, label: id, capability: 'production', kind: 'query', status: 'enabled', parameters, fields: fields.map((name) => ({ name, type: 'string', meaning: name })) }) as any;
  const attainment = op('read_attainment', ['line', 'shift', 'local_date'].map(need), ['line']);
  const shifts = op('list_shifts', [], ['items[].line', 'items[].shift', 'items[].local_date']);

  it('三个都缺就一次列出三个', () => {
    assert.throws(() => validateQueryArguments(attainment, {}, { worldId: 'w', epoch: 'e', refs: new ReferenceLedger() } as any), /「line」、「shift」、「local_date」/);
  });

  it('只指向明细行里含全部字段、自己又不缺参数的查询', () => {
    const names = ['line', 'shift', 'local_date'];
    assert.equal(parameterSource(names, [attainment, shifts]), 'list_shifts');
    assert.equal(parameterSource([...names, 'batch'], [attainment, shifts]), undefined);
    assert.equal(parameterSource(names, [op('envelope', [], names)]), undefined, '信封里的同名字段不是候选值');
  });
});

it('班次清单：按来源状态标出每条产线的当前班和最近结束的班，状态缺失就不标', () => {
  const row = (line: string, shift: string, day: string, status?: string) =>
    ({ line, shift, local_date: day, start_at: `${day}T06:00:00-08:00`, end_at: `${day}T14:00:00-08:00`, status });
  const marks = shiftMarks({ items: [
    row('L1', 'A', '2026-12-25', 'ended'), row('L1', 'A', '2026-12-27', 'in_progress'), row('L1', 'B', '2026-12-26', 'ended'),
    row('L2', 'A', '2026-12-27', 'upcoming'),
  ] })!;
  assert.deepEqual(marks.lines.map((l) => [l.line, l.current_shift?.local_date, l.previous_shift?.shift, l.previous_shift?.local_date]),
    [['L1', '2026-12-27', 'B', '2026-12-26']]);
  assert.equal(shiftMarks({ items: [row('L1', 'A', '2026-12-27')] }), undefined);
});

it('班次清单只读到一部分、或按班次日期筛过时，不把看到的最后一班当成上一班', () => {
  const ended = (day: string, status = 'ended') => ({ line: 'L1', shift: 'A', local_date: day, end_at: `${day}T14:00:00Z`, status });
  const old = [ended('2026-12-01'), ended('2026-12-02')];
  assert.equal(shiftMarks({ items: old, next_offset: 2 }), undefined);
  assert.equal(shiftMarks({ items: old }, {}, true), undefined);
  assert.equal(shiftMarks({ items: old }, { shift: 'A' }), undefined);
  assert.equal(shiftMarks({ items: old }, { line: 'L1' })?.lines[0].previous_shift?.local_date, '2026-12-02');
  assert.equal(shiftMarks({ items: [ended('2026-12-03', 'in_progress'), ...old], next_offset: 3 })?.lines[0].previous_shift?.local_date, '2026-12-02');
});
