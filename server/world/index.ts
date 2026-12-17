/** World Adapter 对外入口（设计见 docs/WORLD_ADAPTER.md）。 */
export * from './types.ts';
export * from './errors.ts';
export type { WorldBackend } from './backend.ts';
export { WorldRegistry, QUERY_RESULT_MAX_CHARS, type ConnectResult, type WorldRegistration, type WorldSummary, type WorldUnavailable, type WorldOverview, type SourceChange } from './registry.ts';
export { FileWorldPolicy, fingerprintOf, type DisconnectRecord, type SourceFingerprint, type WorldPolicyView } from './policy.ts';
export { McpWorldBackend, type McpBackendConfig, type McpToolCaller, type ToolMapping } from './mcpBackend.ts';
export { McpStdioCaller, type StdioOptions } from './stdioCaller.ts';
export { checkWorldUrl, McpHttpCaller, type HttpOptions } from './httpCaller.ts';
export {
  getWorldConfigMeta,
  getWorldRegistry,
  hasConfiguredWorlds,
  LazyWorldBackend,
  parseWorldConfig,
  reloadWorldRegistry,
  resolveWorldConfigFile,
  saveDiscoveredHttpWorlds,
  backendFor,
  type HttpWorldEntry,
  type WorldConfigEntry,
  type WorldConfigMeta,
} from './config.ts';
export {
  discoverExternalMcp,
  discoverMomWorlds,
  probeExternalSystem,
  type DiscoveredMomWorld,
  type ExternalMcpAgentSummary,
  type ExternalMcpDiscoveryResult,
  type McpToolAudit,
  type MomDiscoveryResult,
  type ProbeExternalSystemResult,
} from './discovery.ts';
export { runWorldTool, WORLD_TOOL_NAMES, type WorldToolName } from './tools.ts';
export { GapEvidenceCollector, runRecordGap, RECORD_GAP_DECLARATION } from './gapTool.ts';
export { GapLedger, getGapLedger, exportMarkdown, type GapRecord, type GapKind, type GapStatus } from './gaps.ts';
export { McpWorldClient } from './protocolClient.ts';
export { ReferenceLedger, MAX_REFERENCES_PER_FIELD } from './queryGuard.ts';
export * from './wire.ts';
