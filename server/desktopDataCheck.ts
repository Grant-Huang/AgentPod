import { createHmac, randomBytes } from 'node:crypto';
import { evaluateSpecReadiness, type DesktopDesignSpec, type SpecReadiness } from '../src/shared/desktopSpec.ts';
import type { DesktopManifest, DesktopWorldOption } from '../src/shared/desktopTypes.ts';
import { businessFields } from '../src/shared/desktopData.ts';
import { BLOCK_STATE_LABELS, desktopBlockEngine } from '../src/shared/desktopBlocks.ts';
import { pagedListKey, readRemainingPages } from './queryPages.ts';
import { ReferenceLedger, pickStrings } from './world/queryGuard.ts';
import type { WorldRegistry } from './world/registry.ts';

// Only a digest of the reviewed scope travels back to the client. Never sign sample values.
const key = randomBytes(32);
export async function reviewDesktopScope(spec: DesktopDesignSpec, worlds: DesktopWorldOption[], reg: WorldRegistry, signal?: AbortSignal,
  beforeSign?: (review: SpecReadiness) => Promise<void>,
): Promise<SpecReadiness> {
  const readiness = evaluateSpecReadiness(spec);
  const checks: NonNullable<SpecReadiness['checks']> = [];
  const scope = [];
  const refs = new ReferenceLedger();
  const results = new Map<string, Record<string, unknown>>();
  // 每个读取绑定的真实回包根（data + objects），供必需区块逐块核验
  const roots = new Map<string, unknown>();
  for (const b of spec.bindings) {
    signal?.throwIfAborted();
    const world = worlds.find(w => !w.unavailable && w.worldId === b.worldId);
    const op = world?.operations.find(o => o.id === b.operationId && o.status === 'enabled' && !o.disabledByPolicy);
    const fail = (reason: string) => readiness.blockers.push(b.label + ' · ' + reason);
    if (!world || !op) { fail('接口不可用或已停用'); continue; }
    if (op.kind === 'write' || op.kind === 'subscribe') {
      // Optional interactions can accompany a verified read. Never execute them to probe a desktop.
      scope.push([world.source, op]);
      continue;
    }
    const args = { ...b.arguments };
    for (const p of op.parameters ?? []) {
      if (!p.fromOperation || !p.fromField || !p.required || args[p.name] !== undefined) continue;
      const upstream = results.get(JSON.stringify([b.worldId, p.fromOperation]));
      const values = upstream ? pickStrings(upstream, p.fromField) : [];
      if (values.length === 1) args[p.name] = values[0];
    }
    const missing = op.parameters?.filter(p => p.required && args[p.name] == null).map(p => p.name) ?? [];
    if (op.kind === 'observe') {
      if (op.mode === 'get' && (typeof args.id !== 'string' || !args.id.trim())) missing.push('id');
      if (Object.keys(args).some(k => k !== 'id' || op.mode !== 'get')) { fail('观测参数与接口不匹配'); continue; }
    }
    if (missing.length) { fail('请补充试读参数 ' + missing.join('、')); continue; }
    try {
      const { caps } = await reg.visibleOperations(b.worldId);
      scope.push([caps.card?.source, caps.card?.cardRevision, op]);
      let rows: Record<string, unknown>[];
      if (op.kind === 'query') {
        const query = (a: typeof args) => reg.query(b.worldId, { operation: op.id, arguments: a }, { refs });
        const first = await query(args);
        // 与运行态同一套续页，否则试读只看首页，会误拒需要全部记录的图
        const listKey = pagedListKey(spec.blocks, b.worldId, op.id, b.arguments);
        const r = listKey ? await readRemainingPages(first, args, listKey, query, Date.now, op.parameters) : first;
        scope.push([r.readSession, r.sourceFingerprint, r.scope]);
        results.set(JSON.stringify([b.worldId, op.id]), r.data);
        roots.set(JSON.stringify([b.worldId, b.operationId]), desktopBlockEngine.buildRoot({ data: r.data }));
        rows = r.data.ok === false ? [] : [r.data];
      } else {
        const r = await reg.observe(b.worldId, {
          selection: { type: op.objectType!, ...(op.mode === 'get' ? { id: String(args.id) } : {}) }, limit: 1,
        });
        scope.push([r.readSession, r.sourceFingerprint, r.scope]);
        rows = r.objects.map(o => o.state);
        roots.set(JSON.stringify([b.worldId, b.operationId]), desktopBlockEngine.buildRoot({ objects: r.objects }));
      }
      // 读了却没有区块展示，等于把用户要的内容悄悄漏掉还判为可生成（#271 第 3 项）。
      // 例外：只为别的绑定提供参数的上游查询，不需要自己的区块。
      const feedsOther = spec.bindings.some(o => o !== b && o.worldId === b.worldId
        && world.operations.find(x => x.id === o.operationId)?.parameters?.some(p => p.fromOperation === op.id));
      if (spec.blocks.length && !feedsOther && !spec.blocks.some(x => x.worldId === b.worldId && x.operationId === b.operationId)) {
        fail('已读取但没有对应的可核验区块，请补上区块，或移除这个接口及依赖它的内容');
      }
      const fields = businessFields(rows);
      if (!fields.length) { fail('未读到业务数据，请调整范围或移除此项'); continue; }
      checks.push({ worldId: b.worldId, operationId: op.id, source: world.source ?? world.label, fields });
    } catch (error) {
      signal?.throwIfAborted();
      fail((error as { code?: string })?.code === 'INVALID_ARGUMENT' ? '试读参数无效，请核对筛选条件' : '试读失败，请检查连接和权限后重试');
    }
  }
  // 必需区块：宿主按真实回包逐块校验。读错路径、空明细、类型不符都指出具体区块与原因，不放行（#255）
  const blockChecks: NonNullable<SpecReadiness['blocks']> = [];
  for (const block of spec.blocks) {
    const root = roots.get(JSON.stringify([block.worldId, block.operationId]));
    if (root === undefined) {
      // 写入、订阅等非试读操作也可能被错误用于必需区块，不能借另一个成功的读取放行。
      readiness.blockers.push('区块「' + block.label + '」没有可核验的读取结果');
      blockChecks.push({ id: block.id, label: block.label, ok: false, state: 'missing_path', reason: '来源未能读取', signature: 'unread' });
      continue;
    }
    const r = desktopBlockEngine.evaluateBlock(block, root);
    blockChecks.push({ id: block.id, label: block.label, ok: r.ok, state: r.state, ...(r.ok ? {} : { reason: r.reason }), signature: r.signature });
    if (!r.ok) readiness.blockers.push('区块「' + block.label + '」（' + block.id + '）· ' + BLOCK_STATE_LABELS[r.state] + '：' + r.reason);
  }
  readiness.blocks = blockChecks;
  if (!checks.length) readiness.blockers.push('需要至少一个能读到业务数据的 MCP 接口');
  readiness.checks = checks;
  // Review once against the same reads. Sign the final notes, never a preliminary scope.
  if (!readiness.blockers.length && beforeSign) await beforeSign(readiness);
  if (readiness.blockers.length) readiness.state = 'blocked';
  else {
    // Notes may be appended after normalization. Keep their key order stable on readback.
    const { scopeNotes, ...core } = spec;
    readiness.scope = createHmac('sha256', key).update(JSON.stringify([core, scopeNotes, scope, checks])).digest('hex');
  }
  return readiness;
}

export function matchesDesktopScope(manifest: DesktopManifest, spec: DesktopDesignSpec): boolean {
  const bindings = new Set(spec.bindings.map(b => JSON.stringify([b.worldId, b.operationId])));
  return bindings.size > 0 && manifest.operations.length === bindings.size &&
    new Set(manifest.operations.map(op => op.id)).size === bindings.size &&
    manifest.operations.every(op => bindings.delete(JSON.stringify([op.worldId, op.operationId]))) &&
    manifest.worldIds.every(id => spec.bindings.some(b => b.worldId === id));
}
