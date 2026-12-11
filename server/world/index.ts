/** World Adapter 对外入口（设计见 docs/WORLD_ADAPTER.md）。 */
export * from './types.ts';
export * from './errors.ts';
export type { WorldBackend } from './backend.ts';
export { WorldRegistry, type WorldRegistration, type WorldSummary } from './registry.ts';
export { McpWorldBackend, type McpBackendConfig, type McpToolCaller, type ToolMapping } from './mcpBackend.ts';
export { McpStdioCaller, type StdioOptions } from './stdioCaller.ts';
export { MomMcpBackend, type MomMcpOptions } from './momMcpBackend.ts';
export { getWorldRegistry, hasConfiguredWorlds, parseWorldConfig, LazyWorldBackend, backendFor, type WorldConfigEntry } from './config.ts';
export { runWorldTool, WORLD_TOOL_NAMES, type WorldToolName } from './tools.ts';
export { McpWorldClient } from './protocolClient.ts';
export * from './wire.ts';
