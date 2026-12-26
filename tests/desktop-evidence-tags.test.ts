/**
 * 桌面外壳的证据标签（副顶栏与证据条合成一行）：
 * 影响判断的信息不点开也必须看得到；收进弹层的内容一项不少，几种时间分列。
 * 弹层的开合需要真实 DOM，由浏览器核对。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DesktopEvidenceDetails, DesktopEvidenceTags } from '../src/components/DesktopEvidenceTags.tsx';
import { summarizeEvidence } from '../src/shared/desktopEvidenceView.ts';
import { shortTimeBases, type DesktopLiveStatus } from '../src/shared/desktopTypes.ts';

const entry = (over = {}) => ({ bindingId: 'wo', source: 'MES', evidence: 'line=L1（来源执行） · 仅限本次返回，不代表全厂', truncated: false, scoped: true, ...over });
const STATUS: DesktopLiveStatus = {
  source: 'MES', asOf: '2026-12-24T08:00:00+08:00', receivedAt: '2026-12-24T00:00:05Z',
  timeContext: { businessAsOf: '2026-12-24T07:58:00+08:00', capturedAt: '2026-12-24T07:59:00+08:00' } as never,
  timeBases: [{ source: 'MES', timeBase: 'rfc3339', nature: 'run' }],
  readMaturity: { wo: 'unknown' }, evidence: [entry()],
};
const tags = (status?: DesktopLiveStatus) => renderToStaticMarkup(React.createElement(DesktopEvidenceTags, { status }));

describe('一行里常驻的标签', () => {
  it('未验证、时间基不点开就能看到；弹层默认收起', () => {
    const html = tags(STATUS);
    assert.match(html, />数据未验证</);
    assert.match(html, />时间基 仿真数据 · 带时区时刻</);
    assert.match(html, /aria-expanded="false"/);
    assert.doesNotMatch(html, /role="dialog"/);
  });
  it('结果被截断直接写在按钮上，优先于范围未声明；还没读取时不出现按钮', () => {
    assert.match(tags({ ...STATUS, evidence: [entry({ scoped: false }), entry({ truncated: true })] }), /数据范围：结果已截断/);
    // 只读到一部分时也写在按钮上，优先于范围未声明；来源没说清楚时用“可能”
    assert.deepEqual(summarizeEvidence([entry({ scoped: false, partial: 'more' })]), { label: '数据范围：仅部分数据', warn: true });
    assert.deepEqual(summarizeEvidence([entry({ scoped: false, partial: 'maybe' })]), { label: '数据范围：可能不完整', warn: true });
    assert.deepEqual(summarizeEvidence([entry({ scoped: false })]), { label: '数据范围：未声明', warn: false });
    assert.deepEqual(summarizeEvidence([entry()]), { label: '数据范围', warn: false });
    assert.equal(summarizeEvidence([]), null);
    assert.doesNotMatch(tags({ ...STATUS, evidence: [] }), /数据范围/);
    assert.equal(tags(undefined), '');
  });
  it('多个来源时间基不同时，短标签仍写明各自来源', () => {
    const list = [{ source: 'A', timeBase: 'rfc3339' }, { source: 'B', timeBase: 'UTC' }];
    assert.equal(shortTimeBases(list), '时间基 A：带时区时刻；B：UTC');
    assert.equal(shortTimeBases([list[0], { ...list[0], source: 'B' }]), '时间基 带时区时刻');
    // 时刻写法相同但一个仿真一个实时：必须分别写明，不能合并成一条
    assert.equal(shortTimeBases([{ ...list[0], nature: 'run' }, { ...list[0], source: 'B', nature: 'live_source' }]), '时间基 A：仿真数据 · 带时区时刻；B：实时数据 · 带时区时刻');
    assert.equal(shortTimeBases([]), '');
  });
});

it('弹层：业务、采集、本机接收分列，范围与成熟度说明完整', () => {
  const html = renderToStaticMarkup(React.createElement(DesktopEvidenceDetails, { status: STATUS, shiftLine: '白班 2026-12-24' }));
  for (const text of ['业务截至 2026-12-24T07:58:00+08:00', '>2026-12-24T07:59:00+08:00<', '>2026-12-24T00:00:05Z<', '白班 2026-12-24',
    '>MES：仿真数据 · 带时区时刻<', 'wo：line=L1（来源执行） · 仅限本次返回，不代表全厂', '未验证：wo', '不要当作已确认的事实']) assert.ok(html.includes(text), text);
});
