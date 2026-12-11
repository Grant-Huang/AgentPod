/**
 * World Adapter 骨架测试：用假的 MCP 调用器验证 Registry 的统一约束。
 *  - 能力分档拦截（read_only 世界订阅 → 拒绝，且后端调用数为零）
 *  - 游标绑定世界（跨世界使用被拒，且后端调用数为零）
 *  - 来源返回坏结构 → INVALID_SOURCE_RESPONSE（不猜、不补）
 *  - 来源故障 → WORLD_UNAVAILABLE，不泄露原始文案、不回退其他世界
 *  - 映射表：工具名 / 参数 / 结果转换生效
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { McpWorldBackend, type McpToolCaller, WorldError, WorldRegistry } from '../server/world/index.ts';
import type { WorldCapabilities } from '../server/world/index.ts';

/** 假调用器：按工具名返回预设结果，并记录每次调用。 */
function fakeCaller(handlers: Record<string, (args: Record<string, unknown>) => unknown>) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const caller: McpToolCaller = {
    async callTool(name, args) {
      calls.push({ name, args });
      const h = handlers[name];
      if (!h) throw new Error('unknown tool');
      return h(args);
    },
    async close() {},
  };
  return { caller, calls };
}

const readOnlyCaps: WorldCapabilities = {
  accessMode: 'read_only',
  objectTypes: ['work_order'],
  eventKinds: [],
  snapshotConsistency: 'per_source',
  actions: [],
};
const eventedCaps: WorldCapabilities = { ...readOnlyCaps, accessMode: 'evented', eventKinds: ['order.updated'] };

const snapshot = (cursor: string | null) => ({
  objects: [{ ref: { type: 'work_order', id: 'WO-1' }, state: { status: 'blocked' }, observedAt: '2026-12-11T00:00:00Z' }],
  asOf: '2026-12-11T00:00:00Z',
  cursor,
  consistency: 'consistent',
});

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof WorldError, '应抛 WorldError');
    return e.code;
  }
  return 'NO_ERROR';
}

describe('WorldRegistry', () => {
  it('read_only 世界订阅被拒，且后端调用数为零', async () => {
    const { caller, calls } = fakeCaller({ obs: () => snapshot('c1') });
    const reg = new WorldRegistry();
    reg.register({
      worldId: 'a',
      label: 'A',
      backend: new McpWorldBackend(caller, { capabilities: readOnlyCaps, observe: { tool: 'obs' } }),
    });
    const r = await reg.observe('a', { selection: { type: 'work_order' } });
    assert.ok(r.cursor && r.cursor !== 'c1', '对外游标应是绑定世界后的不透明值');
    calls.length = 0;
    assert.equal(await code(reg.subscribe('a', { cursor: r.cursor! })), 'UNSUPPORTED_CAPABILITY');
    assert.equal(calls.length, 0);
  });

  it('游标不能跨世界使用，拒绝发生在碰后端之前', async () => {
    const mk = (tool: string) => {
      const f = fakeCaller({
        obs: () => snapshot('c1'),
        sub: () => ({ events: [], nextCursor: 'c2' }),
      });
      return {
        f,
        backend: new McpWorldBackend(f.caller, {
          capabilities: eventedCaps,
          observe: { tool: 'obs' },
          subscribe: { tool: tool },
        }),
      };
    };
    const a = mk('sub');
    const b = mk('sub');
    const reg = new WorldRegistry();
    reg.register({ worldId: 'a', label: 'A', backend: a.backend });
    reg.register({ worldId: 'b', label: 'B', backend: b.backend });
    const cursorA = (await reg.observe('a', { selection: { type: 'work_order' } })).cursor!;
    // 在 A 上正常续读
    const page = await reg.subscribe('a', { cursor: cursorA });
    assert.equal(page.events.length, 0);
    assert.ok(page.nextCursor, '空页也要返回下一游标');
    // 拿 A 的游标去读 B：被拒，B 的后端一次都没被调用
    assert.equal(await code(reg.subscribe('b', { cursor: cursorA })), 'ACCESS_DENIED');
    assert.equal(b.f.calls.length, 0);
    // 乱写的游标同样被拒
    assert.equal(await code(reg.subscribe('a', { cursor: 'garbage' })), 'ACCESS_DENIED');
  });

  it('未注册世界一律 ACCESS_DENIED（不泄露存在性）', async () => {
    const reg = new WorldRegistry();
    assert.equal(await code(reg.observe('nope', { selection: { type: 'x' } })), 'ACCESS_DENIED');
  });

  it('只允许读已声明的对象类型', async () => {
    const { caller, calls } = fakeCaller({ obs: () => snapshot(null) });
    const reg = new WorldRegistry();
    reg.register({
      worldId: 'a',
      label: 'A',
      backend: new McpWorldBackend(caller, { capabilities: readOnlyCaps, observe: { tool: 'obs' } }),
    });
    assert.equal(await code(reg.observe('a', { selection: { type: 'secret_table' } })), 'UNSUPPORTED_CAPABILITY');
    assert.equal(calls.length, 0);
  });

  it('来源返回坏结构 → INVALID_SOURCE_RESPONSE', async () => {
    const { caller } = fakeCaller({ obs: () => ({ objects: 'oops' }) });
    const reg = new WorldRegistry();
    reg.register({
      worldId: 'a',
      label: 'A',
      backend: new McpWorldBackend(caller, { capabilities: readOnlyCaps, observe: { tool: 'obs' } }),
    });
    assert.equal(await code(reg.observe('a', { selection: { type: 'work_order' } })), 'INVALID_SOURCE_RESPONSE');
  });

  it('来源故障 → WORLD_UNAVAILABLE，不透传原始文案，list 标记不可用而不影响其他世界', async () => {
    const broken: McpToolCaller = {
      async callTool() {
        throw new Error('secret-token=abc leaked in stderr');
      },
      async close() {},
    };
    const good = fakeCaller({ obs: () => snapshot(null) });
    const reg = new WorldRegistry();
    reg.register({
      worldId: 'bad',
      label: 'Bad',
      backend: new McpWorldBackend(broken, { capabilities: { tool: 'caps' }, observe: { tool: 'obs' } }),
    });
    reg.register({
      worldId: 'ok',
      label: 'Ok',
      backend: new McpWorldBackend(good.caller, { capabilities: readOnlyCaps, observe: { tool: 'obs' } }),
    });
    try {
      await reg.observe('bad', { selection: { type: 'work_order' } });
      assert.fail('应抛错');
    } catch (e) {
      assert.ok(e instanceof WorldError);
      assert.equal(e.code, 'WORLD_UNAVAILABLE');
      assert.ok(!e.message.includes('secret'), '错误文案不得含来源原始内容');
    }
    const list = await reg.list();
    assert.deepEqual(
      list.map((w) => ('unavailable' in w ? 'x' : w.accessMode)),
      ['x', 'read_only'],
    );
  });

  it('映射表：工具名、参数与结果转换生效', async () => {
    const { caller, calls } = fakeCaller({
      list_orders: (args) => ({ rows: [{ no: 'WO-9', st: 'done' }], at: '2026-12-11T01:00:00Z', limit: args.max }),
    });
    const reg = new WorldRegistry();
    reg.register({
      worldId: 'a',
      label: 'A',
      backend: new McpWorldBackend(caller, {
        capabilities: readOnlyCaps,
        observe: {
          tool: 'list_orders',
          toArgs: (r) => ({ max: r.limit ?? 50 }),
          fromResult: (raw: any) => ({
            objects: raw.rows.map((x: any) => ({
              ref: { type: 'work_order', id: x.no },
              state: { status: x.st },
              observedAt: raw.at,
            })),
            asOf: raw.at,
            cursor: null,
            consistency: 'per_source' as const,
          }),
        },
      }),
    });
    const r = await reg.observe('a', { selection: { type: 'work_order' }, limit: 5 });
    assert.equal(calls[0].name, 'list_orders');
    assert.deepEqual(calls[0].args, { max: 5 });
    assert.equal(r.objects[0].ref.id, 'WO-9');
    assert.equal(r.cursor, null);
  });
});
