/**
 * 真实 PDF 会议转写暴露的三个问题的回归测试：
 *  1. PDF 里的康熙部首字形（⾔⼈⾃…）与常用汉字字符码不同，导致"发言人"识别、词典匹配、引文核对全部失效；
 *  2. "发言人 1 00:00:12"（匿名说话人带空格和数字）没被识别为说话人标题行；
 *  3. 上传解析为 PDF 加的"### 第 N 页"标题会把跨页的发言劈成两段。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCjkRadicals } from '../server/docParser.ts';
import { parseTranscript } from '../server/meeting/transcript.ts';
import { preprocessTranscript, stripPageHeadings } from '../server/meeting/preprocess.ts';
import { resolveOwner } from '../server/meeting/merge.ts';

// 用转义写部首字形，避免编辑器/复制把它们悄悄"修正"成常用字而让测试失去意义
const RAD_YAN = '⾔'; // ⾔
const RAD_REN = '⼈'; // ⼈
const RAD_ZI = '⾃'; // ⾃

test('部首字形被换回常用汉字，全角标点保持不变', () => {
  const src = `发${RAD_YAN}${RAD_REN}，${RAD_ZI}动：排产（计划）`;
  assert.notEqual(src, '发言人，自动：排产（计划）', '前提：输入确实含部首字形');
  assert.equal(normalizeCjkRadicals(src), '发言人，自动：排产（计划）');
  assert.equal(normalizeCjkRadicals('ABC 123 全角，：（）'), 'ABC 123 全角，：（）');
});

const SAMPLE = [
  `### 第 1 页`,
  `发言人 1 00:00:00`,
  `我们先看一下缺料预警这块。`,
  `发言人 2 00:00:12`,
  `现状是计划专员手工查在途，再去找采购。`,
  `发言人 1 00:00:30`,
  `这一句话会跨页，`,
  ``,
  `### 第 2 页`,
  `接着在第二页说完。`,
  `发言人 3 00:00:45`,
  `我来跟进数据质量的问题。`,
].join('\n');

test('"发言人 N HH:MM:SS" 被识别为说话人标题，名字统一成"发言人N"', () => {
  const parsed = parseTranscript(stripPageHeadings(SAMPLE));
  assert.equal(parsed.kind, 'structured');
  assert.deepEqual([...parsed.speakers].sort(), ['发言人1', '发言人2', '发言人3']);
  assert.equal(parsed.hasTimestamps, true);
  assert.equal(parsed.turns.length, 4);
});

test('页标题被剥掉后，跨页的发言仍是同一个发言', () => {
  const stripped = stripPageHeadings(SAMPLE);
  assert.ok(!/第 \d+ 页/.test(stripped));
  const parsed = parseTranscript(stripped);
  const crossing = parsed.turns.find((t) => t.text.includes('这一句话会跨页'))!;
  assert.match(crossing.text, /接着在第二页说完/, '页标题不能把一个发言劈成两段');
  // 只认精确形式：正文里别的"###"不被误删
  assert.equal(stripPageHeadings('### 结论\n正文'), '### 结论\n正文');
});

test('端到端：带页标题和部首字形的 PDF 文本经预处理后清单正确', () => {
  const radText = SAMPLE.replace(/发言人/g, `发${RAD_YAN}${RAD_REN}`);
  // 解析阶段（docParser）已归一化，这里模拟其输出再进预处理
  const r = preprocessTranscript({ text: normalizeCjkRadicals(radText), glossaryEntries: [] });
  assert.equal(r.manifest.structure.kind, 'structured');
  assert.deepEqual([...r.manifest.structure.speakers].sort(), ['发言人1', '发言人2', '发言人3']);
  assert.equal(r.manifest.warnings.some((w) => /没有识别出说话人/.test(w)), false);
});

test('不做归一化时原样的部首字形确实识别不出说话人（证明修复有意义）', () => {
  const radText = SAMPLE.replace(/发言人/g, `发${RAD_YAN}${RAD_REN}`);
  const r = preprocessTranscript({ text: radText, glossaryEntries: [] });
  assert.equal(r.manifest.structure.kind, 'paragraphs', '没归一化时"发⾔⼈"不匹配"发言人"，整份退化成无结构段落');
});

test('匿名说话人必须精确匹配负责人，"发言人1"不能误中"发言人12"', () => {
  const speakers = ['发言人12'];
  assert.equal(resolveOwner('发言人1', '我来跟进', speakers).assigned, false);
  assert.equal(resolveOwner('发言人12', '我来跟进', speakers).assigned, true);
  // 具名说话人的原有宽松匹配不受影响
  assert.equal(resolveOwner('张总', '好', ['张总']).assigned, true);
});
