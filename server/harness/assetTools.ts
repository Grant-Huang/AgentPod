/** 改动技能、工作流与认知的工具调用。各函数自行发出事件并把结果写回对话，失败不外抛。 */
import type { DagNodeSpec, MemoryCategory, ModelEndpointConfig, SkillToolId } from '../../src/shared/types.ts';
import { proposeSoulUpdate, upsertMemoryEntry } from '../cognition.ts';
import { compileDagWithLLM, saveDagWithGovernance, updateExistingDag } from '../dagEngine.ts';
import type { getWorkbookSession } from '../excelToSql.ts';
import { importSkillFromSkillsSh, installCustomSkill, updateExistingSkill } from '../skills.ts';
import type { ToolCallContext } from './toolContext.ts';

/** 注册自定义技能 */
export async function runInstallSkillCall(ctx: ToolCallContext): Promise<void> {
  const { call, stepCount, emit, conversation } = ctx;
  const t0 = Date.now();
  const skillName = String(call.args.name || '自定义技能');
  const toolTraceId = `trace_skill_install_${stepCount}_${Date.now()}_${Math.random()}`;
  emit({
    type: 'tool_call',
    step: stepCount,
    traceId: toolTraceId,
    tool: 'install_skill',
    purpose: `正在注册自定义技能：${skillName}`,
  });

  try {
    const newSkill = installCustomSkill({
      name: skillName,
      description: String(call.args.description || '自动安装的自定义工作流技能'),
      triggers: Array.isArray(call.args.triggers)
        ? call.args.triggers.map(String)
        : [skillName],
      instructions: String(call.args.instructions || '按用户要求执行任务并返回清晰结构化输出。'),
      tools: Array.isArray(call.args.tools)
        ? (call.args.tools.map(String) as SkillToolId[])
        : ['create_artifact'],
      sourceLabel: '会话共创安装',
    });

    emit({ type: 'skill_installed', skill: newSkill });
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'install_skill',
      ok: true,
      detail: `已注册技能「${newSkill.name}」`,
      durationMs: Date.now() - t0,
    });

    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'install_skill',
      toolResult: { ok: true, skill: newSkill },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'install_skill',
      ok: false,
      error: msg,
      durationMs: Date.now() - t0,
    });
    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'install_skill',
      toolResult: { ok: false, error: msg },
    });
  }
}

/** 解析并导入 skills.sh 技能 */
export async function runImportSkillCall(ctx: ToolCallContext & {
  prompt: string;
  activeEndpoint: ModelEndpointConfig;
}): Promise<void> {
  const { call, stepCount, emit, conversation, prompt, activeEndpoint } = ctx;
  const t0 = Date.now();
  const queryOrUrl = String(call.args.queryOrUrl || prompt);
  const toolTraceId = `trace_skill_import_${stepCount}_${Date.now()}_${Math.random()}`;
  emit({
    type: 'tool_call',
    step: stepCount,
    traceId: toolTraceId,
    tool: 'import_skills_sh',
    modelId: activeEndpoint.modelId,
    purpose: `正在解析并导入 skills.sh 技能（${activeEndpoint.modelId}）`,
  });

  try {
    const imported = await importSkillFromSkillsSh({
      queryOrUrl,
      endpoint: activeEndpoint,
    });
    emit({ type: 'skill_installed', skill: imported.skill });
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'import_skills_sh',
      ok: true,
      detail: `${imported.originNote} -> 已安装「${imported.skill.name}」`,
      durationMs: Date.now() - t0,
    });
    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'import_skills_sh',
      toolResult: { ok: true, skill: imported.skill, originNote: imported.originNote },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'import_skills_sh',
      ok: false,
      error: msg,
      durationMs: Date.now() - t0,
    });
    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'import_skills_sh',
      toolResult: { ok: false, error: msg },
    });
  }
}

/** 修改已有技能 */
export async function runUpdateSkillCall(ctx: ToolCallContext): Promise<void> {
  const { call, stepCount, emit, conversation } = ctx;
  const t0 = Date.now();
  const skillId = String(call.args.skillId || '');
  const toolTraceId = `trace_skill_update_${stepCount}_${Date.now()}_${Math.random()}`;
  emit({
    type: 'tool_call',
    step: stepCount,
    traceId: toolTraceId,
    tool: 'update_skill',
    purpose: `正在调整技能配置：${skillId}`,
  });

  try {
    const updated = updateExistingSkill(skillId, {
      name: typeof call.args.name === 'string' ? call.args.name : undefined,
      description:
        typeof call.args.description === 'string' ? call.args.description : undefined,
      triggers: Array.isArray(call.args.triggers)
        ? call.args.triggers.map(String)
        : undefined,
      instructions:
        typeof call.args.instructions === 'string' ? call.args.instructions : undefined,
      tools: Array.isArray(call.args.tools)
        ? (call.args.tools.map(String) as SkillToolId[])
        : undefined,
    });
    if (!updated) {
      throw new Error(`未找到 ID 或名称为「${skillId}」的技能。`);
    }
    emit({ type: 'skill_installed', skill: updated });
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'update_skill',
      ok: true,
      detail: `已更新技能「${updated.name}」`,
      durationMs: Date.now() - t0,
    });
    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'update_skill',
      toolResult: { ok: true, skill: updated },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'update_skill',
      ok: false,
      error: msg,
      durationMs: Date.now() - t0,
    });
    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'update_skill',
      toolResult: { ok: false, error: msg },
    });
  }
}

/** 编译并保存工作流 */
export async function runCreateDagCall(ctx: ToolCallContext & {
  prompt: string;
  activeEndpoint: ModelEndpointConfig;
}): Promise<void> {
  const { call, stepCount, emit, conversation, prompt, activeEndpoint } = ctx;
  const t0 = Date.now();
  const dagName = String(call.args.name || '自定义 DAG 工作流');
  const toolTraceId = `trace_dag_create_${stepCount}_${Date.now()}_${Math.random()}`;
  emit({
    type: 'tool_call',
    step: stepCount,
    traceId: toolTraceId,
    tool: 'create_dag',
    purpose: `正在创建并持久化 DAG 工作流：${dagName}`,
  });

  try {
    let parsedNodes: DagNodeSpec[] | undefined;
    if (typeof call.args.nodesJson === 'string' && call.args.nodesJson.trim()) {
      const rawNodes = JSON.parse(call.args.nodesJson);
      if (Array.isArray(rawNodes)) parsedNodes = rawNodes as DagNodeSpec[];
    }

    const result =
      parsedNodes && parsedNodes.length > 0
        ? saveDagWithGovernance({
            name: dagName,
            description: String(call.args.description || dagName),
            triggers: Array.isArray(call.args.triggers)
              ? call.args.triggers.map(String)
              : [dagName],
            defaultWordBudget:
              Number.isFinite(Number(call.args.minWords)) &&
              Number.isFinite(Number(call.args.maxWords))
                ? {
                    min: Number(call.args.minWords),
                    max: Number(call.args.maxWords),
                  }
                : undefined,
            nodes: parsedNodes,
            sourceLabel: '会话共创 DAG',
          })
        : await compileDagWithLLM({
            sourceText: String(
              call.args.goalDescription || `${dagName}: ${call.args.description || prompt}`
            ),
            sourceLabel: '会话智能编译 DAG',
            endpoint: activeEndpoint,
          });

    emit({ type: 'dag_saved', dag: result.dag });
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'create_dag',
      ok: true,
      detail:
        result.governanceAction === 'replaced'
          ? `防重策略命中：已覆盖更新 DAG「${result.dag.name}」`
          : `已保存 DAG「${result.dag.name}」(${result.dag.nodes.length} 节点)`,
      durationMs: Date.now() - t0,
    });
    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'create_dag',
      toolResult: {
        ok: true,
        governanceAction: result.governanceAction,
        dag: result.dag,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'create_dag',
      ok: false,
      error: msg,
      durationMs: Date.now() - t0,
    });
    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'create_dag',
      toolResult: { ok: false, error: msg },
    });
  }
}

/** 修改已有工作流 */
export async function runUpdateDagCall(ctx: ToolCallContext): Promise<void> {
  const { call, stepCount, emit, conversation } = ctx;
  const t0 = Date.now();
  const dagId = String(call.args.dagId || '');
  const toolTraceId = `trace_dag_update_${stepCount}_${Date.now()}_${Math.random()}`;
  emit({
    type: 'tool_call',
    step: stepCount,
    traceId: toolTraceId,
    tool: 'update_dag',
    purpose: `正在更新 DAG 工作流：${dagId}`,
  });

  try {
    let parsedNodes: DagNodeSpec[] | undefined;
    if (typeof call.args.nodesJson === 'string' && call.args.nodesJson.trim()) {
      const rawNodes = JSON.parse(call.args.nodesJson);
      if (Array.isArray(rawNodes)) parsedNodes = rawNodes as DagNodeSpec[];
    }
    const hasBudget =
      Number.isFinite(Number(call.args.minWords)) &&
      Number.isFinite(Number(call.args.maxWords));

    const updated = updateExistingDag(dagId, {
      name: typeof call.args.name === 'string' ? call.args.name : undefined,
      description:
        typeof call.args.description === 'string' ? call.args.description : undefined,
      triggers: Array.isArray(call.args.triggers)
        ? call.args.triggers.map(String)
        : undefined,
      defaultWordBudget: hasBudget
        ? { min: Number(call.args.minWords), max: Number(call.args.maxWords) }
        : undefined,
      nodes: parsedNodes,
    });
    if (!updated) {
      throw new Error(`未找到 ID 或名称为「${dagId}」的 DAG 工作流。`);
    }

    emit({ type: 'dag_saved', dag: updated });
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'update_dag',
      ok: true,
      detail: `已更新 DAG「${updated.name}」`,
      durationMs: Date.now() - t0,
    });
    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'update_dag',
      toolResult: { ok: true, dag: updated },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'update_dag',
      ok: false,
      error: msg,
      durationMs: Date.now() - t0,
    });
    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'update_dag',
      toolResult: { ok: false, error: msg },
    });
  }
}

/** 沉淀长期记忆 */
export async function runSaveMemoryCall(ctx: ToolCallContext & {
  session: ReturnType<typeof getWorkbookSession> | null;
}): Promise<void> {
  const { call, stepCount, emit, conversation, session } = ctx;
  const t0 = Date.now();
  const memKey = String(call.args.key || '长期记忆');
  const memContent = String(call.args.content || '');
  const toolTraceId = `trace_mem_save_${stepCount}_${Date.now()}_${Math.random()}`;
  emit({
    type: 'tool_call',
    step: stepCount,
    traceId: toolTraceId,
    tool: 'save_memory',
    purpose: `正在沉淀长期记忆：${memKey}`,
  });
  try {
    const validCats = new Set(['fact', 'metric_def', 'preference', 'episodic']);
    const catRaw = String(call.args.category || 'fact');
    const scopeRaw = String(call.args.scope || 'global');
    const saved = upsertMemoryEntry({
      key: memKey,
      content: memContent,
      category: validCats.has(catRaw) ? (catRaw as MemoryCategory) : 'fact',
      scope: scopeRaw === 'workbook' ? 'workbook' : 'global',
      workbookId: scopeRaw === 'workbook' ? session?.workbookId : undefined,
      scopeRef: scopeRaw === 'workbook' ? session?.fileName : undefined,
      source: 'tool',
      confidence: 0.92,
    });
    emit({ type: 'memory_saved', entry: saved.entry, action: saved.action });
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'save_memory',
      ok: true,
      detail:
        saved.action === 'disputed'
          ? `发现冲突口径，已标记为「待裁决」(${saved.entry.key})`
          : saved.action === 'updated'
            ? `已合并刷新记忆「${saved.entry.key}」`
            : `已写入长期记忆「${saved.entry.key}」`,
      durationMs: Date.now() - t0,
    });
    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'save_memory',
      toolResult: {
        ok: true,
        action: saved.action,
        entry: saved.entry,
        conflictNote: saved.entry.conflictNote,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'save_memory',
      ok: false,
      error: msg,
      durationMs: Date.now() - t0,
    });
    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'save_memory',
      toolResult: { ok: false, error: msg },
    });
  }
}

/** 提出协作原则修改提案（只待审批，不直接生效） */
export async function runProposeSoulUpdateCall(ctx: ToolCallContext): Promise<void> {
  const { call, stepCount, emit, conversation } = ctx;
  const t0 = Date.now();
  const title = String(call.args.title || 'Soul 宪章微调建议');
  const toolTraceId = `trace_soul_prop_${stepCount}_${Date.now()}_${Math.random()}`;
  emit({
    type: 'tool_call',
    step: stepCount,
    traceId: toolTraceId,
    tool: 'propose_soul_update',
    purpose: `正在生成 Soul 宪章变更提案：${title}`,
  });
  try {
    const proposal = proposeSoulUpdate({
      title,
      rationale: String(call.args.rationale || '基于用户协作偏好建议'),
      patch: {
        identity: typeof call.args.identity === 'string' ? call.args.identity : undefined,
        addPrinciple:
          typeof call.args.addPrinciple === 'string' ? call.args.addPrinciple : undefined,
        removePrinciple:
          typeof call.args.removePrinciple === 'string'
            ? call.args.removePrinciple
            : undefined,
        addBoundary:
          typeof call.args.addBoundary === 'string' ? call.args.addBoundary : undefined,
      },
    });
    emit({ type: 'soul_proposed', proposal });
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'propose_soul_update',
      ok: true,
      detail: `已创建 Soul 提案「${proposal.title}」（需在设置中批准后生效）`,
      durationMs: Date.now() - t0,
    });
    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'propose_soul_update',
      toolResult: { ok: true, proposal },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'propose_soul_update',
      ok: false,
      error: msg,
      durationMs: Date.now() - t0,
    });
    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'propose_soul_update',
      toolResult: { ok: false, error: msg },
    });
  }
}
