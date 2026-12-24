/**
 * 输入法（IME）组合输入判断：Enter 在中文输入法里是"确认拼音候选"，不能当作提交。
 * 这是纯逻辑；各输入框是否真的接了它，由浏览器检查（见 PR 描述）与下面的接线测试共同保证。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { isConfirmEnter, isImeComposing, isSubmitEnter, type KeyEventLike } from '../src/shared/ime.ts';

const ev = (over: Partial<KeyEventLike>): KeyEventLike => ({ key: 'Enter', ...over });

describe('isImeComposing', () => {
  it('nativeEvent.isComposing 为 true：组合中', () => {
    assert.equal(isImeComposing(ev({ nativeEvent: { isComposing: true } })), true);
  });
  it('keyCode 229：组合刚结束的那次按键（Safari 等 isComposing 已是 false），也算组合中', () => {
    assert.equal(isImeComposing(ev({ keyCode: 229, nativeEvent: { isComposing: false } })), true);
  });
  it('两个标记都没有：不是组合中（没有 nativeEvent 的合成事件也不抛错）', () => {
    assert.equal(isImeComposing(ev({})), false);
    assert.equal(isImeComposing(ev({ keyCode: 13, nativeEvent: { isComposing: false } })), false);
  });
});

describe('isSubmitEnter（聊天输入框的提交手势）', () => {
  it('单独的 Enter 提交', () => assert.equal(isSubmitEnter(ev({ keyCode: 13 })), true));
  it('Shift+Enter 留给换行，不提交', () => assert.equal(isSubmitEnter(ev({ shiftKey: true })), false));
  it('输入法组合中的 Enter 不提交（两种标记都要拦）', () => {
    assert.equal(isSubmitEnter(ev({ nativeEvent: { isComposing: true } })), false);
    assert.equal(isSubmitEnter(ev({ keyCode: 229 })), false);
  });
  it('不是 Enter 的按键不提交', () => assert.equal(isSubmitEnter({ key: 'a' }), false));
});

describe('isConfirmEnter（单行输入框的确认手势）', () => {
  it('Enter 确认，Shift 不影响', () => {
    assert.equal(isConfirmEnter(ev({})), true);
    assert.equal(isConfirmEnter(ev({ shiftKey: true })), true);
  });
  it('输入法组合中的 Enter 不确认', () => {
    assert.equal(isConfirmEnter(ev({ nativeEvent: { isComposing: true } })), false);
    assert.equal(isConfirmEnter(ev({ keyCode: 229 })), false);
  });
  it('不是 Enter 的按键不确认', () => assert.equal(isConfirmEnter({ key: 'Escape' }), false));
});

describe('接线：所有"按 Enter 提交/确认"的文本输入都经过共用判断', () => {
  // 这些文件里不允许再出现手写的、没判断输入法的 `e.key === 'Enter'`（A2UI/侧栏拖拽条等按钮型控件不在此列）
  const files = [
    'src/components/session/Composer.tsx',
    'src/components/session/SessionTitle.tsx',
    'src/components/ChatHistorySidebar.tsx',
    'src/components/DesktopFloatingChat.tsx',
    'src/components/DesktopDesignSessionView.tsx',
  ];
  for (const f of files) {
    it(`${f} 没有绕过共用判断的 Enter 处理`, () => {
      const src = fs.readFileSync(path.resolve(process.cwd(), f), 'utf8');
      const raw = src.split('\n').filter((l) => /e\.key === 'Enter'/.test(l) && !/isComposing|isImeComposing/.test(l));
      assert.deepEqual(raw, [], `发现手写的 Enter 处理：\n${raw.join('\n')}`);
    });
  }
});
