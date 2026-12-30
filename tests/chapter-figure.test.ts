/** 章节配图的代码把关：行列对调、连线太乱、重画正文的表、编出来的内容、核对结论的分级。只测判断，不涉及画图质量 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { figureCheckRequest, parseFigureCheck } from '../server/exec/acceptance.ts';
import { figureRequest, figureSvg, parseChapterFigures, stepsHtml, unfamiliar } from '../server/exec/chapterFigure.ts';
import { parseFigureSpec } from '../src/shared/figureLayout.ts';

const table = (columns: string[], rows: [string, string[]][]) => ({ type: 'compare', title: '图名', columns, rows: rows.map(([title, cells]) => ({ title, cells })) });
const place = (diagram: unknown, paragraphs: string[]) => parseChapterFigures({ figures: [{ after: 1, diagram }] }, paragraphs, '');

it('比较对象有 5 个时行列对调，内容一字不改；格数不齐的仍报错', () => {
  const names = ['甲泵', '乙泵', '丙泵', '丁泵', '戊泵'];
  const spec: any = parseFigureSpec(table(names, [['特点', ['一', '二', '三', '四', '五']], ['前提', ['六', '七', '八', '九', '十']]]));
  assert.deepEqual(spec.columns, ['特点', '前提']);
  assert.deepEqual(spec.rows[4], { title: '戊泵', cells: ['五', '十'] });
  assert.ok(figureSvg(spec, 'x-').includes('戊泵'));
  assert.throws(() => parseFigureSpec(table(names, [['特点', ['一']], ['前提', ['六', '七', '八', '九', '十']]])), /columns/);
});

it('一个起点分到五项再汇到一处的关系图退回，请改用对照表；三项的照常', () => {
  const fan = (n: number) => {
    const mid = Array.from({ length: n }, (_, i) => ({ id: 'm' + i, title: '方向' + '甲乙丙丁戊'[i], detail: '' }));
    return { type: 'relation', title: '几个方向', zones: [{ id: 'a', title: '起点', nodes: [{ id: 's', title: '线性表达' }] }, { id: 'b', title: '方向', nodes: mid }, { id: 'c', title: '终点', nodes: [{ id: 'e', title: '形成思想' }] }],
      edges: mid.flatMap((m) => [{ from: 's', to: m.id }, { from: m.id, to: 'e' }]) };
  };
  const text = ['线性表达有方向甲、方向乙、方向丙、方向丁、方向戊，最后形成思想。'];
  assert.throws(() => place(fan(5), text), /改用 compare/);
  assert.equal(place(fan(3), text).length, 1);
});

it('正文已有的表不再画一遍；换了内容的对照照常', () => {
  const text = ['| 部件 | 处理 |\n|---|---|\n| 密封圈 | 更换 |\n| 轴承 | 检查 |\n| 散热片 | 清灰 |', '定期保养先看油位再看温度，临时保养先停机再查声音。'];
  assert.throws(() => place(table(['部件', '处理'], [['密封圈', ['密封圈', '更换']], ['轴承', ['轴承', '检查']], ['散热片', ['散热片', '清灰']]]), text), /已经有这张表/);
  assert.equal(place(table(['定期保养', '临时保养'], [['先做', ['先看油位', '先停机']], ['再做', ['再看温度', '再查声音']]]), text).length, 1);
});

it('正文只说应当不同，图里逐格编出来的退回；个别找不到的交给核对', () => {
  const text = ['面对不同听众，信息的选择、组织结构、术语和呈现方式都应当不同。'];
  const made = table(['工程师', '管理者'], [['信息选择', ['接口性能指标', '成本收益周期']], ['术语', ['保留缩写代码', '换成日常比喻']], ['呈现方式', ['架构图加日志', '一页结论摘要']]]);
  assert.throws(() => place(made, text), /正文里找不到/);
  const spec = parseFigureSpec(made);
  const ask = figureCheckRequest([spec], text, '', { note: '不写各类听众关注什么', strange: unfamiliar(spec, text[0]) });
  assert.match(ask, /接口性能指标/);
  assert.match(ask, /不写各类听众关注什么/);
  assert.match(figureRequest(7, '听众', text, '', [], [], '', { note: '不写各类听众关注什么', most: 1 }), /必须照做：不写各类听众关注什么[^]*/);
});

it('核对说正文没有写、或把“理论上”画成确定的，标成 minor 也按不合格算；措辞出入仍可用', () => {
  const check = (type: string, text: string) => parseFigureCheck({ problems: [{ type, text }] });
  assert.ok(check('invented', '图里多了例子').wrong);
  assert.ok(check('minor', '图里写工程师看接口，正文没有提到').wrong);
  assert.ok(check('minor', '正文是理论上可行，图里写成确定可行').wrong);
  assert.ok(check('minor', '图名用词正文没有写').minor);
  assert.ok(check('minor', '「先听完」缩写成「听完」').minor);
});

it('步骤图的说明文字再长也能净化通过，框里的字不截', () => {
  const items = Array.from({ length: 9 }, (_, i) => '第' + '一二三四五六七八九'[i] + '项' + '说明文字很长'.repeat(14));
  const html = stepsHtml(items, '1', true);
  assert.ok(/aria-label="([^"]*)"/.exec(html)![1].length <= 201);
  assert.ok(html.includes('第九项'));
});
