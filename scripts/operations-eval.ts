/** 只发合成数据，按顺序评测三个生成片段。保留原始响应，供离线复核。 */
import { buildParetoRows, productionGap } from '../src/shared/a2uiCharts.ts';
import { normalizeBlocks, desktopBlockEngine } from '../src/shared/desktopBlocks.ts';
import { findBrokenComponents } from '../server/boardCheck.ts';
import { normalizeA2UIComponents } from '../server/harness/a2ui.ts';
import { parseDiagramSpec, prepareDiagram } from '../src/shared/diagramLayout.ts';
import { sanitizeSvg } from '../src/shared/svgSanitize.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { invokeGatewayModel } from '../server/gateway.ts';
import { TURN_SYSTEM_INSTRUCTION } from '../server/desktopDesigner.ts';
import { buildHarnessSystemPrompt } from '../server/harness/prompts.ts';

const { values: o } = parseArgs({ options: {
  only: { type: 'string', multiple: true }, replay: { type: 'string' }, model: { type: 'string' }, 'base-url': { type: 'string' }, out: { type: 'string' },
} });

const hours = [{小时:'22时',目标:80,完成:79},{小时:'23时',目标:90,完成:61},{小时:'00时',目标:70,完成:67}];
const losses = [{原因:'换模',时长:36,次数:2},{原因:'缺料',时长:15,次数:5},{原因:'待检',时长:9,次数:1}];
const cases = {
  desktop: '二号线夜班还在生产，交班桌面要让班长看出哪小时落后最多。每小时产量（件）来自 worldId=mes、operationId=shift 的 data.items，样本如下。' +
    JSON.stringify(hours),
  a2ui: '二号线夜班截至零点，停机先查哪类？按损失时间排名，图上给出答案，不附表。SQL 已按分钟降序汇总，返回单个 A2UI chart 组件 JSON，沿用查询结果无需重复 data。' +
    JSON.stringify(losses),
  svg: '工艺规定焊接后试压，不合格退回焊接，复检合格才可入库。给新员工分步图示返修后能否直接入库。只返回 diagram 的 JSON 对象。',
};
// 参考答案只在本地算，不发送给模型。工序名和放行条件仅适用于这份合成工艺。
const [top] = buildParetoRows(losses, '原因', '时长');
const reference = {
  desktop: productionGap(hours, '小时', ['目标', '完成'], '件'),
  a2ui: { category: top.label, minutes: top.value, sharePct: top.sharePct },
  svg: ['焊接→试压', '试压→焊接', '试压→入库'],
};
function inspect(id: string, text: string) {
  const raw = JSON.parse(text.trim().replace(/^```\w*\s*/, '').replace(/```$/, ''));
  if (id === 'desktop') {
    const { blocks, problems } = normalizeBlocks(raw.spec?.blocks ?? [{
      id: 'shift', label: '产量', worldId: 'mes', operationId: 'shift', type: 'list', path: 'data.items', chart: raw,
    }]);
    const root = desktopBlockEngine.buildRoot({ data: { items: hours } });
    if (!blocks.some(b => b.chart)) problems.push('没有主图');
    return { reply: raw.reply, problems, blocks: blocks.map(b => {
      const r = desktopBlockEngine.evaluateBlock(b, root);
      return { chart: b.chart, ok: r.ok, reason: r.reason, gap: r.chart?.gap };
    }) };
  }
  if (id === 'a2ui') {
    const keys = Object.keys(losses[0]);
    const problems = findBrokenComponents([raw], keys);
    if (problems.length) return { problems };
    const [chart] = normalizeA2UIComponents([raw], losses, keys);
    if (chart?.kind !== 'chart' || chart.xKey !== '原因' || chart.series[0]?.dataKey !== '时长') {
      return { problems: ['没有按原因展示停机时长'] };
    }
    return { chartType: chart.chartType, title: chart.title, data: chart.data };
  }
  const spec = parseDiagramSpec(raw);
  const labels = new Map(spec.zones.flatMap(z => z.nodes.map(n => [n.id, n.title] as const)));
  const routes = spec.edges.map(e => labels.get(e.from) + '→' + labels.get(e.to));
  const problems = [];
  if (labels.size !== 3 || !reference.svg.every(r => routes.includes(r)) || routes.some(r => !reference.svg.includes(r))) {
    problems.push('路线与工艺不符');
  }
  if (!spec.edges.some((e, i) => routes[i] === '试压→入库' && e.label === '合格')) problems.push('需核对放行条件');
  if (!spec.views?.length) problems.push('缺少分步讲解');
  return { svg: !!sanitizeSvg(prepareDiagram(spec, true)()).svg, routes, problems };
}

function report(id: string, text: string) {
  if (!Object.hasOwn(reference, id)) throw Error('未知题目');
  console.log(id, '基准', JSON.stringify(reference[id as keyof typeof reference]));
  try { console.log(id, JSON.stringify(inspect(id, text))); }
  catch (e) { console.log(id, e instanceof Error ? e.message : String(e)); }
}

if (o.replay) {
  for (const row of JSON.parse(readFileSync(o.replay, 'utf8')).outputs) report(row.id, row.text);
} else {
  if (!o.model || !o['base-url'] || !o.out) throw Error('需要 --model、--base-url 和 --out');
  const outputs = [];
  for (const [id, question] of Object.entries(cases)) {
    if (o.only && !o.only.includes(id)) continue;
    const systemInstruction = id === 'desktop' ? TURN_SYSTEM_INSTRUCTION : buildHarnessSystemPrompt({
      tools: [], tables: [], docs: [], queryText: question, workflow: 'general_qa', matchedSkills: [],
    });
    const { text } = await invokeGatewayModel({ endpoint: { provider: 'local', modelId: o.model, baseUrl: o['base-url'] },
      tier: 'lightweight', systemInstruction, messages: [{ role: 'user', text: question }], maxOutputTokens: 800, allowTools: false });
    outputs.push({ id, question, text });
    writeFileSync(o.out, JSON.stringify({ model: o.model, outputs }, null, 2) + '\n');
    report(id, text ?? '');
  }
}
