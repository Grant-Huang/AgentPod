/**
 * 两种 MCP 传输（stdio / Streamable HTTP）共用的结果解析。
 * 放在一处，保证两条传输对"协议级错误""缺少结构化结果""tools/list 翻页"的判断完全一致。
 */
import { WorldError } from './errors.ts';

/** 发一个 JSON-RPC 请求并返回 result 的函数（各传输自己实现）。 */
export type RpcRequest = (method: string, params: object) => Promise<any>;

/**
 * 取出 tools/call 的业务结果（structuredContent）。
 *  - isError === true：对方报协议级错误 → WORLD_UNAVAILABLE（不转发对方文案）；
 *  - 没有 structuredContent：对方没有按约定返回结构化结果 → INVALID_SOURCE_RESPONSE。
 */
export function unwrapToolResult(name: string, result: any): unknown {
  if (result?.isError === true) throw new WorldError('WORLD_UNAVAILABLE', `工具「${name}」返回协议级错误`);
  if (result?.structuredContent === undefined) {
    throw new WorldError('INVALID_SOURCE_RESPONSE', `工具「${name}」的回包缺少结构化结果`);
  }
  return result.structuredContent;
}

/** 列出对方暴露的全部工具名（tools/list，跟随 nextCursor 翻页，最多 20 页）。 */
export async function listAllToolNames(request: RpcRequest): Promise<string[]> {
  const names: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const r = await request('tools/list', cursor ? { cursor } : {});
    if (!Array.isArray(r?.tools)) throw new WorldError('INVALID_SOURCE_RESPONSE', 'tools/list 回包不符合 MCP 规范');
    for (const t of r.tools) if (typeof t?.name === 'string') names.push(t.name);
    if (typeof r.nextCursor !== 'string') return names;
    cursor = r.nextCursor;
  }
  throw new WorldError('INVALID_SOURCE_RESPONSE', 'tools/list 翻页过多');
}
