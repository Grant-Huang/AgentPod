/**
 * 执行授权守卫。
 *
 * 原则：Direct 的「快速确认」不等于执行授权。涉及真实世界写操作
 * （生产参数修改、订单取消、设备控制等）必须先经过风险判定，
 * 命中后任务进入 AwaitingApproval，由人工审批后才会启动 Runner。
 *
 * 这里是确定性规则实现，作为企业权限系统（RBAC / 审批流）的接入点：
 * 生产环境应在 assessRisk / validateAction 内调用组织的权限服务。
 */
import type { AgentAction } from '../../src/shared/types.ts';

export interface RiskAssessment {
  /** none=只读/生成类；write=可能改变真实世界状态，需人工审批 */
  level: 'none' | 'write';
  reason?: string;
}

/**
 * 真实世界写操作：「动词」与「对象」两种语序都要识别
 * （“修改生产参数” / “把工艺参数修改为 180 度”）。只读查询（查询订单、查看设备状态）不会命中。
 */
/**
 * 紧跟在「停机」「停止」后面、说明它是名词（停机这件事 / 停止原因）的分析类词。
 * 例：设备停机最多、停机原因、停机次数、停机时间最长、停机率、设备停止原因。
 * 只对这两个词做例外：「停机设备 A」「把 1 号线停止」这类真正的指令仍然命中。
 */
const DOWNTIME_NOUN_CUES = [
  '最多', '最少', '最长', '最短', '最久', '最频繁', '较多', '较少',
  '原因', '次数', '频次', '频率', '时长', '时间', '率', '记录', '情况', '损失', '统计', '分析', '排名', '趋势', '对比', '分布', '占比',
  '多久', '多少', '几次', '几台',
].join('|');

const RULES: { verbs: string; objects: string; reason: string }[] = [
  {verbs:'写入|更新|删除|覆盖|修改|更改|变更|调整|下发', objects:'生产数据|生产库|生产数据库|系统配置|设备配置|生产配置|配置文件',reason:'涉及生产数据或配置写入'},
  {
    verbs: '修改|调整|变更|更改|设置|下发|写入|覆盖',
    objects: '生产参数|工艺参数|设备参数|配方|工单参数|排程|产线参数|良率阈值',
    reason: '涉及生产/工艺参数修改',
  },
  {
    verbs: '取消|关闭|作废|终止|删除|冻结|驳回',
    objects: '订单|工单|批次|采购单|发货单|合同',
    reason: '涉及订单/工单状态变更',
  },
  {
    // 「停机」「停止」后面紧跟分析类词（停机最多 / 停机原因 / 停止原因 / 停止次数……）时是名词，不是控制指令。
    // 只对这两个词做这个例外：「停机设备 A」「把 1 号线停止」这类真正的指令仍然命中。
    verbs: `启动|停止(?!${DOWNTIME_NOUN_CUES})|停机(?!${DOWNTIME_NOUN_CUES})|重启|开启|关闭|切换|远程控制|急停`,
    objects: '设备|产线|机台|机器|PLC|机组',
    reason: '涉及设备控制',
  },
  {
    verbs: '审批通过|批准|放行|释放',
    objects: '批次|订单|库存|付款|货物',
    reason: '涉及放行/审批类写操作',
  },
];

/** 收件人：用代词指代的也算，前面多半刚问过是哪些客户 */
const RECEIVERS = '客户|供应商|经销商|厂家|他们|她们|它们|对方|这些人|相关人员';
/** “发货、发出、发生、发现”和“发了多少、发的货”说的是业务数据，不是要往外发消息 */
const SEND = '发(?!货|出|走|生|现|票|动机|电|运|了|过|的)';
const MACHINES = '设备|产线|机台|机器|机组|PLC|生产线|[\\dA-Za-z一二三四五六七八九十]\\s*(?:号\\s*)?线';
/** 前面说了时间或在追问原因的，是在讲已经发生的事：“昨天把 1 号线停了” */
const NOT_PAST = '(?<!(?:为什么|为何|谁|昨[天日晚夜]|前天|上周|上个?月|已经?|之前|刚才|当时|曾)[^，,。；;！!？?\\n]{0,16})';
/** “关停的原因、断电的影响”是名词，和上面“停机原因”同理 */
const AS_NOUN = `(?!的?(?:${DOWNTIME_NOUN_CUES}|影响|后果))`;
/** 口语里的外发和停机指令，语序或用词不在上面的规则里 */
const SPOKEN_WRITES: { re: RegExp; reason: string }[] = [
  // 发邮件给客户 / 给他们发一封说明 / 通知他们召回
  { re: new RegExp(`(?:${SEND}|寄|抄送)[^，,。；;！!？?\\n]{0,12}给[^，,。；;！!？?\\n]{0,8}(?:${RECEIVERS})|(?:给|向)[^，,。；;！!？?\\n]{0,6}(?:${RECEIVERS})[^，,。；;！!？?\\n]{0,8}${SEND}|(?<!已经?)(?:通知|告知)(?:${RECEIVERS})`), reason: '外发消息或修改配置需审批' },
  // 把 A 设备关掉 / 给设备断电 / 把 1 号线停了
  { re: new RegExp(`${NOT_PAST}[把将给][^，,。；;！!？?\\n]{0,16}(?:${MACHINES})[^，,。；;！!？?\\n]{0,8}(?:(?:关掉|关停|停掉|停下|断电|拉闸)${AS_NOUN}|(?:停|关)了(?=\\s*(?:吧|$|[，,。；;！!\\n])))`, 'i'), reason: '涉及设备控制' },
  { re: new RegExp(`${NOT_PAST}(?:关掉|关停|停掉)${AS_NOUN}[^，,。；;！!？?\\n]{0,12}(?:${MACHINES})`, 'i'), reason: '涉及设备控制' },
  // 对象在前一句：停机最多的那条线，先停掉
  { re: new RegExp(`(?:${MACHINES}|条线)[^。；;！!？?\\n]{0,20}[，,]\\s*(?:先|请|就|直接|立即|马上|全部)*(?:关掉|关停|停掉)${AS_NOUN}`, 'i'), reason: '涉及设备控制' },
];

const WRITE_PATTERNS: { re: RegExp; reason: string }[] = [
  {re:/(发送|发给|发到|推送|通知|转发|群发|发一封).{0,32}(客户|供应商|外部|邮件|短信|消息|群|微信|钉钉|飞书)|(?:邮件|消息|短信|报告|报表|通知|日报).{0,24}(?:发给|发送给|发到|转发给)|(?:给|向).{1,20}发(?:送)?(?:邮件|消息|短信)|(?:修改|更改|更新|调整|变更)配置/,reason:'外发消息或修改配置需审批'},
  ...SPOKEN_WRITES,
  ...RULES.flatMap((r) => [
    { re: new RegExp(`(${r.verbs}).{0,12}(${r.objects})`, 'i'), reason: r.reason },
    { re: new RegExp(`(${r.objects}).{0,12}(${r.verbs})`, 'i'), reason: r.reason },
  ]),
  { re: /\b(delete\s+from|drop\s+table|truncate\s+table|update\s+\w+\s+set|insert\s+into)\b/i, reason: '包含数据写入/删除指令' },
];

/**
 * 「关闭订单数」这类：状态词 + 对象 + 计数词，说的是"处于该状态的订单有多少"，是只读统计，不是改状态。
 * 例：统计关闭订单数、本月取消的订单数量、订单关闭率、工单作废占比。
 *
 * 刻意收得很窄（宁可多拦一次，不可漏拦真写操作）：
 * - 只对「取消/关闭/作废/终止/冻结/驳回」这类状态词放行；**不含「删除」**——删除是破坏性操作；
 * - 计数词只认 数 / 数量 / 个数 / 总数 / 单数 / 占比 / 比例 / 率；
 * - 「数」后面紧跟「据」（订单数据）不算计数：「删除订单数据」「关闭订单数据」照旧命中；
 * - 「订单明细 / 记录 / 清单」不在其中：「删除订单记录」是真写操作。
 */
const STATE_VERBS = '取消|关闭|作废|终止|冻结|驳回';
const ORDER_OBJECTS = '订单|工单|批次|采购单|发货单|合同';
const COUNT_WORDS = '数(?!据)|数量|个数|总数|单数|占比|比例|率';
const COUNT_PHRASE = new RegExp(
  `(?:(?:${STATE_VERBS})(?:的)?(?:${ORDER_OBJECTS})|(?:${ORDER_OBJECTS})(?:被)?(?:${STATE_VERBS})(?:的)?)(?:${COUNT_WORDS})`,
  'g',
);

/**
 * 两种只读问法：“已经发给了哪些客户”问的是已经发生的事，“停机合计多少分钟”“停机多的设备”说的是数据。
 * 只有全文再没有别的外发或停、关、启动作时才放行：“查一下发给了哪些客户，然后发邮件给客户”这类话，
 * 前半句是查询，后半句是指令，照旧拦下。宁可多拦一次，不可漏拦。
 */
const SENT_QUESTION = /(?:(?:发送给|发给|发到|通知|推送)(?:了|过)|已经?(?:分别)?(?:发送给|发给|发到|通知|推送)(?:了|过)?)(?:哪些|哪几[家个]|哪家|谁|多少)(?:客户|供应商)?/g;
const SEND_ACT = new RegExp(`${SEND.replace('|了|过|的', '')}|通知|推送|告知|告诉|联系|寄|召回|抄送|同步给`);
const STOP_DATA = /停机(?:合计|总计|累计|多的|少的|长的|久的)/g;
const STOP_NOUN = new RegExp(`(?:停机|停止)(?:${DOWNTIME_NOUN_CUES})`, 'g');
const STOP_ACT = /停|关(?!于|系|注|键|联|心|节)|启|切换|断电|拉闸|下线/;
function dropPlainQueries(text: string): string {
  const sent = text.replace(SENT_QUESTION, '〔已发生〕');
  if (sent !== text && !SEND_ACT.test(sent)) text = sent;
  const data = text.replace(STOP_DATA, '〔设备数据〕');
  if (data !== text && !STOP_ACT.test(data.replace(STOP_NOUN, ''))) text = data;
  return text;
}

export function assessRisk(prompt: string): RiskAssessment {
  // 先把"统计口径"短语摘掉（换成不会被任何规则命中的占位），再判写操作；其余部分照常判定，
  // 所以「统计关闭订单数，然后取消订单 WO-9」里的后半句仍然命中。
  const text = dropPlainQueries(prompt.replace(COUNT_PHRASE, '〔统计口径〕'));
  for (const { re, reason } of WRITE_PATTERNS) {
    if (re.test(text)) return { level: 'write', reason };
  }
  return { level: 'none' };
}

/**
 * Action 校验：用户可触发的交互动作必须经过权限与审批检查。
 * - followup / open_artifact / cancel_task 为只读或自身任务范围内操作，直接放行；
 * - run_task 默认视为可能产生执行，若 requiresApproval 或其 prompt 命中写操作规则则要求审批。
 */
export function validateAction(action: AgentAction): { allowed: boolean; needsApproval: boolean; reason?: string } {
  if (action.type === 'run_task') {
    const p = String(action.payload?.prompt ?? '');
    const risk = assessRisk(p);
    if (action.requiresApproval || risk.level === 'write') {
      return { allowed: true, needsApproval: true, reason: risk.reason || '动作被标记为需审批' };
    }
  }
  if (action.requiresApproval) {
    return { allowed: true, needsApproval: true, reason: '动作被标记为需审批' };
  }
  return { allowed: true, needsApproval: false };
}
