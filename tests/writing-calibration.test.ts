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

test('提交立即落盘并进入提示，停用后恢复，重新校准替换旧版本且不影响手写规则', () => {
  const manual = store.upsertTasteRule({ dimension: 'writing', rule: '保留人工设置' });
  const rule = store.saveWritingCalibration(input);
  const blocks = store.buildCognitivePromptBlocks({ queryText: '撰写建议' });
  assert.ok(blocks.stableHeader.includes(rule.calibration!.style_guide));
  assert.ok(blocks.tasteGateChecklist.includes('句式，含标点'));
  assert.ok(store.buildDirectHeader(600).includes(rule.rule));
  assert.ok(!blocks.stableHeader.includes('结论先行、依据随后'));
  assert.ok(!blocks.stableHeader.includes('扫码收货'));
  const prompt = store.writingHeader(blocks);
  assert.ok(prompt.startsWith(blocks.stableHeader));
  writingQuestions.forEach((q, i) => {
    assert.ok(prompt.includes(q.options[input.answers[i]].sample));
    assert.ok(!prompt.includes(q.options[1 - input.answers[i]].sample));
  });
  assert.ok(!blocks.tasteGateChecklist.includes('扫码收货'));
  assert.ok(!store.buildDirectHeader(600).includes('扫码收货'));
  store.toggleOrUpdateTasteRule(rule.id, { enabled: false });
  assert.ok(!store.buildDirectHeader(600).includes(rule.rule));
  const disabled = store.buildCognitivePromptBlocks({ queryText: '撰写建议' });
  assert.equal(store.writingHeader(disabled), disabled.stableHeader);
  assert.ok(store.buildDirectHeader(600).includes('结论先行、依据随后'));
  const next = store.saveWritingCalibration({
    ...input,
    answers: [0, 0, 1, 1, 1, 0],
    words: [],
    patterns: [],
  });
  assert.equal(next.id, rule.id);
  assert.ok(next.enabled);
  assert.deepEqual(next.antiPatterns, []);
  const file = path.join(dir, '.agentpod_cognition.json');
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(
    disk.tasteRules.filter((r: typeof rule) => r.calibration),
    [next],
  );
  assert.ok(disk.tasteRules.some((r: typeof rule) => r.id === manual.id));
  assert.throws(() => store.saveWritingCalibration({ ...input, answers: [0] }));
  fs.mkdirSync(file + '.tmp');
  assert.throws(() => store.saveWritingCalibration(input));
  assert.equal(store.getCognitionSnapshot().tasteRules[0].rule, next.rule);
});
