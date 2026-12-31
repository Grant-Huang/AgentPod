/** 按章返修的意见检查、表格整行、清单派章、跨章搬运和错字校对。只测代码判断，不涉及写作质量 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createManualDocumentContext, getDocumentContexts } from '../server/docParser.ts';
import { voiced } from '../server/exec/polish.ts';
import { applyFinalCheck, freshSentences, parseReview, type Fix } from '../server/exec/finalCheck.ts';
import { assignLists, parsePlaces, rowLine, rowsFor, sourceLists, thinRows, unplaced } from '../server/exec/inventory.ts';
import { applyProof, parseProof } from '../server/exec/proofread.ts';
import { asksLess, asksMore, banned, reworkChapters, reworkLines, withRework } from '../server/exec/rework.ts';
import type { RunnerContext } from '../server/exec/runner.ts';
import { DEFAULT_GATEWAY_SETTINGS } from '../src/shared/types.ts';
import { TaskManager } from '../server/exec/tasks.ts';

const doc = (text: string) => getDocumentContexts([createManualDocumentContext('自编', text).docId]);
const section = (...paragraphs: string[]) => ({ paragraphs, takeaway: '小结。' });
const saved = (more = {}) => 'chapters-v1\n' + JSON.stringify({ whole: true, outline: [{ heading: '一', must: ['漏油', '异响'] }, { heading: '二' }], sections: [section('第一段。', '第二段。'), section('第三段。')],
  inventory: [{ id: 1, title: '设备故障', items: ['漏油', '异响'] }], unmet: [{ chapter: 0, text: '旧' }, { chapter: 1, text: '留' }], ...more });
const read = (draft: string) => JSON.parse(draft.slice(12));

it('意见逐条核对，指出哪里不对；合格的连同返修前的正文存进断点', () => {
  const bad: [unknown, RegExp][] = [[[], /至少写一条/], ['x', /要是数组/], [[{ chapter: 3, issue: '漏' }], /chapter 要是 1 到 2/], [[{ chapter: 1 }], /第 1 条意见缺少 issue/],
    [[{ chapter: 1, issue: '漏' }, { chapter: 2, paragraph: 2, issue: '漏' }], /第 2 条意见的 paragraph/], [[{ chapter: 1, issue: '漏', moveTo: 1 }], /不能是本章/]];
  for (const [notes, why] of bad) assert.throws(() => withRework(saved(), notes), why);
  assert.throws(() => withRework(undefined, [{ chapter: 1, issue: '漏' }]), /没有可以返修/);
  assert.throws(() => withRework(saved({ whole: false }), [{ chapter: 1, issue: '漏' }]), /只支持整篇写作/);
  assert.throws(() => withRework(saved({ sections: [section('甲。')] }), [{ chapter: 1, issue: '漏' }]), /还没写完/);
  const once = withRework(saved(), [{ chapter: 1, paragraph: 2, type: '错字', issue: '改字' }]);
  const got = read(once);
  assert.deepEqual(got.unmet, [{ chapter: 1, text: '留' }], '只清掉要返修那章的旧结论');
  assert.deepEqual(got.rework.before, { 0: '第一段。\n第二段。\n小结。' });
  const twice = read(withRework(once, [{ chapter: 2, issue: '不通' }])).rework;
  assert.deepEqual([reworkChapters(twice.notes), twice.done], [[0, 1], []], '没做完又提意见，一起做');
  assert.match(reworkLines(twice.notes, [0]).join(), /^第 1 章（原来第 2 段）｜错字：改字$/);
});

it('换章讲的内容，必讲项跟着换；没点到的清单不动', () => {
  const got = read(withRework(saved(), [{ chapter: 1, issue: '设备故障该在后面讲', moveTo: 2 }]));
  assert.deepEqual(got.outline.map((c: { must: string[] }) => c.must), [[], ['漏油', '异响']]);
  assert.deepEqual(reworkChapters(got.rework.notes), [0, 1]);
  assert.deepEqual(read(withRework(saved(), [{ chapter: 1, issue: '别的内容', moveTo: 2 }])).outline[0].must, ['漏油', '异响']);
});

const table = '## 故障与处理\n\n| 故障 | 处理办法 | 时限 |\n|---|---|---|\n| 漏油 | 更换轴端密封圈并补足油量 | 当天 |\n| 异响 | 停机检查轴承间隙 | 当天 |\n| 过热 | 清理散热片上的积灰 | 三天内 |\n';
it('表格按整行交给写作；只提名称、没讲对应内容的行要报，换了说法讲到的不报', () => {
  const candidates = sourceLists(doc(table));
  const items = ['漏油', '异响', '过热'];
  const rows = rowsFor(items, candidates);
  assert.equal(rowLine('异响', rows), '异响（处理办法：停机检查轴承间隙；时限：当天）');
  assert.equal(rowLine('没有这一行', rows), '没有这一行');
  assert.equal(rowsFor(['甲', '乙', '丙'], candidates), undefined);
  const gone = thinRows(items, rows, ['漏油时要更换轴端的密封圈，并且补足油量。常见的还有异响、过热。', '遇到异响，先停机，检查轴承的间隙。']);
  assert.equal(gone.length, 1);
  assert.match(gone[0], /^过热（处理办法：清理散热片上的积灰）$/, '太短的格不判断');
});

it('大纲没提到的清单交给模型指定，不再落到第一章', () => {
  const outline = [{ heading: '开场', focus: '为什么要保养', claim: '保养能省钱', cards: [], must: [] as string[] }, { heading: '设备故障怎么处理', focus: '故障', claim: '先停机再检查', cards: [], must: [] as string[] }];
  const lists = [{ id: 1, title: '颜色标识', items: ['红牌', '黄牌', '绿牌'] }, { id: 2, title: '故障处理办法', items: ['漏油', '异响', '过热'] }];
  assert.deepEqual(unplaced(lists, outline).map((x) => x.id), [1, 2]);
  assert.deepEqual(unplaced([lists[1]], [{ heading: '故障', points: ['漏油和异响先停机'] }]), []);
  assert.deepEqual([...parsePlaces({ places: [{ id: 1, chapter: 2 }, { id: 9, chapter: 1 }, { id: 2, chapter: 5 }] }, lists, 2)], [[1, 1]]);
  assert.throws(() => parsePlaces({ places: [{ id: 9, chapter: 1 }] }, lists, 2));
  assert.deepEqual(assignLists(outline, [lists[1]], []).map((c) => c.must ?? []), [[], ['漏油', '异响', '过热']], '一项都没逐字提到时看标题相近');
});

const fix = (more: Partial<Fix>): Fix => ({ chapter: 0, from: 1, to: 1, type: 'unclear', why: '', evidence: '', text: '', ...more });
it('改写时新写的句子不能搬别章的话；原稿就有的、正要挪过来的不算；补漏可以写长', () => {
  const moved = '设备保养的关键在于提前发现磨损，而不是等到停机以后再去更换零件。';
  const make = () => [section('润滑要按周期做，不能凭感觉决定什么时候加油，否则容易漏掉。'), section(moved)];
  const text = '润滑要按周期做，不能凭感觉决定什么时候加油，因为设备保养的关键在于提前发现磨损，而不是等停机后再更换零件。';
  const apply = (sections: ReturnType<typeof make>, x: Partial<Fix>, from?: () => number[]) => applyFinalCheck([fix(x)], sections, doc('润滑'), '', () => '', undefined, from);
  assert.match(apply(make(), { text }).rejected[0].reason, /第 2 章讲的内容/);
  assert.equal(apply(make(), { text }, () => [1]).done.length, 1);
  const had = make(); had[0].paragraphs[0] = text;
  assert.equal(apply(had, { text: text + '这样更稳。' }).done.length, 1);
  const long = Array.from('甲乙丙丁戊己庚辛壬癸', (c, i) => c + '项要先看' + '油水气电声光热力磁尘'[i] + '路的状态，再决定' + '换修清补调停查洗拆装'[i] + '哪个部件。').join('');
  assert.match(apply(make(), { text: long }).rejected[0].reason, /长度/);
  assert.equal(apply(make(), { text: long, type: 'gap' }).done.length, 1);
});

it('错字只换唯一的一小截；数字、引文、必讲项和大改不动', () => {
  const s = [{ paragraphs: ['这样做反而帮倒忙，共 3 次。他说「帮倒忙」。', '先看看，再看看。'], takeaway: '要先停机在检查。' }];
  const typo = (paragraph: number, old: string, next: string) => ({ chapter: 1, paragraph, old, new: next });
  const all = parseProof({ typos: [typo(1, '反而帮倒忙', '反而帮了倒忙'), typo(0, '停机在检查', '停机再检查'), typo(1, '共 3 次', '共 4 次'), typo(1, '说「帮倒忙」', '说「添乱」'), typo(2, '看看', '瞧瞧'), typo(2, '先看看', '先完全换成另外一种说法来讲这件事情的经过'), { chapter: 9, paragraph: 1, old: 'a', new: 'b' }] }, [0]);
  const { done, rejected } = applyProof(all, s);
  assert.deepEqual([done.length, rejected.length], [2, 4]);
  assert.equal(s[0].paragraphs[0], '这样做反而帮了倒忙，共 3 次。他说「帮倒忙」。');
  assert.equal(s[0].takeaway, '要先停机再检查。');
  assert.equal(applyProof(parseProof({ typos: [typo(0, '先停机', '先停电')] }, [0]), s, ['停机']).done.length, 0);
});

it('重试时带意见：断点里存下意见；意见不合格时任务和断点都不动', async () => {
  const docs = doc('自编材料');
  const seen: (string | undefined)[] = [];
  const manager = new TaskManager({ file: null, getRunner: () => ({ tier: 'native', isAvailable: () => true, run: async (ctx: RunnerContext) => {
    seen.push(ctx.input.checkpoint?.draft);
    if (seen.length === 1) { ctx.saveDraft!(saved()); throw new Error('中断'); }
    return { outcome: 'completed' };
  } }) });
  const { task } = manager.create({ conversationId: 'c', messageId: 'm', prompt: '写', tier: 'native', input: { prompt: '写', settings: DEFAULT_GATEWAY_SETTINGS, history: [], docIds: [docs[0].docId], checkpoint: { docs } } });
  const settle = async () => { for (let i = 0; i < 200 && !['failed', 'completed'].includes(manager.get(task.taskId)!.state); i++) await new Promise((r) => setTimeout(r, 5)); };
  await settle();
  assert.equal(manager.get(task.taskId)!.state, 'failed');
  assert.throws(() => manager.retry(task.taskId, { rework: [{ chapter: 7, issue: '漏' }] }), /1 到 2/);
  assert.equal(manager.get(task.taskId)!.state, 'failed');
  manager.retry(task.taskId, { rework: [{ chapter: 1, issue: '漏了一行' }] });
  await settle();
  assert.equal(read(seen[1]!).rework.notes[0].issue, '漏了一行');
});

it('返修后逐条作答：没依据、没回答、依据对不上的分开；谈资料的话认得出，正常报数不误伤', () => {
  const sources = ['受众不同，信息的选择和结构也应不同。'];
  const got = parseReview('【意见】第 1 条｜已落实\n【意见】第 2 条｜没落实｜还缺两行\n【依据】第 1 句｜信息的选择和结构也应不同\n【依据】第 2 句｜无\n【依据】第 3 句｜资料里根本没有这样一句话\n【依据】第 4 句｜过渡\n【意见】第 9 条｜已落实', 3, 5, sources);
  assert.deepEqual([...got.notes], [[0, ''], [1, '还缺两行']]);
  assert.deepEqual([got.baseless, got.silent], [[1], [2, 4]]);
  assert.deepEqual(freshSentences('旧句子在这里已经写过一遍了。', section('旧句子在这里已经写过一遍了。工程师关心的是接口和性能指标。本文判断：可以先讲结论再讲过程。', '| 受众不同 | 信息的选择和结构也应不同 |'), sources), ['工程师关心的是接口和性能指标。']);
  for (const x of ['资料中共列出八项对应关系。', '这里可见的只有两项。', '它值得另作专门讨论，这里只需知道它存在。']) assert.equal(voiced(x).length, 1, x);
  for (const x of ['故障共有八项，逐一说明。', '这里只有两种办法。', '价格由双方另行商定。']) assert.equal(voiced(x).length, 0, x);
});

it('意见要求删内容时可以删短；普通改写的下限不变；点名去掉的说法还在就退回', () => {
  const keep = '面对不同的人，信息的选择、结构、术语和呈现方式都应当不同，因为他们的背景并不一样。先弄清对方知道什么，再决定从哪里讲起。';
  const old = keep + Array.from('甲乙丙丁戊己庚辛', (c, i) => c + '类听众更看重' + '水电油气声光热力'[i] + '方面的细节，讲的时候要多给例子。').join('');
  const apply = (leeway?: object) => applyFinalCheck([fix({ type: 'fact', text: keep })], [section(old)], doc(keep), '', () => '', undefined, undefined, leeway && (() => leeway));
  assert.match(apply().rejected[0].reason, /长度/);
  assert.equal(apply({ short: true }).done.length, 1);
  assert.match(apply({ short: true, banned: ['先弄清对方知道什么'] }).rejected[0].reason, /意见要求去掉/);
  const note = (issue: string, type = '') => ({ chapter: 1, issue, type });
  for (const x of ['删掉四类听众各关心什么', '只保留附件说的四点', '这句没有资料依据']) assert.ok(asksLess(note(x)), x);
  for (const x of ['补全其余五行', '错字：反而帮倒忙', '因果不通']) assert.ok(!asksLess(note(x)), x);
  assert.ok(asksMore(note('补全其余五行')) && !asksMore(note('错字')) && !asksMore(note('表述有缺陷')));
  assert.deepEqual(banned(note('去掉「资料中共列出八项」和「这里可见的只有两项」，补全「漏油」一行')), ['资料中共列出八项', '这里可见的只有两项']);
  assert.deepEqual(banned(note('把「先停机在检查」改成「先停机再检查」')), []);
});
