/**
 * 原文写作 DAG：长附件写讲稿、报告时，按节点配置执行“通读 → 要点 → 关系 → 大纲（审核）→ 分章（审核）”。
 *
 * 节点只负责配置（模型档位、思考强度、是否审核、附加要求），执行复用分章写作器
 * （chapterWriter.ts），因此断点续写、预算和返工逻辑只有一份。
 */
import type { DagNodeSpec, DagWorkflowDefinition, GatewaySettings, ModelEndpointConfig, UploadedDocumentContext } from '../../src/shared/types.ts';
import { getEnabledDags } from '../dagEngine.ts';
import { WEB_MATERIAL_CHARS, writingPlan } from './documentPlan.ts';
import type { Stage, Stages } from './chapterWriter.ts';

export const SOURCE_WRITING_DAG_ID = 'dag-source-writing';
/** 附件超过这个长度才走原文写作流水线；与分章写作判定“长资料”的阈值一致 */
export const SOURCE_WRITING_MIN_CHARS = 14_000;

const docsLength = (docs: UploadedDocumentContext[]) => docs.reduce((n, d) => n + d.fullText.length, 0);

/**
 * 按“附件长度或联网取材 + 交付意图”匹配。提问里点名了某个原文写作 DAG 时不要求长度。
 * 返回的 plan 带 audit（素材字符数，联网素材按上限估），供预算和耗时预估把通读与审核算进去。
 */
export function matchSourceWriting(p: {
  prompt: string;
  docs: UploadedDocumentContext[];
  tables: number;
  maxSteps?: number;
  /** 设置里关了 DAG，或本次不允许使用企业资产 */
  disabled?: boolean;
}) {
  if (p.disabled) return;
  const plan = writingPlan(p.prompt, p.docs, p.tables, p.maxSteps);
  // 审核看写作任务，不看素材来源：有附件或要联网取材都可以
  if (!plan || (!p.docs.length && !plan.web)) return;
  const lower = p.prompt.toLowerCase();
  const candidates = getEnabledDags().filter((d) => d.nodes.some((n) => n.role === 'source_sections'));
  const named = candidates.find((d) => lower.includes(d.id.toLowerCase()) || lower.includes(d.name.toLowerCase()));
  const chars = docsLength(p.docs) + (plan.web ? WEB_MATERIAL_CHARS : 0);
  const long = plan.web || chars > SOURCE_WRITING_MIN_CHARS;
  const dag = named ?? (long
    // 自建的（通常是改了模型或思考强度的副本）按触发词优先，否则用内置的
    ? candidates.find((d) => !d.builtIn && d.triggers.some((t) => t.length >= 2 && lower.includes(t.toLowerCase())))
      ?? candidates.find((d) => d.id === SOURCE_WRITING_DAG_ID)
    : undefined);
  return dag ? { dag, plan: { ...plan, audit: chars } } : undefined;
}

/** 把节点配置换成写作器的分步设置：轻量档用 Native 模型位，强推理档用强模型位 */
export function stagesFromDag(dag: DagWorkflowDefinition, settings: GatewaySettings, base: ModelEndpointConfig): Stages {
  const endpointFor = (tier: DagNodeSpec['tier'], thinking?: DagNodeSpec['thinking']): ModelEndpointConfig => {
    const endpoint = tier === 'escalation' ? settings.escalation : base;
    return thinking ? { ...endpoint, thinking } : endpoint;
  };
  const stage = (role: DagNodeSpec['role']): Stage | undefined => {
    const node = dag.nodes.find((n) => n.role === role);
    if (!node) return undefined;
    return {
      endpoint: endpointFor(node.tier, node.thinking),
      tier: node.tier,
      instruction: node.promptTemplate,
      review: node.review && { endpoint: endpointFor(node.review.tier, node.review.thinking), tier: node.review.tier },
    };
  };
  const sections = stage('source_sections')!;
  // 要点提取和大纲是写作器的必经步骤：自建流程删了节点时沿用分章节点的模型
  const fallback: Stage = { endpoint: sections.endpoint, tier: sections.tier };
  return {
    gist: stage('source_gist'),
    cards: stage('source_cards') ?? fallback,
    relations: stage('source_relations'),
    storyline: stage('source_storyline'),
    outline: stage('source_outline') ?? fallback,
    sections,
  };
}
