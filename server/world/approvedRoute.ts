import { parseDiagramSpec, prepareDiagram, type DiagramSpec } from '../../src/shared/diagramLayout.ts';
import { getWorldRegistry } from './config.ts';
import type { CardOperation, QueryResult } from './types.ts';

export const APPROVED_ROUTE = 'approved_process_route@1';

export const SIM_ROUTE = 'simulated_process_route@2';

export function matchesRoute(op: CardOperation, virtual: boolean, simulation: boolean) {
  return simulation ? virtual && op.produces === SIM_ROUTE && op.maturity === 'prototype'
    : !virtual && op.produces === APPROVED_ROUTE && op.maturity === 'verified';
}

export async function routeSources(simulation = false) {
  const registry = getWorldRegistry();
  const sources = [];
  for (const world of await registry.list()) {
    if ('unavailable' in world) continue;
    const visible = await registry.visibleOperations(world.worldId).catch(() => null);
    for (const op of visible?.operations ?? []) {
      if (op.kind === 'query' && op.status === 'enabled' && matchesRoute(op, visible?.caps.binding?.timeBasis.mode === 'run_virtual_minute', simulation)) {
        sources.push({ world_id: world.worldId, operation: op.id, label: op.label, parameters: op.parameters });
      }
    }
  }
  return sources;
}

// 一次查询只接受一条完整路线。通用图示允许的去重、缺省线型在这里不能悄悄改变工艺。
export function processRoute(world: string, result: QueryResult, simulation = false): (DiagramSpec & { start: string }) | undefined {
  const { route_id, revision, status, effective, complete, nodes, edges } = result.data;
  if (simulation ? status !== 'simulated' || effective !== undefined
    : status !== 'approved' || effective !== true || result.timeBase === 'run_virtual_minute') return;
  if (result.truncated || complete !== true ||
      typeof route_id !== 'string' || !route_id.trim() || typeof revision !== 'string' || !revision.trim() ||
      !Array.isArray(nodes) || !Array.isArray(edges) || !edges.length) return;
  let spec: DiagramSpec;
  try {
    spec = parseDiagramSpec({
      title: `${simulation ? '仿真工艺' : '工艺路线'} · ${route_id}`,
      subtitle: `${world} · ${simulation ? '仅供演示，禁止用于生产' : '已批准'} · 版本 ${revision}`,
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
    ? { title: '', note: '', focusNodes: [], focusEdges: indices } : undefined;
  return { format: 'svg', title: spec.title, content: prepareDiagram(spec)(focus) };
}
