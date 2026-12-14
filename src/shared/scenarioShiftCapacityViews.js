/**
 * 班次产能试算的「结果 → 展示组件」构造器（纯函数，无 DOM、无 Node 依赖）。
 *
 * 为什么单独成文件、且是自包含的工厂函数：
 *  - 桌面沙箱 iframe 里没有 React，渲染器要靠 `Function.prototype.toString()` 把本工厂原样注入页面
 *    （与 `scenarioShiftCapacityCore.js`、`a2uiStatsCore.js` 同一做法），所以这里不能 import 任何东西，
 *    也不能引用工厂外的变量。
 *  - 指标卡 / 图表 / 表格 / 洞察的"内容"（哪些数、怎么写）只在这一处定义；
 *    会话报告与桌面沙箱各自只负责把这些描述画出来，口径不会两边各写一份而漂移。
 *
 * 输入是内核（scenarioShiftCapacityCore.js）算好的结果，本文件不做任何产能计算。
 */
export function createShiftCapacityViews() {
  /** 结论状态的中文名（卡片标题、状态徽标共用） */
  var STATUS_TEXT = {
    feasible_meets: '可行，满足需求',
    feasible_short: '可行，但未达需求',
    infeasible: '不可行',
    cannot_compute: '无法计算',
  };

  /** null / undefined 一律显示「无法计算」，绝不显示成 0 */
  function fmt(n, unit) {
    return n === null || n === undefined ? '无法计算' : String(n) + (unit || '');
  }
  function signed(n) {
    return n === null || n === undefined ? '-' : n > 0 ? '+' + n : String(n);
  }
  function totalHeadcount(r) {
    var t = 0;
    for (var i = 0; i < r.processes.length; i++) t += r.processes[i].headcount;
    return t;
  }
  function nameOf(result, id) {
    for (var i = 0; i < result.processes.length; i++) {
      if (result.processes[i].id === id) return result.processes[i].name || id;
    }
    return id;
  }
  function findById(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  /**
   * @param {{ id: string, unit?: string, result: object, baseResult: object, cmp: object|null, isBaseline: boolean }} args
   *   cmp = compareResults(baseResult, result)；结果为 cannot_compute 时传 null
   * @returns {{ canShowNumbers: boolean, metric: object, chart: object|null, table: object|null, insight: object }}
   */
  function buildViews(args) {
    var id = args.id;
    var unit = args.unit || '';
    var result = args.result;
    var baseResult = args.baseResult;
    var cmp = args.cmp;
    var isBaseline = args.isBaseline;
    // 输入有误时引擎不给任何产能数字；这里再兜一道，保证页面上不会出现数字
    var canShowNumbers = result.inputErrors.length === 0;

    var metric = {
      id: id + '-metrics',
      kind: 'metric_grid',
      title: isBaseline ? '基线结果' : '方案结果（相对基线）',
      items: [
        {
          label: '整线产能',
          value: canShowNumbers ? fmt(result.lineCapacity, ' ' + unit) : '无法计算',
          delta: !isBaseline && cmp && cmp.lineCapacityDelta !== null ? '基线 ' + fmt(baseResult.lineCapacity) + ' → ' + signed(cmp.lineCapacityDelta) : undefined,
          tone: !isBaseline && cmp && cmp.lineCapacityDelta ? (cmp.lineCapacityDelta > 0 ? 'positive' : 'negative') : 'neutral',
        },
        {
          label: '相对需求',
          value:
            result.gap === null || result.gap === undefined
              ? '无法计算'
              : result.gap > 0
                ? '缺 ' + result.gap + ' ' + unit
                : result.gap < 0
                  ? '余 ' + -result.gap + ' ' + unit
                  : '刚好满足',
          delta: result.demand ? '需求 ' + result.demand.quantity + ' ' + unit : undefined,
          tone: result.gap === null || result.gap === undefined ? 'neutral' : result.gap > 0 ? 'negative' : 'positive',
        },
        {
          label: '总人数',
          value: canShowNumbers ? totalHeadcount(result) + ' 人' : '-',
          delta: !isBaseline && canShowNumbers && baseResult.processes.length ? '基线 ' + totalHeadcount(baseResult) + ' 人' : undefined,
          tone: 'neutral',
        },
        {
          label: '瓶颈工序',
          value: result.bottlenecks.length
            ? result.bottlenecks.map(function (pid) { return nameOf(result, pid); }).join('、')
            : '-',
          delta: result.bottlenecks.length > 1 ? '并列瓶颈' : undefined,
          tone: 'neutral',
        },
      ],
    };

    var hasRows = canShowNumbers && result.processes.length > 0;

    var chart = hasRows
      ? {
          id: id + '-chart',
          kind: 'chart',
          title: '各工序班次产能（' + unit + '/班）',
          subtitle: isBaseline ? '当前为基线' : '基线 vs 方案；整线产能取各工序最小值',
          chartType: 'bar',
          layout: 'full',
          xKey: 'process',
          series: isBaseline
            ? [{ dataKey: 'scenario', name: '基线' }]
            : [
                { dataKey: 'base', name: '基线' },
                { dataKey: 'scenario', name: '方案' },
              ],
          data: result.processes.map(function (p) {
            var b = findById(baseResult.processes, p.id);
            return { process: p.name, base: b ? b.capacity : null, scenario: p.capacity };
          }),
        }
      : null;

    var table = hasRows
      ? {
          id: id + '-table',
          kind: 'table',
          title: '工序与人员配置明细',
          columns: ['工序', '基线人数', '方案人数', '基线产能', '方案产能', '方案有效分钟', '说明'],
          rows: result.processes.map(function (p) {
            var b = findById(baseResult.processes, p.id);
            return {
              工序: p.name,
              基线人数: b ? b.headcount : null,
              方案人数: p.headcount,
              基线产能: b ? b.capacity : null,
              方案产能: p.capacity,
              方案有效分钟: p.effectiveMinutes === undefined ? null : p.effectiveMinutes,
              说明: p.missing.length ? '缺 ' + p.missing.join('、') : p.notes.join('；'),
            };
          }),
        }
      : null;

    var bottleneckNames = result.bottlenecks.map(function (pid) { return nameOf(result, pid); });
    var insightSummary = !canShowNumbers
      ? '输入有误，没有输出任何产能数字。请先修正下方列出的问题。'
      : result.status === 'cannot_compute'
        ? '缺少关键节拍或标准工时，无法计算对应工序的产能，整线产能也无法给出（缺失值不会按 0 处理）。'
        : [
            bottleneckNames.length
              ? '瓶颈：' + bottleneckNames.join('、') + (bottleneckNames.length > 1 ? '（并列）' : '') + '，整线产能 ' + result.lineCapacity + ' ' + unit + '。'
              : '',
            result.gap !== null && result.gap !== undefined && result.gap > 0
              ? '距离需求还差 ' + result.gap + ' ' + unit + '。'
              : result.gap !== null && result.gap !== undefined
                ? '满足需求，余 ' + -result.gap + ' ' + unit + '。'
                : '',
            result.verification === 'unverifiable' ? '部分条件缺少证据，下面是带假设的估算，人员可行性无法核验。' : '',
          ]
            .filter(function (s) { return !!s; })
            .join('');

    var insight = {
      id: id + '-insight',
      kind: 'insight',
      title: '结论：' + STATUS_TEXT[result.status],
      summary: insightSummary,
      tone: result.status === 'feasible_meets' ? 'positive' : result.status === 'feasible_short' ? 'info' : 'warning',
      layout: 'full',
    };

    return { canShowNumbers: canShowNumbers, metric: metric, chart: chart, table: table, insight: insight };
  }

  return { STATUS_TEXT: STATUS_TEXT, buildViews: buildViews };
}
