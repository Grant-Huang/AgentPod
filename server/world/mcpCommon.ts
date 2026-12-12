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

/** tools/list 里一个工具的、协议一致性检查用得到的信息。 */
export interface ToolInfo {
  name: string;
  /**
   * MCP 工具注解 readOnlyHint。只有对方明确给了布尔值才有这个字段；
   * 它只是对方的**声明**（提示），不是安全保证，所以一致性检查只拿它核对"对方自己说的"。
   */
  readOnlyHint?: boolean;
}

/** 列出对方暴露的全部工具（tools/list，跟随 nextCursor 翻页，最多 20 页），带只读注解。 */
export async function listAllTools(request: RpcRequest): Promise<ToolInfo[]> {
  const tools: ToolInfo[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const r = await request('tools/list', cursor ? { cursor } : {});
    if (!Array.isArray(r?.tools)) throw new WorldError('INVALID_SOURCE_RESPONSE', 'tools/list 回包不符合 MCP 规范');
    for (const t of r.tools) {
      if (typeof t?.name !== 'string') continue;
      const hint = t.annotations?.readOnlyHint;
      tools.push(typeof hint === 'boolean' ? { name: t.name, readOnlyHint: hint } : { name: t.name });
    }
    if (typeof r.nextCursor !== 'string') return tools;
    cursor = r.nextCursor;
  }
  throw new WorldError('INVALID_SOURCE_RESPONSE', 'tools/list 翻页过多');
}

/** 只要工具名（tools/list，跟随 nextCursor 翻页）。 */
export async function listAllToolNames(request: RpcRequest): Promise<string[]> {
  return (await listAllTools(request)).map((t) => t.name);
}
