import fs from 'fs';
import path from 'path';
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
  KeyConnectionStatus,
  ModelEndpointConfig,
  ProviderId,
  ProviderStatus,
  RuntimeKeyId,
  SkillToolId,
  TokenUsage,
} from '../src/shared/types.ts';
import { describeToday } from './clock.ts';
import {
  describeSearchOptions,
  MIN_USEFUL_RESULTS,
  relaxSearchOptions,
  type SearchOptions,
} from './searchPolicy.ts';

const GEMINI_PLACEHOLDERS = new Set(['', 'MY_GEMINI_API_KEY', 'your_api_key_here']);
const RUNTIME_KEYS_FILE = path.resolve(process.cwd(), '.agentpod_runtime_keys.json');
const RUNTIME_KEY_IDS: RuntimeKeyId[] = [
  'TAVILY_API_KEY',
  'GROQ_API_KEY',
  'NVIDIA_API_KEY',
  'OPENROUTER_API_KEY',
  'ZHIPU_API_KEY',
  'DEEPSEEK_API_KEY',
  'MINIMAX_API_KEY',
];

function loadRuntimeKeys(): Partial<Record<RuntimeKeyId, string>> {
  try {
    if (!fs.existsSync(RUNTIME_KEYS_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(RUNTIME_KEYS_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveRuntimeKeys(keys: Partial<Record<RuntimeKeyId, string>>) {
  try {
    fs.writeFileSync(RUNTIME_KEYS_FILE, JSON.stringify(keys, null, 2), 'utf8');
  } catch {
    // Ignore fs errors in read-only env
  }
}

export function resolveKeyValue(keyId: RuntimeKeyId | 'GEMINI_API_KEY'): {
  value: string;
  source: 'env' | 'settings' | 'none';
} {
  const envVal = (process.env[keyId] || '').trim();
  if (envVal && !(keyId === 'GEMINI_API_KEY' && GEMINI_PLACEHOLDERS.has(envVal))) {
    return { value: envVal, source: 'env' };
  }
  if (keyId !== 'GEMINI_API_KEY') {
    const stored = (loadRuntimeKeys()[keyId] || '').trim();
    if (stored) {
      return { value: stored, source: 'settings' };
    }
  }
  return { value: '', source: 'none' };
}

function maskKeyValue(val: string): string | undefined {
  if (!val) return undefined;
  if (val.length <= 8) return '****';
  return `${val.slice(0, 4)}••••${val.slice(-4)}`;
}

export function updateRuntimeKeys(
  patch: Partial<Record<RuntimeKeyId, string>>
): Partial<Record<RuntimeKeyId, string>> {
  const current = loadRuntimeKeys();
  for (const keyId of RUNTIME_KEY_IDS) {
    if (typeof patch[keyId] === 'string') {
      const cleaned = patch[keyId]!.trim();
      if (cleaned) {
        current[keyId] = cleaned;
      } else {
        delete current[keyId];
      }
    }
  }
  saveRuntimeKeys(current);
  return current;
}

export function getKeyStatuses(): KeyConnectionStatus[] {
  const specs: Array<{
    keyId: RuntimeKeyId;
    label: string;
    category: 'search' | 'llm';
    editableInUi: boolean;
    hint: string;
  }> = [
    {
      keyId: 'TAVILY_API_KEY',
      label: 'Tavily 联网搜索密钥',
      category: 'search',
      editableInUi: true,
      hint: '用于 web_search 实时检索新闻与网页信息，摘要由系统配置的轻量小模型编写（tavily.com 获取）。',
    },
    {
      keyId: 'GROQ_API_KEY',
      label: 'Groq Cloud API Key',
      category: 'llm',
      editableInUi: true,
      hint: '在模型网关选择 Groq Cloud 时使用；也可配置在服务端环境变量 GROQ_API_KEY。',
    },
    {
      keyId: 'NVIDIA_API_KEY',
      label: 'NVIDIA NIM API Key',
      category: 'llm',
      editableInUi: true,
      hint: '在模型网关选择 NVIDIA NIM 时使用；也可配置在服务端环境变量 NVIDIA_API_KEY。',
    },
    {
      keyId: 'OPENROUTER_API_KEY',
      label: 'OpenRouter API Key',
      category: 'llm',
      editableInUi: true,
      hint: '在模型网关选择 OpenRouter 聚合网关时使用；也可配置在服务端环境变量 OPENROUTER_API_KEY。',
    },
    {
      keyId: 'ZHIPU_API_KEY',
      label: '智谱 GLM（大陆版）API Key',
      category: 'llm',
      editableInUi: true,
      hint: '在模型网关选择「智谱 GLM（大陆版）」时使用（open.bigmodel.cn 获取）；也可配置服务端环境变量 ZHIPU_API_KEY。',
    },
    {
      keyId: 'DEEPSEEK_API_KEY',
      label: 'DeepSeek API Key',
      category: 'llm',
      editableInUi: true,
      hint: '在模型网关选择 DeepSeek 时使用（platform.deepseek.com 获取）；也可配置服务端环境变量 DEEPSEEK_API_KEY。',
    },
    {
      keyId: 'MINIMAX_API_KEY',
      label: 'MiniMax（大陆版）API Key',
      category: 'llm',
      editableInUi: true,
      hint: '在模型网关选择「MiniMax（大陆版）」时使用（platform.minimaxi.com 获取）；也可配置服务端环境变量 MINIMAX_API_KEY。',
    },
  ];

  return specs.map((s) => {
    const resolved = resolveKeyValue(s.keyId);
    return {
      keyId: s.keyId,
      label: s.label,
      category: s.category,
      configured: Boolean(resolved.value),
      source: resolved.source,
      maskedPreview: maskKeyValue(resolved.value),
      editableInUi: s.editableInUi,
      hint: s.hint,
    };
  });
}

function isEnvConfigured(envName: string): boolean {
  if (envName === 'GEMINI_API_KEY') {
    return Boolean(resolveKeyValue('GEMINI_API_KEY').value);
  }
  if ((RUNTIME_KEY_IDS as string[]).includes(envName)) {
    return Boolean(resolveKeyValue(envName as RuntimeKeyId).value);
  }
  const val = (process.env[envName] || '').trim();
  return Boolean(val);
}

/**
 * 本地模型按档位区分端口（轻量小模型与重推理模型通常是两个独立的推理服务）：
 *   轻量档  LOCAL_LLM_LIGHTWEIGHT_BASE_URL
 *   升级档  LOCAL_LLM_ESCALATION_BASE_URL
 * 均未设置时回退到 LOCAL_LLM_BASE_URL，再回退到 Ollama 默认端口。每次调用时读取，便于运行期调整。
 */
export function localBaseUrlForTier(tier: 'lightweight' | 'escalation' | undefined): string {
  const byTier =
    tier === 'lightweight'
      ? process.env.LOCAL_LLM_LIGHTWEIGHT_BASE_URL
      : tier === 'escalation'
        ? process.env.LOCAL_LLM_ESCALATION_BASE_URL
        : undefined;
  return (byTier || process.env.LOCAL_LLM_BASE_URL || 'http://localhost:11434/v1').trim();
}

/** 端点 Base URL 优先级：设置里显式填写的 > （仅 local）按档位的环境变量 > provider 默认值 */
export function resolveEndpointBaseUrl(
  endpoint: ModelEndpointConfig,
  tier: 'lightweight' | 'escalation'
): string {
  const fallback =
    endpoint.provider === 'local' ? localBaseUrlForTier(tier) : PROVIDER_CATALOG[endpoint.provider].defaultBaseUrl;
  return (endpoint.baseUrl || fallback).replace(/\/+$/, '');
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
    suggestedSmallModels: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-4-hydrogen'],
    suggestedLargeModels: ['gemini-4-hydrogen', 'gemini-4-neon'],
  },
  groq: {
    label: 'Groq Cloud (高速推理)',
    description: '超低延迟 LPU 推理，适合 8B 小模型快速工具路由与 70B 升级兜底。',
    envVarName: 'GROQ_API_KEY',
    requiresKey: true,
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    // 注意：llama-3.1-8b-instant / llama-3.3-70b-versatile 已于 2026-08-16、qwen/qwen3-32b 已于 2026-07-17
    // 停服（https://console.groq.com/docs/deprecations），继续使用会返回 404 model_not_found。
    suggestedSmallModels: ['qwen/qwen3.8-27b', 'openai/gpt-oss-20b'],
    suggestedLargeModels: ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b'],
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
  zhipu: {
    label: '智谱 GLM（大陆版）',
    description: '智谱 BigModel 开放平台（open.bigmodel.cn），OpenAI 兼容接口，原生支持工具调用。',
    envVarName: 'ZHIPU_API_KEY',
    requiresKey: true,
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    suggestedSmallModels: ['glm-4.7', 'glm-5'],
    suggestedLargeModels: ['glm-5.2', 'glm-5.1'],
  },
  deepseek: {
    label: 'DeepSeek（大陆可直连）',
    description: 'DeepSeek 开放平台（api.deepseek.com），OpenAI 兼容接口。',
    envVarName: 'DEEPSEEK_API_KEY',
    requiresKey: true,
    defaultBaseUrl: 'https://api.deepseek.com',
    suggestedSmallModels: ['deepseek-v4-flash'],
    suggestedLargeModels: ['deepseek-v4-pro', 'deepseek-v4-flash'],
  },
  minimax: {
    label: 'MiniMax（大陆版）',
    description: 'MiniMax 开放平台大陆站（api.minimaxi.com，注意是 minimaxi），OpenAI 兼容接口。',
    envVarName: 'MINIMAX_API_KEY',
    requiresKey: true,
    defaultBaseUrl: 'https://api.minimaxi.com/v1',
    suggestedSmallModels: ['MiniMax-M2.7', 'MiniMax-M2'],
    suggestedLargeModels: ['MiniMax-M2.7'],
  },
  local: {
    label: '本地模型 (Ollama / vLLM / LM Studio)',
    description: '连接本地 OpenAI 兼容推理端口（无需外部密钥），适合 4B–9B 本地小模型验证。',
    envVarName: 'LOCAL_LLM_BASE_URL',
    requiresKey: false,
    defaultBaseUrl: localBaseUrlForTier(undefined),
    suggestedSmallModels: ['qwen2.5:7b', 'llama3.2:3b', 'qwen3:8b'],
    suggestedLargeModels: ['qwen2.5:32b', 'deepseek-r1:32b'],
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
      defaultBaseUrls:
        provider === 'local'
          ? { lightweight: localBaseUrlForTier('lightweight'), escalation: localBaseUrlForTier('escalation') }
          : undefined,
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

export function isTavilyConfigured(): boolean {
  return Boolean(resolveKeyValue('TAVILY_API_KEY').value);
}

/** Tavily 单条结果（只列出本项目用到的字段）。 */
interface TavilyResultItem {
  title?: string;
  url?: string;
  content?: string;
  score?: number;
  /** topic=news 时 Tavily 会附带发布日期（文档：include_published_date 在 news 下自动开启） */
  published_date?: string;
}

/** 调用一次 Tavily Search；任何 HTTP 错误都抛出带状态码的 Error。 */
async function callTavilySearch(
  apiKey: string,
  query: string,
  opts: SearchOptions
): Promise<TavilyResultItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const body: Record<string, unknown> = {
      api_key: apiKey,
      query,
      search_depth: 'basic',
      max_results: 6,
      include_answer: false,
      include_raw_content: false,
    };
    // 仅在确有需要时才带 topic / time_range：time_range 按发布日期过滤，会丢掉发布日期很旧的文档类页面
    if (opts.topic === 'news') body.topic = 'news';
    if (opts.timeRange) body.time_range = opts.timeRange;

    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Tavily 搜索接口返回错误 (${res.status}): ${errText.slice(0, 200)}`);
    }
    const data = (await res.json()) as { results?: TavilyResultItem[] };
    return Array.isArray(data.results) ? data.results : [];
  } finally {
    clearTimeout(timer);
  }
}

export interface TavilySearchOptions extends SearchOptions {
  /**
   * 是否用轻量模型把检索片段先摘要一遍（默认 true，保持 DAG/技能导入等旧调用方的行为）。
   * 新闻对话链路传 false：直接把带编号的原始片段交给后续回答步骤，省掉一次独立的模型调用。
   */
  summarize?: boolean;
}

export async function runTavilyWebSearch(
  query: string,
  summaryEndpoint: ModelEndpointConfig,
  options: TavilySearchOptions = {}
): Promise<{
  summary: string;
  sources: GroundSource[];
  usage?: TokenUsage;
  /** 实际生效的检索选项（若发生放宽，则是放宽后的） */
  appliedOptions: SearchOptions;
  /** 过滤过严、已自动放宽重查时的说明；未放宽时为 undefined */
  relaxedNote?: string;
}> {
  const tavilyKey = resolveKeyValue('TAVILY_API_KEY').value;
  if (!tavilyKey) {
    throw new Error(
      '尚未配置 Tavily API Key，请在「工作台系统设置 → 密钥与连接」中填写 TAVILY_API_KEY 后重试。'
    );
  }

  const { summarize = true, ...searchOpts } = options;
  let applied: SearchOptions = { topic: searchOpts.topic, timeRange: searchOpts.timeRange };
  let rawResults = await callTavilySearch(tavilyKey, query, applied);
  let relaxedNote: string | undefined;

  // 带过滤的查询结果太少（例如"今天"确实没几篇）：放宽一次再查，并如实告知
  if (rawResults.length < MIN_USEFUL_RESULTS) {
    const relaxed = relaxSearchOptions(applied);
    if (relaxed) {
      const retried = await callTavilySearch(tavilyKey, query, relaxed);
      if (retried.length > rawResults.length) {
        relaxedNote = `原条件（${describeSearchOptions(applied)}）仅命中 ${rawResults.length} 条，已放宽为「${describeSearchOptions(relaxed)}」重新检索`;
        applied = relaxed;
        rawResults = retried;
      }
    }
  }

  const seenUrls = new Set<string>();
  const sources: GroundSource[] = [];
  const snippetBlocks: string[] = [];

  rawResults.forEach((item, idx) => {
    const url = (item.url || '').trim();
    const title = (item.title || url || `来源 ${idx + 1}`).trim();
    const snippet = (item.content || '').trim().slice(0, 700);
    if (url && !seenUrls.has(url)) {
      seenUrls.add(url);
      sources.push({ title, url });
    }
    if (snippet || title) {
      const dateLine = item.published_date ? `\n发布日期: ${item.published_date}` : '';
      snippetBlocks.push(`[${idx + 1}] ${title}\n链接: ${url}${dateLine}\n摘要片段: ${snippet}`);
    }
  });

  if (snippetBlocks.length === 0) {
    return {
      summary: 'Tavily 联网检索未返回有效结果，建议更换更具体的中英文关键词。',
      sources: [],
      appliedOptions: applied,
      relaxedNote,
    };
  }

  // 不做独立摘要：直接返回带编号的原始片段，由后续回答步骤一次完成筛选、摘要与引用
  if (!summarize) {
    return {
      summary: snippetBlocks.join('\n\n'),
      sources: sources.slice(0, 6),
      appliedOptions: applied,
      relaxedNote,
    };
  }

  // Summarize Tavily snippets using the system-configured lightweight model (never hardcoded)
  const summaryResp = await invokeGatewayModel({
    endpoint: summaryEndpoint,
    tier: 'lightweight',
    systemInstruction:
      `你是联网检索摘要助手。${describeToday()}请严格基于提供的 Tavily 搜索片段，用精炼、客观、条理清晰的中文汇总关键事实、时间线与核心数据，并在要点后标注来源编号（如 [1]）。片段带有发布日期时请保留日期。禁止编造未出现的信息。`,
    messages: [
      {
        role: 'user',
        text: `检索主题：${query}\n\nTavily 检索原始结果：\n${snippetBlocks.join('\n\n')}`,
      },
    ],
    allowTools: false,
    // 摘要是短输出；设上限避免占满按分钟计的输出限额，并关闭不必要的推理
    maxOutputTokens: 1024,
    reasoningEffort: 'none',
  });

  return {
    summary:
      summaryResp.text?.trim() ||
      snippetBlocks.map((b) => b.split('\n')[0]).join('\n') ||
      '已完成 Tavily 联网搜索。',
    sources: sources.slice(0, 6),
    usage: summaryResp.usage,
    appliedOptions: applied,
    relaxedNote,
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
  description: 'Run read-only SQLite SELECT/WITH query on loaded Excel tables.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      sql: { type: Type.STRING, description: 'Valid SQLite SELECT/WITH query.' },
      purpose: { type: Type.STRING, description: 'Short Chinese step label (<=20 chars).' },
    },
    required: ['sql', 'purpose'],
  },
};

export const EMIT_REPORT_UI_DECLARATION: FunctionDeclaration = {
  name: 'emit_report_ui',
  description:
    'Emit inline A2UI charts/tables/metrics/insights/composite and 2 follow-up suggestions. Pass chart rows via dataJson JSON string.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      components: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            kind: {
              type: Type.STRING,
              description: 'metric_grid | chart | table | insight | composite',
            },
            title: { type: Type.STRING },
            subtitle: { type: Type.STRING },
            chartType: {
              type: Type.STRING,
              description:
                'bar | horizontal_bar | stacked_bar | combo | line | area | pie | scatter | radar | funnel',
            },
            layout: {
              type: Type.STRING,
              description: 'full | half | wide | narrow (or bento/split_2 for composite)',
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
                },
                required: ['label', 'value'],
              },
            },
            columns: { type: Type.ARRAY, items: { type: Type.STRING } },
            summary: { type: Type.STRING },
            tone: { type: Type.STRING },
            linkField: { type: Type.STRING },
            linked: { type: Type.BOOLEAN },
            childrenJson: { type: Type.STRING },
          },
          required: ['id', 'kind'],
        },
      },
      suggestions: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
    },
    required: ['components', 'suggestions'],
  },
};

export const WEB_SEARCH_DECLARATION: FunctionDeclaration = {
  name: 'web_search',
  description:
    'Search live web for news, updates, and verifiable source URLs. ' +
    'For time-sensitive questions put the concrete year and month (from the current date in the system prompt) in the query. ' +
    'Set topic="news" and time_range only for news / recent-event questions; for documentation, API references, papers or ' +
    'evergreen facts leave both unset, because time_range filters by publish date and drops old but still-valid pages.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      query: { type: Type.STRING },
      purpose: { type: Type.STRING },
      topic: {
        type: Type.STRING,
        enum: ['general', 'news'],
        description: 'news = recent events and press coverage; general (default) = everything else.',
      },
      time_range: {
        type: Type.STRING,
        enum: ['day', 'week', 'month', 'year'],
        description: 'Only keep results published within this window. Omit for no date filter.',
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

export const CREATE_DAG_DECLARATION: FunctionDeclaration = {
  name: 'create_dag',
  description:
    'Create and persist a reusable multi-stage DAG / state-machine workflow (e.g. Planner -> SectionWriter -> BudgetTracker -> Reviewer) into .agentpod_dags.json, applying workspace conflict/anti-duplication policy.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      name: { type: Type.STRING, description: 'Concise Chinese DAG workflow name.' },
      description: { type: Type.STRING, description: 'Workflow overview.' },
      triggers: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Keywords that trigger this DAG workflow.',
      },
      minWords: { type: Type.NUMBER, description: 'Optional default minimum word budget.' },
      maxWords: { type: Type.NUMBER, description: 'Optional default maximum word budget.' },
      goalDescription: {
        type: Type.STRING,
        description:
          'Natural language specification of the DAG if nodesJson is omitted (auto-compiled into structured nodes).',
      },
      nodesJson: {
        type: Type.STRING,
        description:
          'Optional JSON array of DagNodeSpec: [{"id":"planner","name":"Planner","role":"planner|section_writer|budget_tracker|reviewer|researcher|verifier|synthesizer","description":"...","tier":"lightweight|escalation","promptTemplate":"...","dependsOn":[],"loopOver":"outline_sections"}].',
      },
    },
    required: ['name', 'description'],
  },
};

export const UPDATE_DAG_DECLARATION: FunctionDeclaration = {
  name: 'update_dag',
  description:
    'Update an existing DAG workflow (built-in override or custom) by modifying its name, description, triggers, word budget, or nodes.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      dagId: { type: Type.STRING, description: 'Existing DAG id or exact name.' },
      name: { type: Type.STRING },
      description: { type: Type.STRING },
      triggers: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      minWords: { type: Type.NUMBER },
      maxWords: { type: Type.NUMBER },
      nodesJson: {
        type: Type.STRING,
        description: 'Optional JSON array of DagNodeSpec replacing the nodes list.',
      },
    },
    required: ['dagId'],
  },
};

export const SAVE_MEMORY_DECLARATION: FunctionDeclaration = {
  name: 'save_memory',
  description:
    'Save a durable L2 Memory entry (fact, business metric definition, or user preference) with automatic write-time deduplication and contradiction flagging (disputed). Only use when the user shares persistent facts/definitions/preferences worth remembering across sessions.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      key: {
        type: Type.STRING,
        description: 'Concise topic key (e.g. "财年起始月", "毛利率口径", "周报格式偏好").',
      },
      content: {
        type: Type.STRING,
        description: 'Clear, self-contained factual or preference statement.',
      },
      category: {
        type: Type.STRING,
        description: "One of: 'fact' | 'metric_def' | 'preference' | 'episodic'",
      },
      scope: {
        type: Type.STRING,
        description: "One of: 'global' | 'workbook' (use workbook for dataset-specific metric definitions).",
      },
    },
    required: ['key', 'content'],
  },
};

export const PROPOSE_SOUL_UPDATE_DECLARATION: FunctionDeclaration = {
  name: 'propose_soul_update',
  description:
    'Create a pending Soul Charter update proposal for user approval (never mutates Soul directly). Use when the user asks to adjust your core collaboration persona, communication principles, or behavioral boundaries.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      title: { type: Type.STRING, description: 'Short proposal title.' },
      rationale: { type: Type.STRING, description: 'Why this principle or boundary helps.' },
      addPrinciple: { type: Type.STRING, description: 'Optional new principle to add.' },
      removePrinciple: { type: Type.STRING, description: 'Optional existing principle text to remove.' },
      addBoundary: { type: Type.STRING, description: 'Optional hard boundary to add.' },
      identity: { type: Type.STRING, description: 'Optional updated identity summary.' },
    },
    required: ['title', 'rationale'],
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
  create_dag: CREATE_DAG_DECLARATION,
  update_dag: UPDATE_DAG_DECLARATION,
  save_memory: SAVE_MEMORY_DECLARATION,
  propose_soul_update: PROPOSE_SOUL_UPDATE_DECLARATION,
};

/**
 * Gemini 的 Type 枚举是大写字面量（Type.OBJECT === "OBJECT"），Gemini 自己接受，
 * 但 llama.cpp / vLLM / Ollama 按标准 JSON Schema 校验，会以 "unrecognized type OBJECT"
 * 拒绝整个 tools[]。这里深拷贝并把所有 schema 的 `type` 转为小写。
 * 只处理「值为字符串/字符串数组」的 type 关键字；名为 type 的属性（值是对象）原样递归。
 */
export function normalizeSchemaForOpenAi<T>(schema: T): T {
  if (Array.isArray(schema)) return schema.map((x) => normalizeSchemaForOpenAi(x)) as unknown as T;
  if (schema && typeof schema === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
      if (k === 'type' && typeof v === 'string') out[k] = v.toLowerCase();
      else if (k === 'type' && Array.isArray(v) && v.every((x) => typeof x === 'string')) {
        out[k] = (v as string[]).map((x) => x.toLowerCase());
      } else out[k] = normalizeSchemaForOpenAi(v);
    }
    return out as T;
  }
  return schema;
}

/**
 * OpenAI 兼容端点的 API Key。注意 local 的 envVarName 是 LOCAL_LLM_BASE_URL（base URL，不是密钥），
 * 绝不能当作 Bearer 发出；local 仅在显式设置 LOCAL_LLM_API_KEY 时才带密钥（严格模式的 vLLM）。
 */
export function resolveEndpointApiKey(provider: ProviderId): string {
  if (provider === 'local') return (process.env.LOCAL_LLM_API_KEY || '').trim();
  const name = PROVIDER_CATALOG[provider].envVarName;
  return (RUNTIME_KEY_IDS as string[]).includes(name)
    ? resolveKeyValue(name as RuntimeKeyId).value
    : (process.env[name] || '').trim();
}

/** MiniMax 兜底：即使未能分离，也不把 <think> 内容展示给用户 */
export function stripThinkBlocks(text: string, provider: ProviderId): string {
  if (provider !== 'minimax') return text;
  return text.replace(/<think>[\s\S]*?<\/think>\s*/g, '');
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

/** 429 时单次最长愿意原地等待的时间；超过就不等，交给上层升级/报错（避免界面长时间卡住）。 */
export const MAX_RATE_LIMIT_WAIT_MS = 20_000;
/** 同一请求遇到 429 最多原地重试的次数。 */
export const MAX_RATE_LIMIT_RETRIES = 2;

/** OpenAI 兼容通道的 HTTP 错误：携带状态码与建议等待时间，供上层判断是否值得重试/升级。 */
export class GatewayHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;
  /** 例如 model_not_found */
  readonly code?: string;
  constructor(message: string, init: { status: number; retryAfterMs?: number; code?: string }) {
    super(message);
    this.name = 'GatewayHttpError';
    this.status = init.status;
    this.retryAfterMs = init.retryAfterMs;
    this.code = init.code;
  }
  /** 模型 ID 不存在/无权限（如已下线的模型）：换同一端点重试没有意义。 */
  get isModelUnavailable(): boolean {
    return this.status === 404 || this.code === 'model_not_found';
  }
  get isRateLimited(): boolean {
    return this.status === 429;
  }
}

/**
 * 解析"建议多久后重试"。优先使用标准 `Retry-After` 头（秒数或 HTTP 日期），
 * 其次解析 Groq 等在错误正文里写的 "Please try again in 14.2s / 1m2.5s / 250ms"。
 * 无法确定时返回 undefined。
 */
export function parseRetryAfterMs(
  retryAfterHeader: string | null | undefined,
  bodyText: string,
  now: number = Date.now()
): number | undefined {
  const header = (retryAfterHeader || '').trim();
  if (header) {
    if (/^\d+(\.\d+)?$/.test(header)) return Math.round(parseFloat(header) * 1000);
    const dateMs = Date.parse(header);
    if (!Number.isNaN(dateMs)) return Math.max(0, dateMs - now);
  }
  const m = /try again in\s+((?:\d+(?:\.\d+)?(?:ms|h|m|s))+)/i.exec(bodyText || '');
  if (!m) return undefined;
  let total = 0;
  for (const part of m[1].matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/gi)) {
    const n = parseFloat(part[1]);
    const unit = part[2].toLowerCase();
    total += unit === 'ms' ? n : unit === 's' ? n * 1000 : unit === 'm' ? n * 60_000 : n * 3_600_000;
  }
  return Math.round(total);
}

/** 从 OpenAI 风格错误体里取 error.code（解析失败返回 undefined）。 */
function extractErrorCode(bodyText: string): string | undefined {
  try {
    const code = JSON.parse(bodyText)?.error?.code;
    return typeof code === 'string' ? code : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 仅 Groq 的 qwen3 系列支持 reasoning_effort="none"；
 * 其他模型收到不支持的取值会被直接 400 拒绝（https://console.groq.com/docs/api-reference），所以必须按模型限定后才发送。
 */
export function supportsReasoningNone(endpoint: ModelEndpointConfig): boolean {
  return endpoint.provider === 'groq' && /^qwen\/qwen3/i.test(endpoint.modelId);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function invokeGatewayModel(params: {
  endpoint: ModelEndpointConfig;
  tier: 'lightweight' | 'escalation';
  systemInstruction: string;
  messages: GatewayTurnMessage[];
  allowTools?: boolean;
  enabledTools?: SkillToolId[];
  jsonMode?: boolean;
  /**
   * 单次输出 token 上限（仅 OpenAI 兼容通道生效）。用于路由、摘要这类短输出步骤，
   * 避免撞到按分钟计的输出限额（如 Groq 的 OTPM）。Gemini 的 thinking 也计入该上限，容易截断，故不设置。
   * 注意：对会产生推理 token 的模型，上限过小可能导致正文为空，调用方需给足余量并有兜底。
   */
  maxOutputTokens?: number;
  /** 请求关闭推理（仅在 supportsReasoningNone 的模型上才会真正发送）。 */
  reasoningEffort?: 'none';
}): Promise<GatewayTurnResponse> {
  const {
    endpoint,
    tier,
    systemInstruction,
    messages,
    allowTools = true,
    enabledTools = ['run_sql', 'emit_report_ui', 'web_search', 'create_artifact', 'install_skill'],
    jsonMode = false,
    maxOutputTokens,
    reasoningEffort,
  } = params;

  if (endpoint.provider === 'gemini') {
    const ai = getGeminiClient();
    const isThinkingCapable =
      endpoint.modelId.startsWith('gemini-3') || endpoint.modelId.startsWith('gemini-4');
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

    if (isThinkingCapable) {
      config.thinkingConfig = {
        thinkingLevel:
          tier === 'escalation'
            ? ThinkingLevel.HIGH
            : isLite
              ? ThinkingLevel.MINIMAL
              : ThinkingLevel.LOW,
      };
    }

    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        response = await ai.models.generateContent({
          model: endpoint.modelId,
          contents: buildGeminiContents(messages),
          config,
        });
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isTransient = /503|UNAVAILABLE|429|RESOURCE_EXHAUSTED|high demand/i.test(msg);
        if (attempt === 0 && isTransient) {
          await new Promise((r) => setTimeout(r, 600));
          continue;
        }
        throw err;
      }
    }
    if (!response) {
      throw new Error('模型调用未返回响应。');
    }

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
  const baseUrl = resolveEndpointBaseUrl(endpoint, tier);
  const apiKey = resolveEndpointApiKey(endpoint.provider);

  if (meta.requiresKey && !apiKey) {
    throw new Error(
      `${meta.label} 需要配置密钥 ${meta.envVarName}（请前往「工作台系统设置 → 密钥与连接」填写，或切回内置 Gemini）。`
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
  // MiniMax M2 系列默认把思考内容以 <think>…</think> 混在 content 里；
  // reasoning_split 让其放进 reasoning_details，避免思考过程出现在用户可见回答中
  if (endpoint.provider === 'minimax') body.reasoning_split = true;
  // Groq 已弃用 max_tokens，首选 max_completion_tokens；其余厂商沿用广泛兼容的 max_tokens
  if (maxOutputTokens && maxOutputTokens > 0) {
    body[endpoint.provider === 'groq' ? 'max_completion_tokens' : 'max_tokens'] = Math.floor(maxOutputTokens);
  }
  if (reasoningEffort === 'none' && supportsReasoningNone(endpoint)) {
    body.reasoning_effort = 'none';
  }

  // 429 处理：服务端明确告知等待时间且不太久时，原地等待后重试同一模型，
  // 而不是立刻上抛让上层"升级换模型"（换模型既不解决限流，还可能撞上已下线的模型）。
  let res: Response;
  let errText = '';
  for (let attempt = 0; ; attempt++) {
    res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (res.ok) break;

    errText = await res.text().catch(() => '');
    if (res.status === 429) {
      const waitMs = parseRetryAfterMs(res.headers.get('retry-after'), errText);
      if (attempt < MAX_RATE_LIMIT_RETRIES && waitMs !== undefined && waitMs <= MAX_RATE_LIMIT_WAIT_MS) {
        await sleep(waitMs + 100); // 多等 100ms，避免恰好卡在窗口边界
        continue;
      }
    }
    break;
  }

  if (!res.ok) {
    const retryAfterMs =
      res.status === 429 ? parseRetryAfterMs(res.headers.get('retry-after'), errText) : undefined;
    // 错误正文只保留前 240 字符；建议等待时间单独追加，避免被截断丢失
    const hint = retryAfterMs !== undefined ? ` [建议 ${(retryAfterMs / 1000).toFixed(1)}s 后重试]` : '';
    throw new GatewayHttpError(
      `${meta.label} 返回错误 (${res.status}): ${errText.slice(0, 240)}${hint}`,
      { status: res.status, retryAfterMs, code: extractErrorCode(errText) }
    );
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
    text: stripThinkBlocks(msg?.content || '', endpoint.provider),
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
