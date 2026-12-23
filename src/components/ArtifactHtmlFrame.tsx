/** HTML 产物的沙箱预览框：页内链接在框内滚动，外部链接在新标签页打开 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ARTIFACT_LINK_MESSAGE, externalLink, withArtifactLinks } from '../shared/artifactPreview';

export function ArtifactHtmlFrame({ title, html, className }: { title: string; html: string; className: string }) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const doc = useMemo(() => withArtifactLinks(html), [html]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      // 只认本框架发来的消息；其他窗口或沙箱发的一律忽略
      if (!frameRef.current || e.source !== frameRef.current.contentWindow) return;
      if (e.data?.type !== ARTIFACT_LINK_MESSAGE) return;
      const url = externalLink(e.data.href);
      if (url) {
        setNotice(null);
        window.open(url, '_blank', 'noopener,noreferrer');
      } else {
        setNotice(`链接指向「${String(e.data.href).slice(0, 120)}」，这份单文件网页里没有对应内容。`);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  return (
    <>
      {notice && (
        <div role="status" className="px-4 py-1.5 text-xs text-amber-800 bg-amber-50 border-b border-amber-100">{notice}</div>
      )}
      <iframe ref={frameRef} title={title} srcDoc={doc} sandbox="allow-scripts" className={className} />
    </>
  );
}
