// 只读接入验收。独立批准样本只作对照，不注册为来源或写入模型上下文。
import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { processRoute, routeArtifact, routeSources } from '../server/world/approvedRoute.ts';
import { getWorldRegistry } from '../server/world/config.ts';
import { ReferenceLedger } from '../server/world/queryGuard.ts';
import { runWorldTool } from '../server/world/tools.ts';
import { sanitizeSvg } from '../src/shared/svgSanitize.ts';

const simulation = process.argv[2] === '--simulation';
const [world_id, operation, sample, output] = process.argv.slice(simulation ? 3 : 2);
const sorted = (items: unknown[]) => items.map(item => JSON.stringify(item)).sort();

async function check() {
  if (!world_id || !operation || !sample) return '用法 node scripts/check-process-route.ts [--simulation] <世界> <操作> <样本.json> [预览.svg]';
  const data = JSON.parse(readFileSync(sample, 'utf8'));
  const expected = processRoute(world_id, { operation, truncated: false, data }, simulation);
  if (!expected) return '样本类型、版本或工序关系不符';
  if (!(await routeSources(simulation)).some(s => s.world_id === world_id && s.operation === operation))
    return '未找到可见、启用且匹配的工艺路线查询';

  let actual: ReturnType<typeof processRoute>;
  const result = await runWorldTool('world_query', {
    world_id, operation, arguments: { route_id: data.route_id, revision: data.revision },
  }, { routeSimulation: simulation, refs: new ReferenceLedger(), acceptRoute: spec => { actual = spec; } });
  if (!result.ok || !actual) return '路线查询失败或来源类型、版本及完整性校验未通过';
  if (expected.start !== actual.start) return '入口工序不一致';
  if (!isDeepStrictEqual(sorted(expected.zones[0].nodes), sorted(actual.zones[0].nodes))) return '工序清单不一致';
  const edges = new Set(sorted(actual.edges));
  const missing = sorted(expected.edges).filter(edge => !edges.delete(edge)).length;
  if (missing || edges.size) return `工序关系不一致，缺少 ${missing} 条，多出 ${edges.size} 条（含方向、条件和线型变化）`;

  const { svg } = sanitizeSvg(routeArtifact(actual, {}).content);
  if (output) writeFileSync(output, svg, { flag: 'wx', mode: 0o600 });
  console.log(`${simulation ? "仿真演示" : "已批准路线"}样本核对通过，共 ${actual.zones[0].nodes.length} 道工序、${actual.edges.length} 条关系。请复核图中返修和放行条件。`);
}

try {
  const failure = await check();
  if (failure) {
    console.error(failure);
    process.exitCode = 1;
  }
} catch {
  console.error('核验未完成，请检查样本、连接配置及预览文件路径（不覆盖已有文件）');
  process.exitCode = 1;
} finally {
  await getWorldRegistry().close();
}
