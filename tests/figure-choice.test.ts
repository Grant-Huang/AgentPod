import { it } from 'node:test';
import assert from 'node:assert/strict';
import { candidateFigures, extraFigure, readRelations, RELATIONS } from '../server/exec/figureChoice.ts';
import { figureRequest } from '../server/exec/chapterFigure.ts';
import { parsePoints, pointsRequest } from '../server/exec/pieceWriter.ts';
import { settleFigure } from '../server/exec/figureReview.ts';

const pieces = { name: '讲座', count: 1, words: 1000, chapters: 2 } as any;

it('大纲每章多标一行关系，不影响章名、问题和要点；不配图时不问', () => {
  const raw = '# 讲座1\n## 停机 | 为什么停\n关系：同时交替、绕过\n- 过热\n- 偏移\n## 复工 | 怎么复工\n关系：没有\n- 先检查\n';
  const { plans, wrong } = parsePoints(raw, [0], pieces);
  assert.deepEqual(wrong, []);
  assert.deepEqual(plans.get(0)!.map((c) => [c.heading, c.relations, c.points]), [['停机', ['同时交替', '绕过'], ['过热', '偏移']], ['复工', [], ['先检查']]]);
  // 本来就是要点的不吞掉
  assert.deepEqual(parsePoints(raw.replace('关系：没有', '- 关系：班长与维修工各管一段'), [0], pieces).plans.get(0)![1].points.length, 2);
  const ask = (visual: boolean) => pointsRequest('资料', [{ title: '甲', question: '问', covers: ['x'], leaves: '' }], pieces, [0], [], false, [], visual);
  assert.match(ask(true), /只标关系，不说画什么图/);
  assert.doesNotMatch(ask(false), /关系：/);
});

it('代码初筛：对照表和关系图始终保留，标过的都在，共 5～6 种；要补的只认候选以外的', () => {
  for (const marked of [[], [['对照']], [['绕过'], ['绕过', '上下分层']], [RELATIONS.map((x) => x.name)]]) {
    const types = candidateFigures(marked);
    assert.ok(types.includes('compare') && types.includes('relation') && types.length >= 5 && types.length <= 6 && new Set(types).size === types.length, types.join());
  }
  assert.deepEqual(candidateFigures([['上下分层'], ['绕过'], ['绕过']]).slice(2, 4), ['bypass', 'layers'], '标得多的在前');
  const types = candidateFigures([]);
  assert.equal(extraFigure('绕过', types), 'bypass');
  assert.equal(extraFigure('对照', types), undefined);
  assert.equal(extraFigure(undefined, types), undefined);
  assert.deepEqual(readRelations('没有'), []);
});

it('画图请求只带候选图型的说明；没有筛选时仍是原来五种', () => {
  const ask = (types?: any) => figureRequest(1, '停机', ['过热会停机。'], '', [], [], '', { quoted: true, types });
  const lines = (s: string) => [...s.matchAll(/^- (\w+)：/gm)].map((m) => m[1]);
  assert.deepEqual(lines(ask(['compare', 'relation', 'parallel', 'bypass', 'tree'])), ['compare', 'relation', 'parallel', 'bypass', 'tree']);
  assert.deepEqual(lines(ask()), ['timeline', 'compare', 'checks', 'cycle', 'relation']);
  assert.match(ask(['compare', 'relation', 'parallel']), /"need"/);
  assert.match(ask(['compare', 'relation', 'parallel']), /用 compare；[^。]*用 relation；几件事同时或交替进行，用 parallel。/);
  assert.doesNotMatch(ask(), /"need"/);
});

it('新图型要给出正文写明这种结构的原句，文字仍按原有规则核对', () => {
  const body = ['巡检时，操作工一边听声音，一边记录温度，两件事同时进行。', '轴承可能过热。'];
  const raw = { type: 'parallel', title: '巡检时两件事同时做', subtitle: '', lanes: [{ title: '听声音', bars: [{ from: 1, to: 2, text: '听声音' }] }, { title: '记录温度', bars: [{ from: 1, to: 2, text: '记录温度' }] }] };
  const go = (back: string, more = {}) => settleFigure({ after: 1, raw: { ...raw, ...more } }, { verdict: 'ok', problems: [], links: [], back }, body, '');
  assert.ok(go('操作工一边听声音，一边记录温度，两件事同时进行').figure);
  assert.match(go('').why, /并行时间图没有给出/);
  assert.match(go('先听声音，然后再去记录温度').why, /没有给出/);
  assert.match(go(body[0], { title: '巡检时三件事同时做' }).why + go(body[0], { title: '巡检分 47 步' }).why, /47/);
});
