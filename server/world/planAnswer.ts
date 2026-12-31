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
import { parseDates, withoutDates, type DateSpan } from './outputDates.ts';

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
  // 只有日子和产量、没点名对象（“12月24日做了多少件”）：实测不算进来会被快速通道直接编出件数
  if (!hasFiles && isBareOutputQuestion(text)) return true;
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

/** 在问自己工厂的现场事实：有时间、“我们工厂”、对象编号，或“各产线、哪台设备”。一般性的问题（“节拍怎么算”）不算 */
const SITE_TIME = /[今昨前][天日]|[本这上]一?个?(?:周|月|班)|当班|当前|目前|现在|近期|最近|过去|截至|刚才/;
const SITE_OBJECT = /[各每哪][条个台张]?(?:产线|生产线|班次|班组|工位|工段|工序|设备|机台|工单|车间)/;
const GENERIC = /怎么算|怎么计算|如何计算|通常|行业|一般(?:是|为|要|多少|怎么)|假设|假如|举例|示例|样例|模板|演示/;
/** 公开的宏观、市场话题（“中国目前汽车产能利用率”）：没有点名本厂或具体对象时，不是在问自己工厂 */
const PUBLIC_TOPIC = /全球|全国|国内|中国|美国|欧洲|日本|市场|产业|过剩|光伏|新能源/;
/** 问的是算法、行业情况或举例，不是现场事实 */
export const asksGeneral = (text: string) => GENERIC.test(text) || PUBLIC_TOPIC.test(text);
export function asksSiteFact(text: string, hasFiles = false): boolean {
  // OEE 等设备指标不在“工厂现场词”里，点名了具体对象或本厂才算
  const equipment = !hasFiles && /\bOEE\b|稼动率|停机(?:时间|时长|率)/i.test(text) && (CODE_OR_DATE.test(text) || PLANT_SPOKEN.test(text));
  if ((!equipment && !asksAboutWorld(text, hasFiles)) || GENERIC.test(text) || (TEXT_ONLY.test(text) && TEXT_GIVEN.test(text))) return false;
  if (NEWS.test(text) && !asksNewsAndPlant(text)) return false;
  if (SITE_OBJECT.test(text) || PLANT_SPOKEN.test(text) || CODE_OR_DATE.test(text) || isBareOutputQuestion(text)) return true;
  return SITE_TIME.test(text) && !PUBLIC_TOPIC.test(text);
}

/** 带业务单位的数值。年份、序号、“3 条建议”不算 */
const FIGURE = /\d[\d,]*(?:\.\d+)?\s*(?:%|％|个百分点|件|台|套|pcs|分钟|小时|min\b|h\b)/gi;
const figures = (text: string) => (text.match(FIGURE) ?? []).map((f) => f.replace(/[\s,]/g, '').replace('％', '%'));

/** 回答里有没有给模型的内容（提问、历史、桌面读数等）中不存在的业务数值 */
export function unsupportedFigures(answer: string, given: string): boolean {
  return missingFigures(answer, given) > 0;
}
/**
 * 编了一套数据，而不是从已有数字推算出一两个。编造的表里常混着对话中出现过的数，所以按没有依据的个数算，不按比例；
 * 没有查过却自称来自业务系统的，标准更严
 */
export const inventsDataSet = (answer: string, given: string) => missingFigures(answer, given) >= (CREDITS_SYSTEM.test(answer) ? 2 : 4);
/** 没有依据的数值有几个 */
function missingFigures(answer: string, given: string): number {
  const known = new Set(figures(given));
  // 表格把单位写在表头时，数字本身不带单位：表格行里两位以上的数字也算
  const cells = (text: string) => text.split('\n').filter((l) => /^\s*[|│]/.test(l))
    .flatMap((l) => l.replace(/\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}|[A-Za-z][\w-]*\d[\w-]*/g, '').match(/\d[\d,]*(?:\.\d+)?/g) ?? [])
    .map((n) => n.replace(/,/g, '')).filter((n) => n.length > 1);
  const numbers = new Set(given.replace(/,/g, '').match(/\d+(?:\.\d+)?/g) ?? []);
  const bare = (f: string) => f.match(/^[\d.]+/)?.[0] ?? f;
  // “400件”和表格里的“400”是同一个数，只算一次
  return new Set([...figures(answer).filter((f) => !known.has(f)).map(bare), ...cells(answer).filter((n) => !numbers.has(n))]).size;
}

/** 向用户要业务数据，或说自己手上没有：接了业务系统时应该先去查 */
export const asksUserForRecords = (answer: string) => PLANT_RECORD.test(answer) &&
  /(?:没有|缺少|看不到|未(?:提供|载入|附带))[^。；\n]{0,40}(?:数据|记录|查询结果|明细)|请(?:先)?(?:提供|上传|粘贴|导出|发)[^。；\n]{0,40}(?:数据|记录|明细|表)/.test(answer);

/** 自称数据来自业务系统 */
const CREDITS_SYSTEM = /(?:来源|来自|依据|根据|按照?)[^。\n]{0,24}(?:MES|MOM|ERP|WMS|业务系统|外部系统|系统(?:数据|记录))|(?:MES|MOM|ERP|WMS|系统)(?:数据|记录)?(?:显示|记载)/i;
const PLANT_RECORD = /批次|工单|在库|库存|发货|已发|用料|产量|完工|产线|设备|停机|合格率|不良/;
const OBJECT_CODE = /\b[A-Z][A-Z0-9]*(?:[-_][A-Z0-9]+)+\b/g;
/**
 * 回答是不是在陈述工厂的实际记录：自称来自业务系统，或者给对话里出现过的编号逐个列出数量。
 * 提问的说法千变万化（“把每个成品批次的用料列成表”没有任何现场词），只看提问会漏
 */
export function statesPlantRecords(answer: string, given: string): boolean {
  if (!PLANT_RECORD.test(answer)) return false;
  if (CREDITS_SYSTEM.test(answer)) return true;
  const known = new Set(given.match(OBJECT_CODE) ?? []);
  const rows = answer.split('\n').filter((l) => (l.match(OBJECT_CODE) ?? []).some((c) => known.has(c)) && /\d/.test(l.replace(OBJECT_CODE, '')));
  return rows.length >= 2;
}
export const countFigures = (text: string) => figures(text).length;

export const UNREAD_FIGURES_NUDGE =
  '你还没有读到外部系统的业务数据，却给出了具体数值，这些数值没有依据。请现在调用 world_list，再用 world_query 读取所需数据后回答；' +
  '必填参数（产线、班次、日期）先从班次等列表查询里取。确实读不到就直说读不到，不要给出任何估计或示例数字。用户看不到你刚才的回答，直接写新的回答，不要提到、道歉或更正它。';

/** 代码已查明没有班次可读，模型仍写了数值：不必再查，改按产量未知回答 */
export const noShiftNudge = (note: string) =>
  `程序已经查过来源的班次清单。${note}你的回答里却有产量等数值，它们没有依据。不用再查询，请重新回答：写明这些日子的产量未知，不要写 0 件，也不要写任何数值。`;
export const noShiftReply = (note: string) => `查不到所问日子的产量。${note}\n\n产量未知，不等于产量为零。`;

/** 没有任何依据时，整段换成这句：编造的数字即使加了提醒也会被当真 */
export const UNREAD_FIGURES_REPLY =
  '这次没有读到外部系统的业务数据，无法给出这个问题的实际数值。模型给出的数字没有依据，已不显示。请重试，或换用更强的模型。';

/** 对话历史、提问或联网结果里可能有依据时，保留回答，只在前面提醒 */
export const UNREAD_FIGURES_NOTICE =
  '> ⚠️ 本轮没有读到外部系统的业务数据。下面与工厂有关的数值没有经过核实，请勿直接采用。';

/** 用户明说这次不要查 */
export const NO_LOOKUP = /(?:不要|无需|禁止|不必|不需要).{0,10}(?:查|读取|调用|联网)/;

/** 读到了一部分，但有查询没读成：点名是哪一个，让模型补齐参数再读 */
export const partialReadNudge = (operations: string[]) =>
  `查询 ${operations.join('、')} 因参数有误没有读成，回答里却有读数里找不到的数值。请按报错补齐参数重新查询，再据实际返回回答；` +
  '读不到的部分直说读不到，不要自己换算或估计。';
export const partialReadNotice = (operations: string[]) =>
  `> ⚠️ 本轮有查询没有读成（${operations.join('、')}）。下面有些数值不在已读到的数据里，可能是模型换算或估计的，请勿直接采用。`;

/** 必填参数能从某个查询的明细里取到时，不要向用户索要 */
export const findParametersNudge = (operation: string) =>
  `不需要用户提供产线、班次、日期等参数：现在就用 world_query 查询 ${operation}，从返回的明细里取。` +
  '“上一班”取最近一个已结束的班次；有多条产线符合时逐条读取并分开说明。取到后继续读取所问的数据，再回答。';
/** 回答在向用户要产线、班次或日期 */
export const asksForParameters = (answer: string) =>
  /(?:提供|指定|告知|告诉我|补充|确认|需要|明确|哪[条个一])[\s\S]{0,120}(?:产线|班次|日期|\bline|\bshift|local_date)/i.test(answer);

export const NEWS = /新闻(?!稿)|资讯|头条/;
/** 按句读和并列词拆成小段 */
const clauses = (text: string) => text.split(/[。？！?!；;\n，,]|以及|还有|另外|同时|和/).map((c) => c.trim()).filter(Boolean);
/** 一句话里既要外面的新闻，又要自己工厂的数据。工厂部分须在新闻之外单独问到：“半导体设备行业有什么新闻”只是新闻 */
export const asksNewsAndPlant = (text: string) =>
  NEWS.test(text) && !NO_LOOKUP.test(text) && clauses(text).some((c) => !NEWS.test(c) && asksSiteFact(c));
/** 混问里要联网检索的部分：去掉问工厂的小段，避免拿本厂内容去搜新闻 */
export const newsPart = (text: string) =>
  text.split(/[。？！?!；;\n]/).filter((part) => NEWS.test(part))
    .map((part) => (clauses(part).some((c) => !NEWS.test(c) && asksSiteFact(c))
      ? clauses(part).filter((c) => NEWS.test(c) || !asksAboutWorld(c)).join('，') : part.trim())).join('；');

/** 没写“新闻”二字的外部动态：同样去掉问本厂的小段 */
export const outsidePart = (text: string) => clauses(text).filter((c) => !asksSiteFact(c) && !PLANT_SPOKEN.test(c)).join('，');

/** 问的是产量或计划达成 */
export const asksOutput = (text: string) => /产量|产出|达成|多少件|几件/.test(text) && !/不良|报废|返工|质量/.test(text);

/** 要读的范围：spans 是问到的日子，previous 是上一班 */
export interface OutputScope { spans: DateSpan[]; previous: boolean }

/** 工厂那一半问的是哪几天、是否问上一班的产量；都认不出时返回 undefined（“某日之后”、日期没写全等交给模型查）。新闻小段里的日子不算 */
export function outputScope(prompt: string, today: string): OutputScope | undefined {
  const plant = prompt.split(/[。？！?!；;，,\n]/).filter((part) => !NEWS.test(part)).join('，');
  // 新闻和工厂写在同一小段里拆不开时，看整句
  const text = asksOutput(plant) ? plant : prompt;
  if (!asksOutput(text)) return undefined;
  const spans = parseDates(text, today);
  const previous = /上一?个?班/.test(text);
  return spans.length || previous ? { spans, previous } : undefined;
}

/** 有没有认得的日子或上一班。读到来源的站点日期之前只能判断写法，具体是哪天之后再算 */
export const asksDatedOutput = (prompt: string) => !!outputScope(prompt, '2000-01-15');

/** 整句只有日子和“产量、做了多少件”，没点名任何对象（“上周产量是多少”）：连着外部系统时就是在问自己工厂 */
export const isBareOutputQuestion = (prompt: string) => asksDatedOutput(prompt) &&
  !withoutDates(prompt).replace(/上一?个?班|请问|请|帮我|麻烦|查一下|查询|查|看一下|看看|告诉我|一共|总共|合计|分别|各自|各|生产|完成|合格|做|产量|产出|计划|达成率|达成|情况|多少件|几件|多少|怎么样|如何|是|了|的|有|和|与|到|至|吗|呢|[\s、，,。？?！!~～—–-]/g, '');
