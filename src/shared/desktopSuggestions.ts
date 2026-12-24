/**
 * 按“已接入的能力”给出工作桌面的分析建议。
 *
 * 能力只看世界卡片里已启用、且未被管理员关闭的读取操作；一个主题需要的操作必须来自同一个世界，
 * 不跨来源拼口径。这里只判断“能不能读”，不判断“有没有数据”：是否真有数据仍以设计时的只读试查为准。
 * 本文件同时给前端和 Node 加载，不能引用环境变量或 Node 内置模块。
 */
import type { DesktopWorldOperation, DesktopWorldOption } from './desktopTypes.ts';

export const TOPIC_GROUPS = ['生产', '精益', '质量', '库存', '设备'] as const;
export type TopicGroup = (typeof TOPIC_GROUPS)[number];

interface DesktopTopic {
  id: string;
  group: TopicGroup;
  /** 给用户看的短标题：直接写要回答的问题 */
  label: string;
  /** 填进输入框的需求：谁用、做什么决定、先看什么 */
  prompt: string;
  /** 必需的读取：产出契约（含 @ 版本）或操作编号 */
  needs: string[];
  /** 有则更好的补充读取 */
  extras?: string[];
  /** “如果你能提供 X，我还能 Y”：系统读不到、需要用户补充的材料 */
  unlocks?: DesktopUnlock[];
}

export interface DesktopUnlock {
  /** 用户能拿得出来的具体材料 */
  provide: string;
  /** 补上之后能多回答什么 */
  gain: string;
  /**
   * chat：数字或规则，直接在对话里告诉设计助手即可，会作为读取参数；
   * source：需要先登记到来源系统（或由来源补接口），对话里给了也不能当成系统数据。
   */
  via: 'chat' | 'source';
  /** via 为 chat 时，对应来源操作的参数名；卡片没有这些参数就不提这条 */
  params?: string[];
}

export const DESKTOP_TOPICS: DesktopTopic[] = [
  { id: 'shift-handover', group: '生产', label: '接班先处理什么',
    prompt: '给接班班长用：3 分钟内看出先处理哪些设备和工单。先看设备状态时间轴，再看临近或超过交期的工单，明细放最后。',
    needs: ['mes.equipment.read_state_intervals', 'mes.planning.read_orders'], extras: ['mes.quality.read_disposition_queue'] },
  { id: 'late-orders', group: '生产', label: '哪些工单会迟交',
    prompt: '给计划员用：找出已超期和快到期的未完工工单，决定先赶哪几张。按超期程度排序，并列出交期或优先级变更。',
    needs: ['mes.planning.read_orders'], extras: ['mes.planning.read_overview', 'mes.planning.read_changes'] },
  { id: 'shift-gap', group: '生产', label: '本班为什么没达标',
    prompt: '给车间主任用：看本班合格产量和计划差多少，差在哪个时段，同时段有哪些设备与质量线索。产线、班次和日期请先问我。',
    needs: ['shift_attainment@1'], extras: ['equipment_losses@1', 'quality_yield@1'] },
  { id: 'output-trend', group: '生产', label: '产出在变好还是变差',
    prompt: '给生产经理用：看近几天产出的变化趋势，判断是否需要介入。用趋势图，标明统计口径和时间窗。',
    needs: ['mes.production.read_trend'] },
  { id: 'flow-waiting', group: '精益', label: '时间都等在哪里',
    prompt: '给精益工程师用：看工单在各阶段花的时间，找出等待最长的环节，决定先改善哪里。先看等待构成，再看具体工单。',
    needs: ['mes.lean.read_overview'], extras: ['lean_value_stream@1', 'mes.lean.read_work_order_flow'] },
  { id: 'value-stream', group: '精益', label: '价值流图（VSM）',
    prompt: '给精益工程师用：画出当前价值流，按工作中心顺序对比加工与等待时间、在制工单数，找出最该改善的一段。先看瓶颈，再看各工序，明细放最后。',
    needs: ['lean_value_stream@1'], extras: ['mes.lean.read_overview', 'mes.lean.read_work_order_flow'],
    unlocks: [
      { provide: '客户需求量和净可用工作时间（同一时间段）', gain: '算出客户节拍，看哪道工序跟不上', via: 'chat', params: ['net_available_minutes', 'demand_quantity'] },
      { provide: '哪些阶段算增值（例如只算加工）', gain: '算出增值时间占比', via: 'chat', params: ['value_add_stages'] },
      { provide: '换型作业观察记录（停机做的、可提前做的各多少分钟）', gain: '区分内外部换型，找出可提前准备的动作', via: 'source' },
      { provide: '搬运路线和现场计时', gain: '把搬运从等待里分出来', via: 'source' },
      { provide: '产品族清单（料号对应的共用工序）', gain: '按产品族分别画价值流，不把不同流程混在一起', via: 'source' },
      { provide: '供应商到货和客户发货的频次与批量', gain: '把价值流延伸到供应商和客户两端', via: 'source' },
    ] },
  { id: 'defect-focus', group: '质量', label: '不良集中在哪',
    prompt: '给质量工程师用：看不良集中在哪些特性，决定先查哪一项。先看缺陷帕累托，再看各工序和设备的不良率。',
    needs: ['quality_yield@1'], extras: ['mes.quality.read_disposition_queue'],
    unlocks: [{ provide: '各类不良的返工与报废成本', gain: '按损失金额而不是件数排先后', via: 'source' }] },
  { id: 'process-control', group: '质量', label: '过程是否受控',
    prompt: '给质量工程师用：看关键尺寸是否受控、过程能力够不够，决定要不要停线调整。标明规格版本、样本量和统计窗口。',
    needs: ['quality_spc@1', 'quality_measurements@1'] },
  { id: 'lot-trace', group: '质量', label: '问题批次影响了谁',
    prompt: '给质量主管用：从一个批次查上下游和受影响的工单，决定隔离范围。批次号请先问我，或给我可选的批次。',
    needs: ['lot_genealogy@1'], extras: ['mes.quality.read_batch_impact'] },
  { id: 'material-risk', group: '库存', label: '哪些料会断',
    prompt: '给仓库主管用：看哪些物料会缺、影响哪些工单，决定先催哪几项。先看缺料风险，再看各物料可用量与周转。',
    needs: ['inventory_operations@1'], extras: ['mes.warehouse.read_material_readiness'],
    unlocks: [
      { provide: '各物料的采购提前期和目标服务水平', gain: '给出安全库存和再订货点', via: 'source' },
      { provide: '同一币种的物料单位成本', gain: '按金额做 ABC 分类和周转', via: 'source' },
    ] },
  { id: 'stock-accuracy', group: '库存', label: '账实差在哪里',
    prompt: '给仓库主管用：看收发存是否平衡、盘点差异集中在哪些物料和库位，决定先复盘哪里。',
    needs: ['mes.warehouse.read_inventory_window', 'mes.warehouse.read_inventory_cycle_count'] },
  { id: 'downtime-loss', group: '设备', label: '停机损失在哪台设备',
    prompt: '给设备主管用：看哪台设备损失时间最多、是故障还是换型，决定先保养哪台。先看损失排行，再看故障与恢复记录。',
    needs: ['equipment_losses@1'], extras: ['mes.equipment.read_state_intervals'],
    unlocks: [{ provide: '班组记录的停机原因', gain: '从“停了多久”追到“为什么停”', via: 'source' }] },
  { id: 'energy', group: '设备', label: '能耗高在哪里',
    prompt: '给设备工程师用：看各设备能耗、峰值负荷和单位良品能耗，决定先查哪台。设备和时间窗请先问我。',
    needs: ['energy_efficiency@1'], extras: ['process_series@1'] },
];

export interface DesktopSuggestion {
  id: string;
  group: TopicGroup | '其他';
  label: string;
  prompt: string;
  worldId: string;
  worldLabel: string;
  operationIds: string[];
  unlocks?: DesktopUnlock[];
}

export interface DesktopSuggestions {
  /** 所需读取均已接入 */
  ready: DesktopSuggestion[];
  /** 已连接同一业务域的部分读取，但还缺一些 */
  missing: Array<{ id: string; group: TopicGroup; label: string; needs: string[] }>;
}

const readable = (op: DesktopWorldOperation) =>
  op.status === 'enabled' && !op.disabledByPolicy && (op.kind === 'query' || op.kind === 'observe');
const find = (ops: DesktopWorldOperation[], need: string) => ops.find((op) => op.id === need || op.produces === need);

export function suggestDesktopTopics(worlds: DesktopWorldOption[]): DesktopSuggestions {
  const sources = worlds.filter((w) => !w.unavailable)
    .map((world) => ({ world, ops: world.operations.filter(readable) }));
  const ready: DesktopSuggestion[] = [];
  const missing: DesktopSuggestions['missing'] = [];
  const recognized = new Set<string>();
  for (const topic of DESKTOP_TOPICS) {
    const matches = sources.map(({ world, ops }) => ({ world, ops, hits: topic.needs.map((n) => find(ops, n)) }));
    for (const m of matches) if (m.hits.some(Boolean)) recognized.add(m.world.worldId);
    const full = matches.filter((m) => m.hits.every(Boolean));
    for (const m of full) {
      // 参数型的补充，只有来源确实收这些参数才提，避免承诺算不出来的东西
      const accepted = new Set(m.hits.flatMap((op) => op!.parameters?.map((p) => p.name) ?? []));
      const unlocks = (topic.unlocks ?? []).filter((u) => u.via === 'source' || u.params?.every((p) => accepted.has(p)));
      const extras = (topic.extras ?? []).flatMap((n) => find(m.ops, n) ?? []);
      ready.push({
        id: `${topic.id}:${m.world.worldId}`, group: topic.group, label: topic.label, prompt: topic.prompt,
        worldId: m.world.worldId, worldLabel: m.world.label,
        operationIds: [...m.hits, ...extras].map((op) => op!.id),
        ...(unlocks.length ? { unlocks } : {}),
      });
    }
    if (!full.length) {
      // 取最接近的来源说明还缺什么；卡片里有标签就用标签，没有就写契约或操作编号
      const best = matches.reduce<(typeof matches)[number] | undefined>(
        (a, b) => (!a || b.hits.filter(Boolean).length > a.hits.filter(Boolean).length ? b : a), undefined);
      missing.push({
        id: topic.id, group: topic.group, label: topic.label,
        needs: topic.needs.filter((_, i) => !best?.hits[i])
          .map((n) => worlds.flatMap((w) => w.operations).find((op) => op.id === n || op.produces === n)?.label ?? n),
      });
    }
  }
  // 不认识的来源：不套用内置主题，只按它自己声明的读取给一条中性建议
  for (const { world, ops } of sources) {
    if (recognized.has(world.worldId) || !ops.length) continue;
    const names = ops.slice(0, 4).map((op) => op.label).join('、');
    ready.push({
      id: `world:${world.worldId}`, group: '其他', label: `用「${world.label}」能看什么`,
      prompt: `先试读「${world.label}」的${names}，告诉我哪些有数据、适合回答什么问题，再推荐一个桌面。`,
      worldId: world.worldId, worldLabel: world.label, operationIds: ops.slice(0, 4).map((op) => op.id),
    });
  }
  // 只有认得出的来源才提示“还缺什么”，否则一长串缺项与用户的系统无关
  return { ready, missing: recognized.size ? missing : [] };
}

/** 给设计模型的同一份建议：与界面一致，避免模型另编一套。 */
export function formatSuggestionsForPrompt(s: DesktopSuggestions): string {
  if (!s.ready.length) return '';
  return [
    '## 按已接入能力可做的分析（由服务端匹配，“已接入”不等于有数据）',
    ...s.ready.flatMap((r) => [
      `- ${r.group}｜${r.label}：${r.worldId} · ${r.operationIds.join('、')}`,
      ...(r.unlocks ?? []).map((u) => `  - 如果用户能提供${u.provide}，还能${u.gain}（${u.via === 'chat' ? `对话里给出即可，填入参数 ${u.params!.join('、')}` : '需先登记到来源系统，对话里给出不算系统数据'}）`),
    ]),
    ...(s.missing.length ? [`尚缺读取、暂不能做：${s.missing.map((m) => `${m.label}（缺 ${m.needs.join('、')}）`).join('；')}`] : []),
  ].join('\n');
}
