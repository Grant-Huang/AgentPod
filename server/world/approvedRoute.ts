import { parseDiagramSpec, prepareDiagram, type DiagramSpec } from '../../src/shared/diagramLayout.ts';
import { getWorldRegistry } from './config.ts';
import type { QueryResult } from './types.ts';

/** 已批准工艺路线的查询契约，见 docs/WORLD_CARD_V1_2.md。审批和生效由来源负责，这里只核对返回是否完整、能否无损画出。 */
export const APPROVED_ROUTE = 'approved_process_route@1';

/** 列出可用于绘图的路线查询：可见、启用、已验证，且声明了路线契约 */
export async function routeSources() {
  const registry = getWorldRegistry();
  const sources = [];
  for (const world of await registry.list()) {
    if ('unavailable' in world) continue;
    const visible = await registry.visibleOperations(world.worldId).catch(() => null);
    for (const op of visible?.operations ?? []) {
      if (op.kind === 'query' && op.status === 'enabled' && op.maturity === 'verified' && op.produces === APPROVED_ROUTE) {
        sources.push({ world_id: world.worldId, operation: op.id, label: op.label, parameters: op.parameters });
      }
    }
  }
  return sources;
}

// 一次查询只接受一条完整生效路线。通用图示允许的去重、缺省线型在这里不能悄悄改变工艺。
export function approvedRoute(world: string, result: QueryResult): (DiagramSpec & { start: string }) | undefined {
  const { route_id, revision, status, effective, complete, nodes, edges } = result.data;
  if (result.truncated || status !== 'approved' || effective !== true || complete !== true ||
      typeof route_id !== 'string' || !route_id.trim() || typeof revision !== 'string' || !revision.trim() ||
      !Array.isArray(nodes) || !Array.isArray(edges) || !edges.length ||
      // 图示会忽略节点里嵌套的内容，这里拒绝，避免漏画工序或关系
      nodes.some(n => n?.nodes?.length || n?.edges?.length)) return;
  let spec: DiagramSpec;
  try {
    spec = parseDiagramSpec({
      title: `工艺路线 · ${route_id}`, subtitle: `${world} · 已批准 · 版本 ${revision}`,
      zones: [{ id: '__route', title: '工序', nodes }], edges,
    });
  } catch { return; }
  if (spec.edges.length !== edges.length ||
      spec.edges.some((e, i) => e.kind !== edges[i].kind || !e.label || e.label !== edges[i].label)) return;
  // 从显式起点沿有向边遍历，允许回流，不按工序编号或数组顺序补线。
  const start = result.data.start;
  if (typeof start !== 'string' || !spec.zones[0].nodes.some(n => n.id === start)) return;
  const reachable = new Set([start]);
  for (const id of reachable) for (const edge of spec.edges) if (edge.from === id) reachable.add(edge.to);
  if (spec.zones[0].nodes.every(n => reachable.has(n.id))) return { ...spec, start };
}

// 只读取现有 views 的高亮索引，模型的标题、说明、连线和 SVG 均不进入文件。
export function routeArtifact(spec: DiagramSpec, diagram: unknown) {
  const indices = (diagram as { views?: { focusEdges?: unknown }[] } | undefined)?.views?.[0]?.focusEdges;
  const focus = Array.isArray(indices) && indices.length && indices.every(i => Number.isInteger(i) && spec.edges[i])
    ? indices as number[] : undefined;
  return { format: 'svg', title: spec.title, content: prepareDiagram(spec)(focus) };
}
