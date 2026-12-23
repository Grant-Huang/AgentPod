/**
 * HTML 产物预览的链接处理。
 *
 * 预览放在 sandbox="allow-scripts" 的 srcdoc 框架里：srcdoc 的基准地址是主站，所以连页内目录链接（#章节）
 * 都会变成“跳转到主站地址”，再被主站的 frame-src 策略拦下，用户看到“该内容被屏蔽了”。
 * 这里在页面末尾追加一段脚本接管点击：页内链接直接滚动，外部链接交给宿主在新标签页打开。
 * 沙箱权限和主站策略都不放宽。
 */

export const ARTIFACT_LINK_MESSAGE = 'agentpod-artifact-link';

const LINK_SCRIPT = `<script>
(function () {
  document.addEventListener('click', function (e) {
    // 页面自己处理过的点击不再干预
    if (e.defaultPrevented || !e.target || !e.target.closest) return;
    var a = e.target.closest('a, area');
    var href = a && (a.getAttribute('href') || a.getAttribute('xlink:href'));
    if (!href) return;
    href = href.trim();
    if (/^(javascript|data|blob):/i.test(href)) return;
    e.preventDefault();
    if (href.charAt(0) !== '#') {
      parent.postMessage({ type: '${ARTIFACT_LINK_MESSAGE}', href: href }, '*');
      return;
    }
    var id = href.slice(1);
    try { id = decodeURIComponent(id); } catch (err) { /* 非法转义按原文查找 */ }
    // 设置 hash 让 :target 样式和 hashchange 监听照常生效
    try { location.hash = href; } catch (err) { /* 不支持时只滚动 */ }
    var el = id && (document.getElementById(id) || document.getElementsByName(id)[0]);
    if (el) el.scrollIntoView();
    else if (!id || id === 'top') window.scrollTo(0, 0);
  });
})();
</script>`;

/** 追加在末尾：保留页面原有的 doctype，也让页面自己的点击处理先执行 */
export function withArtifactLinks(html: string): string {
  return html + '\n' + LINK_SCRIPT;
}

/** 可以交给浏览器在新标签页打开的地址；相对路径（单文件产物里不存在对应文件）和其他协议返回 undefined */
export function externalLink(href: unknown): string | undefined {
  if (typeof href !== 'string') return;
  const text = href.trim().startsWith('//') ? 'https:' + href.trim() : href.trim();
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:' ? url.href : undefined;
  } catch {
    return;
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * 新窗口的外壳页面：产物仍放在同样的沙箱框架里，不能直接在主站源下打开，否则页面脚本能读到登录会话。
 * 外壳自己监听链接消息，主窗口关掉后仍然可用。
 */
export function artifactWindowHtml(title: string, html: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>html,body{margin:0;height:100%}iframe{display:block;width:100%;height:100%;border:0}</style></head>
<body><iframe sandbox="allow-scripts" title="${escapeHtml(title)}" srcdoc="${escapeHtml(withArtifactLinks(html))}"></iframe>
<script>
addEventListener('message', function (e) {
  if (e.source !== document.querySelector('iframe').contentWindow || !e.data || e.data.type !== '${ARTIFACT_LINK_MESSAGE}') return;
  var href = String(e.data.href);
  if (href.slice(0, 2) === '//') href = 'https:' + href;
  if (/^(https?|mailto):/i.test(href)) open(href, '_blank', 'noopener,noreferrer');
});
</script></body></html>`;
}
