import { arrange, compositionSpecs, specs, type Tile } from '../src/shared/componentLayout.ts';
import { HOME_ID, workspaceCapabilities as can } from '../src/shared/componentDraft.ts';
import type { DesktopInvokeThrottle } from './desktopThrottle.ts';
import { parseTimeContextWire } from '../src/shared/worldTime.ts';
import { lookupCalendarForWorld } from './world/siteCalendar.ts';
import {
  factoryChoices,
  factoryLocal,
  factoryRequest,
  BindingError,
  bindingReader,
  openBinding,
} from './componentBinding.ts';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import express from 'express';
import type { CollectedSnapshot, ComponentDraft, DraftItem } from '../src/shared/componentDraft.ts';
import { parseDocument, DomUtils } from 'htmlparser2';
import { desktopBlockEngine } from '../src/shared/desktopBlocks.ts';
import type { DesktopVersion, DesktopInvokeResult } from '../src/shared/desktopTypes.ts';
import type { BusinessTile } from '../src/shared/componentDraft.ts';
import { invokeManifestOperation, type DesktopStore } from './desktops.ts';
import type { WorldRegistry } from './world/registry.ts';
import { fingerprintOf } from './world/policy.ts';
import { isDeepStrictEqual } from 'node:util';
import { getEnabledToolIds } from './skills.ts';
import { isToolIsolated } from './world/callBudget.ts';

function text(v: unknown, optional = false) {
  if (typeof v !== 'string' || v.length > 256 || (!optional && !v.trim())) throw Error('组件信息不完整或过长');
  return v.trim();
}

// Saved surfaces are inert snapshots. Never grant a query or SQL capability from message data.
function collect(input: CollectedSnapshot): DraftItem {
  // 工作桌面只放数据组件，沙箱也不渲染图示：收集组合面板时去掉其中的图示
  const c =
    input.component?.kind === 'composite' && Array.isArray(input.component.children)
      ? { ...input.component, children: input.component.children.filter((child) => child.kind !== 'figure') }
      : input.component;
  if (
    !['chart', 'table', 'insight', 'metric_grid', 'scenario', 'composite'].includes(c?.kind) ||
    Buffer.byteLength(JSON.stringify(c)) > 400000
  )
    throw Error('不支持该组件或快照过大');
  if (
    c.kind === 'composite' &&
    (!Array.isArray(c.children) ||
      c.children.some((child) => child.kind === 'scenario' || child.kind === 'composite'))
  ) {
    throw Error('含试算或嵌套的组合请单独选择组件');
  }
  const meta = c.kind === 'chart' ? c.meta : undefined;
  const scenario = c.kind === 'scenario' ? c : undefined;
  const p = scenario?.provenance;
  const source = text(p?.worldId || input.workbookId || meta?.source || '会话快照');
  const title = text(c.title || '指标组');
  const unit = text(scenario?.snapshot?.demand?.unit || meta?.unit || '', true);
  const object = text(input.object, true);
  const window = text(input.window, true);
  const grain = text(input.grain, true);
  const scope = scenario
    ? [
        scenario.snapshot.site,
        scenario.snapshot.line,
        scenario.snapshot.product?.id,
        scenario.snapshot.shift.id,
        scenario.snapshot.shift.start,
        scenario.snapshot.shift.end,
      ]
    : meta?.timeRange;
  const metric =
    c.kind === 'chart'
      ? [c.chartType, c.xKey, c.series]
      : c.kind === 'table'
        ? c.columns
        : c.kind === 'metric_grid'
          ? c.items.map((i) => i.label)
          : scenario?.scenarioType;
  const identity = [
    source,
    p?.sourceFingerprint,
    p?.operation,
    c.kind,
    title,
    metric,
    meta?.methodVersion,
    unit,
    object,
    grain,
    window,
    scope,
    'sqlRef' in c ? c.sqlRef : null,
  ];
  // Without enough scope, avoid merging unrelated snapshots just because their titles match.
  if (!scope && !object && !window) identity.push(JSON.stringify({ ...c, id: undefined }));
  const id = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  return {
    id,
    ...(input.binding ? { binding: input.binding, rolling: input.rolling } : {}),
    title,
    source,
    unit,
    object,
    window,
    grain,
    sessionId: text(input.sessionId),
    messageId: text(input.messageId),
    workbookId: input.workbookId ? text(input.workbookId) : undefined,
    snapshot: c,
  };
}

export class DraftStore {
  file: string;
  constructor(file = path.resolve('.agentpod_component_drafts.json')) {
    this.file = file;
  }
  // A layout publication only changes the host grid, so its source draft can continue on the new version.
  compositionFor?: (target: string) => import('../src/shared/componentDraft.ts').Composition | undefined;
  private all(): ComponentDraft[] {
    return fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : [];
  }
  originalBase(target: string) {
    return this.all().find((d) => d.target === target)?.base;
  }
  read(target: string, base: string | null): ComponentDraft {
    let draft = this.all().find((d) => d.target === target);
    const published = target && target !== HOME_ID ? this.compositionFor?.(target) : undefined;
    if (!draft && published) draft = { target, base, revision: 0, items: structuredClone(published.items) };
    if (draft && published) {
      if (draft.base === published.draftBase && draft.revision === published.revision) draft.base = base;
      draft.layout = {
        componentQueries: published.componentQueries,
        windows: published.windows,
        split: published.split,
        tiles: published.tiles,
        columns: published.columns,
      };
    }
    return draft
      ? {
          ...draft,
          stale: draft.items.length > 0 && draft.base !== base,
          base: draft.items.length ? draft.base : base,
        }
      : { target, base, revision: 0, items: [] };
  }
  change(
    target: string,
    base: string | null,
    revision: number,
    add?: CollectedSnapshot[],
    remove?: string[],
    order?: string[],
    insertAt?: number
  ) {
    const draft = this.read(target, base);
    if (draft.revision !== revision || (draft.stale && !remove)) return null;
    if (target === HOME_ID && ((add && !can.homeAdd) || (remove && !can.homeRemove)))
      throw Error('首页操作不可用');
    if (order !== undefined) {
      const index = new Map(draft.items.map((item) => [item.id, item]));
      if (
        target !== HOME_ID ||
        !can.homeOrder ||
        add ||
        remove ||
        !Array.isArray(order) ||
        order.length !== index.size ||
        new Set(order).size !== index.size ||
        !order.every((id) => index.has(id))
      ) {
        throw Error('首页排序必须包含全部原有组件且不能重复');
      }
      draft.items = order.map((id) => index.get(id)!);
    } else if (add && Array.isArray(add) && add.length && add.length <= 50 && !remove) {
      for (const value of add) {
        const item = collect(value);
        if (item.binding) {
          if (!target && !can.compose) throw Error('桌面设计不可用');
          const recipe = openBinding(item.binding, value.component);
          item.id = createHash('sha256')
            .update(
              JSON.stringify([
                recipe.worldId,
                recipe.request,
                recipe.component,
                ...(item.rolling ? [item.rolling] : []),
              ])
            )
            .digest('hex');
          item.source = recipe.worldId + ' · ' + recipe.request.operation;
          item.savedAt = new Date().toISOString();
        } else if (target === HOME_ID) {
          // 同一统计口径在不同时间的分析结果可以并存，重复提交同一份快照只保留一次。
          item.id = createHash('sha256')
            .update(JSON.stringify([item.id, item.snapshot]))
            .digest('hex');
          item.savedAt = new Date().toISOString();
        }
        if (!draft.items.some((i) => i.id === item.id)) {
          if (
            target === HOME_ID &&
            can.homeOrder &&
            insertAt !== undefined &&
            Number.isInteger(insertAt) &&
            insertAt >= 0 &&
            add.length === 1
          )
            draft.items.splice(insertAt, 0, item);
          else draft.items.push(item);
        }
      }
    } else if (!add && Array.isArray(remove) && remove.length) {
      draft.items = draft.items.filter((i) => !remove.includes(i.id));
    } else throw Error('请选择组件');
    if (!draft.items.length) draft.base = base;
    draft.revision++;
    delete draft.layout;
    const data = JSON.stringify([...this.all().filter((d) => d.target !== target), draft]);
    if (
      (target === HOME_ID && draft.items.length > can.limits.homeItems) ||
      draft.items.length > 50 ||
      Buffer.byteLength(data) > 16000000
    )
      throw Error('草稿容量不足');
    const tmp = this.file + '.' + randomUUID();
    try {
      fs.writeFileSync(tmp, data, { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
    return target && target !== HOME_ID ? this.read(target, base) : draft;
  }
}

export async function checkDraft(draft: ComponentDraft, registry: WorldRegistry) {
  const worlds = draft.items.some((i) => i.snapshot?.kind === 'scenario')
    ? await registry.overview().catch(() => [])
    : [];
  for (const item of draft.items) {
    const c = item.snapshot;
    if (c?.kind !== 'scenario') continue;
    const p = c.provenance;
    const world = worlds.find((w) => w.worldId === p?.worldId);
    const op = world?.operations.find((o) => o.id === p?.operation);
    const card = world?.status === 'ok' ? await registry.card(world.worldId).catch(() => undefined) : undefined;
    if (
      !p?.sourceFingerprint ||
      !card ||
      !op ||
      op.disabledByPolicy ||
      op.status !== 'enabled' ||
      isToolIsolated(p.worldId, p.operation) ||
      !getEnabledToolIds().has('world_query') ||
      !isDeepStrictEqual(p.sourceFingerprint, fingerprintOf(card.source, card.cardRevision))
    ) {
      delete item.snapshot;
      item.issue = '来源或权限已变化，请重新分析';
    }
  }
  return draft;
}

// Recover only reviewed host-owned blocks, never scripts or selectors supplied by the layout client.
export function businessTiles(version?: DesktopVersion): BusinessTile[] {
  const blocks = version?.manifest.blocks;
  if (
    !version ||
    !blocks?.length ||
    blocks.length > 12 ||
    version.manifest.operations.some((op) => op.access === 'write')
  )
    return [];
  const doc = parseDocument(version.html);
  const holders = DomUtils.findAll((el) => Object.hasOwn(el.attribs, 'data-ap-block'), doc.children);
  if (holders.length !== blocks.length || new Set(blocks.map((b) => b.id)).size !== blocks.length) return [];
  for (const block of blocks) {
    const ops = version.manifest.operations.filter(
      (o) => o.worldId === block.worldId && o.operationId === block.operationId
    );
    if (
      !version.manifest.worldIds.includes(block.worldId) ||
      ops.length !== 1 ||
      ops[0].access !== 'read' ||
      !['query', 'observe_get', 'observe_list'].includes(ops[0].mode) ||
      holders.filter((el) => el.attribs['data-ap-block'] === block.id).length !== 1
    )
      return [];
  }
  return blocks.map((b) => {
    const calendar = lookupCalendarForWorld(b.worldId).calendar;
    const query = version.manifest.operations.some(
      (o) => o.worldId === b.worldId && o.operationId === b.operationId && o.mode === 'query'
    );
    const modes =
      query && calendar
        ? factoryChoices({ operation: b.operationId, arguments: b.arguments ?? {} }, calendar)
        : [];
    return { id: 'block:' + b.id, title: b.label, detail: b.type === 'list' || !!b.chart, modes };
  });
}

export async function readBusinessTiles(
  version: DesktopVersion,
  reg: WorldRegistry,
  fresh: boolean,
  strict: boolean
) {
  const tiles = businessTiles(version);
  if (!tiles.length) throw new BindingError('页面与已确认区块不一致，请重新设计');
  const reads = new Map<string, DesktopInvokeResult>();
  const runSessionId = randomUUID();
  for (const [index, tile] of tiles.entries()) {
    const block = version.manifest.blocks![index];
    const op = version.manifest.operations.find(
      (o) => o.worldId === block.worldId && o.operationId === block.operationId
    )!;
    try {
      const invoke = async (params: NonNullable<typeof block.arguments>) => {
        const key = JSON.stringify([op.id, params]);
        let body = reads.get(key);
        if (!body) {
          const res = await invokeManifestOperation(
            version.manifest,
            reg,
            { bindingId: op.id, mode: 'preview', params, runSessionId },
            'grid:' + version.id,
            fresh
          );
          body = res.body;
          reads.set(key, body);
        }
        if (!body.ok || body.truncated || body.sourceChanged || body.dryRun)
          throw new BindingError('读取失败、来源变化或结果不完整');
        return body;
      };
      let body = await invoke(block.arguments ?? {});
      const mode = version.composition?.windows?.[tile.id];
      if (mode) {
        const { calendar } = lookupCalendarForWorld(block.worldId);
        if (
          !calendar ||
          !tile.modes?.includes(mode) ||
          (await reg.visibleOperations(block.worldId)).caps.binding?.timeBasis.mode === 'snapshot'
        )
          throw new BindingError('窗口配置已失效');
        const resolve = (r: DesktopInvokeResult) => {
          const tc = parseTimeContextWire(r.time_context);
          const local = factoryLocal(tc, calendar);
          if (!local) throw new BindingError('来源未提供站点业务时间');
          return {
            timeline: tc?.timelineVersion,
            source: r.sourceFingerprint,
            ...factoryRequest(
              { operation: block.operationId, arguments: block.arguments ?? {} },
              mode,
              calendar,
              local
            ),
          };
        };
        const next = resolve(body);
        body = await invoke(next.request.arguments);
        if (!isDeepStrictEqual(next, resolve(body))) throw new BindingError('读取期间来源或生产窗口变化');
        tile.windowLabel = next.label;
      }
      const result = desktopBlockEngine.evaluateBlock(block, desktopBlockEngine.buildRoot(body));
      if (!result.ok || result.coverage)
        throw new BindingError(result.reason || result.coverage || '字段或类型不匹配');
      tile.result = result;
      tile.checkedAt = new Date().toISOString();
    } catch (e) {
      tile.issue = e instanceof BindingError ? e.message : '读取失败，请检查来源与权限';
      if (strict) throw new BindingError(tile.title + ' · ' + tile.issue);
    }
  }
  return tiles;
}

export function componentDraftRouter(
  store: () => DesktopStore,
  registry: () => WorldRegistry,
  throttle?: DesktopInvokeThrottle
) {
  const r = express.Router();
  const drafts = new DraftStore();
  drafts.compositionFor = (target) => {
    const desk = store().get(target);
    return desk?.versions.find((v) => v.id === desk.activeVersionId)?.composition;
  };
  const proofs = new Map<string, { hash: string; signatures: string; expires: number }>();
  r.route('/').get(handle).post(handle);
  async function handle(req: express.Request, res: express.Response) {
    try {
      const target = text(req.query.target ?? '', true);
      const desktop = target && target !== HOME_ID ? store().get(target) : null;
      if (target && target !== HOME_ID && (!desktop?.activeVersionId || desktop.archived))
        return res.status(404).json({ error: '桌面已失效' });
      const base = desktop?.activeVersionId ?? null;
      const refreshing = req.method === 'POST' && req.body.refresh === true;
      const additions: CollectedSnapshot[] =
        req.method === 'POST' && Array.isArray(req.body.add) ? req.body.add : [];
      const version = desktop?.versions.find((v) => v.id === base);
      const manifest = version?.manifest;
      const scope = version?.composition?.componentQueries;
      if (desktop && !manifest) throw Error('无法核对桌面读取权限');
      const read = bindingReader(
        registry(),
        scope && manifest ? {
          ...manifest,
          operations: scope.map((q, i) => ({ ...q, id: String(i), label: q.operationId, mode: 'query', access: 'read' })),
        } : manifest,
        throttle,
        req.method === 'POST' && req.body.layoutAction === 'publish'
      );
      const current = () =>
        !desktop || (store().get(target)?.activeVersionId === base && !store().get(target)?.archived);
      if (additions.some((i) => i?.binding)) {
        if ((!target && !can.compose) || additions.length > 50 || refreshing || req.body.remove || req.body.order)
          throw Error('请选择有效的动态组件和目标桌面');
        const prior = drafts.read(target, base);
        if (prior.stale || prior.revision !== req.body.revision || req.body.base !== base)
          return res.status(409).json({ error: '版本已变化，请重新读取' });
        for (const i of additions)
          if (i.binding) {
            try {
              await read(i.binding, i.component, i.rolling);
            } catch (e) {
              throw Error(e instanceof BindingError ? e.message : '动态查询验证失败，未保存');
            }
          }
        if (!current()) return res.status(409).json({ error: '桌面已变更，请重新选择' });
      }
      const published = refreshing && req.body.version !== undefined;
      if (published && (!version?.composition || version.id !== req.body.version))
        return res.status(409).json({ error: '桌面版本已变化，请重新打开' });
      const action = req.method === 'POST' ? req.body.layoutAction : undefined;
      if (action !== undefined) {
        if (!can.compose || (target && !version) || !['verify', 'publish'].includes(action))
          throw Error('请选择工作桌面');
        const name = target ? undefined : text(req.body.name);
        if (name && name.length > 64) throw Error('桌面名称不能超过 64 个字符');
        const componentsOnly = !target || !!scope;
        const draft = drafts.read(target, base);
        if (draft.stale || req.body.base !== base || req.body.revision !== draft.revision)
          return res.status(409).json({ error: '草稿或桌面已变化，请重新预览' });
        const items = draft.items.filter((i) => i.binding);
        const split = req.body.split === true;
        const blocks = split && version && !componentsOnly ? businessTiles(version) : [];
        if (split && !blocks.length) throw Error('当前页面没有可拆分的只读业务区块');
        if (!split && !items.length && (componentsOnly || !version?.composition)) throw Error('没有可固化的动态组件');
        const { columns, tiles } = req.body;
        if (
          ![4, 8, 12].includes(columns) ||
          !Array.isArray(tiles) ||
          tiles.length !== items.length + (componentsOnly ? 0 : blocks.length || 1) ||
          tiles.some((t) => !t || typeof t.fixed !== 'boolean')
        )
          throw Error('布局不完整');
        const normalized = tiles.map(({ id, x, y, w, h, fixed }: Tile) => ({ id, x, y, w, h, fixed }));
        const ordered = arrange(componentsOnly ? specs(items) : compositionSpecs(items, blocks), columns, normalized);
        if (!isDeepStrictEqual(ordered, normalized)) throw Error('布局顺序或组件已变化');
        const windows = req.body.windows ?? {};
        if (
          typeof windows !== 'object' ||
          Array.isArray(windows) ||
          Object.keys(windows).some((id) => !blocks.find((b) => b.id === id)?.modes?.includes(windows[id]))
        )
          throw Error('业务区块日期窗口不适用');
        // 从已签发的同轮查询凭据提取最小范围，绝不接受客户端传入的清单。
        const componentQueries = componentsOnly ? items.map(item => {
          const { worldId, request } = openBinding(item.binding!, item.snapshot!);
          return { worldId, operationId: request.operation };
        }) : undefined;
        const candidate = {
          componentQueries,
          split,
          windows,
          items,
          columns,
          tiles: ordered,
          base,
          draftBase: drafts.originalBase(target) ?? base,
          revision: draft.revision,
        };
        const hash = createHash('sha256')
          .update(JSON.stringify([target, name, candidate, manifest, version?.html]))
          .digest('hex');
        const proof = proofs.get(req.body.proof);
        if (action === 'publish' && (!proof || proof.expires <= Date.now() || proof.hash !== hash))
          throw Error('请先验证当前布局，验证结果五分钟内有效');
        const results = split && version
          ? await readBusinessTiles({ ...version, composition: candidate }, registry(), action === 'publish', true)
          : [];
        const signatures = JSON.stringify(results.map((t) => [t.id, t.result?.signature]));
        if (action === 'publish' && proof?.signatures !== signatures)
          throw Error('业务区块结构已变化，请重新验证');
        const preview = structuredClone(items);
        for (const item of preview) {
          try {
            item.live = await read(item.binding!, item.snapshot!, item.rolling);
          } catch (e) {
            throw Error(e instanceof BindingError ? e.message : '组件核验失败，请检查数据源');
          }
        }
        if (!current() || drafts.read(target, base).revision !== draft.revision)
          return res.status(409).json({ error: '核验期间版本变化，请重新预览' });
        if (action === 'verify') {
          for (const [key, p] of proofs) if (p.expires <= Date.now() || proofs.size >= 128) proofs.delete(key);
          const token = randomUUID();
          proofs.set(token, { hash, signatures, expires: Date.now() + 300000 });
          return res.json({ proof: token, items: preview, blocks: results });
        }
        if (!proof || proof.expires <= Date.now() || !proofs.delete(req.body.proof)) throw Error('请重新验证布局');
        if (!target && name && componentQueries) {
          const created = store().createActive({
            name, category: 'custom', description: '', html: '', prompt: '',
            summary: '会话组件 · ' + items.length + ' 个动态组件',
            manifest: {
              worldIds: [...new Set(componentQueries.map(q => q.worldId))],
              operations: [], intents: [], acceptsParams: [],
            },
            composition: candidate,
          });
          // 桌面已原子落盘。只移除本次发布的动态组件，保留静态素材。
          try {
            drafts.change('', null, draft.revision, undefined, items.map(i => i.id));
          } catch {
            return res.json({ desktopId: created.id, version: created.activeVersionId, cleanupFailed: true });
          }
          return res.json({ desktopId: created.id, version: created.activeVersionId });
        }
        if (!version || !manifest) throw Error('目标版本已失效');
        const saved = store().replaceActive(
          target,
          {
            html: version.html,
            manifest,
            summary: '桌面布局 · ' + (items.length + blocks.length) + ' 个动态组件',
            prompt: version.prompt,
            composition: candidate,
          },
          { title: version.title, star: version.starred, previousBehavior: 'archive' }
        );
        return res.json({ version: saved.version.id });
      }
      const d: ComponentDraft | null = published
        ? {
            target,
            base,
            revision: version!.composition!.revision,
            items: structuredClone(version!.composition!.items),
          }
        : req.method === 'GET' || refreshing
          ? drafts.read(target, base)
          : req.body.base !== (req.body.remove ? drafts.read(target, base).base : base)
            ? null
            : drafts.change(
                target,
                base,
                req.body.revision,
                req.body.add,
                req.body.remove,
                req.body.order,
                req.body.insertAt
              );
      if (!d) return res.status(409).json({ error: '草稿或桌面版本已变化，请刷新后重试' });
      if (published && version?.composition?.split)
        d.blocks = await readBusinessTiles(version, registry(), false, false);
      else if (!published && version) d.blocks = businessTiles(version);
      await checkDraft(d, registry());
      for (const item of d.items) {
        if (!item.binding || !item.snapshot) continue;
        item.kind = item.snapshot.kind;
        if (
          d.stale ||
          (!refreshing && !req.body?.refreshAfter && !additions.some((a) => a.binding === item.binding))
        ) {
          delete item.snapshot;
          item.issue = d.stale ? '目标版本已变更，请重新绑定' : '等待校验';
          continue;
        }
        try {
          item.live = await read(item.binding, item.snapshot, item.rolling);
        } catch (e) {
          delete item.snapshot;
          item.issue = e instanceof BindingError ? e.message : '刷新失败，请检查来源后重试';
        }
      }
      if (!current()) return res.status(409).json({ error: '目标桌面版本已变化' });
      return res.json(d);
    } catch (e) {
      return res.status(400).json({
        error: e instanceof Error && /^[\u4e00-\u9fff]/.test(e.message) ? e.message : '无法读取或保存草稿',
      });
    }
  }
  return r;
}
