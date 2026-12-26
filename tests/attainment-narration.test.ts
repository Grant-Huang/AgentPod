/**
 * 班次达成的会话叙述：模型只复述报告，证据编号和数字由服务端核对，不过就用模板。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  checkNarration,
  narrateReport,
  recallReport,
  rememberReport,
  resetNarrationReportsForTests,
  templateNarration,
} from '../server/attainmentNarration.ts';
import type { AttainmentReport } from '../src/shared/shiftAttainment.ts';
import type { ModelEndpointConfig } from '../src/shared/types.ts';

const A = 'aaaaaaaaaaaaaaaa';
const L = 'bbbbbbbbbbbbbbbb';
const report: AttainmentReport = {
  analysisId: 'shift-attainment', version: 1,
  scope: { line: 'LINE-A', shift: 'SHIFT-0', local_date: '2026-03-08' },
  shiftEnded: true,
  window: { from: '2026-03-08T08:00:00+08:00', to: '2026-03-08T16:00:00+08:00' },
  facts: [
    { key: 'plan_quantity', label: '计划量', value: 100, coverage: 'line', evidence: A },
    { key: 'qualified_quantity', label: '合格量', value: 80, coverage: 'line', evidence: A },
    { key: 'attainment_rate', label: '达成率', value: 0.8, coverage: 'line', evidence: A },
    { key: 'gap_quantity', label: '差额', value: 20, coverage: 'line', evidence: A },
  ],
  clues: [{ kind: 'equipment', subject: 'VMC-01', text: 'VMC-01：故障 40 分钟（整个运行，未按产线过滤）', evidence: L }],
  gaps: ['customer_receipt'],
  notes: ['线索只是同一时间窗内的现象，不是根因；停机分钟不能直接换算成少做的件数。'],
  evidence: [
    { id: A, contract: 'shift_attainment@2', operation: 'op', snapshotTime: '2026-03-08T18:00:00+08:00', truncated: false, pages: 1 },
    { id: L, contract: 'equipment_losses@2', operation: 'op', snapshotTime: '2026-03-08T18:00:00+08:00', truncated: false, pages: 1 },
  ],
};
const endpoint = { provider: 'openai', model: 'test' } as unknown as ModelEndpointConfig;
const fakeModel = (text: string) => (async () => ({ text, toolCalls: [] })) as unknown as Parameters<typeof narrateReport>[2];

describe('班次达成叙述：确定性校验', () => {
  it('引用真实编号、数字都来自报告：通过（达成率的 80% 写法也认）', () => {
    const r = checkNarration(`本班计划 100 件，合格 80 件，达成 80%（证据 ${A}）。同一时间窗内 VMC-01 故障 40 分钟（证据 ${L}）。`, report);
    assert.deepEqual(r, { ok: true, issues: [] });
  });

  it('编造证据编号、自行换算出新数字、不引用证据：都拒绝', () => {
    assert.match(checkNarration(`合格 80 件（证据 cccccccccccccccc）。`, report).issues.join(), /没有的证据/);
    assert.match(checkNarration(`故障导致少做 13 件（证据 ${L}）。`, report).issues.join(), /没有的数字 13/);
    assert.match(checkNarration('合格 80 件。', report).issues.join(), /没有引用/);
  });

  it('模板只复述事实和线索，每行带证据', () => {
    const text = templateNarration(report);
    assert.match(text, /达成率：80%（本线，证据 a{16}）/);
    assert.match(text, /不是根因/);
    assert.equal(checkNarration(text, report).ok, true);
  });
});

describe('班次达成叙述：生成', () => {
  it('模型叙述通过校验时采用，并附加服务端的说明、缺口和证据清单', async () => {
    const r = await narrateReport(report, endpoint, fakeModel(`本班合格 80 件，差额 20 件（证据 ${A}）。`));
    assert.equal(r.by, 'model');
    assert.match(r.markdown, /本班合格 80 件/);
    assert.match(r.markdown, /\*\*说明\*\*（服务端附加）/);
    assert.match(r.markdown, /\*\*缺口\*\*：customer_receipt/);
  });

  it('模型编造数字时丢弃，改用模板，并给出原因', async () => {
    const r = await narrateReport(report, endpoint, fakeModel(`停机让产量少了 25 件（证据 ${L}）。`));
    assert.equal(r.by, 'template');
    assert.doesNotMatch(r.markdown, /25 件/);
    assert.match(r.issues.join(), /没有的数字 25/);
    assert.match(r.markdown, /按报告原样列出/);
  });

  it('模型调用失败或没有模型设置时用模板', async () => {
    const failing = (async () => { throw new Error('超时'); }) as unknown as Parameters<typeof narrateReport>[2];
    assert.equal((await narrateReport(report, endpoint, failing)).by, 'template');
    assert.equal((await narrateReport(report, undefined)).by, 'template');
  });

  it('报告只凭编号取用，最多留 20 份', () => {
    resetNarrationReportsForTests();
    const first = rememberReport(report);
    assert.equal(recallReport(first), report);
    for (let i = 0; i < 20; i += 1) rememberReport(report);
    assert.equal(recallReport(first), undefined);
    assert.equal(recallReport('nope'), undefined);
  });
});
