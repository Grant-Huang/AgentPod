/**
 * 设计会话的对话流程（纯逻辑）：卡片能不能点、版本号怎么排、哪些话送给模型、时间线怎么合并。
 * 界面只负责渲染这些结论；"能否生成"的权威判定在服务端（见 desktop-spec.test.ts）。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  backfillVersionNumbers,
  countSpecSelections,
  formatSpecOptionSelections,
  mergeTimeline,
  nextVersionNumber,
  offerViewForTurn,
  previewableRounds,
  resolvePreviewRoundId,
  toggleSpecOptionSelection,
  turnsToModelMessages,
  versionLabel,
  type OfferContext,
} from '../src/shared/desktopConversation.ts';
import type { DesktopDesignRound, DesktopDesignTurn } from '../src/shared/desktopTypes.ts';

const turn = (over: Partial<DesktopDesignTurn>): DesktopDesignTurn => ({
  id: 't1',
  createdAt: '2026-12-13T10:00:00.000Z',
  role: 'assistant',
  text: 'x',
  ...over,
});
const ready = { state: 'ready' as const, blockers: [], dataGaps: [] };
const ctx = (over: Partial<OfferContext> = {}): OfferContext => ({
  latestAssistantTurnId: 't1',
  currentRevision: 2,
  anyGenerating: false,
  ...over,
});

describe('offerViewForTurn：「可生成」卡片的状态', () => {
  it('用户发言、调用失败的提示、没有判定的助手发言：不出卡片', () => {
    assert.deepEqual(offerViewForTurn(turn({ role: 'user' }), ctx()), { kind: 'none' });
    assert.deepEqual(offerViewForTurn(turn({ isError: true, readiness: ready, specRevision: 2 }), ctx()), { kind: 'none' });
    assert.deepEqual(offerViewForTurn(turn({}), ctx()), { kind: 'none' });
  });

  it('最新一条且规格没变：可生成', () => {
    assert.deepEqual(offerViewForTurn(turn({ readiness: ready, specRevision: 2 }), ctx()), { kind: 'ready', canGenerate: true });
  });

  it('带数据缺口的就绪（ready_with_gaps）同样可生成', () => {
    const r = { state: 'ready_with_gaps' as const, blockers: [], dataGaps: ['停机原因'] };
    assert.deepEqual(offerViewForTurn(turn({ readiness: r, specRevision: 2 }), ctx()), { kind: 'ready', canGenerate: true });
  });

  it('规格之后又变了（修订号不一致）：卡片过期，按钮不可点并说明原因', () => {
    const v = offerViewForTurn(turn({ readiness: ready, specRevision: 1 }), ctx({ currentRevision: 2 }));
    assert.equal(v.kind === 'ready' && v.canGenerate, false);
    assert.match(v.kind === 'ready' ? v.disabledReason ?? '' : '', /规格已更新/);
  });

  it('后面已有更新的助手发言：旧卡片过期', () => {
    const v = offerViewForTurn(turn({ id: 't0', readiness: ready, specRevision: 2 }), ctx({ latestAssistantTurnId: 't1' }));
    assert.equal(v.kind === 'ready' && v.canGenerate, false);
  });

  it('有一版正在生成：最新卡片也不可点（同一时间只允许一个生成），并说明原因', () => {
    const v = offerViewForTurn(turn({ readiness: ready, specRevision: 2 }), ctx({ anyGenerating: true }));
    assert.equal(v.kind === 'ready' && v.canGenerate, false);
    assert.match(v.kind === 'ready' ? v.disabledReason ?? '' : '', /还在生成/);
  });

  it('规格没落实：最新的显示"还差什么"，没有生成按钮；旧的不再显示', () => {
    const blocked = { state: 'blocked' as const, blockers: ['待回答：看哪条线？'], dataGaps: [] };
    assert.deepEqual(offerViewForTurn(turn({ readiness: blocked, specRevision: 2 }), ctx()), { kind: 'blocked', blockers: ['待回答：看哪条线？'] });
    assert.deepEqual(offerViewForTurn(turn({ id: 't0', readiness: blocked, specRevision: 1 }), ctx()), { kind: 'none' });
  });
});

describe('nextVersionNumber / versionLabel：版本号', () => {
  const r = (status: DesktopDesignRound['status'], versionNumber?: number) => ({ status, versionNumber });

  it('新桌面从 v1 起，依次递增', () => {
    assert.equal(nextVersionNumber(0, []), 1);
    assert.equal(nextVersionNumber(0, [r('done', 1)]), 2);
    assert.equal(nextVersionNumber(0, [r('done', 1), r('streaming', 2)]), 3);
  });

  it('重设计接着基线桌面已有的版本号往后排', () => {
    assert.equal(nextVersionNumber(3, []), 4);
    assert.equal(nextVersionNumber(3, [r('done', 4)]), 5);
  });

  it('失败的轮次不占号', () => {
    assert.equal(nextVersionNumber(0, [r('done', 1), r('error', 2)]), 2);
  });

  it('旧数据没有版本号字段：忽略它，不会得到 NaN', () => {
    assert.equal(nextVersionNumber(0, [r('done', undefined)]), 1);
  });

  it('versionLabel：有号显示 vN，没有（旧数据）显示草稿', () => {
    assert.equal(versionLabel(3), 'v3');
    assert.equal(versionLabel(undefined), '草稿');
    assert.equal(versionLabel(0), '草稿');
  });
});

describe('turnsToModelMessages / mergeTimeline', () => {
  it('送给模型的发言去掉调用失败的提示和空白发言', () => {
    const out = turnsToModelMessages([
      turn({ id: 'a', role: 'user', text: '做看板' }),
      turn({ id: 'b', text: '出错了', isError: true }),
      turn({ id: 'c', text: '   ' }),
      turn({ id: 'd', text: '好的' }),
    ]);
    assert.deepEqual(out, [{ role: 'user', text: '做看板' }, { role: 'assistant', text: '好的' }]);
  });

  it('发言与版本按时间合并；同一时刻发言在前；顺序稳定', () => {
    const t = (id: string, at: string) => turn({ id, createdAt: at });
    const rd = (id: string, at: string) => ({ id, createdAt: at, prompt: '', status: 'done' }) as DesktopDesignRound;
    const items = mergeTimeline(
      [t('t1', '2026-12-13T10:00:00.000Z'), t('t2', '2026-12-13T10:02:00.000Z'), t('t3', '2026-12-13T10:02:00.000Z')],
      [rd('r1', '2026-12-13T10:01:00.000Z'), rd('r2', '2026-12-13T10:02:00.000Z')],
    );
    assert.deepEqual(
      items.map((i) => (i.kind === 'turn' ? i.turn.id : i.round.id)),
      ['t1', 'r1', 't2', 't3', 'r2'],
    );
  });
});

describe('backfillVersionNumbers：加载边界的旧数据兼容', () => {
  const r = (id: string, status: DesktopDesignRound['status'], versionNumber?: number) => ({ id, status, versionNumber }) as DesktopDesignRound;

  it('旧数据没有版本号：按先后顺序补 v1、v2…，失败的不占号也不补', () => {
    const out = backfillVersionNumbers([r('a', 'done'), r('b', 'error'), r('c', 'done')])!;
    assert.deepEqual(out.map((x) => x.versionNumber), [1, undefined, 2]);
  });

  it('已有版本号的保持不变，新补的接在最大号之后；幂等', () => {
    const once = backfillVersionNumbers([r('a', 'done', 4), r('b', 'done')])!;
    assert.deepEqual(once.map((x) => x.versionNumber), [4, 5]);
    assert.deepEqual(backfillVersionNumbers(once)!.map((x) => x.versionNumber), [4, 5]);
  });

  it('失败轮即使带着版本号，也不抬高补号的起点（与 nextVersionNumber 的口径一致）', () => {
    // 失败的一轮不占号：它在运行时拿过 v9，但补号时不能让后面的版本从 v10 起
    const out = backfillVersionNumbers([r('a', 'error', 9), r('b', 'done')])!;
    assert.equal(out[1].versionNumber, 1);
  });

  it('没有轮次（undefined / 空数组）原样返回', () => {
    assert.equal(backfillVersionNumbers(undefined), undefined);
    assert.deepEqual(backfillVersionNumbers([]), []);
  });
});

describe('右侧面板预览哪一版', () => {
  const cand = { name: 'x' } as unknown as DesktopDesignRound['candidate'];
  const r = (id: string, status: DesktopDesignRound['status'], withCandidate = true) =>
    ({ id, status, candidate: withCandidate ? cand : undefined }) as DesktopDesignRound;

  it('只有生成完成且带候选原型的版本可预览：生成中、失败、没有候选的都不算', () => {
    const list = previewableRounds([r('a', 'done'), r('b', 'streaming'), r('c', 'error'), r('d', 'done', false), r('e', 'done')]);
    assert.deepEqual(list.map((x) => x.id), ['a', 'e']);
  });

  it('没点选过：预览最新的可预览版本；一个都没有：返回 undefined', () => {
    assert.equal(resolvePreviewRoundId([r('a', 'done'), r('b', 'done')], null), 'b');
    assert.equal(resolvePreviewRoundId([r('a', 'streaming')], undefined), undefined);
    assert.equal(resolvePreviewRoundId([], null), undefined);
  });

  it('点选过且仍可预览：尊重点选，不被"最新版本"抢走', () => {
    assert.equal(resolvePreviewRoundId([r('a', 'done'), r('b', 'done')], 'a'), 'a');
  });

  it('点选的版本已不可预览（被删、失败重试后换了 id）：回到最新可预览版本，不指向不存在的版本', () => {
    assert.equal(resolvePreviewRoundId([r('a', 'done'), r('b', 'done')], 'gone'), 'b');
    assert.equal(resolvePreviewRoundId([r('a', 'done'), r('b', 'error')], 'b'), 'a');
  });
});

describe('规格卡片多选交互（同题多选与跨题合并提交）', () => {
  const questions = [
    {
      id: 'q1',
      text: '想看哪些核心指标？',
      options: [{ label: 'OEE' }, { label: '良率' }, { label: '停机时长' }],
    },
    {
      id: 'q2',
      text: '覆盖哪些产线？',
      options: [{ label: 'L1 线' }, { label: 'L2 线' }],
    },
  ];

  it('toggleSpecOptionSelection：支持同题多选、再次点击取消、取消到空时清理键', () => {
    let sel = toggleSpecOptionSelection({}, 'q1', 'OEE');
    sel = toggleSpecOptionSelection(sel, 'q1', '停机时长');
    sel = toggleSpecOptionSelection(sel, 'q2', 'L1 线');
    assert.deepEqual(sel, { q1: ['OEE', '停机时长'], q2: ['L1 线'] });
    assert.equal(countSpecSelections(questions, sel), 3);

    sel = toggleSpecOptionSelection(sel, 'q2', 'L1 线');
    assert.deepEqual(sel, { q1: ['OEE', '停机时长'] });
    assert.equal(countSpecSelections(questions, sel), 2);
  });

  it('formatSpecOptionSelections：按问题与选项定义顺序格式化为单次回复，忽略失效选项', () => {
    const sel = {
      q2: ['L2 线'],
      q1: ['停机时长', 'OEE', '不存在的选项'],
      q_removed: ['X'],
    };
    assert.equal(countSpecSelections(questions, sel), 3);
    assert.equal(
      formatSpecOptionSelections(questions, sel),
      '想看哪些核心指标？ → OEE、停机时长\n覆盖哪些产线？ → L2 线',
    );
    assert.equal(formatSpecOptionSelections(questions, {}), '');
  });
});
