/**
 * G-UI 沙箱内置图表/组件内核（desktopWidgetRuntime.ts）+ World emit_report_ui 暴露测试：
 *  1. 在隔离 vm 上下文中执行 wrapDesktopHtmlWithBridge 注入的 AgentPodDesktop SDK；
 *  2. 校验 26 类 A2UI 图表（含别名与预分箱/五数概括边界）均可正确 renderChart 产出合法 SVG/HTML；
 *  3. 校验 5 类 A2UI 容器组件（metric_grid / chart / table / insight / composite）均可 renderWidget；
 *  4. 校验 Pareto 80/20、Yamazumi LOB%、Histogram Cpk、VSM LT/PCE% 与 XSS 转义；
 *  5. 校验 desktopDesigner 系统提示词涵盖 26 类图型与 renderChart/renderWidget，且配置 World 后暴露 emit_report_ui。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, it } from 'node:test';
import {
  wrapDesktopHtmlWithBridge,
} from '../src/shared/desktopTypes.ts';
import type { A2UIChartType, A2UIComponent } from '../src/shared/types.ts';
import { designDesktopWithLLM } from '../server/desktopDesigner.ts';
import { computeShiftCapacity } from '../src/shared/scenarioShiftCapacity.ts';
import { BASELINE, snapshot as scenarioSnapshot } from './fixtures/scenario-shift-capacity.ts';
import { selectToolsForWorkflow } from '../server/harness/toolSelection.ts';
import { resetWorldRegistryForTests } from '../server/world/config.ts';
import { exampleRegistry } from './desktopReviewFixture.ts';

interface MockEl {
  nodeType: number;
  id: string;
  className: string;
  innerHTML: string;
  children: MockEl[];
  appendChild: (ch: MockEl) => MockEl;
  querySelector: (sel: string) => MockEl | null;
  attrs: Record<string, string>;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, value: string) => void;
}

function makeMockElement(): MockEl {
  const el: MockEl = {
    nodeType: 1,
    id: '',
    className: '',
    innerHTML: '',
    children: [],
    attrs: {},
    getAttribute(name: string) {
      return name in el.attrs ? el.attrs[name] : null;
    },
    setAttribute(name: string, value: string) {
      el.attrs[name] = String(value);
    },
    appendChild(ch: MockEl) {
      el.children.push(ch);
      return ch;
    },
    querySelector(sel: string) {
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        for (const c of el.children) {
          if (c.className.split(/\s+/).includes(cls)) return c;
        }
        // Check if innerHTML creates a container with that class
        if (el.innerHTML.includes(cls)) {
          const virtual = makeMockElement();
          virtual.className = cls;
          el.children.push(virtual);
          return virtual;
        }
      }
      return null;
    },
  };
  return el;
}

function bootWrappedDesktopSdk(keepTablesOpen = false) {
  const wrapped = wrapDesktopHtmlWithBridge('<!DOCTYPE html><html><head></head><body><div id="app"></div></body></html>', {
    desktopId: 'desk_test',
    keepTablesOpen,
    bridgeToken: 'tok_test',
    mode: 'preview',
    initialParams: { line_id: 'L1' },
  });

  // Extract inline bridge + widget runtime <script> block right before </head>
  const m = wrapped.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m, 'wrapDesktopHtmlWithBridge 必须注入桥接脚本');
  const scriptSrc = m[1];

  const byId = new Map<string, MockEl>();
  const appEl = makeMockElement();
  appEl.id = 'app';
  byId.set('app', appEl);

  const headEl = makeMockElement();
  const docEl = makeMockElement();
  const onMessage: Array<(event: { data: unknown }) => void> = [];

  const mockDocument = {
    head: headEl,
    documentElement: docEl,
    getElementById(id: string) {
      return byId.get(id) ?? null;
    },
    querySelector(sel: string) {
      if (sel.startsWith('#')) return byId.get(sel.slice(1)) ?? null;
      return appEl;
    },
    createElement(_tag: string) {
      return makeMockElement();
    },
  };

  const sandbox: Record<string, unknown> = {
    window: undefined as unknown,
    document: mockDocument,
    parent: { postMessage: () => {} },
    getComputedStyle: (element: { style: { display: string } }) => ({ display: element.style.display || 'none' }),
    addEventListener(type: string, callback: (event: { data: unknown }) => void) {
      if (type === 'message') onMessage.push(callback);
    },
    Math,
    Number,
    String,
    Array,
    Object,
    Date,
    JSON,
    RegExp,
    Error,
    isFinite: Number.isFinite,
    RTCPeerConnection: function () {},
    webkitRTCPeerConnection: function () {},
  };
  sandbox.window = sandbox;

  vm.runInNewContext(scriptSrc, sandbox);
  const sdk = (sandbox.window as any).AgentPodDesktop;
  assert.ok(sdk, 'window.AgentPodDesktop 应已挂载');
  return { sdk, headEl, mockDocument, hostRefresh: () => {
    for (const callback of onMessage) callback({ data: { __agentpodHost: true, token: 'tok_test', type: 'refresh' } });
  } };
}

/** 极简 DOM 里子元素不会并进父元素的 innerHTML，测试里把整棵树的 HTML 摊平再断言 */
function flatHtml(el: MockEl): string {
  return el.innerHTML + el.children.map(flatHtml).join('');
}

describe('G-UI 沙箱图表与组件内核 (desktopWidgetRuntime)', () => {
  it('设备表按列键取值并用标签作表头，OEE 区分缺失与 0%', () => {
    const { sdk } = bootWrappedDesktopSdk();
    const el = makeMockElement();
    sdk.renderWidget(el, {
      kind: 'table',
      columns: [{ key: 'id', label: '设备<编号>' }, { key: 'oee', label: 'OEE', format: 'percent' }, '故障分钟'],
      rows: [
        { id: 'VMC-01', oee: null, 故障分钟: 424 },
        { id: 'VMC-02', oee: 0, 故障分钟: 0 },
        { id: 'VMC-03', oee: 0.873, 故障分钟: 1 },
        { id: 'VMC-04', oee: { oee: 0.5 }, 故障分钟: { total: 3 } },
        { id: 'VMC-05', oee: Infinity },
        { id: 'VMC-06', oee: '0.8' },
      ],
    });
    assert.match(el.innerHTML, /<th>设备&lt;编号&gt;<\/th><th class="apw-num">OEE<\/th><th class="apw-num">故障分钟<\/th>/);
    assert.match(el.innerHTML, /<td>VMC-01<\/td><td class="apw-num">缺失<\/td><td class="apw-num">424<\/td>/);
    assert.match(el.innerHTML, /<td>VMC-02<\/td><td class="apw-num">0\.0%<\/td><td class="apw-num">0<\/td>/);
    assert.match(el.innerHTML, /<td>VMC-03<\/td><td class="apw-num">87\.3%<\/td><td class="apw-num">1<\/td>/);
    for (const id of ['VMC-04', 'VMC-05', 'VMC-06']) {
      assert.ok(el.innerHTML.includes(`<td>${id}</td><td class="apw-num">缺失</td><td class="apw-num">-</td>`));
    }
    assert.doesNotMatch(el.innerHTML, /NaN|Infinity|\[object Object\]/);
  });

  it('三项读取刷新省略空筛选，遇到限流或失败保留全部区块并恢复按钮', async () => {
    const { sdk, hostRefresh } = bootWrappedDesktopSdk();
    let click = async () => {};
    const button = {
      textContent: '刷新数据', disabled: false,
      addEventListener(type: string, handler: () => Promise<void>) {
        assert.equal(type, 'click');
        click = handler;
      },
    };
    const attributes = new Map<string, string>();
    const notice = { textContent: '', style: { display: '' }, setAttribute: (name: string, value: string) => attributes.set(name, value) };
    const sections = ['kpi', 'trend', 'equipment'].map(() => makeMockElement());
    let pendingFailure: Record<string, unknown> | undefined;
    let rejectRead = false;
    let rejectRender = false;
    let revision = 1;
    let calls = 0;
    sdk.invoke = async (id: string, params: unknown) => {
      calls++;
      if (id === 'equipment') {
        assert.deepEqual(JSON.parse(JSON.stringify(params)), { from_minute: 0, limit: 50, include_idle: false, line_id: 'L1' });
        if (rejectRead) throw Error('network failure');
        if (pendingFailure) return pendingFailure;
      }
      return { ok: true, data: `${id}:${revision}` };
    };
    const refresh = sdk.createReadRefresh({
      button, notice,
      reads: [
        { bindingId: 'kpi' },
        { bindingId: 'trend' },
        { bindingId: 'equipment', params: { from_minute: 0 }, filters: {
          equipment_id: '', work_center_id: '  ', cursor: null, limit: 50, include_idle: false, line_id: 'L1',
        } },
      ],
      render(replies: Array<{ data: string }>) {
        if (rejectRender) throw Error('invalid read shape');
        replies.forEach((reply, index) => { sections[index].innerHTML = reply.data; });
      },
    });
    const snapshot = () => sections.map(section => section.innerHTML);
    await refresh();
    assert.deepEqual(snapshot(), ['kpi:1', 'trend:1', 'equipment:1']);
    const original = snapshot();
    revision++;
    pendingFailure = { ok: false, code: 'RATE_LIMITED', error: '请求过快', retry_after_sec: 8 };
    const limited = click();
    assert.equal(button.disabled, true);
    assert.equal(button.textContent, '刷新中…');
    hostRefresh();
    await limited;
    assert.equal(calls, 6, '刷新期间忽略重复的宿主刷新');
    assert.deepEqual(snapshot(), original);
    assert.match(notice.textContent, /等待 8 秒/);
    assert.equal(notice.style.display, 'block');
    assert.equal(attributes.get('role'), 'status');
    assert.equal(button.disabled, false);
    assert.equal(button.textContent, '刷新数据');

    pendingFailure = { ok: false, code: 'TIMEOUT', error: '读取超时' };
    await click();
    assert.equal(notice.textContent, '读取超时');
    assert.deepEqual(snapshot(), original);
    assert.equal(button.disabled, false);

    pendingFailure = undefined;
    rejectRead = true;
    await click();
    assert.match(notice.textContent, /刷新失败/);
    assert.deepEqual(snapshot(), original);
    assert.equal(button.disabled, false);

    rejectRead = false;
    rejectRender = true;
    await click();
    assert.deepEqual(snapshot(), original);
    assert.equal(button.disabled, false);

    rejectRender = false;
    hostRefresh();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(snapshot(), ['kpi:2', 'trend:2', 'equipment:2']);
    assert.equal(notice.textContent, '');
    assert.equal(notice.style.display, 'none');
    assert.equal(button.disabled, false);
    assert.equal(button.textContent, '刷新数据');
  });

  it('注入的 AgentPodDesktop 包含 widgetsVersion = 1.1 与 renderChart / renderWidget', () => {
    const { sdk, headEl } = bootWrappedDesktopSdk();
    assert.equal(sdk.widgetsVersion, '1.1');
    assert.equal(typeof sdk.renderChart, 'function');
    assert.equal(typeof sdk.renderWidget, 'function');
    assert.deepEqual(JSON.parse(JSON.stringify(sdk.getInitialParams())), { line_id: 'L1' });

    const el = makeMockElement();
    const ok = sdk.renderChart(el, {
      chartType: 'bar',
      title: '测试',
      xKey: 'line',
      series: [{ dataKey: 'qty', name: '产量' }],
      data: [{ line: 'L1', qty: 100 }],
    });
    assert.equal(ok, true);
    assert.ok(headEl.children.length >= 1, '首次渲染应自动注入基础样式表');
  });

  /** 取出柱子几何：图例与网格不含 <title>，所以带 <title> 的 rect 就是数据柱 */
  const bars = (html: string) => [...html.matchAll(/<rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.-]+)" height="([\d.-]+)"[^>]*><title>([^<]*)<\/title>/g)]
    .map((m) => ({ x: +m[1], y: +m[2], w: +m[3], h: +m[4], tip: m[5] }));

  it('桌面双线按数据算最大缺口，不以最新一项或最大计划代替', () => {
    const { sdk } = bootWrappedDesktopSdk();
    const el = makeMockElement();
    const data = [{ 小时: '22时', 目标: 100, 完成: 99 }, { 小时: '23时', 目标: 90, 完成: 61 }, { 小时: '00时', 目标: 70, 完成: 67 }];
    sdk.renderChart(el, { chartType: 'line', xKey: '小时', series: [{ dataKey: '完成' }, { dataKey: '目标' }], meta: { unit: '件' }, data });
    assert.match(el.innerHTML, /23时少于计划 29件/);
  });

  it('横条按传入顺序绘制，尾部最大项可见', () => {
    const { sdk } = bootWrappedDesktopSdk();
    const el = makeMockElement();
    const data = Array.from({ length: 13 }, (_, i) => ({ k: '工序' + (i + 1), v: i + 1 }));
    sdk.renderChart(el, { chartType: 'horizontal_bar', xKey: 'k', series: [{ dataKey: 'v' }], data });
    assert.deepEqual(bars(el.innerHTML).map(b => b.tip), data.map(d => d.k + ': ' + d.v));
    assert.match(el.innerHTML, /最大项[\s\S]*工序13/);
  });

  it('柱长与数值成正比：0 没有高度，堆叠总高等于各段之和，负值从零线向下画', () => {
    const { sdk } = bootWrappedDesktopSdk();
    const draw = (spec: Record<string, unknown>) => {
      const el = makeMockElement();
      assert.equal(sdk.renderChart(el, { title: 't', xKey: 'k', ...spec }), true);
      return el.innerHTML;
    };
    const near = (a: number, b: number, why: string) => assert.ok(Math.abs(a - b) <= 0.3, `${why}: ${a} ≠ ${b}`);

    const barHtml = draw({ chartType: 'bar', series: [{ dataKey: 'v' }], data: [{ k: 'A', v: 500 }, { k: 'B', v: 250 }, { k: 'C', v: 0 }] });
    const [a, b, c] = bars(barHtml);
    near(a.h, b.h * 2, '500 应是 250 的两倍高');
    assert.equal(c.h, 0, '数值 0 不得有高度');
    assert.doesNotMatch(barHtml, />-\d/, '全部非负时不得出现负刻度');
    assert.deepEqual([...barHtml.matchAll(/text-anchor="end"[^>]*>([^<]+)</g)].map((m) => m[1]), ['0', '200', '400', '600'], '刻度取整');

    const [s1, s2, s3] = bars(draw({ chartType: 'stacked_bar', series: [{ dataKey: 'x' }, { dataKey: 'y' }], data: [{ k: 'A', x: 30, y: 60 }, { k: 'B', x: 90, y: 0 }] }));
    near(s2.h, s1.h * 2, '堆叠段与数值成正比');
    near(s1.h + s2.h, s3.h, '30+60 应与 90 等高');
    near(s2.y + s2.h, s1.y, '第二段落在第一段顶上');

    const [p, n] = bars(draw({ chartType: 'bar', series: [{ dataKey: 'v' }], data: [{ k: 'A', v: 40 }, { k: 'B', v: -20 }] }));
    near(p.y + p.h, n.y, '正负柱共用零线');
    near(p.h, n.h * 2, '负值按绝对值成比例');

    const [h1, h2, h3] = bars(draw({ chartType: 'horizontal_bar', series: [{ dataKey: 'v' }], data: [{ k: 'A', v: 40 }, { k: 'B', v: 0 }, { k: 'C', v: -20 }] }));
    near(h1.w, h3.w * 2, '横向条形负值成比例');
    assert.equal(h2.w, 0);

    const combo = draw({ chartType: 'combo', series: [{ dataKey: 'v', name: '产量' }, { dataKey: 'p', name: '良率' }], data: [{ k: 'A', v: 100, p: 96 }, { k: 'B', v: 120, p: 98 }] });
    assert.match(combo, />96</, '右轴刻度必须画出来');
    assert.match(combo, /良率（右轴）/);
    near(h3.x + h3.w, h1.x, '横向条形负值在零线左侧');
  });

  it('卡片不显示内部图型名，单位在标题行只出现一次；超过 50 行的表格写明截断', () => {
    const { sdk } = bootWrappedDesktopSdk();
    const chart = makeMockElement();
    sdk.renderChart(chart, { chartType: 'bar', title: '停机', xKey: 'k', series: [{ dataKey: 'v' }], thresholds: { unit: '分钟' }, data: [{ k: 'A', v: 3 }] });
    assert.doesNotMatch(chart.innerHTML, />bar</);
    assert.equal(chart.innerHTML.match(/单位: 分钟/g)?.length, 1);
    const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ id: 'WO-' + i, qty: i }));
    const big = makeMockElement();
    sdk.renderWidget(big, { kind: 'table', title: '工单', columns: ['id', 'qty'], rows: rows(60) });
    assert.match(big.innerHTML, /共 60 行，仅显示前 50 行/);
    const small = makeMockElement();
    sdk.renderWidget(small, { kind: 'table', title: '工单', columns: ['id', 'qty'], rows: rows(50) });
    assert.doesNotMatch(small.innerHTML, /仅显示前/);
  });

  it('全部 26 类 A2UIChartType 均可正常渲染输出 SVG 或结构化 HTML', () => {
    const { sdk } = bootWrappedDesktopSdk();

    const cases: Array<{ chartType: A2UIChartType; spec: Record<string, unknown>; expectSubstr: string }> = [
      { chartType: 'bar', spec: { xKey: 'k', series: [{ dataKey: 'v', name: 'V' }], data: [{ k: 'A', v: 10 }, { k: 'B', v: 20 }] }, expectSubstr: '<rect' },
      { chartType: 'horizontal_bar', spec: { xKey: 'k', series: [{ dataKey: 'v', name: 'V' }], data: [{ k: 'A', v: 10 }, { k: 'B', v: 20 }] }, expectSubstr: '<rect' },
      { chartType: 'stacked_bar', spec: { xKey: 'k', series: [{ dataKey: 'a', name: 'A' }, { dataKey: 'b', name: 'B' }], data: [{ k: 'L1', a: 5, b: 8 }] }, expectSubstr: '<rect' },
      { chartType: 'combo', spec: { xKey: 'k', series: [{ dataKey: 'a', name: 'A' }, { dataKey: 'b', name: 'B' }], data: [{ k: '周一', a: 100, b: 96.5 }, { k: '周二', a: 120, b: 97.2 }] }, expectSubstr: '<polyline' },
      { chartType: 'line', spec: { xKey: 'k', series: [{ dataKey: 'v', name: 'V' }], data: [{ k: 'D1', v: 95 }, { k: 'D2', v: 98 }] }, expectSubstr: '<polyline' },
      { chartType: 'area', spec: { xKey: 'k', series: [{ dataKey: 'v', name: 'V' }], data: [{ k: 'D1', v: 50 }, { k: 'D2', v: 80 }] }, expectSubstr: '<polygon' },
      { chartType: 'pie', spec: { xKey: 'k', series: [{ dataKey: 'v', name: 'V' }], data: [{ k: '单一占比', v: 100 }] }, expectSubstr: '<circle' },
      { chartType: 'scatter', spec: { xKey: 'x', labelKey: 'n', series: [{ dataKey: 'y', name: 'Y' }], data: [{ n: 'M1', x: 10, y: 20 }, { n: 'M2', x: 20, y: 40 }] }, expectSubstr: '<circle' },
      { chartType: 'radar', spec: { xKey: 'k', series: [{ dataKey: 'v', name: '评分' }], data: [{ k: '质量', v: 90 }, { k: '交付', v: 85 }, { k: '效率', v: 88 }] }, expectSubstr: '<polygon' },
      { chartType: 'funnel', spec: { xKey: 'k', series: [{ dataKey: 'v', name: '数量' }], data: [{ k: '投料', v: 1000 }, { k: '良品', v: 920 }] }, expectSubstr: '92%' },
      { chartType: 'pareto', spec: { xKey: 'reason', series: [{ dataKey: 'min', name: '耗时' }], data: [{ reason: '换型', min: 40 }, { reason: '故障', min: 120 }, { reason: '缺料', min: 40 }] }, expectSubstr: '前 2 项累计占 80% 主因' },
      { chartType: 'waterfall', spec: { xKey: 'stage', series: [{ dataKey: 'val', name: 'OEE' }], data: [{ stage: '理论', val: 100 }, { stage: '停机', val: -12 }, { stage: '换型', val: -6 }, { stage: 'OEE', val: 82 }] }, expectSubstr: '净结果 82' },
      { chartType: 'spc_control', spec: { xKey: 'lot', series: [{ dataKey: 'val', name: '尺寸' }], thresholds: { target: 10, ucl: 12, lcl: 8 }, data: [{ lot: '1', val: 10 }, { lot: '2', val: 12.5 }, { lot: '3', val: 9.8 }] }, expectSubstr: '超限点数 1' },
      { chartType: 'heatmap', spec: { xKey: 'shift', labelKey: 'line', series: [{ dataKey: 'cnt', name: '异常' }], data: [{ line: 'L1', shift: '白班', cnt: 3 }, { line: 'L1', shift: '夜班', cnt: 9 }] }, expectSubstr: 'apw-tbl' },
      { chartType: 'gauge', spec: { xKey: 'k', series: [{ dataKey: 'v', name: '达成' }], thresholds: { target: 85, unit: '%' }, data: [{ k: 'OEE', v: 87.5 }] }, expectSubstr: '87.5%' },
      { chartType: 'yamazumi', spec: { xKey: 'st', series: [{ dataKey: 'va', name: 'VA' }, { dataKey: 'nva', name: 'NVA' }], thresholds: { target: 60, unit: 's' }, data: [{ st: '工位1', va: 40, nva: 10 }, { st: '工位2', va: 45, nva: 5 }] }, expectSubstr: '线平衡率 LOB' },
      { chartType: 'histogram', spec: { xKey: 'id', series: [{ dataKey: 'v', name: '直径' }], thresholds: { lsl: 9.5, usl: 10.5 }, data: [{ id: '1', v: 9.9 }, { id: '2', v: 10.0 }, { id: '3', v: 10.1 }, { id: '4', v: 10.05 }, { id: '5', v: 9.95 }] }, expectSubstr: 'Cpk' },
      { chartType: 'dumbbell', spec: { xKey: 'line', series: [{ dataKey: 'before', name: '前' }, { dataKey: 'after', name: '后' }], thresholds: { unit: 'm' }, data: [{ line: 'L1', before: 45, after: 18 }] }, expectSubstr: '-27m' },
      { chartType: 'boxplot', spec: { xKey: 'grp', series: [{ dataKey: 'min' }, { dataKey: 'q1' }, { dataKey: 'median' }, { dataKey: 'q3' }, { dataKey: 'max' }], data: [{ grp: '早班', min: 10, q1: 12, median: 15, q3: 18, max: 22 }] }, expectSubstr: 'IQR=[12,18]' },
      { chartType: 'quadrant', spec: { xKey: 'x', labelKey: 'item', series: [{ dataKey: 'y', name: 'Y' }], thresholds: { xTarget: 50, yTarget: 50 }, data: [{ item: 'A', x: 70, y: 80 }, { item: 'B', x: 20, y: 30 }] }, expectSubstr: '基准线 X=50' },
      { chartType: 'gantt', spec: { xKey: 'wo', labelKey: 'status', series: [{ dataKey: 's', name: '开工' }, { dataKey: 'e', name: '完工' }], data: [{ wo: 'WO-1', status: '运行', s: '08:00', e: '10:30' }, { wo: 'WO-2', status: '停机', s: '10:30', e: '11:15' }] }, expectSubstr: '#DC2626' },
      { chartType: 'treemap', spec: { xKey: 'name', labelKey: 'ws', series: [{ dataKey: 'amt', name: '金额' }], thresholds: { unit: '万' }, data: [{ ws: '冲压', name: 'A件', amt: 50 }, { ws: '机加', name: 'B件', amt: 30 }] }, expectSubstr: '总计 80万' },
      { chartType: 'tornado', spec: { xKey: 'factor', series: [{ dataKey: 'lo', name: '低' }, { dataKey: 'hi', name: '高' }], thresholds: { target: 0 }, data: [{ factor: '停机', lo: -8, hi: 2 }, { factor: '良率', lo: -3, hi: 4 }] }, expectSubstr: '基准线 0' },
      { chartType: 'vsm', spec: { xKey: 'step', series: [{ dataKey: 'va', name: 'VA' }, { dataKey: 'nva', name: 'NVA' }, { dataKey: 'wip', name: 'WIP' }], thresholds: { unit: 'm' }, data: [{ step: '焊接', va: 10, nva: 30, wip: 50 }, { step: '总装', va: 15, nva: 45, wip: 20 }] }, expectSubstr: 'PCE 25%' },
      { chartType: 'andon', spec: { xKey: 'eq', labelKey: 'st', series: [{ dataKey: 'oee', name: 'OEE' }], thresholds: { target: 85, unit: '%' }, data: [{ eq: 'CNC-1', st: '运行中', oee: 91 }, { eq: 'CNC-2', st: '故障停机', oee: 42 }] }, expectSubstr: '正常 1 · 预警 0 · 停机 1' },
      { chartType: 'sankey', spec: { xKey: 'src', labelKey: 'dst', series: [{ dataKey: 'qty', name: '数量' }], data: [{ src: '投料', dst: '良品', qty: 900 }, { src: '投料', dst: '报废', qty: 100 }] }, expectSubstr: '总流入 1,000' },
    ];

    assert.equal(cases.length, 26, '测试矩阵必须覆盖全部 26 类图表');

    for (const c of cases) {
      const el = makeMockElement();
      const ok = sdk.renderChart(el, { chartType: c.chartType, title: c.chartType, ...c.spec });
      assert.equal(ok, true, `${c.chartType} 渲染返回值应为 true`);
      assert.ok(el.innerHTML.includes(c.expectSubstr), `${c.chartType} 渲染结果应包含 ${c.expectSubstr}，实际: ${el.innerHTML.slice(0, 300)}`);
    }

    // 预分箱直方图模式也应正常工作
    const preBinEl = makeMockElement();
    assert.equal(
      sdk.renderChart(preBinEl, {
        chartType: 'histogram',
        title: '预分箱',
        xKey: 'range',
        series: [{ dataKey: 'count', name: '频数' }],
        data: [{ range: '0~10', count: 12 }, { range: '10~20', count: 28 }],
      }),
      true,
    );
    assert.ok(preBinEl.innerHTML.includes('已分箱直方图 · 样本总数 N=40'));
  });

  it('renderWidget 给组件打"可引用"标记：容器带标题，指标卡按卡片名，页面声明的 bindingId 一并带上，已有标记不覆盖', () => {
    const { sdk, mockDocument } = bootWrappedDesktopSdk();
    const el = mockDocument.querySelector('#app') as unknown as MockEl;
    sdk.renderWidget(el, {
      id: 'kpi_ref',
      kind: 'metric_grid',
      title: '质量总览',
      bindingId: 'mes_quality_read_overview',
      items: [{ label: '首过率 (FPY) "x"', value: '95.1%' }],
    });
    assert.equal(el.attrs['data-apw-ref'], '质量总览');
    assert.equal(el.attrs['data-apw-binding'], 'mes_quality_read_overview');
    // 指标卡单独可引用，卡片名里的引号被转义，不能破坏属性
    assert.match(el.innerHTML, /class="apw-kpi-item" data-apw-ref="首过率 \(FPY\) &quot;x&quot;" data-apw-binding="mes_quality_read_overview"/);

    // 页面自己已写的标记不被覆盖；没有标题的组件不打标记
    const el2 = makeMockElement();
    el2.setAttribute('data-apw-ref', '页面自定');
    sdk.renderWidget(el2, { id: 'i', kind: 'insight', title: '别的名字', summary: 's' });
    assert.equal(el2.attrs['data-apw-ref'], '页面自定');
    const el3 = makeMockElement();
    sdk.renderWidget(el3, { id: 't', kind: 'table', columns: ['a'], rows: [{ a: 1 }] });
    assert.equal('data-apw-ref' in el3.attrs, false);
  });

  it('运行态才安装交互桥接（划选/组件引用/控件值）；设计预览不装', () => {
    const preview = wrapDesktopHtmlWithBridge('<html></html>', { desktopId: 'd', bridgeToken: 't', mode: 'preview' });
    const runtime = wrapDesktopHtmlWithBridge('<html></html>', { desktopId: 'd', bridgeToken: 't', mode: 'runtime' });
    // 两种模式脚本相同，由脚本内的 CFG.mode 判断；这里只确认脚本里确有这三类上报
    for (const html of [preview, runtime]) {
      assert.match(html, /post\('selection'/);
      assert.match(html, /post\('pick'/);
      assert.match(html, /post\('controls'/);
      assert.match(html, /CFG\.mode === 'runtime'/);
    }
  });

  it('全部 5 类 A2UIComponent（metric_grid / chart / table / insight / composite）均可 renderWidget 并防 XSS', () => {
    const { sdk } = bootWrappedDesktopSdk();

    const widgets: A2UIComponent[] = [
      {
        id: 'kpi_1',
        kind: 'metric_grid',
        title: '核心指标 <script>alert(1)</script>',
        items: [{ label: 'OEE', value: '86.4%', delta: '+2.1%', tone: 'positive', sparkline: [82, 84, 86.4] }],
      },
      {
        id: 'tbl_1',
        kind: 'table',
        title: '工单表',
        columns: ['wo', 'qty'],
        rows: [{ wo: 'WO-1 <img onerror=x>', qty: 120 }],
      },
      {
        id: 'ins_1',
        kind: 'insight',
        title: '停机根因',
        summary: '<b>换型时间过长</b>占停机 42%',
        tone: 'warning',
      },
      {
        id: 'comp_1',
        kind: 'composite',
        title: '产线驾驶舱',
        children: [
          {
            id: 'c_chart',
            kind: 'chart',
            layout: 'wide',
            title: '安灯状态',
            chartType: 'andon',
            xKey: 'eq',
            labelKey: 'st',
            series: [{ dataKey: 'val', name: 'OEE' }],
            data: [{ eq: 'CNC-1', st: '运行', val: 92 }],
          },
          {
            id: 'c_ins',
            kind: 'insight',
            layout: 'narrow',
            title: '结论',
            summary: '当前运行稳定',
            tone: 'positive',
          },
        ],
      },
    ];

    for (const w of widgets) {
      const el = makeMockElement();
      const ok = sdk.renderWidget(el, w);
      assert.equal(ok, true, `${w.kind} renderWidget 应成功`);
      assert.ok(!el.innerHTML.includes('<script>alert(1)'), `${w.kind} 必须转义尖括号防止 XSS`);
    }

    // composite 应创建 .apw-comp-grid 并挂载 2 个子格
    const compEl = makeMockElement();
    assert.equal(sdk.renderWidget(compEl, widgets[3]), true);
    const grid = compEl.querySelector('.apw-comp-grid');
    assert.ok(grid && grid.children.length === 2);
    assert.ok(grid.children[0].innerHTML.includes('apw-andon-grid'));
    assert.ok(grid.children[1].innerHTML.includes('当前运行稳定'));
  });

  it('desktopDesigner 系统提示注入全部 26 类图型说明与 renderChart / renderWidget 用法', async () => {
    const seenSystems: string[] = [];
    const reg = exampleRegistry();
    await designDesktopWithLLM({
      spec: {
        goal: '看产线综合看板',
        sections: ['KPI', 'Andon'],
        metrics: ['OEE'],
        bindings: [{ worldId: 'mes', operationId: 'wo_list' }],
        blocks: [{ id: 'qty', label: '数量', worldId: 'mes', operationId: 'wo_list', type: 'number', path: 'data.qty' }],
        dataGaps: [],
        questions: [],
        assumptions: [],
      },
      prompt: '生成综合产线看板',
      endpoint: { provider: 'gemini', modelId: 'gemini-3-flash' },
      reg,
      invokeModel: async (req) => {
        seenSystems.push(req.systemInstruction ?? '');
        return {
          text: JSON.stringify({
            name: '综合看板',
            description: 'd',
            category: 'oee',
            summary: 'ok',
            manifest: { worldIds: ['mes'], operations: [{ id: 'wo_list', worldId: 'mes', operationId: 'wo_list', mode: 'query' }], intents: [], acceptsParams: [] },
            html: '<!DOCTYPE html><html><body>ok</body></html>',
          }),
          toolCalls: [],
        };
      },
    });

    const sys = seenSystems.join('\n');
    assert.match(sys, /找落后时段.*"chartType":"line"/);
    assert.match(sys, /找最长停机.*"chartType":"horizontal_bar"/);
    assert.ok(sys.includes('window.AgentPodDesktop.renderChart'));
    assert.ok(sys.includes('window.AgentPodDesktop.renderWidget'));
    for (const ct of ['pareto', 'waterfall', 'spc_control', 'yamazumi', 'vsm', 'andon', 'sankey', 'gantt', 'treemap', 'tornado']) {
      assert.ok(sys.includes(ct), `设计器提示词应包含图型 ${ct}`);
    }
  });
});

describe('World 外部世界对话自动解锁 emit_report_ui', () => {
  const origCwd = process.cwd();
  afterEach(() => {
    resetWorldRegistryForTests();
    process.chdir(origCwd);
  });

  it('已配置 .agentpod_worlds.json 且路由到一般问答时自动暴露 emit_report_ui', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldui-'));
    try {
      process.chdir(dir);
      resetWorldRegistryForTests();
      fs.writeFileSync(
        path.join(dir, '.agentpod_worlds.json'),
        JSON.stringify({
          worlds: [
            {
              id: 'sim_mes',
              label: '仿真 MES',
              type: 'mcp-world',
              command: process.execPath,
              args: [path.resolve(origCwd, 'tests/fixtures/fake-world-server.mjs')],
            },
          ],
        }),
      );
      const tools = selectToolsForWorkflow('general_qa', [], false, '看看 L1 产线今天工单进度并出个图');
      assert.ok(tools.includes('world_observe'));
      assert.ok(tools.includes('world_query'));
      assert.ok(tools.includes('emit_report_ui'), 'World 对话应暴露 emit_report_ui');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('G-UI 沙箱：scenario（班次产能试算，只读）', () => {
  const withAlloc = (over: Record<string, unknown> = {}) => ({ ...scenarioSnapshot(), currentAllocation: BASELINE, ...over });

  it('用与会话报告同一份内核计算：数字与宿主侧 computeShiftCapacity 一致，名义节拍提示常显', () => {
    const { sdk } = bootWrappedDesktopSdk();
    const el = makeMockElement();
    assert.equal(sdk.renderWidget(el, { id: 's1', kind: 'scenario', scenarioType: 'shift_capacity', snapshot: withAlloc(), title: 'L1 试算' }), true);
    const html = flatHtml(el);
    const host = computeShiftCapacity(withAlloc() as never, BASELINE as never);
    assert.equal(host.lineCapacity, 105, '夹具基线整线产能 105（与第一步固定验收用例一致）');
    assert.match(html, /105/);
    assert.match(html, /可行，但未达需求/);
    assert.match(html, /data-testid="scenario-nominal-note"/);
    assert.match(html, /名义节拍/);
    assert.match(html, /aria-label="装配分配人数"/);
    assert.match(html, /aria-label="需求目标"/);
    assert.match(html, /不核验来源/, '桌面通道无法核验页面是否改过快照，界面如实说明');
  });

  it('页面不得另传基线；没有当前实际分配的快照不做试算', () => {
    const { sdk } = bootWrappedDesktopSdk();
    const a = makeMockElement();
    assert.equal(sdk.renderWidget(a, { kind: 'scenario', snapshot: withAlloc(), baseline: BASELINE }), false);
    assert.match(flatHtml(a), /不接受页面传入的基线/);
    const b = makeMockElement();
    assert.equal(sdk.renderWidget(b, { kind: 'scenario', snapshot: scenarioSnapshot() }), false);
    assert.match(flatHtml(b), /没有当前实际分配/);
    const c = makeMockElement();
    assert.equal(sdk.renderWidget(c, { kind: 'scenario' }), false);
    assert.match(flatHtml(c), /缺少快照/);
    const d = makeMockElement();
    assert.equal(sdk.renderWidget(d, { kind: 'scenario', scenarioType: 'other', snapshot: withAlloc() }), false);
  });

  it('工序名与标题里的 HTML 被转义（防 XSS）', () => {
    const { sdk } = bootWrappedDesktopSdk();
    const snap = withAlloc();
    (snap.processes as Array<{ name: string }>)[0].name = '<img src=x onerror=alert(1)>';
    const el = makeMockElement();
    sdk.renderWidget(el, { kind: 'scenario', snapshot: snap, title: '<script>alert(2)</script>' });
    const html = flatHtml(el);
    assert.doesNotMatch(html, /<img src=x/);
    assert.doesNotMatch(html, /<script>alert\(2\)/);
    assert.match(html, /&lt;img/);
  });

  it('输入有误时不出任何产能数字', () => {
    const { sdk } = bootWrappedDesktopSdk();
    const snap = withAlloc();
    (snap.processes as unknown as Array<Record<string, unknown>>)[1].laborTime = { value: -1, unit: '人分钟/件' };
    const el = makeMockElement();
    sdk.renderWidget(el, { kind: 'scenario', snapshot: snap });
    const html = flatHtml(el);
    assert.match(html, /输入有误，无法计算/);
    assert.doesNotMatch(html, /data-testid="scenario-nominal-note"/);
  });
});

it('首页仅收起完整普通批量表，异常、限制与用户点名的表保持标准视窗', () => {
  const rows = Array.from({ length: 20 }, (_, id) => ({ id, 记录: '正常' }));
  function render(extra: object, keepTablesOpen = false) {
    const { sdk } = bootWrappedDesktopSdk(keepTablesOpen);
    const el = makeMockElement();
    sdk.renderWidget(el, { kind: 'table', columns: ['id', '记录'], rows, ...extra });
    return el.innerHTML;
  }
  assert.match(render({}), /展开表格（20 行）/);
  assert.match(render({}), /<td[^>]*>19<\/td>/);
  assert.doesNotMatch(render({}, true), /展开表格/);
  const warning = render({ warning: '来源受限 <test>', stale: true });
  assert.match(warning, /来源受限 &lt;test&gt; · 数据已过期/);
  assert.doesNotMatch(warning, /展开表格/);
  for (const patch of [{ role: 'primary' }, { role: 'support' }, { linked: true }, { totalRows: 21 }, { rows: [...rows, ...rows, ...rows] }, { partialNote: '仅取一页' }, { blockLabel: '故障' },
    { rows: rows.slice(0, 4) }, { rows: [...rows, { id: 21, 记录: '班次未结束' }] },
    { rows: [...rows, { id: 21, 记录: '归属不明' }] }, { severity: 'critical' }, { rows: [...rows, { id: 21, 记录: '逾期' }] }]) {
    assert.doesNotMatch(render(patch), /展开表格/);
  }
});
