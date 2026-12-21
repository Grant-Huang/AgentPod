import type { ModelEndpointConfig, TokenUsage } from './types.ts';

const groups = [
  [
    '任务',
    '任务完成度 指令遵循度 需求覆盖度 交付格式符合度 产物完整性 成果可用性 目标受众适配',
    '逐项对照原始需求和交付物，区分明示要求与推断',
  ],
  [
    '证据',
    '事实准确性 数据准确性 原文忠实度 证据充分性 来源可信度 信息时效性 可追溯性 不确定性表达 内部一致性',
    '核对原文、数字和出处，区分事实、假设、推断',
  ],
  [
    '理解',
    '核心问题理解 关键知识覆盖 分析深度 逻辑严谨性 综合归纳能力 跨材料关联能力 批判性思维 独立洞察 创新性 因果辨析能力',
    '引用结论和推导，检查遗漏、反例和逻辑跳跃',
  ],
  [
    '专业',
    '领域专业性 业务场景契合度 可执行性 决策支持价值 风险识别 方案可行性 边界条件 知识复用价值',
    '结合业务条件与实际行动验证判断',
  ],
  [
    '表达',
    '结构合理性 语言流畅性 简洁性 可读性 叙事能力 可讲述性 启发性 翻译质量 术语一致性 信息压缩质量',
    '用具体段落检查表达、过渡和受众理解成本',
  ],
  [
    '视觉',
    '视觉美观度 信息层级 图文一致性 图示信息价值 排版质量 交互功能 多终端适配 视觉风格一致性 可访问性',
    '需渲染或交互证据，缺少证据时标为未验证',
  ],
  [
    '执行',
    '任务规划合理性 工具选择正确性 工具参数正确性 上下文管理 自主纠错能力 异常恢复能力 成果自检能力 循环与重复控制 多轮一致性 安全与权限遵循',
    '引用执行日志，避免依据工具多少判断能力',
  ],
  [
    '资源',
    '首字时间 首个实质内容时间 首次有效产物时间 完整交付时间 新增输入Token 缓存命中Token 缓存写入Token 模型输出Token 模型调用次数 工具调用次数 无效调用与重试率 实际或估算费用 预算利用率 单位成本交付质量',
    '程序计量，缺失时不估算',
  ],
  [
    '偏好',
    '用户偏好契合度 品味契约遵循度 组织规范遵循度 历史纠错遵循度 表达风格适配 非迎合性',
    '仅对照用户明确提供的偏好，检查无依据的赞美',
  ],
];
export const metrics = groups.flatMap(([group, names, method], i) =>
  names.split(' ').map((label, j) => ({
    id: String.fromCharCode(65 + i) + String(j + 1).padStart(2, '0'),
    label,
    group,
    method,
  })),
);
export const selectable = metrics.filter((m) => !m.id.startsWith('H'));
export interface Criterion {
  id: string;
  label: string;
  weight: number;
  rule: string;
  why: string;
  locked?: boolean;
}
export interface Contract {
  version: 1;
  goal: string;
  items: Criterion[];
}
export interface Preferences {
  mode?: 'auto' | 'off' | 'template' | 'manual';
  focus?: string;
  template?: Contract;
  endpoint?: ModelEndpointConfig;
  automatic?: boolean;
  priorities?: string[];
}
export interface Planning {
  key?: string;
  preferences: Preferences;
  docs: string[];
  status: 'pending' | 'ready' | 'paused' | 'off';
  original?: Contract;
  draft?: Contract;
  history?: Contract[];
  fallback?: string;

  attempts?: TokenUsage[];
  confirmed?: Contract;
  at?: string;
}
export function validateContract(raw: unknown): Contract {
  const c = raw as Contract;
  if (c?.version !== 1 || !Array.isArray(c.items) || c.items.length < 1 || c.items.length > 12)
    throw Error('请选择 1–12 项指标');
  const text = (s: string, n: number) => {
    if (typeof s !== 'string' || !s.trim() || s.length > n) throw Error('请检查名称、说明和验收细则长度');
    return s.trim();
  };
  const ids = new Set(),
    names = new Set();
  let extra = 0,
    total = 0;
  const items = c.items.map((r) => {
    const metric = selectable.find((m) => m.id === r?.id);
    if (!metric && (typeof r?.id !== 'string' || !/^X[12]$/.test(r.id)))
      throw Error('未知指标，仅允许 X1 和 X2 两个临时项');
    const label = metric?.label ?? text(r.label, 40);
    if (ids.has(r.id) || names.has(label) || (!metric && metrics.some((m) => m.label === label)))
      throw Error('指标重复');
    ids.add(r.id);
    names.add(label);
    if (!Number.isInteger(r.weight) || r.weight < 1 || r.weight > 100) throw Error('权重应为正整数');
    total += r.weight;
    if (!metric) extra += r.weight;
    return {
      id: r.id,
      label,
      weight: r.weight,
      rule: text(r.rule, 500),
      why: text(r.why, 240),
      locked: r.locked === true,
    };
  });
  if (extra > 20) throw Error('临时指标权重合计不能超过 20%');
  if (total !== 100) throw Error('权重合计应为 100%');
  return { version: 1, goal: text(c.goal, 500), items };
}
export function distribute(items: Criterion[]) {
  const unlocked = items.filter((r) => !r.locked);
  let left = 100 - items.reduce((s, r) => s + (r.locked ? r.weight : 0), 0);
  const count = unlocked.length;
  if (!count || left < count) return items;
  const base = Math.floor(left / count);
  let remainder = left % count;
  const result = items.map((r) => (r.locked ? r : { ...r, weight: base + (remainder-- > 0 ? 1 : 0) }));
  let excess = result.filter((r) => r.id.startsWith('X')).reduce((a, r) => a + r.weight, 0) - 20;
  const normal = result.find((r) => !r.locked && !r.id.startsWith('X'));
  if (normal)
    for (const r of result)
      if (excess > 0 && !r.locked && r.id.startsWith('X')) {
        const n = Math.min(r.weight - 1, excess);
        r.weight -= n;
        normal.weight += n;
        excess -= n;
      }
  return result;
}
export function defaultContract(prompt: string): Contract {
  const ids = /翻译|译成/.test(prompt)
    ? 'B03 E08 E09 E02 A02'
    : /讲稿|讲座|演讲/.test(prompt)
      ? 'B03 C02 C03 E05 E06 A07 F04'
      : /摘要|总结/.test(prompt)
        ? 'B03 C02 E10 E04 B08'
        : /数据|xlsx|统计/i.test(prompt)
          ? 'B02 B04 C10 D04 A03'
          : 'A01 B01 B04 C01 E04';
  return {
    version: 1,
    goal: prompt.trim().slice(0, 350) || '综合质量',
    items: distribute(
      ids.split(' ').map((id) => {
        const m = selectable.find((v) => v.id === id)!;
        return { id, label: m.label, weight: 1, why: m.method, rule: m.label + '。' + m.method };
      }),
    ),
  };
}
export function originalScores(
  before: Contract,
  after: Contract,
  scores: { id: string; scoreA: number | null; scoreB: number | null }[],
) {
  if (
    before.goal !== after.goal ||
    before.items.length !== after.items.length ||
    !before.items.every((r) =>
      after.items.some((v) => v.id === r.id && r.label === v.label && r.rule === v.rule && v.why === r.why),
    )
  )
    return;
  const rows = before.items.map((r) => ({ ...r, ...scores.find((s) => s.id === r.id), weight: r.weight }));
  if (rows.some((r) => r.scoreA == null || r.scoreB == null)) return;
  return (['scoreA', 'scoreB'] as const).map(
    (k) => Math.round(rows.reduce((a, r) => a + (r.weight * r[k]!) / 5, 0) * 10) / 10,
  );
}
