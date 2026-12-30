import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { build } from 'esbuild';

// 控制图的刻度和标签位置只有真实排版后才看得出来，所以在 Chromium 里挂载真实组件
const entry = `
import { createRoot } from 'react-dom/client';
import { A2UISurfaceRenderer } from './src/components/A2UISurfaceRenderer';
const data = Array.from({ length: 53 }, (_, i) => ({ subgroup: String(i + 1), value: 10002.7 + 5 * Math.sin(i * 1.7) }));
createRoot(document.querySelector('main')).render(<A2UISurfaceRenderer surface={{ surfaceId: 's', components: [{
  id: 'c', kind: 'chart', chartType: 'spc_control', title: '宽度', layout: 'full', xKey: 'subgroup',
  series: [{ dataKey: 'value', name: '均值' }], data,
  thresholds: { target: 10002.701886792456, ucl: 10025.45533834099, lcl: 9979.948435243923 },
}] }} />);
`;

test('控制图：纵轴刻度互不相同，控制限不写整串小数，文字不压折线', async (t) => {
  const require = createRequire(import.meta.url);
  try { require.resolve('playwright'); } catch { return t.skip('未安装可选依赖 Playwright'); }
  const { chromium } = require('playwright');
  const executablePath = [chromium.executablePath(), '/usr/bin/chromium'].find(existsSync);
  if (!executablePath) return t.skip('未安装 Chromium');
  const bundle = await build({
    stdin: { contents: entry, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, jsx: 'automatic', write: false, define: { 'process.env.NODE_ENV': '"production"' },
  });
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await page.setContent('<main style="width:440px"></main><style>.recharts-responsive-container{height:230px!important}</style>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.waitForFunction(() => document.querySelectorAll('.recharts-surface circle').length === 53);
  await page.waitForFunction(() => /UCL/.test(document.querySelector('.recharts-surface')?.textContent ?? ''));
  const chart = await page.evaluate(() => {
    // 这里不能定义具名函数：tsx 会插入页面里不存在的 __name 辅助函数
    const svg = document.querySelector('.recharts-surface')!.getBoundingClientRect();
    return {
      ticks: [...document.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')].map((e) => e.textContent),
      labels: [...document.querySelectorAll('.recharts-surface text')].filter((e) => /CL/.test(e.textContent ?? ''))
        .map((e) => ({ text: e.textContent, left: e.getBoundingClientRect().left, fits: e.getBoundingClientRect().right <= svg.right + 1 })),
      lastPoint: Math.max(...[...document.querySelectorAll('.recharts-surface circle')].map((e) => e.getBoundingClientRect().right)),
    };
  });
  if (process.env.SPC_SHOT) await page.screenshot({ path: process.env.SPC_SHOT });
  assert.ok(chart.ticks.length >= 3);
  assert.equal(new Set(chart.ticks).size, chart.ticks.length, chart.ticks.join(' '));
  assert.deepEqual(chart.labels.map((l: { text: string }) => l.text).sort(), ['CL 10002.7', 'LCL 9979.95', 'UCL 10025.46']);
  for (const l of chart.labels) assert.ok(l.left >= chart.lastPoint && l.fits, JSON.stringify([l, chart.lastPoint]));
});
