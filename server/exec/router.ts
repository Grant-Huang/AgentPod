import type { RoutingRuleId } from '../../src/shared/routingReport.ts';
/**
 * Direct-first 路由：两段式。
 *
 * 1) fastRoute：纯确定性规则，0 次模型调用。命中即得到 complete / native / pi。
 * 2) 未命中时由 Direct 的「单次模型调用」同时完成：能答则直接答（Complete），
 *    否则只输出一行 `@@ROUTE native|pi | 确认语`（见 parseDirectProtocol）。
 *    因此「普通问答」始终只有 1 次模型调用，不存在单独的路由模型调用。
 */
import type { RouteTarget, TableProfile, UploadedDocumentContext } from '../../src/shared/types.ts';
import { MEMORY_SAVE_INTENT_RE, SOUL_UPDATE_INTENT_RE } from '../cognitionIntent.ts';

export interface FastRouteContext {
  prompt: string;
  tables: TableProfile[];
  docs: UploadedDocumentContext[];
  /** 自定义技能 / DAG 命中信息，由调用方预先计算后传入 */
  customSkillHit?: boolean;
  dagHit?: boolean;
  /** 是否配置了至少一个外部世界：配置了才有「该查世界」的说法，由调用方（orchestrator）传入 */
  worldsConfigured?: boolean;
}

export interface FastRouteResult {
  ruleId: RoutingRuleId;
  target: RouteTarget;
  reason: string;
}

// ── L3 Pi：只有「复杂自主执行」才命中，且必须同时具备开发/迭代验证特征 ──
const PI_STRONG = [
  /(修改|重构|修复|开发|实现).{0,16}(代码|仓库|repo|项目|bug|缺陷|模块|服务)/i,
  /(构建|编译|跑|运行|执行).{0,8}(测试|单测|ci|构建)/i,
  /(自主|深度|多步骤|多轮).{0,6}(研究|调研|调查|规划|执行)/,
  /跨系统.{0,10}(排查|调查|追溯|定位)/,
  /(反复|迭代).{0,8}(验证|检查|修正|调试)/,
  /(数据建模|训练.{0,6}模型|特征工程)/,
];

/** 矢量图设计的对象词（isSvgDesignRequest 用） */
const SVG_OBJECTS = '信息图|流程图|示意图|架构图|海报|图标|logo|插图|矢量图|泳道图|拓扑图|svg';

// ── L2 Native：数据/文档/搜索/业务系统/日程/报告生成等「确定性工具 + 有限步骤」 ──
const NATIVE_HINTS: { re: RegExp; reason: string; ruleId: RoutingRuleId }[] = [
  { re: /(mes|erp|qms|wms|scm|crm)\b|质量异常|不良率|良率|工单|报工|设备.{0,4}(状态|数据|报警)|库存|采购/i, reason: '业务系统数据查询', ruleId: 'world_query' },
  { re: /(联网|搜索|搜一下|检索|最新|新闻|热搜|今天.{0,6}(发生|新闻))/, reason: '需要联网检索', ruleId: 'web_search' },
  { re: /(日程|会议|待办|提醒|预约|排期|日历)/, reason: '日程/任务管理', ruleId: 'agenda' },
  { re: /(生成|创建|制作|导出|写一份|做一份).{0,20}(报告|报表|文档|ppt|pptx|幻灯片|word|docx|html|网页|markdown|md)/i, reason: '文档/报告生成', ruleId: 'document' },
  { re: /(汇总|统计|聚合|排名|占比|趋势|对比分析|可视化|图表|看板|仪表盘|同比|环比)/, reason: '数据汇总/可视化', ruleId: 'analysis' },
  { re: /(skills\.sh|导入.{0,6}(技能|skill)|安装.{0,6}(技能|skill)|(创建|修改|设计|更新).{0,16}(dag|状态机|工作流))/i, reason: '技能/DAG 工程', ruleId: 'skill_workflow' },
  { re: /(总结|复盘).{0,6}(历史|会话|对话)/, reason: '历史会话总结', ruleId: 'history' },
  // 保存长期记忆 / 调整自身宪章：Direct 没有工具面，落到它只会回一句「好的我记住了」却什么都没保存。
  // 规则在 cognitionIntent.ts，与 harness 的工具门控共用；这里用严格档，不拦普通问答。
  { re: MEMORY_SAVE_INTENT_RE, reason: '保存长期记忆（需要 save_memory 落盘）', ruleId: 'memory' },
  { re: SOUL_UPDATE_INTENT_RE, reason: '调整自身宪章（需要 propose_soul_update 提交提案）', ruleId: 'soul' },
];

// ── 已配置外部世界时：提问涉及具体的产线 / 班次 / 工序等业务实体，必须查世界才能如实回答 ──
// Direct 是单次调用、没有工具面：这类问题交给它，小模型只能凭空编出 SQL 表与字段（issue #122），
// 比慢更糟。所以由确定性规则直接升到 Native，不靠 Direct 自己判断。
/** 工厂现场的业务词：产线、班次、班组、工位、工序、节拍、产能、人手、排班…… */
const PLANT_TERMS = /(产线|生产线|班次|班组|工位|工段|工序|节拍|产能|人手|排班|人员配置|在制|换型|停机)/;
/** 具体到某个对象：形如 LINE-A / WA-VMC-A 的编号、ISO 日期、带量词的数量（115 件） */
const CONCRETE_ENTITY = /\b[A-Z][A-Z0-9]*(?:[-_][A-Z0-9]+)+\b|\d{4}-\d{2}-\d{2}|\d+\s*(?:件|台|个|套|人|pcs)/i;
/** 纯概念解释的开头（"什么是节拍时间"）：没有具体对象时不强制查世界 */
const EXPLAIN_LEAD = /^(请)?(解释|什么是|为什么|怎么理解|如何理解|简述|概括|翻译|润色)/;

export function asksAboutPlantEntities(text: string): boolean {
  if (!PLANT_TERMS.test(text)) return false;
  const concrete = CONCRETE_ENTITY.test(text);
  return concrete || !EXPLAIN_LEAD.test(text);
}

// ── L1 Complete：明显的轻量文本任务 ──
const COMPLETE_HINTS = [
  /^(你好|您好|hi|hello|嗨|在吗|谢谢|多谢|早上好|晚上好)[\s!！。.~]*$/i,
  /^(请)?(翻译|润色|改写|纠错|校对|解释|什么是|为什么|怎么理解|如何理解|简述|概括)/,
];

/**
 * 已载入表格/文档时，仍允许交给 Direct 的"纯文本任务"：问候致谢 + 翻译/润色/改写/纠错/校对。
 * 其余一律走 Native——Direct 是单次调用，没有工具，上下文里也只有表名，看不到表/文档内容。
 */
const PURE_TEXT_WITH_CONTEXT = [
  /^(你好|您好|hi|hello|嗨|在吗|谢谢|多谢|早上好|晚上好)[\s!！。.~]*$/i,
  /^(请)?(翻译|润色|改写|纠错|校对)/,
];

/** 提问里明显指向已载入的表格/文档内容：即便是翻译/润色类也必须看得到内容，不能交给 Direct */
const REFERS_TO_LOADED_DATA = /(这份|这个|该|上传|表格|文档|文件|工作簿|数据|报告|sheet|表里|文中|文里|表头|字段)/i;

export function isPresentationRequest(prompt: string): boolean {
  return /(?:生成|创建|制作|导出|做一?份|做个|转成|转换成|写一份|另存为|输出).{0,36}(?:\bpptx?\b|幻灯片|演示文稿)/i.test(prompt);
}

/**
 * 是否是「设计一张信息图 / 流程图 / 示意图 / 海报 / 图标」这类矢量图设计请求（走 SVG 产物）。
 * 刻意收窄：
 *  - 点名 mermaid 的不算（用户要的是可编辑的 Mermaid 文本）；
 *  - 不含思维导图、关系图（现有文档技能用 Mermaid 画）；
 *  - 要生成 md / html / ppt / word 文件的，由原来的产物路由先接走（调用方保证顺序）。
 */
export function isSvgDesignRequest(prompt: string): boolean {
  if (/mermaid/i.test(prompt)) return false;
  if (/\bsvg\b/i.test(prompt)) return true;
  return (
    new RegExp(`(?:画|绘制|设计|生成|制作|做|创建|输出|来|出).{0,16}(?:${SVG_OBJECTS})`, 'i').test(prompt) ||
    new RegExp(`(?:${SVG_OBJECTS}).{0,8}(?:设计|绘制|制作|生成)`, 'i').test(prompt)
  );
}

/** 返回 null 表示规则无法确定，交由 Direct 的单次模型调用自行判定 */
export function fastRoute(ctx: FastRouteContext): FastRouteResult | null {
  const { prompt, tables, docs } = ctx;
  const text = prompt.trim();
  const hasContext = tables.length > 0 || docs.length > 0;

  // 先判 Pi：复杂自主执行特征非常强才升级
  for (const re of PI_STRONG) {
    if (re.test(text)) return { target: 'pi', reason: '命中复杂自主执行特征（开发/构建测试/多步骤自主研究）', ruleId: 'complex' };
  }

  if (ctx.customSkillHit) return { target: 'native', reason: '命中自定义技能触发词', ruleId: 'custom_skill' };
  if (ctx.dagHit) return { target: 'native', reason: '命中 DAG 工作流', ruleId: 'dag' };
  if (isPresentationRequest(text)) return { target: 'native', reason: '生成演示文稿文件', ruleId: 'presentation' };
  // 信息图 / 流程图 / 海报 / 图标：要调 create_artifact 生成 SVG 产物；Direct 没有工具面，只会把源码贴进对话
  if (isSvgDesignRequest(text)) return { target: 'native', reason: '矢量图设计（SVG 产物）', ruleId: 'svg' };

  for (const { re, reason, ruleId } of NATIVE_HINTS) {
    if (re.test(text)) return { target: 'native', reason, ruleId };
  }

  if (ctx.worldsConfigured && asksAboutPlantEntities(text)) {
    return { target: 'native', reason: '已配置外部世界，且提问涉及具体产线 / 班次 / 工序等业务实体，需查询世界后作答', ruleId: 'plant_entities' };
  }

  // 已载入表格/文档 → 默认 Native。
  // 之前只有提问里恰好带"这份/表格/数据"等词才走 Native，"分析一下使用模式和部门差异"这类问法会落到
  // Direct：9B 小模型拿到的只有表名，却判断"自己能答"，随后编出整篇带数字的分析。
  // 与其指望小模型自觉按协议转交，不如规则兜底：只有明确不依赖数据的纯文本任务才放行给 Direct。
  if (hasContext) {
    const pureText = PURE_TEXT_WITH_CONTEXT.some((re) => re.test(text)) && !REFERS_TO_LOADED_DATA.test(text);
    if (!pureText) {
      return { target: 'native', ruleId: 'loaded_context', reason: `基于已载入的 ${tables.length} 张表 / ${docs.length} 份文档作答` };
    }
    return null;
  }

  // 短文本、纯文本任务、无上下文依赖 → Complete
  if (!hasContext && COMPLETE_HINTS.some((re) => re.test(text))) {
    return { target: 'complete', reason: '普通问答/翻译/解释类，单轮直接响应', ruleId: 'plain_text' };
  }
  return null;
}

/** Direct 协议：模型要升级时只输出 `@@ROUTE native|pi | 确认语` 一行 */
export interface DirectProtocolResult {
  target: RouteTarget;
  /** target=complete 时为完整回答；否则为给用户的简短确认语 */
  text: string;
}

const ROUTE_LINE = /^\s*@@ROUTE\s+(native|pi)\s*(?:\|\s*([^\n]*))?/i;

export function parseDirectProtocol(raw: string): DirectProtocolResult {
  const out = (raw || '').trim();
  const m = out.match(ROUTE_LINE);
  if (!m) return { target: 'complete', text: out };
  const target = m[1].toLowerCase() as 'native' | 'pi';
  const ack = (m[2] || '').trim();
  return { target, text: ack };
}

export const DIRECT_SYSTEM_PROMPT = `你是 AgentPod 的 C-Agent 入口（Direct 层），用户始终面对同一个 C-Agent。
请先判断请求能否由你一次性直接完成：
- 普通问答、解释、翻译、摘要、润色、文本整理、头脑风暴 → 直接给出完整回答（使用简体中文，除非用户指定其他语言）。
- 需要查询企业业务数据(MES/ERP/QMS，包括具体产线、班次、工序、工单、产能、人手的问题)、联网搜索、读取已上传的表格/文档、日程任务、生成报告文件、数据统计，
  以及用户要求你「记住 / 长期保存」某个事实、口径或偏好，或要求调整你自己的身份、定位、协作原则（你自己无法保存，必须交给 native，否则只是口头答应）与图表 → 不要自己回答，只输出一行：
  @@ROUTE native | <一句不超过30字的确认语，例如“我来汇总今天的质量异常。”>
- 只有确实需要写代码并运行测试、复杂多步骤自主研究、反复执行-检查-修正 → 只输出一行：
  @@ROUTE pi | <一句确认语>
涉及修改生产参数、取消订单、控制设备等真实世界操作的请求，一律输出 @@ROUTE native（执行前需人工审批）。
不要仅因为请求提到数据、文档或工具就选择 pi。输出 @@ROUTE 时不要附加任何其他内容。`;

/** 确定性的确认语（0 次模型调用）。快速确认不等于执行授权。 */
export function buildAck(target: 'native' | 'pi', prompt: string, awaitingApproval: boolean, riskReason?: string): string {
  const brief = prompt.replace(/\s+/g, ' ').trim();
  const shortPrompt = brief.length > 28 ? `${brief.slice(0, 28)}…` : brief;
  if (awaitingApproval) {
    return `收到。「${shortPrompt}」${riskReason ? `${riskReason}，` : ''}属于真实世界操作，需要你审批通过后才会执行。`;
  }
  return target === 'pi'
    ? `收到，这是一个需要多步骤自主执行的任务，我在后台处理：「${shortPrompt}」。你可以继续提问，完成后结果会回到本会话。`
    : `我来处理：「${shortPrompt}」。后台执行中，你可以继续提问，完成后结果会回到本会话。`;
}
