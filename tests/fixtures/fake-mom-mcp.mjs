// 假的 MOM-MCP 只读通道（测试夹具）：按 MOM-MCP 源码里读到的回包形状，用 stdio 说 MCP。
// 只实现 initialize、get_run、call_tool(list_work_orders / get_work_order)、read_events。
// 特殊工具：crash_now（立刻退出）、hang（永不回应），用来测故障路径。
import { createInterface } from 'node:readline';

const ORDERS = [
  { work_order: 'WO-1', status: 'released' },
  { work_order: 'WO-2', status: 'blocked' },
  { work_order: 'WO-3', status: 'done' },
];
const EVENTS = Array.from({ length: 5 }, (_, i) => ({
  cursor: i + 1,
  minute: 10 + i,
  kind: i === 2 ? 'cnc_equipment_stopped' : 'cnc_vibration',
  payload: { equipment: 'CNC-1', n: i },
}));

const ok = (o) => ({ ok: true, ...o });
const fail = (code) => ({ ok: false, code });

function tool(name, a) {
  switch (name) {
    case 'get_run':
      return ok({ run_id: a.run_id, scenario_id: 'cnc', version: 3, closed: false, clock: 14, event_cursor: Number(process.env.FAKE_EVENT_CURSOR ?? EVENTS.length), cursor: 0 });
    case 'call_tool': {
      const args = a.arguments ?? {};
      if (args.__bad) return { orders: 'oops' };
      if (a.name === 'get_work_order') {
        const o = ORDERS.find((x) => x.work_order === args.work_order);
        return o ? ok(o) : fail('WORK_ORDER_NOT_FOUND');
      }
      if (a.name === 'list_work_orders') {
        const start = args.after_work_order ? ORDERS.findIndex((x) => x.work_order === args.after_work_order) + 1 : 0;
        const limit = args.limit ?? 20;
        const page = ORDERS.slice(start, start + limit);
        const last = page[page.length - 1];
        const more = start + limit < ORDERS.length;
        return ok({ orders: page, next_after_work_order: more && last ? last.work_order : null });
      }
      return fail('UNKNOWN_TOOL');
    }
    case 'read_events': {
      if (a.after > EVENTS.length) return fail('INVALID_CURSOR');
      const events = EVENTS.slice(a.after, a.after + (a.limit ?? 20));
      const cursor = events.length ? events[events.length - 1].cursor : a.after;
      return ok({ clock: 14, events, event_cursor: cursor, has_more: cursor < EVENTS.length });
    }
    case 'env_probe':
      return ok({ leaked: 'AGENTPOD_TEST_SECRET' in process.env });
    default:
      return null;
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake', version: '0' } } }) + '\n');
  } else if (msg.method === 'tools/call') {
    const { name, arguments: args } = msg.params;
    if (name === 'crash_now') process.exit(1);
    if (name === 'hang') return;
    process.stderr.write('SECRET-IN-STDERR\n'); // 验证 stderr 不会泄露到调用方
    const r = tool(name, args);
    const result = r === null ? { isError: true, content: [{ type: 'text', text: 'unknown tool' }] } : { structuredContent: r, content: [] };
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
  }
});
