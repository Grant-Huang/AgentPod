/**
 * 桌面顶部证据展示（src/shared/desktopEvidenceView.ts）：
 * 证据条相同内容合并、单来源不重复来源名、多来源才注明；成熟度标签只在非"已验证"时出现，
 * 缺失/不认识的值按"未验证"处理，说明里列出具体操作与处理建议，不把原始英文值当作标签。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describeMaturity, groupEvidenceLines, normalizeMaturity } from '../src/shared/desktopEvidenceView.ts';

const E = '站点=SITE-A（绑定限制） · 时间窗未声明 · 仅限本次返回，不代表全厂';

describe('groupEvidenceLines', () => {
  it('没有读取时为空', () => {
    assert.deepEqual(groupEvidenceLines([]), []);
  });

  it('同一来源、相同证据的三个操作合并成一行，且不重复来源名（顶栏已显示）', () => {
    const lines = groupEvidenceLines([
      { bindingId: 'cohort', source: 'MOM-MCP', evidence: E },
      { bindingId: 'queue', source: 'MOM-MCP', evidence: E },
      { bindingId: 'overview', source: 'MOM-MCP', evidence: E },
    ]);
    assert.deepEqual(lines, [`cohort、queue、overview：${E}`]);
    assert.ok(!lines[0].includes('MOM-MCP'));
  });

  it('证据不同的操作分行；顺序按首次出现', () => {
    const lines = groupEvidenceLines([
      { bindingId: 'a', source: 'S', evidence: '范围未声明' },
      { bindingId: 'b', source: 'S', evidence: '结果已截断' },
      { bindingId: 'c', source: 'S', evidence: '范围未声明' },
    ]);
    assert.deepEqual(lines, ['a、c：范围未声明', 'b：结果已截断']);
  });

  it('多个来源时行首注明来源，相同证据也不跨来源合并', () => {
    const lines = groupEvidenceLines([
      { bindingId: 'a', source: 'MES-1', evidence: E },
      { bindingId: 'b', source: 'MES-2', evidence: E },
    ]);
    assert.deepEqual(lines, [`MES-1 · a：${E}`, `MES-2 · b：${E}`]);
  });

  it('同一操作重复出现不重复列出', () => {
    const lines = groupEvidenceLines([
      { bindingId: 'a', source: 'S', evidence: E },
      { bindingId: 'a', source: 'S', evidence: E },
    ]);
    assert.deepEqual(lines, [`a：${E}`]);
  });
});

describe('normalizeMaturity', () => {
  it('只认 verified / prototype；缺失与不认识的值一律是 unknown，绝不猜成已验证', () => {
    assert.equal(normalizeMaturity('verified'), 'verified');
    assert.equal(normalizeMaturity('prototype'), 'prototype');
    for (const v of ['unknown', undefined, null, '', 'VERIFIED', 'ok', 1, {}]) assert.equal(normalizeMaturity(v), 'unknown');
  });
});

describe('describeMaturity', () => {
  it('没有读取、或全部已验证：不显示标签', () => {
    assert.equal(describeMaturity(undefined), null);
    assert.equal(describeMaturity({}), null);
    assert.equal(describeMaturity({ a: 'verified', b: 'verified' }), null);
  });

  it('有未验证：标签是"数据未验证"，不露原始英文值；说明列出操作、原因与处理建议', () => {
    const v = describeMaturity({ cohort: 'unknown', overview: 'verified' })!;
    assert.equal(v.label, '数据未验证');
    assert.ok(!v.label.includes('unknown'));
    assert.equal(v.level, 'unknown');
    assert.match(v.detail, /未验证：cohort/);
    assert.ok(!/overview/.test(v.detail));
    assert.match(v.detail, /来源没有声明这些读取已经过验证/);
    assert.match(v.detail, /不要当作已确认的事实/);
  });

  it('只有原型：标签"原型数据"，档位较轻', () => {
    const v = describeMaturity({ a: 'prototype' })!;
    assert.equal(v.label, '原型数据');
    assert.equal(v.level, 'prototype');
  });

  it('未验证与原型并存：取最差的一档，说明里分别列出', () => {
    const v = describeMaturity({ a: 'prototype', b: 'unknown', c: 'weird' })!;
    assert.equal(v.level, 'unknown');
    assert.match(v.detail, /未验证：b、c/);
    assert.match(v.detail, /原型：a/);
  });
});
