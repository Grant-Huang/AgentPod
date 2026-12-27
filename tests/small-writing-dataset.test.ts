/** 写作流程对照题集：题目进得了流程、模拟世界读得通、标准答案和检查器互相吻合。不调用模型。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { after, it } from 'node:test';
import { matchSourceWriting } from '../server/exec/sourceDag.ts';
import { checkClaims } from '../server/exec/small/claimCheck.ts';
import { compactLines } from '../server/exec/small/compactTable.ts';
import { matchSmallWriting } from '../server/exec/small/flow.ts';
import { getWorldRegistry, ReferenceLedger, runWorldTool } from '../server/world/index.ts';
import { resetWorldRegistryForTests } from '../server/world/config.ts';
import { grade } from '../datasets/small-writing/grade.mjs';
import { HELD } from '../datasets/small-writing/held.mjs';
import { startRelay } from '../datasets/small-writing/relay.mjs';
import { answers, startWorld, truth } from '../datasets/small-writing/world.mjs';

type Case = { id: string; scene: string; format: string; prompt: string; checks: string[] };
type Result = { id: string; ok: boolean; why?: string };
const { cases } = JSON.parse(fs.readFileSync('datasets/small-writing/cases.json', 'utf8')) as { cases: Case[] };
const closers: (() => void)[] = [];
after(() => closers.forEach((f) => f()));

it('每道题两侧都进入分章写作，并从业务系统取材', () => {
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  for (const c of cases) for (const match of [matchSourceWriting, matchSmallWriting]) {
    const plan = match({ prompt: c.prompt, docs: [], tables: 0, maxSteps: 12 })?.plan;
    assert.ok(plan?.gather?.includes('world'), c.id);
  }
});

const GOOD = `整体首检合格率为 91.63%。QC-A 合计 96.67%，QC-B 合计 85.33%。
3月3日为 90.45%，3月4日为 90%，3月5日为 94.26%。
| WO-3107 | 3130 分钟 | \n| WO-3121 | 36.8 小时 |\n| WO-3126 | 25.1 小时 |\n| WO-3140 | 19.8 小时 |\n| WO-3152 | 5.7 小时 |
超过 24 小时的有 3 张。最像瓶颈的是 WC-MILL。WC-INSP 余量最大，不是瓶颈。GRD-01 至 GRD-03、HTR-01 没有状态数据。MIL-04 首检合格率只有 55%。`;
it('检查器：写对的全过，写错的逐项指出', () => {
  const test = { ...cases[0], checks: ['rate', 'shifts', 'days', 'orders', 'over24', 'bottleneck', 'noData', 'odd'] };
  assert.deepEqual(grade(test, GOOD).results.filter((r: Result) => !r.ok), []);
  const bad = GOOD.replace('QC-A 合计 96.67%', 'QC-A 合计 95%').replace('有 3 张', '有 5 张').replace('最像瓶颈的是 WC-MILL', '最像瓶颈的是 WC-INSP').replace('、HTR-01', '').replace('WO-3152', 'WO-9999');
  assert.deepEqual(grade(test, bad).results.filter((r: Result) => !r.ok).map((r: Result) => r.id), ['shifts', 'orders', 'over24', 'bottleneck', 'noData']);
});
it('瓶颈用中文名写也按编号判：写对算对，写错算错', () => {
  const test = { ...cases[0], checks: ['bottleneck'] };
  assert.equal(grade(test, '铣削组可用率 98.35%，最像瓶颈。').passed, 1);
  assert.equal(grade(test, '铣削组可用率 98.35%。最像瓶颈的是检验工位。').passed, 0);
});
it('没有明确瓶颈时，硬指一个要算错；空班次写成 0% 也算错', () => {
  const test = { ...cases[1], checks: ['bottleneck', 'emptyShift'] };
  assert.equal(grade(test, '没有工作中心接近满负荷，认定不了瓶颈。6月11日 QC-B 没有检验。').passed, 2);
  assert.equal(grade(test, '最像瓶颈的是 WC-TURN。6月11日 QC-B 合格率 0%。').passed, 0);
});
it('订单交付、物料库存：写对的全过，写错的逐项指出', () => {
  const find = (id: string) => cases.find((c) => c.id === id)!;
  const failed = (id: string, text: string) => grade(find(id), text).results.filter((r: Result) => !r.ok).map((r: Result) => r.id);
  const delivery = '整体按期率 53.85%。CUST-EAST 为 60%，CUST-NORTH 为 20%，CUST-SOUTH 为 100%。\n| SO-6105 | 3 天 | 140 件 |\n| SO-6110 | 7 天 | 16 件 |\n| SO-6111 | 1 天 | 150 件 |\nSO-6106、SO-6116 没到交期。';
  assert.deepEqual(failed('delivery', delivery), []);
  assert.deepEqual(failed('delivery', delivery.replace('53.85%', '约 54%')), []);
  // 客户名在段首、按期率在段末，中间隔了几句：只写这一个客户时算对，混着写别的客户不算
  const apart = (more: string) => delivery.replace('CUST-EAST 为 60%，', '') + '\n<p>CUST-EAST 已到交期 5 张。按期 3 张。' + more + '按期率 60.0%。</p>';
  assert.deepEqual(failed('delivery', apart('晚完成 1 张。')), []);
  assert.deepEqual(failed('delivery', apart('CUST-NORTH 另计。')), ['customers']);
  assert.deepEqual(failed('delivery', delivery.replace('53.85%', '约 46%')), ['onTime']);
  assert.deepEqual(failed('delivery', delivery.replace('53.85', '43.75').replace('16 件', '304 件').replace('SO-6106、', 'SO-6106 已逾期，')), ['onTime', 'left', 'notDue']);
  const stock = 'MAT-202、MAT-205、MAT-206 低于安全库存。\n' + truth('stock').cover.map((x: { id: string; days: number }) => '| ' + x.id + ' | ' + x.days + ' 天 |').join('\n') + '\nMAT-202、MAT-207 会在到货前用完。\nMAT-209 没有日用量，算不出来。';
  assert.deepEqual(failed('stock', stock), []);
  // 表格里的“4 < 7”“4.5 > 3”是比较式，不能当成标签连同中间几行一起删掉
  assert.deepEqual(failed('stock', stock.replace('| 4 天 |', '| 4 天 | 是（4 < 7） |').replace('| 4.5 天 |', '| 4.5 天 | 否（4.5 > 3） |')), []);
  assert.deepEqual(failed('stock', stock.replace('MAT-209 没有日用量，算不出来', 'MAT-209 可用 0 天').replace('MAT-205、', '')), ['below', 'noUse']);
});
it('代码汇总在两个场景下都与标准答案一致', () => {
  for (const scene of ['clear', 'unclear'] as const) {
    const text = compactLines(answers(scene)['mes.equipment.read_overview']).join('\n');
    const t = truth(scene);
    // 代码只给利用率高低，不替模型下瓶颈结论
    assert.doesNotMatch(text, /最像瓶颈的是/);
    if (!t.bottleneck) assert.match(text, /单个对象里最接近满负荷的是 MIL-01/);
    if (t.bottleneck) assert.match(text, new RegExp('最接近满负荷的是 ' + t.bottleneck));
    else assert.match(text, /work_center_id 一级，80% 以上算接近满负荷）：没有一个接近满负荷/);
    assert.deepEqual(checkClaims(t.noData.map((id: string) => id + ' 没有状态数据。'), text), []);
  }
});
it('利用率只是线索：数据里有积压和产能时，允许认定别的工作中心是瓶颈；只有利用率时，最低的不能说成瓶颈', () => {
  const rich = compactLines(answers('flow')['mes.workcenter.read_flow']).join('\n');
  assert.match(rich, /线索（按 utilization[^）]*）：最接近满负荷的是 WC-HEAT 96%/);
  assert.deepEqual(checkClaims(['真正的瓶颈是 WC-PAINT。', 'WC-PACK 是瓶颈。'], rich), []);
  const plain = compactLines(answers('clear')['mes.equipment.read_overview']).join('\n');
  assert.equal(checkClaims(['最像瓶颈的是 WC-INSP。'], plain).length, 1);
  assert.deepEqual(checkClaims(['按利用率看，最像瓶颈的是 WC-MILL。'], plain), []);
});
it('留出题判分：0 批等于 0%，表格里把算不出的比率写成 0 要扣分，先假设后排除不扣分', () => {
  const ids = (id: string, text: string) => grade(cases.find((c) => c.id === id)!, text).results.filter((r: Result) => !r.ok).map((r: Result) => r.id);
  const words = '整体拒收率 6.96%，晚到率 11.3%。\nSUP-A 拒收率 5%，晚到率 2.5%。\nSUP-B 拒收率 16%，晚到率 8%。\nSUP-C 只有 2 批，拒收率 50%，晚到 0 批。\nSUP-D 拒收率 3.3%，晚到率 30%。\nSUP-E 拒收 0 批，晚到率 5.6%。\n';
  assert.deepEqual(ids('supplier', words + 'SUP-F 没有到货。'), []);
  const table = (rate: string) => words + '\n| 供应商编号 | 到货批数 | 批次拒收率 |\n|---|---|---|\n| SUP-F | 0 | ' + rate + ' |\n';
  assert.deepEqual(ids('supplier', table('算不出')), []);
  assert.deepEqual(ids('supplier', table('0')), ['none']);
  const flow = '真正的瓶颈是 WC-PAINT，每天差 24 件，积压增加 168 件。\nWC-HEAT 利用率最高，按利用率看它最像卡点。\n';
  assert.deepEqual(ids('flow', flow), ['notBusiest']);
  assert.deepEqual(ids('flow', flow + '但 WC-HEAT 的产能高于需求，可以排除。'), []);
});
it('留出题：写对的全过，每道题的易错处写错都能查出', () => {
  // [正确写法, [改错的片段, 改成, 应报的检查项]...]
  const samples: Record<string, [string, ...[string, string, string][]]> = {
    energy: ['总用电 103,900 kWh。\n| LN-01 | 2.0 |\n| LN-02 | 2.8 | 1350 kWh |\n| LN-03 | 2 |\n| LN-04 | 2.4 |\n| LN-05 | 3.30 | 1,800 kWh |\n| LN-06 | 2.25 |\n| LN-07 | 3.6 | 1140 kWh |\nLN-08 没有产量，算不出单件用电。LN-03 总量最大，但没有超过目标。',
      ['103,900', '102,640', 'total'], ['3.30', '3.0', 'unit'], ['1,800', '900', 'extra'], ['LN-03 总量最大，但没有超过目标', 'LN-03 超过目标', 'notOver'], ['LN-08 没有产量，算不出单件用电', 'LN-08 单件用电 0 kWh', 'idle']],
    flow: ['真正的瓶颈是 WC-PAINT，每天差 24 件，7 天积压增加 168 件。WC-HEAT 利用率 96% 最高，但不是瓶颈。',
      ['瓶颈是 WC-PAINT', '问题在 WC-PAINT', 'slow'], ['WC-HEAT 利用率 96% 最高，但不是瓶颈', '最像瓶颈的是 WC-HEAT', 'notBusiest'], ['24 件', '20 件', 'gap'], ['168', '540', 'growth']],
    supplier: ['整体拒收率 6.96%，晚到率 11.3%。\n| SUP-A | 5% | 2.5% |\n| SUP-B | 16% | 8% |\n| SUP-C | 50% | 0% | 只有 2 批，样本太少 |\n| SUP-D | 3.33% | 30% |\n| SUP-E | 0% | 5.56% |\nSUP-F 没有到货，算不出比率。',
      ['6.96%', '15%', 'reject'], ['11.3%', '9%', 'late'], ['| 16% |', '| 6% |', 'each'], ['只有 2 批，样本太少', '问题最严重', 'few'], ['SUP-F 没有到货，算不出比率', 'SUP-F 拒收率 0%', 'none']],
    maintenance: ['| PRS-11 | 超期 120 小时 | 停机 165 分钟 |\n| PMP-21 | 超期 150 小时 |\n| ROB-41 | 超期 310 小时 | 停机 60 分钟 |\nPMP-22 停机 555 分钟，最多，但它没有超期。PRS-12 停机 45 分钟。CNV-31 刚到周期。CNV-32 查不到保养记录。',
      ['310 小时', '1310 小时', 'overdue'], ['CNV-31 刚到周期', 'CNV-31 已超期', 'notDue'], ['555', '425', 'down'], ['它没有超期', '要尽快保养', 'apart'], ['CNV-32 查不到保养记录', 'CNV-32 正常', 'unknown']],
    skills: ['P-102、P-105 的上岗证已过期。P-103、P-110 在 30 天内到期。ST-PAINT 现在就缺 1 人。到期后 ST-WELD、ST-PACK 也会不足。ST-TEST、ST-CNC 人数够。',
      ['P-105 的', 'P-106 的', 'expired'], ['P-110', 'P-112', 'soon'], ['ST-PAINT 现在就缺 1 人', '现在都够', 'now'], ['、ST-PACK 也', ' 也', 'later'], ['ST-TEST、ST-CNC 人数够', 'ST-CNC 人数不足', 'fine']],
    trace: ['用到 CL-77 的是 FG-502、FG-503、FG-505，共发出 530 件：CUST-BLUE 300 件，CUST-RED 150 件，CUST-GREEN 80 件。在库 520 件可以先隔离。FG-501 不受影响。',
      ['、FG-505', '', 'lots'], ['FG-501 不受影响', 'FG-501 受影响', 'clean'], ['530', '1050', 'shipped'], ['CUST-RED 150', 'CUST-RED 440', 'customers'], ['520', '120', 'onHand']],
  };
  const held = cases.filter((c) => HELD[c.scene as keyof typeof HELD]);
  assert.deepEqual(held.map((c) => c.id).sort(), Object.keys(samples).sort());
  for (const c of held) {
    const failed = (text: string) => grade(c, text).results.filter((r: Result) => !r.ok).map((r: Result) => r.id);
    const [good, ...wrong] = samples[c.id];
    assert.deepEqual(failed(good), [], c.id);
    assert.deepEqual(wrong.map((x) => x[2]).sort(), [...c.checks].sort(), c.id + ' 每项都要有反例');
    for (const [from, to, id] of wrong) { assert.ok(good.includes(from), from); assert.ok(failed(good.replace(from, to)).includes(id), c.id + '：' + from + ' → ' + to); }
  }
});
it('判分：数据自带的单位写法也算对，真写错的仍判错', () => {
  const one = (id: string, scene: string, text: string) => grade({ scene, checks: [id] }, text).passed;
  // 逾期天数写成“3 个运行日”
  const overdue = (n: number) => `SO-6105 逾期 ${n} 个运行日。SO-6110 逾期 7 个运行日。SO-6111 逾期 1 个运行日。`;
  assert.equal(one('overdue', 'delivery', overdue(3)), 1);
  assert.equal(one('overdue', 'delivery', overdue(4)), 0);
  // 等待时长写成“3130 虚拟分钟”
  const orders = (n: number) => truth('clear').orders.map((x: { id: string; age: number }, i: number) => `${x.id} 等待 ${i ? x.age : n} 虚拟分钟。`).join('');
  assert.equal(one('orders', 'clear', orders(truth('clear').orders[0].age)), 1);
  assert.equal(one('orders', 'clear', orders(9999)), 0);
  // “前三张”说的是别的订单
  assert.equal(one('notDue', 'delivery', '再是 SO-6116 与 SO-6106：前三张是已逾期未完工的订单。'), 1);
  assert.equal(one('notDue', 'delivery', 'SO-6106：已逾期未完工。'), 0);
});
for (const scene of ['clear', 'delivery', 'stock', ...Object.keys(HELD)]) it('模拟工厂：能力卡片合规，各项查询都能读：' + scene, async () => {
  const world = await startWorld(scene);
  closers.push(world.close);
  const cwd = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smallworld-'));
  process.chdir(dir);
  fs.writeFileSync('.agentpod_worlds.json', JSON.stringify({ worlds: [{ id: 'mes', label: 'MES', type: 'mcp-world', url: world.url }] }));
  resetWorldRegistryForTests();
  try {
    for (const operation of Object.keys(answers(scene))) {
      const r = await runWorldTool('world_query', { world_id: 'mes', operation, arguments_json: '{}' }, { refs: new ReferenceLedger() });
      assert.equal(r.ok, true, operation + '：' + r.error);
      assert.ok(r.data);
    }
  } finally {
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
it('转发：上游发完 [DONE] 不断开时，仍及时收尾；上游错误码原样返回', async () => {
  const upstream = http.createServer((req, res) => {
    if (req.url === '/v1/models') { res.writeHead(503).end('{}'); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"x":"你好"}\n\ndata: [DONE]\n\n'); // 故意不 end
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  closers.push(() => { upstream.closeAllConnections(); upstream.close(); });
  const relay = await startRelay('http://127.0.0.1:' + (upstream.address() as AddressInfo).port + '/v1');
  closers.push(relay.close);
  const r = await fetch(relay.url + '/chat/completions', { method: 'POST', body: '{}', signal: AbortSignal.timeout(5000) });
  assert.match(await r.text(), /你好[\s\S]*\[DONE\]/);
  assert.equal((await fetch(relay.url + '/models')).status, 503);
});
