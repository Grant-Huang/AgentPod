/**
 * 桌面沙箱图表的布局回归：在真实 Chromium 里量像素。
 *
 * 覆盖：全部图型在窄 / 中 / 宽三种卡片宽度下字号恒为 11px、文字不出卡片、互不重叠；
 * 容器变宽变窄与由隐藏变可见时重画；页面换掉内容后不会被旧图写回；长表格在卡片内滚动且表头固定。
 * 没有 Playwright 或浏览器时跳过（不算通过），与 desktop-blocks-browser.test.ts 相同。
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, describe, it } from 'node:test';
import { wrapDesktopHtmlWithBridge } from '../src/shared/desktopTypes.ts';

let browser: any;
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

const days = Array.from({ length: 14 }, (_, i) => `12-${String(i + 1).padStart(2, '0')}`);
/** 每种图型一份数据；标签和数值故意取得偏长，容易暴露裁切 */
const SPECS: Array<Record<string, unknown>> = [
  { chartType: 'bar', xKey: 'k', series: [{ dataKey: 'a' }, { dataKey: 'b' }], data: days.map((k, i) => ({ k, a: 1200000 + i * 9000, b: 900000 })) },
  { chartType: 'stacked_bar', xKey: 'k', series: [{ dataKey: 'a' }, { dataKey: 'b' }], data: days.map((k, i) => ({ k, a: 5 + i, b: 8 })) },
  { chartType: 'combo', xKey: 'k', series: [{ dataKey: 'a' }, { dataKey: 'b' }], data: days.map((k, i) => ({ k, a: 100 + i, b: 96 + i / 10 })) },
  { chartType: 'line', xKey: 'k', series: [{ dataKey: 'a' }], data: days.map((k, i) => ({ k, a: 74 + (i % 5) })) },
  { chartType: 'area', xKey: 'k', series: [{ dataKey: 'a' }], data: days.map((k, i) => ({ k, a: 0.02 + i / 1000 })) },
  { chartType: 'horizontal_bar', xKey: 'k', series: [{ dataKey: 'v' }], thresholds: { unit: '分钟' }, data: [{ k: '设备故障停机时间统计合计', v: 1234567 }, { k: '换型', v: 40 }] },
  { chartType: 'funnel', xKey: 'k', series: [{ dataKey: 'v' }], data: [{ k: '投料', v: 1000 }, { k: '良品', v: 920 }] },
  { chartType: 'pie', xKey: 'k', series: [{ dataKey: 'v' }], data: Array.from({ length: 8 }, (_, i) => ({ k: '停机原因分类名称较长' + i, v: 10 + i })) },
  { chartType: 'radar', xKey: 'k', series: [{ dataKey: 'v' }], data: ['质量', '交付', '效率', '成本'].map((k, i) => ({ k, v: 80 + i })) },
  { chartType: 'scatter', xKey: 'x', series: [{ dataKey: 'y' }], data: [{ x: 10, y: 20 }, { x: 27, y: 43 }] },
  { chartType: 'quadrant', xKey: 'x', labelKey: 'n', series: [{ dataKey: 'y' }], thresholds: { xTarget: 50, yTarget: 50 }, data: [{ n: 'A', x: 70, y: 80 }, { n: 'B', x: 20, y: 30 }] },
  { chartType: 'pareto', xKey: 'k', series: [{ dataKey: 'v' }], thresholds: { unit: 'min' }, data: [{ k: '换型', v: 52 }, { k: '缺料', v: 34 }, { k: '故障', v: 9 }] },
  { chartType: 'waterfall', xKey: 'k', series: [{ dataKey: 'v' }], data: [{ k: '理论', v: 100 }, { k: '停机', v: -12 }, { k: 'OEE', v: 88 }] },
  { chartType: 'spc_control', xKey: 'k', series: [{ dataKey: 'v' }], thresholds: { target: 1000.25, ucl: 1200.75, lcl: 800.25 }, data: days.map((k, i) => ({ k, v: 990 + i * 3 })) },
  { chartType: 'heatmap', xKey: 's', labelKey: 'l', series: [{ dataKey: 'v' }], data: [{ l: 'L1', s: '白班', v: 3 }, { l: 'L1', s: '夜班', v: 9 }] },
  { chartType: 'gauge', xKey: 'k', series: [{ dataKey: 'v' }], thresholds: { target: 85, unit: '%' }, data: [{ k: 'OEE', v: 87.5 }] },
  { chartType: 'yamazumi', xKey: 'k', series: [{ dataKey: 'va' }, { dataKey: 'nva' }], thresholds: { target: 60, unit: 's' }, data: [{ k: '工位1', va: 40, nva: 10 }, { k: '工位2', va: 45, nva: 5 }] },
  { chartType: 'histogram', xKey: 'k', series: [{ dataKey: 'v' }], thresholds: { lsl: 9.5, usl: 10.5 }, data: [9.9, 10, 10.1, 10.05, 9.95].map((v, i) => ({ k: String(i), v })) },
  { chartType: 'dumbbell', xKey: 'k', series: [{ dataKey: 'b' }, { dataKey: 'a' }], thresholds: { unit: 'm' }, data: [{ k: 'L1', b: 45, a: 18 }] },
  { chartType: 'boxplot', xKey: 'k', series: ['min', 'q1', 'median', 'q3', 'max'].map((dataKey) => ({ dataKey })), data: [{ k: '早班', min: 10, q1: 12, median: 15, q3: 18, max: 22 }] },
  { chartType: 'gantt', xKey: 'k', labelKey: 'st', series: [{ dataKey: 's' }, { dataKey: 'e' }], data: [{ k: 'WO-1', st: '运行', s: '08:00', e: '10:30' }, { k: 'WO-2', st: '停机', s: '10:30', e: '11:15' }] },
  { chartType: 'treemap', xKey: 'n', labelKey: 'g', series: [{ dataKey: 'v' }], data: [{ g: '冲压', n: 'A件', v: 50 }, { g: '机加', n: 'B件', v: 30 }] },
  { chartType: 'tornado', xKey: 'k', series: [{ dataKey: 'lo' }, { dataKey: 'hi' }], thresholds: { target: 0 }, data: [{ k: '停机', lo: -8, hi: 2 }, { k: '良率', lo: -3, hi: 4 }] },
  { chartType: 'vsm', xKey: 'k', series: [{ dataKey: 'va' }, { dataKey: 'nva' }, { dataKey: 'wip' }], thresholds: { unit: 'm' }, data: [{ k: '焊接', va: 10, nva: 30, wip: 50 }, { k: '总装', va: 15, nva: 45, wip: 20 }] },
  { chartType: 'andon', xKey: 'k', labelKey: 'st', series: [{ dataKey: 'v' }], thresholds: { target: 85, unit: '%' }, data: [{ k: 'CNC-1', st: '运行中', v: 91 }, { k: 'CNC-2', st: '故障停机', v: 42 }] },
  { chartType: 'sankey', xKey: 's', labelKey: 't', series: [{ dataKey: 'v' }], data: [{ s: '投料', t: '良品', v: 900 }, { s: '投料', t: '报废', v: 100 }] },
  { preset: 'energy_flow', chartType: 'energy_flow', xKey: 's', labelKey: 't', series: [{ dataKey: 'v' }], thresholds: { unit: 'kWh' }, data: [{ s: '总电', t: '冲压', v: 900 }, { s: '总电', t: '空压', v: 100 }] },
  { preset: 'production_attainment', chartType: 'production_attainment', xKey: 'k', series: [{ dataKey: 'plan', name: '计划' }, { dataKey: 'actual', name: '实际' }], data: days.map((k) => ({ k, plan: 100, actual: 96 })) },
  { preset: 'resource_load', chartType: 'resource_load', xKey: 'k', series: [{ dataKey: 'load', name: '负荷' }], meta: { capacityKey: 'capacity' }, data: days.map((k) => ({ k, load: 9, capacity: 8 })) },
  { preset: 'state_timeline', chartType: 'state_timeline', xKey: 'k', labelKey: 'st', series: [{ dataKey: 's' }, { dataKey: 'e' }], data: [{ k: 'CNC-1', st: '运行', s: '08:00', e: '10:30' }, { k: 'CNC-1', st: '停机', s: '10:30', e: '11:15' }] },
  { preset: 'correlation_matrix', chartType: 'correlation_matrix', xKey: 'k', series: [{ dataKey: 'a' }, { dataKey: 'b' }], data: [1, 2, 3, 4].map((i) => ({ k: String(i), a: i, b: i * 2 })) },
];

/** 打开一页沙箱页面；页面脚本里的异常会让测试失败 */
async function open(body: string, script: string) {
  const page = await browser.newPage({ viewport: { width: 1320, height: 800 } });
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.message));
  await page.setContent(wrapDesktopHtmlWithBridge(
    `<!DOCTYPE html><html><body style="margin:0">${body}<script>var S=window.AgentPodDesktop;${script}</script></body></html>`,
    { desktopId: 'd', bridgeToken: 't', mode: 'preview' },
  ));
  return { page, errors };
}
const LINE = `{chartType:'line',title:'趋势',xKey:'k',series:[{dataKey:'v'}],data:[{k:'A',v:1},{k:'B',v:3}]}`;
/** 等 ResizeObserver 送达并重画：两帧足够，不靠固定睡眠 */
const settle = (page: any) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const viewBoxW = (page: any) => page.evaluate(() => (document.querySelector('#a svg') as SVGSVGElement | null)?.viewBox.baseVal.width);

describe('桌面图表布局 · 真实浏览器', () => {
  const guard = (fn: () => Promise<void>) => async (t: { skip(m?: string): void }) => {
    if (!browser) return void t.skip(skipReason);
    await fn();
  };

  for (const width of [420, 640, 1280]) {
    it(`${width}px 宽：全部图型字号不缩放、文字不出卡片、文字互不重叠、高度不随宽度膨胀`, guard(async () => {
      const { page, errors } = await open(
        SPECS.map((_, i) => `<div id="c${i}" style="width:${width}px"></div>`).join(''),
        `${JSON.stringify(SPECS)}.forEach(function(s,i){ s.title=s.chartType; S.renderChart('#c'+i,s); });`,
      );
      try {
        const problems: string[] = await page.evaluate((names: string[]) => {
          const out: string[] = [];
          names.forEach((name, i) => {
            const card = document.querySelector(`#c${i} .apw-card`)!.getBoundingClientRect();
            const svg = document.querySelector(`#c${i} svg.apw-svg`) as SVGSVGElement | null;
            if (document.querySelector(`#c${i} .apw-empty`)) out.push(`${name}: 夹具没有画出图`);
            if (card.height > 420) out.push(`${name}: 卡片高 ${Math.round(card.height)}`);
            if (!svg) return;
            const scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
            if (Math.abs(scale - 1) > 0.01) out.push(`${name}: 缩放 ${scale.toFixed(2)}`);
            const texts = [...svg.querySelectorAll('text')].map((t) => ({ s: t.textContent, r: t.getBoundingClientRect() }));
            for (const t of texts) if (t.r.left < card.left + 2 || t.r.right > card.right - 2 || t.r.top < card.top || t.r.bottom > card.bottom) out.push(`${name}: “${t.s}”出界`);
            texts.forEach((a, j) => texts.slice(j + 1).forEach((b) => {
              // 行盒比字形高，纵向相交超过 5px 才算压字
              if (Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 5 && a.r.left < b.r.right && b.r.left < a.r.right) out.push(`${name}: “${a.s}”与“${b.s}”重叠`);
            }));
          });
          return out;
        }, SPECS.map((s) => String(s.chartType)));
        assert.deepEqual(problems, []);
        assert.deepEqual(errors, []);
      } finally { await page.close(); }
    }));
  }

  it('容器变宽变窄时重画；隐藏时渲染的图在显示后按真实宽度重画', guard(async () => {
    const { page, errors } = await open('<div id="a" style="width:900px;display:none"></div>', `S.renderChart('#a',${LINE});`);
    try {
      assert.equal(await viewBoxW(page), 640, '量不到宽度时的默认值');
      await page.evaluate(() => { document.getElementById('a')!.style.display = 'block'; });
      await settle(page);
      assert.equal(await viewBoxW(page), 878);
      await page.evaluate(() => { document.getElementById('a')!.style.width = '400px'; });
      await settle(page);
      assert.equal(await viewBoxW(page), 378);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }));

  it('页面换掉卡片内容后，尺寸变化不会把旧图写回来', guard(async () => {
    const { page, errors } = await open('<div id="a" style="width:900px"></div>', `S.renderChart('#a',${LINE});`);
    try {
      await settle(page);
      await page.evaluate(() => {
        (window as any).AgentPodDesktop.renderWidget('#a', { kind: 'insight', title: '结论', summary: '新内容' });
        document.getElementById('a')!.style.width = '400px';
      });
      await settle(page);
      assert.equal(await page.evaluate(() => document.querySelectorAll('#a svg').length), 0);
      assert.match(await page.evaluate(() => document.getElementById('a')!.innerText), /新内容/);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }));

  it('长横条保留原序，最大项提示可见且可滚到末项', guard(async () => {
    const { page, errors } = await open('<div id="a" style="width:320px"></div>',
      `S.renderChart('#a',{chartType:'horizontal_bar',xKey:'k',series:[{dataKey:'v'}],
        data:Array.from({length:24},(_,i)=>({k:'工序'+(i+1),v:i+1}))});`);
    try {
      const region = page.getByRole('region', { name: '横条图' });
      assert.match(await page.locator('#a').innerText(), /最大项 工序24/);
      assert.equal(await region.locator('text').first().textContent(), '工序1');
      assert.ok(await region.evaluate((el: HTMLElement) => el.scrollHeight > el.clientHeight));
      await region.locator('text').last().scrollIntoViewIfNeeded();
      assert.ok(await region.evaluate((el: HTMLElement) => el.scrollTop > 0));
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }));

  it('窄屏批量表默认只留名称和行数，键盘展开和收起不重建表格', guard(async () => {
    const { page, errors } = await open('<div id="a" style="width:320px"></div>',
      `S.renderWidget('#a',{kind:'table',title:'工单',columns:['id','qty'],rows:Array.from({length:30},function(_,i){return {id:'WO-'+i,qty:i};})});`);
    try {
      const button = page.locator('.apw-table-toggle');
      const box = page.locator('.apw-tbl-scroll');
      const height = () => box.evaluate((el: HTMLElement) => el.clientHeight);
      const initial = await height();
      assert.equal(initial, 0);
      assert.equal(await page.locator('#a').innerText().then((s: string) => s.replace(/\s/g, '')), '工单展开表格（30行）');
      assert.equal(await button.getAttribute('aria-expanded'), 'false');
      await button.press('Enter');
      assert.equal(await button.getAttribute('aria-expanded'), 'true');
      assert.ok(await height() > initial);
      await box.evaluate((el: HTMLElement) => { el.scrollTop = 100; });
      await button.press('Space');
      assert.equal(await height(), initial);
      await button.press('Enter');
      assert.equal(await box.evaluate((el: HTMLElement) => el.scrollTop), 100);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }));

  it('长表格在卡片内滚动，滚到底时表头仍在卡片顶部', guard(async () => {
    const { page } = await open('<div id="a" style="width:600px"></div>',
      `S.renderWidget('#a',{kind:'table',role:'primary',columns:['id','qty'],rows:Array.from({length:40},function(_,i){return {id:'WO-'+i,qty:i};})});`);
    try {
      const m = await page.evaluate(() => {
        const box = document.querySelector('.apw-tbl-scroll') as HTMLElement;
        box.scrollTop = 9999;
        return { h: box.clientHeight, scrolled: box.scrollTop, gap: document.querySelector('.apw-tbl th')!.getBoundingClientRect().top - box.getBoundingClientRect().top };
      });
      assert.ok(m.h <= 320 && m.scrolled > 0, JSON.stringify(m));
      assert.ok(Math.abs(m.gap) < 1, `表头应固定在顶部，实际偏移 ${m.gap}`);
    } finally { await page.close(); }
  }));

  it('排版类：宽屏按 8:4 并排且等高，窄屏逐行堆叠，指标在手机宽度下仍两两并排', guard(async () => {
    const chart = (id: string) => `S.renderChart('#${id}',${LINE});`;
    const { page, errors } = await open(
      '<div id="f" style="width:1200px"><div class="ap-row"><div class="ap-stat" id="s1">1</div><div class="ap-stat" id="s2">2</div></div>' +
      '<div class="ap-row"><div class="ap-w8" id="t"></div><div class="ap-w4" id="p"></div></div><div class="ap-row"><div id="d">明细</div></div></div>', chart('t') + chart('p'));
    const at = async (w: number) => {
      await page.evaluate((x: number) => { document.getElementById('f')!.style.width = x + 'px'; }, w);
      await settle(page);
      return page.evaluate(() => Object.fromEntries(['s1', 's2', 't', 'p', 'd', 'f'].map((id) => {
        const r = document.getElementById(id)!.getBoundingClientRect();
        return [id, { x: r.left, y: Math.round(r.top), w: r.width, h: Math.round(r.height) }];
      })));
    };
    try {
      const wide = await at(1200);
      assert.equal(wide.t.y, wide.p.y);
      assert.equal(wide.t.h, wide.p.h, '同一行等高');
      assert.ok(Math.abs(wide.t.w / wide.p.w - 2) < 0.02, JSON.stringify(wide));
      assert.equal(wide.d.w, 1200, '不写宽度类即占整行');
      const phone = await at(366);
      assert.equal(phone.s1.y, phone.s2.y, '指标仍并排');
      assert.ok(phone.p.y > phone.t.y, '图逐行堆叠');
      for (const id of ['t', 'p', 'd']) assert.equal(phone[id].w, 366, id + ' 占满且不溢出');
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }));
});
