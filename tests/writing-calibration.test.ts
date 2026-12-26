import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compileWriting, writingQuestions } from '../src/shared/writingCalibration.ts';

const cwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'writing-calibration-'));
process.chdir(dir);
const store = await import('../server/cognition.ts');
process.chdir(cwd);
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const input = {
  answers: [1, 0, 1, 0, 1, 0],
  reversed: [true, false, true, true, false, false],
  words: ['套话'],
  patterns: ['句式，含标点'],
  detail: '展开为完整论证',
};

test('64 组写作倾向与显示位置独立，通用规范不含样稿场景', () => {
  const summaries = new Set();
  for (let mask = 0; mask < 64; mask++) {
    const answers = writingQuestions.map((_, i) => (mask >> i) & 1);
    const { profile, anchors, agentpod, style_guide } = compileWriting({ ...input, answers });
    summaries.add(profile.summary);
    writingQuestions.forEach((q, i) => {
      assert.equal(profile.dimensions[q.axis].score, answers[i] * 2 - 1);
      assert.equal(anchors[i].text, q.options[answers[i]].sample);
      assert.equal(anchors[i].displayed_as, answers[i] === Number(input.reversed[i]) ? 'A' : 'B');
      assert.ok(style_guide.includes(q.options[answers[i]].instruction));
      for (const term of [q.genre, q.title])
        assert.ok(!JSON.stringify({ profile, agentpod, style_guide }).includes(term));
    });
  }
  assert.equal(summaries.size, 64);
});

const file = path.join(dir, '.agentpod_cognition.json');

test('兼容旧画像，只保留一份；冲突、写入失败均保留旧版', () => {
  const calibration = compileWriting(input);
  Object.assign(calibration.anchors[0], { text: '历史样稿' });
  fs.writeFileSync(file, JSON.stringify({
    feedbackHistory: [{ id: 'writing', promptSnippet: '写制造运营月报',
      candidate: { status: 'pending', dimension: 'writing', rule: '先写背景再说明结论', antiPatterns: [] } }],
    tasteRules: [{ id: 'taste-writing-calibration', enabled: false, updatedAt: 'old', calibration }] }));
  const old = store.getWritingStyleProfile()!;
  assert.equal(old.enabled, false);
  assert.equal(old.result.anchors[0].text, '历史样稿');
  assert.equal(store.getCognitionSnapshot().tasteRules.length, 0);
  assert.throws(() => store.saveWritingStyleProfile(input, null), store.WritingConflict);
  fs.renameSync(file, file + '.bak');
  fs.mkdirSync(file);
  assert.throws(() => store.saveWritingStyleProfile(input, old.revision));
  fs.rmdirSync(file);
  fs.renameSync(file + '.bak', file);
  assert.deepEqual(store.getWritingStyleProfile(), old);
  store.changeWritingStyle(old.revision, null);
  assert.equal(store.getWritingStyleProfile(), null);
  assert.doesNotMatch(store.buildDirectHeader(2000, '写报告，先写背景'), /结论先行/);
});

test('提交即生效，预算、任务和覆盖维度决定实际注入；停用和删除不影响手写规范', () => {
  const initial = store.saveWritingStyleProfile(input, null);
  assert.equal(store.writingForCall('写制造运营月报', 'native')!.trace.writingAnchors, '');
  const saved = store.saveWritingStyleProfile(input, initial.revision, 2);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).writingStyle, saved);
  assert.throws(() => store.saveWritingStyleProfile(input, null), store.WritingConflict);
  assert.throws(() => store.saveWritingStyleProfile(input, saved.revision, 6));
  const query = '写制造运营月报，给出建议';
  const call = store.writingForCall(query, 'native')!;
  assert.ok(call.text.includes(saved.result.anchors[1].text));
  assert.equal(call.trace.writingAnchors, saved.result.anchors[1].id);
  assert.ok(!JSON.stringify(call.trace).includes('套话'));
  for (const query of ['查询库存', '不要写月报，只要数字', '分析附件 report.docx', '写入数据库']) {
    assert.equal(store.writingForCall(query, 'native')!.text, '');
  }
  for (const format of ['Markdown','HTML','DOCX','PPTX']) {
    assert.match(store.writingForCall('生成一份' + format + '文件', 'native')!.text, /写作偏好/);
  }
  assert.equal(store.writingForCall(query, 'chapter', 1)!.text, '');
  for (const stage of ['direct', 'mixed', 'review'] as const) assert.equal(store.writingForCall(query, stage)!.trace.writingAnchors, '');
  store.upsertTasteRule({ dimension: 'writing', rule: '结论先行；金额统一为万元', antiPatterns: ['夸大'] });
  const manual = store.writingForCall(query, 'dag')!;
  assert.doesNotMatch(manual.trace.writingAxes!, /opening/);
  assert.equal(manual.trace.writingAnchors, '');
  const explicit = query + '，先写背景，用列表';
  assert.doesNotMatch(store.writingForCall(explicit, 'native')!.trace.writingAxes!, /layout|opening/);
  const header = store.buildDirectHeader(2000, explicit);
  assert.doesNotMatch(header, /结论先行/);
  assert.match(header, /夸大/);
  assert.match(header, /金额统一为万元/);
  store.reviewTasteCandidate('writing', 'approve', '月报', '核账');
  assert.deepEqual(store.getWritingStyleProfile(), saved);
  const scoped = store.buildCognitivePromptBlocks({ queryText: query });
  for (const text of [scoped.stableHeader, scoped.tasteGateChecklist]) {
    assert.match(text, /先写背景/);
    assert.doesNotMatch(text, /结论先行/);
    assert.match(text, /金额统一为万元/);
  }
  assert.match(store.buildDirectHeader(2000, query + '核账'), /结论先行/);
  assert.doesNotMatch(store.buildDirectHeader(2000, query + '核账'), /先写背景/);
  assert.doesNotMatch(store.buildDirectHeader(2000, query + '，先写结论'), /先写背景/);
  store.changeWritingStyle(saved.revision, false);
  assert.equal(store.writingForCall(query, 'chapter')!.text, '');
  assert.match(store.buildDirectHeader(2000, '周报'), /结论先行/);
  store.changeWritingStyle(store.getWritingStyleProfile()!.revision, null);
  assert.equal(store.writingForCall(query, 'native'), undefined);
});

test('全部 64 种画像可替换保存，交换 A/B 位置不改变方向和样稿', () => {
  let revision: string | null = null;
  for (let mask = 0; mask < 64; mask++) {
    const answers = writingQuestions.map((_, i) => (mask >> i) & 1);
    const original = compileWriting({ ...input, answers });
    const saved: import('../src/shared/writingCalibration.ts').StoredWritingStyle = store.saveWritingStyleProfile(
      { ...input, answers, reversed: input.reversed.map(v => !v) }, revision);
    revision = saved.revision;
    assert.deepEqual(saved.result.profile, original.profile);
    assert.deepEqual(saved.result.anchors.map(a => a.text), original.anchors.map(a => a.text));
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).writingStyle.revision, revision);
  }
});
