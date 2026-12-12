/**
 * 制造运营工作桌面 Express 路由（挂载在 /api/desktops，位于 auth.guard 之后）。
 */
import express from 'express';
import {
  computeManifestDiff,
  type DesktopCategory,
  type DesktopInvokeRequest,
  type DesktopSolidifyPreviousBehavior,
} from '../src/shared/desktopTypes.ts';
import { DEFAULT_GATEWAY_SETTINGS } from '../src/shared/types.ts';
import { designDesktopWithLLM, listDesktopWorldOptions, verifyAndNormalizeManifest } from './desktopDesigner.ts';
import {
  DesktopStore,
  DesktopStoreError,
  getDefaultWorldRegistry,
  getDesktopStore,
  invokeDesktopOperation,
  invokeManifestOperation,
  toDesktopSummary,
} from './desktops.ts';
import type { WorldRegistry } from './world/registry.ts';

export interface DesktopRouterDeps {
  store?: DesktopStore;
  registry?: WorldRegistry;
}

export function desktopRouter(deps: DesktopRouterDeps = {}): express.Router {
  const r = express.Router();
  r.use(express.json({ limit: '4mb' }));

  const store = () => deps.store ?? getDesktopStore();
  const reg = () => deps.registry ?? getDefaultWorldRegistry();

  const handleErr = (res: express.Response, e: unknown, fallback: string) => {
    if (e instanceof DesktopStoreError) {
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

  /** 活跃桌面列表（不含已归档）及个人历史库数量 */
  r.get('/', (_req, res) => {
    res.json({ desktops: store().list(), archivedCount: store().listArchived().length });
  });

  /** 个人历史桌面库列表（仅当前账号可见） */
  r.get('/archived', (_req, res) => {
    res.json({ desktops: store().listArchived() });
  });

  /** 一键生成引导示例桌面 */
  r.post('/starter', async (_req, res) => {
    try {
      const worlds = await listDesktopWorldOptions(reg());
      const created = store().createStarterPack(worlds);
      res.json({ desktops: created.map(toDesktopSummary), created });
    } catch (e) {
      handleErr(res, e, '创建引导示例失败');
    }
  });

  /** 设计会话：无状态生成一轮桌面原型（不直接落盘，支持客户端 Abort 中断） */
  r.post('/design-preview', async (req, res) => {
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (!prompt) return void res.status(400).json({ error: '请填写桌面设计需求说明' });
    const endpoint = req.body?.endpoint || DEFAULT_GATEWAY_SETTINGS.escalation;
    const category = req.body?.category as DesktopCategory | undefined;
    const name = typeof req.body?.name === 'string' ? req.body.name : undefined;
    const worldIds = Array.isArray(req.body?.worldIds) ? req.body.worldIds : undefined;
    const docIds = Array.isArray(req.body?.docIds) ? req.body.docIds : undefined;
    const targetDesktopId = typeof req.body?.targetDesktopId === 'string' ? req.body.targetDesktopId.trim() : undefined;
    const existingDesktop = targetDesktopId ? store().get(targetDesktopId) ?? null : null;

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

    const t0 = Date.now();
    try {
      const designed = await designDesktopWithLLM({
        prompt,
        name,
        category,
        endpoint,
        worldIds,
        docIds,
        existingDesktop,
        baseVersion,
        signal: ac.signal,
        reg: reg(),
      });
      res.json({
        candidate: {
          name: designed.name,
          description: designed.description,
          category: designed.category,
          summary: designed.summary,
          html: designed.html,
          manifest: designed.manifest,
          warnings: designed.warnings,
        },
        usage: designed.usage,
        durationMs: Date.now() - t0,
      });
    } catch (e) {
      if (ac.signal.aborted) {
        return void res.status(499).json({ error: '设计生成已中止' });
      }
      handleErr(res, e, 'G-UI 生成工作桌面原型失败');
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
      res.status(status).json(body);
    } catch (e) {
      handleErr(res, e, '设计原型接口预览调用失败');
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
    const previousBehavior: DesktopSolidifyPreviousBehavior =
      req.body?.previousBehavior === 'delete' ? 'delete' : 'archive';
    const validCategories: DesktopCategory[] = ['lean', 'quality', 'oee', 'six_sigma', 'mes_form', 'custom'];
    const rawCat = req.body?.category as DesktopCategory;
    const category: DesktopCategory = validCategories.includes(rawCat) ? rawCat : 'custom';

    try {
      const { manifest } = await verifyAndNormalizeManifest(req.body?.manifest, reg());

      if (targetDesktopId) {
        const existing = store().get(targetDesktopId);
        if (!existing) return void res.status(404).json({ error: '目标工作桌面不存在' });
        if (typeof req.body?.name === 'string' && req.body.name.trim() && req.body.name.trim() !== existing.name) {
          store().patchDesktop(targetDesktopId, {
            name: req.body.name.trim(),
            ...(typeof req.body?.description === 'string' ? { description: req.body.description.trim() } : {}),
            category,
          });
        }
        store().setDraft(targetDesktopId, {
          html,
          manifest,
          summary: summary || 'G-UI 设计迭代固化',
          prompt,
        });
        const { desktop, version, diff, archivedDesktop } = store().solidify(targetDesktopId, {
          title,
          star,
          previousBehavior,
        });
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

      const created = store().createWithDraft({
        name,
        description,
        category,
        prompt,
        summary: summary || 'G-UI 初始生成',
        html,
        manifest,
        autoSolidify: false,
      });
      const { desktop, version, diff } = store().solidify(created.id, { title, star, previousBehavior: 'delete' });
      res.json({
        desktop,
        summary: toDesktopSummary(desktop),
        version,
        diff,
        archivedCount: store().listArchived().length,
      });
    } catch (e) {
      handleErr(res, e, '固化设计原型失败');
    }
  });

  /** G-UI 新建设计桌面（生成草稿；只读看板可选直接固化） */
  r.post('/design', async (req, res) => {
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (!prompt) return void res.status(400).json({ error: '请填写桌面设计需求说明' });
    const endpoint = req.body?.endpoint || DEFAULT_GATEWAY_SETTINGS.escalation;
    const category = req.body?.category as DesktopCategory | undefined;
    const name = typeof req.body?.name === 'string' ? req.body.name : undefined;
    const worldIds = Array.isArray(req.body?.worldIds) ? req.body.worldIds : undefined;
    const docIds = Array.isArray(req.body?.docIds) ? req.body.docIds : undefined;

    try {
      const designed = await designDesktopWithLLM({
        prompt,
        name,
        category,
        endpoint,
        worldIds,
        docIds,
        reg: reg(),
      });
      const hasWrite = designed.manifest.operations.some((o) => o.access === 'write');
      const autoSolidify = Boolean(req.body?.autoSolidify) && !hasWrite;
      const desktop = store().createWithDraft({
        ...designed,
        prompt,
        autoSolidify,
      });
      res.json({ desktop, summary: toDesktopSummary(desktop), warnings: designed.warnings });
    } catch (e) {
      handleErr(res, e, 'G-UI 生成工作桌面失败');
    }
  });

  /** 获取单个桌面完整详情（含激活版、草稿及 3+★ 历史版本） */
  r.get('/:id', (req, res) => {
    const desktop = store().get(req.params.id);
    if (!desktop) return void res.status(404).json({ error: '工作桌面不存在' });
    const active = desktop.versions.find((v) => v.id === desktop.activeVersionId) ?? null;
    const diff = desktop.draftVersion
      ? computeManifestDiff(active?.manifest, desktop.draftVersion.manifest)
      : null;
    res.json({ desktop, summary: toDesktopSummary(desktop), draftDiff: diff });
  });

  /** G-UI 重新设计当前桌面（生成新草稿进入开发态预览，不破坏原激活版） */
  r.post('/:id/redesign', async (req, res) => {
    const desktop = store().get(req.params.id);
    if (!desktop) return void res.status(404).json({ error: '工作桌面不存在' });
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (!prompt) return void res.status(400).json({ error: '请填写重新设计的修改需求' });
    const endpoint = req.body?.endpoint || DEFAULT_GATEWAY_SETTINGS.escalation;
    const worldIds = Array.isArray(req.body?.worldIds) ? req.body.worldIds : undefined;
    const docIds = Array.isArray(req.body?.docIds) ? req.body.docIds : undefined;

    try {
      const designed = await designDesktopWithLLM({
        prompt,
        endpoint,
        worldIds,
        docIds,
        existingDesktop: desktop,
        reg: reg(),
      });
      const updated = store().setDraft(desktop.id, {
        html: designed.html,
        manifest: designed.manifest,
        summary: designed.summary,
        prompt,
      });
      const active = updated.versions.find((v) => v.id === updated.activeVersionId) ?? null;
      const diff = updated.draftVersion
        ? computeManifestDiff(active?.manifest, updated.draftVersion.manifest)
        : null;
      res.json({ desktop: updated, summary: toDesktopSummary(updated), draftDiff: diff, warnings: designed.warnings });
    } catch (e) {
      handleErr(res, e, 'G-UI 重新设计失败');
    }
  });

  /** 手工微调草稿 */
  r.put('/:id/draft', async (req, res) => {
    try {
      let manifest = undefined;
      if (req.body?.manifest) {
        manifest = (await verifyAndNormalizeManifest(req.body.manifest, reg())).manifest;
      }
      const updated = store().updateDraft(req.params.id, {
        html: typeof req.body?.html === 'string' ? req.body.html : undefined,
        manifest,
        summary: typeof req.body?.summary === 'string' ? req.body.summary : undefined,
        title: typeof req.body?.title === 'string' ? req.body.title : undefined,
      });
      res.json({ desktop: updated, summary: toDesktopSummary(updated) });
    } catch (e) {
      handleErr(res, e, '更新草稿失败');
    }
  });

  /** 放弃预览草稿 */
  r.delete('/:id/draft', (req, res) => {
    try {
      const updated = store().discardDraft(req.params.id);
      res.json({ desktop: updated, summary: toDesktopSummary(updated) });
    } catch (e) {
      handleErr(res, e, '放弃草稿失败');
    }
  });

  /** 确认固化预览草稿：生效当前版本，若替换旧桌面则按用户选择归档或删除旧桌面 */
  r.post('/:id/solidify', (req, res) => {
    try {
      const previousBehavior: DesktopSolidifyPreviousBehavior =
        req.body?.previousBehavior === 'delete' ? 'delete' : 'archive';
      const { desktop, version, diff, archivedDesktop } = store().solidify(req.params.id, {
        title: typeof req.body?.title === 'string' ? req.body.title : undefined,
        star: Boolean(req.body?.star),
        previousBehavior,
      });
      res.json({
        desktop,
        summary: toDesktopSummary(desktop),
        version,
        diff,
        archivedDesktop: archivedDesktop ? toDesktopSummary(archivedDesktop) : undefined,
        archivedCount: store().listArchived().length,
      });
    } catch (e) {
      handleErr(res, e, '固化版本失败');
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
    const ok = store().deleteDesktop(req.params.id);
    if (!ok) return void res.status(404).json({ error: '工作桌面不存在' });
    res.json({ ok: true, archivedCount: store().listArchived().length });
  });

  /** 受控运行期/开发态桥接调用（不经过 LLM，直接经 Manifest 白名单 + WorldRegistry） */
  r.post('/:id/invoke', async (req, res) => {
    const bindingId = typeof req.body?.bindingId === 'string' ? req.body.bindingId : '';
    if (!bindingId) return void res.status(400).json({ ok: false, code: 'INVALID_ARGUMENT', error: '缺少 bindingId' });
    const invokeReq: DesktopInvokeRequest = {
      bindingId,
      params: req.body?.params,
      mode: req.body?.mode === 'preview' ? 'preview' : 'runtime',
      runSessionId: typeof req.body?.runSessionId === 'string' ? req.body.runSessionId : undefined,
    };
    const { status, body } = await invokeDesktopOperation(store(), reg(), req.params.id, invokeReq);
    res.status(status).json(body);
  });

  return r;
}
