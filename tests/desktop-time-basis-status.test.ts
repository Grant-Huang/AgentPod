/**
 * 桌面外壳固定显示"时间基"（议题 151 的复测观察：设计器的提示词规则只有 2/3 次被模型遵守）。
 *
 * 做法：来源在读取结果的 data.time_base 里声明时间基（如 run_virtual_minute）时，
 * 由宿主（DesktopCanvas）从服务端返回的结果里取出，按来源分别记，交给状态条显示，
 * 不依赖模型生成的页面有没有写出来，页面也伪造不了（宿主只看服务端结果，不看页面消息）。
 *
 * 这里守住纯函数的行为和"组件确实接上了"；状态条的实际渲染另用浏览器核对（见合并请求描述）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  extractTimeBasis,
  formatTimeBases,
  mergeTimeBases,
  type DesktopTimeBasis,
} from '../src/shared/desktopTypes.ts';

describe('extractTimeBasis：读取来源在顶层或 Query data 里声明的字符串 time_base', () => {
  it('取到时间基和来源，空白会被去掉', () => {
    assert.deepEqual(
      extractTimeBasis({ ok: true, source: '  制造运营（分析场景）  ', data: { time_base: ' run_virtual_minute ', x: 1 } }),
      { source: '制造运营（分析场景）', timeBase: 'run_virtual_minute' },
    );
  });

  it('结果没带来源时 source 为空串，不编造', () => {
    assert.deepEqual(extractTimeBasis({ ok: true, data: { time_base: 'run_virtual_minute' } }), {
      source: '',
      timeBase: 'run_virtual_minute',
    });
  });

  it('没有声明、或声明得不合格，一律当作没有：不猜、不补', () => {
    const cases: Array<[string, Parameters<typeof extractTimeBasis>[0]]> = [
      ['调用失败的结果', { ok: false, data: { time_base: 'run_virtual_minute' } }],
      ['没有 data', { ok: true }],
      ['data 是数组', { ok: true, data: ['run_virtual_minute'] }],
      ['data 是字符串', { ok: true, data: 'time_base' }],
      ['data 里没有 time_base', { ok: true, data: { as_of: '2026-12-16' } }],
      ['time_base 不是字符串', { ok: true, data: { time_base: 5 } }],
      ['time_base 是空白', { ok: true, data: { time_base: '   ' } }],
      ['time_base 过长', { ok: true, data: { time_base: 'x'.repeat(65) } }],
      ['time_base 含控制字符', { ok: true, data: { time_base: 'run\nvirtual' } }],
      ['time_base 嵌在更深一层', { ok: true, data: { evidence: { time_base: 'run_virtual_minute' } } }],
    ];
    for (const [name, input] of cases) assert.equal(extractTimeBasis(input), null, name);
  });

  it('来源标签过长会被截断，不让一个超长文本撑爆状态条', () => {
    const r = extractTimeBasis({ ok: true, source: 'S'.repeat(500), data: { time_base: 'wall_clock' } });
    assert.equal(r?.source.length, 80);
  });
});

describe('mergeTimeBases：按来源分别记，混用两个来源时不互相覆盖', () => {
  const a: DesktopTimeBasis = { source: '分析场景', timeBase: 'run_virtual_minute' };
  const b: DesktopTimeBasis = { source: '工单快照', timeBase: 'wall_clock' };

  it('不同来源并列保留，顺序按首次出现', () => {
    assert.deepEqual(mergeTimeBases(mergeTimeBases([], a), b), [a, b]);
  });

  it('同一来源后到的覆盖先到的', () => {
    const next = { source: '分析场景', timeBase: 'wall_clock' };
    assert.deepEqual(mergeTimeBases([a, b], next), [next, b]);
  });

  it('没有变化时返回原数组（引用不变），不制造无谓刷新', () => {
    const prev = [a, b];
    assert.equal(mergeTimeBases(prev, { ...a }), prev);
  });

  it('不改传入的数组', () => {
    const prev = [a];
    mergeTimeBases(prev, b);
    assert.deepEqual(prev, [a]);
  });
});

describe('formatTimeBases：状态条文字', () => {
  it('没有声明时是空串，状态条不显示这一块', () => {
    assert.equal(formatTimeBases(undefined), '');
    assert.equal(formatTimeBases([]), '');
  });

  it('已知原值显示中文名，并带上来源', () => {
    assert.equal(
      formatTimeBases([{ source: '制造运营（分析场景）', timeBase: 'run_virtual_minute' }]),
      '时间基 制造运营（分析场景）：运行虚拟分钟',
    );
  });

  it('没见过的值原样显示，不猜；没有来源时不加冒号', () => {
    assert.equal(formatTimeBases([{ source: '', timeBase: 'shift_relative_minute' }]), '时间基 shift_relative_minute');
  });

  it('多个来源用分号并列', () => {
    assert.equal(
      formatTimeBases([
        { source: '分析场景', timeBase: 'run_virtual_minute' },
        { source: '工单快照', timeBase: 'wall_clock' },
      ]),
      '时间基 分析场景：运行虚拟分钟；工单快照：wall_clock',
    );
  });
});

it('顶层时间基区分同名世界，虚拟分钟和 UTC 分别展示', () => {
  const a = extractTimeBasis({ worldId: 'a', source: '生产', time_base: 'run_virtual_minute' })!;
  const b = extractTimeBasis({ worldId: 'b', source: '生产', time_base: 'UTC' })!;
  assert.equal(formatTimeBases(mergeTimeBases([a], b)), '时间基 生产（a）：运行虚拟分钟；生产（b）：UTC');
  assert.equal(extractTimeBasis({ time_base: 'UTC', data: { time_base: 'run_virtual_minute' } }), null);
});

describe('接线守卫：画布取值，工作区和设计预览面板都显示', () => {
  // 组件没有渲染测试，这里只防"有人删掉接线却没发现"；实际渲染由浏览器核对。
  const read = (p: string) => readFileSync(new URL(`../src/components/${p}`, import.meta.url), 'utf8');

  it('DesktopCanvas 从服务端结果取时间基并按来源累积，换版本时清空', () => {
    const src = read('DesktopCanvas.tsx');
    assert.match(src, /extractTimeBasis\(data\)/);
    assert.match(src, /mergeTimeBases\(timeBasesRef\.current, basis\)/);
    assert.match(src, /onStatusUpdate\(\{ timeBases: timeBasesRef\.current \}\)/);
    // 换桌面/版本时同时清空时间基和各操作的成熟度（旧版本读到的不能留在新版本的顶栏上）
    assert.match(src, /onStatusUpdateRef\.current\(\{[^}]*timeContext: undefined,[^}]*timeBases: \[\], readMaturity: \{\} \}\)/);
  });

  it('运行态工作区与设计预览面板都接上了证据标签', () => {
    // 标签本身的内容由 desktop-evidence-tags.test.ts 渲染核对
    assert.match(read('DesktopWorkspace.tsx'), /<DesktopEvidenceTags status=\{liveStatus\}/);
    assert.match(read('DesktopDesignPreviewPanel.tsx'), /<DesktopEvidenceTags status=\{liveStatus\}/);
  });
});
