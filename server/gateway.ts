import {
  Content,
  FunctionDeclaration,
  GoogleGenAI,
  Part,
  ThinkingLevel,
  Type,
} from '@google/genai';
import type {
  GroundSource,
  ModelEndpointConfig,
  ProviderId,
  ProviderStatus,
  SkillToolId,
  TokenUsage,
} from '../src/shared/types.ts';

const GEMINI_PLACEHOLDERS = new Set(['', 'MY_GEMINI_API_KEY', 'your_api_key_here']);

function isEnvConfigured(envName: string): boolean {
  const val = (process.env[envName] || '').trim();
  if (!val) return false;
  if (envName === 'GEMINI_API_KEY' && GEMINI_PLACEHOLDERS.has(val)) return false;
  return true;
}

export const PROVIDER_CATALOG: Record<
  ProviderId,
  {
    label: string;
    description: string;
    envVarName: string;
    requiresKey: boolean;
    defaultBaseUrl: string;
    suggestedSmallModels: string[];
    suggestedLargeModels: string[];
  }
> = {
  gemini: {
    label: 'Google Gemini (内置网关)',
    description: '使用服务端 GEMINI_API_KEY，开箱即用，支持原生 Function Calling 与 Thinking 分级。',
    envVarName: 'GEMINI_API_KEY',
    requiresKey: true,
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    suggestedSmallModels: ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'],
    suggestedLargeModels: ['gemini-4-hydrogen', 'gemini-4-neon'],
  },
  groq: {
    label: 'Groq Cloud (高速推理)',
    description: '超低延迟 LPU 推理，适合 8B 小模型快速工具路由与 70B 升级兜底。',
    envVarName: 'GROQ_API_KEY',
    requiresKey: true,
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    suggestedSmallModels: ['llama-3.1-8b-instant', 'qwen/qwen3-32b'],
    suggestedLargeModels: ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b'],
  },
  nvidia: {
    label: 'NVIDIA NIM',
    description: 'NVIDIA 推理微服务端点，兼容 OpenAI 工具调用协议。',
    envVarName: 'NVIDIA_API_KEY',
    requiresKey: true,
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1',
    suggestedSmallModels: ['meta/llama-3.1-8b-instruct', 'qwen/qwen2.5-7b-instruct'],
    suggestedLargeModels: ['meta/llama-3.3-70b-instruct', 'deepseek-ai/deepseek-r1'],
  },
  openrouter: {
    label: 'OpenRouter 聚合网关',
    description: '统一接入多厂商开源小模型与旗舰推理模型。',
    envVarName: 'OPENROUTER_API_KEY',
    requiresKey: true,
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    suggestedSmallModels: ['qwen/qwen-2.5-7b-instruct', 'google/gemini-2.5-flash-lite'],
    suggestedLargeModels: ['anthropic/claude-sonnet-4', 'openai/gpt-4.1'],
  },
  local: {
    label: '本地模型 (Ollama / vLLM / LM Studio)',
    description: '连接本地 OpenAI 兼容推理端口（无需外部密钥），适合 4B–9B 本地小模型验证。',
    envVarName: 'LOCAL_LLM_BASE_URL',
    requiresKey: false,
    defaultBaseUrl: process.env.LOCAL_LLM_BASE_URL || 'http://localhost:11434/v1',
    suggestedSmallModels: ['qwen3.8-9b', 'qwen2.5:7b', 'llama3.2:3b', 'qwen3:8b'],
    suggestedLargeModels: ['qwen3.8-35b-a3b', 'qwen2.5:32b', 'deepseek-r1:32b'],
  },
  custom: {
    label: '其他 OpenAI 兼容端点',
    description: '自定义 Base URL 与 Model ID（例如内部 vLLM / LiteLLM / OneAPI 网关）。',
    envVarName: 'CUSTOM_LLM_API_KEY',
    requiresKey: false,
    defaultBaseUrl: 'https://api.openai.com/v1',
    suggestedSmallModels: ['gpt-4.1-mini', 'qwen2.5-7b-instruct'],
    suggestedLargeModels: ['gpt-4.1', 'qwen2.5-72b-instruct'],
  },
};

export function getProviderStatuses(): ProviderStatus[] {
  return (Object.keys(PROVIDER_CATALOG) as ProviderId[]).map((provider) => {
    const meta = PROVIDER_CATALOG[provider];
    const configured = provider === 'local' ? true : isEnvConfigured(meta.envVarName);

    return {
      provider,
      label: meta.label,
      description: meta.description,
      configured,
      envVarName: meta.envVarName,
      requiresKey: meta.requiresKey,
      defaultBaseUrl: meta.defaultBaseUrl,
      suggestedSmallModels: meta.suggestedSmallModels,
      suggestedLargeModels: meta.suggestedLargeModels,
    };
  });
}

let geminiClient: GoogleGenAI | null = null;

export function getGeminiClient(): GoogleGenAI {
  if (!isEnvConfigured('GEMINI_API_KEY')) {
    throw new Error('未检测到有效的 GEMINI_API_KEY，请在 Settings > Secrets 中配置。');
  }
  if (!geminiClient) {
    geminiClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return geminiClient;
}

export async function runGroundedWebSearch(query: string): Promise<{
  summary: string;
  sources: GroundSource[];
  usage?: TokenUsage;
}> {
  const ai = getGeminiClient();
  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `请通过联网检索全面核实并总结以下主题的最新动态、新闻事实、关键时间与背景：${query}`,
    config: {
      tools: [{ googleSearch: {} }],
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });

  const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  const seenUrls = new Set<string>();
  const sources: GroundSource[] = [];
  for (const chunk of chunks) {
    const uri = chunk.web?.uri;
    const title = chunk.web?.title;
    if (uri && !seenUrls.has(uri)) {
      seenUrls.add(uri);
      sources.push({
        title: title || uri,
        url: uri,
      });
    }
  }

  const um = response.usageMetadata;
  const usage: TokenUsage | undefined = um
    ? {
        promptTokens: um.promptTokenCount || 0,
        completionTokens: um.candidatesTokenCount || 0,
        totalTokens: um.totalTokenCount || (um.promptTokenCount || 0) + (um.candidatesTokenCount || 0),
      }
    : undefined;

  return {
    summary: response.text || '已完成联网搜索，暂无可提取摘要。',
    sources: sources.slice(0, 8),
    usage,
  };
}

export interface UnifiedToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface GatewayTurnMessage {
  role: 'user' | 'assistant' | 'tool';
  text?: string;
  toolCallId?: string;
  toolName?: string;
  toolResult?: unknown;
  assistantToolCalls?: UnifiedToolCall[];
  geminiRawContent?: Content;
}

export interface GatewayTurnResponse {
  text: string;
  toolCalls: UnifiedToolCall[];
  geminiRawContent?: Content;
  usage?: TokenUsage;
}

export const RUN_SQL_DECLARATION: FunctionDeclaration = {
  name: 'run_sql',
  description:
    'Execute a read-only SQLite SELECT/WITH query against the uploaded Excel workbook tables. Always verify numbers and perform aggregations/JOINs with this tool before citing values.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      sql: {
        type: Type.STRING,
        description: 'Valid SQLite SELECT or WITH query using exact table and column names from the schema.',
      },
      purpose: {
        type: Type.STRING,
        description: 'Short plain-Chinese label explaining what this SQL step checks (max 24 chars).',
      },
    },
    required: ['sql', 'purpose'],
  },
};

export const EMIT_REPORT_UI_DECLARATION: FunctionDeclaration = {
  name: 'emit_report_ui',
  description:
    'Emit declarative A2UI inline visual components (metric_grid, chart, table, insight, composite) and 2-3 clickable follow-up suggestions. Prefer passing chart data via dataJson string.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      components: {
        type: Type.ARRAY,
        description: 'Array of declarative A2UI components to render inline inside the chat response.',
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            kind: {
              type: Type.STRING,
              description: "One of: 'metric_grid', 'chart', 'table', 'insight', 'composite'",
            },
            title: { type: Type.STRING },
            subtitle: { type: Type.STRING },
            chartType: {
              type: Type.STRING,
              description: "For kind='chart': 'bar' | 'line' | 'area' | 'pie' | 'horizontal_bar' | 'scatter'",
            },
            layout: {
              type: Type.STRING,
              description: "Layout span: 'full' | 'half' | 'wide' | 'narrow' (or 'bento'/'split_2' for composite)",
            },
            xKey: { type: Type.STRING },
            labelKey: { type: Type.STRING },
            series: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  dataKey: { type: Type.STRING },
                  name: { type: Type.STRING },
                  color: { type: Type.STRING },
                },
                required: ['dataKey', 'name'],
              },
            },
            dataJson: { type: Type.STRING },
            rowsJson: { type: Type.STRING },
            items: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  label: { type: Type.STRING },
                  value: { type: Type.STRING },
                  delta: { type: Type.STRING },
                  tone: { type: Type.STRING },
                  sparkline: { type: Type.ARRAY, items: { type: Type.NUMBER } },
                },
                required: ['label', 'value'],
              },
            },
            columns: { type: Type.ARRAY, items: { type: Type.STRING } },
            summary: { type: Type.STRING },
            tone: { type: Type.STRING },
          },
          required: ['id', 'kind'],
        },
      },
      suggestions: {
        type: Type.ARRAY,
        description: '2-3 concise Chinese follow-up prompts.',
        items: { type: Type.STRING },
      },
    },
    required: ['components', 'suggestions'],
  },
};

export const WEB_SEARCH_DECLARATION: FunctionDeclaration = {
  name: 'web_search',
  description:
    'Search the live web for recent news, current events, market updates, or factual references. Returns grounded summary and verifiable source URLs.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      query: {
        type: Type.STRING,
        description: 'Focused search query string (Chinese or English).',
      },
      purpose: {
        type: Type.STRING,
        description: 'Short label explaining why this search is performed.',
      },
    },
    required: ['query'],
  },
};

export const CREATE_ARTIFACT_DECLARATION: FunctionDeclaration = {
  name: 'create_artifact',
  description:
    'Create a real downloadable file artifact in markdown, html, docx (Word), or pptx (PowerPoint) format. For pptx provide slidesJson; for docx provide sectionsJson or content; for markdown/html provide full content.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      format: {
        type: Type.STRING,
        description: "One of: 'markdown' | 'html' | 'docx' | 'pptx'",
      },
      title: {
        type: Type.STRING,
        description: 'Document or presentation title.',
      },
      fileName: {
        type: Type.STRING,
        description: 'Optional filename without extension.',
      },
      content: {
        type: Type.STRING,
        description: 'Full Markdown or complete self-contained HTML5 string (also accepted as fallback outline for docx/pptx).',
      },
      sectionsJson: {
        type: Type.STRING,
        description:
          'Optional JSON string array for docx: [{"heading":"章节标题","paragraphs":["正文"],"bullets":["要点"],"table":{"headers":["列1"],"rows":[["值1"]]}}].',
      },
      slidesJson: {
        type: Type.STRING,
        description:
          'Optional JSON string array for pptx: [{"title":"页标题","subtitle":"副标题","bullets":["核心要点1","核心要点2"],"notes":"演讲备注"}].',
      },
    },
    required: ['format', 'title'],
  },
};

export const INSTALL_SKILL_DECLARATION: FunctionDeclaration = {
  name: 'install_skill',
  description:
    'Autonomously create and install a new reusable Skill into the workspace Skill Registry when the user asks to install/learn a new workflow or capability.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      name: {
        type: Type.STRING,
        description: 'Concise Chinese skill name (e.g. "周报自动生成").',
      },
      description: {
        type: Type.STRING,
        description: '1-2 sentence explanation of what this skill does.',
      },
      triggers: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Keywords that trigger this skill in small-model routing.',
      },
      instructions: {
        type: Type.STRING,
        description: 'Step-by-step execution rules and output format instructions for the skill.',
      },
      tools: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: "Tools used by this skill: 'run_sql' | 'emit_report_ui' | 'web_search' | 'create_artifact'.",
      },
    },
    required: ['name', 'description', 'instructions'],
  },
};

export const IMPORT_SKILLS_SH_DECLARATION: FunctionDeclaration = {
  name: 'import_skills_sh',
  description:
    'Import an open-source Agent Skill from skills.sh given its skill name/slug (e.g. "frontend-design", "vercel-labs/agent-skills/pptx") or a https://skills.sh/... URL, compile it into the local Skill Registry, and return its details.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      queryOrUrl: {
        type: Type.STRING,
        description: 'Skill name, repo/skill slug, or full https://skills.sh/... URL.',
      },
      purpose: {
        type: Type.STRING,
        description: 'Short description of why this skill is being imported.',
      },
    },
    required: ['queryOrUrl'],
  },
};

export const UPDATE_SKILL_DECLARATION: FunctionDeclaration = {
  name: 'update_skill',
  description:
    'Adjust or tune an existing Skill (custom or built-in override) by updating its name, description, trigger keywords, instructions, or enabled tools.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      skillId: {
        type: Type.STRING,
        description: 'Existing skill ID or exact skill name to adjust.',
      },
      name: { type: Type.STRING },
      description: { type: Type.STRING },
      triggers: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      instructions: { type: Type.STRING },
      tools: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
    },
    required: ['skillId'],
  },
};

const DECLARATION_BY_TOOL: Record<SkillToolId, FunctionDeclaration> = {
  run_sql: RUN_SQL_DECLARATION,
  emit_report_ui: EMIT_REPORT_UI_DECLARATION,
  web_search: WEB_SEARCH_DECLARATION,
  create_artifact: CREATE_ARTIFACT_DECLARATION,
  install_skill: INSTALL_SKILL_DECLARATION,
  import_skills_sh: IMPORT_SKILLS_SH_DECLARATION,
  update_skill: UPDATE_SKILL_DECLARATION,
};

/**
 * Convert a Gemini `FunctionDeclaration` schema into OpenAI-compatible JSON Schema.
 *
 * WHY THIS EXISTS: the tool declarations are authored with `@google/genai`'s
 * `Type` enum, whose members are UPPERCASE ("OBJECT", "STRING", "ARRAY", ...).
 * Gemini's own API accepts that, but OpenAI-compatible servers (llama.cpp,
 * vLLM, Ollama, LM Studio, OpenRouter) validate against standard JSON Schema,
 * where the type keyword is lowercase. Sending "OBJECT" makes llama.cpp reject
 * the whole request with HTTP 500:
 *   {"error":{"code":500,"message":"JSON schema error at #: unrecognized type OBJECT"}}
 * So we deep-map the schema and lowercase every `type` value.
 */
function normalizeSchemaForOpenAi(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map((item) => normalizeSchemaForOpenAi(item));
  }
  if (schema === null || typeof schema !== 'object') {
    return schema;
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (key === 'type' && typeof value === 'string') {
      out[key] = value.toLowerCase();
    } else {
      out[key] = normalizeSchemaForOpenAi(value);
    }
  }
  return out;
}

function toOpenAiTools(toolIds: SkillToolId[]) {
  return toolIds
    .filter((id) => Boolean(DECLARATION_BY_TOOL[id]))
    .map((id) => {
      const decl = DECLARATION_BY_TOOL[id];
      return {
        type: 'function',
        function: {
          name: decl.name,
          description: decl.description,
          parameters: normalizeSchemaForOpenAi(decl.parameters),
        },
      };
    });
}

function buildGeminiContents(messages: GatewayTurnMessage[]): Content[] {
  const contents: Content[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role === 'user') {
      contents.push({
        role: 'user',
        parts: [{ text: msg.text || '' }],
      });
    } else if (msg.role === 'assistant') {
      if (msg.geminiRawContent) {
        contents.push(msg.geminiRawContent);
      } else {
        const parts: Part[] = [];
        if (msg.text) parts.push({ text: msg.text });
        if (parts.length > 0) contents.push({ role: 'model', parts });
      }
    } else if (msg.role === 'tool') {
      const responseParts: Part[] = [
        {
          functionResponse: {
            id: msg.toolCallId,
            name: msg.toolName || 'run_sql',
            response: { result: msg.toolResult },
          },
        },
      ];
      while (i + 1 < messages.length && messages[i + 1].role === 'tool') {
        i++;
        const nextTool = messages[i];
        responseParts.push({
          functionResponse: {
            id: nextTool.toolCallId,
            name: nextTool.toolName || 'run_sql',
            response: { result: nextTool.toolResult },
          },
        });
      }
      contents.push({ role: 'user', parts: responseParts });
    }
  }
  return contents;
}

function buildOpenAiMessages(systemInstruction: string, messages: GatewayTurnMessage[]) {
  const out: Record<string, unknown>[] = [
    { role: 'system', content: systemInstruction },
  ];

  for (const msg of messages) {
    if (msg.role === 'user') {
      out.push({ role: 'user', content: msg.text || '' });
    } else if (msg.role === 'assistant') {
      const entry: Record<string, unknown> = {
        role: 'assistant',
        content: msg.text || null,
      };
      if (msg.assistantToolCalls && msg.assistantToolCalls.length > 0) {
        entry.tool_calls = msg.assistantToolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.args || {}),
          },
        }));
      }
      out.push(entry);
    } else if (msg.role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: msg.toolCallId || 'call_0',
        content: JSON.stringify(msg.toolResult ?? {}),
      });
    }
  }
  return out;
}

export async function invokeGatewayModel(params: {
  endpoint: ModelEndpointConfig;
  tier: 'lightweight' | 'escalation';
  systemInstruction: string;
  messages: GatewayTurnMessage[];
  allowTools?: boolean;
  enabledTools?: SkillToolId[];
  jsonMode?: boolean;
}): Promise<GatewayTurnResponse> {
  const {
    endpoint,
    tier,
    systemInstruction,
    messages,
    allowTools = true,
    enabledTools = ['run_sql', 'emit_report_ui', 'web_search', 'create_artifact', 'install_skill'],
    jsonMode = false,
  } = params;

  if (endpoint.provider === 'gemini') {
    const ai = getGeminiClient();
    const isGemini4 = endpoint.modelId.startsWith('gemini-4');
    const isLite = endpoint.modelId.includes('lite');

    const config: Record<string, unknown> = {
      systemInstruction,
    };

    if (jsonMode) {
      config.responseMimeType = 'application/json';
    }

    if (allowTools && enabledTools.length > 0) {
      const decls = enabledTools.map((t) => DECLARATION_BY_TOOL[t]).filter(Boolean);
      if (decls.length > 0) {
        config.tools = [{ functionDeclarations: decls }];
      }
    }

    if (isGemini4) {
      config.thinkingConfig = {
        thinkingLevel: tier === 'escalation' ? ThinkingLevel.HIGH : ThinkingLevel.LOW,
      };
    } else if (isLite) {
      config.thinkingConfig = {
        thinkingLevel: ThinkingLevel.MINIMAL,
      };
    }

    const response = await ai.models.generateContent({
      model: endpoint.modelId,
      contents: buildGeminiContents(messages),
      config,
    });

    const rawContent = response.candidates?.[0]?.content;
    const toolCalls: UnifiedToolCall[] = (response.functionCalls || []).map((fc, idx) => ({
      id: fc.id || `gemini_call_${Date.now()}_${idx}`,
      name: fc.name || 'run_sql',
      args: (fc.args as Record<string, unknown>) || {},
    }));

    const um = response.usageMetadata;
    const usage: TokenUsage | undefined = um
      ? {
          promptTokens: um.promptTokenCount || 0,
          completionTokens: um.candidatesTokenCount || 0,
          totalTokens:
            um.totalTokenCount || (um.promptTokenCount || 0) + (um.candidatesTokenCount || 0),
        }
      : undefined;

    return {
      text: response.text || '',
      toolCalls,
      geminiRawContent: rawContent,
      usage,
    };
  }

  const meta = PROVIDER_CATALOG[endpoint.provider];
  const baseUrl = (endpoint.baseUrl || meta.defaultBaseUrl).replace(/\/+$/, '');
  // NOTE: for the `local` provider the envVarName is LOCAL_LLM_BASE_URL — i.e. the
  // URL itself, not a secret. Never turn it into an `Authorization: Bearer` header,
  // or the local server receives `Bearer http://127.0.0.1:8201/v1`. Local
  // OpenAI-compatible servers (llama.cpp / vLLM / Ollama) need no auth header.
  const apiKey =
    endpoint.provider === 'local' ? '' : (process.env[meta.envVarName] || '').trim();

  if (meta.requiresKey && !apiKey) {
    throw new Error(
      `${meta.label} 需要服务端环境变量 ${meta.envVarName}（请在 Settings > Secrets 中配置后使用，或切回内置 Gemini）。`
    );
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  if (endpoint.provider === 'openrouter') {
    headers['HTTP-Referer'] = process.env.APP_URL || 'http://localhost:3000';
    headers['X-Title'] = 'AgentPod';
  }

  const body: Record<string, unknown> = {
    model: endpoint.modelId,
    messages: buildOpenAiMessages(systemInstruction, messages),
  };
  if (allowTools && enabledTools.length > 0) {
    body.tools = toOpenAiTools(enabledTools);
    body.tool_choice = 'auto';
  }

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`${meta.label} 返回错误 (${res.status}): ${errText.slice(0, 240)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{
      message?: {
        content?: string | null;
        tool_calls?: Array<{
          id?: string;
          function?: { name?: string; arguments?: string };
        }>;
      };
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
    };
  };

  const msg = data.choices?.[0]?.message;
  const toolCalls: UnifiedToolCall[] = [];
  if (msg?.tool_calls && Array.isArray(msg.tool_calls)) {
    msg.tool_calls.forEach((tc, idx) => {
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
      } catch {
        parsedArgs = {};
      }
      toolCalls.push({
        id: tc.id || `oai_call_${Date.now()}_${idx}`,
        name: tc.function?.name || 'run_sql',
        args: parsedArgs,
      });
    });
  }

  const usage: TokenUsage | undefined = data.usage
    ? {
        promptTokens: data.usage.prompt_tokens || 0,
        completionTokens: data.usage.completion_tokens || 0,
        totalTokens:
          data.usage.total_tokens ||
          (data.usage.prompt_tokens || 0) + (data.usage.completion_tokens || 0),
      }
    : undefined;

  return {
    text: msg?.content || '',
    toolCalls,
    usage,
  };
}

export async function summarizeSessionTitle(params: {
  endpoint: ModelEndpointConfig;
  userPrompt: string;
  assistantReply: string;
}): Promise<{ title: string; usage?: TokenUsage }> {
  const { endpoint, userPrompt, assistantReply } = params;
  const fallbackTitle =
    userPrompt.replace(/\s+/g, ' ').trim().slice(0, 14) || '新会话';

  try {
    const resp = await invokeGatewayModel({
      endpoint,
      tier: 'lightweight',
      systemInstruction:
        '你是会话标题提炼助手。请根据用户的首轮提问与助手回答摘要，生成一个极简、准确概括主题的中文标题（4到14个字，不要引号、句号或标点装饰）。只输出标题文本本身。',
      messages: [
        {
          role: 'user',
          text: `用户提问：${userPrompt.slice(0, 400)}\n助手回复：${assistantReply.slice(0, 400)}`,
        },
      ],
      allowTools: false,
    });
    const clean = (resp.text || '')
      .replace(/^["'《「【]+|["'》」】。.!！?？]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 20);
    return {
      title: clean || fallbackTitle,
      usage: resp.usage,
    };
  } catch {
    return { title: fallbackTitle };
  }
}
