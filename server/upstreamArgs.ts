/**
 * 引用型必填参数的自动带入（#434）。
 *
 * 能力卡片里带 `from` 的参数，值由另一个接口的结果提供。试读（desktopDataCheck.ts）和
 * 页面运行时（desktops.ts）必须用同一套规则，否则会出现“试读通过、页面却缺参数”。
 * 规则：只补没填的必填参数；上游恰好给出一个值才带入，零个或多个都不替用户猜。
 */
import { pickStrings } from './world/queryGuard.ts';

export interface UpstreamParameter {
  name: string;
  required?: boolean;
  fromOperation?: string;
  fromField?: string;
}

/**
 * @param read 按操作编号给出上游结果；上游不在已确认的接口里时返回 undefined，此时参数保持缺失，由调用方报缺参
 * @returns args 补齐后的参数；problems 上游读到了却不能确定取哪个值的原因，可直接给用户看
 */
export async function fillUpstreamArguments<T extends Record<string, unknown>>(
  parameters: ReadonlyArray<UpstreamParameter> | undefined,
  args: T,
  read: (operationId: string) => Promise<Record<string, unknown> | undefined>,
): Promise<{ args: T; problems: string[] }> {
  const filled: Record<string, unknown> = { ...args };
  const problems: string[] = [];
  for (const p of parameters ?? []) {
    if (!p.fromOperation || !p.fromField || !p.required || filled[p.name] !== undefined) continue;
    const upstream = await read(p.fromOperation);
    if (!upstream) continue;
    const values = pickStrings(upstream, p.fromField);
    if (values.length === 1) filled[p.name] = values[0];
    else problems.push(`参数「${p.name}」取自「${p.fromOperation}」，它${values.length ? '返回了多个值，无法确定用哪一个' : '没有返回可用的值'}`);
  }
  return { args: filled as T, problems };
}
