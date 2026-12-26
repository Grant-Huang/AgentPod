/** 从用户原话判断要不要图、要不要表。前后端共享，不引用 Node 模块。 */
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
