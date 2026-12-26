/**
 * 引用型必填参数的自动带入（#434）。
 *
 * 能力卡片里带 `from` 的参数，值由另一个接口的结果提供。试读（desktopDataCheck.ts）和
 * 页面运行时（desktops.ts）必须用同一套规则，否则会出现“试读通过、页面却缺参数”。
 * 规则：只补没填的必填参数；上游读全了、且恰好给出一个不同的值才带入，零个或多个都不替用户猜。
 */
import { desktopBlockEngine } from '../src/shared/desktopBlocks.ts';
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
  /** 读上游用的参数；用户自己限定了条数（如只看最近 1 条）时，后面还有记录也不算没读全 */
  args?: Record<string, unknown>;
}

/** 上游结果里能不能确定唯一的值；不能时返回原因 */
function onlyValue({ data, truncated, args }: UpstreamResult, field: string): { value: string } | { why: string } {
  // 来源明确说这次没读成时，回包里残留的值不能用（试读同样按没有数据处理）
  const values = data.ok === false ? [] : [...new Set(pickStrings(data, field))];
  if (!values.length) return { why: '没有返回可用的值' };
  if (values.length > 1) return { why: '返回了多个值，无法确定用哪一个' };
  if (args?.limit === undefined && desktopBlockEngine.readCoverage({ data, truncated }, args)?.kind === 'more') {
    return { why: '还有没读完的记录，无法确定只有一个值' };
  }
  return { value: values[0] };
}

/**
 * @param read 按操作编号给出上游结果；上游不在已确认的接口里时返回 undefined，此时参数保持缺失，由调用方报缺参。
 *   同一次读取里，同一上游必须给出同一份结果，否则几个参数会拼成上游从未给出过的组合
 * @returns args 补齐后的参数；problems 上游读到了却不能确定取哪个值的原因，可直接给用户看
 */
export async function fillUpstreamArguments<T extends Record<string, unknown>>(
  parameters: ReadonlyArray<UpstreamParameter> | undefined,
  args: T,
  read: (operationId: string) => Promise<UpstreamResult | undefined>,
): Promise<{ args: T; problems: string[] }> {
  const filled: Record<string, unknown> = { ...args };
  const problems: string[] = [];
  for (const p of parameters ?? []) {
    if (!p.fromOperation || !p.fromField || !p.required || filled[p.name] !== undefined) continue;
    const upstream = await read(p.fromOperation);
    if (!upstream) continue;
    const found = onlyValue(upstream, p.fromField);
    if ('value' in found) filled[p.name] = found.value;
    else problems.push(`参数「${p.name}」取自「${p.fromOperation}」，它${found.why}`);
  }
  return { args: filled as T, problems };
}
