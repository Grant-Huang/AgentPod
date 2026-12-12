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
 * 紧跟在「停机」后面、说明它是名词（停机这件事 / 停机记录）的分析类词。
 * 例：设备停机最多、停机原因、停机次数、停机时间最长、停机率。
 */
const DOWNTIME_NOUN_CUES = [
  '最多', '最少', '最长', '最短', '最久', '最频繁', '较多', '较少',
  '原因', '次数', '频次', '频率', '时长', '时间', '率', '记录', '情况', '损失', '统计', '分析', '排名', '趋势', '对比', '分布', '占比',
  '多久', '多少', '几次', '几台',
].join('|');

const RULES: { verbs: string; objects: string; reason: string }[] = [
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
    // 「停机」后面紧跟分析类词（停机最多 / 停机原因 / 停机时间……）时是名词（downtime），不是控制指令。
    // 只对「停机」做这个例外：「停机设备 A」「把 1 号线停机」这类真正的指令仍然命中。
    verbs: `启动|停止|停机(?!${DOWNTIME_NOUN_CUES})|重启|开启|关闭|切换|远程控制|急停`,
    objects: '设备|产线|机台|机器|PLC|机组',
    reason: '涉及设备控制',
  },
  {
    verbs: '审批通过|批准|放行|释放',
    objects: '批次|订单|库存|付款|货物',
    reason: '涉及放行/审批类写操作',
  },
];

const WRITE_PATTERNS: { re: RegExp; reason: string }[] = [
  ...RULES.flatMap((r) => [
    { re: new RegExp(`(${r.verbs}).{0,12}(${r.objects})`, 'i'), reason: r.reason },
    { re: new RegExp(`(${r.objects}).{0,12}(${r.verbs})`, 'i'), reason: r.reason },
  ]),
  { re: /\b(delete\s+from|drop\s+table|truncate\s+table|update\s+\w+\s+set|insert\s+into)\b/i, reason: '包含数据写入/删除指令' },
];

export function assessRisk(prompt: string): RiskAssessment {
  for (const { re, reason } of WRITE_PATTERNS) {
    if (re.test(prompt)) return { level: 'write', reason };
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
