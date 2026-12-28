/**
 * 面向「精益生产工程师」与「质量管控工程师」两类角色的工作桌面端到端复测：
 *
 * 诚实说明：当前容器未配置外部生产 World MCP 地址/令牌（无 .agentpod_worlds.json / MOM 环境变量），
 * 因此本测试在 127.0.0.1 启动两个真实的 MCP Streamable HTTP v1.2 回环世界服务（lean_mes / qms_loopback），
 * 各自完整走通：
 *   1. McpHttpCaller.connect() 真实 HTTP 握手与 Bearer 鉴权（initialize → notifications/initialized → tools/list）
 *   2. McpWorldClient + WorldRegistry 解码 v1.2 World Card（全部只读操作 + 故意混入写操作确认拦截）
 *   3. profileDataSource() + evaluateComponentEligibility() 验证字段语义角色推导与组件资格矩阵
 *   4. createDefaultBlueprint() → POST /blueprint/validate → POST /layout-manifest/derive
 *      → POST /layout-manifest/validate → POST /preview-invoke（真实 HTTP 回包）
 *   5. DeclarativeDesktopView SSR 渲染验证（真实指标、图型、时间戳、零 iframe / 零 script）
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
import {
  buildDataSourceProfile,
  evaluateComponentEligibility,
  type DataSourceProfile,
} from '../src/shared/desktopEligibility.ts';
import {
  createDefaultBlueprint,
  recommendDisplayDefaults,
  type AlignmentRow,
} from '../src/shared/desktopBlueprint.ts';
import type { DesktopLayoutManifest } from '../src/shared/desktopLayoutManifest.ts';
import type { DesktopManifest, DesktopWorldOption } from '../src/shared/desktopTypes.ts';
import { DeclarativeDesktopView } from '../src/components/DeclarativeDesktopView.tsx';

const LEAN_TOKEN = 'loopback_lean_token_2026';
const QMS_TOKEN = 'loopback_qms_token_2026';

// ---------------- 精益生产回环数据源（lean_mes） ----------------
const LEAN_VSM_STEPS = [
  { step_order: 1, step_name: '下料', process_min: 3.5, wait_min: 18, move_min: 2.0, wip: 24, count: 120 },
  { step_order: 2, step_name: '冲压', process_min: 4.2, wait_min: 45, move_min: 3.0, wip: 60, count: 118 },
  { step_order: 3, step_name: '焊接', process_min: 6.8, wait_min: 62, move_min: 2.5, wip: 84, count: 115 },
  { step_order: 4, step_name: '装配', process_min: 5.0, wait_min: 28, move_min: 1.5, wip: 32, count: 114 },
  { step_order: 5, step_name: '测试', process_min: 2.5, wait_min: 10, move_min: 1.0, wip: 12, count: 113 },
];

const LEAN_DOWNTIME_LOSSES = [
  { reason: '换模调试', detail: 'SMED 未达标', loss_min: 145, station: '冲压-01' },
  { reason: '缺料待工', detail: '上游 WIP 断流', loss_min: 92, station: '焊接-02' },
  { reason: '夹具松动', detail: '定位销磨损', loss_min: 54, station: '焊接-01' },
  { reason: '传感器报警', detail: '误触发', loss_min: 28, station: '装配-03' },
  { reason: '首检等待', detail: '检验员在途', loss_min: 19, station: '测试-01' },
];

const LEAN_MACHINE_STATES = [
  { machine: '冲压-01', state: 'run', start_time: '2026-12-27T08:00:00Z', end_time: '2026-12-27T09:40:00Z' },
  { machine: '冲压-01', state: 'down', start_time: '2026-12-27T09:40:00Z', end_time: '2026-12-27T10:15:00Z' },
  { machine: '冲压-01', state: 'run', start_time: '2026-12-27T10:15:00Z', end_time: '2026-12-27T12:00:00Z' },
  { machine: '焊接-02', state: 'run', start_time: '2026-12-27T08:00:00Z', end_time: '2026-12-27T09:10:00Z' },
  { machine: '焊接-02', state: 'wait', start_time: '2026-12-27T09:10:00Z', end_time: '2026-12-27T09:50:00Z' },
  { machine: '焊接-02', state: 'run', start_time: '2026-12-27T09:50:00Z', end_time: '2026-12-27T12:00:00Z' },
];

const LEAN_WIP_ORDERS = [
  { order_no: 'WO-2026-101', step_name: '焊接', wip_qty: 48, queue_min: 62, takt_gap_sec: 14.5 },
  { order_no: 'WO-2026-102', step_name: '冲压', wip_qty: 36, queue_min: 45, takt_gap_sec: 6.2 },
  { order_no: 'WO-2026-103', step_name: '装配', wip_qty: 20, queue_min: 28, takt_gap_sec: -2.0 },
];

// ---------------- 质量管控回环数据源（qms_loopback） ----------------
const QMS_SPC_ROWS = [
  { seq: 1, dim_value: 10.02, lsl: 9.5, usl: 10.5, lcl: 9.7, ucl: 10.3 },
  { seq: 2, dim_value: 9.98, lsl: 9.5, usl: 10.5, lcl: 9.7, ucl: 10.3 },
  { seq: 3, dim_value: 10.08, lsl: 9.5, usl: 10.5, lcl: 9.7, ucl: 10.3 },
  { seq: 4, dim_value: 10.11, lsl: 9.5, usl: 10.5, lcl: 9.7, ucl: 10.3 },
  { seq: 5, dim_value: 10.42, lsl: 9.5, usl: 10.5, lcl: 9.7, ucl: 10.3 }, // 超出 UCL
  { seq: 6, dim_value: 10.05, lsl: 9.5, usl: 10.5, lcl: 9.7, ucl: 10.3 },
  { seq: 7, dim_value: 9.94, lsl: 9.5, usl: 10.5, lcl: 9.7, ucl: 10.3 },
  { seq: 8, dim_value: 10.01, lsl: 9.5, usl: 10.5, lcl: 9.7, ucl: 10.3 },
];

const QMS_DEFECT_ROWS = [
  { defect_type: '尺寸超差', detail: '孔径偏大', defect_qty: 42, process: '精铣' },
  { defect_type: '表面划伤', detail: '周转碰撞', defect_qty: 29, process: '搬运' },
  { defect_type: '虚焊', detail: '电流偏低', defect_qty: 16, process: '焊接' },
  { defect_type: '毛刺', detail: '刀具钝化', defect_qty: 11, process: '冲压' },
];

const QMS_CORR_ROWS = [
  { lot_no: 'L-01', temp_c: 185, strength_mpa: 44.2 },
  { lot_no: 'L-02', temp_c: 192, strength_mpa: 49.0 },
  { lot_no: 'L-03', temp_c: 200, strength_mpa: 54.6 },
  { lot_no: 'L-04', temp_c: 208, strength_mpa: 60.1 },
  { lot_no: 'L-05', temp_c: 215, strength_mpa: 65.8 },
];

const QMS_SHIFT_FPY = [
  { shift: '早班', inspect_qty: 1240, fpy_pct: 97.6 },
  { shift: '中班', inspect_qty: 1190, fpy_pct: 95.8 },
  { shift: '晚班', inspect_qty: 1020, fpy_pct: 93.4 },
];

interface LoopbackWorldSpec {
  worldId: string;
  token: string;
  system: string;
  label: string;
  domainId: string;
  domainLabel: string;
  identifiers: Array<{ kind: string; label: string; object_types: string[]; field: string }>;
  operations: Array<Record<string, unknown>>;
  queryHandlers: Record<string, { data: unknown; asOf: string; truncated?: boolean }>;
}

function startLoopbackWorld(spec: LoopbackWorldSpec): Promise<{ url: string; close: () => Promise<void>; calls: string[] }> {
  const calls: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${spec.token}`) {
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
          serverInfo: { name: spec.system, version: '1.0.0' },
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
        const op = String(args.operation ?? '');
        calls.push(`${name}:${op}`);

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
                card_revision: 'rev-role-e2e-1',
                domain: { id: spec.domainId, label: spec.domainLabel },
                source: { system: spec.system, label: spec.label, instance: spec.worldId, version: '1.0', mapping_version: '1.0' },
                identifiers: spec.identifiers,
                operations: spec.operations,
              },
            },
          });
        }

        if (name === 'world.query') {
          const hit = spec.queryHandlers[op];
          if (hit) {
            return send({
              structuredContent: {
                ok: true,
                protocol_version: 1,
                operation: op,
                as_of: hit.asOf,
                time_base: 'rfc3339',
                truncated: Boolean(hit.truncated),
                data: hit.data,
              },
            });
          }
          return send({
            structuredContent: {
              ok: false,
              error: { code: 'UNKNOWN_OPERATION', message: `未知查询: ${op}` },
            },
          });
        }

        return send({ structuredContent: { ok: true, objects: [] } });
      }

      send({ error: 'unsupported' });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}/mcp`,
        calls,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

describe('精益生产工程师 & 质量管控工程师工作桌面端到端复测（真实 MCP HTTP 回环）', () => {
  let tmpDir = '';
  let leanMcp: Awaited<ReturnType<typeof startLoopbackWorld>>;
  let qmsMcp: Awaited<ReturnType<typeof startLoopbackWorld>>;
  let leanCaller: McpHttpCaller;
  let qmsCaller: McpHttpCaller;
  let appServer: http.Server;
  let apiBase = '';

  before(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'agentpod-role-desktops-'));

    leanMcp = await startLoopbackWorld({
      worldId: 'lean_mes',
      token: LEAN_TOKEN,
      system: 'loopback_lean_mes',
      label: '精益生产 MES（回环）',
      domainId: 'production_execution',
      domainLabel: '生产执行与精益',
      identifiers: [{ kind: 'work_order', label: '工单号', object_types: ['work_order'], field: 'order_no' }],
      operations: [
        {
          id: 'vsm_steps',
          label: '工序价值流快照',
          capability: 'read',
          kind: 'query',
          status: 'enabled',
          maturity: 'verified',
          parameters: [],
          fields: [
            { name: 'data.items', type: 'array', meaning: '工序价值流列表' },
            { name: 'data.items.step_order', type: 'integer', meaning: '工序顺序' },
            { name: 'data.items.step_name', type: 'string', meaning: '工序名称' },
            { name: 'data.items.process_min', type: 'number', unit: 'min', meaning: '加工时间' },
            { name: 'data.items.wait_min', type: 'number', unit: 'min', meaning: '等待时间' },
            { name: 'data.items.move_min', type: 'number', unit: 'min', meaning: '搬运时间' },
            { name: 'data.items.wip', type: 'number', unit: 'pcs', meaning: '在制数量' },
            { name: 'data.items.count', type: 'number', unit: 'pcs', meaning: '经过数量' },
          ],
        },
        {
          id: 'downtime_losses',
          label: '停机与损失明细',
          capability: 'read',
          kind: 'query',
          status: 'enabled',
          maturity: 'verified',
          parameters: [],
          fields: [
            { name: 'data.items', type: 'array', meaning: '损失事件列表' },
            { name: 'data.items.reason', type: 'string', meaning: '损失原因分类' },
            { name: 'data.items.detail', type: 'string', meaning: '细分原因' },
            { name: 'data.items.loss_min', type: 'number', unit: 'min', meaning: '损失时长' },
            { name: 'data.items.station', type: 'string', meaning: '工位编码' },
          ],
        },
        {
          id: 'equipment_states',
          label: '设备状态时间区间',
          capability: 'read',
          kind: 'query',
          status: 'enabled',
          maturity: 'verified',
          parameters: [],
          fields: [
            { name: 'data.items', type: 'array', meaning: '设备状态区间' },
            { name: 'data.items.machine', type: 'string', meaning: '设备名称' },
            { name: 'data.items.state', type: 'string', enum: ['run', 'wait', 'down'], meaning: '运行状态' },
            { name: 'data.items.start_time', type: 'datetime', meaning: '开始时刻' },
            { name: 'data.items.end_time', type: 'datetime', meaning: '结束时刻' },
          ],
        },
        {
          id: 'wip_orders',
          label: '瓶颈在制工单',
          capability: 'read',
          kind: 'query',
          status: 'enabled',
          maturity: 'verified',
          parameters: [],
          fields: [
            { name: 'data.items', type: 'array', meaning: '在制工单列表' },
            { name: 'data.items.order_no', type: 'string', identifier_kind: 'work_order', meaning: '工单号' },
            { name: 'data.items.step_name', type: 'string', meaning: '所在工序' },
            { name: 'data.items.wip_qty', type: 'number', unit: 'pcs', meaning: '在制数量' },
            { name: 'data.items.queue_min', type: 'number', unit: 'min', meaning: '排队时长' },
            { name: 'data.items.takt_gap_sec', type: 'number', unit: 's', meaning: '节拍偏差' },
          ],
        },
        {
          id: 'rebalance_line',
          label: '产线平衡写操作（应被拦截）',
          capability: 'write',
          kind: 'write',
          status: 'enabled',
          maturity: 'verified',
          parameters: [],
          fields: [],
        },
      ],
      queryHandlers: {
        vsm_steps: { data: { items: LEAN_VSM_STEPS, takt_minutes: 4.5 }, asOf: '2026-12-27T12:00:00Z' },
        downtime_losses: { data: { items: LEAN_DOWNTIME_LOSSES }, asOf: '2026-12-27T12:00:00Z' },
        equipment_states: { data: { items: LEAN_MACHINE_STATES }, asOf: '2026-12-27T12:00:00Z' },
        wip_orders: { data: { items: LEAN_WIP_ORDERS }, asOf: '2026-12-27T12:00:00Z', truncated: true },
      },
    });

    qmsMcp = await startLoopbackWorld({
      worldId: 'qms_loopback',
      token: QMS_TOKEN,
      system: 'loopback_qms',
      label: '质量管控 QMS（回环）',
      domainId: 'quality_management',
      domainLabel: '质量管控',
      identifiers: [{ kind: 'lot', label: '批次号', object_types: ['work_order'], field: 'lot_no' }],
      operations: [
        {
          id: 'spc_dimensions',
          label: '关键尺寸 SPC 实测',
          capability: 'read',
          kind: 'query',
          status: 'enabled',
          maturity: 'verified',
          parameters: [],
          fields: [
            { name: 'data.items', type: 'array', meaning: 'SPC 测量序列' },
            { name: 'data.items.seq', type: 'integer', meaning: '样本序号' },
            { name: 'data.items.dim_value', type: 'number', unit: 'mm', meaning: '实测尺寸' },
            { name: 'data.items.ucl', type: 'number', unit: 'mm', meaning: '控制上限' },
            { name: 'data.items.lcl', type: 'number', unit: 'mm', meaning: '控制下限' },
            { name: 'data.items.usl', type: 'number', unit: 'mm', meaning: '规格上限' },
            { name: 'data.items.lsl', type: 'number', unit: 'mm', meaning: '规格下限' },
          ],
        },
        {
          id: 'defect_records',
          label: '不良缺陷分类',
          capability: 'read',
          kind: 'query',
          status: 'enabled',
          maturity: 'verified',
          parameters: [],
          fields: [
            { name: 'data.items', type: 'array', meaning: '不良分类统计' },
            { name: 'data.items.defect_type', type: 'string', meaning: '缺陷类别' },
            { name: 'data.items.detail', type: 'string', meaning: '缺陷细分' },
            { name: 'data.items.defect_qty', type: 'number', unit: 'pcs', meaning: '不良数量' },
            { name: 'data.items.process', type: 'string', meaning: '检出工序' },
          ],
        },
        {
          id: 'process_corr',
          label: '烧结温度与抗拉强度',
          capability: 'read',
          kind: 'query',
          status: 'enabled',
          maturity: 'verified',
          parameters: [],
          fields: [
            { name: 'data.items', type: 'array', meaning: '工艺相关性样本' },
            { name: 'data.items.lot_no', type: 'string', identifier_kind: 'lot', meaning: '批次号' },
            { name: 'data.items.temp_c', type: 'number', unit: '℃', meaning: '烧结温度' },
            { name: 'data.items.strength_mpa', type: 'number', unit: 'MPa', meaning: '抗拉强度' },
          ],
        },
        {
          id: 'shift_fpy',
          label: '班次送检与直通率',
          capability: 'read',
          kind: 'query',
          status: 'enabled',
          maturity: 'verified',
          parameters: [],
          fields: [
            { name: 'data.items', type: 'array', meaning: '班次直通率统计' },
            { name: 'data.items.shift', type: 'string', meaning: '班次' },
            { name: 'data.items.inspect_qty', type: 'number', unit: 'pcs', meaning: '送检数量' },
            { name: 'data.items.fpy_pct', type: 'number', unit: '%', meaning: '一次直通率' },
          ],
        },
        {
          id: 'quarantine_lot',
          label: '批次冻结写操作（应被拦截）',
          capability: 'write',
          kind: 'write',
          status: 'enabled',
          maturity: 'verified',
          parameters: [],
          fields: [],
        },
      ],
      queryHandlers: {
        spc_dimensions: { data: { items: QMS_SPC_ROWS }, asOf: '2026-12-27T12:05:00Z' },
        defect_records: { data: { items: QMS_DEFECT_ROWS }, asOf: '2026-12-27T12:05:00Z' },
        process_corr: { data: { items: QMS_CORR_ROWS }, asOf: '2026-12-27T12:05:00Z' },
        shift_fpy: { data: { items: QMS_SHIFT_FPY }, asOf: '2026-12-27T12:05:00Z' },
      },
    });

    leanCaller = await McpHttpCaller.connect(leanMcp.url, { token: LEAN_TOKEN });
    qmsCaller = await McpHttpCaller.connect(qmsMcp.url, { token: QMS_TOKEN });

    const registry = new WorldRegistry();
    registry.register({
      worldId: 'lean_mes',
      label: '精益生产 MES（回环）',
      backend: new McpWorldClient(leanCaller),
      domain: 'production_execution',
    });
    registry.register({
      worldId: 'qms_loopback',
      label: '质量管控 QMS（回环）',
      backend: new McpWorldClient(qmsCaller),
      domain: 'quality_management',
    });

    const store = new DesktopStore(join(tmpDir, 'desktops.json'));
    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use('/api/desktops', desktopRouter({ store, registry }));

    await new Promise<void>((resolve) => {
      appServer = app.listen(0, '127.0.0.1', () => {
        const addr = appServer.address() as { port: number };
        apiBase = `http://127.0.0.1:${addr.port}/api/desktops`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => {
      appServer.closeAllConnections?.();
      appServer.close(() => resolve());
    });
    await leanCaller.close();
    await qmsCaller.close();
    await leanMcp.close();
    await qmsMcp.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('例 1：精益生产工程师（process_eng / flow_diagnosis）完整端到端链路与价值流渲染', async () => {
    // 1. 发现真实回环世界并画像
    const worldsRes = await fetch(`${apiBase}/worlds`);
    assert.equal(worldsRes.status, 200);
    const worldsBody = (await worldsRes.json()) as { worlds: DesktopWorldOption[] };
    const leanWorld = worldsBody.worlds.find((w) => w.worldId === 'lean_mes');
    assert.ok(leanWorld, '应发现精益生产世界 lean_mes');

    // 验证字段语义画像与组件资格矩阵（排除写操作；通过真实接口取回完整字段定义）
    const readOps = leanWorld.operations.filter((o) => o.kind === 'query' && o.status === 'enabled');
    const fullLeanOps = await Promise.all(
      readOps.map(async (op) => {
        const res = await fetch(`${apiBase}/worlds/${leanWorld.worldId}/operations/${op.id}`);
        assert.equal(res.status, 200);
        const body = (await res.json()) as { operation: typeof op };
        return body.operation;
      }),
    );
    const profiles: DataSourceProfile[] = fullLeanOps.map((op) =>
      buildDataSourceProfile(leanWorld.worldId, op, { verified: true }),
    );
    const vsmProfile = profiles.find((p) => p.operationId === 'vsm_steps');
    assert.ok(vsmProfile);
    const vsmElig = evaluateComponentEligibility(vsmProfile).find((e) => e.kind === 'vsm');
    assert.equal(vsmElig?.status, 'eligible', '价值流数据源应自动判定 VSM 组件可用');
    assert.equal(vsmElig?.verifiableInHost, true);
    const barElig = evaluateComponentEligibility(vsmProfile).find((e) => e.kind === 'bar');
    assert.equal(barElig?.verifiableInHost, false, 'bar 仍应如实标注尚未纳入宿主核验');

    // 2. 验证角色默认推荐：process_eng → compact 字号 / dense 密度 / teal 强调色 / process_diagnosis 骨架
    const defaults = recommendDisplayDefaults('process_eng', 'flow_diagnosis');
    assert.equal(defaults.layout.presetId, 'process_diagnosis');
    assert.equal(defaults.typography.scale, 'compact');
    assert.equal(defaults.typography.density, 'dense');
    assert.equal(defaults.style.accent, 'teal');

    // 3. 构建精益生产工程师蓝图
    const bp = createDefaultBlueprint({
      goal: {
        summary: '产线价值流瓶颈与损失诊断桌面',
        scopeHint: '回环精益 MES · 只读实测',
        audience: 'process_eng',
        decision: 'flow_diagnosis',
        targetIntents: [],
        questions: [
          { id: 'q_vsm', question: '哪道工序等待时间最长、拉低整体增值比？', stage: 'signal', priority: 1, required: true, alignmentIds: ['a_vsm'] },
          { id: 'q_loss', question: '当班停机损失的前几大主因是什么？', stage: 'cause', priority: 2, required: true, alignmentIds: ['a_loss'] },
          { id: 'q_state', question: '关键瓶颈设备的开停与待料区间如何？', stage: 'signal', priority: 3, required: false, alignmentIds: ['a_state'] },
          { id: 'q_wip', question: '哪些在制工单正在瓶颈工序排队积压？', stage: 'detail', priority: 4, required: false, alignmentIds: ['a_wip'] },
        ],
      },
      profiles,
      tasteRules: [],
    });

    const rows: AlignmentRow[] = [
      {
        id: 'a_vsm',
        questionId: 'q_vsm',
        question: '哪道工序等待时间最长、拉低整体增值比？',
        stage: 'signal',
        status: 'ready',
        source: { worldId: 'lean_mes', operationId: 'vsm_steps', path: 'data.items', blockType: 'list', trialState: 'ok' },
        component: {
          kind: 'vsm',
          title: '端到端工序价值流（VSM）',
          span: 12,
          blockId: 'blk_vsm',
          slots: {
            label: 'step_name',
            process: 'process_min',
            wait: 'wait_min',
            move: 'move_min',
            wip: 'wip',
            count: 'count',
            order: 'step_order',
            takt: 'data.takt_minutes',
          },
        },
        notes: ['焊接等待 62 min 为主瓶颈'],
        resolutions: [],
      },
      {
        id: 'a_loss',
        questionId: 'q_loss',
        question: '当班停机损失的前几大主因是什么？',
        stage: 'cause',
        status: 'ready',
        source: { worldId: 'lean_mes', operationId: 'downtime_losses', path: 'data.items', blockType: 'list', trialState: 'ok' },
        component: {
          kind: 'pareto',
          title: '停机损失帕累托分析',
          span: 6,
          blockId: 'blk_loss',
          slots: { label: 'reason', value: 'loss_min', detail: 'detail' },
        },
        notes: [],
        resolutions: [],
      },
      {
        id: 'a_state',
        questionId: 'q_state',
        question: '关键瓶颈设备的开停与待料区间如何？',
        stage: 'signal',
        status: 'ready',
        source: { worldId: 'lean_mes', operationId: 'equipment_states', path: 'data.items', blockType: 'list', trialState: 'ok' },
        component: {
          kind: 'timeline',
          title: '瓶颈设备状态时间轴',
          span: 6,
          blockId: 'blk_state',
          slots: { label: 'machine', state: 'state', start: 'start_time', end: 'end_time' },
        },
        notes: [],
        resolutions: [],
      },
      {
        id: 'a_wip',
        questionId: 'q_wip',
        question: '哪些在制工单正在瓶颈工序排队积压？',
        stage: 'detail',
        status: 'ready',
        source: { worldId: 'lean_mes', operationId: 'wip_orders', path: 'data.items', blockType: 'list', trialState: 'ok', partialCoverage: true },
        component: {
          kind: 'table',
          title: '瓶颈在制工单明细',
          span: 12,
          blockId: 'blk_wip',
          slots: { columns: ['order_no', 'step_name', 'wip_qty', 'queue_min', 'takt_gap_sec'] },
        },
        notes: [],
        resolutions: [],
      },
    ];
    bp.alignment.rows = rows;
    bp.alignment.canGenerate = true;
    bp.alignment.blockingReasons = [];
    bp.alignment.suggestedRows = [
      { cells: [{ alignmentId: 'a_vsm', span: 12 }] },
      { cells: [{ alignmentId: 'a_loss', span: 6 }, { alignmentId: 'a_state', span: 6 }] },
      { cells: [{ alignmentId: 'a_wip', span: 12 }] },
    ];

    // 4. 服务端复核蓝图 → 派生布局清单 → 校验布局清单
    const bpCheckRes = await fetch(`${apiBase}/blueprint/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blueprint: bp }),
    });
    assert.equal(bpCheckRes.status, 200);
    const bpCheck = (await bpCheckRes.json()) as { ok: boolean; canGenerate: boolean; blockers: string[] };
    assert.equal(bpCheck.ok, true, `精益蓝图校验失败: ${bpCheck.blockers.join('; ')}`);
    assert.equal(bpCheck.canGenerate, true);

    const deriveRes = await fetch(`${apiBase}/layout-manifest/derive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blueprint: bp, title: '精益生产 · 价值流与瓶颈诊断台', refresh: '60s' }),
    });
    assert.equal(deriveRes.status, 200);
    const derived = (await deriveRes.json()) as {
      ok: boolean;
      layoutManifest: DesktopLayoutManifest;
      desktopManifest: DesktopManifest;
      errors: string[];
    };
    assert.equal(derived.ok, true, `精益清单派生失败: ${derived.errors.join('; ')}`);
    assert.equal(derived.layoutManifest.rows.length, 3);
    assert.equal(derived.layoutManifest.typography.scale, 'compact');
    assert.equal(derived.layoutManifest.typography.density, 'dense');
    assert.equal(derived.desktopManifest.operations.every((o) => o.access === 'read'), true);

    // 确认写操作会被校验拒绝
    const badRes = await fetch(`${apiBase}/layout-manifest/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        layoutManifest: {
          ...derived.layoutManifest,
          sources: [
            ...derived.layoutManifest.sources,
            { id: 'src_bad', binding: 'rebalance_line', worldId: 'lean_mes', operationId: 'rebalance_line', label: '写操作', path: 'data.items', params: {}, refresh: 'manual' },
          ],
        },
      }),
    });
    const badBody = (await badRes.json()) as { ok: boolean; errors: string[] };
    assert.equal(badBody.ok, false);
    assert.ok(badBody.errors.some((e) => e.includes('写操作') || e.includes('不存在')));

    // 5. 经 /preview-invoke 调用全部 4 个真实回环数据源
    const payloads: Record<string, { ok: boolean; data?: unknown; truncated?: boolean; time_context?: { business_as_of?: string } }> = {};
    for (const src of derived.layoutManifest.sources) {
      const invRes = await fetch(`${apiBase}/preview-invoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          manifest: derived.desktopManifest,
          bindingId: src.binding,
          params: {},
          runSessionId: 'lean_e2e_session',
        }),
      });
      assert.equal(invRes.status, 200);
      const invBody = (await invRes.json()) as { ok: boolean; data?: unknown; as_of?: string; truncated?: boolean; error?: string };
      assert.equal(invBody.ok, true, `lean source ${src.binding} error: ${invBody.error}`);
      payloads[src.id] = {
        ok: true,
        data: invBody.data,
        truncated: invBody.truncated,
        time_context: invBody.as_of ? { business_as_of: invBody.as_of } : undefined,
      };
    }

    assert.ok(leanMcp.calls.includes('world.query:vsm_steps'));
    assert.ok(leanMcp.calls.includes('world.query:downtime_losses'));
    assert.ok(leanMcp.calls.includes('world.query:equipment_states'));
    assert.ok(leanMcp.calls.includes('world.query:wip_orders'));

    // 6. 宿主 DeclarativeDesktopView 渲染断言
    const html = renderToStaticMarkup(
      React.createElement(DeclarativeDesktopView, { layout: derived.layoutManifest, sourcePayloads: payloads }),
    );
    assert.ok(!html.includes('<iframe'));
    assert.ok(!html.includes('<script'));
    assert.ok(html.includes('data-ap-scale="compact"'));
    assert.ok(html.includes('data-ap-density="dense"'));
    assert.ok(html.includes('精益生产 · 价值流与瓶颈诊断台'));
    assert.ok(html.includes('下料') && html.includes('焊接') && html.includes('测试'), 'VSM 应渲染完整工序');
    assert.ok(html.includes('换模调试'), '帕累托应渲染第一大停机主因');
    assert.ok(html.includes('冲压-01') && html.includes('焊接-02'), '时间轴应渲染设备泳道');
    assert.ok(html.includes('WO-2026-101'), '在制明细表应渲染真实工单号');
    assert.ok(html.includes('仅部分数据') || html.includes('截断') || html.includes('还有更多'), '应诚实提示截断覆盖');
  });

  it('例 2：质量管控工程师（quality_eng / process_stability）完整端到端链路与 SPC/直方图/散点/组合渲染', async () => {
    const worldsRes = await fetch(`${apiBase}/worlds`);
    const worldsBody = (await worldsRes.json()) as { worlds: DesktopWorldOption[] };
    const qmsWorld = worldsBody.worlds.find((w) => w.worldId === 'qms_loopback');
    assert.ok(qmsWorld, '应发现质量管控世界 qms_loopback');

    const readOps = qmsWorld.operations.filter((o) => o.kind === 'query' && o.status === 'enabled');
    const fullQmsOps = await Promise.all(
      readOps.map(async (op) => {
        const res = await fetch(`${apiBase}/worlds/${qmsWorld.worldId}/operations/${op.id}`);
        assert.equal(res.status, 200);
        const body = (await res.json()) as { operation: typeof op };
        return body.operation;
      }),
    );
    const profiles: DataSourceProfile[] = fullQmsOps.map((op) =>
      buildDataSourceProfile(qmsWorld.worldId, op, { verified: true }),
    );
    const spcProfile = profiles.find((p) => p.operationId === 'spc_dimensions');
    assert.ok(spcProfile);
    const spcElig = evaluateComponentEligibility(spcProfile).find((e) => e.kind === 'spc_control');
    assert.equal(spcElig?.status, 'eligible', 'SPC 数据源应自动判定 SPC 控制图可用');

    const defaults = recommendDisplayDefaults('quality_eng', 'process_stability');
    assert.equal(defaults.layout.presetId, 'process_diagnosis');
    assert.equal(defaults.typography.scale, 'standard');
    assert.equal(defaults.typography.density, 'comfortable');
    assert.equal(defaults.style.accent, 'teal');

    const bp = createDefaultBlueprint({
      goal: {
        summary: '关键尺寸 SPC 稳定性与不良归因台',
        scopeHint: '回环质量 QMS · 只读实测',
        audience: 'quality_eng',
        decision: 'process_stability',
        targetIntents: [],
        questions: [
          { id: 'q_spc', question: '关键尺寸是否出现超控制限失控点？', stage: 'signal', priority: 1, required: true, alignmentIds: ['a_spc'] },
          { id: 'q_hist', question: '关键尺寸分布是否偏态或贴近规格限？', stage: 'cause', priority: 2, required: false, alignmentIds: ['a_hist'] },
          { id: 'q_def', question: '当班主要不良缺陷 Top 原因是什么？', stage: 'cause', priority: 3, required: true, alignmentIds: ['a_def'] },
          { id: 'q_corr', question: '烧结温度与抗拉强度是否显著相关？', stage: 'cause', priority: 4, required: false, alignmentIds: ['a_corr'] },
          { id: 'q_fpy', question: '各班次送检规模与一次直通率变化趋势？', stage: 'detail', priority: 5, required: false, alignmentIds: ['a_fpy'] },
        ],
      },
      profiles,
      tasteRules: [],
    });

    bp.alignment.rows = [
      {
        id: 'a_spc',
        questionId: 'q_spc',
        question: '关键尺寸是否出现超控制限失控点？',
        stage: 'signal',
        status: 'ready',
        source: { worldId: 'qms_loopback', operationId: 'spc_dimensions', path: 'data.items', blockType: 'list', trialState: 'ok' },
        component: {
          kind: 'spc_control',
          title: '关键尺寸 SPC 控制图',
          span: 8,
          blockId: 'blk_qms_spc',
          slots: { label: 'seq', value: 'dim_value', limit: 'ucl' },
        },
        notes: ['S05 超出控制上限 10.30 mm'],
        resolutions: [],
      },
      {
        id: 'a_hist',
        questionId: 'q_hist',
        question: '关键尺寸分布是否偏态或贴近规格限？',
        stage: 'cause',
        status: 'ready',
        source: { worldId: 'qms_loopback', operationId: 'spc_dimensions', path: 'data.items', blockType: 'list', trialState: 'ok' },
        component: {
          kind: 'histogram',
          title: '关键尺寸分布直方图',
          span: 4,
          blockId: 'blk_qms_hist',
          slots: { value: 'dim_value', limit: 'usl' },
        },
        notes: [],
        resolutions: [],
      },
      {
        id: 'a_def',
        questionId: 'q_def',
        question: '当班主要不良缺陷 Top 原因是什么？',
        stage: 'cause',
        status: 'ready',
        source: { worldId: 'qms_loopback', operationId: 'defect_records', path: 'data.items', blockType: 'list', trialState: 'ok' },
        component: {
          kind: 'pareto',
          title: '不良缺陷帕累托图',
          span: 6,
          blockId: 'blk_qms_def',
          slots: { label: 'defect_type', value: 'defect_qty', detail: 'detail' },
        },
        notes: [],
        resolutions: [],
      },
      {
        id: 'a_corr',
        questionId: 'q_corr',
        question: '烧结温度与抗拉强度是否显著相关？',
        stage: 'cause',
        status: 'ready',
        source: { worldId: 'qms_loopback', operationId: 'process_corr', path: 'data.items', blockType: 'list', trialState: 'ok' },
        component: {
          kind: 'scatter',
          title: '烧结温度 × 抗拉强度相关性',
          span: 6,
          blockId: 'blk_qms_corr',
          slots: { label: 'lot_no', x: 'temp_c', y: 'strength_mpa' },
        },
        notes: [],
        resolutions: [],
      },
      {
        id: 'a_fpy',
        questionId: 'q_fpy',
        question: '各班次送检规模与一次直通率变化趋势？',
        stage: 'detail',
        status: 'ready',
        source: { worldId: 'qms_loopback', operationId: 'shift_fpy', path: 'data.items', blockType: 'list', trialState: 'ok' },
        component: {
          kind: 'combo',
          title: '班次送检数与一次直通率',
          span: 12,
          blockId: 'blk_qms_fpy',
          slots: { label: 'shift', value: 'inspect_qty', series: ['fpy_pct'] },
        },
        notes: [],
        resolutions: [],
      },
    ];
    bp.alignment.canGenerate = true;
    bp.alignment.blockingReasons = [];
    bp.alignment.suggestedRows = [
      { cells: [{ alignmentId: 'a_spc', span: 8 }, { alignmentId: 'a_hist', span: 4 }] },
      { cells: [{ alignmentId: 'a_def', span: 6 }, { alignmentId: 'a_corr', span: 6 }] },
      { cells: [{ alignmentId: 'a_fpy', span: 12 }] },
    ];

    const bpCheckRes = await fetch(`${apiBase}/blueprint/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blueprint: bp }),
    });
    const bpCheck = (await bpCheckRes.json()) as { ok: boolean; canGenerate: boolean; blockers: string[] };
    assert.equal(bpCheck.ok, true, `质量蓝图校验失败: ${bpCheck.blockers.join('; ')}`);

    const deriveRes = await fetch(`${apiBase}/layout-manifest/derive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blueprint: bp, title: '质量管控 · SPC 与不良归因工作台', refresh: '60s' }),
    });
    const derived = (await deriveRes.json()) as {
      ok: boolean;
      layoutManifest: DesktopLayoutManifest;
      desktopManifest: DesktopManifest;
      errors: string[];
    };
    assert.equal(derived.ok, true, `质量清单派生失败: ${derived.errors.join('; ')}`);
    // spc_control 与 histogram 共享同一 spc_dimensions 来源（4 个唯一只读来源）
    assert.equal(derived.layoutManifest.sources.length, 4);
    assert.equal(derived.layoutManifest.typography.scale, 'standard');
    assert.equal(derived.layoutManifest.typography.density, 'comfortable');

    // 确认批次冻结写操作被拒绝
    const badRes = await fetch(`${apiBase}/layout-manifest/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        layoutManifest: {
          ...derived.layoutManifest,
          sources: [
            ...derived.layoutManifest.sources,
            { id: 'src_bad', binding: 'quarantine_lot', worldId: 'qms_loopback', operationId: 'quarantine_lot', label: '写操作', path: 'data.items', params: {}, refresh: 'manual' },
          ],
        },
      }),
    });
    const badBody = (await badRes.json()) as { ok: boolean; errors: string[] };
    assert.equal(badBody.ok, false);
    assert.ok(badBody.errors.some((e) => e.includes('写操作') || e.includes('不存在')));

    const payloads: Record<string, { ok: boolean; data?: unknown; truncated?: boolean; time_context?: { business_as_of?: string } }> = {};
    for (const src of derived.layoutManifest.sources) {
      const invRes = await fetch(`${apiBase}/preview-invoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          manifest: derived.desktopManifest,
          bindingId: src.binding,
          params: {},
          runSessionId: 'qms_e2e_session',
        }),
      });
      assert.equal(invRes.status, 200);
      const invBody = (await invRes.json()) as { ok: boolean; data?: unknown; as_of?: string; truncated?: boolean; error?: string };
      assert.equal(invBody.ok, true, `qms source ${src.binding} error: ${invBody.error}`);
      payloads[src.id] = {
        ok: true,
        data: invBody.data,
        truncated: invBody.truncated,
        time_context: invBody.as_of ? { business_as_of: invBody.as_of } : undefined,
      };
    }

    assert.ok(qmsMcp.calls.includes('world.query:spc_dimensions'));
    assert.ok(qmsMcp.calls.includes('world.query:defect_records'));
    assert.ok(qmsMcp.calls.includes('world.query:process_corr'));
    assert.ok(qmsMcp.calls.includes('world.query:shift_fpy'));

    const html = renderToStaticMarkup(
      React.createElement(DeclarativeDesktopView, { layout: derived.layoutManifest, sourcePayloads: payloads }),
    );
    assert.ok(!html.includes('<iframe'));
    assert.ok(!html.includes('<script'));
    assert.ok(html.includes('data-ap-scale="standard"'));
    assert.ok(html.includes('data-ap-density="comfortable"'));
    assert.ok(html.includes('质量管控 · SPC 与不良归因工作台'));
    assert.ok(html.includes('SPC 控制图'));
    assert.ok(html.includes('失控') || html.includes('超'), 'SPC 应标出失控点 S05');
    assert.ok(html.includes('分布直方图'));
    assert.ok(html.includes('尺寸超差'), '不良帕累托应渲染第一大缺陷类别');
    assert.ok(html.includes('r='), '相关性散点图应输出相关系数 r');
    assert.ok(html.includes('柱折组合图'));
    assert.ok(html.includes('2026-12-27T12:05:00Z'));
  });
});
