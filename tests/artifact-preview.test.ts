/** HTML 产物预览：链接接管脚本、外部地址判断、新窗口外壳仍在沙箱里 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { artifactWindowHtml, externalLink, withArtifactLinks } from '../src/shared/artifactPreview.ts';

it('脚本追加在末尾，页面原有的 doctype 保持在最前', () => {
  const out = withArtifactLinks('<!DOCTYPE html><p>x</p>');
  assert.ok(out.startsWith('<!DOCTYPE html><p>x</p>'));
  assert.match(out, /addEventListener\('click'/);
});

it('只放行 http / https / mailto；相对路径与脚本地址不打开', () => {
  assert.equal(externalLink('https://example.com/a'), 'https://example.com/a');
  assert.equal(externalLink('//example.com/a'), 'https://example.com/a');
  assert.equal(externalLink('mailto:a@example.com'), 'mailto:a@example.com');
  for (const bad of ['page2.html', '/api/health', 'javascript:alert(1)', 'file:///etc/passwd', undefined, 1]) {
    assert.equal(externalLink(bad), undefined);
  }
});

it('新窗口外壳：产物只在 allow-scripts 沙箱里，标题和内容不能逃出属性', () => {
  const out = artifactWindowHtml('</title><script>bad()</script>', '"></iframe><script>evil()</script>');
  assert.match(out, /<iframe sandbox="allow-scripts"/);
  assert.doesNotMatch(out, /allow-same-origin/);
  assert.ok(!out.includes('<script>evil()'));
  assert.ok(!out.includes('<script>bad()'));
});
