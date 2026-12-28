import assert from 'node:assert/strict';
import { it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { auditEvidence, focusPassages } from '../server/harness/documentEvidence.ts';
import { ReadingCoverage } from '../src/components/ReadingCoverage.tsx';
import { reduceMessageWithStreamEvent } from '../src/shared/chatStreamReducer.ts';
import type { ChatMessage, ReadingCell } from '../src/shared/types.ts';

const parts = ['# 原始计划\n合同金额为100万元。', '# 交付约束\n合同金额改为120万元。', '# 费用说明\n合同金额为80万元。FDE 案例'].map((text, i) => ({
  id: i + 1, docIndex: i === 2 ? 1 : 0, file: '同名.txt', start: 0, text, headings: [],
}));

it('跨章节与跨附件数值冲突保留双方出处，成稿未覆盖主题和无依据数值单独提示', () => {
  const checks = auditEvidence(parts, '原始计划。合同金额为90万元。').join('\n');
  assert.match(checks, /资料1 #1.*100万元.*资料1 #2.*120万元.*资料2 #3.*80万元/);
  assert.match(checks, /未找到此值.*90万元/);
  assert.match(checks, /未逐字提及.*交付约束.*费用说明/);
  assert.doesNotMatch(checks, /未逐字提及.*原始计划/);
  assert.deepEqual(auditEvidence(parts.slice(0, 1), '原始计划。合同金额为100万元。'), []);
  assert.equal(focusPassages(parts, '分析 FDE').get(3)?.text, parts[2].text);
});

it('阅读事件经聊天归并后显示热力图、缺口、来源和引文，更新不重复累计', () => {
  const cells: ReadingCell[] = parts.map(p => ({ id: p.id, file: p.file, title: p.text.split('\n')[0], range: '行 1–2', state: 'pending' }));
  let msg: ChatMessage = { id: 'm', role: 'assistant', createdAt: '', content: '' };
  msg = reduceMessageWithStreamEvent(msg, { type: 'reading_progress', cells });
  for (const [index, state] of [[0, 'reused'], [1, 'checked'], [1, 'focused'], [2, 'failed']] as const) {
    msg = reduceMessageWithStreamEvent(msg, { type: 'reading_progress', update: { ...cells[index], state, quote: index === 1 ? '金额改为120万元<script>' : undefined } });
  }
  const render = () => renderToStaticMarkup(React.createElement(ReadingCoverage, { progress: msg.readingProgress! }));
  assert.match(render(), /2\/3 段 · 66%/);
  assert.match(render(), /覆盖热力图/);
  assert.match(render(), /费用说明.*未通过/);
  msg = reduceMessageWithStreamEvent(msg, { type: 'reading_progress', update: { ...cells[2], state: 'checked' }, checks: ['数值差异'] });
  assert.match(render(), /100%/);
  assert.match(render(), /金额改为120万元&lt;script&gt;/);
  assert.match(render(), /数值差异/);
});

it('跨段连续章节按已核对段数展示，各章可独立定位', () => {
  const cells: ReadingCell[] = parts.map((p, i) => ({
    id: p.id, file: '研究.md', title: '章节', range: '行 1–2',
    headings: i < 2 ? ['# 长章节'] : ['# 末章'], state: i === 0 ? 'checked' : 'pending',
  }));
  const markup = renderToStaticMarkup(React.createElement(ReadingCoverage, { progress: { cells } }));
  assert.match(markup, /长章节.*1\/2 段.*末章.*0\/1 段/);
});

it('最终待办与另一份材料的已签字状态冲突时给出原句和位置', () => {
  const docs = [{ ...parts[0], text: '需要现场人员签字。' }, { ...parts[2], text: '现场人员已经签字。' }];
  assert.match(auditEvidence(docs, '待办：现场人员签字。').join(''), /复查待办.*资料2 #3.*现场人员已经签字/);
  assert.deepEqual(auditEvidence(docs, '待办：提交发票。'), []);
});
