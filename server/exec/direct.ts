/**
 * L1 Direct：单轮模型调用，不启动 Agent Loop，不加载 MCP/业务工具，
 * 只使用轻量上下文（最近 4 轮压缩历史 + Soul/Taste 稳定头，不含全量记忆与组织知识）。
 */
import type { GatewaySettings, StreamEvent, TableProfile, TokenUsage, UploadedDocumentContext } from '../../src/shared/types.ts';
import { limitMs } from '../../src/shared/executionLimits.ts';
import { writingForCall, buildDirectHeader } from '../cognition.ts';
import { type GatewayTurnMessage, invokeGatewayModel } from '../gateway.ts';
import { DIRECT_SYSTEM_PROMPT, parseDirectProtocol } from './router.ts';
import type { DirectProtocolResult } from './router.ts';
import { claimsDone, promisesWork } from './workClaims.ts';
import { asksGeneral, asksUserForRecords, NO_LOOKUP, statesPlantRecords, unsupportedFigures } from '../world/planAnswer.ts';

const PLAIN_SYSTEM_PROMPT =
  '你是 AgentPod 的 C-Agent。请用简洁、准确的简体中文直接回答用户（用户指定其他语言时除外）。无法确定的内容请明确说明，不要编造。';

const DIRECT_HISTORY_TURNS = 4;
const HISTORY_CHARS = 400;
const HEADER_CHARS = 600;

function compactHistory(history: { role: 'user' | 'assistant'; content: string }[]): GatewayTurnMessage[] {
  return history.slice(-DIRECT_HISTORY_TURNS).map((h) => {
    const stripped = h.content.replace(/```[\s\S]*?```/g, '[已展示内嵌组件]');
    return {
      role: h.role,
      text: stripped.length > HISTORY_CHARS ? `${stripped.slice(0, HISTORY_CHARS)}…` : stripped,
    };
  });
}

function streamText(text: string, emit: (ev: StreamEvent) => void) {
  const size = 18;
  for (let i = 0; i < text.length; i += size) emit({ type: 'text_delta', delta: text.slice(i, i + size) });
}

export interface DirectResult extends DirectProtocolResult {
  usage?: TokenUsage;
  /** 本次 Direct 发起的模型调用次数 */
  modelCalls: number;
  /** 首个可见输出（回答首段）的相对耗时；target!=complete 时为空 */
  firstOutputMs?: number;
}

/**
 * allowRoute=true：未被规则命中的请求，让模型同时完成「判断 + 回答」（单次调用）。
 * allowRoute=false：规则已判定为 Complete，模型只负责回答。
 * 注意：网关目前为非流式调用，text_delta 在拿到完整回复后分块推送；
 * 后续网关支持原生流式时，只需把这里的分块替换为透传即可进一步降低首字延迟。
 */
export async function runDirect(params: {
  prompt: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  rollingSummary?: string;
  settings: GatewaySettings;
  tables: TableProfile[];
  docs: UploadedDocumentContext[];
  isolated?: boolean;
  allowRoute: boolean;
  capabilities?: string;
  conflict?: boolean;
  emit: (ev: StreamEvent) => void;
  startedAt: number;
  signal?: AbortSignal;
  /** 接入了业务系统，Native 可以去查 */
  worlds?: boolean;
}): Promise<DirectResult> {
  const { prompt, history, rollingSummary, settings, tables, docs, allowRoute, emit, startedAt } = params;

  // 按行取、不在句子中间切开；手写 / 内置规范优先（见 buildDirectHeader）
  const header = params.isolated ? '' : buildDirectHeader(HEADER_CHARS, prompt);
  const summarySection = rollingSummary?.trim()
    ? `【更早对话滚动摘要】\n${rollingSummary.trim()}`
    : '';
  const ctxLine =
    tables.length + docs.length > 0
      ? `当前会话已载入：${tables.length} 张数据表（${tables.map((t) => t.tableName).slice(0, 5).join('、') || '无'}）、${docs.length} 份文档（${docs.map((d) => d.fileName).slice(0, 5).join('、') || '无'}）。\n` +
        // 这里只给了名称：模型若不知道自己看不到内容，就会凭名称编造数据和结论
        '注意：你在这里只能看到上述名称，看不到这些表/文档的任何内容，也没有查询工具。凡是涉及表/文档内容、数据统计或分析的问题，选择 fixed 或 workflow，绝不要自己编造数据、数字或结论。'
      : '';
  const systemInstruction = [allowRoute ? DIRECT_SYSTEM_PROMPT : PLAIN_SYSTEM_PROMPT, ctxLine, allowRoute && params.capabilities, header, summarySection]
    .filter(Boolean)
    .join('\n\n');

  const deadline=allowRoute ? AbortSignal.timeout(limitMs('route',settings.timeouts)) : undefined;
  const resp = await invokeGatewayModel({
    writing: params.isolated ? undefined : writingForCall(prompt, 'direct'),
    endpoint: settings.lightweight,
    timeouts: settings.timeouts,
    tier: 'lightweight',
    systemInstruction,
    messages: [...compactHistory(history), { role: 'user', text: prompt }],
    allowTools: false,
    maxOutputTokens: allowRoute ? 1200 : 2048,
    signal: deadline && params.signal ? AbortSignal.any([deadline,params.signal]) : deadline ?? params.signal,
    jsonMode: allowRoute,
  });

  let parsed: DirectProtocolResult = allowRoute ? parseDirectProtocol(resp.text) : { target: 'complete' as const, text: (resp.text || '').trim() };
  // 复合任务不得由看不到附件或工具的 Direct 越权答复。
  if(parsed.decision?.task_type==='explore' && parsed.decision.confidence<.6 && !parsed.decision.needs_approval)
    parsed={...parsed,target:'native',text:''};
  if(params.conflict && !parsed.decision)parsed={target:'native',text:''};
  if(params.conflict && parsed.target==='complete' && parsed.decision?.task_type!=='clarify')
    parsed={target:'native',text:''};
  // Direct 改不了文稿、出不了文件，也不会启动后台任务：说做了或会去做，就交给能执行的一层
  if (parsed.target === 'complete' && (claimsDone(parsed.text) || (parsed.decision?.task_type !== 'clarify' && promisesWork(parsed.text))))
    parsed = { ...parsed, target: 'native', text: '' };
  // Direct 查不了业务系统：写出了对话里没有的工厂数值，或反过来向用户要数据，就交给能查数的一层
  const given = [prompt, ...history.map((h) => h.content), rollingSummary ?? ''].join('\n');
  if (params.worlds && parsed.target === 'complete' && !asksGeneral(prompt) && !NO_LOOKUP.test(prompt) &&
      (asksUserForRecords(parsed.text) || (statesPlantRecords(parsed.text, given) && unsupportedFigures(parsed.text, given))))
    parsed = { ...parsed, target: 'native', text: '' };
  let firstOutputMs: number | undefined;
  if (parsed.target === 'complete' && parsed.text) {
    firstOutputMs = Date.now() - startedAt;
    streamText(parsed.text, emit);
  }
  return { ...parsed, usage: resp.usage, modelCalls: 1, firstOutputMs };
}
