import type { A2UIComponent } from './types.ts';

const CHART_REQUEST = /图表|看板|可视化|画(?:一张|个)?图|绘制.{0,8}图|做成图|用图展示|绘图|出图|作图|柱[形状]图|条形图|折线图|饼图|趋势图|散点图|热力图|雷达图|仪表盘|\b(chart|plot|graph|dashboard)s?\b/i;

const ROW_REQUEST = /明细|清单|列表|详情|详单|详表|台账|流水|列举|列出|逐[一条行项笔单个]|每一?(?:[条行项笔单个]|张\S{0,4}单)|原始数据|(?:所有|全部|完整)(?:记录|工单|订单)|\b(list|detail|row)s?\b/i;
const TABLE_REQUEST = /表格|数据表|制表|附表|做成表|以表展示|用表展示|\btables?\b/i;

const NEGATIVE = /不要|不用|无需|不需要|不必|(?<!分)别(?=画|给|用)|\b(?:no|without|do not)\b/i;
// 分句后分别处理图、表。undefined 未指定，false 明确拒绝，后续更正覆盖前项。
export function requestedOutputs(prompt: string, chartRequest = CHART_REQUEST) {
  let table: boolean | undefined;
  let chart: boolean | undefined;
  let chartText = '';
  let rows = false;
  function targets(part: string) {
    const both = /图[和与及、]表|表[和与及、]图/.test(part);
    const detail = ROW_REQUEST.test(part);
    const single = part.trim().replace(/^(?:只[要给看]|改[用为成])/, '');
    return {
      part, detail,
      table: both || detail || TABLE_REQUEST.test(part) || single === '表',
      chart: both || chartRequest.test(part) || single === '图',
    };
  }
  function record(target: ReturnType<typeof targets>, wanted: boolean) {
    if (target.detail) rows = wanted;
    if (target.table) table = wanted;
    if (target.chart) {
      chart = wanted;
      chartText = wanted ? target.part : '';
    }
  }
  for (const part of prompt.split(/[，,。；;！？\n]|(?=只[要给看]|改[用为成])/)) {
    const negative = NEGATIVE.exec(part);
    if (!negative) {
      record(targets(part), true);
      continue;
    }
    const before = targets(part.slice(0, negative.index));
    const after = targets(part.slice(negative.index + negative[0].length));
    // “图表不要明细”否定后面的对象，“明细不用展示”否定前面的对象。
    // “不要折叠明细”否定的是折叠动作。
    const keepVisible = /折叠|收起|隐藏/.test(after.part);
    if (after.chart || after.table) {
      record(before, true);
      record(after, keepVisible);
    } else record(before, keepVisible);
  }
  return { chart, table, chartText, rows };
}

export function requestsTable(prompt: string): boolean {
  return requestedOutputs(prompt).table === true;
}

// 也通过 toString 注入桌面沙箱，保持自包含。检查所有行，不只看预览行。
export function tableNeedsAttention(title: string, columns: string[], rows: Record<string, unknown>[]): boolean {
  const risk = /异常|告警|报警|预警|警告|故障|停机|延误|逾期|超时|超限|超标|未(?!来)|不明|不合格|不良|失败|错误|风险|缺失|缺口|缺料|过期|陈旧|不完整|部分|截断|仅含|仅显示|仅限|待检|限制|待处理|阻塞|中断|不足|不可用|无效|待核|不确定|偏差|告急|警示|丢失|仅覆盖|不全|超期|不达标|滞后|报废|不通过|离线|超出|延迟|紧急|注意|受限|待确认|warning|error|alert|critical|anomaly|exception|overdue|failed|failure|blocked|missing|partial|stale|truncated|unavailable|\b(?:ng|nok|down|bad|late|unknown|null|n\/a)\b/i;
  if (risk.test(title) || columns.some(c => risk.test(c) || /等级|严重|标记|severity|flag/i.test(c))) return true;
  const states = columns.filter(c => /状态|status|state/i.test(c));
  for (const row of rows) {
    if (!row || columns.some(c => row[c] == null || row[c] === '')) return true;
    if (states.some(key => !/^(正常|完成|已完成|已完工|合格|ok|normal|complete|completed|pass)$/i.test(String(row[key])))) return true;
    for (const value of Object.values(row)) {
      if (value == null || typeof value === 'object' || risk.test(String(value))) return true;
    }
  }
  return false;
}

/** 将附表的范围与风险说明放在滚动区外。与桌面共用，保持自包含。 */
export function tableNotice(raw: Record<string, unknown>): string {
  const meta = raw.meta && typeof raw.meta === 'object' ? raw.meta as Record<string, unknown> : {};
  const notes = [raw.notice, raw.partialNote, raw.warning, raw.error, raw.coverage, raw.subtitle, meta.partialNote, meta.coverage, meta.warning, meta.error]
    .filter((s): s is string => typeof s === 'string' && !!s.trim());
  if (raw.truncated || meta.truncated) notes.push('数据已截断');
  if (raw.partial || meta.partial) notes.push('仅覆盖部分数据');
  if (raw.stale || meta.stale) notes.push('数据已过期');
  return [...new Set(notes)].join(' · ');
}

// 非文字的风险标记也要保留。正文、工具和桌面均在丢弃原始字段前判断。
export function tableHasConstraints(raw: Record<string, unknown>, notice: string): boolean {
  return Boolean(notice || raw.meta || raw.tone || raw.severity || raw.warning || raw.error || raw.coverage);
}

/** 归一化丢弃不认识的字段之前保守检查，不能把附带限制或联动的表降级成普通明细。 */
export function withPresentationRole(component: A2UIComponent, raw: Record<string, unknown>): A2UIComponent {
  const role = raw.role;
  const annotated = { ...component };
  if (role === 'primary' || role === 'support' || role === 'detail') annotated.role = role;
  if (annotated.kind !== 'table') return annotated;
  const notice = tableNotice(raw);
  if (notice) annotated.notice = notice;
  if (typeof raw.totalRows === 'number' && Number.isSafeInteger(raw.totalRows) &&
      raw.totalRows > (annotated.totalRows ?? annotated.rows.length)) annotated.totalRows = raw.totalRows;
  if (annotated.role === 'detail' && tableHasConstraints(raw, annotated.notice || '')) {
    annotated.role = 'support';
  }
  return annotated;
}

/** 只改变顶层展示顺序。缺失/冲突的主项、无请求上下文、联动关系都不能授权折叠。 */
export function presentationGroups(components: A2UIComponent[], allowDetails: boolean) {
  const primary = components.filter(c => c.role === 'primary');
  const details: Extract<A2UIComponent, { kind: 'table' }>[] = [];
  if (primary.length !== 1) return { visible: components, details, primary: undefined };
  const visible = [primary[0]];
  for (const c of components) {
    if (c === primary[0]) continue;
    if (allowDetails && c.role === 'detail' && c.kind === 'table' && !c.linked && !c.notice && c.rows.length &&
        c.columns.length && (c.totalRows ?? c.rows.length) === c.rows.length &&
        !tableNeedsAttention(c.title, c.columns, c.rows)) {
      details.push(c);
    } else visible.push(c);
  }
  return { visible, details, primary: primary[0] };
}
