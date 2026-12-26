/** 只演示图与字段的对应关系。宿主声明、SDK 和会话都从现场数据取值。 */
const hours = '找落后时段，用每小时实际和计划两条线，单小时差额与截至当前的累计分开写';
const stops = '找最长停机，按类别比较总分钟，不能用次数代替时长或据此断定少产原因';

export const BLOCK_EXAMPLES = `${hours}（{"kind":"trend"}）。
  ${stops}（{"kind":"pareto"}）。用户指定顺序时不用自动排名的图。`;

export const CHART_EXAMPLES = `${hours}（{"chartType":"line"}）。
  ${stops}（{"chartType":"horizontal_bar"}）。按停机时长排名时按分钟降序传入，用户指定顺序优先。仅核账时直接给明细。`;

export const REWORK_EXAMPLE = '{"type":"relation","title":"返工与复检","zones":[{"id":"z","title":"工序","nodes":[{"id":"a","title":"上游"},{"id":"b","title":"检查点"},{"id":"c","title":"下游"}]}],"edges":[{"from":"a","to":"b","label":"送检","kind":"main"},{"from":"b","to":"c","label":"合格","kind":"main"},{"from":"b","to":"a","label":"返工","kind":"feedback"}]}';
