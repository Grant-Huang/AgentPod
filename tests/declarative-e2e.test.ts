/**
 * 声明式桌面端到端复测（真实 MCP Streamable HTTP 回环协议服务）：
 *
 * 诚实说明：当前容器未配置外部生产 World MCP 地址或令牌（无 .agentpod_worlds.json / MOM 环境变量），
 * 因此本测试在 127.0.0.1 启动真实的 MCP Streamable HTTP JSON-RPC 服务，完整走通：
 *   1. McpHttpCaller.connect() 真实 HTTP 握手（initialize → notifications/initialized → tools/list）
 *   2. McpWorldClient + WorldRegistry 协议解码与卡片校验（v1.2 World Card）
 *   3. Express desktopRouter：GET /worlds → GET /taste-rules → POST /layout-manifest/derive
 *      → POST /layout-manifest/validate（含 XSS / URL / 写操作拒绝）→ POST /preview-invoke
 *   4. 使用真实 HTTP 回包经 DeclarativeDesktopView SSR 渲染，断言真实数值、SPC 失控标记、
 *      直方图分箱、相关性 r、柱折组合图、覆盖率提示、时间戳，且零 <iframe> / 零 <script>。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { McpHttpCaller } from '../server/world/httpCaller.ts';
import { McpWorldClient } from '../server/world/protocolClient.ts';
import { WorldRegistry } from '../server/world/registry.ts';
import { DesktopStore } from '../server/desktops.ts';
import { desktopRouter } from '../server/desktopRoutes.ts';
import { createDefaultBlueprint } from '../src/shared/desktopBlueprint.ts';
import type { DesktopLayoutManifest } from '../src/shared/desktopLayoutManifest.ts';
import type { DesktopManifest } from '../src/shared/desktopTypes.ts';
import { DeclarativeDesktopView } from '../src/components/DeclarativeDesktopView.tsx';

const TEST_TOKEN = 'loopback_e2e_token_2026';

const SPC_ROWS = [
  { seq: 'S1', value: 10.1, lsl: 9.0, usl: 11.0, lcl: 9.4, ucl: 10.6 },
  { seq: 'S2', value: 10.0, lsl: 9.0, usl: 11.0, lcl: 9.4, ucl: 10.6 },
  { seq: 'S3', value: 10.2, lsl: 9.0, usl: 11.0, lcl: 9.4, ucl: 10.6 },
  { seq: 'S4', value: 9.9, lsl: 9.0, usl: 11.0, lcl: 9.4, ucl: 10.6 },
  { seq: 'S5', value: 10.9, lsl: 9.0, usl: 11.0, lcl: 9.4, ucl: 10.6 }, // 超出 UCL
  { seq: 'S6', value: 10.1, lsl: 9.0, usl: 11.0, lcl: 9.4, ucl: 10.6 },
];

const SCATTER_ROWS = [
  { lot: 'L1', temp: 180, strength: 42 },
  { lot: 'L2', temp: 190, strength: 48 },
  { lot: 'L3', temp: 200, strength: 55 },
  { lot: 'L4', temp: 210, strength: 61 },
  { lot: 'L5', temp: 220, strength: 69 },
];

const COMBO_ROWS = [
  { shift: '早班', output: 1200, yield_pct: 96.4 },
  { shift: '中班', output: 1150, yield_pct: 95.1 },
  { shift: '晚班', output: 980, yield_pct: 92.8 },
];

function startLoopbackMcpWorld(): Promise<{ url: string; close: () => Promise<void>; calls: string[] }> {
  const calls: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TEST_TOKEN}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      const send = (result: unknown) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id ?? null, result }));
      };

      if (body.method === 'initialize') {
        return send({
          protocolVersion: '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: { name: 'loopback-mom-world', version: '1.0.0' },
        });
      }
      if (body.method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
      }
      if (body.method === 'tools/list') {
        return send({
          tools: [
            { name: 'world.describe', description: 'Describe world', inputSchema: { type: 'object', properties: {} } },
            { name: 'world.observe', description: 'Observe objects', inputSchema: { type: 'object', properties: {} } },
            { name: 'world.query', description: 'Named read-only query', inputSchema: { type: 'object', properties: {} } },
          ],
        });
      }
      if (body.method === 'tools/call') {
        const name = body.params?.name;
        const args = body.params?.arguments ?? {};
        calls.push(`${name}:${args.operation ?? args.selection?.object_type ?? ''}`);

        if (name === 'world.describe') {
          return send({
            structuredContent: {
              ok: true,
              protocol_version: 1,
              capabilities: {
                access_mode: 'read_only',
                object_types: ['work_order'],
                event_kinds: [],
                snapshot_consistency: 'consistent',
                actions: [],
                card_version: '1.2',
                card_revision: 'rev-e2e-1',
                domain: { id: 'manufacturing', label: '离散制造' },
                source: { system: 'loopback_mes', label: '回环测试 MES', instance: 'e2e-line-1', version: '1.0', mapping_version: '1.0' },
                identifiers: [],
                operations: [
                  {
                    id: 'spc_series',
                    label: '关键尺寸 SPC 序列',
                    capability: 'read',
                    kind: 'query',
                    status: 'enabled',
                    maturity: 'verified',
                    parameters: [],
                    fields: [
                      { name: 'seq', type: 'string', meaning: '样本序号' },
                      { name: 'value', type: 'number', meaning: '实测值' },
                      { name: 'ucl', type: 'number', meaning: '控制上限' },
                      { name: 'lcl', type: 'number', meaning: '控制下限' },
                    ],
                  },
                  {
                    id: 'temp_strength',
                    label: '工艺温度与强度',
                    capability: 'read',
                    kind: 'query',
                    status: 'enabled',
                    maturity: 'verified',
                    parameters: [],
                    fields: [
                      { name: 'lot', type: 'string', meaning: '批次' },
                      { name: 'temp', type: 'number', meaning: '温度' },
                      { name: 'strength', type: 'number', meaning: '强度' },
                    ],
                  },
                  {
                    id: 'shift_output',
                    label: '班次产出与良率',
                    capability: 'read',
                    kind: 'query',
                    status: 'enabled',
                    maturity: 'verified',
                    parameters: [],
                    fields: [
                      { name: 'shift', type: 'string', meaning: '班次' },
                      { name: 'output', type: 'number', meaning: '产出' },
                      { name: 'yield_pct', type: 'number', meaning: '良率' },
                    ],
                  },
                  {
                    id: 'adjust_order',
                    label: '修改工单排程（写操作）',
                    capability: 'write',
                    kind: 'write',
                    status: 'enabled',
                    parameters: [],
                  },
                ],
              },
            },
          });
        }

        if (name === 'world.observe') {
          return send({
            structuredContent: {
              ok: true,
              protocol_version: 1,
              objects: [
                {
                  ref: { type: 'work_order', id: 'WO-1001' },
                  state: { work_order_no: 'WO-1001', qty: 1200, status: 'running' },
                  observed_at: '2026-12-27T08:00:00Z',
                  source: 'loopback_mes',
                },
              ],
              as_of: '2026-12-27T08:00:00Z',
              cursor: null,
              consistency: 'consistent',
              clock: '2026-12-27T08:00:00Z',
              truncated: false,
            },
          });
        }

        if (name === 'world.query') {
          const op = args.operation;
          if (op === 'spc_series') {
            return send({
              structuredContent: {
                ok: true,
                protocol_version: 1,
                operation: op,
                as_of: '2026-12-27T08:05:00Z',
                time_base: 'rfc3339',
                truncated: true,
                data: { items: SPC_ROWS, has_more: true, total: 120 },
              },
            });
          }
          if (op === 'temp_strength') {
            return send({
              structuredContent: {
                ok: true,
                protocol_version: 1,
                operation: op,
                as_of: '2026-12-27T08:05:00Z',
                time_base: 'rfc3339',
                truncated: false,
                data: { items: SCATTER_ROWS },
              },
            });
          }
          if (op === 'shift_output') {
            return send({
              structuredContent: {
                ok: true,
                protocol_version: 1,
                operation: op,
                as_of: '2026-12-27T08:05:00Z',
                time_base: 'rfc3339',
                truncated: false,
                data: { items: COMBO_ROWS },
              },
            });
          }
        }
      }

      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id ?? null, error: { code: -32601, message: 'unknown method' } }));
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}/mcp`,
        calls,
        close: () =>
          new Promise<void>((res) => {
            server.closeAllConnections?.();
            server.close(() => res());
          }),
      });
    });
  });
}

describe('声明式桌面 E2E（回环真实 MCP HTTP World 协议）', () => {
  let mcp: { url: string; close: () => Promise<void>; calls: string[] };
  let appServer: http.Server;
  let apiBase = '';
  let tmpDir = '';
  let registry: WorldRegistry;
  let caller: McpHttpCaller;

  before(async () => {
    mcp = await startLoopbackMcpWorld();
    caller = await McpHttpCaller.connect(mcp.url, { token: TEST_TOKEN });
    registry = new WorldRegistry();
    registry.register({
      worldId: 'mes_loopback',
      label: '回环测试 MES',
      backend: new McpWorldClient(caller),
      domain: 'manufacturing',
    });

    tmpDir = mkdtempSync(join(tmpdir(), 'ap-decl-e2e-'));
    const store = new DesktopStore(join(tmpDir, 'desktops.json'));

    const app = express();
    app.use('/api/desktops', desktopRouter({ store, registry }));
    await new Promise<void>((resolve) => {
      appServer = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = appServer.address() as { port: number };
    apiBase = `http://127.0.0.1:${addr.port}/api/desktops`;
  });

  after(async () => {
    appServer.closeAllConnections?.();
    await new Promise<void>((resolve) => appServer.close(() => resolve()));
    await caller.close().catch(() => {});
    await mcp.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('走通 Worlds → Derive → Validate（含拒绝 XSS/写操作）→ 真实 HTTP Preview Invoke → DeclarativeDesktopView SSR', async () => {
    // 1. 列出已连接世界
    const worldsRes = await fetch(`${apiBase}/worlds`);
    assert.equal(worldsRes.status, 200);
    const worldsBody = await worldsRes.json() as { worlds: Array<{ worldId: string; operations: Array<{ id: string; kind: string }> }> };
    const w = worldsBody.worlds.find((x) => x.worldId === 'mes_loopback');
    assert.ok(w, `应通过真实 MCP HTTP 握手发现回环世界: ${JSON.stringify(worldsBody)}`);
    assert.ok(w.operations.some((o) => o.id === 'spc_series'), `缺少 spc_series: ${JSON.stringify(w)}`);

    // 2. 获取 Taste 规则接口
    const tasteRes = await fetch(`${apiBase}/taste-rules`);
    assert.equal(tasteRes.status, 200);

    // 3. 从蓝图派生声明式布局清单
    const bp = createDefaultBlueprint({
      goal: {
        summary: '产线质量与产出综合监控',
        scopeHint: '回环 MES · 实时只读',
        audience: 'quality_eng',
        decision: 'process_stability',
        targetIntents: [],
        questions: [
          { id: 'q_spc', question: '关键尺寸是否失控？', stage: 'signal', priority: 1, required: true, alignmentIds: ['a_spc'] },
          { id: 'q_hist', question: '尺寸分布是否偏态？', stage: 'cause', priority: 2, required: false, alignmentIds: ['a_hist'] },
          { id: 'q_scatter', question: '工艺温度与强度是否相关？', stage: 'cause', priority: 3, required: false, alignmentIds: ['a_scatter'] },
          { id: 'q_combo', question: '各班次产出与良率如何？', stage: 'detail', priority: 4, required: false, alignmentIds: ['a_combo'] },
        ],
      },
      profiles: [],
      tasteRules: [],
    });
    bp.alignment.rows = [
      {
        id: 'a_spc',
        questionId: 'q_spc',
        question: '关键尺寸是否失控？',
        stage: 'signal',
        status: 'ready',
        source: {
          worldId: 'mes_loopback',
          operationId: 'spc_series',
          path: 'data.items',
          blockType: 'list',
          trialState: 'ok',
          partialCoverage: true,
        },
        component: {
          kind: 'spc_control',
          title: '关键尺寸 SPC 控制图',
          span: 6,
          blockId: 'blk_spc',
          slots: { label: 'seq', value: 'value', limit: 'ucl' },
        },
        notes: ['超过 UCL 标红提示'],
        resolutions: [],
      },
      {
        id: 'a_hist',
        questionId: 'q_hist',
        question: '尺寸分布是否偏态？',
        stage: 'cause',
        status: 'ready',
        source: {
          worldId: 'mes_loopback',
          operationId: 'spc_series',
          path: 'data.items',
          blockType: 'list',
          trialState: 'ok',
        },
        component: {
          kind: 'histogram',
          title: '尺寸分布直方图',
          span: 6,
          blockId: 'blk_hist',
          slots: { value: 'value' },
        },
        notes: [],
        resolutions: [],
      },
      {
        id: 'a_scatter',
        questionId: 'q_scatter',
        question: '工艺温度与强度是否相关？',
        stage: 'cause',
        status: 'ready',
        source: {
          worldId: 'mes_loopback',
          operationId: 'temp_strength',
          path: 'data.items',
          blockType: 'list',
          trialState: 'ok',
        },
        component: {
          kind: 'scatter',
          title: '温度与强度相关性',
          span: 6,
          blockId: 'blk_scatter',
          slots: { label: 'lot', x: 'temp', y: 'strength' },
        },
        notes: [],
        resolutions: [],
      },
      {
        id: 'a_combo',
        questionId: 'q_combo',
        question: '各班次产出与良率如何？',
        stage: 'detail',
        status: 'ready',
        source: {
          worldId: 'mes_loopback',
          operationId: 'shift_output',
          path: 'data.items',
          blockType: 'list',
          trialState: 'ok',
        },
        component: {
          kind: 'combo',
          title: '班次产出与良率组合图',
          span: 6,
          blockId: 'blk_combo',
          slots: { label: 'shift', value: 'output', series: ['yield_pct'] },
        },
        notes: [],
        resolutions: [],
      },
    ];
    bp.alignment.suggestedRows = [
      { cells: [{ alignmentId: 'a_spc', span: 6 }, { alignmentId: 'a_hist', span: 6 }] },
      { cells: [{ alignmentId: 'a_scatter', span: 6 }, { alignmentId: 'a_combo', span: 6 }] },
    ];

    const deriveRes = await fetch(`${apiBase}/layout-manifest/derive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blueprint: bp, title: '产线质量与产出综合监控', refresh: '60s' }),
    });
    assert.equal(deriveRes.status, 200);
    const derived = await deriveRes.json() as { layoutManifest: DesktopLayoutManifest; desktopManifest: DesktopManifest };
    assert.equal(derived.layoutManifest.rows.length, 2);
    assert.equal(derived.desktopManifest.operations.every((op) => op.access === 'read'), true);

    // 4. 校验合法清单通过；校验注入 XSS / 外部 URL / 写操作被服务端拒绝
    const validRes = await fetch(`${apiBase}/layout-manifest/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ layoutManifest: derived.layoutManifest }),
    });
    assert.equal(validRes.status, 200);
    const validBody = await validRes.json() as { ok: boolean; errors: string[] };
    assert.equal(validBody.ok, true, `合法清单应通过校验: ${validBody.errors.join('; ')}`);

    const badLayout: DesktopLayoutManifest = {
      ...derived.layoutManifest,
      title: '<script>alert(1)</script>https://evil.example',
      sources: [
        ...derived.layoutManifest.sources,
        {
          id: 'src_write',
          binding: 'adjust_order',
          worldId: 'mes_loopback',
          operationId: 'adjust_order',
          label: '写操作',
          path: 'data.items',
          params: {},
          refresh: 'manual',
        },
      ],
    };
    const invalidRes = await fetch(`${apiBase}/layout-manifest/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ layoutManifest: badLayout }),
    });
    const invalidBody = await invalidRes.json() as { ok: boolean; errors: string[] };
    assert.equal(invalidBody.ok, false);
    assert.ok(invalidBody.errors.some((e) => e.includes('HTML') || e.includes('URL')));
    assert.ok(invalidBody.errors.some((e) => e.includes('写操作')));

    // 5. 通过真实 /preview-invoke 拉取全部只读数据源回包
    const payloads: Record<string, { ok: boolean; data?: unknown; truncated?: boolean; time_context?: { business_as_of?: string } }> = {};
    for (const src of derived.layoutManifest.sources) {
      const invokeRes = await fetch(`${apiBase}/preview-invoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          manifest: derived.desktopManifest,
          bindingId: src.binding,
          params: {},
          runSessionId: 'e2e_session_1',
        }),
      });
      assert.equal(invokeRes.status, 200, `source ${src.binding} invoke failed`);
      const invokeBody = await invokeRes.json() as {
        ok: boolean;
        data?: unknown;
        as_of?: string;
        truncated?: boolean;
        error?: string;
      };
      assert.equal(invokeBody.ok, true, `source ${src.binding} returned error: ${invokeBody.error}`);
      payloads[src.id] = {
        ok: true,
        data: invokeBody.data,
        truncated: invokeBody.truncated,
        time_context: invokeBody.as_of ? { business_as_of: invokeBody.as_of } : undefined,
      };
    }

    assert.ok(mcp.calls.includes('world.query:spc_series'));
    assert.ok(mcp.calls.includes('world.query:temp_strength'));
    assert.ok(mcp.calls.includes('world.query:shift_output'));

    // 6. 用真实 HTTP 回包渲染宿主声明式组件（零 iframe / 零 script）
    const html = renderToStaticMarkup(
      React.createElement(DeclarativeDesktopView, {
        layout: derived.layoutManifest,
        sourcePayloads: payloads,
      }),
    );

    assert.ok(!html.includes('<iframe'), '渲染输出绝不能包含 iframe');
    assert.ok(!html.includes('<script'), '渲染输出绝不能包含 script');
    assert.ok(html.includes('data-ap-declarative="true"'));
    assert.ok(html.includes('关键尺寸 SPC 控制图'));
    assert.ok(html.includes('SPC 控制图'));
    assert.ok(html.includes('失控') || html.includes('超'), '应标注 SPC 失控点');
    assert.ok(html.includes('分布直方图'));
    assert.ok(html.includes('散点相关性图'));
    assert.ok(html.includes('r='), '散点图应显示皮尔逊相关系数 r');
    assert.ok(html.includes('柱折组合图'));
    assert.ok(html.includes('2026-12-27T08:05:00Z'), '应诚实展示观测时间戳');
    assert.ok(html.includes('仅部分数据') || html.includes('还有更多') || html.includes('截断'), '应诚实展示部分数据提示');
  });
});
