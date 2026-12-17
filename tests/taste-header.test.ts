/**
 * 稳定提示头里 taste 规范的选择（#180 回报的「规则表膨胀」的实际后果）：
 * 新规则插在列表最前，以前「取前 8 条」会让最老的内置规范被自动蒸馏的变体挤出头部，
 * 与蒸馏出来的规则是否重复无关。这里验证：
 *  - 总数不超过 8：全部入头，输出与以前一致；
 *  - 超过 8：手写 / 内置规范优先，同一维度先只占 3 条，其他维度的规范不被挤掉；
 *  - 入选的规范保持原有相对顺序，头部文本稳定。
 * 认知存储文件写在临时目录，不污染仓库。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { TasteDimension, TasteRule } from '../src/shared/types.ts';

// cognition.ts 在模块加载时按 cwd 固定存储文件位置，所以必须先切到临时目录再动态导入
const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taste-header-'));
process.chdir(dir);
const cognition = await import('../server/cognition.ts');

after(() => {
  process.chdir(origCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

const rule = (id: string, dimension: TasteDimension, source: TasteRule['source'], weight = 4): TasteRule => ({
  id, dimension, rule: `规范 ${id}`, antiPatterns: [], source, weight, enabled: true, updatedAt: '2026-01-01T00:00:00.000Z',
});
const ids = (rs: TasteRule[]) => rs.map((r) => r.id);

describe('selectHeaderTasteRules（纯函数）', () => {
  it('总数不超过上限：原样返回，一条不筛', () => {
    const rs = [rule('a', 'writing', 'ab_compare'), rule('b', 'writing', 'ab_compare'), rule('c', 'charts', 'built_in')];
    assert.deepEqual(ids(cognition.selectHeaderTasteRules(rs)), ['a', 'b', 'c']);
  });

  it('超过上限：一个维度的变体再多，也挤不掉其他维度', () => {
    // 列表顺序 = 新的在前：10 条 writing 蒸馏 + 其余维度各 1 条
    const rs = [
      ...Array.from({ length: 10 }, (_, i) => rule(`w${i}`, 'writing', 'ab_compare')),
      rule('charts-1', 'charts', 'ab_compare'),
      rule('slides-1', 'slides', 'ab_compare'),
    ];
    const out = ids(cognition.selectHeaderTasteRules(rs));
    assert.equal(out.length, 8);
    assert.ok(out.includes('charts-1') && out.includes('slides-1'), '其他维度必须入头');
    assert.ok(out.includes('w0') && out.includes('w1') && out.includes('w2'), '新的 writing 规范仍优先');
  });

  it('超过上限：手写 / 内置优先于自动蒸馏；同级按权重，权重相同新的在前', () => {
    const rs = [
      rule('d-new', 'writing', 'ab_compare', 5),
      rule('d-mid', 'writing', 'ab_compare', 5),
      rule('d-old', 'writing', 'ab_compare', 5),
      rule('m-1', 'writing', 'manual', 4),
      rule('b-1', 'writing', 'built_in', 4),
      rule('b-2', 'writing', 'built_in', 5),
      // 以下维度各 1 条，凑够 > 8 条
      rule('c1', 'charts', 'built_in'), rule('h1', 'html_ui', 'built_in'), rule('s1', 'slides', 'built_in'),
    ];
    const out = ids(cognition.selectHeaderTasteRules(rs, 6, 2));
    // 队伍：手写 / 内置在前，按权重 b-2(5)、m-1(4)、b-1(4)、c1、h1、s1；自动蒸馏的排在它们之后（即使权重也是 5）。
    // 先取、writing 先只占 2 条：b-2、m-1，跳过 b-1；charts / html_ui / slides 各 1 条；此时已 5 条，
    // 自动蒸馏的 writing 同样被维度上限挡住。名额还剩 1，补回被跳过的 b-1。最终按原列表顺序输出。
    assert.deepEqual(out, ['m-1', 'b-1', 'b-2', 'c1', 'h1', 's1']);
    assert.ok(!out.some((x) => x.startsWith('d-')), '自动蒸馏的让位给手写 / 内置，哪怕权重更高');
  });

  it('入选的规范保持原列表里的相对顺序', () => {
    const rs = Array.from({ length: 12 }, (_, i) => rule(`r${i}`, (['writing', 'charts', 'html_ui', 'slides'] as const)[i % 4], 'ab_compare'));
    const out = cognition.selectHeaderTasteRules(rs);
    const positions = out.map((r) => rs.indexOf(r));
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
  });
});

describe('稳定提示头（用真实的认知存储）', () => {
  const header = () => cognition.buildCognitivePromptBlocks({ queryText: '周报' }).stableHeader;
  const tasteLines = () => header().split('\n').filter((l) => l.startsWith('- ['));

  it('初始 4 条内置规范全部入头', () => {
    assert.equal(tasteLines().length, 4);
  });

  it('1 条手写 + 4 条内置 + 5 条互不相同的蒸馏规则：4 条内置一条都不被挤出（以前第 4、5 条蒸馏规则会挤掉 slides / html_ui）', () => {
    cognition.upsertTasteRule({ dimension: 'writing', rule: '用户手写规则：结论先行并标注数据来源', source: 'manual', weight: 5 });
    for (const t of ['技术设计描述必须显式拆解架构组件', '决议类沟通必须输出动作量化指标截止节点负责人', '商务沟通必须三要素闭环明确量化结果', '洞察输出必须三步闭环先报量化数据', '产线总结必须量化产出效率与瓶颈']) {
      cognition.upsertTasteRule({ dimension: 'writing', rule: t, source: 'ab_compare', weight: 4 });
    }
    const lines = tasteLines();
    assert.equal(lines.length, 8, '头部最多 8 条');
    for (const b of cognition.DEFAULT_TASTE_RULES) {
      assert.ok(lines.some((l) => l.includes(b.rule.slice(0, 12))), `内置规范「${b.id}」应仍在头部`);
    }
    assert.ok(lines.some((l) => l.includes('用户手写规则')), '手写规则应在头部');
    // 名额让给了较新的蒸馏规则：最老的两条蒸馏规则让位
    assert.ok(!lines.some((l) => l.includes('技术设计描述')) && !lines.some((l) => l.includes('决议类沟通')));
    assert.ok(lines.some((l) => l.includes('产线总结')));
  });

  it('快照的 headerTasteRuleIds 与头部实际带的规范逐条对应（设置页标「未进提示头」、部署验收都靠它）', () => {
    const snap = cognition.getCognitionSnapshot();
    const byId = new Map(snap.tasteRules.map((r) => [r.id, r]));
    const ids = snap.headerTasteRuleIds;
    assert.equal(ids.length, 8);
    // 逐条对应：顺序与头部一致，每个 id 的规范文本就是头部那一行
    const lines = tasteLines();
    ids.forEach((id, i) => assert.ok(lines[i].includes(byId.get(id)!.rule), `第 ${i + 1} 条应是 ${id}`));
    // 没进头部的恰好是最老的两条蒸馏规则
    const out = snap.tasteRules.filter((r) => r.enabled && !ids.includes(r.id)).map((r) => r.rule);
    assert.equal(out.length, 2);
    assert.ok(out.some((t) => t.includes('技术设计描述')) && out.some((t) => t.includes('决议类沟通')));
  });

  it('停用的规范不会出现在 headerTasteRuleIds 里，名额由下一条补上', () => {
    const before = cognition.getCognitionSnapshot();
    const builtIn = before.tasteRules.find((r) => r.source === 'built_in')!;
    cognition.toggleOrUpdateTasteRule(builtIn.id, { enabled: false });
    const after = cognition.getCognitionSnapshot();
    assert.ok(!after.headerTasteRuleIds.includes(builtIn.id), '停用的不进头部');
    assert.equal(after.headerTasteRuleIds.length, 8, '仍满 8 条：停用腾出的名额由下一条已生效规范补上');
    assert.equal(tasteLines().length, 8, '头部文本也只有 8 条');
  });
});
