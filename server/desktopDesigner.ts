/**
 * 制造运营工作桌面 · G-UI 设计与重设计引擎（`server/desktopDesigner.ts`）。
 *
 * 设计时读取：
 *  - 真实 World 能力卡片（通过 WorldRegistry，不含后端地址与密钥）
 *  - 用户的 Memory / Soul / Taste（尤其 html_ui & charts 维度品味规则）
 *  - L1 制造知识库（已确认术语词典 Glossary + 当前挂载文档上下文）
 */
import type {
  DesktopCategory,
  DesktopManifest,
  DesktopOperationBinding,
  DesktopOperationMode,
  DesktopWorldOption,
  OperationsDesktop,
} from '../src/shared/desktopTypes.ts';
import type { ChatTraceItem, ModelEndpointConfig, TokenUsage } from '../src/shared/types.ts';
import { buildCognitivePromptBlocks } from './cognition.ts';
import { getDocumentContexts } from './docParser.ts';
import { invokeGatewayModel } from './gateway.ts';
import { getEffectiveEntries } from './meeting/glossary.ts';
import type { WorldRegistry } from './world/registry.ts';

/** 提取前端与设计器可见的 World 能力摘要（绝不返回任何连接命令/URL/密钥） */
export async function listDesktopWorldOptions(reg: WorldRegistry): Promise<DesktopWorldOption[]> {
  const overviews = await reg.overview();
  return overviews.map((w) => {
    if (w.status !== 'ok' || !w.caps) {
      return {
        worldId: w.worldId,
        label: w.label,
        unavailable: true,
        reason: w.reason || (w.status === 'unavailable' ? '世界服务当前不可用' : '业务域冲突'),
        operations: [],
      };
    }
    const src = w.caps.card?.source;
    const sourceText = src ? (src.instance ? `${src.label}（${src.instance}）` : src.label) : undefined;
    return {
      worldId: w.worldId,
      label: w.label,
      accessMode: w.caps.accessMode,
      domain: w.caps.card?.domain.label,
      source: sourceText,
      operations: w.operations.map((o) => ({
        id: o.id,
        label: o.label,
        capability: o.capability,
        kind: o.kind,
        objectType: o.objectType,
        mode: o.mode,
        status: o.status,
        disabledByPolicy: o.disabledByPolicy,
        parameters: o.parameters?.map((p) => ({
          name: p.name,
          type: p.type,
          required: p.required,
          description: p.description,
          fromOperation: p.from?.operation,
          fromField: p.from?.field,
        })),
        fields: o.fields?.slice(0, 12).map((f) => ({
          name: f.name,
          type: f.type,
          unit: f.unit,
          meaning: f.meaning,
        })),
      })),
    };
  });
}

function normalizeMode(rawMode: unknown, cardKind?: string, cardObsMode?: string): DesktopOperationMode {
  if (cardKind === 'write' || rawMode === 'write') return 'write';
  if (cardKind === 'query' || rawMode === 'query') return 'query';
  if (cardKind === 'subscribe' || rawMode === 'subscribe') return 'subscribe';
  if (cardKind === 'observe') return cardObsMode === 'get' ? 'observe_get' : 'observe_list';
  if (rawMode === 'observe_get' || rawMode === 'observe_list') return rawMode;
  return 'query';
}

/**
 * 校验并规范化模型输出的 Manifest，强制由服务端 WorldCard 判定 read / write 属性，
 * 防止模型把真实写操作误标或伪装为只读操作。
 */
export async function verifyAndNormalizeManifest(
  raw: unknown,
  reg: WorldRegistry,
): Promise<{ manifest: DesktopManifest; warnings: string[] }> {
  const warnings: string[] = [];
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawOps = Array.isArray(obj.operations) ? obj.operations : [];
  const rawIntents = Array.isArray(obj.intents) ? obj.intents : [];
  const rawAccepts = Array.isArray(obj.acceptsParams) ? obj.acceptsParams : [];
  const rawWorlds = Array.isArray(obj.worldIds) ? obj.worldIds : [];

  const ops: DesktopOperationBinding[] = [];
  const worldIdSet = new Set<string>(rawWorlds.filter((x): x is string => typeof x === 'string' && x.length > 0));

  for (let i = 0; i < rawOps.length; i++) {
    const item = rawOps[i] as Record<string, unknown>;
    if (!item || typeof item !== 'object') continue;
    const worldId = typeof item.worldId === 'string' ? item.worldId.trim() : '';
    const operationId = typeof item.operationId === 'string' ? item.operationId.trim() : '';
    if (!worldId || !operationId) continue;
    worldIdSet.add(worldId);

    let cardOp: { label: string; kind: string; mode?: string; objectType?: string } | undefined;
    try {
      const { operations } = await reg.visibleOperations(worldId);
      const found = operations.find(
        (o) =>
          o.id === operationId ||
          (o.kind === 'observe' && o.objectType && `${o.objectType}:${o.mode ?? 'list'}` === operationId),
      );
      if (found) {
        cardOp = { label: found.label, kind: found.kind, mode: found.mode, objectType: found.objectType };
      } else {
        warnings.push(`操作「${operationId}」未在世界「${worldId}」当前可见卡片中找到`);
      }
    } catch {
      warnings.push(`世界「${worldId}」当前不可用，已保留绑定声明等待连接恢复`);
    }

    const mode = normalizeMode(item.mode, cardOp?.kind, cardOp?.mode);
    const access: 'read' | 'write' = mode === 'write' ? 'write' : 'read';
    ops.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : operationId,
      worldId,
      operationId,
      label: cardOp?.label || (typeof item.label === 'string' && item.label.trim() ? item.label.trim() : operationId),
      mode,
      objectType: cardOp?.objectType || (typeof item.objectType === 'string' ? item.objectType : undefined),
      access,
    });
  }

  const manifest: DesktopManifest = {
    worldIds: [...worldIdSet],
    operations: ops,
    intents: rawIntents.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())).map((x) => x.trim()),
    acceptsParams: rawAccepts
      .filter((x): x is string => typeof x === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(x.trim()))
      .map((x) => x.trim()),
    ...(typeof obj.linkedDagId === 'string' && obj.linkedDagId.trim() ? { linkedDagId: obj.linkedDagId.trim() } : {}),
    ...(typeof obj.linkedSkillId === 'string' && obj.linkedSkillId.trim() ? { linkedSkillId: obj.linkedSkillId.trim() } : {}),
    ...(typeof obj.refreshIntervalSec === 'number' && Number.isFinite(obj.refreshIntervalSec)
      ? { refreshIntervalSec: Math.max(0, Math.min(3600, Math.trunc(obj.refreshIntervalSec))) }
      : {}),
  };

  return { manifest, warnings };
}

function extractJsonObject(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate) as Record<string, unknown>;
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
    }
    throw new Error('模型未返回有效 JSON 格式的工作桌面结构');
  }
}

export interface DesignDesktopParams {
  prompt: string;
  name?: string;
  category?: DesktopCategory;
  endpoint: ModelEndpointConfig;
  worldIds?: string[];
  docIds?: string[];
  existingDesktop?: OperationsDesktop | null;
  baseVersion?: {
    name: string;
    description?: string;
    html: string;
    manifest: DesktopManifest;
  } | null;
  signal?: AbortSignal;
  reg: WorldRegistry;
  onProgress?: (item: ChatTraceItem) => void;
  invokeModel?: typeof invokeGatewayModel;
}

export async function designDesktopWithLLM(params: DesignDesktopParams): Promise<{
  name: string;
  description: string;
  category: DesktopCategory;
  summary: string;
  html: string;
  manifest: DesktopManifest;
  warnings: string[];
  usage?: TokenUsage;
}> {
  const emit = (item: ChatTraceItem) => {
    try {
      params.onProgress?.(item);
    } catch {
      // Ignore listener errors
    }
  };

  const tWorlds = Date.now();
  emit({
    id: 'desktop_step_worlds',
    kind: 'world',
    label: '正在读取外部世界能力卡片与可用操作…',
    status: 'running',
    startedAt: tWorlds,
  });
  const allWorlds = await listDesktopWorldOptions(params.reg);
  const selectedWorlds =
    params.worldIds && params.worldIds.length > 0
      ? allWorlds.filter((w) => params.worldIds!.includes(w.worldId))
      : allWorlds;
  const availableWorlds = selectedWorlds.filter((w) => !w.unavailable);
  const totalWorldOps = availableWorlds.reduce((acc, w) => acc + w.operations.length, 0);
  emit({
    id: 'desktop_step_worlds',
    kind: 'world',
    label: '已加载外部世界能力卡片',
    status: 'done',
    ok: true,
    durationMs: Date.now() - tWorlds,
    detail:
      availableWorlds.length > 0
        ? `已匹配 ${availableWorlds.length} 个可用世界（共 ${totalWorldOps} 项绑定操作）`
        : '未连接外部世界，将生成带示例数据标识的交互原型',
  });

  const tContext = Date.now();
  emit({
    id: 'desktop_step_context',
    kind: 'memory',
    label: '正在装配认知宪章、L1 术语词典与参考文档…',
    status: 'running',
    startedAt: tContext,
  });
  const cognition = buildCognitivePromptBlocks({ queryText: params.prompt });
  const glossaryEntries = getEffectiveEntries().filter((e) => e.status === 'confirmed').slice(0, 30);
  const docs = params.docIds && params.docIds.length > 0 ? getDocumentContexts(params.docIds) : [];

  const worldContextText =
    selectedWorlds.length > 0
      ? JSON.stringify(selectedWorlds, null, 2)
      : '【当前未连接任何外部 World 服务】请诚实生成明确标示「演示示例数据（未连接真实系统）」的交互原型，manifest.operations 保持为空数组，不得伪造接口已连线。';

  const glossaryText =
    glossaryEntries.length > 0
      ? glossaryEntries
          .map(
            (e) =>
              `- ${e.term}（${e.kind}${e.aliases.length > 0 ? `，别名：${e.aliases.join('/')}` : ''}）${e.note ? `：${e.note}` : ''}`,
          )
          .join('\n')
      : '（暂无已确认制造术语词典条目）';

  const docsText =
    docs.length > 0
      ? docs.map((d) => `### ${d.fileName}\n${d.fullText.slice(0, 3000)}`).join('\n\n')
      : '（无附加 SOP/参考文档）';

  const currentVersion =
    params.baseVersion ??
    (params.existingDesktop
      ? (() => {
          const v =
            params.existingDesktop.versions.find((item) => item.id === params.existingDesktop?.activeVersionId) ?? null;
          return v
            ? {
                name: params.existingDesktop.name,
                description: params.existingDesktop.description,
                html: v.html,
                manifest: v.manifest,
              }
            : null;
        })()
      : null);

  emit({
    id: 'desktop_step_context',
    kind: 'memory',
    label: '已装配业务知识与设计基准',
    status: 'done',
    ok: true,
    durationMs: Date.now() - tContext,
    detail: [
      `已确认术语 ${glossaryEntries.length} 条`,
      `参考文档 ${docs.length} 份`,
      currentVersion ? `基准：${currentVersion.name}` : '全新设计',
    ].join(' · '),
  });

  const systemInstruction = `你是 AgentPod 制造运营工作桌面的 G-UI 架构设计师。
你的任务是根据用户需求，生成一个**自包含的、生产级浅色高对比单文件 HTML5 交互桌面**与对应的 **Manifest 能力清单**。

${cognition.stableHeader}
${cognition.dynamicMemoryBlock ? `\n${cognition.dynamicMemoryBlock}` : ''}

## 宿主机受控桥接 SDK（运行在 sandbox="allow-scripts" iframe 中，已自动注入 window.AgentPodDesktop）
1. \`await window.AgentPodDesktop.invoke(bindingId, params)\`：
   - 直接调用下方真实 World 卡片里声明的操作（不经过 LLM），返回 \`{ ok, dryRun, payloadPreview, as_of, source, maturity, data, objects, events, error }\`。
   - 若 \`res.as_of\` 存在，务必在页面显眼位置展示“数据观测时间 (as_of)”和“数据来源 (source)”；若 \`res.maturity !== 'verified'\` 标注未验证提示。
   - 若提交写操作处于开发态预览（\`res.dryRun === true\`），在界面内清晰展示 \`res.payloadPreview\` 供人工核对字段映射。
   - 宿主对读调用有服务端频率限制：相同调用（同一操作、同一参数）至少间隔 5 秒，且每个操作每分钟总调用数有上限。**不要写小于 5 秒的定时轮询**；需要自动刷新时用 \`setInterval\` 不小于 30 秒，或监听 \`onEvent\` 的 \`refresh\` 事件。若返回 \`code === 'RATE_LIMITED'\`，按 \`res.retry_after_sec\` 秒后再试，不要立刻重试。
2. \`await window.AgentPodDesktop.navigate({ targetDesktopId?, intent?, params })\`：
   - 必须在用户手动点击行/按钮时调用，用于带标量参数跳转到其他桌面 Tab（如 \`{ intent: 'work_order_report', params: { work_order_no } }\`）。
3. \`window.AgentPodDesktop.getInitialParams()\` 与 \`window.AgentPodDesktop.onEvent((ev) => ...)\`：
   - 页面初始化读取联动传入参数；监听 \`ev.type === 'params_changed'\` 局部刷新/预填表单，监听 \`ev.type === 'refresh'\` 重新拉取数据。
4. \`window.AgentPodDesktop.reportStatus({ asOf, source })\`：向宿主工具栏上报最新观测时间。

## 严格约束
- 禁止使用任何外部 CDN（不要引 cdn.tailwindcss.com / unpkg / chart.js CDN），所有 CSS 与 JS/SVG 必须内联在 HTML 中。
- 禁止使用 dead buttons 或 TODO 占位，所有筛选、刷新、点击联动按钮必须绑定真实事件处理。
- 只能绑定下方「可用 World 能力卡片」里真实存在的 worldId 与 operationId，绝不编造不存在的操作或字段名！
- 返回严格 JSON 对象（不要额外解释）：
{
  "name": "简短中文桌面名称",
  "description": "一句话说明用途",
  "category": "oee|lean|quality|six_sigma|mes_form|custom",
  "summary": "本次设计或修改的核心变化摘要",
  "manifest": {
    "worldIds": ["..."],
    "operations": [
      { "id": "绑定别名", "worldId": "...", "operationId": "...", "label": "操作中文名", "mode": "observe_list|observe_get|query|subscribe|write", "objectType": "可选", "access": "read|write" }
    ],
    "intents": ["例如 oee_overview 或 work_order_report"],
    "acceptsParams": ["例如 work_order_no"]
  },
  "html": "<!DOCTYPE html>..."
}`;

  const userPrompt = [
    `## 可用 World 能力卡片\n${worldContextText}`,
    `## L1 制造术语词典（已确认）\n${glossaryText}`,
    `## 参考 SOP / 文档上下文\n${docsText}`,
    currentVersion
      ? `## 当前待修改/重设计的基准桌面\n名称：${currentVersion.name}\n当前 Manifest：\n${JSON.stringify(currentVersion.manifest, null, 2)}\n当前 HTML（节选前 12000 字）：\n${currentVersion.html.slice(0, 12000)}`
      : '',
    `## 用户设计需求\n${params.prompt}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const tModel = Date.now();
  emit({
    id: 'desktop_step_model',
    kind: 'model',
    label: `正在调用 ${params.endpoint.modelId} 生成桌面布局与交互逻辑…`,
    status: 'running',
    startedAt: tModel,
    modelId: params.endpoint.modelId,
  });

  const callModel = params.invokeModel ?? invokeGatewayModel;
  let resp: Awaited<ReturnType<typeof invokeGatewayModel>>;
  try {
    resp = await callModel({
      endpoint: params.endpoint,
      tier: 'escalation',
      systemInstruction,
      messages: [{ role: 'user', text: userPrompt }],
      allowTools: false,
      jsonMode: true,
      maxOutputTokens: 16384,
      signal: params.signal,
    });
  } catch (err) {
    emit({
      id: 'desktop_step_model',
      kind: 'model',
      label: `模型生成失败（${params.endpoint.modelId}）`,
      status: 'error',
      ok: false,
      durationMs: Date.now() - tModel,
      detail: err instanceof Error ? err.message : '模型调用失败',
    });
    throw err;
  }

  emit({
    id: 'desktop_step_model',
    kind: 'model',
    label: `已完成桌面原型代码生成（${params.endpoint.modelId}）`,
    status: 'done',
    ok: true,
    durationMs: Date.now() - tModel,
    tokens: resp.usage?.totalTokens,
    modelId: params.endpoint.modelId,
  });

  const tManifest = Date.now();
  emit({
    id: 'desktop_step_manifest',
    kind: 'artifact',
    label: '正在解析 HTML 结构并校验 Manifest 权限白名单…',
    status: 'running',
    startedAt: tManifest,
  });

  const parsed = extractJsonObject(resp.text || '');
  const html = typeof parsed.html === 'string' ? parsed.html.trim() : '';
  if (!html || (!/<html/i.test(html) && !/<body/i.test(html) && !/<div/i.test(html))) {
    emit({
      id: 'desktop_step_manifest',
      kind: 'artifact',
      label: 'HTML 结构校验未通过',
      status: 'error',
      ok: false,
      durationMs: Date.now() - tManifest,
      detail: '模型未生成有效的 HTML5 桌面代码',
    });
    throw new Error('模型未生成有效的 HTML5 桌面代码');
  }

  const validCategories: DesktopCategory[] = ['lean', 'quality', 'oee', 'six_sigma', 'mes_form', 'custom'];
  const rawCat = typeof parsed.category === 'string' ? parsed.category : params.category;
  const category: DesktopCategory = validCategories.includes(rawCat as DesktopCategory)
    ? (rawCat as DesktopCategory)
    : params.category || 'custom';

  const { manifest, warnings } = await verifyAndNormalizeManifest(parsed.manifest, params.reg);
  emit({
    id: 'desktop_step_manifest',
    kind: 'artifact',
    label: '已完成 HTML 与 Manifest 权限规整',
    status: 'done',
    ok: true,
    durationMs: Date.now() - tManifest,
    detail: `绑定 ${manifest.worldIds.length} 个世界 · ${manifest.operations.length} 项操作${warnings.length > 0 ? ` · ${warnings.length} 条校验提醒` : ''}`,
  });

  return {
    name:
      (typeof params.name === 'string' && params.name.trim()) ||
      (typeof parsed.name === 'string' && parsed.name.trim()) ||
      params.existingDesktop?.name ||
      '运营工作桌面',
    description:
      (typeof parsed.description === 'string' && parsed.description.trim()) ||
      params.existingDesktop?.description ||
      params.prompt.slice(0, 80),
    category,
    summary:
      (typeof parsed.summary === 'string' && parsed.summary.trim()) ||
      (currentVersion ? `迭代调整：${params.prompt.slice(0, 48)}` : 'G-UI 初始生成'),
    html,
    manifest,
    warnings,
    usage: resp.usage,
  };
}
