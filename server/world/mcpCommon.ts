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

export interface DetailedToolInfo {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

export interface McpResourceInfo {
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
}

export interface McpPromptInfo {
  name: string;
  description?: string;
}

/** 列出对方暴露的完整工具描述与 Schema（用于外部 MCP 只读发现与评估，最多 20 页）。 */
export async function listDetailedTools(request: RpcRequest): Promise<DetailedToolInfo[]> {
  const tools: DetailedToolInfo[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const r = await request('tools/list', cursor ? { cursor } : {});
    if (!Array.isArray(r?.tools)) throw new WorldError('INVALID_SOURCE_RESPONSE', 'tools/list 回包不符合 MCP 规范');
    for (const t of r.tools) {
      if (typeof t?.name !== 'string') continue;
      const a = t.annotations && typeof t.annotations === 'object' ? t.annotations : undefined;
      const annotations = a
        ? {
            ...(typeof a.readOnlyHint === 'boolean' ? { readOnlyHint: a.readOnlyHint } : {}),
            ...(typeof a.destructiveHint === 'boolean' ? { destructiveHint: a.destructiveHint } : {}),
            ...(typeof a.idempotentHint === 'boolean' ? { idempotentHint: a.idempotentHint } : {}),
            ...(typeof a.openWorldHint === 'boolean' ? { openWorldHint: a.openWorldHint } : {}),
          }
        : undefined;
      tools.push({
        name: t.name,
        ...(typeof t.description === 'string' && t.description.trim() ? { description: t.description.trim() } : {}),
        ...(t.inputSchema && typeof t.inputSchema === 'object' && !Array.isArray(t.inputSchema)
          ? { inputSchema: t.inputSchema as Record<string, unknown> }
          : {}),
        ...(annotations && Object.keys(annotations).length > 0 ? { annotations } : {}),
      });
    }
    if (typeof r.nextCursor !== 'string') return tools;
    cursor = r.nextCursor;
  }
  throw new WorldError('INVALID_SOURCE_RESPONSE', 'tools/list 翻页过多');
}

/** 列出对方暴露的全部工具（tools/list，跟随 nextCursor 翻页，最多 20 页），带只读注解。 */
export async function listAllTools(request: RpcRequest): Promise<ToolInfo[]> {
  return (await listDetailedTools(request)).map((t) =>
    typeof t.annotations?.readOnlyHint === 'boolean'
      ? { name: t.name, readOnlyHint: t.annotations.readOnlyHint }
      : { name: t.name },
  );
}

/** 只要工具名（tools/list，跟随 nextCursor 翻页）。 */
export async function listAllToolNames(request: RpcRequest): Promise<string[]> {
  return (await listAllTools(request)).map((t) => t.name);
}

/** 可选读取 resources/list；不支持时静默返回空数组。 */
export async function listMcpResources(request: RpcRequest): Promise<McpResourceInfo[]> {
  try {
    const r = await request('resources/list', {});
    if (!Array.isArray(r?.resources)) return [];
    return r.resources
      .filter((x: any) => typeof x?.uri === 'string')
      .slice(0, 100)
      .map((x: any) => ({
        uri: x.uri,
        ...(typeof x.name === 'string' ? { name: x.name } : {}),
        ...(typeof x.description === 'string' ? { description: x.description } : {}),
        ...(typeof x.mimeType === 'string' ? { mimeType: x.mimeType } : {}),
      }));
  } catch {
    return [];
  }
}

/** 可选读取 prompts/list；不支持时静默返回空数组。 */
export async function listMcpPrompts(request: RpcRequest): Promise<McpPromptInfo[]> {
  try {
    const r = await request('prompts/list', {});
    if (!Array.isArray(r?.prompts)) return [];
    return r.prompts
      .filter((x: any) => typeof x?.name === 'string')
      .slice(0, 100)
      .map((x: any) => ({
        name: x.name,
        ...(typeof x.description === 'string' ? { description: x.description } : {}),
      }));
  } catch {
    return [];
  }
}

/** 最小的 MCP 调用抽象：调用一个工具，返回其结构化结果（structuredContent）。 */
export interface McpToolCaller {
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  /** 列出对方暴露的工具名（用于协议一致性检查）；不支持的传输可不实现 */
  listTools?(): Promise<string[]>;
  /** 同上，但带 readOnlyHint 注解（一致性检查 C19 用）；不支持的传输可不实现 */
  listToolInfos?(): Promise<ToolInfo[]>;
  close(): Promise<void>;
}
