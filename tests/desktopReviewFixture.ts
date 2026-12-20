import { listDesktopWorldOptions, normalizeSpec } from '../server/desktopDesigner.ts';
import { reviewDesktopScope } from '../server/desktopDataCheck.ts';
import { WorldRegistry } from '../server/world/registry.ts';

export function exampleRegistry(id = 'wo_list', worldId = 'mes') {
  const reg = new WorldRegistry();
  reg.register({ worldId, label: 'MES', backend: {
    async capabilities() {
      return {
        accessMode: 'read_only', objectTypes: ['work_order'], eventKinds: [], snapshotConsistency: 'consistent', actions: [],
        card: {
          cardVersion: '1.2', cardRevision: 'rev1', domain: { id: 'mes', label: '制造' },
          source: { system: 'test', label: 'MES', instance: 'line-01', version: '1', mappingVersion: '1' },
          identifiers: [], operations: [{ id, label: '工单', capability: 'production', kind: 'query', status: 'enabled', parameters: [] }],
        },
      };
    },
    async observe() { throw new Error('unexpected'); },
    async query(req) { return { operation: req.operation, truncated: false, data: { qty: 0 } }; },
    async close() {},
  } });
  return reg;
}

/** 为每个绑定补一个必需区块：列表类读取（observe）显示 objects 的 status 列，其余显示 data.qty。 */
function defaultBlocks(bindings: Array<{ worldId: string; operationId: string }>) {
  return bindings.map((b, i) => /read_list/.test(b.operationId)
    ? { id: 'orders' + i, label: '工单' + i, worldId: b.worldId, operationId: b.operationId, type: 'list', path: 'objects', columns: [{ key: 'status', label: '状态' }] }
    : { id: 'qty' + i, label: '数量' + i, worldId: b.worldId, operationId: b.operationId, type: 'number', path: 'data.qty' });
}

export async function reviewed(reg: WorldRegistry, raw?: unknown) {
  const worlds = await listDesktopWorldOptions(reg);
  const base = (raw as { bindings?: Array<{ worldId: string; operationId: string }> } | undefined)
    ?? { bindings: [{ worldId: worlds[0].worldId, operationId: worlds[0].operations[0].id }] };
  const full = { goal: '看工单', sections: ['工单'], ...(raw as object ?? {}), bindings: base.bindings,
    // 原始规格自带的区块若引用了别的接口（用例改了 bindings），按当前绑定重新补
    blocks: ((raw as { blocks?: Array<{ worldId: string; operationId: string }> } | undefined)?.blocks ?? [])
      .every((b) => base.bindings?.some((x) => x.worldId === b.worldId && x.operationId === b.operationId)) && (raw as { blocks?: unknown[] } | undefined)?.blocks?.length
      ? (raw as { blocks: unknown[] }).blocks : defaultBlocks(base.bindings ?? []) };
  const spec = normalizeSpec(full, worlds);
  const r = await reviewDesktopScope(spec, worlds, reg);
  if (!r.scope) throw new Error(r.blockers.join(','));
  return { ...spec, reviewId: r.scope };
}

/** 把一个候选补成固化请求：页面补上区块占位，Manifest 带区块映射，并经 verify-preview 取得服务端证据。 */
export async function withEvidence<T extends { spec: any; html: string; manifest: any }>(baseUrl: string, reg: WorldRegistry, body: T) {
  const worlds = await listDesktopWorldOptions(reg);
  const spec = normalizeSpec(body.spec, worlds);
  const holders = spec.blocks.map((b) => `<div data-ap-block="${b.id}"></div>`).join('');
  const html = body.html.includes('</body>') ? body.html.replace('</body>', holders + '</body>') : body.html + holders;
  const manifest = { ...body.manifest, blocks: spec.blocks };
  const readiness = await reviewDesktopScope(spec, worlds, reg);
  const blockChecks = Object.fromEntries((readiness.blocks ?? []).map((b) => [b.id, { ok: b.ok, signature: b.signature }]));
  const r = await fetch(baseUrl + '/api/desktops/verify-preview', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ spec: body.spec, html, manifest, blockChecks }),
  });
  const v = (await r.json()) as { previewEvidence?: string; error?: string };
  if (!v.previewEvidence) throw new Error('verify-preview 失败：' + (v.error ?? r.status));
  return { ...body, html, manifest, previewEvidence: v.previewEvidence };
}

// Respond only to the requirements actually sent for this turn.
export function verifiedTargets(text: string) {
  const { targets } = JSON.parse(text) as { targets: string[] };
  return { verdicts: targets.map(() => 'ok'), notes: [] };
}
