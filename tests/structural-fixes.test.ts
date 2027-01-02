import { it } from 'node:test';
import assert from 'node:assert/strict';
import { settleFigure } from '../server/exec/figureReview.ts';
import { applyFinalCheck, checkHints, parseFinalCheck, parseFresh } from '../server/exec/finalCheck.ts';
import { ARRANGE } from '../server/exec/polish.ts';
import { candidateFigures, markedNote } from '../server/exec/figureChoice.ts';
import { figureRequest } from '../server/exec/chapterFigure.ts';

const section = (...paragraphs: string[]) => ({ paragraphs, takeaway: '' });
const doc = (fullText: string) => ({ id: 'd', fileName: 'a.md', fullText }) as any;

const body = ['模块 A 依赖模块 B。B 依赖 C，C 又依赖 A，改一处就要全部重测。'];
const graph = (title: string, edges: any[], subtitle = '') => ({ type: 'relation', title, subtitle, zones: [{ id: 'z', title: '', nodes: ['A', 'B', 'C'].map((x) => ({ id: x, title: '模块 ' + x })) }], edges: edges.map((e) => ({ label: '', kind: 'main', ...e })) });
const links = [{ from: 'A', to: 'B', source: '模块 A 依赖模块 B', means: 'A 依赖 B' }, { from: 'B', to: 'C', source: 'B 依赖 C', means: 'B 依赖 C' }, { from: 'C', to: 'A', source: 'C 又依赖 A', means: 'C 依赖 A' }];
const settle = (raw: any, own: any[]) => settleFigure({ after: 1, raw }, { verdict: 'ok', problems: [], links: own, back: '' }, body, '');

it('短原句与正文逐字相同就算依据；太短的、对不上的不算', () => {
  assert.equal((settle(graph('三个模块形成循环依赖', links), links).figure!.spec as any).edges.length, 3);
  const weak = links.map((x, i) => (i === 2 ? { ...x, source: '依赖' } : x));
  assert.match(settle(graph('模块之间的依赖', weak), weak).notes.join(), /正文里没有/);
});

it('去掉连线后图名对不上的整张不放，副标题对不上的只去掉副标题', () => {
  const two = links.slice(0, 2);
  assert.match(settle(graph('三个模块形成循环依赖', links), two).why, /没有回到原处/);
  assert.match(settle(graph('C 又依赖 A，改动难收场', links), two).why, /已经去掉/);
  assert.ok(settle(graph('模块之间的依赖', links), two).figure);
  assert.ok(settle(graph('怎样避免循环依赖', links), two).figure, '说的是避免，不要求图里有一圈');
  const sub = settle(graph('模块之间的依赖', links, '三者互相依赖'), two);
  assert.equal(sub.figure!.spec.subtitle, '');
});

const fix = (place: string, type: string, bad: string, text: string, quote = '') => '【核对】第 1 章｜论断｜原句\n【改写】第 1 章｜' + place + '｜' + type + (quote ? '\n原文：' + quote : '') + '\n问题：有问题\n问题句：' + bad + '\n依据：无\n新稿：\n' + text + '\n【完】';
const apply = (raw: string, s: any[], source = '资料') => applyFinalCheck(parseFinalCheck(raw, s, [0]).fixes, s, [doc(source)], '写报告', () => '', '讲座');

it('段号和问题句不在同一段时以问题句为准；新稿是照别段写的就留空重写，不改没问题的段', () => {
  const s = () => [section('第一段讲停机的原因，轴承过热最常见。', '第二段讲复工的条件。这个安排是稿子下半段要说的事。')];
  const raw = fix('第 1 段', 'voice', '这个安排是稿子下半段要说的事。', '第一段讲停机原因，轴承过热是最常见的一种。', '第一段讲停机的原因');
  const [x] = parseFinalCheck(raw, s(), [0]).fixes;
  assert.deepEqual([x.from, x.text], [2, '']);
  const own = s();
  assert.match(apply(raw, own).rejected[0].reason, /没有给出/);
  assert.deepEqual(own, s());
  const right = parseFinalCheck(fix('第 1 段', 'voice', '这个安排是稿子下半段要说的事。', '第二段讲复工的条件，要逐项检查。'), s(), [0]).fixes[0];
  assert.deepEqual([right.from, right.text], [2, '第二段讲复工的条件，要逐项检查。'], '新稿本来就是写这一段的，照用');
  const same = parseFinalCheck(fix('第 1 段', 'voice', '第一段讲停机的原因，轴承过热最常见。', '第一段改写后的新稿。'), s(), [0]).fixes[0];
  assert.equal(same.from, 1);
});

it('问题句原样还在的不算改好', () => {
  const s = () => [section('轴承过热会停机，这一条先放着不管它。润滑不足是主要原因。')];
  const text = '轴承过热会停机，这一条先放着不管它。润滑不足是最主要的原因。';
  assert.match(apply(fix('第 1 段', 'voice', '轴承过热会停机，这一条先放着不管它。', text), s()).rejected[0].reason, /原样还在/);
  assert.equal(apply(fix('第 1 段', 'language', '轴承过热会停机，这一条先放着不管它。', text), s()).done.length, 1, '语病可能是前后接不上，只看口吻和事实');
});

it('后文还在说这张表时不许把表改成文字；没人提到的可以', () => {
  const table = '| 停机 | 处理 |\n| --- | --- |\n| 过热 | 加油 |\n| 偏移 | 调正 |';
  const text = '过热时加油，偏移时调正，两种处理办法都很直接，班组当场就能做完。';
  const go = (...after: string[]) => apply(fix('第 1 段', 'repeat', '整段', text), [section(table, ...after)]);
  assert.match(go('中间一段。', '表中前两行都由班组处理。').rejected[0].reason, /这张表不能去掉/);
  assert.match(go('这张表里藏着分工。').rejected[0].reason, /这张表不能去掉/);
  assert.equal(go('班组处理不了的再报修。代表中有人负责联系。').done.length, 1);
  assert.equal(go('| 别的 | 表 |\n| --- | --- |\n| 甲 | 乙 |', '这张表里只有甲。').done.length, 1, '说的是后面那张');
  const hints = checkHints([section('这张表里藏着分工。')], [0], '讲座', [], false, [{ heading: '停机', points: [], must: [] }]);
  assert.ok(hints.some((x) => /本章没有表格/.test(x)));
});

it('谈稿子的几种说法认得出；讲内容的不误认', () => {
  for (const x of ['这是本文下半部分的主题', '先给本章一个定位', '贯穿全篇的概念', '把全篇的线索收拢', '本文走过了一条完整的路径', '回顾前面的讨论']) assert.ok(ARRANGE.test(x), x);
  for (const x of ['设备的下半部分容易积油', '给产品一个定位', '贯穿全线的传送带', '回顾停机记录', '本文判断，润滑是主因']) assert.ok(!ARRANGE.test(x), x);
});

it('新句核对：行首多抄了编号或句子也认', () => {
  const source = ['润滑不足会让轴承过热。'];
  const got = parseFresh('第 1 句 【依据】第 1 句｜过渡\n**第 2 句** 某句话【依据】第 2 句｜无\n【依据】第 3 句｜润滑不足会让轴承过热\n【完】', 4, source);
  assert.deepEqual([got.baseless, got.silent], [[1], [3]]);
  const one = (answer: string) => { const x = parseFresh('第 1 句 某句话【依据】第 1 句｜' + answer, 1, source); return x.baseless.length ? '无' : x.silent.length ? '没确认' : '认'; };
  for (const x of ['过渡', '过渡（概括前文）', '过渡。', '过渡句', '“过渡”', '过渡（承接上段', '过渡 (概括)。']) assert.equal(one(x), '认', x);
  for (const x of ['无', '无。', '无（资料只说了大概）', '没有', '没有依据']) assert.equal(one(x), '无', x);
  for (const x of ['过渡期要先停机再换件', '无油润滑的轴承更耐用', '没有润滑时轴承会发热']) assert.equal(one(x), '没确认', x + '：是抄来的句子，资料里又找不到');
});

it('标了专门关系的章，画图时先考虑对应图型，不用要写原因', () => {
  const marked = [{ heading: '巡检', relations: ['同时交替', '对照'] }, { heading: '停机', relations: ['因果传递'] }];
  const types = candidateFigures(marked.map((x) => x.relations));
  const note = markedNote(marked, types);
  assert.match(note, /「巡检」最难看懂的是同时交替，对应 parallel/);
  assert.doesNotMatch(note, /因果传递|停机/);
  assert.equal(markedNote([marked[1]], types), '');
  assert.match(figureRequest(1, '巡检', ['甲。'], '', [], [], '', { quoted: true, types, marked: note }), /why 里写明为什么不用它/);
});
