// 会话历史栏宽度/拖拽折叠逻辑的单元测试
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  SIDEBAR_COLLAPSE_THRESHOLD,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  clampSidebarWidth,
  parseStoredSidebarWidth,
  resolveSidebarDrag,
} from '../src/shared/sidebarLayout.ts';

test('clampSidebarWidth：限制在区间内，非数字回退默认值', () => {
  assert.equal(clampSidebarWidth(100), SIDEBAR_MIN_WIDTH);
  assert.equal(clampSidebarWidth(9999), SIDEBAR_MAX_WIDTH);
  assert.equal(clampSidebarWidth(300.4), 300);
  assert.equal(clampSidebarWidth(Number.NaN), SIDEBAR_DEFAULT_WIDTH);
});

test('resolveSidebarDrag：正常拖拽只改宽度，不触发折叠', () => {
  assert.deepEqual(resolveSidebarDrag(268, 50), { width: 318, collapse: false });
  // 刚好到最小宽度附近也不折叠
  assert.equal(resolveSidebarDrag(268, -48).width, SIDEBAR_MIN_WIDTH);
  assert.equal(resolveSidebarDrag(268, -48).collapse, false);
});

test('resolveSidebarDrag：拖到阈值以下 → 折叠意图，但显示宽度不会比最小值更窄', () => {
  const r = resolveSidebarDrag(268, -(268 - SIDEBAR_COLLAPSE_THRESHOLD + 1));
  assert.equal(r.collapse, true);
  assert.equal(r.width, SIDEBAR_MIN_WIDTH);
});

test('resolveSidebarDrag：向右拖超过最大值时封顶', () => {
  assert.equal(resolveSidebarDrag(400, 500).width, SIDEBAR_MAX_WIDTH);
});

test('parseStoredSidebarWidth：空值、脏数据回退默认，合法值保留', () => {
  assert.equal(parseStoredSidebarWidth(null), SIDEBAR_DEFAULT_WIDTH);
  assert.equal(parseStoredSidebarWidth(''), SIDEBAR_DEFAULT_WIDTH);
  assert.equal(parseStoredSidebarWidth('abc'), SIDEBAR_DEFAULT_WIDTH);
  assert.equal(parseStoredSidebarWidth('300'), 300);
  assert.equal(parseStoredSidebarWidth('50'), SIDEBAR_MIN_WIDTH);
});
