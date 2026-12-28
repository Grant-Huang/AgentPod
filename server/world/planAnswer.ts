/**
 * 「写计划而不执行」的识别（issue #79 会话 B）。
 *
 * 现象：弱模型（实测 9B）面对外部系统问题，世界工具明明在工具面上，却一次都不调用，
 * 而是输出一份"文字版执行计划"（教用户怎么调 world_query），甚至断言"未提供外部系统接入配置"。
 * harness 把"这一步没有工具调用"当作最终回答，于是没执行的计划被当成了成功答案，且没有任何信号暴露。
 *
 * 这里只做**确定性的质量信号**，不靠提示词保证安全：
 *   1. 判断回答是否像"计划/否认"：提到了世界工具名，或否认存在外部系统接入；
 *   2. 命中后由 harness 只重提示一次（要求直接调用工具）；
 *   3. 仍不调用，就在回答前如实标注"没有执行查询"，不当作外部系统的实际数据。
 * 不升级到强模型：格式/纪律问题不靠加预算解决。
 */

/**
 * 提问本身是否在问外部系统的数据。工具暴露（selectToolsForWorkflow）与这里的"计划式回答"识别共用这一条，
 * 避免寒暄、通用问答里随口提到"外部系统"也被当成"该查没查"。
 */
export const WORLD_PROMPT_RE = /(工单|世界|外部系统|MES|MOM|设备|产线|车间|事件|停机|报警|world)/i;

/** 工厂现场的业务词：产线、班次、班组、工位、工序、节拍、产能、人手、排班……单独出现就算 */
const PLANT_TERMS = /(产线|生产线|班次|班组|工位|工段|工序|节拍|产能|人手|排班|人员配置|在制|换型|停机)/;
/** 工厂指标：上传的表格和文档里也常有，所以已有附件时不能单凭它去查外部系统 */
const PLANT_METRICS = /不良(?:数(?!据)|件|率|品(?![牌行]))|(?:产量|产出|生产)(?:计划)?的?达成/;
/** 口语说法：“上一班”“当班”“我们工厂”。日常话里也常见（上一班火车、当班长），所以要与下面的产出类词同现才算 */
const PLANT_SPOKEN = /(?:上一个?|上个|当)班(?![级车机飞长])|(?:我们|咱们|(?<!日)本)的?(?:工厂|厂)(?![商家牌长房区])/;
const PLANT_OUTPUT = /产量|产出|达成(?!共识|协议|一致|合作)|不良|合格|报废|返工|交付|多少件|几件|完工|计划量/;
/** 具体到某个对象：形如 LINE-A / WA-VMC-A 的编号、ISO 日期、带量词的数量（115 件） */
const CONCRETE_ENTITY = /\b[A-Z][A-Z0-9]*(?:[-_][A-Z0-9]+)+\b|\d{4}-\d{2}-\d{2}|\d+\s*(?:件|台|个|套|人|pcs)/i;
/** 纯概念解释的开头（"什么是节拍时间"）：没有具体对象时不强制查世界 */
const EXPLAIN_LEAD = /^(请)?(解释|什么是|为什么|怎么理解|如何理解|简述|概括|翻译|润色)/;

/** 对象编号或 ISO 日期 */
const CODE_OR_DATE = /\b[A-Z][A-Z0-9]*(?:[-_][A-Z0-9]+)+\b|\d{4}-\d{2}-\d{2}/;
/** 只处理给出的文字；“概括”不算，它常用来要现场数据的小结 */
const TEXT_ONLY = /^(?:请|帮忙|帮我|麻烦|你)*(?:把.{0,16}?)?(?:翻译|润色|改写)/;
/** 文字确实给在提问里；“把上一班各工序的产量翻译成英文”仍要先查数据 */
const TEXT_GIVEN = /[：:]|[这那]句|[这那]段|下面|以下/;
/** 银行业也说“不良率” */
const FINANCE = /银行|贷款|信贷|资产质量|不良资产/;

/** 问指标的概念（“次品和不良品的区别”）；提到时间或班次时是在比现场数值（“今天和昨天的不良率区别”），不算 */
const CONCEPT = /^(?!.*(?:今|昨|前)[天日]|.*[本上这]个?[周月班]|.*近期|.*最近).*(?:区别|含义|定义|概念|公式|什么意思)/;

/** hasFiles：本轮已有上传的表格或文档，指标词多半在问附件 */
export function asksAboutPlantEntities(text: string, hasFiles = false): boolean {
  // 要翻译、润色的文字已给在提问里：只有同时出现现场词和具体对象才算在问现场，口语说法和指标词不算
  if (TEXT_ONLY.test(text) && TEXT_GIVEN.test(text) && !(PLANT_TERMS.test(text) && CONCRETE_ENTITY.test(text))) return false;
  // “为什么上一班产量没达成”问的是具体班次，不是概念解释
  if (PLANT_SPOKEN.test(text) && PLANT_OUTPUT.test(text)) return true;
  if (!PLANT_TERMS.test(text) && !(!hasFiles && PLANT_METRICS.test(text) && !FINANCE.test(text) && !CONCEPT.test(text))) return false;
  const concrete = CONCRETE_ENTITY.test(text);
  return concrete || !EXPLAIN_LEAD.test(text);
}

/** 提问是否需要外部系统的数据：外部系统词或工厂现场词，任一命中即算。工具暴露、预算与“该查没查”识别共用 */
export function asksAboutWorld(text: string, hasFiles = false): boolean {
  if (WORLD_PROMPT_RE.test(text)) return true;
  // 班次、工序等也是表格里常见的列名：有附件时，还要提到具体编号、日期，或“上一班”“我们工厂”（“取前 5 个”不算）
  return asksAboutPlantEntities(text, hasFiles) && (!hasFiles || CODE_OR_DATE.test(text) || PLANT_SPOKEN.test(text));
}

/** 回答里出现世界工具名：模型在"讲"工具而不是"用"工具 */
const TOOL_NAME = /\bworld_(?:list|describe|observe|poll|query)\b/i;

/** 否认外部系统可用：世界工具明明在工具面上，这类话不是事实 */
const DENIAL = [
  /未(?:提供|配置|接入|设置)[^。，；\n]{0,14}(?:外部系统|接入配置|世界)/,
  /(?:没有|无|缺少)[^。，；\n]{0,10}(?:外部系统|接入配置)/,
  /无法[^。，；\n]{0,10}(?:访问|连接|查询|读取)[^。，；\n]{0,6}外部系统/,
];

/** 这段没有任何工具调用的回答，是否像"计划/否认"而不是真正的回答 */
export function looksLikeSkippedWorldTools(text: string): boolean {
  const t = text || '';
  return TOOL_NAME.test(t) || DENIAL.some((re) => re.test(t));
}

// Discovery can establish capability, but cannot establish an empty measurement.
export function claimsNoPlantData(text: string): boolean {
  if (/请(?:先)?(?:提供|指定|确认|补充)|未接入|未授权|无权访问|没有权限|无法确认/.test(text)) return false;
  return /(?:暂无|没有|无可用|未查到|未查询到|未找到|未获取到|查不到|无)(?:任何|相关|可用|对应|该产线|今日|今天|本班次|的){0,4}(?:产量|产出|产线|工单|测量|质量|SPC|生产|设备|班次)?(?:数据|记录|读数)|(?:产量|产出|工单|测量|SPC)(?:数据|记录)?(?:为空|为零|是零|暂无记录)/i.test(text);
}

export const MISSING_READ_NUDGE =
  '本轮还没有实际读取业务数据。先核对可用操作，再按用户范围调用 world_query 或 world_observe。仅列出系统或能力不能证明没有记录。缺少必填条件请追问，未接入或无权访问请说明限制，不要猜测。';

/** 重提示：追加在模型这轮回答之后，作为用户消息 */
export const PLAN_ANSWER_NUDGE =
  '你的回答里没有调用任何工具，但外部系统（世界）的工具已经可用。请不要描述计划或让用户自己操作：' +
  '现在直接调用 world_list / world_describe / world_query 等工具去查；只有工具实际返回了"没有这类数据"或明确的错误，才如实说明查不到。';

/** 重提示后仍不调用工具时，加在回答前面的如实标注 */
export const PLAN_ANSWER_NOTICE =
  '> ⚠️ 模型没有实际执行外部系统查询（提示后仍未调用工具），下面的内容不是外部系统的数据。可换更强的模型，或手动改用「升级档」后重试。';
