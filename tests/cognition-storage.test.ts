/**
 * 认知数据文件读不出来时，不得用默认值覆盖原文件。
 * 存储文件写在临时目录，不污染仓库。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

// cognition.ts 在模块加载时按 cwd 固定存储文件位置，所以必须先切到临时目录再动态导入
const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognition-storage-'));
process.chdir(dir);
const cognition = await import('../server/cognition.ts');
const FILE = path.join(dir, '.agentpod_cognition.json');

after(() => {
  process.chdir(origCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 所有写入口各调一次；id 不存在也应先报「读不出来」，而不是「未找到」 */
const writers: Array<[string, () => unknown]> = [
  ['upsertMemoryEntry', () => cognition.upsertMemoryEntry({ key: 'k', content: 'c' })],
  ['resolveMemoryConflict', () => cognition.resolveMemoryConflict('x')],
  ['updateMemoryStatusOrContent', () => cognition.updateMemoryStatusOrContent('x', {})],
  ['deleteMemoryEntry', () => cognition.deleteMemoryEntry('x')],
  ['updateSoulCharter', () => cognition.updateSoulCharter({ identity: 'i' })],
  ['proposeSoulUpdate', () => cognition.proposeSoulUpdate({ title: 't', rationale: 'r', patch: {} })],
  ['decideSoulProposal', () => cognition.decideSoulProposal('x', 'approved')],
  ['upsertTasteRule', () => cognition.upsertTasteRule({ dimension: 'writing', rule: '新规范' })],
  ['toggleOrUpdateTasteRule', () => cognition.toggleOrUpdateTasteRule('x', {})],
  ['deleteTasteRule', () => cognition.deleteTasteRule('x')],
  ['saveMemoryCandidates', () => cognition.saveMemoryCandidates([{ key: 'k', content: 'c' }])],
];

// 用例按顺序执行：成功读取一次后内容会进缓存，所以坏文件的情况要放在前面
describe('认知数据文件读不出来时不覆盖原文件', () => {
  const broken: Array<[string, string]> = [
    ['被截断的 JSON', '{"memories":[{"id":"mem_1","content":"财年从 4 月开始"'],
    ['空文件', ''],
    ['顶层不是对象', '[]'],
    ['memories 不是数组', '{"memories":{"id":"mem_1"}}'],
    ['soul 结构不对', '{"soul":{"identity":1}}'],
  ];

  for (const [name, raw] of broken) {
    it(`${name}：写入全部拒绝，文件原样保留`, () => {
      fs.writeFileSync(FILE, raw);
      for (const [fn, call] of writers) {
        assert.throws(call, cognition.CognitionFileError, fn);
      }
      assert.equal(fs.readFileSync(FILE, 'utf8'), raw);
    });
  }

  it('记忆识别在调用模型前就报错', async () => {
    fs.writeFileSync(FILE, '{oops');
    // endpoint 指向不可用地址：若真的发起了调用，抛出的就不是 CognitionFileError
    await assert.rejects(
      cognition.detectMemoryCandidatesWithLLM({
        userPrompt: 'q',
        assistantReply: 'a',
        endpoint: { provider: 'custom', modelId: 'fake', baseUrl: 'http://127.0.0.1:9/v1' },
      }),
      cognition.CognitionFileError
    );
  });

  it('读取仍可用（退回默认值），并在快照里带上原因', () => {
    fs.writeFileSync(FILE, '{oops');
    const view = cognition.getCognitionSnapshot();
    assert.equal(view.memories.length, 0);
    assert.match(view.loadError ?? '', /无法读取/);
    assert.ok(cognition.buildCognitivePromptBlocks({ queryText: 'q' }).stableHeader);
    assert.equal(fs.readFileSync(FILE, 'utf8'), '{oops');
  });

  it('文件修好后不用重启即可恢复，写入保留原有条目', () => {
    fs.writeFileSync(
      FILE,
      JSON.stringify({ memories: [{ id: 'mem_1', key: '财年', content: '4 月开始', status: 'active', scope: 'global' }] })
    );
    cognition.upsertMemoryEntry({ key: '客单价口径', content: '按支付金额计算' });
    const saved = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    assert.deepEqual(
      saved.memories.map((m: { key: string }) => m.key),
      ['客单价口径', '财年']
    );
    assert.equal(cognition.getCognitionSnapshot().loadError, undefined);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
  });

  it('保存失败：报错，内存里的数据不变，恢复后可再次保存', () => {
    const before = JSON.stringify(cognition.getCognitionSnapshot());
    const memId = cognition.getCognitionSnapshot().memories[0].id;
    const tasteId = cognition.getCognitionSnapshot().tasteRules[0].id;
    // 目标换成非空目录，改名必然失败（root 也一样）
    fs.renameSync(FILE, `${FILE}.keep`);
    fs.mkdirSync(path.join(FILE, 'x'), { recursive: true });
    for (const call of [
      () => cognition.upsertMemoryEntry({ key: '新主题', content: '新内容' }),
      () => cognition.updateMemoryStatusOrContent(memId, { content: '改掉' }),
      () => cognition.deleteMemoryEntry(memId),
      () => cognition.updateSoulCharter({ identity: '改掉' }),
      () => cognition.toggleOrUpdateTasteRule(tasteId, { enabled: false }),
    ]) assert.throws(call, /认知数据保存失败/);
    assert.equal(JSON.stringify(cognition.getCognitionSnapshot()), before);
    fs.rmSync(FILE, { recursive: true });
    fs.renameSync(`${FILE}.keep`, FILE);
    assert.equal(cognition.deleteMemoryEntry(memId), true);
  });
});
