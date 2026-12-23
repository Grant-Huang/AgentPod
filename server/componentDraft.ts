import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import express from 'express';
import type { CollectedSnapshot, ComponentDraft, DraftItem } from '../src/shared/componentDraft.ts';
import type { DesktopStore } from './desktops.ts';
import type { WorldRegistry } from './world/registry.ts';
import { fingerprintOf } from './world/policy.ts';
import { isDeepStrictEqual } from 'node:util';
import { getEnabledToolIds } from './skills.ts';
import { isToolIsolated } from './world/callBudget.ts';

function text(v: unknown, optional = false) {
  if (typeof v !== 'string' || v.length > 256 || (!optional && !v.trim()))
    throw Error('组件信息不完整或过长');
  return v.trim();
}

// Saved surfaces are inert snapshots. Never grant a query or SQL capability from message data.
function collect(input: CollectedSnapshot): DraftItem {
  // 工作桌面只放数据组件，沙箱也不渲染图示：收集组合面板时去掉其中的图示
  const c = input.component?.kind === 'composite' && Array.isArray(input.component.children)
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
  private all(): ComponentDraft[] {
    return fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : [];
  }
  read(target: string, base: string | null): ComponentDraft {
    const draft = this.all().find((d) => d.target === target);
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
  ) {
    const draft = this.read(target, base);
    if (draft.revision !== revision || (draft.stale && !remove)) return null;
    if (add && Array.isArray(add) && add.length && add.length <= 50 && !remove) {
      for (const value of add) {
        const item = collect(value);
        if (!draft.items.some((i) => i.id === item.id)) draft.items.push(item);
      }
    } else if (!add && Array.isArray(remove) && remove.length) {
      draft.items = draft.items.filter((i) => !remove.includes(i.id));
    } else throw Error('请选择组件');
    if (!draft.items.length) draft.base = base;
    draft.revision++;
    const data = JSON.stringify([...this.all().filter((d) => d.target !== target), draft]);
    if (draft.items.length > 50 || Buffer.byteLength(data) > 16000000) throw Error('草稿容量不足');
    const tmp = this.file + '.' + randomUUID();
    try {
      fs.writeFileSync(tmp, data, { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
    return draft;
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
    const card =
      world?.status === 'ok' ? await registry.card(world.worldId).catch(() => undefined) : undefined;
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

export function componentDraftRouter(store: () => DesktopStore, registry: () => WorldRegistry) {
  const r = express.Router();
  const drafts = new DraftStore();
  r.route('/').get(handle).post(handle);
  async function handle(req: express.Request, res: express.Response) {
    try {
      const target = text(req.query.target ?? '', true);
      const desktop = target ? store().get(target) : null;
      if (target && (!desktop?.activeVersionId || desktop.archived))
        return res.status(404).json({ error: '桌面已失效' });
      const base = desktop?.activeVersionId ?? null;
      const d =
        req.method === 'GET'
          ? drafts.read(target, base)
          : req.body.base !== base && !req.body.remove
            ? null
            : drafts.change(target, base, req.body.revision, req.body.add, req.body.remove);
      if (!d) return res.status(409).json({ error: '草稿或桌面版本已变化，请刷新后重试' });
      return res.json(await checkDraft(d, registry()));
    } catch (e) {
      return res.status(400).json({
        error: e instanceof Error && /^[\u4e00-\u9fff]/.test(e.message) ? e.message : '无法读取或保存草稿',
      });
    }
  }
  return r;
}
