/**
 * 设计会话的对话流程：纯逻辑（前后端共享，可单测）。
 *
 * 界面只有一个提交按钮，输入一律是"说话"；生成是对话里"可生成"卡片上的动作。
 * 这里把"卡片能不能点、为什么不能点""版本号怎么排""哪些话送给模型"集中成可测的纯函数，
 * 界面只负责渲染，不再自己推断（"能否生成"的权威判定在服务端，见 desktopSpec.ts 与 design-turn 响应）。
 */
import type { DesktopSpecQuestion } from './desktopSpec.ts';
import type { DesktopDesignRound, DesktopDesignTurn } from './desktopTypes.ts';

/** 一张"可生成"卡片的呈现状态 */
export type OfferView =
  | { kind: 'none' }
  /** 规格没落实：不给生成按钮，列出还差什么 */
  | { kind: 'blocked'; blockers: string[] }
  /** 规格就绪：canGenerate=false 时 disabledReason 说明原因（卡片过期、上一版还在生成） */
  | { kind: 'ready'; canGenerate: boolean; disabledReason?: string };

export interface OfferContext {
  /** 当前会话里最后一条助手发言的 id；只有它的卡片是"活的" */
  latestAssistantTurnId: string | undefined;
  /** 当前规格修订号 */
  currentRevision: number;
  /** 是否有一版正在生成：同一时间只允许一个生成 */
  anyGenerating: boolean;
}

export function offerViewForTurn(turn: DesktopDesignTurn, ctx: OfferContext): OfferView {
  if (turn.role !== 'assistant' || turn.isError || !turn.readiness) return { kind: 'none' };
  if (turn.readiness.state === 'blocked') {
    // 过期的"还差什么"没有意义，只有最新的助手发言显示
    return turn.id === ctx.latestAssistantTurnId ? { kind: 'blocked', blockers: turn.readiness.blockers } : { kind: 'none' };
  }
  const isLatest = turn.id === ctx.latestAssistantTurnId && (turn.specRevision ?? 0) === ctx.currentRevision;
  if (!isLatest) return { kind: 'ready', canGenerate: false, disabledReason: '规格已更新，请使用后面最新的卡片' };
  if (ctx.anyGenerating) return { kind: 'ready', canGenerate: false, disabledReason: '上一版还在生成，完成后再点' };
  return { kind: 'ready', canGenerate: true };
}

/**
 * 下一个版本号：新桌面从 v1 起；重设计接着基线桌面已有的最大版本号往后排。
 * 失败的轮次不占号；固化时服务端取"请求号"与"最新版本+1"中较大者，所以空出来的号是如实的（被丢弃的草稿）。
 */
export function nextVersionNumber(
  baseMaxVersion: number,
  rounds: Array<Pick<DesktopDesignRound, 'status' | 'versionNumber'>>,
): number {
  let max = Math.max(0, baseMaxVersion);
  for (const r of rounds) {
    if (r.status !== 'error' && typeof r.versionNumber === 'number') max = Math.max(max, r.versionNumber);
  }
  return max + 1;
}

export function versionLabel(n: number | undefined): string {
  return typeof n === 'number' && n > 0 ? `v${n}` : '草稿';
}

/** 送给规格对话的发言：去掉调用失败的提示（它们不是模型说的话） */
export function turnsToModelMessages(turns: DesktopDesignTurn[]): Array<{ role: 'user' | 'assistant'; text: string }> {
  return turns.filter((t) => !t.isError && t.text.trim()).map((t) => ({ role: t.role, text: t.text }));
}

export type TimelineItem =
  | { kind: 'turn'; at: string; turn: DesktopDesignTurn }
  | { kind: 'round'; at: string; round: DesktopDesignRound };

/** 对话发言与生成出的版本按时间合并成一条流；同一时刻保持"发言在前、版本在后"，顺序稳定 */
export function mergeTimeline(turns: DesktopDesignTurn[], rounds: DesktopDesignRound[]): TimelineItem[] {
  const items: TimelineItem[] = [
    ...turns.map((turn) => ({ kind: 'turn' as const, at: turn.createdAt, turn })),
    ...rounds.map((round) => ({ kind: 'round' as const, at: round.createdAt, round })),
  ];
  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => (a.item.at < b.item.at ? -1 : a.item.at > b.item.at ? 1 : a.item.kind === b.item.kind ? a.i - b.i : a.item.kind === 'turn' ? -1 : 1))
    .map((x) => x.item);
}

/**
 * 加载边界的兼容：旧会话里的版本没有版本号，按先后顺序补上（失败的不占号）。
 * 只在存储加载时调用一次，界面里不再有"有没有版本号"的两套分支。
 */
export function backfillVersionNumbers(rounds: DesktopDesignRound[] | undefined): DesktopDesignRound[] | undefined {
  if (!rounds) return rounds;
  let max = 0;
  for (const r of rounds) if (r.status !== 'error' && typeof r.versionNumber === 'number') max = Math.max(max, r.versionNumber);
  return rounds.map((r) => {
    if (typeof r.versionNumber === 'number' || r.status === 'error') return r;
    max += 1;
    return { ...r, versionNumber: max };
  });
}

/** 能在右侧面板里预览的版本：生成完成且带有候选原型（生成中、失败的没有页面可看） */
export function previewableRounds(rounds: DesktopDesignRound[]): DesktopDesignRound[] {
  return rounds.filter((r) => r.status === 'done' && !!r.candidate);
}

/**
 * 右侧面板此刻该预览哪一版：用户点选过且那一版仍可预览，就用它；否则用最新的可预览版本。
 * 返回 undefined 表示还没有任何可预览的版本（面板显示空状态或"生成中"）。
 * 新版本生成完成后"自动切到它"由界面在检测到最新可预览版本变化时重置点选来完成，这里只做取值。
 */
export function resolvePreviewRoundId(rounds: DesktopDesignRound[], pickedId: string | null | undefined): string | undefined {
  const list = previewableRounds(rounds);
  if (pickedId && list.some((r) => r.id === pickedId)) return pickedId;
  return list.length > 0 ? list[list.length - 1].id : undefined;
}

/** 规格卡片多选状态：按问题 id 记录已选中的选项 label 列表 */
export type SpecOptionSelections = Record<string, string[]>;

/** 切换某个规格问题下某一张选项卡片的选中状态 */
export function toggleSpecOptionSelection(
  prev: SpecOptionSelections,
  questionId: string,
  optionLabel: string,
): SpecOptionSelections {
  const current = prev[questionId] ?? [];
  const exists = current.includes(optionLabel);
  const nextList = exists
    ? current.filter((label) => label !== optionLabel)
    : [...current, optionLabel];
  if (nextList.length === 0) {
    if (!(questionId in prev)) return prev;
    const copy = { ...prev };
    delete copy[questionId];
    return copy;
  }
  return { ...prev, [questionId]: nextList };
}

/** 统计当前在有效问题中已选中的卡片数量 */
export function countSpecSelections(
  questions: Pick<DesktopSpecQuestion, 'id' | 'options'>[],
  selections: SpecOptionSelections,
): number {
  let count = 0;
  for (const q of questions) {
    const picked = selections[q.id];
    if (!picked?.length) continue;
    const validLabels = new Set(q.options.map((o) => o.label));
    for (const label of picked) {
      if (validLabels.has(label)) count += 1;
    }
  }
  return count;
}

/** 将多选的规格卡片整理为发送给设计会话的用户回复文本（按问题顺序与选项顺序排列） */
export function formatSpecOptionSelections(
  questions: Pick<DesktopSpecQuestion, 'id' | 'text' | 'options'>[],
  selections: SpecOptionSelections,
): string {
  const lines: string[] = [];
  for (const q of questions) {
    const pickedSet = new Set(selections[q.id] ?? []);
    if (pickedSet.size === 0) continue;
    const ordered = q.options.map((o) => o.label).filter((label) => pickedSet.has(label));
    if (ordered.length > 0) {
      lines.push(`${q.text} → ${ordered.join('、')}`);
    }
  }
  return lines.join('\n');
}
