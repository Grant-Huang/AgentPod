/**
 * Mermaid 初始化配置：语法错误的图表不能把 Mermaid 自带的错误图画进页面。
 *
 * 背景：Mermaid 12 在默认配置下解析失败时，除了抛异常，还会往 body 里留一张
 * “Syntax error in text”的错误图。模型写的图表经常有语法错误，这张图就会出现在首页。
 * 浏览器里已复现：不开 suppressErrorRendering 时页面残留错误图，开了就干净。
 * 这里只锁住配置本身（组件的回退逻辑依赖它），真实渲染行为靠浏览器复现验证。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { MERMAID_CONFIG } from '../src/components/mermaidConfig.ts';

test('关闭 Mermaid 自带的错误图渲染，避免错误图残留在页面里', () => {
  assert.equal(MERMAID_CONFIG.suppressErrorRendering, true);
});

test('图表文本来自模型输出：保持 strict 安全级别，且不在页面加载时自动扫描', () => {
  assert.equal(MERMAID_CONFIG.securityLevel, 'strict');
  assert.equal(MERMAID_CONFIG.startOnLoad, false);
});
