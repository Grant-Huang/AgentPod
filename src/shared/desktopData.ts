import type { DesktopRequiredBlock } from './desktopBlocks.ts';
import type { DesktopInvokeResult } from './desktopTypes.ts';

// 信封、站点与分页信息不能单独证明有业务数据。0 和 false 是有效业务值。
const metadata = /^(?:ok|as_of|asOf|observed_at|time_base|time_context|clock|site_id|run_id|operation|protocol_version|truncated|.*_cursor|snapshot_time|from|to|bucket_minutes|.*offset|limit|page|source|scope)$/;

export function businessFields(rows: unknown[]): string[] {
  const fields = new Set<string>();
  let budget = 2000;
  function visit(value: unknown, path: string, depth: number) {
    if (value == null || depth > 12 || fields.size >= 64 || --budget < 0) return;
    if (Array.isArray(value)) {
      for (const child of value.slice(0, 10)) visit(child, path, depth + 1);
    } else if (typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        // 嵌套的 operation 明细数组是业务数据（layers.operation 即“按工序分层”），与 desktopBlockCore 同一口径
        if (!metadata.test(k) || (k === 'operation' && path && Array.isArray(v) && v.some((x) => x && typeof x === 'object'))) visit(v, path ? path + '.' + k : k, depth + 1);
      }
    } else if (path && (typeof value === 'boolean' || Number.isFinite(value) || (typeof value === 'string' && value.trim()))) {
      fields.add(path.slice(0, 160));
    }
  }
  for (const row of rows) visit(row, '', 0);
  return [...fields].sort();
}

/** 路径上有没有真实的业务值；沿途的数组逐项都看，0 和 false 算有值 */
function hasValue(value: unknown, keys: string[]): boolean {
  if (Array.isArray(value)) return value.some((v) => hasValue(v, keys));
  if (!keys.length) return typeof value === 'boolean' || Number.isFinite(value) || (typeof value === 'string' && !!value.trim());
  return !!value && typeof value === 'object' && hasValue((value as Record<string, unknown>)[keys[0]], keys.slice(1));
}

/**
 * 区块声明用到、且真实回包里确实有值的字段。businessFields 只抽样前几行、最多 64 个，
 * 会漏掉区块要用的字段，字段复核就会误判为缺失，所以单独补上。
 */
export function blockFieldsRead(block: DesktopRequiredBlock, root: unknown): string[] {
  const c = (block.chart ?? {}) as Record<string, unknown>;
  const d = (block.derived ?? {}) as Record<string, unknown>;
  const series = Array.isArray(c.series) ? c.series.map((s: { key?: unknown }) => s?.key) : [];
  // 声明里的非路径文字（图型、单位等）在回包里取不到值，会自然排除
  const keys = [...(block.columns ?? []).map((x) => x.key), ...Object.values(c), ...series, ...Object.values(d).flat()]
    .filter((k): k is string => typeof k === 'string' && !!k);
  const paths = block.type === 'list' || block.derived ? keys.map((k) => block.path + '.' + k) : [block.path];
  return [...new Set(paths)].filter((p) => hasValue(root, p.split('.'))).map((p) => p.replace(/^(?:data|objects)\./, ''));
}

export function previewHasData(result: DesktopInvokeResult): boolean {
  if (!result.ok || result.dryRun || (result.data as { ok?: boolean } | undefined)?.ok === false) return false;
  return businessFields(result.objects?.map(o => (o as { state?: unknown })?.state) ?? [result.data]).length > 0;
}
