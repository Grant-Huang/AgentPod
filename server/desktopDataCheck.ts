import { timeContextToWire } from '../src/shared/worldTime.ts';
import { createHmac, randomBytes } from 'node:crypto';
import { evaluateSpecReadiness, SPEC_LIMITS, type DesktopDesignSpec, type SpecReadiness } from '../src/shared/desktopSpec.ts';
import type { DesktopManifest, DesktopWorldOperation, DesktopWorldOption } from '../src/shared/desktopTypes.ts';
import { blockFieldsRead, businessFields } from '../src/shared/desktopData.ts';
import { BLOCK_STATE_LABELS, desktopBlockEngine } from '../src/shared/desktopBlocks.ts';
import { pagedListKey, readRemainingPages, type PageInterruption } from './queryPages.ts';
import { fillUpstreamArguments, takesOnlyOne, type UpstreamResult } from './upstreamArgs.ts';
import { ReferenceLedger } from './world/queryGuard.ts';
import type { WorldRegistry } from './world/registry.ts';

/**
 * 本次试读真正用了哪些条件、哪些没有限定。每次试读按当时的参数重写，
 * 不存进规格：存进去会被规划模型照抄或丢掉，用户补条件后就与实际读取不符。
 * confirmed 是规格里的参数，args 还包含由上游接口自动带入的。
 */
function describeConditions(op: DesktopWorldOperation, confirmed: Record<string, unknown> | undefined, args: Record<string, unknown>): string {
  const used = Object.entries(args).map(([k, v]) => {
    const from = confirmed?.[k] === undefined ? op.parameters?.find((p) => p.name === k)?.fromOperation : undefined;
    return `${k}=${String(v)}${from ? `（由 ${from} 自动带入，每次读取重新取值）` : ''}`;
  });
  // 翻页参数不影响读什么范围，不列；参数名是英文，附上说明的第一小句
  const open = (op.parameters ?? []).filter((p) => args[p.name] === undefined && !/^(?:cursor|offset|limit)$/.test(p.name)).map((p) => {
    const first = p.description?.split(/[，,。；;：:（(]/)[0].trim() ?? '';
    const about = first.length > 24 ? `${first.slice(0, 24)}…` : first;
    return about ? `${p.name}（${about}）` : p.name;
  });
  return (used.join('、') || '没有限定') + (open.length ? `；未限定 ${open.join('、')}，按来源默认范围读取` : '');
}

/** 服务端生成的“读了却没有区块”提示。不占规划与复核说明的 8 条名额 */
export const UNCOVERED_NOTE = /^有 \d+ 项读取没有可核验的区块/;

// Only a digest of the reviewed scope travels back to the client. Never sign sample values.
const key = randomBytes(32);
export async function reviewDesktopScope(spec: DesktopDesignSpec, worlds: DesktopWorldOption[], reg: WorldRegistry, signal?: AbortSignal,
  beforeSign?: (review: SpecReadiness) => Promise<void>,
): Promise<SpecReadiness> {
  const readiness = evaluateSpecReadiness(spec);
  const checks: NonNullable<SpecReadiness['checks']> = [];
  const scope = [];
  const refs = new ReferenceLedger();
  const results = new Map<string, UpstreamResult>();
  // 每个读取绑定的真实回包根（data + objects），供必需区块逐块核验
  const roots = new Map<string, unknown>();
  const uncovered: string[] = [];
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
    // 与页面运行时（desktops.ts）同一套带入规则，否则试读通过的区块到页面上会缺参数（#434）
    const { args, problems } = await fillUpstreamArguments(op.parameters, { ...b.arguments },
      async (id) => results.get(JSON.stringify([b.worldId, id])));
    const missing = op.parameters?.filter(p => p.required && args[p.name] == null).map(p => p.name) ?? [];
    if (op.kind === 'observe') {
      if (op.mode === 'get' && (typeof args.id !== 'string' || !args.id.trim())) missing.push('id');
      if (Object.keys(args).some(k => k !== 'id' || op.mode !== 'get')) { fail('观测参数与接口不匹配'); continue; }
    }
    if (missing.length) { fail('请补充试读参数 ' + missing.join('、') + (problems.length ? `（${problems.join('；')}）` : '')); continue; }
    try {
      const { caps } = await reg.visibleOperations(b.worldId);
      scope.push([caps.card?.source, caps.card?.cardRevision, op]);
      let rows: Record<string, unknown>[];
      if (op.kind === 'query') {
        const query = (a: typeof args) => reg.query(b.worldId, { operation: op.id, arguments: a }, { refs });
        const first = await query(args);
        // 与运行态同一套续页，否则试读只看首页，会误拒需要全部记录的图
        const listKey = pagedListKey(spec.blocks, b.worldId, op.id, b.arguments);
        let interrupted: PageInterruption | undefined;
        const r = listKey ? await readRemainingPages(first, args, listKey, query, Date.now, op.parameters, (i) => { interrupted = i; }) : first;
        scope.push([r.readSession, r.sourceFingerprint, r.scope]);
        // 供下游取参数：与运行时一致，用户只取 1 条时只看首页
        results.set(JSON.stringify([b.worldId, op.id]), takesOnlyOne(args) ? { data: first.data, truncated: first.truncated, args }
          : { data: r.data, truncated: r.truncated, args, interrupted });
        roots.set(JSON.stringify([b.worldId, b.operationId]), desktopBlockEngine.buildRoot({ data: r.data, time_context: r.timeContext && timeContextToWire(r.timeContext) }));
        rows = r.data.ok === false ? [] : [r.data];
      } else {
        const r = await reg.observe(b.worldId, {
          selection: { type: op.objectType!, ...(op.mode === 'get' ? { id: String(args.id) } : {}) }, limit: 1,
        });
        scope.push([r.readSession, r.sourceFingerprint, r.scope]);
        rows = r.objects.map(o => o.state);
        roots.set(JSON.stringify([b.worldId, b.operationId]), desktopBlockEngine.buildRoot({ objects: r.objects }));
      }
      // 读了却没有区块：可能是只供页面筛选用，也可能是漏了用户要的内容，这里分不出来，
      // 所以列给用户确认，不悄悄判为就绪（#271 第 3 项）。真正给别的绑定带入必填参数的上游查询不列。
      const feedsOther = spec.bindings.some(o => o !== b && o.worldId === b.worldId
        && world.operations.find(x => x.id === o.operationId)?.parameters?.some(p =>
          p.fromOperation === op.id && p.required && o.arguments?.[p.name] == null));
      if (spec.blocks.length && !feedsOther && !spec.blocks.some(x => x.worldId === b.worldId && x.operationId === b.operationId)) {
        uncovered.push(b.label);
      }
      const fields = businessFields(rows);
      if (!fields.length) { fail('未读到业务数据，请调整范围或移除此项'); continue; }
      checks.push({ worldId: b.worldId, operationId: op.id, source: world.source ?? world.label, fields, conditions: describeConditions(op, b.arguments, args) });
    } catch (error) {
      signal?.throwIfAborted();
      fail((error as { code?: string })?.code === 'INVALID_ARGUMENT' ? '试读参数无效，请核对筛选条件' : '试读失败，请检查连接和权限后重试');
    }
  }
  // 写进范围提示：对话、AI 提议、生成和固化都经过这里，提示进签名，用户确认后才能生成。
  // 警示放在前面，名称再多也不会被截掉
  // 先去掉以前生成的同类提示：接口移除或数量变化后，旧提示不能留着让用户再确认
  const kept = (spec.scopeNotes ?? []).filter((n) => !UNCOVERED_NOTE.test(n));
  if (uncovered.length) {
    // 截断后去掉末尾空格，与规格规整的结果一致，否则签名对不上
    kept.unshift(`有 ${uncovered.length} 项读取没有可核验的区块，页面不保证显示，要显示请补上区块：${uncovered.join('、')}`.slice(0, SPEC_LIMITS.chars).trim());
  }
  if (kept.length) spec.scopeNotes = kept;
  else delete spec.scopeNotes;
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
    // 区块用到的字段排在前面，后续按数量截短时也不会丢
    const read = checks.find((c) => c.worldId === block.worldId && c.operationId === block.operationId);
    if (read) read.fields = [...new Set([...blockFieldsRead(block, root), ...read.fields])];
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
    // 条件说明不签名：规格里的参数和接口定义已签名；自动带入的值随上游变化，签了会让用户反复确认，只在说明里写明每次重新取值。
    // Notes may be appended after normalization. Keep their key order stable on readback.
    const { scopeNotes, ...core } = spec;
    readiness.scope = createHmac('sha256', key).update(JSON.stringify([core, scopeNotes, scope, checks.map(({ conditions: _conditions, ...c }) => c)])).digest('hex');
  }
  return readiness;
}

/**
 * 把已确认的规格写进 Manifest：必需区块，以及各读取接口的已确认参数。
 * 参数供服务端替下游接口读上游时使用（#434）；没有区块的上游接口，参数在别处查不到。模型和页面写的同名字段一律忽略。
 */
export function applyConfirmedSpec(manifest: DesktopManifest, spec: DesktopDesignSpec): void {
  manifest.blocks = spec.blocks;
  for (const op of manifest.operations) {
    const confirmed = spec.bindings.find(b => b.worldId === op.worldId && b.operationId === op.operationId)?.arguments;
    if (op.access === 'read' && confirmed && Object.keys(confirmed).length) op.confirmedArguments = confirmed;
    else delete op.confirmedArguments;
  }
}

export function matchesDesktopScope(manifest: DesktopManifest, spec: DesktopDesignSpec): boolean {
  const bindings = new Set(spec.bindings.map(b => JSON.stringify([b.worldId, b.operationId])));
  return bindings.size > 0 && manifest.operations.length === bindings.size &&
    new Set(manifest.operations.map(op => op.id)).size === bindings.size &&
    manifest.operations.every(op => bindings.delete(JSON.stringify([op.worldId, op.operationId]))) &&
    manifest.worldIds.every(id => spec.bindings.some(b => b.worldId === id));
}
