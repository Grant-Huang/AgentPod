/**
 * 引用型必填参数的自动带入（#434）。
 *
 * 能力卡片里带 `from` 的参数，值由另一个接口的结果提供。试读（desktopDataCheck.ts）和
 * 页面运行时（desktops.ts）必须用同一套规则，否则会出现“试读通过、页面却缺参数”。
 * 规则：只补没填的必填参数；上游恰好给出一个不同的值才带入，零个或多个都不替用户猜。
 * 值取自列表、而来源表明后面还有记录时也不带入；来源只给了更大的 total 时不算，它可能是别的合计。
 */
import { desktopBlockEngine } from '../src/shared/desktopBlocks.ts';
import type { PageInterruption } from './queryPages.ts';
import { pickStrings } from './world/queryGuard.ts';

export interface UpstreamParameter {
  name: string;
  required?: boolean;
  fromOperation?: string;
  fromField?: string;
}

export interface UpstreamResult {
  data: Record<string, unknown>;
  truncated?: boolean;
  /** 读上游用的参数；用户自己限定只取 1 条时，后面还有记录也不算没读全。更大的 limit 只是每页条数 */
  args?: Record<string, unknown>;
  /** 后续页可能因临时原因没读到 */
  interrupted?: PageInterruption;
}

/** 用户限定只取 1 条：取参数时只看首页，不续页，否则会把用户没要的记录也算进来，变成“多个值” */
export const takesOnlyOne = (args: Record<string, unknown> | undefined) => args?.limit === 1;

/** 取值路径是否经过列表。不经过的（如回包顶层的编号）与分页无关，后面还有没有记录都不影响它 */
function fromList(data: unknown, field: string): boolean {
  let at = data;
  for (const key of field.split('.')) {
    at = at && typeof at === 'object' ? (at as Record<string, unknown>)[key] : undefined;
    if (Array.isArray(at)) return true;
  }
  return false;
}

/** 上游结果里能不能确定唯一的值；不能时返回原因。transient 表示稍后重试可能就好，不需要用户改方案 */
function onlyValue({ data, truncated, args, interrupted }: UpstreamResult, field: string): { value: string } | { why: string; transient?: boolean } {
  // 来源明确说这次没读成时，回包里残留的值不能用（试读同样按没有数据处理）
  const values = data.ok === false ? [] : [...new Set(pickStrings(data, field))];
  if (values.length > 1) return { why: '返回了多个值，无法确定用哪一个' };
  if (interrupted && data.ok !== false && fromList(data, field)) {
    return { transient: true, why: interrupted.reason === 'changed'
      ? '在读取期间数据有变化，后面的记录没有读完，无法确定只有一个值。请稍后重试；如果一直这样，请回到设计会话，改用能确定唯一记录的条件'
      : '后面的记录这次没有读到，暂时无法确定只有一个值，请稍后重试' };
  }
  if (!values.length) return { why: '没有返回可用的值' };
  if (!takesOnlyOne(args) && fromList(data, field) && desktopBlockEngine.readCoverage({ data, truncated }, args)?.kind === 'more') {
    return { why: '还有没读完的记录，无法确定只有一个值' };
  }
  return { value: values[0] };
}

/**
 * @param read 按操作编号给出上游结果；上游不在已确认的接口里时返回 undefined，此时参数保持缺失，由调用方报缺参。
 *   同一次读取里，同一上游必须给出同一份结果，否则几个参数会拼成上游从未给出过的组合
 * @returns args 补齐后的参数；problems 上游读到了却不能确定取哪个值的原因，可直接给用户看；transient 只在这些原因全是临时的时候给出，
 *   其中 errors 是导致它们的读取错误，调用方据此决定怎么报（例如限频要带重试时间）
 */
export async function fillUpstreamArguments<T extends Record<string, unknown>>(
  parameters: ReadonlyArray<UpstreamParameter> | undefined,
  args: T,
  read: (operationId: string) => Promise<UpstreamResult | undefined>,
): Promise<{ args: T; problems: string[]; transient?: { errors: unknown[] } }> {
  const filled: Record<string, unknown> = { ...args };
  const problems: string[] = [];
  const errors: unknown[] = [];
  let lasting = false;
  for (const p of parameters ?? []) {
    if (!p.fromOperation || !p.fromField || !p.required || filled[p.name] !== undefined) continue;
    const upstream = await read(p.fromOperation);
    if (!upstream) continue;
    const found = onlyValue(upstream, p.fromField);
    if ('value' in found) filled[p.name] = found.value;
    else {
      problems.push(`参数「${p.name}」取自「${p.fromOperation}」，它${found.why}`);
      if (!found.transient) lasting = true;
      else if (upstream.interrupted?.reason === 'failed') errors.push(upstream.interrupted.error);
    }
  }
  return { args: filled as T, problems, ...(problems.length && !lasting ? { transient: { errors } } : {}) };
}
