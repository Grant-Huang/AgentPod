import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, it } from 'node:test';
import { runInNewContext } from 'node:vm';
import express from 'express';
import type { DesktopManifest } from '../src/shared/desktopTypes.ts';
import { emptySpec } from '../src/shared/desktopSpec.ts';
import { designDesktopWithLLM, listDesktopWorldOptions } from '../server/desktopDesigner.ts';
import { desktopRouter } from '../server/desktopRoutes.ts';
import { resetDesktopThrottleForTests } from '../server/desktopThrottle.ts';
import { DesktopStore, invokeDesktopOperation, invokeManifestOperation } from '../server/desktops.ts';
import { WorldError } from '../server/world/errors.ts';
import { FileWorldPolicy } from '../server/world/policy.ts';
import { WorldRegistry } from '../server/world/registry.ts';
import type { CardOperation, ObserveRequest, QueryRequest } from '../server/world/types.ts';

const blankManifest: DesktopManifest = { worldIds: [], operations: [], intents: [], acceptsParams: [] };
const page = { html: '<html>桌面</html>', manifest: blankManifest, summary: '', prompt: '' };
const now = '2026-12-17T12:00:00Z';
const views = ['due', 'overdue', 'urgent', 'start_blocked', 'backlog', 'work_in_process', 'missing_due', 'all'];

const LIST: CardOperation = {
  id: 'order_list', label: '工单列表', capability: 'orders', kind: 'observe',
  mode: 'list', objectType: 'work_order', status: 'enabled',
};
const GET: CardOperation = { ...LIST, id: 'order_get', label: '单个工单', mode: 'get' };
const QUERY: CardOperation = {
  id: 'planning_orders', label: '计划工单', capability: 'planning', kind: 'query', status: 'enabled',
  parameters: [
    { name: 'view', type: 'string', enum: views, maxLength: 32 },
    { name: 'limit', type: 'integer', minValue: 0, maxValue: 100 },
    { name: 'exact', type: 'integer', maxValue: 0 },
  ],
  fields: [
    { name: 'count', type: 'integer', nullable: true, nullMeans: '统计未提供', meaning: '工单数' },
    ...Array.from({ length: 12 }, (_, i) => ({ name: `field_${i}`, type: 'string', meaning: '其他数据' })),
  ],
};
const REF: CardOperation = {
  ...QUERY, id: 'quality_details', label: '质量明细',
  parameters: [{ name: 'reference', type: 'string', from: { operation: QUERY.id, field: 'field_0' } }],
};

function fixture(operations: CardOperation[]) {
  const registry = new WorldRegistry(new FileWorldPolicy(null));
  const observations: ObserveRequest[] = [];
  const queries: QueryRequest[] = [];
  registry.register({
    worldId: 'mes', label: '测试世界',
    backend: {
      async capabilities() {
        return {
          accessMode: 'evented', objectTypes: ['work_order'], eventKinds: [], snapshotConsistency: 'consistent', actions: [],
          card: {
            cardVersion: '1.2', cardRevision: '1', domain: { id: 'mes', label: '制造' },
            source: { system: 'test', label: '测试世界', version: '1', mappingVersion: '1' },
            identifiers: [], operations,
          },
        };
      },
      async observe(req) {
        observations.push(req);
        if (req.selection.id === 'missing') throw new WorldError('NOT_VISIBLE', '无可见对象');
        const ids = req.selection.id ? [req.selection.id] : ['WO-1', 'WO-2'];
        return {
          asOf: now, consistency: 'consistent', cursor: null,
          objects: ids.map((id) => ({ ref: { id, type: req.selection.type }, state: {}, observedAt: now })),
        };
      },
      async query(req) {
        queries.push(req);
        return { operation: req.operation, truncated: false, data: { count: null } };
      },
      async close() {},
    },
  });
  return { registry, observations, queries };
}

beforeEach(() => resetDesktopThrottleForTests());

it('生成提示按规范化后的绑定保留完整嵌套字段，其他操作仅传摘要，且不读取业务数据', async (t) => {
  const fields: NonNullable<CardOperation['fields']> = [
    { name: 'rows', type: 'array', meaning: '设备记录' },
    { name: 'rows.efficiency', type: 'object', meaning: '效率容器' },
    ...Array.from({ length: 24 }, (_, i) => ({ name: `rows.metric_${i}`, type: 'number', meaning: '过程指标' })),
    { name: 'rows.efficiency.ratio', type: 'number', unit: '比例', meaning: '设备效率', nullable: true, nullMeans: '缺少样本' },
  ];
  const selected = { ...QUERY, id: 'mes.planning_orders', fields };
  const unselected = {
    ...QUERY,
    id: 'mes.unselected',
    fields: [{ name: 'summary_only_secret_field', type: 'object', meaning: '摘要中不应出现的字段说明' }],
  };
  const disabled = {
    ...QUERY,
    id: 'mes.disabled',
    fields: [{ name: 'disabled_field', type: 'object', meaning: '管理员关闭的字段' }],
  };
  const { registry, observations, queries } = fixture([selected, unselected, disabled]);
  t.after(() => registry.close());
  await registry.setOperationEnabled('mes', disabled.id, false);
  let userPrompt = '';
  let system = '';
  await designDesktopWithLLM({
    reg: registry,
    endpoint: { provider: 'gemini', modelId: 'gemini-3-flash' },
    prompt: '做设备看板',
    spec: {
      ...emptySpec(), goal: '看设备效率', sections: ['设备效率'], metrics: ['效率比例'],
      bindings: [
        { worldId: 'mes', operationId: 'planning_orders', label: selected.label, reason: '设备效率' },
      ],
      blocks: [{ id: 'orders', label: '工单', worldId: 'mes', operationId: 'planning_orders', type: 'number', path: 'data.qty' }],
    },
    invokeModel: async (request) => {
      userPrompt = request.messages[0].text ?? '';
      system = request.systemInstruction;
      return { toolCalls: [], text: JSON.stringify({
        name: '设备看板', description: '看效率', category: 'oee', summary: '设备看板',
        html: '<!doctype html><html><body>设备看板</body></html>',
        manifest: { ...blankManifest, worldIds: ['mes'], operations: [{
          id: selected.id, operationId: selected.id, worldId: 'mes', label: selected.label, mode: 'query', access: 'read',
        }] },
      }) };
    },
  });
  const cardText = userPrompt.split('## 可用 World 能力卡片\n')[1].split('\n\n## ')[0];
  const [world] = JSON.parse(cardText) as Array<{ operations: Array<{
    id: string; fieldCount?: number; fields?: typeof fields; parameters?: CardOperation['parameters'];
  }> }>;
  const bound = world.operations.find((operation) => operation.id === selected.id);
  assert.deepEqual(bound?.fields?.map((field) => field.name), fields.map((field) => field.name));
  assert.deepEqual(bound?.fields?.at(-1), { ...fields.at(-1), arrayAncestors: ['rows'] });
  const summary = world.operations.find((operation) => operation.id === unselected.id);
  assert.equal(summary?.fields, undefined);
  assert.equal(summary?.fieldCount, 1);
  assert.deepEqual(summary?.parameters, unselected.parameters);
  assert.doesNotMatch(userPrompt, /summary_only_secret_field|disabled_field/);
  assert.match(system, /字段路径只以卡片的 fields\[\]\.name 为准/);
  assert.match(system, /typeof v === 'number' && Number\.isFinite\(v\)/);
  assert.match(system, /只读看板统一使用.*createReadRefresh.*只有所有读取成功才调用 render/);
  assert.match(system, /可选筛选（如空的 `equipment_id`）必须省略/);
  assert.match(system, /`format: 'percent'`.*原始有限数值或 null/);
  assert.deepEqual(observations, []);
  assert.deepEqual(queries, []);
});

it('单对象参数必填，预览及运行态均按指定 ID 读取，列表策略独立', async () => {
  const { registry, observations } = fixture([LIST, GET]);
  const manifest: DesktopManifest = {
    ...blankManifest,
    operations: [LIST, GET].map((operation) => ({
      id: operation.id, operationId: operation.id, worldId: 'mes', label: operation.label, access: 'read',
      mode: operation.mode === 'get' ? 'observe_get' : 'observe_list', objectType: 'work_order',
    })),
  };
  const store = new DesktopStore(null);
  const desktop = store.createActive({ ...page, manifest, name: '工单', category: 'oee', description: '' });
  for (const listEnabled of [true, false]) {
    await registry.setOperationEnabled('mes', LIST.id, listEnabled);
    for (const mode of ['preview', 'runtime'] as const) {
      resetDesktopThrottleForTests(); // 各轮参数相同：不清空就会共用上一轮的结果，验证不到真实读取
      const invoke = (bindingId: string, params: Record<string, unknown>, trial: string) => {
        const req = { bindingId, params, mode, runSessionId: `${listEnabled}:${mode}:${trial}` };
        return mode === 'preview'
          ? invokeManifestOperation(manifest, registry, req)
          : invokeDesktopOperation(store, registry, desktop.id, req);
      };
      const before = observations.length;
      const invalid = [{}, { object_id: '' }, { id: '  ' }, { id: null }, { object_id: {} }, { id: 42 }];
      for (const [index, params] of invalid.entries()) {
        const result = await invoke(GET.id, params, String(index));
        assert.deepEqual([result.status, result.body.code], [400, 'INVALID_ARGUMENT']);
      }
      assert.equal(observations.length, before);
      for (const [key, value] of [['object_id', 'WO-1'], ['id', 'WO-2']]) {
        const result = await invoke(GET.id, { [key]: value }, key);
        assert.deepEqual(result.body.objects, [{ id: value, type: 'work_order', state: {}, observed_at: now }]);
        assert.deepEqual(observations.at(-1)?.selection, { type: 'work_order', id: value });
      }
      assert.equal((await invoke(GET.id, { id: 'missing' }, 'missing')).body.code, 'NOT_VISIBLE');
      assert.equal(observations.length, before + 3);
      const list = await invoke(LIST.id, { id: 'WO-1' }, 'list');
      assert.equal(list.status, listEnabled ? 200 : 403);
      if (listEnabled) {
        assert.equal(list.body.objects?.length, 2);
        assert.deepEqual(observations.at(-1)?.selection, { type: 'work_order' });
      }
    }
  }
});

it('桌面保存出错时内存、重启读回及原件保持一致，修复故障后每一步只提交一次', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-transaction-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'desktops.json');
  const store = new DesktopStore(file);
  const snapshot = (s: DesktopStore) => JSON.stringify({
    live: s.list().map((d) => s.get(d.id)), archived: s.listArchived().map((d) => s.get(d.id)),
  });
  const failThenRetry = <T,>(operation: () => T, failure: 'writeFileSync' | 'renameSync' = 'renameSync') => {
    const old = snapshot(store);
    const bytes = fs.existsSync(file) ? fs.readFileSync(file) : null;
    const mock = t.mock.method(fs, failure, () => { throw new Error('磁盘错误'); });
    try {
      assert.throws(operation, { code: 'DESKTOP_STORE_SAVE_FAILED' });
    } finally {
      mock.mock.restore();
    }
    assert.deepEqual(snapshot(store), old);
    assert.deepEqual(snapshot(new DesktopStore(file)), old);
    assert.deepEqual(fs.existsSync(file) ? fs.readFileSync(file) : null, bytes);
    assert.deepEqual(fs.readdirSync(dir), bytes ? ['desktops.json'] : []);
    const result = operation();
    assert.deepEqual(snapshot(store), snapshot(new DesktopStore(file)));
    return result;
  };

  assert.deepEqual(store.createStarterPack([]), []);
  const starter = failThenRetry(() => store.createActive({ ...page, name: '写入测试', category: 'oee', description: '' }), 'writeFileSync');
  assert.equal(store.list().length, 1);
  const first = failThenRetry(() => store.createActive({ ...page, name: '初版', category: 'oee', description: '' }));
  const replaced = failThenRetry(() => store.replaceActive(first.id, { ...page, html: '<html>第二版</html>' }, {
    metadata: { name: '已更名' }, previousBehavior: 'archive',
  }));
  assert.equal(replaced.desktop.name, '已更名');
  assert.equal(replaced.version.versionNumber, 2);
  assert.equal(store.listArchived().length, 1);
  failThenRetry(() => store.archiveDesktop(first.id));
  assert.equal(store.listArchived().length, 2);
  failThenRetry(() => store.restoreDesktop(first.id));
  assert.equal(store.listArchived().length, 1);
  failThenRetry(() => store.patchDesktop(first.id, { pinned: true }));
  failThenRetry(() => store.deleteDesktop(starter.id));
  assert.equal(store.list().length, 1);
});

it('损坏、结构异常与不可读的桌面文件保持原样，恢复后同一实例可以重试', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-load-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'desktops.json');
  const store = new DesktopStore(file);
  const create = () => store.createActive({ ...page, name: '存储恢复', category: 'oee', description: '' });
  for (const contents of ['{"desktops":[{"name":"原文件"', '{"version":1,"desktops":[{"id":"desk","name":"原文件"}]}']) {
    fs.writeFileSync(file, contents);
    assert.throws(create, { code: 'DESKTOP_STORE_INVALID' });
    assert.equal(fs.readFileSync(file, 'utf8'), contents);
  }
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  assert.throws(create, { code: 'DESKTOP_STORE_UNREADABLE' });
  assert.ok(fs.statSync(file).isDirectory());
  fs.rmdirSync(file);
  create();
  assert.equal(new DesktopStore(file).list().length, 1);
});

class PageControl {
  value = '';
  textContent = '';
  disabled = false;
  children: PageControl[] = [];
  events = new Map<string, () => unknown>();

  appendChild(child: PageControl) {
    if (this.children.length === 0) this.value = child.value;
    this.children.push(child);
  }

  replaceChildren() { this.children = []; }
  addEventListener(name: string, fn: () => unknown) { this.events.set(name, fn); }
  setAttribute() {}
}

it('引导页只调用筛选后的读操作，下拉项按卡片实际传参，运行期继续遵守管理员策略', async () => {
  const { registry, queries, observations } = fixture([
    GET, REF, { ...QUERY, id: 'disabled' }, { ...QUERY, id: 'disconnected', status: 'not_connected' },
    { ...QUERY, id: 'equipment', parameters: [{ name: 'equipment_id', type: 'string', required: true }] },
    { ...QUERY, id: 'warehouse', parameters: [{ name: 'from_minute', type: 'integer', required: true }] },
    { ...QUERY, id: 'events', kind: 'subscribe', eventKinds: ['changed'] }, { ...QUERY, id: 'write', kind: 'write' },
    LIST, QUERY, { ...QUERY, id: 'lean', parameters: [] },
  ]);
  await registry.setOperationEnabled('mes', 'disabled', false);
  const store = new DesktopStore(null);
  const options = await listDesktopWorldOptions(registry);
  const [desktop] = store.createStarterPack(options);
  const version = desktop.versions[0];
  assert.deepEqual(version.manifest.operations.map((binding) => binding.id), [LIST.id, QUERY.id, 'lean']);
  assert.match(version.html, /选择要读取的对象.*前序查询取得引用.*管理员已关闭.*equipment_id.*from_minute.*取得游标/s);

  const elements = new Map(['opSelect', 'filters', 'runBtn', 'meta', 'out', 'readNotice'].map((id) => [id, new PageControl()]));
  let pending: Promise<unknown> | undefined;
  const requests: { bindingId: string; params: Record<string, unknown> }[] = [];
  const outcomes: number[] = [];
  let temporaryFailure: 'limited' | 'network' | undefined;
  const script = version.html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  runInNewContext(script, {
    document: { getElementById: (id: string) => elements.get(id), createElement: () => new PageControl() },
    Option: class extends PageControl {
      constructor(text: string, value: string) { super(); this.textContent = text; this.value = value; }
    },
    window: {
      AgentPodDesktop: {
        invoke(bindingId: string, params: Record<string, unknown>) {
          if (temporaryFailure === 'network') return Promise.reject(new Error('网络断开'));
          if (temporaryFailure === 'limited') {
            return Promise.resolve({ ok: false, code: 'RATE_LIMITED', error: '请求过快', retry_after_sec: 15 });
          }
          requests.push({ bindingId, params: { ...params } });
          return pending = invokeDesktopOperation(store, registry, desktop.id, {
            bindingId, params, mode: 'runtime', runSessionId: String(requests.length),
          }).then(({ status, body }) => { outcomes.push(status); return body; });
        },
        onEvent() {}, reportStatus() {},
      },
    },
  });
  await pending;
  await new Promise<void>((resolve) => setImmediate(resolve));
  const select = elements.get('opSelect')!;
  const click = elements.get('runBtn')!.events.get('click')!;
  select.value = QUERY.id;
  select.events.get('change')!();
  const filter = elements.get('filters')!.children[0];
  assert.deepEqual(filter.children.slice(1).map((option) => option.textContent), views);
  filter.value = filter.children.find((option) => option.textContent === 'work_in_process')!.value;
  await click();
  select.value = 'lean';
  select.events.get('change')!();
  await click();
  assert.deepEqual(requests, [
    { bindingId: LIST.id, params: {} },
    { bindingId: QUERY.id, params: { view: 'work_in_process' } },
    { bindingId: 'lean', params: {} },
  ]);
  assert.deepEqual(outcomes, [200, 200, 200]);
  assert.equal(observations.length, 1);
  assert.deepEqual(queries.map((query) => query.arguments), [{ view: 'work_in_process' }, {}]);
  const lastData = elements.get('out')!.textContent;
  const lastSource = elements.get('meta')!.textContent;
  assert.ok(lastData.includes('count'));
  temporaryFailure = 'limited';
  await click();
  assert.equal(elements.get('out')!.textContent, lastData);
  assert.equal(elements.get('meta')!.textContent, lastSource);
  assert.match(elements.get('readNotice')!.textContent, /请求过快.*15 秒.*保留/);
  temporaryFailure = 'network';
  await click();
  assert.equal(elements.get('out')!.textContent, lastData);
  assert.equal(elements.get('meta')!.textContent, lastSource);
  assert.match(elements.get('readNotice')!.textContent, /读取失败.*保留/);
  temporaryFailure = undefined;
  select.value = LIST.id;
  select.events.get('change')!();
  await click();
  assert.notEqual(elements.get('out')!.textContent, lastData);
  assert.equal(elements.get('readNotice')!.textContent, '');
  select.value = 'lean';
  select.events.get('change')!();

  await registry.setOperationEnabled('mes', 'lean', false);
  await click();
  assert.equal(outcomes.at(-1), 403);
  assert.equal(queries.length, 2);

  const [blocked] = store.createStarterPack([{ ...options[0], operations: options[0].operations.filter((o) => o.id === GET.id) }]);
  assert.equal(blocked.versions[0].manifest.operations.length, 0);
  assert.match(blocked.versions[0].html, /当前没有可直接读取的操作/);
  assert.doesNotMatch(blocked.versions[0].html, /<script>|id="runBtn"|示例数据/);
});

it('能力摘要保留卡片约束，完整定义受策略保护，查询仍在调用来源前校验', async (t) => {
  const { registry, queries } = fixture([QUERY, REF]);
  const app = express().use('/api/desktops', desktopRouter({ registry, store: new DesktopStore(null) }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/desktops/worlds`;
  const summary = await (await fetch(base)).json();
  const [query, ref] = summary.worlds[0].operations;
  assert.deepEqual(query.parameters, QUERY.parameters);
  assert.deepEqual(query.fields[0], QUERY.fields?.[0]);
  assert.equal(query.fields.length, 12);
  assert.equal(query.fieldCount, 13);
  assert.deepEqual(ref.parameters[0], { name: 'reference', type: 'string', fromOperation: QUERY.id, fromField: 'field_0' });
  const detailURL = `${base}/mes/operations/${QUERY.id}`;
  const detail = await (await fetch(detailURL)).json();
  assert.deepEqual(detail.operation.fields, QUERY.fields);

  const [desktop] = new DesktopStore(null).createStarterPack(await listDesktopWorldOptions(registry));
  const manifest = desktop.versions[0].manifest;
  for (const [index, params] of [{ view: 'unknown' }, { limit: -1 }, { limit: 101 }, { exact: 1 }].entries()) {
    const result = await invokeManifestOperation(manifest, registry, {
      bindingId: QUERY.id, params, mode: 'preview', runSessionId: String(index),
    });
    assert.deepEqual([result.status, result.body.code], [400, 'INVALID_ARGUMENT']);
  }
  assert.equal(queries.length, 0);
  const allowed = await invokeManifestOperation(manifest, registry, {
    bindingId: QUERY.id, params: { limit: 0, exact: 0 }, mode: 'preview', runSessionId: 'valid',
  });
  assert.deepEqual(allowed.body.data, { count: null });

  await registry.setOperationEnabled('mes', QUERY.id, false);
  assert.equal((await fetch(detailURL)).status, 403);
  const disabled = (await listDesktopWorldOptions(registry, { fullFields: true }))[0].operations[0];
  assert.equal(disabled.disabledByPolicy, true);
  assert.equal(disabled.fields, undefined);
  assert.equal(disabled.parameters, undefined);
});
