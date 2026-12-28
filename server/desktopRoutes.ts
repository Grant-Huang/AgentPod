import { arrange, compositionSpecs } from '../src/shared/componentLayout.ts';
import { SuggestionInputError } from './desktopSuggestions.ts';
import { getDesktopInvokeThrottle } from './desktopThrottle.ts';
import { bindingReader, BindingError, openBinding } from './componentBinding.ts';
import { getEnabledTasteRules } from './cognition.ts';
import { componentDraftRouter, businessTiles, readBusinessTiles } from './componentDraft.ts';
import { desktopTelemetry, traceStage } from './observability.ts';
/**
 * 制造运营工作桌面 Express 路由（挂载在 /api/desktops，位于 auth.guard 之后）。
 */
import { createHash } from 'node:crypto';
import express from 'express';
import {
  computeManifestDiff,
  type DesktopCategory,
  type DesktopDesignStreamEvent,
  type DesktopInvokeRequest,
  type DesktopInvokeResult,
  type DesktopOperationBinding,
  type DesktopSolidifyPreviousBehavior,
} from '../src/shared/desktopTypes.ts';
import { DEFAULT_GATEWAY_SETTINGS, type TokenUsage } from '../src/shared/types.ts';
import {
  type DesignTurnMessage,
  SpecNotReadyError,
  assertSpecReady,
  normalizeSpec,
  designDesktopWithLLM,
  listDesktopWorldOptions,
  logDesktopDesignFailure,
  listDesignSuggestions,
  runDesignTurn,
  runSuggestionTurn, proposeDesignSuggestions,
  verifyAndNormalizeManifest,
  type PreviewAttempt,
} from './desktopDesigner.ts';
import {
  DesktopStore,
  DesktopStoreError,
  getDefaultWorldRegistry,
  getDesktopStore,
  invokeDesktopOperation,
  invokeManifestOperation,
  toDesktopSummary,
  withAffectedWorlds,
} from './desktops.ts';
import { applyConfirmedSpec, matchesDesktopScope } from './desktopDataCheck.ts';
import { normalizeBlocks } from '../src/shared/desktopBlocks.ts';
import {
  buildAlignmentFromSpecReadiness,
  buildTasteSnapshot,
  checkBlueprintTaste,
  validateBlueprint,
  type DesktopDesignBlueprint,
} from '../src/shared/desktopBlueprint.ts';
import type { VerifiedComponentSeed } from '../src/shared/desktopEligibility.ts';
import {
  deriveDesktopManifestFromLayout,
  deriveLayoutManifestFromBlueprint,
  validateLayoutManifest,
  type DesktopLayoutManifest,
  type LayoutRefreshTier,
} from '../src/shared/desktopLayoutManifest.ts';
import type { DesktopDesignSpec, SpecReadiness } from '../src/shared/desktopSpec.ts';
import { assertCandidateMatchesBlocks, checkPreviewEvidence, issuePreviewEvidence, PreviewEvidenceError } from './desktopEvidence.ts';
import { SSE_HEARTBEAT_MS } from '../src/shared/taskRecovery.ts';
import type { WorldRegistry } from './world/registry.ts';

function sanitizeSeedArgs(raw: unknown): Record<string, string | number | boolean | string[]> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string | number | boolean | string[]> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (Array.isArray(v) && v.every((x) => typeof x === 'string')) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeIncomingSeeds(raw: unknown): VerifiedComponentSeed[] {
  if (!Array.isArray(raw)) return [];
  const validKinds = new Set(['metric_grid', 'chart', 'table', 'insight', 'scenario']);
  return raw.slice(0, 12).flatMap((entry): VerifiedComponentSeed[] => {
    if (!entry || typeof entry !== 'object') return [];
    const o = entry as Record<string, unknown>;
    const kind = typeof o.componentKind === 'string' && validKinds.has(o.componentKind)
      ? (o.componentKind as VerifiedComponentSeed['componentKind'])
      : 'chart';
    const refRaw = o.sourceRef && typeof o.sourceRef === 'object' ? (o.sourceRef as Record<string, unknown>) : null;
    const sourceRef =
      refRaw && typeof refRaw.worldId === 'string' && typeof refRaw.operationId === 'string'
        ? {
            worldId: refRaw.worldId.slice(0, 120),
            operationId: refRaw.operationId.slice(0, 160),
            arguments: sanitizeSeedArgs(refRaw.arguments),
            fields: Array.isArray(refRaw.fields) ? refRaw.fields.filter((f): f is string => typeof f === 'string').slice(0, 32) : [],
            unit: typeof refRaw.unit === 'string' ? refRaw.unit.slice(0, 32) : undefined,
          }
        : undefined;
    const metaRaw = o.metadataOnly && typeof o.metadataOnly === 'object' ? (o.metadataOnly as Record<string, unknown>) : null;
    const metadataOnly = metaRaw
      ? {
          sourceLabel: typeof metaRaw.sourceLabel === 'string' ? metaRaw.sourceLabel.slice(0, 80) : undefined,
          unit: typeof metaRaw.unit === 'string' ? metaRaw.unit.slice(0, 32) : undefined,
          windowLabel: typeof metaRaw.windowLabel === 'string' ? metaRaw.windowLabel.slice(0, 80) : undefined,
          grainLabel: typeof metaRaw.grainLabel === 'string' ? metaRaw.grainLabel.slice(0, 80) : undefined,
        }
      : undefined;
    return [{
      sourceSessionId: typeof o.sourceSessionId === 'string' ? o.sourceSessionId.slice(0, 120) : '',
      sourceMessageId: typeof o.sourceMessageId === 'string' ? o.sourceMessageId.slice(0, 120) : '',
      suggestedTitle: typeof o.suggestedTitle === 'string' ? o.suggestedTitle.slice(0, 120) : '未命名指标',
      componentKind: kind,
      ...(sourceRef ? { sourceRef } : {}),
      ...(metadataOnly ? { metadataOnly } : {}),
    }];
  });
}

function attachReadinessBlueprintMeta<T extends { spec: DesktopDesignSpec; readiness: SpecReadiness }>(
  turn: T,
  skippedTasteIds?: unknown,
): T {
  const skipped = Array.isArray(skippedTasteIds) ? skippedTasteIds.filter((id): id is string => typeof id === 'string') : [];
  const alignment = buildAlignmentFromSpecReadiness({
    goal: turn.spec.goal,
    sections: turn.spec.sections,
    metrics: turn.spec.metrics,
    bindings: turn.spec.bindings,
    blocks: turn.spec.blocks,
    dataGaps: turn.spec.dataGaps,
    checks: turn.readiness.checks,
    blockResults: turn.readiness.blocks,
  });
  const tasteSnapshot = buildTasteSnapshot(getEnabledTasteRules(), skipped);
  return {
    ...turn,
    readiness: {
      ...turn.readiness,
      alignment,
      tasteSnapshot,
    },
  };
}

function extractSeedFields(component: unknown): string[] {
  if (!component || typeof component !== 'object') return [];
  const c = component as Record<string, unknown>;
  const keys = new Set<string>();
  if (Array.isArray(c.columns)) {
    for (const col of c.columns) {
      if (col && typeof col === 'object' && typeof (col as { key?: unknown }).key === 'string') {
        keys.add((col as { key: string }).key);
      }
    }
  }
  if (typeof c.xKey === 'string') keys.add(c.xKey);
  if (typeof c.yKey === 'string') keys.add(c.yKey);
  if (Array.isArray(c.yKeys)) {
    for (const k of c.yKeys) if (typeof k === 'string') keys.add(k);
  }
  if (c.chart && typeof c.chart === 'object') {
    const ch = c.chart as Record<string, unknown>;
    for (const field of ['xKey', 'yKey', 'categoryKey', 'valueKey']) {
      if (typeof ch[field] === 'string') keys.add(ch[field] as string);
    }
  }
  return [...keys].slice(0, 24);
}

export interface DesktopRouterDeps {
  store?: DesktopStore;
  registry?: WorldRegistry;
  /** 生成流的心跳间隔（毫秒），默认与聊天流相同；测试用短间隔 */
  heartbeatMs?: number;
}

/** 桥接调用的统一响应：被频率限制（429）时同时带上标准 Retry-After 头。 */
function sendInvokeResult(res: express.Response, status: number, body: DesktopInvokeResult): void {
  res.locals.traceCode = body.code;
  res.locals.traceTimedOut = body.code === 'WORLD_UNAVAILABLE' && /毫秒没有回应/.test(body.error || '');
  if (status === 429 && typeof body.retry_after_sec === 'number') {
    res.setHeader('Retry-After', String(body.retry_after_sec));
  }
  res.status(status).json(body);
}

export function desktopRouter(deps: DesktopRouterDeps = {}): express.Router {
  const r = express.Router();
  r.use(express.json({ limit: '4mb' }));

  r.post('/telemetry', desktopTelemetry);

  const store = () => deps.store ?? getDesktopStore();
  const reg = () => deps.registry ?? getDefaultWorldRegistry();
  async function validateComposition(
    target: unknown,
    base: unknown,
    manifest: import('../src/shared/desktopTypes.ts').DesktopManifest,
    previewHtml: string,
    fresh = false
  ) {
    if (typeof target !== 'string' || !target) return;
    const desk = store().get(target);
    const composition = desk?.versions.find((v) => v.id === base && v.id === desk.activeVersionId)?.composition;
    if (!composition || desk?.archived) return;
    if (composition.split) {
      const active = desk!.versions.find((v) => v.id === base)!;
      const before = businessTiles(active);
      const after = businessTiles({ ...active, manifest, html: previewHtml });
      if (
        !after.length ||
        before.length !== after.length ||
        before.some((b) => !after.some((a) => a.id === b.id && a.detail === b.detail))
      )
        throw new BindingError('新版业务区块变化，请先在组件布局切回整页并固化');
      await readBusinessTiles({ ...active, manifest, html: previewHtml }, reg(), fresh, true);
    }
    const read = bindingReader(reg(), manifest, getDesktopInvokeThrottle(), fresh);
    for (const item of composition.items) {
      try {
        await read(item.binding!, item.snapshot!, item.rolling);
      } catch (e) {
        throw new BindingError(
          '已有组件核验失败，请检查新版读取权限或先从布局移除该组件。' +
            (e instanceof BindingError ? e.message : '')
        );
      }
    }
    // 首次为纯组件桌面设计页面时，为新页面分配网格位置。
    if (composition.componentQueries) {
      const tiles = arrange(compositionSpecs(composition.items), composition.columns, composition.tiles);
      return { ...composition, componentQueries: undefined, tiles };
    }
    return composition;
  }
  r.use('/component-draft', componentDraftRouter(store, reg, getDesktopInvokeThrottle()));

  const handleErr = (res: express.Response, e: unknown, fallback: string) => {
    if (e instanceof BindingError) return void res.status(409).json({ error: e.message });
    if (e instanceof SpecNotReadyError) {
      return void res.status(409).json({ code: 'SPEC_NOT_READY', error: e.message, readiness: e.readiness });
    }
    if (e instanceof DesktopStoreError) {
      res.locals.traceCode = e.code;
      return void res.status(e.status).json({ error: e.message, code: e.code });
    }
    const msg = e instanceof Error ? e.message : fallback;
    res.status(500).json({ error: msg || fallback });
  };

  /** 可用 World 能力清单（不含连接详情/密钥） */
  r.get('/worlds', async (_req, res) => {
    try {
      res.json({ worlds: await listDesktopWorldOptions(reg()) });
    } catch (e) {
      handleErr(res, e, '读取 World 能力列表失败');
    }
  });

  /** 当前已启用的 Taste 规范（供设计会话全局蓝图快照直接复用） */
  r.get('/taste-rules', (_req, res) => {
    try {
      res.json({ rules: getEnabledTasteRules() });
    } catch (e) {
      handleErr(res, e, '读取 Taste 规范失败');
    }
  });

  /** 无损解析会话组件的加密绑定票据，仅返回操作引用/参数/字段名（绝不带出历史数值） */
  r.post('/resolve-seed-refs', (req, res) => {
    const items = Array.isArray(req.body?.items) ? (req.body.items as unknown[]).slice(0, 12) : [];
    const seeds: VerifiedComponentSeed[] = items.flatMap((entry): VerifiedComponentSeed[] => {
      if (!entry || typeof entry !== 'object') return [];
      const o = entry as Record<string, unknown>;
      const validKinds = new Set(['metric_grid', 'chart', 'table', 'insight', 'scenario']);
      const componentKind = typeof o.componentKind === 'string' && validKinds.has(o.componentKind)
        ? (o.componentKind as VerifiedComponentSeed['componentKind'])
        : 'chart';
      const base: VerifiedComponentSeed = {
        sourceSessionId: typeof o.sourceSessionId === 'string' ? o.sourceSessionId.slice(0, 120) : '',
        sourceMessageId: typeof o.sourceMessageId === 'string' ? o.sourceMessageId.slice(0, 120) : '',
        suggestedTitle: typeof o.suggestedTitle === 'string' ? o.suggestedTitle.slice(0, 120) : '未命名指标',
        componentKind,
      };
      if (o.metadataOnly && typeof o.metadataOnly === 'object') {
        const m = o.metadataOnly as Record<string, unknown>;
        base.metadataOnly = {
          sourceLabel: typeof m.sourceLabel === 'string' ? m.sourceLabel.slice(0, 80) : undefined,
          unit: typeof m.unit === 'string' ? m.unit.slice(0, 32) : undefined,
          windowLabel: typeof m.windowLabel === 'string' ? m.windowLabel.slice(0, 80) : undefined,
          grainLabel: typeof m.grainLabel === 'string' ? m.grainLabel.slice(0, 80) : undefined,
        };
      }
      if (typeof o.binding === 'string' && o.component && typeof o.component === 'object') {
        try {
          const recipe = openBinding(o.binding, o.component as Parameters<typeof openBinding>[1]);
          base.sourceRef = {
            worldId: recipe.worldId,
            operationId: recipe.request.operation,
            arguments: sanitizeSeedArgs(recipe.request.arguments),
            fields: extractSeedFields(o.component),
            unit: base.metadataOnly?.unit,
          };
        } catch {
          // 票据失效或被篡改时仅保留口径元信息，交由设计会话重新核验
        }
      }
      return [base];
    });
    res.json({ seeds });
  });

  /** 服务端独立复核全局设计蓝图（canGenerate / 栅格约束 / Taste 反模式） */
  r.post('/blueprint/validate', (req, res) => {
    const raw = req.body?.blueprint as DesktopDesignBlueprint | undefined;
    if (!raw || typeof raw !== 'object' || !raw.goal || !raw.alignment || !raw.layout || !raw.style || !raw.typography) {
      return void res.status(400).json({ error: '缺少有效的设计蓝图 blueprint' });
    }
    try {
      const skipped = Array.isArray(raw.taste?.skippedRuleIds) ? raw.taste.skippedRuleIds : [];
      const freshTaste = buildTasteSnapshot(getEnabledTasteRules(), skipped);
      const checked: DesktopDesignBlueprint = { ...raw, taste: freshTaste };
      const structural = validateBlueprint(checked);
      const tasteCheck = checkBlueprintTaste(checked);
      res.json({
        ok: structural.ok && tasteCheck.ok,
        canGenerate: structural.ok && checked.alignment.canGenerate,
        blockers: structural.blockers,
        warnings: [...structural.warnings, ...tasteCheck.warnings],
        activeAntiPatterns: tasteCheck.activeAntiPatterns,
        tasteSnapshot: freshTaste,
      });
    } catch (e) {
      handleErr(res, e, '校验设计蓝图失败');
    }
  });

  /** 由全局设计蓝图确定性派生声明式布局清单与 DesktopManifest（零 HTML） */
  r.post('/layout-manifest/derive', async (req, res) => {
    const raw = req.body?.blueprint as DesktopDesignBlueprint | undefined;
    if (!raw || typeof raw !== 'object' || !raw.goal || !raw.alignment || !raw.layout || !raw.style || !raw.typography) {
      return void res.status(400).json({ error: '缺少有效的设计蓝图 blueprint' });
    }
    try {
      const skipped = Array.isArray(req.body?.skippedTasteIds)
        ? (req.body.skippedTasteIds as string[])
        : Array.isArray(raw.taste?.skippedRuleIds) ? raw.taste.skippedRuleIds : [];
      const freshTaste = buildTasteSnapshot(getEnabledTasteRules(), skipped);
      const blueprint: DesktopDesignBlueprint = { ...raw, taste: freshTaste };
      const structural = validateBlueprint(blueprint);
      const tasteCheck = checkBlueprintTaste(blueprint);
      const refresh = typeof req.body?.refresh === 'string' ? (req.body.refresh as LayoutRefreshTier) : '60s';
      const worlds = await listDesktopWorldOptions(reg(), { fullFields: false });
      const layoutManifest = deriveLayoutManifestFromBlueprint(blueprint, {
        title: typeof req.body?.title === 'string' ? req.body.title : undefined,
        refresh,
      });
      const validation = validateLayoutManifest(layoutManifest, worlds);
      const desktopManifest = deriveDesktopManifestFromLayout(layoutManifest, worlds);
      res.json({
        ok: structural.ok && validation.ok,
        canRender: validation.ok && layoutManifest.rows.length > 0,
        layoutManifest,
        desktopManifest,
        errors: [...structural.blockers, ...validation.errors],
        warnings: [...structural.warnings, ...tasteCheck.warnings, ...layoutManifest.warnings, ...validation.warnings],
      });
    } catch (e) {
      handleErr(res, e, '派生声明式布局清单失败');
    }
  });

  /** 独立校验声明式布局清单并返回由其推导出的 DesktopManifest */
  r.post('/layout-manifest/validate', async (req, res) => {
    const raw = req.body?.layoutManifest as DesktopLayoutManifest | undefined;
    if (!raw || typeof raw !== 'object') {
      return void res.status(400).json({ error: '缺少有效的布局清单 layoutManifest' });
    }
    try {
      const worlds = await listDesktopWorldOptions(reg(), { fullFields: false });
      const validation = validateLayoutManifest(raw, worlds);
      const derivedManifest = validation.ok ? deriveDesktopManifestFromLayout(raw, worlds) : undefined;
      res.json({
        ok: validation.ok,
        errors: validation.errors,
        warnings: validation.warnings,
        ...(derivedManifest ? { derivedManifest } : {}),
      });
    } catch (e) {
      handleErr(res, e, '校验声明式布局清单失败');
    }
  });

  /** 取回单项启用操作的完整字段；每次重新应用当前管理员策略。 */
  r.get('/worlds/:worldId/operations/:operationId', async (req, res) => {
    try {
      const worlds = await listDesktopWorldOptions(reg(), { fullFields: true });
      const world = worlds.find((w) => w.worldId === req.params.worldId);
      const operation = world?.operations.find((o) => o.id === req.params.operationId);
      if (operation?.disabledByPolicy) {
        return void res.status(403).json({ error: '该操作已被管理员关闭', code: 'ACCESS_DENIED' });
      }
      if (operation?.status !== 'enabled') {
        return void res.status(404).json({ error: '未找到可用的世界操作', code: 'NOT_FOUND' });
      }
      res.json({ operation });
    } catch (e) {
      handleErr(res, e, '读取世界操作定义失败');
    }
  });

  /** 活跃桌面列表（不含已归档）及个人历史库数量 */
  r.get('/', async (_req, res) => {
    try {
      res.json({ desktops: await withAffectedWorlds(store().list(), reg()), archivedCount: store().listArchived().length });
    } catch (e) {
      handleErr(res, e, '读取桌面列表失败');
    }
  });

  /** 个人历史桌面库列表（仅当前账号可见） */
  r.get('/archived', (_req, res) => {
    try {
      res.json({ desktops: store().listArchived() });
    } catch (e) {
      handleErr(res, e, '读取归档桌面失败');
    }
  });

  /** 设计会话：无状态生成一轮桌面原型（不直接落盘，支持客户端 Abort 中断） */
  r.post('/design-preview', async (req, res) => {
    // 生成必须带规格：规格由服务端重新规整并判定，客户端说"就绪"不算数；需求说明可缺省（以规格目标代替）
    const rawSpec: unknown = req.body?.spec;
    if (rawSpec === undefined || rawSpec === null || typeof rawSpec !== 'object') {
      return void res.status(400).json({ error: '缺少设计规格 spec：请先在对话里落实规格再生成', code: 'SPEC_REQUIRED' });
    }
    const specGoal =
      typeof (rawSpec as Record<string, unknown>).goal === 'string' ? ((rawSpec as Record<string, unknown>).goal as string).trim() : '';
    const prompt = (typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '') || specGoal;
    if (!prompt) return void res.status(400).json({ error: '请填写桌面设计需求说明' });
    try {
      await assertSpecReady(rawSpec, reg());
    } catch (e) {
      if (e instanceof BindingError) return void res.status(409).json({ error: e.message });
      if (e instanceof SpecNotReadyError) {
        return void res.status(409).json({ error: e.message, code: 'SPEC_NOT_READY', readiness: e.readiness });
      }
      return void handleErr(res, e, '规格校验失败');
    }
    const endpoint = req.body?.endpoint || DEFAULT_GATEWAY_SETTINGS.escalation;
    const docIds = Array.isArray(req.body?.docIds) ? req.body.docIds : undefined;
    const targetDesktopId = typeof req.body?.targetDesktopId === 'string' ? req.body.targetDesktopId.trim() : undefined;
    let existingDesktop;
    try {
      existingDesktop = targetDesktopId ? store().get(targetDesktopId) : null;
    } catch (e) {
      return void handleErr(res, e, '读取目标工作桌面失败');
    }

    let baseVersion: { name: string; description?: string; html: string; manifest: any } | null = null;
    if (req.body?.baseVersion && typeof req.body.baseVersion === 'object') {
      const bv = req.body.baseVersion as Record<string, unknown>;
      if (typeof bv.html === 'string' && bv.html.trim() && bv.manifest) {
        const verified = await verifyAndNormalizeManifest(bv.manifest, reg());
        baseVersion = {
          name: typeof bv.name === 'string' && bv.name.trim() ? bv.name : existingDesktop?.name || '基准桌面',
          description: typeof bv.description === 'string' ? bv.description : undefined,
          html: bv.html,
          manifest: verified.manifest,
        };
      }
    }

    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });

    const wantsStream =
      req.body?.stream === true || String(req.headers.accept || '').includes('text/event-stream');

    const sendSse = (ev: DesktopDesignStreamEvent) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(ev)}\n\n`);
      }
    };

    if (wantsStream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      // 反向代理不要攒着发，否则心跳到不了浏览器
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();
      // 模型生成整页要几分钟，期间没有事件；定期写注释帧，免得代理把空闲连接切断
      const heartbeat = setInterval(() => {
        if (!res.destroyed && !res.writableEnded) res.write(': ping\n\n');
      }, deps.heartbeatMs ?? SSE_HEARTBEAT_MS);
      // 正常结束和客户端断开都会触发 close
      res.on('close', () => clearInterval(heartbeat));
    }

    const t0 = Date.now();
    let modelUsage: TokenUsage | undefined;
    let modelCalls = 0;
    let finishReason: string | undefined;
    let attempts: PreviewAttempt[] | undefined;
    try {
      const designed = await designDesktopWithLLM({
        prompt,
        endpoint,
        docIds,
        existingDesktop,
        baseVersion,
        signal: ac.signal,
        reg: reg(),
        spec: rawSpec,
        onModelUsage: (usage, calls, reason, tries) => {
          modelUsage = usage;
          modelCalls = calls;
          finishReason = reason;
          attempts = tries;
        },
        onProgress: wantsStream ? (item) => sendSse({ type: 'trace', item }) : undefined,
        onPlan: wantsStream ? (plan) => sendSse({ type: 'plan', plan }) : undefined,
      });
      const candidate = {
        name: designed.name,
        description: designed.description,
        category: designed.category,
        summary: designed.summary,
        html: designed.html,
        manifest: designed.manifest,
        warnings: designed.warnings,
        followUps: designed.followUps,
      };
      const durationMs = Date.now() - t0;
      if (wantsStream) {
        sendSse({ type: 'done', candidate, usage: designed.usage, modelCalls: designed.modelCalls, durationMs });
        res.end();
      } else {
        res.json({ candidate, plan: designed.plan, usage: designed.usage, modelCalls: designed.modelCalls, durationMs });
      }
    } catch (e) {
      if (ac.signal.aborted) {
        if (wantsStream) {
          sendSse({ type: 'error', error: '设计生成已中止' });
          res.end();
        } else {
          res.status(499).json({ error: '设计生成已中止' });
        }
        return;
      }
      logDesktopDesignFailure('design-preview', endpoint, e, {
        usage: modelUsage, modelCalls, finishReason, attempts, durationMs: Date.now() - t0,
      });
      if (wantsStream) {
        sendSse({
          type: 'error',
          error: e instanceof Error ? e.message : 'G-UI 生成工作桌面原型失败',
          usage: modelUsage,
          modelCalls,
        });
        res.end();
      } else {
        if (modelUsage) {
          res.status(500).json({ error: e instanceof Error ? e.message : 'G-UI 生成工作桌面原型失败', usage: modelUsage, modelCalls });
        } else {
          handleErr(res, e, 'G-UI 生成工作桌面原型失败');
        }
      }
    }
  });

  /**
   * 设计会话规格阶段：一轮对话。规划、只读试查并复核字段，不生成页面。
   * 响应里的 readiness 由服务端判定，是"能否生成"的唯一依据。
   */
  /** 设计会话首屏的分析建议：每条都已按固化时的核验标准试读过（短缓存） */
  r.get('/suggestions', async (_req, res) => {
    try {
      res.json(await listDesignSuggestions(reg()));
    } catch (e) {
      handleErr(res, e, '读取分析建议失败');
    }
  });

  /** 让模型补充预设主题之外的分析：只在用户点击时调用，逐条试读后才返回 */
  r.post('/suggestions/propose', async (req, res) => {
    const endpoint = req.body?.endpoint || DEFAULT_GATEWAY_SETTINGS.escalation;
    try {
      res.json(await proposeDesignSuggestions(reg(), endpoint));
    } catch (e) {
      if (e instanceof SuggestionInputError) return void res.status(400).json({ error: e.message });
      logDesktopDesignFailure('suggest', endpoint, e);
      handleErr(res, e, 'AI 提议失败');
    }
  });

  /** 点开一条建议：返回结构与 design-turn 相同，但规格来自已核验的配方，不调用模型 */
  r.post('/suggestions/start', async (req, res) => {
    const { id, inputs, unlocks } = req.body ?? {};
    if (typeof id !== 'string') return void res.status(400).json({ error: '缺少建议编号' });
    try {
      const revision = Number.isInteger(req.body.specRevision) && req.body.specRevision >= 0 ? req.body.specRevision : 0;
      const result = await runSuggestionTurn(reg(), {
        id,
        inputs: inputs && typeof inputs === 'object' ? inputs : {},
        unlocks: Array.isArray(unlocks) ? unlocks.filter((u): u is string => typeof u === 'string') : [],
      }, revision);
      res.json(attachReadinessBlueprintMeta(result, req.body?.skippedTasteIds));
    } catch (e) {
      if (e instanceof SuggestionInputError) return void res.status(400).json({ error: e.message });
      handleErr(res, e, '打开分析建议失败');
    }
  });

  r.post('/design-turn', async (req, res) => {
    if (!Array.isArray(req.body?.messages)) return void res.status(400).json({ error: '缺少对话内容 messages' });
    const rawMessages = (req.body.messages as unknown[]).flatMap((m): DesignTurnMessage[] => {
      if (!m || typeof m !== 'object') return [];
      const o = m as Record<string, unknown>;
      const role = o.role === 'assistant' ? 'assistant' : o.role === 'user' ? 'user' : null;
      return role && typeof o.text === 'string' ? [{ role, text: o.text }] : [];
    });
    const seeds = normalizeIncomingSeeds(req.body?.componentSeeds);
    const messages = seeds.length > 0 && rawMessages.at(-1)?.role === 'user'
      ? [
          ...rawMessages.slice(0, -1),
          {
            role: 'user' as const,
            text: `${rawMessages.at(-1)!.text}\n\n[候选组件引用（不含历史数值，请对照能力卡片重新核验并试读）] ${JSON.stringify(
              seeds.map((s) => ({
                title: s.suggestedTitle,
                kind: s.componentKind,
                ...(s.sourceRef ? { sourceRef: s.sourceRef } : {}),
                ...(s.metadataOnly ? { metadataOnly: s.metadataOnly } : {}),
              })),
            )}`,
          },
        ]
      : rawMessages;
    const endpoint = req.body?.endpoint || DEFAULT_GATEWAY_SETTINGS.escalation;
    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });
    const t0 = Date.now();
    try {
      const turn = await runDesignTurn({
        messages,
        spec: req.body?.spec,
        planningFeedback: req.body?.planningFeedback,
        specRevision: typeof req.body?.specRevision === 'number' ? req.body.specRevision : 0,
        clientFeedback: req.body?.feedback ?? req.body?.readiness,
        endpoint,
        reg: reg(),
        signal: ac.signal,
      });
      res.json({ ...attachReadinessBlueprintMeta(turn, req.body?.skippedTasteIds), durationMs: Date.now() - t0 });
    } catch (e) {
      if (ac.signal.aborted) return void res.status(499).json({ error: '已中止' });
      const msg = e instanceof Error ? e.message : '';
      // 对话内容不合规（如最后一条不是用户发言）属于调用方错误
      if (msg.startsWith('规格对话需要')) return void res.status(400).json({ error: msg });
      logDesktopDesignFailure('design-turn', endpoint, e, { durationMs: Date.now() - t0 });
      handleErr(res, e, '规格对话失败');
    }
  });

  /** 设计会话原型内受控预览调用：强制服务端重校验 Manifest 并锁死 preview（写操作必走 Dry-run） */
  r.post('/preview-invoke', async (req, res) => {
    const bindingId = typeof req.body?.bindingId === 'string' ? req.body.bindingId : '';
    if (!bindingId) return void res.status(400).json({ ok: false, code: 'INVALID_ARGUMENT', error: '缺少 bindingId' });
    if (!req.body?.manifest || typeof req.body.manifest !== 'object') {
      return void res.status(400).json({ ok: false, code: 'INVALID_ARGUMENT', error: '缺少原型 Manifest' });
    }
    try {
      const { manifest } = await verifyAndNormalizeManifest(req.body.manifest, reg());
      // 规整后的 Manifest 不带区块声明；补上才能和固化后一样读完后续页，否则预览只画首页
      // 实参只用来认出“这次读取属于哪个列表区块”，不会替换或放宽本次调用的参数
      const declared = Array.isArray(req.body.manifest.blocks) ? req.body.manifest.blocks : [];
      manifest.blocks = normalizeBlocks(declared).blocks.map((b) => {
        const args = declared.find((d: { id?: unknown } | null) => d?.id === b.id)?.arguments;
        return args && typeof args === 'object' && !Array.isArray(args) ? { ...b, arguments: args } : b;
      });
      // 上游接口的已确认参数同样不在规整结果里；它只用于替下游接口取参数，接口本身仍须在白名单内，参数仍按卡片校验
      const rawOps: Array<Partial<DesktopOperationBinding> | null> = Array.isArray(req.body.manifest.operations) ? req.body.manifest.operations : [];
      for (const op of manifest.operations) {
        const args = rawOps.find((o) => o?.worldId === op.worldId && (o?.id ?? o?.operationId) === op.id)?.confirmedArguments;
        if (args && typeof args === 'object' && !Array.isArray(args)) op.confirmedArguments = args;
      }
      const { status, body } = await invokeManifestOperation(
        manifest,
        reg(),
        {
          bindingId,
          params: req.body?.params,
          mode: 'preview',
          runSessionId: typeof req.body?.runSessionId === 'string' ? req.body.runSessionId : undefined,
        },
        'design-preview',
      );
      sendInvokeResult(res, status, body);
    } catch (e) {
      handleErr(res, e, '设计原型接口预览调用失败');
    }
  });

  /**
   * 预览核验（#255）：服务端重读真实数据，逐块复核宿主前端的核验结果，通过才签发与本候选绑定的证据。
   * 固化接口必须带这份证据；签发依据是服务端自己读到的数据，不采信页面自报。
   */
  r.post('/verify-preview', async (req, res) => {
    const html = typeof req.body?.html === 'string' ? req.body.html : '';
    if (!html.trim()) return void res.status(400).json({ error: '缺少桌面 HTML 内容' });
    try {
      const readiness = await assertSpecReady(req.body?.spec, reg());
      const spec = normalizeSpec(req.body.spec, await listDesktopWorldOptions(reg()));
      const { manifest } = await verifyAndNormalizeManifest(req.body?.manifest, reg());
      if (!matchesDesktopScope(manifest, spec)) {
        return void res.status(409).json({ code: 'SCOPE_CHANGED', error: '接口范围已变，请重新核对后再核验' });
      }
      assertCandidateMatchesBlocks(html, req.body.manifest ?? {}, spec);
      applyConfirmedSpec(manifest, spec);
      await validateComposition(req.body.targetDesktopId, req.body.baseActiveVersionId, manifest, html);
      const evidence = issuePreviewEvidence({ html, spec, manifest, readiness, clientChecks: req.body?.blockChecks });
      res.json({ previewEvidence: evidence.token, expiresAt: evidence.expiresAt, blocks: readiness.blocks });
    } catch (e) {
      if (e instanceof PreviewEvidenceError) {
        return void res.status(409).json({ code: e.code, error: e.message, blockIds: e.blockIds });
      }
      handleErr(res, e, '预览核验失败');
    }
  });

  /** 将设计会话某一轮原型正式固化上线（新建桌面或替换已有目标桌面，旧桌面可选归档或删除） */
  r.post('/solidify-round', async (req, res) => {
    const html = typeof req.body?.html === 'string' ? req.body.html.trim() : '';
    if (!html) return void res.status(400).json({ error: '缺少桌面 HTML 内容' });
    const targetDesktopId = typeof req.body?.targetDesktopId === 'string' ? req.body.targetDesktopId.trim() : '';
    const prompt = typeof req.body?.prompt === 'string' && req.body.prompt.trim() ? req.body.prompt.trim() : 'G-UI 设计生成';
    const summary = typeof req.body?.summary === 'string' ? req.body.summary : '';
    const title = typeof req.body?.title === 'string' ? req.body.title : undefined;
    const star = Boolean(req.body?.star);
    const versionNumber = typeof req.body?.versionNumber === 'number' ? req.body.versionNumber : undefined;
    const previousBehavior: DesktopSolidifyPreviousBehavior =
      req.body?.previousBehavior === 'delete' ? 'delete' : 'archive';
    const validCategories: DesktopCategory[] = ['lean', 'quality', 'oee', 'six_sigma', 'mes_form', 'custom'];
    const rawCat = req.body?.category as DesktopCategory;
    const category: DesktopCategory = validCategories.includes(rawCat) ? rawCat : 'custom';

    try {
      // 固化前重读真实数据并逐块核验：数据失效（区块转空、字段消失）直接拒绝（#255）
      const readiness = await assertSpecReady(req.body?.spec, reg());
      const spec = normalizeSpec(req.body.spec, await listDesktopWorldOptions(reg()));
      const { manifest } = await verifyAndNormalizeManifest(req.body?.manifest, reg());
      if (!matchesDesktopScope(manifest, spec)) {
        return void res.status(409).json({ code: 'SCOPE_CHANGED', error: '接口范围已变，请重新核对后再固化' });
      }
      assertCandidateMatchesBlocks(html, req.body.manifest ?? {}, spec);
      applyConfirmedSpec(manifest, spec);
      checkPreviewEvidence(req.body?.previewEvidence, { html, spec, manifest, readiness });

      const composition = await validateComposition(
        targetDesktopId,
        req.body.baseActiveVersionId,
        manifest,
        html,
        true
      );
      // All asynchronous checks precede this synchronous compare-and-commit section.
      const key = req.body.activationKey;
      if (key !== undefined && (typeof key !== 'string' || !key.trim() || key.length > 128)) {
        return void res.status(400).json({ error: '启用编号无效' });
      }
      const base = req.body.baseActiveVersionId;
      const activation = key ? {
        key,
        fingerprint: createHash('sha256').update(JSON.stringify([
          targetDesktopId, base, html, req.body.manifest, spec, prompt, summary, versionNumber,
          previousBehavior, title, star, category, req.body.name, req.body.description,
        ])).digest('hex'),
      } : undefined;
      const prior = activation && store().findActivation(activation.key);
      if (prior && activation) {
        const version = prior.versions.find(v => v.id === prior.activeVersionId);
        if (prior.archived || version?.activation?.fingerprint !== activation.fingerprint) {
          return void res.status(409).json({ code: 'ACTIVATION_CONFLICT', error: '候选已变化，请重新预览' });
        }
        return void res.json({ desktop: prior, summary: toDesktopSummary(prior), version,
          replayed: true, diff: computeManifestDiff(version.manifest, version.manifest),
          archivedCount: store().listArchived().length });
      }
      if (targetDesktopId) {
        const existing = store().get(targetDesktopId);
        if (existing && (existing.archived || existing.activeVersionId !== base)) {
          return void res.status(409).json({ code: 'STALE_BASE', error: '原桌面版本已变化，请保留草稿并重新预览' });
        }
        if (!existing) return void res.status(404).json({ error: '目标工作桌面不存在' });
        const metadata = typeof req.body?.name === 'string' && req.body.name.trim() && req.body.name.trim() !== existing.name
          ? {
            name: req.body.name.trim(),
            ...(typeof req.body?.description === 'string' ? { description: req.body.description.trim() } : {}),
            category,
          }
          : undefined;
        const { desktop, version, diff, archivedDesktop } = store().replaceActive(
          targetDesktopId,
          { activation, composition, html, manifest, summary: summary || 'G-UI 设计迭代固化', prompt, versionNumber },
          { title, star, previousBehavior, metadata },
        );
        return void res.json({
          desktop,
          summary: toDesktopSummary(desktop),
          version,
          diff,
          archivedDesktop: archivedDesktop ? toDesktopSummary(archivedDesktop) : undefined,
          archivedCount: store().listArchived().length,
        });
      }

      const name = typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim() : '运营工作桌面';
      const description =
        typeof req.body?.description === 'string' && req.body.description.trim()
          ? req.body.description.trim()
          : prompt.slice(0, 80);

      const desktop = store().createActive({
        activation,
        name,
        description,
        category,
        prompt,
        summary: summary || 'G-UI 初始生成',
        html,
        manifest,
        title,
        star,
        versionNumber,
      });
      const version = desktop.versions[0];
      // 新建桌面没有旧版本，权限 Diff 即全部新增
      const diff = computeManifestDiff(undefined, manifest);
      res.json({
        desktop,
        summary: toDesktopSummary(desktop),
        version,
        diff,
        archivedCount: store().listArchived().length,
      });
    } catch (e) {
      if (e instanceof PreviewEvidenceError) {
        return void res.status(409).json({ code: e.code, error: e.message, blockIds: e.blockIds });
      }
      handleErr(res, e, '固化设计原型失败');
    }
  });

  /** 获取单个桌面完整详情（激活版本；候选版本只存在于设计会话里） */
  r.get('/:id', async (req, res) => {
    try {
      const desktop = await traceStage('desktop.store.read', () => store().get(req.params.id));
      if (!desktop) {
        res.locals.traceCode = 'NOT_FOUND';
        return void res.status(404).json({ error: '工作桌面不存在' });
      }
      res.json({ desktop, summary: toDesktopSummary(desktop) });
    } catch (e) {
      handleErr(res, e, '读取工作桌面失败');
    }
  });

  /** 归档桌面至个人历史桌面库 */
  r.post('/:id/archive', (req, res) => {
    try {
      const desktop = store().archiveDesktop(req.params.id, 'manual');
      res.json({
        desktop,
        summary: toDesktopSummary(desktop),
        archivedCount: store().listArchived().length,
      });
    } catch (e) {
      handleErr(res, e, '归档桌面失败');
    }
  });

  /** 从个人历史桌面库捞回恢复桌面 */
  r.post('/:id/restore', (req, res) => {
    try {
      const desktop = store().restoreDesktop(req.params.id);
      res.json({
        desktop,
        summary: toDesktopSummary(desktop),
        archivedCount: store().listArchived().length,
      });
    } catch (e) {
      handleErr(res, e, '恢复桌面失败');
    }
  });

  /** 更新桌面基本信息（名称、置顶、分类） */
  r.patch('/:id', (req, res) => {
    try {
      const desktop = store().patchDesktop(req.params.id, {
        name: typeof req.body?.name === 'string' ? req.body.name : undefined,
        description: typeof req.body?.description === 'string' ? req.body.description : undefined,
        pinned: typeof req.body?.pinned === 'boolean' ? req.body.pinned : undefined,
        category: req.body?.category as DesktopCategory | undefined,
      });
      res.json({ desktop, summary: toDesktopSummary(desktop) });
    } catch (e) {
      handleErr(res, e, '更新桌面信息失败');
    }
  });

  /** 彻底删除桌面（含从历史库中永久清除） */
  r.delete('/:id', (req, res) => {
    try {
      const ok = store().deleteDesktop(req.params.id);
      if (!ok) return void res.status(404).json({ error: '工作桌面不存在' });
      res.json({ ok: true, archivedCount: store().listArchived().length });
    } catch (e) {
      handleErr(res, e, '删除工作桌面失败');
    }
  });

  /** 受控运行期/开发态桥接调用（不经过 LLM，直接经 Manifest 白名单 + WorldRegistry） */
  r.post('/:id/invoke', async (req, res) => {
    const bindingId = typeof req.body?.bindingId === 'string' ? req.body.bindingId : '';
    if (!bindingId) return void res.status(400).json({ ok: false, code: 'INVALID_ARGUMENT', error: '缺少 bindingId' });
    const invokeReq: DesktopInvokeRequest = {
      bindingId,
      params: req.body?.params,
      mode: 'runtime', // 运行态固定；不信任请求体里的 mode
      runSessionId: typeof req.body?.runSessionId === 'string' ? req.body.runSessionId : undefined,
    };
    try {
      const { status, body } = await invokeDesktopOperation(store(), reg(), req.params.id, invokeReq);
      sendInvokeResult(res, status, body);
    } catch (e) {
      handleErr(res, e, '运行工作桌面失败');
    }
  });

  return r;
}
