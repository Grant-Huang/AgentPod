import { currentDagBudget, estimateDagInput } from './exec/dagBudget.ts';
import { PPTX_ITEM_LIMITS, PPTX_STEP_LIMIT } from './pptxLimits.ts';
import { quotaExhausted, redactSecrets, upstreamHint } from './publicErrors.ts';
import { gatewayUsage } from '../src/shared/tokenUsage.ts';
import { limitMs, type TimeoutSettings } from '../src/shared/executionLimits.ts';
import { FIGURE_NAMES } from '../src/shared/figureLayout.ts';
import { errorOutcome, recordStage, traceStage } from './observability.ts';
import { createHash } from 'node:crypto';
import path from 'path';
import { isPlainObject, readJsonFile, restrictToOwner, writeJsonFile } from './jsonFile.ts';
import {
  type Content,
  type FunctionDeclaration,
  GoogleGenAI,
  type Part,
  ThinkingLevel,
  Type,
  type Schema,
} from '@google/genai';
import { localAddressTier } from '../src/shared/types.ts';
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
import { localDateInfo } from './clock.ts';
import { WORLD_DESCRIBE_DECLARATION, WORLD_LIST_DECLARATION, WORLD_OBSERVE_DECLARATION, WORLD_POLL_DECLARATION, WORLD_QUERY_DECLARATION } from './world/tools.ts';
import { RECORD_GAP_DECLARATION } from './world/gapTool.ts';
import { deepMerge, resolveThinking } from './thinking.ts';
import { IdleGuard, readChatCompletionStream, streamTimer, type ChatCompletionData, type StreamProgress } from './modelStream.ts';
import { sharedMemo, stableKey } from './sharedResults.ts';
import {
  rankResults,
  type RawTavilyResult,
  type SearchTimeRange,
  type SearchTopic,
  type WebSearchOptions,
} from './search.ts';

const GEMINI_PLACEHOLDERS = new Set(['', 'MY_GEMINI_API_KEY', 'your_api_key_here']);
/** 运行时密钥文件路径；可用 AGENTPOD_RUNTIME_KEYS_FILE 覆盖（测试隔离用），每次调用时读取 */
function runtimeKeysFile(): string {
  return process.env.AGENTPOD_RUNTIME_KEYS_FILE || path.resolve(process.cwd(), '.agentpod_runtime_keys.json');
}
/** 运行时密钥验证记录文件路径；测试隔离时跟随 AGENTPOD_RUNTIME_KEYS_FILE */
function runtimeKeysVerifiedFile(): string {
  if (process.env.AGENTPOD_RUNTIME_KEYS_FILE) {
    return `${process.env.AGENTPOD_RUNTIME_KEYS_FILE}.verified.json`;
  }
  return path.resolve(process.cwd(), '.agentpod_runtime_keys_verified.json');
}
const RUNTIME_KEY_IDS: RuntimeKeyId[] = [
  'TAVILY_API_KEY',
  'GROQ_API_KEY',
  'NVIDIA_API_KEY',
  'ZHIPU_API_KEY',
  'DEEPSEEK_API_KEY',
  'MINIMAX_API_KEY',
];

export function isRuntimeKeyId(id: string): id is RuntimeKeyId {
  return (RUNTIME_KEY_IDS as string[]).includes(id);
}

interface VerifiedKeyRecord {
  sha256: string;
  verifiedAt: string;
}

function keyFingerprint(val: string): string {
  return createHash('sha256').update(val).digest('hex');
}

function readVerifiedRecords(): Partial<Record<RuntimeKeyId, VerifiedKeyRecord>> {
  try {
    const file = runtimeKeysVerifiedFile();
    const raw = readJsonFile(file, '密钥验证记录', isPlainObject) ?? {};
    restrictToOwner(file);
    return raw as Partial<Record<RuntimeKeyId, VerifiedKeyRecord>>;
  } catch {
    return {};
  }
}

export function markKeyVerified(keyId: RuntimeKeyId, rawValue: string): void {
  const cleaned = rawValue.trim();
  if (!cleaned) return;
  const records = readVerifiedRecords();
  records[keyId] = { sha256: keyFingerprint(cleaned), verifiedAt: new Date().toISOString() };
  writeJsonFile(runtimeKeysVerifiedFile(), '密钥验证记录', records);
}

function clearKeyVerified(keyIds: RuntimeKeyId[]): void {
  if (keyIds.length === 0) return;
  const records = readVerifiedRecords();
  let changed = false;
  for (const id of keyIds) {
    if (records[id]) {
      delete records[id];
      changed = true;
    }
  }
  if (changed) {
    writeJsonFile(runtimeKeysVerifiedFile(), '密钥验证记录', records);
  }
}

/** 读取应用内保存的密钥；文件损坏时抛错 */
function readRuntimeKeys(): Partial<Record<RuntimeKeyId, string>> {
  const file = runtimeKeysFile();
  const keys = readJsonFile(file, '密钥', isPlainObject) ?? {};
  restrictToOwner(file);
  return keys;
}

/** 只用于取值：文件损坏等同于没配置密钥，调用会得到“缺少密钥”的提示 */
function loadRuntimeKeys(): Partial<Record<RuntimeKeyId, string>> {
  try {
    return readRuntimeKeys();
  } catch {
    return {};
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
    const raw = loadRuntimeKeys()[keyId];
    const stored = typeof raw === 'string' ? raw.trim() : '';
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
  const current = readRuntimeKeys(); // 损坏时抛错，不覆盖原件
  const touched: RuntimeKeyId[] = [];
  for (const keyId of RUNTIME_KEY_IDS) {
    if (typeof patch[keyId] === 'string') {
      const cleaned = patch[keyId]!.trim();
      touched.push(keyId);
      if (cleaned) {
        current[keyId] = cleaned;
      } else {
        delete current[keyId];
      }
    }
  }
  writeJsonFile(runtimeKeysFile(), '密钥', current);
  // 密钥变更或清除后失效旧验证标记；保存前已测活的调用方会在之后重新写入 markKeyVerified
  clearKeyVerified(touched);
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
      hint: '在「设置 → 模型 → 模型选择与调度」选择 Groq Cloud 时使用；也可配置在服务端环境变量 GROQ_API_KEY。',
    },
    {
      keyId: 'NVIDIA_API_KEY',
      label: 'NVIDIA NIM API Key',
      category: 'llm',
      editableInUi: true,
      hint: '在「设置 → 模型 → 模型选择与调度」选择 NVIDIA NIM 时使用；也可配置在服务端环境变量 NVIDIA_API_KEY。',
    },
    {
      keyId: 'ZHIPU_API_KEY',
      label: '智谱 Coding Plan API Key',
      category: 'llm',
      editableInUi: true,
      hint: '使用智谱 Coding Plan 套餐专用 Key，也可通过服务端环境变量 ZHIPU_API_KEY 配置。',
    },
    {
      keyId: 'DEEPSEEK_API_KEY',
      label: 'DeepSeek API Key',
      category: 'llm',
      editableInUi: true,
      hint: '在「设置 → 模型 → 模型选择与调度」选择 DeepSeek 时使用（platform.deepseek.com 获取）；也可配置服务端环境变量 DEEPSEEK_API_KEY。',
    },
    {
      keyId: 'MINIMAX_API_KEY',
      label: 'MiniMax（大陆版）API Key',
      category: 'llm',
      editableInUi: true,
      hint: '在「设置 → 模型 → 模型选择与调度」选择「MiniMax（大陆版）」时使用（platform.minimaxi.com 获取）；也可配置服务端环境变量 MINIMAX_API_KEY。',
    },
  ];

  const verifiedRecords = readVerifiedRecords();
  return specs.map((s) => {
    const resolved = resolveKeyValue(s.keyId);
    const rec = verifiedRecords[s.keyId];
    const verified = Boolean(resolved.value && rec && rec.sha256 === keyFingerprint(resolved.value));
    return {
      keyId: s.keyId,
      label: s.label,
      category: s.category,
      configured: Boolean(resolved.value),
      source: resolved.source,
      maskedPreview: maskKeyValue(resolved.value),
      editableInUi: s.editableInUi,
      hint: s.hint,
      verified,
      verifiedAt: verified ? rec?.verifiedAt : undefined,
    };
  });
}

function safeProbeError(err: unknown, secret: string): string {
  const raw = err instanceof Error ? err.message : String(err || '网络请求失败');
  const withoutSecret = secret ? raw.split(secret).join('***') : raw;
  return redactSecrets(withoutSecret).slice(0, 180);
}

async function probeOpenAiCompatible(
  url: string,
  apiKey: string,
  fallbackChat?: { url: string; model: string }
): Promise<{ ok: boolean; message: string }> {
  const headers = { Authorization: `Bearer ${apiKey}` };
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return { ok: true, message: '密钥测试通过' };
    if (res.status === 401 || res.status === 403) {
      return { ok: false, message: `鉴权失败（HTTP ${res.status}），请检查密钥是否正确或已过期。` };
    }
    if (fallbackChat && (res.status === 404 || res.status === 405)) {
      const chatRes = await fetch(fallbackChat.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: fallbackChat.model,
          messages: [{ role: 'user', content: 'hi' }],
          max_tokens: 1,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (chatRes.ok) return { ok: true, message: '密钥测试通过' };
      if (chatRes.status === 401 || chatRes.status === 403) {
        return { ok: false, message: `鉴权失败（HTTP ${chatRes.status}），请检查密钥是否正确或已过期。` };
      }
      return { ok: false, message: `服务返回异常（HTTP ${chatRes.status}），未能确认密钥有效。` };
    }
    if (res.status === 429) {
      return { ok: false, message: '请求频率受限（HTTP 429），请稍后再试。' };
    }
    return { ok: false, message: `服务返回异常（HTTP ${res.status}），未能确认密钥有效。` };
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return {
      ok: false,
      message: isTimeout ? '连接超时（10 秒），请检查网络或代理设置后重试。' : `连接失败：${safeProbeError(err, apiKey)}`,
    };
  }
}

/**
 * 在保存密钥前向固定的官方服务商端点发送一次轻量鉴权测试。
 * 绝不接受用户自定义 URL，绝不回显或记录原始密钥。
 */
export async function verifyRuntimeKey(
  keyId: RuntimeKeyId,
  rawValue: string
): Promise<{ ok: boolean; message: string }> {
  const apiKey = rawValue.trim();
  if (!apiKey) return { ok: false, message: '密钥不能为空。' };

  if (keyId === 'TAVILY_API_KEY') {
    try {
      const res = await fetch(`${tavilyBaseUrl()}/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ query: 'test', max_results: 1, search_depth: 'basic' }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return { ok: true, message: 'Tavily 密钥测试通过' };
      if (res.status === 401 || res.status === 403) {
        return { ok: false, message: `Tavily 鉴权失败（HTTP ${res.status}），请检查密钥是否正确。` };
      }
      if (res.status === 432 || res.status === 433) {
        return { ok: false, message: `Tavily 额度或套餐受限（HTTP ${res.status}），请到控制台确认。` };
      }
      if (res.status === 429) {
        return { ok: false, message: 'Tavily 请求频率受限（HTTP 429），请稍后再试。' };
      }
      return { ok: false, message: `Tavily 返回异常（HTTP ${res.status}），未能确认密钥有效。` };
    } catch (err) {
      const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      return {
        ok: false,
        message: isTimeout ? '连接 Tavily 超时（10 秒），请检查网络或代理设置后重试。' : `连接 Tavily 失败：${safeProbeError(err, apiKey)}`,
      };
    }
  }

  switch (keyId) {
    case 'GROQ_API_KEY':
      return probeOpenAiCompatible(`${PROVIDER_CATALOG.groq.defaultBaseUrl}/models`, apiKey);
    case 'NVIDIA_API_KEY':
      return probeOpenAiCompatible(`${PROVIDER_CATALOG.nvidia.defaultBaseUrl}/models`, apiKey);
    case 'DEEPSEEK_API_KEY':
      return probeOpenAiCompatible(`${PROVIDER_CATALOG.deepseek.defaultBaseUrl}/models`, apiKey);
    case 'ZHIPU_API_KEY': {
      const base = PROVIDER_CATALOG.zhipu.defaultBaseUrl;
      return probeOpenAiCompatible(`${base}/models`, apiKey, {
        url: `${base}/chat/completions`,
        model: PROVIDER_CATALOG.zhipu.suggestedSmallModels[0] || 'glm-5.3-flash',
      });
    }
    case 'MINIMAX_API_KEY': {
      const base = PROVIDER_CATALOG.minimax.defaultBaseUrl;
      return probeOpenAiCompatible(`${base}/models`, apiKey, {
        url: `${base}/chat/completions`,
        model: PROVIDER_CATALOG.minimax.suggestedSmallModels[0] || 'MiniMax-M3.1-Flash',
      });
    }
  }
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

/** 本地模型内置的分档默认地址：轻量档 8201（Qwen3.8-9B），重推理档 8200（Qwen4-35B-A3B） */
export const LOCAL_DEFAULT_BASE_URLS = {
  lightweight: 'http://localhost:8201/v1',
  escalation: 'http://localhost:8200/v1',
} as const;

/**
 * 本地模型按档位区分端口（轻量小模型与重推理模型通常是两个独立的推理服务）：
 *   轻量档  LOCAL_LLM_LIGHTWEIGHT_BASE_URL
 *   升级档  LOCAL_LLM_ESCALATION_BASE_URL
 * 优先级：分档环境变量 > 通用 LOCAL_LLM_BASE_URL > 内置分档默认（8201 / 8200）；
 * 未指定档位时最终回退到 Ollama 默认端口。每次调用时读取，便于运行期调整。
 */
export function localBaseUrlForTier(tier: 'lightweight' | 'escalation' | undefined): string {
  const byTier =
    tier === 'lightweight'
      ? process.env.LOCAL_LLM_LIGHTWEIGHT_BASE_URL
      : tier === 'escalation'
        ? process.env.LOCAL_LLM_ESCALATION_BASE_URL
        : undefined;
  const builtIn = tier ? LOCAL_DEFAULT_BASE_URLS[tier] : 'http://localhost:11434/v1';
  return (byTier || process.env.LOCAL_LLM_BASE_URL || builtIn).trim();
}

/** 端点 Base URL 优先级：设置里显式填写的 > （仅 local）按档位的环境变量 > provider 默认值 */
export function resolveEndpointBaseUrl(
  endpoint: ModelEndpointConfig,
  tier: 'lightweight' | 'escalation'
): string {
  if (!Object.hasOwn(PROVIDER_CATALOG, endpoint.provider)) throw new Error('模型服务商已不可用，请在模型设置中重新选择。');
  const fallback =
    endpoint.provider === 'local' ? localBaseUrlForTier(localAddressTier(tier, endpoint.modelId)) : PROVIDER_CATALOG[endpoint.provider].defaultBaseUrl;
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
    suggestedSmallModels: ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'],
    suggestedLargeModels: ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-4-argon'],
  },
  groq: {
    label: 'Groq Cloud (高速推理)',
    description: '超低延迟 LPU 推理，适合 gpt-oss-20b 等小模型快速路由与 gpt-oss-120b 升级兜底。',
    envVarName: 'GROQ_API_KEY',
    requiresKey: true,
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    // 列表第一项是切换服务商时的默认模型
    suggestedSmallModels: ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b'],
    suggestedLargeModels: ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b'],
  },
  nvidia: {
    label: 'NVIDIA NIM',
    description: 'NVIDIA 推理微服务端点，兼容 OpenAI 工具调用协议。',
    envVarName: 'NVIDIA_API_KEY',
    requiresKey: true,
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1',
    suggestedSmallModels: ['nvidia/nemotron-3.5-lightning-30b-a3b', 'nvidia/nemotron-3-nano'],
    suggestedLargeModels: ['nvidia/nemotron-3-ultra-550b-a55b', 'nvidia/nemotron-3.5-super-vl-120b-a12b'],
  },
  zhipu: {
    label: '智谱 GLM（Coding Plan）',
    description: '智谱 Coding Plan 的 OpenAI 兼容接口，使用套餐专用 API Key。',
    envVarName: 'ZHIPU_API_KEY',
    requiresKey: true,
    defaultBaseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
    suggestedSmallModels: ['glm-5.3-flash'],
    suggestedLargeModels: ['glm-5.4', 'glm-5.3-flash'],
  },
  deepseek: {
    label: 'DeepSeek（大陆可直连）',
    description: 'DeepSeek 开放平台（api.deepseek.com），OpenAI 兼容接口。',
    envVarName: 'DEEPSEEK_API_KEY',
    requiresKey: true,
    defaultBaseUrl: 'https://api.deepseek.com',
    // 列表第一项是切换到该服务商时的默认值：轻量 deepseek-flash，重推理 deepseek-v4-pro
    suggestedSmallModels: ['deepseek-flash'],
    suggestedLargeModels: ['deepseek-v4-pro', 'deepseek-flash'],
  },
  minimax: {
    label: 'MiniMax（大陆版）',
    description: 'MiniMax 开放平台大陆站（api.minimaxi.com，注意是 minimaxi），OpenAI 兼容接口。',
    envVarName: 'MINIMAX_API_KEY',
    requiresKey: true,
    defaultBaseUrl: 'https://api.minimaxi.com/v1',
    suggestedSmallModels: ['MiniMax-M3.1-Flash'],
    suggestedLargeModels: ['MiniMax-M4', 'MiniMax-M3.1-Flash'],
  },
  local: {
    label: '本地模型 (Ollama / vLLM / LM Studio)',
    description:
      '连接本地 OpenAI 兼容推理端口（无需外部密钥）。默认端口随模型切换，Qwen3.8-9B 使用 8201，Qwen4-35B-A3B 使用 8200。',
    envVarName: 'LOCAL_LLM_BASE_URL',
    requiresKey: false,
    defaultBaseUrl: localBaseUrlForTier(undefined),
    // 列表第一项是切换到本地模型时的默认值
    suggestedSmallModels: ['qwen3.8-9b', 'qwen4-35b-a3b'],
    suggestedLargeModels: ['qwen4-35b-a3b'],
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

/** 一次检索的结构化结果：摘要 + 带编号/域名/发布日期的来源 + 实际使用的检索参数 */
export interface TavilySearchResult {
  summary: string;
  sources: GroundSource[];
  /** 仅 options.fullText 时有：各来源的网页正文 */
  pages?: { source: GroundSource; content: string }[];
  usage?: TokenUsage;
  meta: {
    topic: SearchTopic;
    timeRange?: SearchTimeRange;
    /** 带时间窗口无结果时，已自动放宽时间限制重搜一次 */
    relaxed: boolean;
    resultCount: number;
    duplicatesDropped: number;
  };
}

/** Tavily 接口地址，可用 TAVILY_BASE_URL 覆盖（代理/测试用） */
function tavilyBaseUrl(): string {
  return (process.env.TAVILY_BASE_URL || 'https://api.tavily.com').replace(/\/+$/, '');
}

/**
 * 调用 Tavily Search。鉴权使用官方文档的 Bearer 头；
 * 429 与 5xx 重试一次（尊重 Retry-After，最多等 3 秒）；401/432/433 给出可操作的中文提示。
 * 参数含义见 https://docs.tavily.com/documentation/api-reference/endpoint/search
 */
async function callTavily(
  apiKey: string,
  body: Record<string, unknown>
): Promise<{ results?: RawTavilyResult[] }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch(`${tavilyBaseUrl()}/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        signal: controller.signal,
        body: JSON.stringify(body),
      });
      if (res.ok) return (await res.json()) as { results?: RawTavilyResult[] };

      if (attempt === 0 && (res.status === 429 || res.status >= 500)) {
        const wait = Math.min(Number(res.headers.get('retry-after')) || 1, 3);
        await new Promise((r) => setTimeout(r, wait * 1000));
        continue;
      }
      const errText = await res.text().catch(() => '');
      if (res.status === 401) {
        throw new Error('Tavily 拒绝了密钥（401）：请在「设置 → 模型 → 服务商与密钥」检查 TAVILY_API_KEY 是否正确。');
      }
      if (res.status === 432 || res.status === 433) {
        throw new Error(`Tavily 额度已用尽或超出套餐限制（${res.status}）：请检查账户用量。`);
      }
      console.warn(`[tavily] HTTP ${res.status}: ${redactSecrets(errText, apiKey).slice(0, 180)}`);
      throw new Error(`Tavily 搜索接口返回错误（${res.status}）：${upstreamHint(res.status, errText)}`);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Tavily 搜索接口暂不可用，请稍后重试。');
}

/**
 * 联网检索的"对照共用"版本：同一轮 A/B 里两侧用相同输入检索时只真正调用一次 Tavily。
 * 键里包含影响结果的全部输入：检索词、检索选项、已知来源（决定 [n] 编号的起点）、摘要所用模型。
 * 已知来源不同（两侧之前的检索历史不同）时不会误共用，否则第二侧的引用编号会错。
 */
export async function runSharedTavilyWebSearch(
  query: string,
  summaryEndpoint: ModelEndpointConfig,
  options: WebSearchOptions = {}
): Promise<TavilySearchResult & { shared: boolean }> {
  const { knownSources, ...rest } = options;
  const key = stableKey({
    query,
    options: rest,
    known: (knownSources || []).map((s) => s.url),
    summaryModel: options.summarize === false ? null : `${summaryEndpoint.provider}/${summaryEndpoint.modelId}`,
  });
  const { value, shared } = await sharedMemo('web_search', key, () => runTavilyWebSearch(query, summaryEndpoint, options));
  // 复用时不重复计入摘要用量：这部分成本属于真正执行的那一侧
  return shared ? { ...value, usage: undefined, shared } : { ...value, shared };
}

export async function runTavilyWebSearch(
  query: string,
  summaryEndpoint: ModelEndpointConfig,
  options: WebSearchOptions = {}
): Promise<TavilySearchResult> {
  const tavilyKey = resolveKeyValue('TAVILY_API_KEY').value;
  if (!tavilyKey) {
    throw new Error(
      '尚未配置 Tavily API Key，请在「设置 → 模型 → 服务商与密钥」中填写 TAVILY_API_KEY 后重试。'
    );
  }

  const topic: SearchTopic = options.topic ?? 'general';
  const maxResults = Math.min(Math.max(options.maxResults ?? 8, 1), 10);
  const baseBody: Record<string, unknown> = {
    query,
    topic,
    search_depth: 'basic', // 1 credit；advanced 为 2 credits
    // 多取一些再按相关度去重/截断，减少重复来源占位
    max_results: Math.min(maxResults + 4, 20),
    include_answer: false,
    include_raw_content: options.fullText ? 'markdown' : false,
    // 取材写作要标明时效；通用主题默认不返回发布日期
    ...(options.fullText ? { include_published_date: true } : {}),
    ...(options.includeDomains?.length ? { include_domains: options.includeDomains } : {}),
    ...(options.excludeDomains?.length ? { exclude_domains: options.excludeDomains } : {}),
  };

  let timeRange = options.timeRange;
  let relaxed = false;
  let data = await callTavily(tavilyKey, { ...baseBody, ...(timeRange ? { time_range: timeRange } : {}) });
  // 时间窗口过窄导致零结果：放宽时间限制再搜一次，并在元信息里如实标记
  if (timeRange && (!data.results || data.results.length === 0)) {
    data = await callTavily(tavilyKey, baseBody);
    relaxed = true;
    timeRange = undefined;
  }

  const { ranked, duplicates } = rankResults(
    Array.isArray(data.results) ? data.results : [],
    maxResults,
    options.knownSources
  );
  const meta = { topic, timeRange, relaxed, resultCount: ranked.length, duplicatesDropped: duplicates };

  if (ranked.length === 0) {
    return {
      summary: 'Tavily 联网检索未返回有效结果，建议更换更具体的中英文关键词或放宽限定条件。',
      sources: [],
      meta,
    };
  }

  const snippetBlocks = ranked.map(({ source, snippet }) =>
    [
      `[${source.index}] ${source.title}`,
      `站点: ${source.domain || '未知'}${source.publishedDate ? ` · 发布时间: ${source.publishedDate}` : ' · 发布时间: 未提供'}`,
      `链接: ${source.url}`,
      `摘要片段: ${snippet}`,
    ].join('\n')
  );

  // 新闻对话链路可跳过独立摘要：带 [n] 编号、站点、发布时间和链接的原始片段直接交给回答步骤，
  // 由它一次完成筛选、摘要与引用（少一次模型调用；引用/冲突/单一来源等规则由新闻技能指令约束）
  if (options.summarize === false) {
    return {
      summary: snippetBlocks.join('\n\n'), sources: ranked.map((r) => r.source), meta,
      ...(options.fullText ? { pages: ranked.map(({ source, content }) => ({ source, content })) } : {}),
    };
  }

  // 用系统配置的轻量模型做带编号的溯源摘要（不硬编码模型）
  const today = localDateInfo().isoDate; // 按服务器时区取日期（UTC 在东八区凌晨会差一天）
  const summaryResp = await invokeGatewayModel({
    endpoint: summaryEndpoint,
    tier: 'lightweight',
    systemInstruction: [
      `你是联网检索摘要助手。今天是 ${today}。严格基于提供的检索片段，用精炼、客观的中文汇总。`,
      '规则：',
      '1. 每条要点末尾标注来源编号，如 [1] 或 [2][5]；编号必须取自片段前的 [n]，不得自造。',
      '2. 有发布时间的事件写明日期；发布时间未提供的不要猜测日期。若结果明显早于用户要求的时间范围，要指出。',
      '3. 不同来源说法冲突时，并列写出各自说法和编号，不要自行取舍。',
      '4. 只有单一来源支持的重要结论，标注“（单一来源）”。',
      '5. 片段里没有的信息一律不写；信息不足时直说“检索结果不足以确认”。',
    ].join('\n'),
    messages: [
      {
        role: 'user',
        text: `检索主题：${query}\n\n检索原始结果：\n${snippetBlocks.join('\n\n')}`,
      },
    ],
    allowTools: false,
    // 摘要是短输出：设上限避免占满按分钟计的输出限额；余量给足以容纳部分模型的推理 token，超限时下方有兜底
    maxOutputTokens: 2048,
  });

  return {
    summary:
      summaryResp.text?.trim() ||
      ranked.map(({ source }) => `[${source.index}] ${source.title}`).join('\n') ||
      '已完成 Tavily 联网搜索。',
    sources: ranked.map((r) => r.source),
    usage: summaryResp.usage,
    meta,
  };
}

export interface UnifiedToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /**
   * 模型给的参数不是合法 JSON（最常见原因：输出被截断）时的说明；此时 args 为空对象。
   * 调用方不要把它当成"模型什么参数都没给"——生成文件类工具应当报错让模型重试，而不是产出空文件。
   */
  argsError?: string;
}

/**
 * 模型的推理内容（chain-of-thought），仅服务端工具循环内部使用。
 * provider 记录它由哪家服务商产生：只允许回传给同一家，绝不带到别家的请求里，
 * 也不得写入会话存储、发给前端或喂给评审模型。
 */
export interface ModelReasoning {
  provider: string;
  text: string;
}

/**
 * 需要“把上一步的推理内容原样回传”的服务商，required 表示缺失时是否会被服务端拒绝：
 *  - deepseek：思考模式 + 工具调用时，后续请求必须带回 assistant 消息的 reasoning_content，否则 400
 *    （https://api-docs.deepseek.com/guides/thinking_mode）；
 *  - minimax：文档要求把完整的 response_message（含 reasoning_content）放回对话历史以保持思维链连续，
 *    但没有写缺失会报错，因此只回传、不强制（M4 / M3.1-Flash 还不能关闭思考，缺失时也不能靠关思考兜底）。
 * 智谱的文档没有提到回传要求，不采集。其它服务商同理，避免无谓的内存与外泄面。
 */
const REASONING_PASSBACK_PROVIDERS: Readonly<Record<string, { required: boolean }>> = {
  deepseek: { required: true },
  minimax: { required: false },
};

export interface GatewayTurnMessage {
  /** 仅由服务端渲染的 PDF 原页，base64 PNG。 */
  pagePng?: string;
  role: 'user' | 'assistant' | 'tool';
  text?: string;
  toolCallId?: string;
  toolName?: string;
  toolResult?: unknown;
  assistantToolCalls?: UnifiedToolCall[];
  geminiRawContent?: Content;
  /** 该 assistant 消息对应的推理内容（见 ModelReasoning），仅在需要回传的服务商才会有 */
  assistantReasoning?: ModelReasoning;
}

export interface GatewayTurnResponse {
  text: string;
  toolCalls: UnifiedToolCall[];
  geminiRawContent?: Content;
  /** 本次响应的推理内容；调用方应把它放进下一轮 assistant 消息的 assistantReasoning，不得外传 */
  reasoning?: ModelReasoning;
  usage?: TokenUsage;
  /**
   * 结束原因（OpenAI 兼容端点的 finish_reason，如 stop / length）。调用方可据此区分"正常结束"与
   * "输出额度被耗尽"（思考吃光额度时 content 为空、finish_reason=length）。
   */
  finishReason?: string;
  reasoningTokens?: number;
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

/** 试算组件的字段：只有接入外部系统、能查到快照时才声明 */
const SCENARIO_FIELDS = {
  scenarioType: {
    type: Type.STRING,
    description:
      "Only for kind='scenario': registered calculator, currently 'shift_capacity' (shift steady-state capacity and headcount what-if for a single product, serial processes, fixed shifts). The facts (snapshot and the current allocation used as baseline) are NEVER written by you: first call world_query on an operation whose result contains a snapshot_id, then pass only that snapshotId here. Computation is done deterministically by the runtime; read-only, never writes MES.",
  },
  snapshotId: {
    type: Type.STRING,
    description:
      "scenario only: the snapshot_id returned by a world_query in THIS analysis (e.g. snap_1). Inline snapshot or baseline data is rejected. If the snapshot reports no current allocation, no scenario can be built — tell the user what is missing instead.",
  },
  scenarioJson: {
    type: Type.STRING,
    description:
      "scenario only: optional JSON string of the what-if CHANGES only, e.g. {\"processes\":{\"asm\":{\"headcount\":2}},\"demandQuantity\":150}. Allowed per-process fields: headcount, enabledDevices, overtimeMinutes. Process ids must come from the snapshot summary. Omit to just show the baseline.",
  },
};

/**
 * 看板工具的参数。字段越多、嵌套越深，小模型越容易写坏，所以只声明常用字段：
 * 少用的阈值和口径收进 optionsJson；图表和表格的数据共用 dataJson，省略时用最近一次查询的结果。
 */
export function reportUiDeclaration(withScenario: boolean): FunctionDeclaration {
  return {
    name: 'emit_report_ui',
    description:
      'Show charts, tables, metrics and insights as one inline board, plus 2 follow-up suggestions. When data and a process/stages/checks need to be read together, add one figure child to a composite.',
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
                description: `metric_grid | chart | table | insight | composite${withScenario ? ' | scenario' : ''}`,
              },
              title: { type: Type.STRING },
              layout: { type: Type.STRING, description: 'full | half | wide | narrow (composite: bento | split_2)' },
              chartType: {
                type: Type.STRING,
                description:
                  'chart only: bar | horizontal_bar | stacked_bar | combo | line | area | pie | scatter | radar | funnel | pareto | waterfall | spc_control | heatmap | gauge | yamazumi | histogram | dumbbell | boxplot | quadrant | gantt | treemap | tornado | vsm | andon | sankey, or a preset: energy_flow | production_attainment | resource_load | state_timeline | correlation_matrix',
              },
              xKey: { type: Type.STRING, description: 'chart: category/time field (sankey: source node; scatter/quadrant: numeric X)' },
              labelKey: { type: Type.STRING, description: 'chart, optional: group/status field (heatmap: row; sankey: target node)' },
              series: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: { dataKey: { type: Type.STRING }, name: { type: Type.STRING } },
                  required: ['dataKey', 'name'],
                },
              },
              dataJson: {
                type: Type.STRING,
                description: 'chart/table: JSON array of row objects. Omit it to use the rows of the last run_sql.',
              },
              columns: { type: Type.ARRAY, items: { type: Type.STRING }, description: 'table: columns to show' },
              items: {
                type: Type.ARRAY,
                description: 'metric_grid only',
                items: {
                  type: Type.OBJECT,
                  properties: { label: { type: Type.STRING }, value: { type: Type.STRING }, delta: { type: Type.STRING } },
                  required: ['label', 'value'],
                },
              },
              summary: { type: Type.STRING, description: 'insight only' },
              optionsJson: {
                type: Type.STRING,
                description:
                  'chart, optional: JSON object {"thresholds":{…},"meta":{…}}. thresholds: target, xTarget, yTarget, lsl, usl, ucl, lcl, min, max, unit. meta: source, unit, coverage, asOf, timezone, timeRange, energyType, energyBasis, conversionBasis, totalInput, planVersion, actualBasis, capacityBasis, capacityKey, targetKey, basisKey, correlationMethod, missingStrategy, windowStart, windowEnd.',
              },
              linkField: { type: Type.STRING, description: 'composite, optional: field that filters all children' },
              childrenJson: {
                type: Type.STRING,
                description:
                  'composite only: JSON array of child components. Besides the kinds above, a child may be {"kind":"figure","figure":{"type":"relation|timeline|compare|checks|cycle",...}} using the same JSON as a ```diagram block. A figure must sit beside data components; for a figure alone write a ```diagram block in the answer instead.',
              },
              ...(withScenario ? SCENARIO_FIELDS : {}),
            },
            // id 可省略，归一化时补：严格校验的服务商会因为漏写它而拒绝整个看板
            required: ['kind'],
          },
        },
        suggestions: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['components', 'suggestions'],
    },
  };
}

export const WEB_SEARCH_DECLARATION: FunctionDeclaration = {
  name: 'web_search',
  description:
    'Search the live web for news, updates and verifiable source URLs. Results are numbered [n]; cite them as [n] in the answer. Write a specific query (entity + event + time words), and call again with a different query if the first result is thin or to cross-check.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      query: { type: Type.STRING, description: 'Specific search query; Chinese or English.' },
      purpose: { type: Type.STRING },
      topic: {
        type: Type.STRING,
        description: "'news' for recent events, 'finance' for markets/earnings, 'general' otherwise. Omit to auto-detect.",
      },
      time_range: {
        type: Type.STRING,
        description: "Restrict recency: 'day' | 'week' | 'month' | 'year'. Omit for no limit unless the user asked for recency. Do NOT set it for documentation, API references, papers or evergreen facts: it filters by publish date and drops old but still-valid pages.",
      },
      include_domains: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Only search these domains, e.g. official sites or authoritative outlets.',
      },
      exclude_domains: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: ['query'],
  },
};

const PPTX_TEXT = { type: Type.STRING };
const PPTX_ITEM = {
  type: Type.OBJECT,
  properties: { label: PPTX_TEXT, value: PPTX_TEXT, detail: PPTX_TEXT, tag: PPTX_TEXT, group: PPTX_TEXT },
  required: ['label'],
};
const PPTX_ZONE = {
  type: Type.OBJECT,
  properties: {
    kind: { type: Type.STRING, enum: ['cards', 'flow', 'stats', 'banner', 'logo_wall'] },
    title: PPTX_TEXT,
    detail: PPTX_TEXT,
    weight: { type: Type.NUMBER },
    tone: PPTX_TEXT,
    columns: { type: Type.INTEGER },
    items: { type: Type.ARRAY, items: PPTX_ITEM },
  },
  required: ['kind'],
};
const pptxCapacity = 'Items per slide: ' + Object.entries(PPTX_ITEM_LIMITS).map(([layout, n]) => layout + '≤' + n).join(', ')
  + '. Timeline uses items. Visual flow steps≤' + PPTX_STEP_LIMIT + '.';
const PPTX_SLIDE = {
  type: Type.OBJECT,
  properties: {
    layout: { ...PPTX_TEXT, description: pptxCapacity }, title: PPTX_TEXT, eyebrow: PPTX_TEXT, subtitle: PPTX_TEXT, statement: PPTX_TEXT,
    quote: PPTX_TEXT, notes: PPTX_TEXT,
    tags: { type: Type.ARRAY, items: PPTX_TEXT },
    highlight: { type: Type.ARRAY, items: PPTX_TEXT },
    bullets: { type: Type.ARRAY, items: PPTX_TEXT },
    items: { type: Type.ARRAY, items: PPTX_ITEM },
    zoneRows: { type: Type.ARRAY, items: {
      type: Type.OBJECT,
      properties: { weight: { type: Type.NUMBER }, zones: { type: Type.ARRAY, items: PPTX_ZONE } },
      required: ['zones'],
    } },
  },
  required: ['layout', 'title'],
};

function fixedBrandPptxTool(bodyCount: number): FunctionDeclaration {
  const basic = { title: PPTX_TEXT, eyebrow: PPTX_TEXT, subtitle: PPTX_TEXT,
    highlight: { type: Type.ARRAY, items: PPTX_TEXT } };
  const item = { type: Type.OBJECT, properties: { label: PPTX_TEXT, detail: PPTX_TEXT }, required: ['label'] };
  const zone = { anyOf: ['cards', 'flow', 'banner'].map(kind => ({
    type: Type.OBJECT,
    properties: {
      kind: { type: Type.STRING, enum: [kind] },
      title: PPTX_TEXT, detail: PPTX_TEXT, weight: { type: Type.NUMBER },
      ...(kind === 'banner' ? {} : {
        columns: { type: Type.INTEGER },
        items: { type: Type.ARRAY, items: item, minItems: '1', maxItems: kind === 'flow' ? '5' : '6' },
      }),
    },
    required: kind === 'banner' ? ['kind', 'title'] : ['kind', 'items'],
  })) };
  return {
    name: 'create_artifact',
    description: 'Create the requested fixed-page Brand Deck. The cover, body and closing objects are rendered in order. Use source text; verified PDF metrics and Logo images are inserted at export.',
    parameters: { type: Type.OBJECT, properties: {
      format: { type: Type.STRING, enum: ['pptx'] },
      title: PPTX_TEXT,
      deck: { type: Type.OBJECT, properties: {
        footer: PPTX_TEXT,
        cover: { type: Type.OBJECT, properties: {
          ...basic, tags: { type: Type.ARRAY, items: PPTX_TEXT }, statement: PPTX_TEXT,
        }, required: ['title'] },
        body: { type: Type.ARRAY, minItems: String(bodyCount), maxItems: String(bodyCount),
          items: { type: Type.OBJECT, properties: {
            ...basic, quote: PPTX_TEXT,
            zoneRows: { type: Type.ARRAY, minItems: '1', maxItems: '5', items: { type: Type.OBJECT, properties: {
              weight: { type: Type.NUMBER }, zones: { type: Type.ARRAY, minItems: '1', maxItems: '3', items: zone },
            }, required: ['zones'] } },
          }, required: ['title', 'zoneRows'] } },
        closing: { type: Type.OBJECT, properties: {
          ...basic, items: { type: Type.ARRAY, items: PPTX_ITEM, minItems: '1', maxItems: '3' },
        }, required: ['title', 'items'] },
      }, required: ['cover', 'body', 'closing'] },
    }, required: ['format', 'title', 'deck'] },
  };
}

const FIGURE_TEXT = { type: Type.STRING };
const FIGURE_TEXTS = { type: Type.ARRAY, items: FIGURE_TEXT };
const figureItems = (names: string[], extra: Record<string, Schema> = {}) => ({
  type: Type.ARRAY,
  items: { type: Type.OBJECT, properties: { ...Object.fromEntries(names.map((n) => [n, FIGURE_TEXT])), ...extra } },
});
/**
 * 自动排版的图：模型按内容选图型、只填内容，坐标由 src/shared/figureLayout.ts 计算。
 * 各图型共用一个参数对象，按 type 填对应字段；必填项和数量由 parseFigureSpec 校验，
 * 不写进 required：有的服务商会因此直接拒绝整次调用，模型看不到该改什么。
 */
export const DIAGRAM_SCHEMA = {
  type: Type.OBJECT,
  description: 'Auto-laid-out figure. Pick type by content structure and fill only the fields of that type; never coordinates.',
  properties: {
    type: {
      type: Type.STRING, enum: Object.keys(FIGURE_NAMES),
      description: 'timeline = staged progress (stages); compare = objects over the same dimensions (columns, rows, highlight); checks = pass/fail gates in order (checks, result); cycle = steps that repeat (steps, center); relation = branching, layers, architecture (zones, edges).',
    },
    title: FIGURE_TEXT, subtitle: FIGURE_TEXT,
    stages: figureItems(['title', 'time', 'gate'], { points: FIGURE_TEXTS }),
    columns: FIGURE_TEXTS, rows: figureItems(['title'], { cells: FIGURE_TEXTS }),
    highlight: { type: Type.STRING, description: 'compare only: the column name to emphasise; may be empty.' },
    checks: figureItems(['title', 'detail', 'fail']), result: FIGURE_TEXT,
    steps: figureItems(['title', 'detail']), center: FIGURE_TEXT,
    zones: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: {
      id: { type: Type.STRING }, title: { type: Type.STRING },
      beside: { type: Type.BOOLEAN, description: 'true = side by side with the previous zone; otherwise stacked below it.' },
      nodes: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: {
        id: { type: Type.STRING }, title: { type: Type.STRING }, detail: { type: Type.STRING },
      }, required: ['id', 'title'] } },
    }, required: ['id', 'title', 'nodes'] } },
    edges: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: {
      from: { type: Type.STRING, description: 'Node id, or zone id for the whole zone.' }, to: { type: Type.STRING },
      label: { type: Type.STRING }, kind: { type: Type.STRING, description: 'main | optional | feedback | support' },
    }, required: ['from', 'to'] } },
  },
};

type BriefDeclaration = NonNullable<ReturnType<typeof import('./operationsBrief.ts').operationsBrief>>['declaration'];

function briefDeclaration({ hint, format, compact, handover }: BriefDeclaration): FunctionDeclaration {
  const params = CREATE_ARTIFACT_DECLARATION.parameters!;
  const { title, fileName } = params.properties!;
  return {
    name: CREATE_ARTIFACT_DECLARATION.name,
    description: (handover
      ? '生成可下载的交接纪要。系统已按原文排好背景、决定、责任和待确认事项，brief 只写建议，不新增事实、决定或指派。勿复述系统已排入的内容：'
      : '生成可下载的现场简报。按用户顺序用 brief 各写一句重点、限制和行动，建议须标明。勿复述系统已排入的内容：') + hint +
      (compact ? '' : '。需要自定义结构时改用完整正文，不与 brief 混用。'),
    parameters: {
      type: Type.OBJECT, required: compact ? ['format', 'title', 'brief'] : params.required,
      properties: {
        ...(!compact && params.properties),
        format: { type: Type.STRING, enum: [format] }, title, fileName,
        brief: handover ? { type: Type.OBJECT, properties: {
          suggestions: { type: Type.ARRAY, items: PPTX_TEXT, description: '一至三条可执行的建议，每条一句' },
        }, required: ['suggestions'] } : { type: Type.OBJECT, properties: {
          lead: { ...PPTX_TEXT, description: '一句业务判断，用作标题' },
          limit: { ...PPTX_TEXT, description: '仅补充影响判断的已知限制' },
          action: { ...PPTX_TEXT, description: '最优先的一项行动' },
        }, required: ['lead', 'action'] },
      },
    },
  };
}

export const CREATE_ARTIFACT_DECLARATION: FunctionDeclaration = {
  name: 'create_artifact',
  description:
    'Create a downloadable artifact. For pptx prefer the deck object; use slidesJson for other PPTX features. For docx use sectionsJson or content; for markdown/html use content. For format svg, pass diagram for staged roadmaps, comparisons, pass/fail checks, cycles, and any figure made of boxes and connections (architecture, flow, layers): pick its type by content and the server computes the layout. For other figures (quadrants, timing bars, curves, posters) put one complete <svg viewBox="0 0 W H"> document in content: it is validated and rebuilt server-side, so only basic shapes, path, text/tspan, gradients, clipPath, marker, g/defs/use are kept; script, style, image, foreignObject, filter and external URLs are rejected. If the tool returns an error, fix exactly what it lists and call again; if it returns warnings, fix them and call again with the same title. For an html page that needs static infographics or flow diagrams, do not hand-write <svg> in content: put a placeholder <!--svg:ID--> where each figure goes and pass svgs [{id, diagram}] or [{id, content}], each content a complete <svg viewBox> document validated exactly like the svg format and inlined server-side (ids are prefixed automatically; each placeholder may appear once). Errors name the failing figure by id. Hand-written <svg> that scripts must manipulate (interactive charts) stays in content as before.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      format: {
        type: Type.STRING,
        description: "One of: 'markdown' | 'html' | 'svg' | 'docx' | 'pptx'",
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
        description: 'Markdown, self-contained HTML5, or one complete <svg> document; for a structured PowerPoint use slidesJson.',
      },
      svgs: {
        type: Type.ARRAY,
        description: "Only for format 'html': figures placed at <!--svg:ID--> placeholders in content. Each item is {id, diagram} (preferred for every type diagram supports) or {id, content} with one complete <svg viewBox=\"0 0 W H\"> document.",
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING, description: 'Letters, digits, _ or -, starting with a letter, up to 32 chars; unique within the call.' },
            content: { type: Type.STRING, description: 'A complete <svg viewBox=...> document; omit when diagram is given.' },
            // 结构与顶层 diagram 相同，不重复展开，少占每轮的工具定义 token
            diagram: { type: Type.OBJECT, description: 'Same shape as the top-level diagram parameter: {type, title, subtitle, ...fields of that type}.' },
          },
          required: ['id'],
        },
      },
      diagram: { ...DIAGRAM_SCHEMA, description: "Only for format 'svg': auto-laid-out figure. Pick type by content and put type, title and that type's fields inside this object (never at the top level); no coordinates." },
      sectionsJson: {
        type: Type.STRING,
        description:
          'Optional JSON string array for docx: [{"heading":"章节标题","paragraphs":["正文"],"bullets":["要点"],"table":{"headers":["列1"],"rows":[["值1"]]}}].',
      },
      deck: {
        type: Type.OBJECT,
        description: 'PowerPoint deck object. Use this for Brand Deck with brand_cover, brand_composite and brand_closing. Include one slides object per final page. Omit content and slidesJson.',
        properties: {
          theme: PPTX_TEXT, brand: PPTX_TEXT, footer: PPTX_TEXT,
          slides: { type: Type.ARRAY, items: PPTX_SLIDE },
        },
        required: ['slides'],
      },
      slidesJson: {
        type: Type.STRING,
        description:
          'PPTX JSON string. Prefer {"theme":"classic","slides":[{"layout":"viewpoint","title":"用一句话写结论","highlight":["结论"],"statement":"观点","tags":["主题"],"bullets":["证据"],"notes":"演讲备注"}]}. Themes: classic, epichust, navy, violet, carbon, teal. Layouts: cover, section, viewpoint, data_columns, number_grid, flow, formula, compare, timeline, stats, table, image_hero, image_two_up, image_triptych, compare_visual, group_cards, transform_columns. Layouts can take items [{label,value,detail,tag,group}], visuals [{label,detail,steps,placeholder,imageData,svg}], or table {headers,rows}. Use placeholder "picture" for a replaceable image. Use PNG data URIs for imageData and deck logo. Static svg markup is supported only together with a PNG fallback. Never supply file paths or URLs. For Brand Deck use brand_cover (eyebrow, tags, statement), brand_composite (zoneRows [{weight,zones:[{kind,weight,title,detail,tone,columns,items}]}], quote as takeaway), and brand_closing (up to 3 items). Zone kinds: cards, flow, stats, banner, logo_wall. Each flow item may contain label, value and detail. Stats require a numeric value with its unit. Source PDF evidence listed in the prompt is inserted by the server. Logo-wall items use label and up to 5 PNG images or detail. Deck options: brand (epichust opts into supplied logo and slogans), footer, coverSlogan and closingSlogan (PNG data URIs). Existing slide arrays with title, subtitle, bullets, notes and table also work.',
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
  emit_report_ui: reportUiDeclaration(false),
  web_search: WEB_SEARCH_DECLARATION,
  create_artifact: CREATE_ARTIFACT_DECLARATION,
  install_skill: INSTALL_SKILL_DECLARATION,
  import_skills_sh: IMPORT_SKILLS_SH_DECLARATION,
  update_skill: UPDATE_SKILL_DECLARATION,
  create_dag: CREATE_DAG_DECLARATION,
  update_dag: UPDATE_DAG_DECLARATION,
  save_memory: SAVE_MEMORY_DECLARATION,
  world_list: WORLD_LIST_DECLARATION,
  world_describe: WORLD_DESCRIBE_DECLARATION,
  world_observe: WORLD_OBSERVE_DECLARATION,
  world_poll: WORLD_POLL_DECLARATION,
  world_query: WORLD_QUERY_DECLARATION,
  record_gap: RECORD_GAP_DECLARATION,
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
      } else if ((k === 'minItems' || k === 'maxItems') && typeof v === 'string' && /^\d+$/.test(v)) out[k] = Number(v);
      else out[k] = normalizeSchemaForOpenAi(v);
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

/** MiniMax / Groq 兜底：即使未能分离（Groq 的 reasoning_format 默认是 raw，思考以 <think> 混在 content 里），也不把 <think> 内容展示给用户 */
export function stripThinkBlocks(text: string, provider: ProviderId): string {
  if (provider !== 'minimax' && provider !== 'groq') return text;
  return text.replace(/<think>[\s\S]*?<\/think>\s*/g, '');
}

function toOpenAiTools(declarations: FunctionDeclaration[]) {
  return declarations.map(decl => ({
    type: 'function',
    function: {
      name: decl.name,
      description: decl.description,
      parameters: normalizeSchemaForOpenAi(decl.parameters),
    },
  }));
}

function buildGeminiContents(messages: GatewayTurnMessage[]): Content[] {
  const contents: Content[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role === 'user') {
      contents.push({
        role: 'user',
        parts: [{ text: msg.text || '' }, ...(msg.pagePng ? [{ inlineData: { mimeType: 'image/png', data: msg.pagePng } }] : [])],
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

/** 仅对同一本地模型服务使用其原生模板和分词器。不转发密钥，不跟随重定向。 */
export async function countLocalDesignTokens(
  endpoint: ModelEndpointConfig, system: string, messages: GatewayTurnMessage[], signal?: AbortSignal,
): Promise<number | undefined> {
  if (endpoint.provider !== 'local') return;
  const base = resolveEndpointBaseUrl(endpoint, 'escalation');
  if (!base.endsWith('/v1')) return;
  const timeout = AbortSignal.timeout(2500);
  const post = async (path: string, body: object) => {
    const res = await fetch(base.slice(0, -3) + path, {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      body: JSON.stringify({ ...body, model: endpoint.modelId }),
    });
    if (!res.ok) { await res.body?.cancel(); return; }
    return await res.json() as { prompt?: string; tokens?: unknown };
  };
  try {
    const template = await post('/apply-template', {
      messages: buildOpenAiMessages(system, messages, endpoint.provider), add_generation_prompt: true,
      ...resolveThinking(endpoint, 'escalation').patch,
    });
    const prompt = template?.prompt;
    if (typeof prompt !== 'string' || !prompt.includes(system) ||
        !messages.every(m => m.text && prompt.includes(m.text))) return;
    const tokens = (await post('/tokenize', { content: prompt, add_special: true, parse_special: true }))?.tokens;
    if (Array.isArray(tokens) && tokens.length && tokens.every(Number.isSafeInteger)) return tokens.length;
  } catch {
    signal?.throwIfAborted();
    // 不支持原生计量时由调用方保守估算。
  }
}

function buildOpenAiMessages(
  systemInstruction: string,
  messages: GatewayTurnMessage[],
  provider?: string
) {
  const out: Record<string, unknown>[] = [
    { role: 'system', content: systemInstruction },
  ];

  for (const msg of messages) {
    if (msg.role === 'user') {
      out.push({ role: 'user', content: msg.pagePng ? [
        { type: 'text', text: msg.text || '' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,' + msg.pagePng } },
      ] : msg.text || '' });
    } else if (msg.role === 'assistant') {
      const entry: Record<string, unknown> = {
        role: 'assistant',
        content: msg.text || null,
      };
      // 推理内容只回传给“产生它的那一家”（且该服务商确实需要回传）
      if (
        provider &&
        provider in REASONING_PASSBACK_PROVIDERS &&
        msg.assistantReasoning &&
        msg.assistantReasoning.provider === provider
      ) {
        entry.reasoning_content = msg.assistantReasoning.text;
      }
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
/** 服务商没写要等多久时，第一次等这么久，之后每次翻倍。 */
const RATE_LIMIT_BACKOFF_MS = 2_000;

/**
 * 429 后该等多久再试；返回 undefined 表示重试没有用。
 * 智谱限流时只给错误码、不写等待时间；它的欠费、额度到上限、套餐无权限也返回 429，
 * 只有 1302（频率超限）和 1305（访问量过大）值得等，见 https://docs.bigmodel.cn/cn/faq/api-code
 */
export function rateLimitWaitMs(retryAfterHeader: string | null, errText: string, attempt: number): number | undefined {
  const told = parseRetryAfterMs(retryAfterHeader, errText);
  if (told !== undefined) return told;
  const code = extractErrorCode(errText);
  if (quotaExhausted(errText) || (code && /^1\d{3}$/.test(code) && !['1302', '1305'].includes(code))) return undefined;
  return RATE_LIMIT_BACKOFF_MS * 2 ** attempt;
}

/** OpenAI 兼容通道的 HTTP 错误：携带状态码与建议等待时间，供上层判断是否值得重试/升级/回退。 */
export class GatewayHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;
  /** 例如 model_not_found */
  readonly code?: string;
  /** 服务商因参数不合格拒绝了哪个工具的调用（Groq 的 tool_use_failed） */
  readonly rejectedTool?: string;
  constructor(message: string, init: { status: number; retryAfterMs?: number; code?: string; rejectedTool?: string }) {
    super(message);
    this.name = 'GatewayHttpError';
    this.status = init.status;
    this.retryAfterMs = init.retryAfterMs;
    this.code = init.code;
    this.rejectedTool = init.rejectedTool;
  }
  /** 模型 ID 不存在/无权限（如已下线的模型）：换同一端点重试没有意义。 */
  get isModelUnavailable(): boolean {
    return this.status === 404 || this.code === 'model_not_found';
  }
  get isRateLimited(): boolean {
    return this.status === 429;
  }
}

/** 从错误正文里认出被拒绝的工具。正文本身不外传，只留工具名 */
export function rejectedToolName(errText: string, tools: string[]): string | undefined {
  if (!/tool_use_failed|tool call validation failed/i.test(errText)) return undefined;
  // 正文形如 for tool X、<function=X>、"name": "X"（引号可能带转义）
  return tools.find((t) => new RegExp(`(?:for tool |<function=|name\\\\*"\\s*:\\s*\\\\*")${t}\\b`).test(errText));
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

/** 可被取消信号打断的等待：用户点"停止"时立刻结束，而不是睡满 Retry-After。 */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('已取消'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('已取消'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** 是否对兼容 OpenAI 协议的服务商使用流式请求；AGENTPOD_MODEL_STREAM=0 可整体关闭（回到一次性请求） */
function modelStreamEnabled(): boolean {
  return (process.env.AGENTPOD_MODEL_STREAM || '').trim() !== '0';
}

function envMs(name: string, fallback: number): number {
  const n = Number((process.env[name] || '').trim());
  return Number.isFinite(n) && n >= 0 && (process.env[name] || '').trim() !== '' ? n : fallback;
}

/** 请求发出后等第一个数据块的上限（毫秒）：思考型模型可能先默默想一阵，所以比块间空闲宽松；0 表示不限 */
const modelFirstByteMs = (values?: TimeoutSettings): number => envMs('AGENTPOD_MODEL_FIRST_BYTE_MS', limitMs('first', values));
/** 之后两个数据块之间的空闲上限（毫秒）；0 表示不限 */
const modelIdleMs = (values?: TimeoutSettings): number => envMs('AGENTPOD_MODEL_IDLE_MS', limitMs('idle', values));

interface GatewayInvokeParams {
  writing?: ReturnType<typeof import('./cognition.ts').writingForCall>;
  timeouts?: TimeoutSettings;
  endpoint: ModelEndpointConfig;
  tier: 'lightweight' | 'escalation';
  systemInstruction: string;
  messages: GatewayTurnMessage[];
  allowTools?: boolean;
  enabledTools?: SkillToolId[];
  fixedBrandBodyCount?: number;
  briefHint?: BriefDeclaration;
  jsonMode?: boolean;
  /** 仅明确指定的本地无工具请求使用 llama.cpp 的 JSON 文法约束。 */
  localJsonSchema?: Record<string, unknown>;
  /** 取消信号：中止进行中的模型请求（用户点“停止”时不再白白消耗 Token） */
  signal?: AbortSignal;
  /**
   * 单次输出 token 上限（仅 OpenAI 兼容通道生效）。用于路由、摘要这类短输出步骤，
   * 避免撞到按分钟计的输出限额（如 Groq 的 OTPM）。Gemini 的 thinking 也计入该上限，容易截断，故不设置。
   * 注意：会产生推理 token 的模型，上限过小可能让正文为空，调用方需给足余量并有兜底。
   */
  maxOutputTokens?: number;
  /**
   * 429 时愿意原地等待的最长时间（毫秒）与重试次数。缺省沿用对话场景的 20 秒 / 2 次（避免界面长时间卡住）。
   * 批处理型任务（如会议纪要：整份转写要连续调用十几次）可以调大——Groq 这类按分钟计的 TPM 限额
   * 经常要求等 30～60 秒，不等就会让整片内容直接丢失。
   */
  rateLimitMaxWaitMs?: number;
  rateLimitMaxRetries?: number;
  /**
   * 进度快照（可选）：调用方传入一个空的 StreamProgress，网关边读边更新；
   * 调用被总超时或用户中止时，调用方可以据此说明当时是“没有任何数据”还是“一直有数据但太慢”。
   */
  progress?: StreamProgress;
}

export function writingInstruction(instruction: string, writing: GatewayInvokeParams['writing']) {
  return writing?.text ? [instruction, writing.text].join('\n\n') : instruction;
}

export function invokeGatewayModel(params: GatewayInvokeParams): Promise<GatewayTurnResponse> {
  const { provider, modelId } = params.endpoint;
  const { writing } = params;
  if (writing?.text) params = { ...params, systemInstruction: writingInstruction(params.systemInstruction, writing) };
  const briefMode = params.briefHint ? (params.briefHint.compact ? 'compact' : 'optional') : undefined;
  const budget = currentDagBudget();
  const invoke = (options: GatewayInvokeParams) => traceStage('model.call', () => callGatewayModel(options), { ...writing?.trace, briefMode, provider: Object.hasOwn(PROVIDER_CATALOG, provider) ? provider : undefined,
      modelId: /^[a-zA-Z0-9_./:@-]{1,160}$/.test(modelId) ? modelId : undefined, tier: params.tier });
  if (!budget) return invoke(params);
  params.signal?.throwIfAborted();
  const input = estimateDagInput(params.systemInstruction + JSON.stringify(params.messages));
  return budget.call(input, params.maxOutputTokens ?? 8192, limit => invoke({ ...params, maxOutputTokens: limit }));
}

export function gatewayDeclarations(enabledTools: SkillToolId[], fixedBrand?: number, briefHint?: BriefDeclaration) {
  return fixedBrand
    ? [fixedBrandPptxTool(fixedBrand)]
    : enabledTools
        .map(tool => tool === 'create_artifact' && briefHint ? briefDeclaration(briefHint)
          : tool === 'emit_report_ui' ? reportUiDeclaration(enabledTools.includes('world_query')) : DECLARATION_BY_TOOL[tool])
        .filter(Boolean);
}

async function callGatewayModel(params: GatewayInvokeParams): Promise<GatewayTurnResponse> {
  const signal = params.signal;
  const {
    endpoint,
    tier,
    systemInstruction,
    messages,
    allowTools = true,
    enabledTools = ['run_sql', 'emit_report_ui', 'web_search', 'create_artifact', 'install_skill'],
    jsonMode = false,
  } = params;
  const fixedBrand = enabledTools.includes('create_artifact') ? params.fixedBrandBodyCount : undefined;
  const declarations = gatewayDeclarations(enabledTools, fixedBrand, params.briefHint);

  if (endpoint.provider === 'gemini') {
    const ai = getGeminiClient();
    const isThinkingCapable =
      endpoint.modelId.startsWith('gemini-3') || endpoint.modelId.startsWith('gemini-4');

    const config: Record<string, unknown> = {
      systemInstruction,
      ...(params.maxOutputTokens ? { maxOutputTokens: params.maxOutputTokens } : {}),
    };

    if (jsonMode) {
      config.responseMimeType = 'application/json';
    }

    if (allowTools && enabledTools.length > 0) {
      if (declarations.length > 0) {
        config.tools = [{ functionDeclarations: declarations }];
        if (fixedBrand) config.toolConfig = { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['create_artifact'] } };
      }
    }

    // 思考强度由 model-capabilities.json 解析（默认：轻量 off→MINIMAL/LOW，重推理 high→HIGH，与旧行为一致）
    const thinking = resolveThinking(endpoint, tier);
    if (isThinkingCapable && thinking.geminiLevel) {
      config.thinkingConfig = {
        thinkingLevel: ThinkingLevel[thinking.geminiLevel as keyof typeof ThinkingLevel],
      };
    }

    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        recordStage('model.request', performance.now(), 'ok', { attempt: attempt + 1 });
        response = await ai.models.generateContent({
          model: endpoint.modelId,
          contents: buildGeminiContents(messages),
          config: signal ? { ...config, abortSignal: signal } : config,
        });
        break;
      } catch (err) {
        if (signal?.aborted) throw err; // 用户已取消：不重试
        const msg = err instanceof Error ? err.message : String(err);
        const isTransient = /503|UNAVAILABLE|429|RESOURCE_EXHAUSTED|high demand/i.test(msg);
        if (attempt === 0 && isTransient) {
          await new Promise((r) => setTimeout(r, 600));
          continue;
        }
        console.warn(`[gateway] gemini/${endpoint.modelId} ${redactSecrets(msg, resolveEndpointApiKey('gemini')).slice(0, 180)}`);
        // SDK 的报错把上游正文原样放在 message 里，换成固定短语；没有状态码的是连接故障
        const status = (err as { status?: unknown })?.status;
        if (typeof status !== 'number') throw connectionError('Gemini', err);
        throw new GatewayHttpError(`Gemini 返回错误（${status}）：${upstreamHint(status, msg)}`, { status });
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
          completionTokens: (um.candidatesTokenCount || 0) + (um.thoughtsTokenCount || 0),
          ...(um.cachedContentTokenCount == null ? {} : { cacheReadTokens: um.cachedContentTokenCount,
            newInputTokens: Math.max(0, (um.promptTokenCount || 0) - um.cachedContentTokenCount) }),
          totalTokens:
            um.totalTokenCount || (um.promptTokenCount || 0) + (um.candidatesTokenCount || 0) + (um.thoughtsTokenCount || 0),
        }
      : undefined;

    return {
      text: response.text || '',
      toolCalls,
      geminiRawContent: rawContent,
      usage,
      finishReason: response.candidates?.[0]?.finishReason === 'MAX_TOKENS'
        ? 'length' : response.candidates?.[0]?.finishReason?.toLowerCase(),
      reasoningTokens: um?.thoughtsTokenCount,
    };
  }

  const meta = PROVIDER_CATALOG[endpoint.provider];
  const baseUrl = resolveEndpointBaseUrl(endpoint, tier);
  const apiKey = resolveEndpointApiKey(endpoint.provider);

  if (meta.requiresKey && !apiKey) {
    throw new Error(
      `${meta.label} 需要配置密钥 ${meta.envVarName}（请前往「设置 → 模型 → 服务商与密钥」填写，或切回内置 Gemini）。`
    );
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  const body: Record<string, unknown> = {
    model: endpoint.modelId,
    messages: buildOpenAiMessages(systemInstruction, messages, endpoint.provider),
  };
  if (endpoint.provider === 'local' && jsonMode && params.localJsonSchema && !allowTools) {
    body.response_format = { type: 'json_object', schema: params.localJsonSchema };
    body.temperature = 0;
  }
  if (allowTools && enabledTools.length > 0) {
    body.tools = toOpenAiTools(declarations);
    body.tool_choice = fixedBrand ? { type: 'function', function: { name: 'create_artifact' } } : 'auto';
  }
  // 按模型能力声明合并思考参数（未收录的模型或“默认且不下发”的条目不会有任何改动）
  const thinkingPatch = resolveThinking(endpoint, tier).patch;
  if (thinkingPatch) deepMerge(body, thinkingPatch);
  // 安全网：缺失会被拒绝的服务商（required），若历史里有“带工具调用但没有本家推理内容”的 assistant 消息
  // （例如循环中途从别家切过来），在思考模式下会被 400 拒绝；此时本次请求显式关闭思考。
  if (
    REASONING_PASSBACK_PROVIDERS[endpoint.provider]?.required &&
    messages.some(
      (m) =>
        m.role === 'assistant' &&
        (m.assistantToolCalls?.length ?? 0) > 0 &&
        m.assistantReasoning?.provider !== endpoint.provider
    )
  ) {
    delete body.reasoning_effort;
    body.thinking = { type: 'disabled' };
  }
  // MiniMax 默认可能把思考内容以 <think>…</think> 混在 content 里；
  // reasoning_split=true 让其放进单独的 reasoning_content 字段（M4 / M3.1-Flash 不支持设为 false），
  // 避免思考过程出现在用户可见回答中
  if (endpoint.provider === 'minimax') body.reasoning_split = true;
  // Groq 已弃用 max_tokens，首选 max_completion_tokens；其余厂商沿用广泛兼容的 max_tokens
  const maxOut = params.maxOutputTokens;
  if (maxOut && maxOut > 0) {
    body[endpoint.provider === 'groq' ? 'max_completion_tokens' : 'max_tokens'] = Math.floor(maxOut);
  }

  // 流式 + 无响应看门狗：健康的长输出会持续有数据块；"几十秒没有任何新内容"才判定为卡住。
  let useStream = modelStreamEnabled();
  if (useStream) {
    body.stream = true;
    body.stream_options = { include_usage: true };
  }
  const guard = new IdleGuard();
  // 任务自己的取消 / 总超时信号与看门狗信号合并：谁先触发都能中止这次请求
  const reqSignal = signal ? AbortSignal.any([signal, guard.signal]) : guard.signal;

  // 429 处理：等待时间不太久时（服务端没写就按 2 秒起翻倍），原地等待后重试同一模型，
  // 而不是立刻上抛让上层"升级换模型"（换模型既不解决限流，还可能撞上已下线的模型）。
  let res: Response;
  let errText = '';
  let data: ChatCompletionData | undefined;
  let requestNumber = 0;
  let sentAt = 0;
  let firstChunk = false;
  try {
  for (let attempt = 0; ; attempt++) {
    sentAt = performance.now();
    firstChunk = false;
    requestNumber++;
    recordStage('model.request', sentAt, 'ok', { attempt: requestNumber });
    guard.arm(modelFirstByteMs(params.timeouts), 'first_byte');
    if (params.progress) {
      // 每次发出请求都重新开始记（429 重试、关闭流式重试都算新的一次）
      Object.assign(params.progress, {
        mode: useStream ? 'stream' : 'single',
        startedAt: Date.now(),
        chunks: 0,
        contentChars: 0,
        reasoningChars: 0,
        toolArgChars: 0,
        firstChunkAt: undefined,
        lastChunkAt: undefined,
      });
    }
    try {
      res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: reqSignal,
      });
    } catch (err) {
      // 用户取消 / 任务总超时 / 无响应看门狗触发的中止是预期情况，不当作连接故障记日志
      if (!reqSignal.aborted) {
        // Node 只给一句 "fetch failed"，真正原因在 cause 里
        const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
        console.warn(
          `[gateway] ${endpoint.provider}/${endpoint.modelId} fetch failed: ${cause?.message || (err instanceof Error ? err.message : String(err))}`
        );
        throw connectionError(meta.label, err);
      }
      throw err;
    }
    if (res.ok) {
      // 服务端忽略了 stream、直接回 JSON 的情况照旧按一次性响应处理（对外部服务的容错）
      if (useStream && (res.headers.get('content-type') || '').includes('text/event-stream')) {
        const renew = streamTimer(guard, modelFirstByteMs(params.timeouts), modelIdleMs(params.timeouts));
        data = await readChatCompletionStream(res, (_received, hasData) => {
          if (hasData && !firstChunk) {
            recordStage('model.first_chunk', sentAt, 'ok', { attempt: requestNumber });
            firstChunk = true;
          }
          renew(hasData);
        }, params.progress);
      } else {
        // 一次性响应：正文也要在看门狗的时限内读完，否则服务端发了响应头就卡住时会一直等（#474）
        data = (await res.json()) as ChatCompletionData;
      }
      recordStage('model.response', sentAt, 'ok', { attempt: requestNumber, status: res.status });
      break;
    }

    recordStage('model.response', sentAt, 'error', { attempt: requestNumber, status: res.status });
    errText = await res.text().catch(() => '');
    // 个别兼容服务不认 stream / stream_options：关掉流式原地重试一次，不占 429 的重试次数
    if (useStream && (res.status === 400 || res.status === 422) && /stream/i.test(errText)) {
      useStream = false;
      delete body.stream;
      delete body.stream_options;
      attempt--;
      continue;
    }
    if (res.status === 429) {
      const waitMs = rateLimitWaitMs(res.headers.get('retry-after'), errText, attempt);
      const maxRetries = params.rateLimitMaxRetries ?? MAX_RATE_LIMIT_RETRIES;
      const maxWait = params.rateLimitMaxWaitMs ?? MAX_RATE_LIMIT_WAIT_MS;
      if (attempt < maxRetries && waitMs !== undefined && waitMs <= maxWait) {
        await abortableSleep(waitMs + 100, signal); // 多等 100ms，避免恰好卡在窗口边界
        continue;
      }
    }
    break;
  }
  } catch (err) {
    // 看门狗触发的中止：转成带固定文案的网关错误；用户取消与任务总超时保持原样向上抛
    if (guard.tripped) {
      recordStage('model.response', sentAt, 'timeout', { attempt: requestNumber, code: guard.tripped.phase === 'first_byte' ? 'FIRST_BYTE' : 'IDLE', timeoutMs: guard.tripped.waitedMs });
      throw new GatewayHttpError(`${meta.label}：${guard.tripped.message}`, { status: 504, code: 'model_idle_timeout' });
    }
    const { outcome, code } = errorOutcome(signal?.aborted ? signal.reason : err);
    recordStage('model.response', sentAt, outcome, { attempt: requestNumber, code });
    throw err;
  } finally {
    guard.clear();
  }

  if (!res.ok) {
    console.warn(
      `[gateway] ${endpoint.provider}/${endpoint.modelId} HTTP ${res.status}: ${redactSecrets(errText, apiKey).slice(0, 180)}`
    );
    const retryAfterMs =
      res.status === 429 ? parseRetryAfterMs(res.headers.get('retry-after'), errText) : undefined;
    const code = extractErrorCode(errText);
    // 错误正文不转发给用户（宪章第 4 条），只用来归类；建议等待时间由我们自己算出
    const hint = retryAfterMs !== undefined ? ` [建议 ${(retryAfterMs / 1000).toFixed(1)}s 后重试]` : '';
    throw new GatewayHttpError(
      `${meta.label} 返回错误（${res.status}）：${upstreamHint(res.status, errText)}${hint}`,
      { status: res.status, retryAfterMs, code, rejectedTool: rejectedToolName(errText, enabledTools) }
    );
  }

  const finalData = data as ChatCompletionData; // res.ok 时上面一定已读完正文

  const msg = finalData.choices?.[0]?.message;
  const toolCalls: UnifiedToolCall[] = [];
  if (msg?.tool_calls && Array.isArray(msg.tool_calls)) {
    msg.tool_calls.forEach((tc, idx) => {
      let parsedArgs: Record<string, unknown> = {};
      let argsError: string | undefined;
      try {
        parsedArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
      } catch {
        parsedArgs = {};
        // 不再静默当成"没给参数"：被截断时明确说出来，让生成文件类工具报错而不是产出空文件
        argsError = finalData.choices?.[0]?.finish_reason === 'length'
          ? '工具参数不是完整的 JSON：模型输出被长度上限截断了。请缩短内容（例如精简页面或分几次生成）后重新调用。'
          : '工具参数不是合法的 JSON。请检查引号与转义后重新调用。';
      }
      toolCalls.push({
        id: tc.id || `oai_call_${Date.now()}_${idx}`,
        name: tc.function?.name || 'run_sql',
        args: parsedArgs,
        ...(argsError ? { argsError } : {}),
      });
    });
  }

  const usage: TokenUsage | undefined = finalData.usage
    ? gatewayUsage(finalData.usage)
    : undefined;

  // 只为需要回传的服务商采集推理内容；其余服务商（含本地 Qwen）即使返回了也丢弃
  const reasoning: ModelReasoning | undefined =
    endpoint.provider in REASONING_PASSBACK_PROVIDERS && msg?.reasoning_content
      ? { provider: endpoint.provider, text: msg.reasoning_content }
      : undefined;

  return {
    text: stripThinkBlocks(msg?.content || '', endpoint.provider),
    toolCalls,
    reasoning,
    usage,
    finishReason: finalData.choices?.[0]?.finish_reason || undefined,
    reasoningTokens: finalData.usage?.completion_tokens_details?.reasoning_tokens,
  };
}

/**
 * 把连接层故障写成能定位的提示。只带错误码，不带地址、端口和原始报错；
 * 保留 "fetch failed" 字样，方便按原文检索日志。
 */
export function connectionError(label: string, err: unknown): Error {
  const code = (err as { cause?: { code?: string } })?.cause?.code;
  const hint: Record<string, string> = {
    ECONNREFUSED: '目标地址没有服务在监听',
    ENOTFOUND: '域名解析失败',
    ECONNRESET: '连接被对方重置',
    ETIMEDOUT: '连接超时',
    UND_ERR_CONNECT_TIMEOUT: '连接超时',
  };
  const reason = code ? `${code}${hint[code] ? `，${hint[code]}` : ''}` : '原因未知';
  return new Error(`${label}：连不上模型服务（fetch failed：${reason}）。请确认服务已启动，并检查该模型的 Base URL。`, { cause: err });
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
