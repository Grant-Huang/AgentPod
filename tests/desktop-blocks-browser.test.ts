import { production, downtime } from './fixtures/operations-taste.ts';
/**
 * #255 浏览器回归：在真实 Chromium 的沙箱 iframe（sandbox="allow-scripts"）里运行宿主注入的区块运行时。
 *
 * 宿主这一侧用最小脚本模拟 DesktopCanvas 的桥接协议（收到 invoke 就按剧本回包，收集 block_report），
 * 核验判定调用与生产同一个 judgeBlockCheck。没有 Playwright 或浏览器时跳过（不算通过），见部署清单 T-UI-07。
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, describe, it } from 'node:test';
import { desktopBlockEngine, judgeBlockCheck, type DesktopRequiredBlock } from '../src/shared/desktopBlocks.ts';
import { wrapDesktopHtmlWithBridge } from '../src/shared/desktopTypes.ts';

type Browser = { newPage(): Promise<any>; close(): Promise<void> };
let browser: Browser | undefined;
let skipReason = '';

before(async () => {
  try {
    const { chromium } = createRequire(import.meta.url)('playwright');
    browser = await chromium.launch();
  } catch (e) {
    skipReason = 'Playwright/Chromium 不可用：' + (e instanceof Error ? e.message.split('\n')[0] : String(e));
  }
});
after(async () => { await browser?.close(); });

const TOKEN = 'tok';
const block = (over: Partial<DesktopRequiredBlock> = {}): DesktopRequiredBlock => ({
  id: 'wip', label: '在制工单', worldId: 'mes', operationId: 'op', type: 'list', path: 'data.items',
  columns: [{ key: 'order_no', label: '工单号' }], ...over,
});
const MANIFEST_OPS = [{ id: 'orders', worldId: 'mes', operationId: 'op' }];

/** 在浏览器里跑一页：返回 iframe 的可见文本与宿主收到的区块报告 */
async function run(opts: { body: string; script?: string; blocks: DesktopRequiredBlock[]; reply: unknown; mode?: 'preview' | 'runtime'; waitMs?: number; then?: (page: any, frame: any) => Promise<void> }) {
  assert.ok(browser, skipReason);
  const html = wrapDesktopHtmlWithBridge(
    `<!DOCTYPE html><html><body>${opts.body}<script>${opts.script ?? ''}</script></body></html>`,
    { desktopId: 'd', bridgeToken: TOKEN, mode: opts.mode ?? 'preview', blocks: opts.blocks, bindings: MANIFEST_OPS },
  );
  const page = await browser.newPage();
  try {
    await page.setContent('<!DOCTYPE html><body><iframe id="f" sandbox="allow-scripts" style="width:900px;height:700px"></iframe></body>');
    await page.evaluate(({ html, reply, token }: { html: string; reply: unknown; token: string }) => {
      const w = window as any;
      w.reports = {};
      w.invokes = [];
      w.reply = reply; // 用例可中途改写，模拟后续读取的结果
      window.addEventListener('message', (ev: MessageEvent) => {
        const m = ev.data;
        if (!m || m.__agentpodDesktop !== true || m.token !== token) return;
        const frame = (document.getElementById('f') as HTMLIFrameElement).contentWindow!;
        if (m.type === 'invoke') {
          w.invokes.push(m.payload);
          frame.postMessage({ __agentpodHost: true, token, type: 'rpc_reply', reqId: m.reqId, result: w.reply }, '*');
        }
        if (m.type === 'block_report') w.reports[m.payload.id] = m.payload;
      });
      (document.getElementById('f') as HTMLIFrameElement).srcdoc = html;
    }, { html, reply: opts.reply, token: TOKEN });
    await page.waitForTimeout(opts.waitMs ?? 2200);
    const frame = page.frames().find((f: any) => f !== page.mainFrame());
    await opts.then?.(page, frame);
    const text: string = await frame.evaluate(() => document.body.innerText);
    const reports = await page.evaluate(() => (window as any).reports);
    const invokes = await page.evaluate(() => (window as any).invokes);
    // 宿主自己用服务端回包按已确认映射算一遍，再和页面自报比对（与 DesktopCanvas 同一个判定函数）
    const checks = Object.fromEntries(opts.blocks.map((b) => [b.id, judgeBlockCheck(
      (opts.reply as { ok?: boolean }).ok ? desktopBlockEngine.evaluateBlock(b, desktopBlockEngine.buildRoot(opts.reply)) : undefined,
      reports[b.id],
    )]));
    return { text, reports, invokes, checks };
  } finally {
    await page.close();
  }
}

const ITEMS = { ok: true, data: { items: [{ order_no: 'WO-1' }, { order_no: 'WO-2' }, { order_no: 'WO-3' }] } };

describe('必需区块 · 真实浏览器', { skip: false }, () => {
  const guard = (fn: () => Promise<void>) => async (t: { skip(m?: string): void }) => {
    if (!browser) return void t.skip(skipReason);
    await fn();
  };

  it('页面读错字段（rows）自绘“暂无数据”也不影响：宿主渲染 3 条真实工单并核验通过', guard(async () => {
    const r = await run({
      blocks: [block()], reply: ITEMS,
      body: '<div id="own"></div><div data-ap-block="wip"></div>',
      script: `window.AgentPodDesktop.invoke('orders', {}).then(function(r){ var rows = r.data && r.data.rows; document.getElementById('own').textContent = rows && rows.length ? '工单数 ' + rows.length : '暂无数据'; });`,
    });
    assert.match(r.text, /WO-1[\s\S]*WO-2[\s\S]*WO-3/);
    assert.equal(r.checks.wip.ok, true, JSON.stringify(r.checks.wip));
    assert.ok(r.invokes.some((i: { bindingId: string }) => i.bindingId === 'orders'));
  }));

  it('只读到一部分时系统在表格下方固定提示，预览与运行态一致；读完整时不出现', guard(async () => {
    const items = Array.from({ length: 60 }, (_, i) => ({ order_no: 'WO-' + i }));
    for (const mode of ['preview', 'runtime'] as const) {
      const page = (data: object) => run({ mode, blocks: [block()], reply: { ok: true, data }, body: '<div data-ap-block="wip"></div>' });
      const [unknown, known, full] = await Promise.all([
        page({ items: items.slice(0, 20), next_offset: 20 }), page({ items, next_offset: 60, total: 285 }), page({ items, next_offset: null }),
      ]);
      assert.match(unknown.text, /仅前 20 条，还有更多（来源未提供总数）/);
      // 表格自身只画 50 行：不能把已读的 60 行写成“共 60 行”
      assert.match(known.text, /表格只列出前 50 行 · 本次读取：仅前 60 条，共 285 条/);
      assert.doesNotMatch(known.text, /共 60 行/);
      assert.match(full.text, /共 60 行，仅显示前 50 行/);
      assert.doesNotMatch(full.text, /还有更多|仅前/);
      for (const r of [unknown, known, full]) assert.equal(r.checks.wip.ok, true, JSON.stringify(r.checks.wip));
    }
  }));

  it('只有安灯墙的区块读到上限而来源没说明时，页面上看得到说明并通过核验', guard(async () => {
    const wall = { ...block(), path: 'objects', columns: undefined, chart: { kind: 'andon', label: 'eq', state: 'st', alert: ['down'] } } as DesktopRequiredBlock;
    const page = (n: number) => run({ mode: 'preview', blocks: [wall], body: '<div data-ap-block="wip"></div>',
      reply: { ok: true, pageLimit: 20, objects: Array.from({ length: n }, (_, i) => ({ state: { eq: 'E' + i, st: i % 3 ? 'run' : 'down' } })) } });
    const [full, short] = await Promise.all([page(20), page(7)]);
    assert.match(full.text, /仅读取 20 条，已达单次读取上限，来源未说明是否还有更多/);
    assert.doesNotMatch(short.text, /上限/);
    for (const r of [full, short]) assert.equal(r.checks.wip.ok, true, JSON.stringify(r.checks.wip));
  }));

  it('桌面规划中的两份图声明直接绘制分时双线和停机损失，首屏不附表', guard(async () => {
    const trend = { kind: 'trend' as const, label: '时段', series: [{ key: '实际' }, { key: '计划' }], unit: '件' };
    const pareto = { kind: 'pareto' as const, label: '类别', value: '分钟', unit: '分钟' };
    const blocks = [block({ id: 'hours', label: '分时产量', columns: undefined, chart: trend }),
      block({ id: 'loss', label: '停机时长', path: 'data.losses', columns: undefined, chart: pareto })];
    const r = await run({ blocks, body: '<div data-ap-block="hours"></div><div data-ap-block="loss"></div>',
      reply: { ok: true, data: { items: production.baseline[1].rows, losses: downtime.baseline[0].rows } },
      then: async (_, frame) => {
        assert.equal(await frame.locator('table').count(), 0);
        assert.equal(await frame.locator('svg text').filter({ hasText: /^11时$/ }).count(), 1);
        assert.equal(await frame.locator('[data-ap-block="hours"] svg path').count(), 2);
      } });
    assert.ok(r.checks.hours.ok && r.checks.loss.ok);
    assert.match(r.text, /11时少于计划 40件/);
    assert.match(r.text, /设备故障[\s\S]*24 分钟[\s\S]*47.1%/);
  }));

  it('五种图都由宿主画出并通过核验；名称里的标签按文字显示', guard(async () => {
    const items = [
      { eq: '<b>超长设备名称用于检查截断后仍可核验</b>', st: 'down', s: 0, e: 40, q: 3 }, { eq: 'B', st: null, s: 40, e: null, q: 1234.5 },
    ];
    const make = (id: string, chart: DesktopRequiredBlock['chart']) => block({ id, columns: undefined, chart });
    const blocks = [
      make('tl', { kind: 'timeline', label: 'eq', state: 'st', start: 's', end: 'e', alert: ['down'] }),
      make('an', { kind: 'andon', label: 'eq', state: 'st', alert: ['down'] }),
      make('pa', { kind: 'pareto', label: 'eq', value: 'q', unit: '件' }),
      make('tr', { kind: 'trend', label: 's', series: [{ key: 'q', label: '产量' }] }),
      make('vs', { kind: 'vsm', label: 'eq', process: 'q', wait: 's', takt: 'data.committed_minute' }),
      block({ id: 'mix', chart: { kind: 'pareto', label: 'st' }, derived: { agg: 'count' }, columns: [{ key: 'eq', label: '设备' }] }),
    ];
    const r = await run({ body: blocks.map((b) => `<div data-ap-block="${b.id}"></div>`).join(''), blocks, reply: { ok: true, data: { items, committed_minute: 60 } } });
    for (const b of blocks) assert.equal(r.checks[b.id].ok, true, b.id + '：' + r.checks[b.id].reason);
    assert.match(r.text, /异常 1 · 其他 0 · 未给出状态 1/);
    assert.match(r.text, /!\s*<b>超长设备/);
    assert.match(r.text, /按类别求和/);
    assert.doesNotMatch(r.text, /按「q」合计/);
    assert.match(r.text, /<b>超长设备/);
  }));

  it('区块图随 iframe 宽度重画：字号不缩放、文字不出卡片也不互压，重画后仍通过核验', guard(async () => {
    const at = (h: number) => `2026-12-24T${String(h).padStart(2, '0')}:00:00+08:00`;
    const items = Array.from({ length: 8 }, (_, i) => ({
      eq: i === 0 ? '一号车间立式加工中心超长设备名称' : 'VMC-0' + i, st: ['down', 'run', 'setup', null][i % 4], s: at(i), e: at(i + 1), q: 1234567 + i * 1000,
    }));
    const make = (id: string, chart: DesktopRequiredBlock['chart']) => block({ id, columns: undefined, chart });
    const blocks = [
      make('tl', { kind: 'timeline', label: 'eq', state: 'st', start: 's', end: 'e', alert: ['down'] }),
      make('an', { kind: 'andon', label: 'eq', state: 'st', alert: ['down'] }),
      make('pa', { kind: 'pareto', label: 'eq', value: 'q', unit: '件' }),
      make('tr', { kind: 'trend', label: 's', series: [{ key: 'q', label: '产量' }], unit: '件' }),
      // 8 道工序，窄屏每行一道、宽屏每行多道
      make('vs', { kind: 'vsm', label: 'eq', process: 'q', wait: 'q', move: 'q', wip: 'q', count: 'q', unit: '分钟' }),
    ];
    const r = await run({
      body: blocks.map((b) => `<div data-ap-block="${b.id}"></div>`).join(''), blocks, reply: { ok: true, data: { items } },
      then: async (page, frame) => {
        for (const width of [340, 520, 1200]) {
          await page.evaluate((w: number) => { document.getElementById('f')!.style.width = w + 'px'; }, width);
          await frame.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
          const problems: string[] = await frame.evaluate(() => {
            const out: string[] = [];
            document.querySelectorAll('[data-ap-block]').forEach((el) => {
              const id = el.getAttribute('data-ap-block');
              const card = el.querySelector('.apw-card')!.getBoundingClientRect();
              if (el.scrollWidth > el.clientWidth) out.push(id + ' 横向溢出');
              const svg = el.querySelector('svg') as SVGSVGElement | null;
              if (!svg) return;
              const scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
              if (Math.abs(scale - 1) > 0.01) out.push(`${id} 缩放 ${scale.toFixed(2)}`);
              const texts = [...svg.querySelectorAll('text')].map((t) => ({ s: t.textContent, r: t.getBoundingClientRect() }));
              texts.forEach((a, i) => {
                if (a.r.left < card.left || a.r.right > card.right || a.r.bottom > card.bottom) out.push(`${id} “${a.s}”出界`);
                texts.slice(i + 1).forEach((b) => {
                  if (Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 5 && a.r.left < b.r.right && b.r.left < a.r.right) out.push(`${id} “${a.s}”与“${b.s}”重叠`);
                });
              });
            });
            return out;
          });
          assert.deepEqual(problems, [], `iframe 宽 ${width}px`);
        }
        // 清空旧报告再触发复核：下面的核验只看重画之后的画面
        await page.evaluate((token: string) => {
          (window as any).reports = {};
          (document.getElementById('f') as HTMLIFrameElement).contentWindow!.postMessage({ __agentpodHost: true, token, type: 'block_probe' }, '*');
        }, TOKEN);
        await page.waitForFunction(() => Object.keys((window as any).reports).length === 5);
      },
    });
    for (const b of blocks) assert.equal(r.checks[b.id].ok, true, b.id + '：' + r.checks[b.id].reason);
  }));

  it('明细超过上限时写来源的真实行数；页面脚本拿不到宿主绘图工具', guard(async () => {
    const items = Array.from({ length: 500 }, (_, i) => ({ order_no: 'WO-' + i }));
    const r = await run({
      blocks: [block()], reply: { ok: true, data: { items } }, body: '<div id="k"></div><div data-ap-block="wip"></div>',
      script: "document.getElementById('k').textContent = '__cardKit' in window.AgentPodDesktop ? '可见' : '不可见';",
    });
    assert.match(r.text, /共 500 行，仅显示前 50 行/);
    assert.match(r.text, /不可见/);
    assert.equal(r.checks.wip.ok, true, JSON.stringify(r.checks.wip));
  }));

  it('页面脚本改写图上文字：复核发现，核验不通过', guard(async () => {
    const b = block({ columns: undefined, chart: { kind: 'andon', label: 'eq', state: 'st', alert: ['down'] } });
    const r = await run({
      body: '<div data-ap-block="wip"></div>', blocks: [b], reply: { ok: true, data: { items: [{ eq: 'A', st: 'down' }] } },
      script: "setTimeout(function(){var e=document.querySelector('[data-ap-block]');e.innerHTML=e.innerHTML.replace('异常 1','异常 0')},600)",
    });
    assert.equal(r.checks.wip.ok, false);
  }));

  it('首行超过 3 个非空列的表格：逐列比对后通过，末列被改动仍能发现', guard(async () => {
    const keys = ['order_no', 'stage', 'result', 'qty', 'age', 'blocks'];
    const row = { order_no: 'WO-1', stage: '首检', result: 'FAIL', qty: 1234.5, age: 0, blocks: true };
    const wide = block({ columns: keys.map((key) => ({ key, label: key })) });
    const reply = { ok: true, data: { items: [row] } };
    const r = await run({ body: '<div data-ap-block="wip"></div>', blocks: [wide], reply });
    assert.deepEqual(r.reports.wip.visible, ['WO-1', '首检', 'FAIL', '1234.5', '0', 'true']);
    assert.equal(r.checks.wip.ok, true, r.checks.wip.reason);
    const host = desktopBlockEngine.evaluateBlock(wide, desktopBlockEngine.buildRoot(reply));
    assert.equal(judgeBlockCheck(host, { ...r.reports.wip, visible: [...r.reports.wip.visible.slice(0, 5), 'false'] }).state, 'mismatch');
  }));

  it('缺少占位：报告缺失，核验不通过', guard(async () => {
    const r = await run({ blocks: [block()], reply: ITEMS, body: '<div>暂无数据</div>' });
    assert.equal(r.reports.wip.reason, 'missing_placeholder');
    assert.equal(r.checks.wip.ok, false);
  }));

  it('渲染后页面脚本把区块清空或隐藏：复核发现，核验不通过', guard(async () => {
    const r = await run({
      blocks: [block()], reply: ITEMS, body: '<div data-ap-block="wip"></div>',
      script: `setTimeout(function(){ document.querySelector('[data-ap-block]').style.display = 'none'; }, 800);`,
      waitMs: 3200,
    });
    assert.equal(r.reports.wip.reason, 'not_visible');
    assert.equal(r.checks.wip.ok, false);
  }));

  it('空明细：预览里显示错误而不是“暂无数据”，核验不通过', guard(async () => {
    const r = await run({ blocks: [block()], reply: { ok: true, data: { items: [] } }, body: '<div data-ap-block="wip"></div>' });
    assert.match(r.text, /必需明细为空/);
    assert.equal(r.checks.wip.ok, false);
  }));

  it('读取失败：显示失败原因并声明不是业务清零', guard(async () => {
    const r = await run({ blocks: [block()], reply: { ok: false, error: '来源暂不可用' }, body: '<div data-ap-block="wip"></div>' });
    assert.match(r.text, /读取失败/);
    assert.match(r.text, /不是业务清零|来源暂不可用/);
    assert.equal(r.checks.wip.ok, false);
  }));

  it('刷新被限频：保留已显示的数据并注明，等间隔到了自动补读；真正失败时仍清掉旧数字', guard(async () => {
    const ok = (n: string) => ({ ok: true, data: { items: [{ order_no: n }] } });
    const refresh = (page: any, reply: unknown) => page.evaluate(({ reply, token }: any) => {
      (window as any).reply = reply;
      (document.getElementById('f') as HTMLIFrameElement).contentWindow!.postMessage({ __agentpodHost: true, token, type: 'refresh' }, '*');
    }, { reply, token: TOKEN });
    await run({
      body: '<div data-ap-block="wip"></div>', blocks: [block()], reply: ok('WO-1'), mode: 'runtime', waitMs: 700,
      then: async (page, frame) => {
        const text = () => frame.evaluate(() => document.body.innerText);
        // 等待超过 8 秒的限频不在页面内等，直接交给区块处理
        await refresh(page, { ok: false, code: 'RATE_LIMITED', error: '刷新过于频繁，请 9 秒后再试', retry_after_sec: 9 });
        await page.waitForTimeout(400);
        const kept = await text();
        assert.match(kept, /WO-1/);
        assert.match(kept, /约 9 秒后自动更新/);
        assert.doesNotMatch(kept, /读取失败/);
        assert.equal(await page.evaluate(() => (window as any).reports.wip.rendered), true);
        await page.evaluate((reply: unknown) => { (window as any).reply = reply; }, ok('WO-2'));
        await page.waitForTimeout(9500);
        const updated = await text();
        assert.match(updated, /WO-2/);
        assert.doesNotMatch(updated, /WO-1|自动更新/);
        await refresh(page, { ok: false, code: 'WORLD_UNAVAILABLE', error: '来源连接中断' });
        await page.waitForTimeout(400);
        const failed = await text();
        assert.match(failed, /读取失败[\s\S]*来源连接中断/);
        assert.doesNotMatch(failed, /WO-2/);
      },
    });
  }));

  it('已固化桌面（运行态）自然转空：保留桌面并明示业务空状态，不当成错误', guard(async () => {
    const r = await run({ blocks: [block()], reply: { ok: true, data: { items: [] } }, body: '<div data-ap-block="wip"></div>', mode: 'runtime' });
    assert.match(r.text, /当前无记录/);
    assert.match(r.text, /业务空状态/);
  }));

  it('合法的 0 显示为 0；派生比率显示算法与单位，数值来自宿主计算', guard(async () => {
    const zero = await run({ blocks: [block({ id: 'z', type: 'number', path: 'data.defects', columns: undefined })], reply: { ok: true, data: { defects: 0 } }, body: '<div data-ap-block="z"></div>' });
    assert.match(zero.text, /0/);
    assert.equal(zero.checks.z.ok, true);
    const ratio = await run({
      blocks: [block({ id: 'r', columns: undefined, unit: undefined, derived: { agg: 'ratio', field: 'good', denominator: 'total', unit: '%', window: '本班' } } as Partial<DesktopRequiredBlock>)],
      reply: { ok: true, data: { items: [{ good: 9, total: 10 }, { good: 1, total: 10 }] } },
      body: '<div data-ap-block="r"></div>',
    });
    assert.match(ratio.text, /0\.5/);
    assert.match(ratio.text, /Σgood ÷ Σtotal/);
    assert.match(ratio.text, /本班/);
    assert.equal(ratio.checks.r.ok, true);
  }));

  it('工单统计保留首条核验证据，按需展开批量数据，不重查', guard(async () => {
    const items = Array.from({ length: 20 }, (_, i) => ({ order_no: 'WO-' + (i + 1) }));
    const r = await run({
      blocks: [block({ derived: { agg: 'count', unit: '条' } })],
      reply: { ok: true, data: { items } }, body: '<div data-ap-block="wip"></div>',
      then: async (_, frame) => {
        const button = frame.locator('.apw-table-toggle');
        assert.equal(await frame.locator('tbody tr:visible').count(), 1);
        assert.equal(await frame.locator('td:visible').innerText(), 'WO-1');
        await button.press('Enter');
        assert.equal(await frame.locator('tbody tr:visible').count(), 20);
        await button.press('Space');
      },
    });
    assert.equal(r.invokes.length, 1);
    assert.equal(r.checks.wip.ok, true);
    assert.doesNotMatch(r.text, /WO-20/);
  }));

  it('统计 + 明细同时显示；超过 3 列的表格也能通过核验', guard(async () => {
    const r = await run({
      blocks: [block({
        columns: ['a', 'b', 'c', 'd'].map((key) => ({ key })), derived: { agg: 'count', unit: '条' },
      } as Partial<DesktopRequiredBlock>)],
      reply: { ok: true, data: { items: [{ a: 'WO-1', b: 'released', c: 'L1', d: 'FQC' }, { a: 'WO-2', b: 'blocked', c: 'L2', d: 'IPQC' }] } },
      body: '<div data-ap-block="wip"></div>',
    });
    assert.match(r.text, /2 条/);
    assert.match(r.text, /WO-1[\s\S]*released[\s\S]*WO-2[\s\S]*blocked/);
    assert.deepEqual(r.reports.wip.visible, ['2', 'WO-1', 'released', 'L1', 'FQC'], '全部可见值都要上报');
    assert.equal(r.checks.wip.ok, true, JSON.stringify(r.checks.wip));
  }));

  it('数据改变后显示跟随变化（排除硬编码）', guard(async () => {
    const a = await run({ blocks: [block()], reply: ITEMS, body: '<div data-ap-block="wip"></div>' });
    const b = await run({ blocks: [block()], reply: { ok: true, data: { items: [{ order_no: 'ZZ-9' }] } }, body: '<div data-ap-block="wip"></div>' });
    assert.ok(a.text.includes('WO-1') && !a.text.includes('ZZ-9'));
    assert.ok(b.text.includes('ZZ-9') && !b.text.includes('WO-1'));
  }));
});
