export type ProviderId =
  | 'gemini'
  | 'groq'
  | 'nvidia'
  | 'openrouter'
  | 'local'
  | 'custom';

export interface ModelEndpointConfig {
  provider: ProviderId;
  modelId: string;
  baseUrl?: string;
  label?: string;
}

export interface GatewaySettings {
  lightweight: ModelEndpointConfig;
  escalation: ModelEndpointConfig;
  maxSteps: number;
  sqlErrorThreshold: number;
  autoEscalate: boolean;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ModelTokenRecord {
  provider: ProviderId;
  modelId: string;
  tier: 'lightweight' | 'escalation';
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  calls: number;
}

export interface GlobalUsageStats {
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  totalRequests: number;
  byModel: Record<string, ModelTokenRecord>;
  updatedAt: string;
}

export interface SessionContextConfig {
  customInstructions: string;
  disabledTables: string[];
  tableNotes: Record<string, string>;
  historyWindow: number;
}

export type ChatFontSize = 'xs' | 'sm' | 'base' | 'lg';

export interface ProviderStatus {
  provider: ProviderId;
  label: string;
  description: string;
  configured: boolean;
  envVarName: string;
  requiresKey: boolean;
  defaultBaseUrl: string;
  suggestedSmallModels: string[];
  suggestedLargeModels: string[];
}

export interface ColumnProfile {
  name: string;
  originalName: string;
  sqlType: 'INTEGER' | 'REAL' | 'TEXT';
  nonNullCount: number;
  sampleValues: (string | number | null)[];
}

export interface TableProfile {
  tableName: string;
  sheetName: string;
  rowCount: number;
  columns: ColumnProfile[];
  previewRows: Record<string, string | number | null>[];
}

export interface WorkbookSummary {
  workbookId: string;
  fileName: string;
  createdAt: string;
  tables: TableProfile[];
  initialSuggestions: string[];
}

export interface UploadedDocumentContext {
  docId: string;
  fileName: string;
  fileType: 'txt' | 'md' | 'docx' | 'pptx' | 'csv' | 'json' | 'html';
  sizeBytes: number;
  charCount: number;
  sectionCount?: number;
  excerpt: string;
  fullText: string;
  uploadedAt: string;
}

export interface UploadedDocumentSummary {
  docId: string;
  fileName: string;
  fileType: UploadedDocumentContext['fileType'];
  sizeBytes: number;
  charCount: number;
  sectionCount?: number;
  excerpt: string;
  uploadedAt: string;
}

export interface A2UIMetricItem {
  label: string;
  value: string;
  delta?: string;
  tone?: 'neutral' | 'positive' | 'warning' | 'negative';
  sparkline?: number[];
}

export interface A2UIChartSeries {
  dataKey: string;
  name: string;
  color?: string;
}

export type A2UIChartType =
  | 'bar'
  | 'line'
  | 'area'
  | 'pie'
  | 'horizontal_bar'
  | 'scatter'
  | 'combo'
  | 'stacked_bar'
  | 'radar'
  | 'funnel';

export type A2UIComponent =
  | {
      id: string;
      kind: 'metric_grid';
      title?: string;
      items: A2UIMetricItem[];
    }
  | {
      id: string;
      kind: 'chart';
      title: string;
      subtitle?: string;
      chartType: A2UIChartType;
      layout?: 'full' | 'half' | 'wide' | 'narrow';
      xKey: string;
      labelKey?: string;
      series: A2UIChartSeries[];
      data: Record<string, string | number>[];
      sqlRef?: string;
      linked?: boolean;
    }
  | {
      id: string;
      kind: 'table';
      title: string;
      columns: string[];
      rows: Record<string, string | number | null>[];
      totalRows?: number;
      sqlRef?: string;
      linked?: boolean;
    }
  | {
      id: string;
      kind: 'insight';
      title: string;
      summary: string;
      tone?: 'info' | 'positive' | 'warning';
      layout?: 'full' | 'half' | 'narrow';
    }
  | {
      id: string;
      kind: 'composite';
      title: string;
      subtitle?: string;
      layout?: 'bento' | 'split_2' | 'master_detail';
      linkField?: string;
      linked?: boolean;
      children: A2UIComponent[];
    };

export interface A2UISurface {
  surfaceId: string;
  components: A2UIComponent[];
}

export type IntentKind =
  | 'excel_sql_analysis'
  | 'document_qa'
  | 'news_search'
  | 'artifact_creation'
  | 'session_summary'
  | 'general_qa'
  | 'custom_skill';

export type SkillToolId =
  | 'run_sql'
  | 'emit_report_ui'
  | 'web_search'
  | 'create_artifact'
  | 'install_skill'
  | 'import_skills_sh'
  | 'update_skill';

export interface ToolDefinition {
  id: SkillToolId;
  name: string;
  category: string;
  description: string;
  parametersSummary: string;
  enabled: boolean;
  builtIn: boolean;
  testPromptHint: string;
}

export interface SkillDefinition {
  id: string;
  name: string;
  description: string;
  workflow: IntentKind;
  triggers: string[];
  instructions: string;
  tools: SkillToolId[];
  builtIn: boolean;
  overriddenBuiltIn?: boolean;
  enabled: boolean;
  sourceLabel?: string;
  installedAt: string;
}

export interface SkillTemplate {
  id: string;
  name: string;
  description: string;
  workflow: IntentKind;
  triggers: string[];
  instructions: string;
  tools: SkillToolId[];
  category: string;
}

export interface SkillTestResult {
  skill: SkillDefinition;
  testPrompt: string;
  testOutput: string;
  durationMs: number;
}

export interface GeneratedArtifact {
  artifactId: string;
  format: 'markdown' | 'html' | 'docx' | 'pptx';
  title: string;
  fileName: string;
  sizeBytes: number;
  previewContent?: string;
  downloadUrl: string;
  createdAt: string;
}

export interface GroundSource {
  title: string;
  url: string;
}

export type StreamEvent =
  | {
      type: 'route';
      intent: IntentKind;
      tier: 'lightweight' | 'escalation';
      provider: ProviderId;
      modelId: string;
      reason: string;
      matchedSkills?: string[];
      usage?: TokenUsage;
      durationMs?: number;
    }
  | {
      type: 'step';
      step: number;
      maxSteps: number;
      status: string;
      traceId?: string;
      phase?: 'route' | 'model' | 'synth';
      modelId?: string;
    }
  | {
      type: 'step_done';
      traceId: string;
      detail?: string;
      usage?: TokenUsage;
      durationMs: number;
    }
  | {
      type: 'tool_call';
      step: number;
      tool: SkillToolId;
      traceId?: string;
      modelId?: string;
      sql?: string;
      query?: string;
      purpose?: string;
    }
  | {
      type: 'tool_result';
      step: number;
      traceId?: string;
      tool?: SkillToolId;
      ok: boolean;
      sql?: string;
      rowCount?: number;
      columns?: string[];
      previewRows?: Record<string, string | number | null>[];
      detail?: string;
      error?: string;
      durationMs: number;
      usage?: TokenUsage;
    }
  | {
      type: 'escalation';
      fromProvider: ProviderId;
      fromModel: string;
      toProvider: ProviderId;
      toModel: string;
      reason: 'sql_error_threshold' | 'step_budget_exceeded' | 'provider_error';
      errorCount: number;
      handoffSummary: string;
    }
  | {
      type: 'text_delta';
      delta: string;
    }
  | {
      type: 'a2ui_surface';
      surface: A2UISurface;
    }
  | {
      type: 'artifact';
      artifact: GeneratedArtifact;
    }
  | {
      type: 'sources';
      items: GroundSource[];
    }
  | {
      type: 'skill_installed';
      skill: SkillDefinition;
    }
  | {
      type: 'suggestions';
      items: string[];
    }
  | {
      type: 'done';
      totalSteps: number;
      sqlExecutions: number;
      escalated: boolean;
      activeProvider: ProviderId;
      activeModel: string;
      usage?: TokenUsage;
      usageBreakdown?: ModelTokenRecord[];
    }
  | {
      type: 'error';
      message: string;
    };

export interface ChatTraceItem {
  id: string;
  kind: 'route' | 'model' | 'sql' | 'search' | 'artifact' | 'skill' | 'escalation';
  label: string;
  status?: 'running' | 'done' | 'error';
  modelId?: string;
  detail?: string;
  sql?: string;
  ok?: boolean;
  durationMs?: number;
  rowCount?: number;
  tokens?: number;
}

export interface ChatAttachmentChip {
  name: string;
  kind: 'excel' | 'document';
  detail?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string;
  attachments?: ChatAttachmentChip[];
  intent?: IntentKind;
  matchedSkills?: string[];
  activeTier?: 'lightweight' | 'escalation';
  activeProvider?: ProviderId;
  activeModel?: string;
  liveStatus?: string;
  escalated?: boolean;
  traces?: ChatTraceItem[];
  surfaces?: A2UISurface[];
  artifacts?: GeneratedArtifact[];
  sources?: GroundSource[];
  installedSkills?: SkillDefinition[];
  suggestions?: string[];
  isStreaming?: boolean;
  error?: string;
  usage?: TokenUsage;
}

export interface ChatSession {
  id: string;
  title: string;
  titleAutoGenerated?: boolean;
  pinned?: boolean;
  archived?: boolean;
  sampleKey?: 'ecommerce' | 'saas';
  updatedAt: string;
  messages: ChatMessage[];
  workbook: WorkbookSummary | null;
  documents: UploadedDocumentSummary[];
  contextConfig?: SessionContextConfig;
  tokenUsage?: TokenUsage;
}

export const DEFAULT_GATEWAY_SETTINGS: GatewaySettings = {
  // NOTE: this module is also bundled for the browser (src/App.tsx), so it must
  // NOT touch `process.env` — that would throw "process is not defined" client-side.
  // Server-side env overrides are applied in server.ts (resolveGatewaySettings).
  lightweight: {
    provider: 'local',
    modelId: 'qwen3.8-9b',
    baseUrl: 'http://127.0.0.1:8201/v1',
    label: 'Qwen3.8-9B (本地)',
  },
  escalation: {
    provider: 'local',
    modelId: 'qwen3.8-35b-a3b',
    baseUrl: 'http://127.0.0.1:8200/v1',
    label: 'Qwen3.8-35B-A3B (本地)',
  },
  maxSteps: 4,
  sqlErrorThreshold: 2,
  autoEscalate: true,
};
