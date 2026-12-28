import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { A2UIComponent } from '../src/shared/types.ts';
import type { DesktopManifest } from '../src/shared/desktopTypes.ts';
import { describeScope, type ReadEvidence } from '../src/shared/worldEvidence.ts';
import type { CardOperation, QueryRequest, QueryResult } from './world/types.ts';
import type { DesktopInvokeThrottle } from './desktopThrottle.ts';
import type { WorldRegistry, SourceReadGate } from './world/registry.ts';
import { ReferenceLedger } from './world/queryGuard.ts';
import { fingerprintOf } from './world/policy.ts';
import { isToolIsolated } from './world/callBudget.ts';
import { getEnabledToolIds } from './skills.ts';

export class BindingError extends Error {}
type Result = QueryResult & ReadEvidence;
export interface ComponentRead {
  worldId: string;
  request: QueryRequest;
  result: Result;
  op: CardOperation;
}
type Row = Record<string, unknown>;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Never accept executable parameters from the model or from a component's display metadata.
function key() {
  const file = path.resolve('.agentpod_component_key');
  if (!fs.existsSync(file)) {
    try {
      fs.writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 });
    } catch (e) {
      if (!fs.existsSync(file)) throw e;
    }
  }
  return fs.readFileSync(file);
}
function seal(recipe: Recipe) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), nonce);
  const data = Buffer.concat([cipher.update(JSON.stringify(recipe), 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64url');
}
type Recipe = {
  worldId: string;
  request: QueryRequest;
  contract: string;
  component: string;
  shape: string;
  timeline?: string;
};
export function openBinding(ticket: string, c: A2UIComponent): Recipe {
  try {
    if (typeof ticket !== 'string' || ticket.length > 32000) throw Error();
    const buf = Buffer.from(ticket, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key(), buf.subarray(0, 12));
    decipher.setAuthTag(buf.subarray(12, 28));
    const recipe = JSON.parse(
      Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString()
    ) as Recipe;
    if (recipe.component !== digest(c)) throw Error();
    return recipe;
  } catch {
    throw new BindingError('绑定凭据失效，请从原查询重新分析');
  }
}
function contract(op: CardOperation, fingerprint: unknown) {
  return digest([fingerprint, op.id, op.fields, op.parameters, op.scope, op.produces, op.maturity, op.freshness]);
}
function complete(r: Result) {
  const d = r.data;
  return (
    r.sourceFingerprint &&
    !(
      typeof r.timeContext?.coverage === 'object' &&
      (r.timeContext.coverage.has_more ||
        (r.timeContext.coverage.requested_to_minute ?? 0) > (r.timeContext.coverage.covered_to_minute ?? Infinity))
    ) &&
    !r.truncated &&
    !r.sourceChanged &&
    d.ok !== false &&
    !d.truncated &&
    !d.has_more &&
    !d.hasMore &&
    !d.next_cursor &&
    !d.nextCursor
  );
}
function project(c: A2UIComponent, r: Result, initial: boolean) {
  if (!complete(r)) return;
  const d = r.data;
  const source = Array.isArray(d.items) ? d.items : Array.isArray(d.rows) ? d.rows : [d];
  if (!source.length || source.length > 500 || source.some((x) => !x || typeof x !== 'object' || Array.isArray(x)))
    return;
  if (
    source[0] !== d &&
    [d.total, d.total_count, d.totalRows].some((n) => typeof n === 'number' && n > source.length)
  )
    return;
  let fields: string[];
  if (c.kind === 'table') {
    if (c.sqlRef || source.length > 50 || (initial && c.totalRows !== undefined && c.totalRows !== source.length))
      return;
    fields = c.columns;
  } else if (c.kind === 'chart') {
    if (c.sqlRef || !c.series.length) return;
    fields = [c.xKey, ...(c.labelKey ? [c.labelKey] : []), ...c.series.map((s) => s.dataKey)];
  } else if (c.kind === 'metric_grid' && source.length === 1) {
    fields = c.items.map((i) => i.label);
  } else return;
  if (!fields.length || fields.some((k) => !k || ['__proto__', 'constructor', 'prototype'].includes(k))) return;
  const rows: Record<string, string | number | null>[] = [];
  for (const item of source as Row[]) {
    const row: Record<string, string | number | null> = {};
    for (const k of fields) {
      const v = item[k];
      if (
        !Object.hasOwn(item, k) ||
        !(typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) || v === null)
      )
        return;
      if (c.kind === 'chart' && c.series.some((s) => s.dataKey === k) && typeof v !== 'number') return;
      row[k] = v;
    }
    rows.push(row);
  }
  const shape =
    (source[0] === d ? 'scalar' : source === d.items ? 'items' : 'rows') +
    JSON.stringify(
      fields.map((k) => {
        const types = new Set(
          rows
            .map((row) => row[k])
            .filter((v) => v !== null)
            .map((v) => typeof v)
        );
        return [...types].sort();
      })
    );
  if (fields.some((k) => rows.every((row) => row[k] === null))) return;
  let component: A2UIComponent;
  if (c.kind === 'metric_grid') {
    if (initial && fields.some((k, i) => String(rows[0][k]) !== c.items[i].value)) return;
    component = { ...c, items: fields.map((label) => ({ label, value: String(rows[0][label]) })) };
  } else {
    const original = c.kind === 'chart' ? c.data : c.rows;
    if (
      initial &&
      (original.length !== rows.length ||
        rows.some((row, i) =>
          fields.some(
            (k) =>
              original[i][k] !== row[k] &&
              !(
                c.kind === 'chart' &&
                (k === c.xKey || k === c.labelKey) &&
                row[k] != null &&
                original[i][k] === String(row[k])
              )
          )
        ))
    )
      return;
    component =
      c.kind === 'table'
        ? { ...c, rows, totalRows: rows.length }
        : { ...c, data: rows, analysis: undefined, subtitle: undefined, meta: undefined };
  }
  if (Buffer.byteLength(JSON.stringify(component)) > 400000) return;
  return { component, shape };
}

export function issueBindings(
  components: A2UIComponent[],
  reads: ComponentRead[],
  windows: Record<number, 'single' | 'range' | 'fixed'> = {}
) {
  const bindings: Record<number, string> = {};
  for (const [index, c] of components.entries()) {
    const matches = new Map<string, Recipe>();
    for (const { worldId, request, result, op } of reads) {
      if (
        op.kind !== 'query' ||
        op.status !== 'enabled' ||
        op.parameters?.some((p) => p.from) ||
        op.id !== request.operation ||
        result.operation !== op.id
      )
        continue;
      const projected = project(c, result, true);
      if (!projected) continue;
      const recipe = {
        worldId,
        request,
        contract: contract(op, result.sourceFingerprint),
        component: digest(c),
        shape: projected.shape,
        timeline: result.timeContext?.timelineVersion,
      };
      matches.set(digest(recipe), recipe);
    }
    if (matches.size === 1) {
      const recipe = [...matches.values()][0];
      bindings[index] = seal(recipe);
      windows[index] = 'fixed';
      const day = reads
        .find((r) => r.worldId === recipe.worldId && r.request === recipe.request)
        ?.result.timeContext?.siteTime?.siteLocal?.split('T')[0];
      if (day) {
        try {
          rollDates(recipe.request, 'today', day);
          windows[index] = 'single';
          rollDates(recipe.request, '7d', day);
          windows[index] = 'range';
        } catch (e) {
          if (!(e instanceof BindingError)) throw e;
        }
      }
    }
  }
  return Object.keys(bindings).length ? bindings : undefined;
}

type WindowMode = import('../src/shared/componentDraft.ts').CollectedSnapshot['rolling'];
function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value);
  return Number.isFinite(+d) && d.toISOString().slice(0, 10) === value;
}
// Only accept explicit calendar dates. Never infer site time from the browser or shift timestamps.
export function rollDates(request: QueryRequest, mode: WindowMode, day: string) {
  const args = { ...request.arguments };
  const keys = Object.keys(args)
    .filter((k) => validDate(args[k]))
    .sort();
  const pair = ['end_date,start_date', 'endDate,startDate', 'date_from,date_to', 'from_date,to_date'].includes(
    keys.join(',')
  );
  const single = keys.length === 1 && ['date', 'business_date', 'businessDate', 'day'].includes(keys[0]);
  if (
    !validDate(day) ||
    !mode ||
    !['today', 'yesterday', '7d', '30d'].includes(mode) ||
    (!pair && !single) ||
    (single && mode.endsWith('d'))
  )
    throw new BindingError('此查询不支持所选滚动窗口，请选择原参数或匹配的日期范围');
  const shift = (n: number) => new Date(Date.parse(day) - n * 86400000).toISOString().slice(0, 10);
  const end = shift(mode === 'yesterday' ? 1 : 0);
  const start = mode === '7d' ? shift(6) : mode === '30d' ? shift(29) : end;
  const [a, b] = keys[0].startsWith('end') ? keys.reverse() : keys;
  args[a] = start;
  if (b) args[b] = end;
  return { request: { ...request, arguments: args }, label: start === end ? start : start + ' 至 ' + end };
}
export function bindingReader(
  registry: WorldRegistry,
  manifest?: DesktopManifest,
  throttle?: DesktopInvokeThrottle,
  fresh = false
) {
  const through: SourceReadGate | undefined = throttle
    ? async (source, call) => {
        const read = await throttle.readSource(
          registry,
          JSON.stringify([source.worldId, source.operation]),
          source.key,
          call,
          fresh
        );
        return read.value;
      }
    : undefined;
  const pending = new Map<string, Promise<Result>>();
  return async (ticket: string, c: A2UIComponent, rolling?: WindowMode) => {
    const recipe = openBinding(ticket, c);
    const { worldId, request } = recipe;
    const id = request.operation;
    if (
      manifest &&
      (!manifest.worldIds.includes(worldId) ||
        !manifest.operations.some(
          (o) => o.mode === 'query' && o.access === 'read' && o.worldId === worldId && o.operationId === id
        ))
    )
      throw new BindingError('目标桌面未授权此查询，请重新设计并确认权限');
    const allowed = () => getEnabledToolIds().has('world_query') && !isToolIsolated(worldId, id);
    if (!allowed()) throw new BindingError('查询已停用或隔离');
    const { caps, operations } = await registry.visibleOperations(worldId);
    const op = operations.find((o) => o.id === id && o.kind === 'query' && o.status === 'enabled');
    if (
      !op ||
      !caps.card ||
      op.parameters?.some((p) => p.from) ||
      contract(op, fingerprintOf(caps.card.source, caps.card.cardRevision)) !== recipe.contract
    )
      throw new BindingError('来源、权限或字段契约已变化，请重新分析');
    const fetchRead = async (request: QueryRequest) => {
      const queryKey = digest([worldId, request]);
      if (!pending.has(queryKey))
        pending.set(queryKey, registry.query(worldId, request, { refs: new ReferenceLedger(), through }));
      const result = await pending.get(queryKey)!;
      if (
        !allowed() ||
        result.operation !== id ||
        contract(op, result.sourceFingerprint) !== recipe.contract ||
        recipe.timeline !== result.timeContext?.timelineVersion
      )
        throw new BindingError('数据来源或时间线已变化，请重新分析');
      return result;
    };
    let result = await fetchRead(request);
    let windowLabel = '';
    if (rolling !== undefined) {
      const siteDay = (r: Result) => r.timeContext?.siteTime?.siteLocal?.split('T')[0];
      const day = siteDay(result);
      if (!day || caps.binding?.timeBasis.mode === 'snapshot' || result.sourceChanged)
        throw new BindingError('缺少可滚动的站点业务日期，请使用原参数');
      const next = rollDates(request, rolling, day);
      result = await fetchRead(next.request);
      if (siteDay(result) !== day) throw new BindingError('站点业务日期已变化，请重新刷新');
      windowLabel = '站点日期 · ' + next.label;
    }
    const projected = project(c, result, false);
    if (!projected || projected.shape !== recipe.shape)
      throw new BindingError('数据为空、不完整或字段类型变化，已暂停展示');
    const tc = result.timeContext;
    const note = [
      windowLabel,
      worldId,
      id,
      op.maturity === 'verified' ? '来源已验证' : '来源未标记为已验证',
      tc?.businessAsOf
        ? '业务截止 ' + tc.businessAsOf
        : result.asOf
          ? '来源时间 ' + result.asOf
          : '无业务截止时间',
      tc?.capturedAt && '采集 ' + tc.capturedAt,
      describeScope(result.scope),
      '仅限本次返回',
    ]
      .filter(Boolean)
      .join(' · ');
    return { snapshot: projected.component, note, checkedAt: new Date().toISOString() };
  };
}
