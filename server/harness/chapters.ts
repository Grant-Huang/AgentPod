/** 分章写作路径：先取材、再逐章写作并导出文件，不进工具循环。 */
import { isWriteBlockedInCompare } from '../compareGuard.ts';
import type { SkillDefinition } from '../../src/shared/types.ts';
import { writeChapters } from '../exec/chapterWriter.ts';
import { chapterBudget, FILE_FORMAT, FORMAT_NAME, formatsIn, writingPlan, type FileFormat } from '../exec/documentPlan.ts';
import { editFinal } from '../exec/finalEdit.ts';
import { exportPage, isPage } from '../exec/pageEdit.ts';
import { CONTINUE, heldMessage, withoutContinue } from '../exec/heldMaterials.ts';
import { gatherSmallMaterials, matchWriting, smallStages } from '../exec/small/flow.ts';
import { writeChapters as writeSmallChapters } from '../exec/small/chapterWriter.ts';
import { announce, gatherMaterials, stillValid, type MaterialContext } from '../exec/materials.ts';
import { correctStated, gatherStated, type StatedChange } from '../exec/statedFacts.ts';
import { reusableDraft } from '../exec/reuse.ts';
import { stagesFromDag } from '../exec/sourceDag.ts';
import type { HarnessContext, HarnessParams } from './context.ts';
import { buildSchemaPrompt } from './prompts.ts';
import type { HarnessRun } from './runState.ts';

/** 分章写作在共用上下文之外还需要的输入 */
export interface ChapterInput {
  history: HarnessParams['history'];
  checkpoint: HarnessParams['checkpoint'];
  matchedSkills: SkillDefinition[];
  skipDag: boolean;
  disabledSet: Set<string>;
}

/** 沿用定稿导出：不需要路由和取材。默认只换格式；带 editFinal 时先在定稿上做局部修改 */
export async function exportFinalDraft(
  { params, prompt, settings, emit, signal, docs }: Pick<HarnessContext, 'params' | 'prompt' | 'settings' | 'emit' | 'signal' | 'docs'>,
  run: HarnessRun,
  { history, checkpoint, exportAs }: Pick<ChapterInput, 'history' | 'checkpoint'> & { exportAs: FileFormat[] },
): Promise<void> {
  // 含业务系统数据的定稿不落盘，重启后重试会走到这里
  if (!checkpoint?.draft) throw new Error('上一份定稿已失效，请重新发送原来的写作要求');
  const [format, ...extras] = exportAs;
  const statedAt = docs.length + (checkpoint.materials?.docs.length ?? 0);
  let sourceDocs = [...docs, ...(checkpoint.materials?.docs ?? []), ...(checkpoint.stated?.doc ? [checkpoint.stated.doc] : [])];
  let draft = checkpoint.draft;
  let editNote: string | undefined;
  let corrected: StatedChange[] | undefined;
  if (params.editFinal) {
    const edited = await editFinal({ prompt, history, draft, docs: sourceDocs, confirmed: params.editFinal.confirmed, settings, endpoint: run.baseEndpoint,
      emit, signal, record: (u, endpoint, tier) => run.recordUsage(endpoint, tier, u) });
    if (edited.kind === 'held') {
      // 没有改动就不出文件，按普通回答结束
      emit({ type: 'route', intent: 'document_qa', tier: run.activeTier, provider: run.activeEndpoint.provider, modelId: run.activeEndpoint.modelId,
        reason: '核实后没有修改定稿', matchedSkills: [], matchedBuiltinSkills: [], durationMs: 0 });
      emit({ type: 'text_delta', delta: edited.message });
      if (edited.suggestion) emit({ type: 'suggestions', items: [edited.suggestion] });
      run.emitDone(1);
      return;
    }
    ({ draft, note: editNote, corrected } = edited);
  }
  if (isPage(draft)) {
    emit({ type: 'route', intent: 'artifact_creation', tier: run.activeTier, provider: run.activeEndpoint.provider, modelId: run.activeEndpoint.modelId,
      reason: '在上一份网页上局部修改', matchedSkills: [], matchedBuiltinSkills: [], durationMs: 0 });
    emit({ type: 'artifact', artifact: await exportPage(draft) });
    // 网页没有分章定稿，换不了格式；用户同时要了别的格式时说清楚
    const other = formatsIn(prompt).kinds.filter((k) => k !== 'html').map((k) => FORMAT_NAME[FILE_FORMAT[k]]);
    emit({ type: 'text_delta', delta: editNote + (other.length ? '\n这次只改了网页，没有导出 ' + other.join('、') + '；需要的话请再说一次。' : '') });
    run.emitDone(1);
    return;
  }
  const plan = { ...JSON.parse(draft.slice(draft.indexOf('\n') + 1)).plan, format, extras };
  emit({ type: 'route', intent: 'artifact_creation', tier: run.activeTier, provider: run.activeEndpoint.provider, modelId: run.activeEndpoint.modelId,
    reason: editNote ? '在上一份定稿上局部修改' : '沿用上一份定稿，只换格式', matchedSkills: [], matchedBuiltinSkills: [], durationMs: 0 });
  const stated = corrected && checkpoint.stated ? correctStated(checkpoint.stated, corrected) : undefined;
  // 引用来源列的也是更正后的说明
  if (stated?.doc) sourceDocs = sourceDocs.map((d, i) => (i === statedAt ? stated.doc! : d));
  // 改过的定稿等文件出来之后才写回断点：中途失败重试时，仍从没改过的定稿开始
  let latest = draft;
  const steps = await writeChapters({
    plan, prompt, docs: sourceDocs, settings, endpoint: run.baseEndpoint, emit, signal, exportOnly: true, editNote,
    draft, save: editNote ? (s) => { latest = s; } : params.saveDraft, context: '',
    remaining: () => (params.tokenLimit ?? chapterBudget(plan).maxTokens) - run.totalUsage.totalTokens,
    record: (u, endpoint, tier) => run.recordUsage(endpoint, tier, u),
  });
  if (stated) Object.assign(checkpoint, { stated, corrected });
  if (editNote) params.saveDraft?.(latest);
  run.emitDone(steps);
}

/** 适合分章写作就执行并返回 true；不适合返回 false，由主循环处理 */
export async function runChapterDelivery(
  ctx: HarnessContext,
  run: HarnessRun,
  { history, checkpoint, matchedSkills, skipDag, disabledSet }: ChapterInput,
): Promise<boolean> {
  const { prompt, settings, contextConfig, emit, signal, enterpriseAssets, workbookId, session, tables, docs, promptSkills, routeDecision, enabledTools, cognitiveBlocks, params } = ctx;
  const asked = withoutContinue(prompt);
  // 有资料 + 交付讲稿/报告：按原文写作 DAG 的节点配置分步执行；未匹配则用普通分章写作
  const source = matchWriting(settings, { prompt: asked, docs, tables: tables.length, maxSteps: settings.maxSteps, disabled: skipDag });
  // 小模型写作流程依附原文写作 DAG：DAG 没匹配上时仍走原流程
  const small = settings.writingFlow === 'small' && Boolean(source);
  const plan = source?.plan ?? writingPlan(prompt, docs, tables.length, settings.maxSteps);
  if (plan && !matchedSkills.some(s => !s.builtIn) && routeDecision.workflow === 'artifact_creation' && enabledTools.includes('create_artifact') &&
      !isWriteBlockedInCompare('create_artifact')) {
    // 先取材、再写作：各来源的素材与附件合成同一份资料清单，写作器不区分来源
    const sourcing: MaterialContext | undefined = plan.gather && {
      kinds: plan.gather, isolated: enterpriseAssets === 'none', prompt, docs, settings, endpoint: settings.lightweight, toolEndpoint: run.baseEndpoint,
      workbookId, workbookName: session?.fileName, tables, disabledTables: [...disabledSet], schema: buildSchemaPrompt(tables, contextConfig?.tableNotes),
      worldIds: contextConfig?.desktopWorldIds, emit, signal, queryLog: params.queryLog,
      record: (u, endpoint, tier) => run.recordUsage(endpoint, tier, u),
    };
    let materials = sourcing && checkpoint?.materials;
    if (sourcing && materials?.docs.length && await stillValid(materials, sourcing)) announce(materials, sourcing);
    else if (sourcing) {
      const outdated = materials;
      materials = await (small ? gatherSmallMaterials : gatherMaterials)(sourcing);
      if (materials.held) {
        // 材料不够：不写也不出文件，按普通回答结束，等用户决定
        emit({ type: 'route', intent: 'document_qa', tier: run.activeTier, provider: run.activeEndpoint.provider, modelId: run.activeEndpoint.modelId,
          reason: '材料不够，先请用户决定', matchedSkills: [], matchedBuiltinSkills: [], durationMs: 0 });
        emit({ type: 'text_delta', delta: heldMessage(materials.held) });
        emit({ type: 'suggestions', items: [CONTINUE] });
        run.emitDone(1);
        return true;
      }
      if (checkpoint) {
        // 素材换了，据旧素材提取的要点和章节就不能续用
        if (outdated || materials.docs.length) checkpoint.draft = undefined;
        // 存进断点：重试和追问重做不必重新取材；失败的取材不存，重试时再取
        checkpoint.materials = materials.docs.length ? materials : undefined;
      }
    }
    // 提问里顺带说明的情况单独列为一份资料；没有别的资料时整篇都按提问写，不需要区分
    const sources = [...docs, ...(materials?.docs ?? [])];
    const notes = [...(materials?.notes ?? [])];
    if (sources.length && !small) {
      const before = checkpoint?.stated?.doc?.fullText;
      const { stated, failed } = await gatherStated({ prompt: asked, previous: checkpoint?.stated, endpoint: settings.lightweight, settings, emit, signal,
        record: (u, endpoint, tier) => run.recordUsage(endpoint, tier, u) });
      if (failed) notes.push('没能识别提问里说明的情况，其中的内容没有单独标明是用户提供的');
      if (checkpoint) {
        const old = { ...checkpoint };
        checkpoint.stated = stated;
        // 只是多说了几件事：要点续用，大纲按新情况重列，不受影响的章节可以照搬。原来的说法变了才全部作废
        if (stated.doc?.fullText !== before) checkpoint.draft = reusableDraft(old, checkpoint, true);
      }
      if (stated.doc) sources.push(stated.doc);
    }
    const steps = await (small ? writeSmallChapters : writeChapters)({
      cacheEvidence: enterpriseAssets !== 'none',
      isolated: enterpriseAssets === 'none',
      plan, prompt: asked, docs: sources, sourceNotes: notes, settings, endpoint: run.baseEndpoint, emit, signal,
      stages: source && (small ? smallStages : stagesFromDag)(source.dag, settings, run.baseEndpoint), draft: checkpoint?.draft, save: params.saveDraft,
      context: [ctx.reading?.slice(0, 1800), params.previous?.slice(0, 1500), cognitiveBlocks.stableHeader, cognitiveBlocks.dynamicMemoryBlock,
        enterpriseAssets === 'none' ? '' : params.rollingSummary,
        ...history.slice(-2).map(h=>h.content.slice(-500))].filter(Boolean).join('\n').slice(0,3000),
      feedback: params.feedback,
      // 用户改过的内置技能在分章路径同样生效
      rules: promptSkills.filter(s => s.overriddenBuiltIn).map(s => s.instructions).join('\n\n'),
      remaining: () => (params.tokenLimit ?? chapterBudget(plan).maxTokens) - run.totalUsage.totalTokens,
      record: (u, endpoint, tier) => run.recordUsage(endpoint, tier, u),
    });
    run.emitDone(steps);
    return true;
  }
  return false;
}
