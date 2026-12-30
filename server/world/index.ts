/** World Client 对外入口（设计见 docs/WORLD_ADAPTER.md）。 */
export * from './types.ts';
export * from './errors.ts';
export type { WorldBackend } from './backend.ts';
export { NO_SUCH_QUERY, WorldRegistry, QUERY_RESULT_MAX_CHARS, type ConnectResult, type WorldRegistration, type WorldSummary, type WorldUnavailable, type WorldOverview, type SourceChange } from './registry.ts';
export { FileWorldPolicy, fingerprintOf, type DisconnectRecord, type SourceFingerprint, type WorldPolicyView } from './policy.ts';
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
  backendFor,
  type HttpWorldEntry,
  type WorldConfigEntry,
  type WorldConfigMeta,
} from './config.ts';
export {
  discoverExternalMcp,
  discoverWorld,
  probeExternalSystem,
  type DiscoveredWorld,
  type ExternalMcpAgentSummary,
  type ExternalMcpDiscoveryResult,
  type McpToolAudit,
  type WorldDiscoveryResult,
  type ProbeExternalSystemResult,
} from './discovery.ts';
export { capQueryData, packResult, parseQueryArguments, runWorldTool, worldReadDetail, WORLD_TOOL_NAMES, type WorldToolContext, type WorldToolName } from './tools.ts';
export { GapEvidenceCollector, runRecordGap, RECORD_GAP_DECLARATION } from './gapTool.ts';
export { GapLedger, getGapLedger, exportMarkdown, type GapRecord, type GapKind, type GapStatus } from './gaps.ts';
export { McpWorldClient } from './protocolClient.ts';
export { ReferenceLedger, MAX_REFERENCES_PER_FIELD } from './queryGuard.ts';
export type { EvidenceAlignmentRecord, EvidenceCheck, EvidencePack, EvidenceRequestItem, FailedEvidence, PreparedEvidence } from './evidence.ts';
export * from './wire.ts';
