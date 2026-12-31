import assert from 'node:assert/strict';
import { it } from 'node:test';
import { loadRules } from '../server/exec/citations.ts';

it('瓶颈判断方法：只在问到瓶颈、负荷、产能或利用率时附上，只说方向不设阈值', () => {
  for (const x of ['哪个工作中心最像瓶颈', '各车间负荷高低', '设备利用情况怎样', '产能够不够', '哪道工序卡住了交付']) assert.match(loadRules(x, '可用率'), /越高说明越忙/, x);
  for (const x of ['终检合格率怎么样', '列出待处置工单']) assert.equal(loadRules(x, '可用率'), '', x);
  for (const m of ['可用率', '排队件数']) assert.doesNotMatch(loadRules('瓶颈', m), /\d/);
});

it('判断依据按资料选一种：有排队、或产能和需求都有时看供需，否则看忙闲', () => {
  for (const m of ['当前排队件数', '日产能、日需求', 'daily_capacity daily_demand']) assert.match(loadRules('瓶颈', m), /产能低于需求/, m);
  for (const m of ['可用率', '只有产能']) assert.doesNotMatch(loadRules('瓶颈', m), /产能低于需求/, m);
});
