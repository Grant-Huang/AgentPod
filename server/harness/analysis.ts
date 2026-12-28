/** 分析分段路径：先取数并检查，再单独写分析，不进工具循环。判断和写法见 exec/analysisSplit.ts。 */
import type { SkillDefinition } from '../../src/shared/types.ts';
import { throwIfAborted } from '../exec/abort.ts';
import { analysisBackground, analysisSources, asksAnalysis, canvasMaterial, writeAnalysis, type AnalysisCall } from '../exec/analysisSplit.ts';
import { buildManifest } from '../exec/evidenceManifest.ts';
import { CONTINUE, heldMessage, withoutContinue } from '../exec/heldMaterials.ts';
import { gatherMaterials, NoMaterialsError, type Materials } from '../exec/materials.ts';
import { describeToday } from '../clock.ts';
import { invokeGatewayModel } from '../gateway.ts';
import { nativeRuntime } from '../thinking.ts';
import { hasConfiguredWorlds } from '../world/index.ts';
import type { HarnessContext, HarnessParams } from './context.ts';
import { finishRun } from './finalAnswer.ts';
import { buildSchemaPrompt } from './prompts.ts';
import type { HarnessRun, SqlRow } from './runState.ts';

/** 附件更长时，原流程可以按需翻阅，不整篇塞进一次分析 */
const MAX_DOC_CHARS = 14_000;

/** 适合分段就执行并返回 true；不适合，或发现没有相关数据可读时返回 false，由主循环处理 */
export async function runSplitAnalysis(
  ctx: HarnessContext,
  run: HarnessRun,
  { history, matchedSkills, disabledSet }: { history: HarnessParams['history']; matchedSkills: SkillDefinition[]; disabledSet: Set<string> },
): Promise<boolean> {
  const { prompt, settings, contextConfig, emit, signal, enterpriseAssets, workbookId, session, tables, docs, promptSkills, routeDecision, cognitiveBlocks, params } = ctx;
  const asked = withoutContinue(prompt);
  if (!settings.splitAnalysis || enterpriseAssets === 'none' || ctx.deviceList || params.checkpoint || !asksAnalysis(asked)) return false;
  if (!['excel_sql_analysis', 'document_qa', 'general_qa'].includes(routeDecision.workflow) || matchedSkills.some((s) => !s.builtIn)) return false;
  if (docs.reduce((n, d) => n + d.fullText.length, 0) > MAX_DOC_CHARS) return false;
  const kinds = analysisSources({ prompt: asked, tables: tables.length, docs: docs.length, worlds: hasConfiguredWorlds(), desktop: contextConfig?.desktopWorldIds !== undefined });
  if (!kinds.length) return false;

  const canvas = canvasMaterial(contextConfig);
  const own = [...docs, ...(canvas ? [canvas] : [])];
  const background = analysisBackground(history, asked);
  let materials: Materials;
  try {
    materials = await gatherMaterials({
      kinds, isolated: false, prompt, background, docs: own, settings, endpoint: settings.lightweight, toolEndpoint: run.baseEndpoint,
      workbookId, workbookName: session?.fileName, tables, disabledTables: [...disabledSet], schema: buildSchemaPrompt(tables, contextConfig?.tableNotes),
      worldIds: contextConfig?.desktopWorldIds, emit, signal, queryLog: params.queryLog,
      record: (u, endpoint, tier) => run.recordUsage(endpoint, tier, u),
    });
  } catch (error) {
    throwIfAborted(signal);
    if (!(error instanceof NoMaterialsError)) throw error;
    // 没有相关数据可读：可能是普通问题，交回原流程
    if (!error.missing.length) return false;
    emit({ type: 'text_delta', delta: '必需的数据没有取到，这次没有做分析：\n\n' + error.missing.map((x) => '- ' + x).join('\n') + '\n\n请先补数据，或换一个范围再提问。' });
    run.emitDone(1);
    return true;
  }
  if (materials.held) {
    emit({ type: 'text_delta', delta: heldMessage(materials.held, '分析') });
    emit({ type: 'suggestions', items: [CONTINUE] });
    run.emitDone(1);
    return true;
  }

  const all = [...own, ...materials.docs];
  const call: AnalysisCall = async ({ systemInstruction, text, status }) => {
    const once = async () => {
      const { activeEndpoint: endpoint, activeTier: tier } = run;
      const traceId = 'analysis_' + Date.now() + '_' + run.stepCount++;
      const start = Date.now();
      emit({ type: 'step', step: run.stepCount, maxSteps: 2, phase: 'synth', traceId, modelId: endpoint.modelId, runtime: nativeRuntime(endpoint, tier), status });
      try {
        // 全新的一次调用：不带取数对话，也不提供工具
        const r = await invokeGatewayModel({ endpoint, tier, signal, timeouts: settings.timeouts, allowTools: false, systemInstruction, messages: [{ role: 'user', text }] });
        run.recordUsage(endpoint, tier, r.usage);
        emit({ type: 'step_done', traceId, ok: Boolean(r.text.trim()), usage: r.usage, durationMs: Date.now() - start, detail: r.text.trim() ? '已完成' : '模型没有给出内容' });
        return r.text;
      } catch (error) {
        emit({ type: 'step_done', traceId, ok: false, durationMs: Date.now() - start, detail: '模型调用失败' });
        throw error;
      }
    };
    try {
      return await once();
    } catch (error) {
      throwIfAborted(signal);
      const reason = error instanceof Error ? error.message : String(error);
      if (!run.tryEscalate('provider_error', '写分析时模型调用失败：' + reason)) throw error;
      return once();
    }
  };
  const { text, cited } = await writeAnalysis({
    prompt: asked, docs: all, notes: materials.notes, background, call, signal,
    rules: [cognitiveBlocks.stableHeader, cognitiveBlocks.dynamicMemoryBlock,
      contextConfig?.customInstructions?.trim() && '会话规则：\n' + contextConfig.customInstructions.trim(),
      // 内置技能多是工具用法，这里只带用户改过的
      ...promptSkills.filter((s) => s.overriddenBuiltIn).map((s) => s.instructions),
      '当前时间：' + describeToday()].filter(Boolean).join('\n\n'),
  });
  emit({ type: 'evidence_manifest', manifest: buildManifest({ docs: all, prompt: asked, citing: true, cited }) });

  // 表格查询结果照旧附在回答下面，由收尾步骤画图或列表
  const sql = materials.docs.filter((d) => d.data?.kind === 'sql');
  const table = (cited.find((d) => sql.includes(d)) ?? sql[0])?.data?.tables?.[0];
  if (table) {
    run.lastSqlColumns = table.columns;
    run.lastSqlRows = table.rows.map((r) => Object.fromEntries(table.columns.map((c, i) => [c, r[i]])) as SqlRow);
  }
  run.sqlExecutions = sql.length;
  run.finalAnswerText = text;
  await finishRun(ctx, run, history);
  return true;
}
