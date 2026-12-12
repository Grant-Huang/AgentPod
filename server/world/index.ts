/** World Adapter 对外入口（设计见 docs/WORLD_ADAPTER.md）。 */
export * from './types.ts';
export * from './errors.ts';
export type { WorldBackend } from './backend.ts';
export { WorldRegistry, QUERY_RESULT_MAX_CHARS, type WorldRegistration, type WorldSummary, type WorldUnavailable, type WorldOverview, type SourceChange } from './registry.ts';
export { FileWorldPolicy, fingerprintOf, type SourceFingerprint, type WorldPolicyView } from './policy.ts';
export { McpWorldBackend, type McpBackendConfig, type McpToolCaller, type ToolMapping } from './mcpBackend.ts';
export { McpStdioCaller, type StdioOptions } from './stdioCaller.ts';
export { checkWorldUrl, McpHttpCaller, type HttpOptions } from './httpCaller.ts';
export { getWorldRegistry, hasConfiguredWorlds, parseWorldConfig, LazyWorldBackend, backendFor, type WorldConfigEntry } from './config.ts';
export { runWorldTool, WORLD_TOOL_NAMES, type WorldToolName } from './tools.ts';
export { GapEvidenceCollector, runRecordGap, RECORD_GAP_DECLARATION } from './gapTool.ts';
export { GapLedger, getGapLedger, exportMarkdown, type GapRecord, type GapKind, type GapStatus } from './gaps.ts';
export { McpWorldClient } from './protocolClient.ts';
export { ReferenceLedger, MAX_REFERENCES_PER_FIELD } from './queryGuard.ts';
export * from './wire.ts';
