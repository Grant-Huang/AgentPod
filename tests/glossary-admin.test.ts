/**
 * 词典管理（M2）：增删改、确认晋升、迁移、客户词表、冲突校验、提示、流水线回写。
 * 关注点：待确认词永远不参与标注；确认是唯一晋升入口且会做冲突校验；
 * 同一别名不能同时指向两个标准写法；危险操作（删除非空客户词表）需要显式确认。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import {
  addPendingSuspects,
  confirmGlossaryEntry,
  createCustomer,
  deleteCustomer,
  deleteGlossaryEntry,
  getEffectiveEntries,
  lintGlossary,
  loadGlossaryStore,
  moveGlossaryEntry,
  renameCustomer,
  updateGlossaryEntry,
  upsertGlossaryEntry,
} from '../server/meeting/glossary.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentpod-gl-'));
const prev = process.env.AGENTPOD_GLOSSARY_FILE;
process.env.AGENTPOD_GLOSSARY_FILE = path.join(dir, 'g.json');
after(() => {
  if (prev === undefined) delete process.env.AGENTPOD_GLOSSARY_FILE;
  else process.env.AGENTPOD_GLOSSARY_FILE = prev;
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => fs.rmSync(process.env.AGENTPOD_GLOSSARY_FILE!, { force: true }));

describe('冲突校验：同一别名不能指向两个标准写法', () => {
  it('新增已确认词条时，别名与别的词条冲突 → 拒绝并说明冲突对象', () => {
    upsertGlossaryEntry({ term: 'MES', aliases: ['慢死'] });
    assert.throws(() => upsertGlossaryEntry({ term: 'WMS', aliases: ['慢死'] }), /别名「慢死」已指向「MES」/);
    assert.throws(() => upsertGlossaryEntry({ term: '慢思', aliases: ['mes'] }), /与已确认的标准写法「MES」相同/);
    // 待确认状态宽松：先记下来，确认时再校验
    assert.doesNotThrow(() => upsertGlossaryEntry({ term: 'WMS', aliases: ['慢死'], status: 'pending' }));
  });

  it('全局与客户词表同时生效 → 互相冲突；不同客户之间互不影响', () => {
    const a = createCustomer('甲公司');
    const b = createCustomer('乙公司');
    upsertGlossaryEntry({ term: 'MES', aliases: ['慢死'] });
    assert.throws(() => upsertGlossaryEntry({ customerId: a.id, term: 'WMS', aliases: ['慢死'] }), /已指向「MES」/);
    upsertGlossaryEntry({ customerId: a.id, term: 'ERP', aliases: ['易阿皮'] });
    assert.doesNotThrow(() => upsertGlossaryEntry({ customerId: b.id, term: 'EPR', aliases: ['易阿皮'] }), '另一个客户词表不受影响');
  });
});

describe('确认晋升：唯一入口', () => {
  const addSuspect = (term: string, reason: 'asr_homophone' | 'new_term' | 'new_system' = 'asr_homophone') => {
    addPendingSuspects({ suspects: [{ term, reason, context: `上下文里的${term}` }], meeting: '会议A.txt' });
    return loadGlossaryStore().global.entries.find((e) => e.term === term)!;
  };

  it('待确认词不参与标注；确认后才进入 getEffectiveEntries', () => {
    const e = addSuspect('制枢', 'new_system');
    assert.equal(e.status, 'pending');
    assert.equal(getEffectiveEntries().length, 0);
    confirmGlossaryEntry(e.id);
    assert.deepEqual(getEffectiveEntries().map((x) => x.term), ['制枢']);
  });

  it('疑似 ASR 谐音必须给出标准写法；存疑词随之变成别名', () => {
    const e = addSuspect('慢死');
    assert.throws(() => confirmGlossaryEntry(e.id), /请填写它对应的标准写法/);
    assert.throws(() => confirmGlossaryEntry(e.id, { term: '慢死' }), /请填写它对应的标准写法/);
    const out = confirmGlossaryEntry(e.id, { term: 'MES' });
    assert.equal(out.term, 'MES');
    assert.deepEqual(out.aliases, ['慢死']);
    assert.equal(out.status, 'confirmed');
    assert.equal(out.kind, 'term', '确认后不再是"疑似谐音"类别');
  });

  it('确认时与已确认词条冲突 → 拒绝，条目保持待确认', () => {
    upsertGlossaryEntry({ term: 'MES', aliases: ['慢死'] });
    const e = addSuspect('慢斯');
    assert.throws(() => confirmGlossaryEntry(e.id, { term: 'WMS', aliases: ['慢死'] }), /已指向「MES」/);
    assert.equal(loadGlossaryStore().global.entries.find((x) => x.id === e.id)!.status, 'pending');
  });

  it('标准写法已有同名词条 → 合并到那一条，不产生重复', () => {
    upsertGlossaryEntry({ term: 'MES', aliases: ['慢死'] });
    const e = addSuspect('慢思');
    const out = confirmGlossaryEntry(e.id, { term: 'MES' });
    assert.deepEqual([...out.aliases].sort(), ['慢思', '慢死'].sort());
    const all = loadGlossaryStore().global.entries;
    assert.equal(all.filter((x) => x.term === 'MES').length, 1);
    assert.ok(!all.some((x) => x.id === e.id), '被合并的待确认条目已移除');
  });

  it('已确认的不能重复确认', () => {
    const e = upsertGlossaryEntry({ term: 'MES' });
    assert.throws(() => confirmGlossaryEntry(e.id), /已经是已确认/);
  });
});

describe('编辑 / 删除 / 迁移', () => {
  it('编辑：标准写法重名被拒绝；改已确认条目会重新校验冲突', () => {
    const a = upsertGlossaryEntry({ term: 'MES', aliases: ['慢死'] });
    const b = upsertGlossaryEntry({ term: 'WMS', aliases: ['喂慢死'] });
    assert.throws(() => updateGlossaryEntry(b.id, { term: 'MES' }), /已有标准写法「MES」/);
    assert.throws(() => updateGlossaryEntry(b.id, { aliases: ['慢死'] }), /已指向「MES」/);
    const out = updateGlossaryEntry(a.id, { aliases: [' 慢死 ', '慢斯', '慢斯', 'MES'], note: ' 制造执行系统 ' });
    assert.deepEqual(out.aliases, ['慢死', '慢斯'], '去空白、去重、去掉与标准写法相同的');
    assert.equal(out.note, '制造执行系统');
  });

  it('删除：条目消失；不存在的 id 给出可读错误', () => {
    const a = upsertGlossaryEntry({ term: 'MES' });
    deleteGlossaryEntry(a.id);
    assert.equal(loadGlossaryStore().global.entries.length, 0);
    assert.throws(() => deleteGlossaryEntry(a.id), /不存在或已被删除/);
  });

  it('迁移：全局 → 客户；目标有同名词条则合并，且待确认的一方让合并结果保持待确认', () => {
    const c = createCustomer('甲公司');
    const g = upsertGlossaryEntry({ term: 'MES', aliases: ['慢死'] });
    const moved = moveGlossaryEntry(g.id, c.id);
    assert.equal(loadGlossaryStore().global.entries.length, 0);
    assert.equal(loadGlossaryStore().customers[c.id].entries[0].id, moved.id);

    const p = upsertGlossaryEntry({ term: 'MES', aliases: ['慢斯'], status: 'pending' });
    const merged = moveGlossaryEntry(p.id, c.id);
    assert.deepEqual([...merged.aliases].sort(), ['慢斯', '慢死'].sort());
    assert.equal(merged.status, 'pending', '未经确认的别名不能借合并直接生效');
    assert.equal(loadGlossaryStore().customers[c.id].entries.length, 1);
  });

  it('迁移到不存在的客户 → 报错，条目留在原处', () => {
    const g = upsertGlossaryEntry({ term: 'MES' });
    assert.throws(() => moveGlossaryEntry(g.id, 'c_nope'), /客户词表不存在/);
    assert.equal(loadGlossaryStore().global.entries.length, 1);
  });
});

describe('客户词表', () => {
  it('新建 / 重命名 / 重名拒绝', () => {
    const a = createCustomer('甲公司');
    assert.throws(() => createCustomer(' 甲公司 '), /已存在/);
    const b = createCustomer('乙公司');
    assert.throws(() => renameCustomer(b.id, '甲公司'), /已存在/);
    assert.equal(renameCustomer(a.id, '甲集团').name, '甲集团');
    assert.throws(() => createCustomer('  '), /不能为空/);
  });

  it('删除非空客户词表必须 force，避免误删一整份积累', () => {
    const c = createCustomer('甲公司');
    upsertGlossaryEntry({ customerId: c.id, term: 'MES' });
    assert.throws(() => deleteCustomer(c.id), /还有 1 条词条/);
    assert.ok(loadGlossaryStore().customers[c.id]);
    assert.deepEqual(deleteCustomer(c.id, true), { removedEntries: 1 });
    assert.equal(loadGlossaryStore().customers[c.id], undefined);
  });
});

describe('流水线回写与提示', () => {
  it('addPendingSuspects：已知词（含别名、任何状态）跳过；太短跳过；写入的都是 pending 且带出处', () => {
    upsertGlossaryEntry({ term: 'MES', aliases: ['慢死'] });
    upsertGlossaryEntry({ term: 'WMS', status: 'pending' });
    const r = addPendingSuspects({
      suspects: [
        { term: '慢死', reason: 'asr_homophone', context: 'a' },
        { term: 'wms', reason: 'new_system', context: 'b' },
        { term: '好', reason: 'new_term', context: 'c' },
        { term: '制枢', reason: 'new_system', context: '制枢上线后' },
        { term: '制枢', reason: 'new_system', context: '重复' },
      ],
      meeting: '会议A.txt',
    });
    assert.deepEqual(r, { added: 1, skipped: 4 });
    const e = loadGlossaryStore().global.entries.find((x) => x.term === '制枢')!;
    assert.equal(e.status, 'pending');
    assert.equal(e.source?.meeting, '会议A.txt');
    assert.equal(e.source?.quote, '制枢上线后');
  });

  it('指定客户则写入该客户词表；客户不存在时回落到全局', () => {
    const c = createCustomer('甲公司');
    addPendingSuspects({ suspects: [{ term: '制枢', reason: 'new_system', context: '' }], customerId: c.id });
    assert.equal(loadGlossaryStore().customers[c.id].entries.length, 1);
    addPendingSuspects({ suspects: [{ term: '另一个词', reason: 'new_term', context: '' }], customerId: 'c_nope' });
    assert.equal(loadGlossaryStore().global.entries.length, 1);
  });

  it('lintGlossary：给出短别名、谐音待填写、无别名、冲突提示', () => {
    const a = upsertGlossaryEntry({ term: 'MES', aliases: ['慢死', '慢'] });
    const p = upsertGlossaryEntry({ term: 'WMS', aliases: ['慢死'], status: 'pending' });
    const s = upsertGlossaryEntry({ term: '制枢' });
    addPendingSuspects({ suspects: [{ term: '喂慢死', reason: 'asr_homophone', context: '' }] });
    const warn = lintGlossary(loadGlossaryStore());
    assert.match((warn[a.id] || []).join('|'), /别名「慢」不足 2 个字符/);
    assert.match((warn[p.id] || []).join('|'), /确认前需先处理：别名「慢死」已指向「MES」/);
    assert.match((warn[s.id] || []).join('|'), /没有别名/);
    const asr = loadGlossaryStore().global.entries.find((e) => e.term === '喂慢死')!;
    assert.match((warn[asr.id] || []).join('|'), /需要填写它对应的标准写法/);
  });
});
