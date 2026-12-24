/** 每一步开始前的安排：处于哪个阶段、给模型哪些工具、系统提示词写什么。 */
import type { IntentKind, SkillToolId } from '../../src/shared/types.ts';
import { listAllDags } from '../dagEngine.ts';
import { FILE_FORMAT, deliveryPhase, documentBrief } from '../exec/documentPlan.ts';
import { pptxRequestHint } from '../pptxRequest.ts';
import type { HarnessContext } from './context.ts';
import { buildHarnessSystemPrompt } from './prompts.ts';
import type { HarnessRun } from './runState.ts';

export interface StepPlan {
  /** prepare 正常；write 资料预算用完，该写文件；finish 只剩最后生成 */
  phase: ReturnType<typeof deliveryPhase>;
  stepTools: SkillToolId[];
  systemInstruction: string;
}

/** 界面上显示的步骤说明 */
export function describeModelAction(workflow: IntentKind, stepNum: number, hasSql: boolean): string {
  switch (workflow) {
    case 'excel_sql_analysis':
      return !hasSql ? '正在编排并生成数据查询' : '正在研判查询结果并编排分析';
    case 'news_search':
      return stepNum === 1 ? '正在编排联网检索词' : '正在整理检索信息并回答';
    case 'document_qa':
      return '正在解析文档并提炼结论';
    case 'artifact_creation':
      return '正在编排并生成文档产物';
    case 'session_summary':
      return '正在整理历史会话并提炼总结';
    case 'custom_skill':
      return '正在按匹配技能编排执行';
    case 'general_qa':
    default:
      return '正在推理与组织回答';
  }
}

/** 步数用完后是否还要多走一步只出看板 */
export function needsBoardStep(ctx: HarnessContext, run: HarnessRun): boolean {
  const { routeDecision, enabledTools } = ctx;
  return (
    !run.boardStep &&
    routeDecision.workflow === 'excel_sql_analysis' &&
    enabledTools.includes('emit_report_ui') &&
    run.lastSqlRows.length > 0 &&
    !run.emittedSurface &&
    !run.emittedArtifact &&
    run.brokenBoards < 2
  );
}

/** 本步提供的工具。每步只声明下一步能用的，避免在发现来源时重复发送文件、报表等大段 schema。 */
function stepToolsFor(ctx: HarnessContext, run: HarnessRun, phase: StepPlan['phase']): SkillToolId[] {
  const { tables, routeDecision, enabledTools, deviceList } = ctx;
  return enabledTools.filter((t) => {
    if (deviceList) {
      if (t === 'world_list') return run.deviceStage === 'list';
      if (t === 'world_describe') return run.deviceStage !== 'list';
      if (t === 'world_observe' || t === 'world_query' || t === 'record_gap') return run.deviceStage === 'read' || run.deviceStage === 'present';
      if (t === 'emit_report_ui') return run.deviceStage === 'present' && !run.emittedSurface && run.brokenBoards < 2;
      return false;
    }
    if (phase !== 'prepare' && t !== 'create_artifact') return false;
    if (run.boardStep) return t === 'emit_report_ui';
    if (t === 'emit_report_ui') {
      if (run.emittedSurface || run.brokenBoards > 1) return false;
      if (routeDecision.workflow === 'excel_sql_analysis' && tables.length > 0 && run.lastSqlRows.length === 0 && run.stepCount === 1) {
        return false;
      }
    }
    return true;
  });
}

/** 安排下一步 */
export function planStep(ctx: HarnessContext, run: HarnessRun): StepPlan {
  const { prompt, contextConfig, enterpriseAssets, tables, docs, enabledSkills, promptSkills, routeDecision, outputs, pptxRequest, fixedBrand, cognitiveBlocks, deviceList, longDelivery, params } = ctx;
  const allSkillsSummary =
    routeDecision.workflow === 'custom_skill'
      ? [
          '### 技能列表',
          ...enabledSkills.map(
            (s) => `- id: "${s.id}" | 名称: ${s.name} | 工具: [${s.tools.join(', ')}]`
          ),
          '### DAG 工作流列表',
          ...listAllDags().map(
            (d) =>
              `- id: "${d.id}" | 名称: ${d.name} | 状态:${d.enabled ? '启用' : '停用'} | 节点: [${d.nodes.map((n) => n.name).join(' -> ')}]`
          ),
        ].join('\n')
      : undefined;

  const phase = longDelivery ? deliveryPhase(run.totalUsage.totalTokens, params.tokenLimit ?? 80000) : 'prepare';
  const stepTools = stepToolsFor(ctx, run, phase);

  const systemInstruction = buildHarnessSystemPrompt({
    tools: stepTools,
    tables,
    docs: pptxRequest?.docs ?? (phase === 'finish' ? [] : docs),
    queryText: prompt,
    workflow: routeDecision.workflow,
    matchedSkills: promptSkills,
    contextConfig,
    allSkillsSummary,
    handoffContext: [
      params.handoffContext,
      run.escalated
        ? '已从轻量模型熔断升级，请严谨检查参数、SQLite 表名/列名与生成工具参数，准确完成任务。'
        : undefined,
    ]
      .filter(Boolean)
      .join('\n\n') || undefined,
    cognitiveStableHeader: cognitiveBlocks.stableHeader,
    cognitiveMemoryBlock: cognitiveBlocks.dynamicMemoryBlock,
    rollingSummary: enterpriseAssets === 'none' ? undefined : params.rollingSummary,
  }) + (deviceList ? '\n当前只做设备明细。先列出来源，再确认可用操作，然后只读查询。已有结果就用 emit_report_ui 输出 table，说明来源、时间和覆盖范围。缺失字段标明未提供，无数据则说明原因，不编造。用户可选「加入工作桌面」，不要声称已创建或启用桌面。' : '') + (phase === 'prepare' ? '' : phase === 'write' ? '\n资料准备预算已用完，现在调用 create_artifact 生成文件，标明资料缺口。' : '\n立即生成精简完整文件并结束。\n' + documentBrief(docs, 2000))
    + (outputs.length > 1 ? `\n用户要多种格式：${outputs.filter((k) => k !== 'xlsx').map((k) => FILE_FORMAT[k]).join('、')}。每种各调用一次 create_artifact，内容保持一致。${outputs.includes('xlsx') ? '这个流程不能生成 Excel 文件，请在回复里如实说明。' : ''}` : '')
    + (run.boardStep ? '\n查询步数已用完。现在用 emit_report_ui 一次写全看板，或直接用文字回答；数字只用上面已查到的结果，没查到的写明“未查到”。' : '')
    + (pptxRequest ? `\n## 本次 PPTX 交付要求\n${pptxRequestHint(pptxRequest)}` : '')
    + (fixedBrand ? `\n本次工具使用 deck.cover、deck.body（恰好 ${fixedBrand} 个正文页）和 deck.closing，按原稿顺序填写，无需 layout。每页只使用该页的资料。每行最多三个区块，流程超过五步则分两行。用 cards 承载案例，用 flow 表达节点和关系，用 banner 写一句话。已有来源的指标与客户标志会自动放入同页。` : '');

  return { phase, stepTools, systemInstruction };
}
