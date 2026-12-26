/** 模拟一号线白班，与 docs/evidence/operations-overview.png 同一口径。两版共用证据。 */
const hours = [97, 101, 95, 60, 85, 98].map((实际, i) => ({
  时段: String(8 + i).padStart(2, '0') + '时', 计划: 100, 实际,
}));
const hourly = { id: 'hours', kind: 'table', title: '分时产量（件）', columns: ['时段', '计划', '实际'], rows: hours };
const scope = { id: 'cutoff', kind: 'insight', tone: 'warning', title: '白班未结束',
  summary: '截至 14:00，计划 600 件，实际 536 件，累计少 64 件。' };

export const production = {
  question: '白班到现在，哪一小时比计划少得最多？',
  baseline: [scope, hourly] as const,
  visual: [
    { id: 'output', kind: 'chart', role: 'primary', chartType: 'line', xKey: '时段',
      title: '11时比计划少 40 件', subtitle: '一号线 · 每小时产量（件）',
      series: [{ dataKey: '实际', name: '实际' }, { dataKey: '计划', name: '计划' }], data: hours },
    { ...scope, role: 'support' }, { ...hourly, role: 'detail' },
  ],
};

const losses = [
  { 类别: '换型', 分钟: 14 }, { 类别: '待检', 分钟: 5 },
  { 类别: '设备故障', 分钟: 24 }, { 类别: '缺料', 分钟: 8 },
];
export const downtime = {
  question: '截至 14:00，一号线哪类停机占时最长？',
  baseline: [{ id: 'losses', kind: 'table', title: '停机合计 51 分钟', columns: ['类别', '分钟'], rows: losses }],
  visual: [{ id: 'loss-rank', kind: 'chart', role: 'primary', chartType: 'horizontal_bar',
    title: '设备故障占时最长，24 分钟', subtitle: '截至 14:00 · 停机合计 51 分钟',
    xKey: '类别', series: [{ dataKey: '分钟', name: '分钟' }],
    data: [...losses].sort((a, b) => b.分钟 - a.分钟) }],
};

const route = {
  type: 'relation', title: '一号线 · 检验与放行',
  zones: [{ id: 'line', title: '工序', nodes: [
    { id: 'work', title: '加工' }, { id: 'check', title: '检验' }, { id: 'pack', title: '包装' },
  ] }],
  edges: [
    { from: 'work', to: 'check', label: '送检', kind: 'main' },
    { from: 'check', to: 'pack', label: '合格', kind: 'main' },
    { from: 'check', to: 'work', label: '返工', kind: 'feedback' },
  ],
};
export const rework = {
  question: '检验不合格退回加工，返工后能直接包装吗？',
  baseline: route,
  visual: { ...route, views: [
    { title: '不合格退到哪里', focusEdges: [2], note: '退回加工工序返工。' },
    { title: '返工后怎么走', focusEdges: [0, 1], note: '返工后再次送检，合格才能包装。' },
  ] },
};
