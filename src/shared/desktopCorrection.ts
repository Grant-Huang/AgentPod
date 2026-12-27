/**
 * 规格对话的纠错反馈与脱敏诊断（#293）。
 * 前后端共享：不得读取环境变量，也不得引用 Node 内置模块。
 * 反馈只描述结构事实，不含业务样本值，也不能当作生成确认。
 */
import type { DesktopDesignSpec, SpecReadiness } from './desktopSpec.ts';
import type { DesktopWorldOption } from './desktopTypes.ts';

export interface SpecShape {
  goal: string;
  metrics: string[];
  bindings: string[];
  blocks: Array<{ id: string; path: string; type: string }>;
  dataGaps: string[];
}

export interface DesignCorrectionFeedback {
  specRevision: number;
  interfaces: Array<{
    worldId: string;
    operationId: string;
    readOk: boolean;
    readFields: string[];
    cardFields: string[];
    cardDeclared: string[];
    undeclaredRead: string[];
  }>;
  blocks: Array<{
    id: string;
    label: string;
    worldId: string;
    operationId: string;
    path: string;
    type: string;
    ok: boolean;
    state: string;
    reason?: string;
    readFields: string[];
  }>;
  blockers: string[];
  hardGaps: string[];
  retainedScope: string[];
}

export interface DesignTurnWindowingRecord {
  counting?: 'bytes' | 'tokenizer';
  droppedRounds: number;
  inputEstimate: number;
  outputBudget: number;
  overLimit: boolean;
}

export interface DesignTurnDiagnostics {
  specRevision: number;
  instructionDelivered: boolean;
  candidateChanged: boolean | null;
  parseFallback: boolean;
  truncated: boolean;
  normalizationLoss: string[];
  planningNotes: string[];
  deterministicBlocks: string[];
  reviewAddedGaps: string[];
  previousShape: SpecShape;
  candidateShape: SpecShape | null;
  returnedShape: SpecShape;
  readbackDiff: boolean;
  /** AP-293-W1：每次规划调用的窗口组装记录（脱敏计数，不含原文） */
  windowing?: DesignTurnWindowingRecord[];
}

export function specShape(spec: DesktopDesignSpec): SpecShape {
  return {
    goal: spec.goal,
    metrics: [...spec.metrics],
    bindings: spec.bindings.map((b) => b.worldId + '/' + b.operationId),
    // 图表类型算作规格的一部分：只把表格改成图也是改动
    blocks: spec.blocks.map((b) => ({ id: b.id, path: b.path, type: b.chart ? b.type + '/' + b.chart.kind : b.type })),
    dataGaps: [...spec.dataGaps],
  };
}

export function sameShape(a: SpecShape, b: SpecShape): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 比较规划候选时去掉缺口字段，避免服务端把疑点折回 dataGaps 后被误判成模型改了规格。 */
export function samePlanningShape(a: SpecShape, b: SpecShape): boolean {
  const strip = (shape: SpecShape) => ({ goal: shape.goal, metrics: shape.metrics, bindings: shape.bindings, blocks: shape.blocks });
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
}

/** 最多列 64 个字段名（与 businessFields 的收集上限一致），每个最多 80 字。以前只给 24 个，按字母排在后面的
 * layers.operation 被截掉，规划就以为来源没有工序分层，把“按工序”换成了“按设备”（#271 第 3 项） */
const FEEDBACK_FIELD_LIMIT = 64;
const FEEDBACK_FIELD_CHARS = 80;

function clipFeedbackFields(fields: string[]): string[] {
  return fields.slice(0, FEEDBACK_FIELD_LIMIT).map((name) => name.slice(0, FEEDBACK_FIELD_CHARS));
}

export function buildDesignFeedback(
  spec: DesktopDesignSpec,
  readiness: SpecReadiness,
  worlds: DesktopWorldOption[],
  specRevision: number,
): DesignCorrectionFeedback {
  const interfaces = spec.bindings.map((binding) => {
    const check = readiness.checks?.find((c) => c.worldId === binding.worldId && c.operationId === binding.operationId);
    const op = worlds.find((w) => w.worldId === binding.worldId)?.operations.find((o) => o.id === binding.operationId);
    const cardNames = (op?.fields ?? []).map((f) => f.name);
    const readNames = check?.fields ?? [];
    const cardFields = clipFeedbackFields(cardNames);
    const readFields = clipFeedbackFields(readNames);
    return {
      worldId: binding.worldId,
      operationId: binding.operationId,
      readOk: Boolean(check),
      readFields,
      cardFields,
      cardDeclared: cardFields,
      undeclaredRead: clipFeedbackFields(readNames.filter((name) => !cardNames.includes(name))),
    };
  });
  const blocks = spec.blocks.map((block) => {
    const checked = readiness.blocks?.find((b) => b.id === block.id);
    const readFields = clipFeedbackFields(readiness.checks?.find((c) => c.worldId === block.worldId && c.operationId === block.operationId)?.fields ?? []);
    return {
      id: block.id,
      label: block.label,
      worldId: block.worldId,
      operationId: block.operationId,
      path: block.path,
      type: block.type,
      ok: checked?.ok === true,
      state: checked?.state ?? 'missing_path',
      ...(checked?.reason ? { reason: checked.reason } : {}),
      readFields,
    };
  });
  return {
    specRevision,
    interfaces,
    blocks,
    blockers: [...readiness.blockers],
    hardGaps: [...spec.dataGaps],
    retainedScope: [...(spec.scopeNotes ?? [])],
  };
}

/** 反馈是必带内容，不会被裁剪；太长会让整轮设计因超出模型预算而发不出去 */
const FEEDBACK_MAX_BYTES = 8000;
/** 先按完整字段清单生成；超过上限就逐级减少每个接口的字段数，最少留 24 个 */
export function fitFeedback(render: (fieldLimit: number) => string): string {
  let text = '';
  for (const limit of [FEEDBACK_FIELD_LIMIT, 48, 36, 24]) {
    text = render(limit);
    if (new TextEncoder().encode(text).length <= FEEDBACK_MAX_BYTES) break;
  }
  return text;
}

export function formatDesignFeedback(feedback: DesignCorrectionFeedback): string {
  const readOk = feedback.interfaces.filter((item) => item.readOk).map((item) => item.worldId + '/' + item.operationId);
  const failed = feedback.blocks.filter((block) => !block.ok);
  return [
    '## 当前规格的服务端核验反馈',
    '以下内容由服务端按当前规格版本重新试读得到，只供规划参考，不能当作确认。接口试读成功不等于区块可用。客户端自报的核验结果不会被采用。字段被读到只说明该字段存在，不能证明交期、分母或全量覆盖。卡片未声明的字段以实际试读为准，但仍要单独核对语义。',
    readOk.length ? '试读成功：' + readOk.join('、') : '本轮没有试读成功的接口。',
    failed.length ? '未通过的区块：' + failed.map((b) => b.id + ' ' + (b.reason ?? b.state)).join('；') : '已声明区块均通过路径和类型核验。',
    // 字段清单每个接口只写一次：区块按接口查即可，重复写会占满模型的输入预算。
    // 卡片声明了但试读没读到的字段（例如样本里恰好为空）单独列出，能力卡片里只列前 12 个；区块原因不在 blockers 里重复
    fitFeedback((limit) => JSON.stringify({
      ...feedback,
      interfaces: feedback.interfaces.map(({ cardFields, cardDeclared: _declared, readFields, undeclaredRead, ...rest }) => ({
        ...rest,
        readFields: readFields.slice(0, limit),
        undeclaredRead: undeclaredRead.slice(0, limit),
        declaredNotRead: cardFields.filter((f) => !readFields.includes(f)).slice(0, limit),
      })),
      blocks: feedback.blocks.map(({ readFields: _read, ...rest }) => rest),
      blockers: feedback.blockers.filter((b) => !feedback.blocks.some((x) => x.reason && b.endsWith(x.reason))),
    })),
  ].join('\n');
}

export function isShrinkInstruction(text: string): boolean {
  return /仅保留|重新核对|缩小|缩减|移除|去掉|只保留|收敛|修正/.test(text);
}

export function shrinkOptionsFor(spec: DesktopDesignSpec, readiness: SpecReadiness): string[] {
  const options: string[] = [];
  for (const block of readiness.blocks ?? []) {
    if (block.ok) continue;
    const declared = spec.blocks.find((b) => b.id === block.id);
    options.push('移除区块「' + block.label + '」（' + block.id + '），并同步调整只依赖它的指标和绑定，请重新核对。');
    if (declared) {
      const fields = readiness.checks?.find((c) => c.worldId === declared.worldId && c.operationId === declared.operationId)?.fields ?? [];
      if (fields.length) {
        options.push('接口 ' + declared.worldId + '/' + declared.operationId + ' 已试读成功。请修正区块「' + declared.label + '」（' + declared.id + '）的路径或类型，可参考已读字段：' + fields.join('、') + '。');
      }
    }
  }
  if (!options.length && readiness.state === 'blocked') {
    options.push('仅保留当前已核验通过的区块和指标，移除未覆盖项，请重新核对。');
  }
  return options.slice(0, 4);
}

export function normalizationLoss(raw: unknown, spec: DesktopDesignSpec): string[] {
  if (!raw || typeof raw !== 'object') return ['规划规格无法识别'];
  const blocks = Array.isArray((raw as { blocks?: unknown }).blocks) ? (raw as { blocks: unknown[] }).blocks : [];
  const kept = new Set(spec.blocks.map((b) => b.id));
  const loss: string[] = [];
  for (const item of blocks) {
    const id = item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string' ? (item as { id: string }).id.trim() : '';
    if (!id || !kept.has(id)) loss.push('区块 ' + (id || '（无 id）') + ' 未进入规范化规格');
  }
  for (const gap of spec.dataGaps) {
    if (/区块|无效/.test(gap) && !loss.includes(gap)) loss.push(gap);
  }
  return loss.slice(0, 8);
}

export function planningNotesOf(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object') return [];
  const gaps = (raw as { dataGaps?: unknown }).dataGaps;
  if (!Array.isArray(gaps)) return [];
  return gaps.filter((g): g is string => typeof g === 'string' && g.trim().length > 0).map((g) => g.trim().slice(0, 200)).slice(0, 8);
}
