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

export async function reviewed(reg: WorldRegistry, raw?: unknown) {
  const worlds = await listDesktopWorldOptions(reg);
  const spec = normalizeSpec(raw ?? { goal: '看工单', sections: ['工单'],
    bindings: [{ worldId: worlds[0].worldId, operationId: worlds[0].operations[0].id }] }, worlds);
  const r = await reviewDesktopScope(spec, worlds, reg);
  if (!r.scope) throw new Error(r.blockers.join(','));
  return { ...spec, reviewId: r.scope };
}
