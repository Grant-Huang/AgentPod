/**
 * Direct-first 路由：两段式。
 *
 * 1) fastRoute：纯确定性规则，0 次模型调用。命中即得到 complete / native / pi。
 * 2) 未命中时由 Direct 的「单次模型调用」同时完成：能答则直接答（Complete），
 *    否则只输出一行 `@@ROUTE native|pi | 确认语`（见 parseDirectProtocol）。
 *    因此「普通问答」始终只有 1 次模型调用，不存在单独的路由模型调用。
 */
import type { RouteTarget, TableProfile, UploadedDocumentContext } from '../../src/shared/types.ts';

export interface FastRouteContext {
  prompt: string;
  tables: TableProfile[];
  docs: UploadedDocumentContext[];
  /** 自定义技能 / DAG 命中信息，由调用方预先计算后传入 */
  customSkillHit?: boolean;
  dagHit?: boolean;
}

export interface FastRouteResult {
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

// ── L2 Native：数据/文档/搜索/业务系统/日程/报告生成等「确定性工具 + 有限步骤」 ──
const NATIVE_HINTS: { re: RegExp; reason: string }[] = [
  { re: /(mes|erp|qms|wms|scm|crm)\b|质量异常|不良率|良率|工单|报工|设备.{0,4}(状态|数据|报警)|库存|采购/i, reason: '业务系统数据查询' },
  { re: /(联网|搜索|搜一下|检索|最新|新闻|热搜|今天.{0,6}(发生|新闻))/, reason: '需要联网检索' },
  { re: /(日程|会议|待办|提醒|预约|排期|日历)/, reason: '日程/任务管理' },
  { re: /(生成|创建|制作|导出|写一份|做一份).{0,20}(报告|报表|文档|ppt|pptx|幻灯片|word|docx|html|网页|markdown|md)/i, reason: '文档/报告生成' },
  { re: /(汇总|统计|聚合|排名|占比|趋势|对比分析|可视化|图表|看板|仪表盘|同比|环比)/, reason: '数据汇总/可视化' },
  { re: /(skills\.sh|导入.{0,6}(技能|skill)|安装.{0,6}(技能|skill)|(创建|修改|设计|更新).{0,16}(dag|状态机|工作流))/i, reason: '技能/DAG 工程' },
  { re: /(总结|复盘).{0,6}(历史|会话|对话)/, reason: '历史会话总结' },
];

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

/** 返回 null 表示规则无法确定，交由 Direct 的单次模型调用自行判定 */
export function fastRoute(ctx: FastRouteContext): FastRouteResult | null {
  const { prompt, tables, docs } = ctx;
  const text = prompt.trim();
  const hasContext = tables.length > 0 || docs.length > 0;

  // 先判 Pi：复杂自主执行特征非常强才升级
  for (const re of PI_STRONG) {
    if (re.test(text)) return { target: 'pi', reason: '命中复杂自主执行特征（开发/构建测试/多步骤自主研究）' };
  }

  if (ctx.customSkillHit) return { target: 'native', reason: '命中自定义技能触发词' };
  if (ctx.dagHit) return { target: 'native', reason: '命中 DAG 工作流' };
  if (isPresentationRequest(text)) return { target: 'native', reason: '生成演示文稿文件' };

  for (const { re, reason } of NATIVE_HINTS) {
    if (re.test(text)) return { target: 'native', reason };
  }

  // 已载入表格/文档 → 默认 Native。
  // 之前只有提问里恰好带"这份/表格/数据"等词才走 Native，"分析一下使用模式和部门差异"这类问法会落到
  // Direct：9B 小模型拿到的只有表名，却判断"自己能答"，随后编出整篇带数字的分析。
  // 与其指望小模型自觉按协议转交，不如规则兜底：只有明确不依赖数据的纯文本任务才放行给 Direct。
  if (hasContext) {
    const pureText = PURE_TEXT_WITH_CONTEXT.some((re) => re.test(text)) && !REFERS_TO_LOADED_DATA.test(text);
    if (!pureText) {
      return { target: 'native', reason: `基于已载入的 ${tables.length} 张表 / ${docs.length} 份文档作答` };
    }
    return null;
  }

  // 短文本、纯文本任务、无上下文依赖 → Complete
  if (!hasContext && COMPLETE_HINTS.some((re) => re.test(text))) {
    return { target: 'complete', reason: '普通问答/翻译/解释类，单轮直接响应' };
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
- 需要查询企业业务数据(MES/ERP/QMS)、联网搜索、读取已上传的表格/文档、日程任务、生成报告文件、数据统计与图表 → 不要自己回答，只输出一行：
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
