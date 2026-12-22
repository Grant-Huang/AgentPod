import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Code2,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FileImage,
  FileText,
  Maximize2,
  Minimize2,
  Presentation,
} from 'lucide-react';
import type { GeneratedArtifact } from '../shared/types';

const FORMAT_LABELS: Record<GeneratedArtifact['format'], string> = {
  markdown: 'Markdown 文档 (.md)',
  html: '交互式网页 (.html)',
  svg: '矢量图 (.svg)',
  docx: 'Word 文档 (.docx)',
  pptx: 'PowerPoint 演示文稿 (.pptx)',
  file: '任务产出文件',
};

/** SVG 的数据地址：用 <img> 渲染，浏览器不会执行 SVG 里的脚本，也不会加载外部资源 */
function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * 把 SVG 栅格化成 PNG 并下载（纯前端，不经过后端）。
 * 尺寸取根元素上的 width / height（服务端净化时已按 viewBox 写入），放大 2 倍保证清晰。
 * 文字用的是本机字体，导出的字形可能与别的设备略有差异。
 */
function exportSvgAsPng(svg: string, fileBase: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const w = Number(/<svg[^>]*\swidth="([\d.]+)"/.exec(svg)?.[1]);
    const h = Number(/<svg[^>]*\sheight="([\d.]+)"/.exec(svg)?.[1]);
    if (!(w > 0) || !(h > 0)) return reject(new Error('读不到画布尺寸'));
    const img = new Image();
    img.onload = () => {
      const scale = 2;
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) return reject(new Error('浏览器不支持画布'));
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => {
        if (!blob) return reject(new Error('导出失败'));
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${fileBase}.png`;
        a.click();
        URL.revokeObjectURL(url);
        resolve();
      }, 'image/png');
    };
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = svgDataUrl(svg);
  });
}

export function ArtifactCard({ artifact }: { artifact: GeneratedArtifact }) {
  const [previewOpen, setPreviewOpen] = useState(artifact.format === 'html' || artifact.format === 'svg');
  const [showHtmlSource, setShowHtmlSource] = useState(false);
  const [pngError, setPngError] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // 全屏优先用浏览器全屏接口：卡片可能在带 transform 的浮动对话框里，单靠 fixed 覆盖层会被裁在框内。
  // 接口不可用（如 iPhone）时只靠下面的 fixed 样式。两种方式都不重建 iframe，页面里的操作状态保留。
  const toggleFullscreen = () => {
    if (fullscreen) {
      if (document.fullscreenElement === rootRef.current) void document.exitFullscreen();
      setFullscreen(false);
      return;
    }
    setFullscreen(true);
    setPreviewOpen(true);
    void rootRef.current?.requestFullscreen?.().catch(() => undefined);
  };

  useEffect(() => {
    if (!fullscreen) return;
    // 浏览器全屏下按 Esc（焦点在 iframe 内也有效）由浏览器退出，这里跟着复位
    const onChange = () => {
      if (!document.fullscreenElement) setFullscreen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false);
    };
    document.addEventListener('fullscreenchange', onChange);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      window.removeEventListener('keydown', onKey);
    };
  }, [fullscreen]);

  const Icon =
    artifact.format === 'pptx'
      ? Presentation
      : artifact.format === 'html'
        ? FileCode2
        : artifact.format === 'svg'
          ? FileImage
          : FileText;

  const sizeLabel =
    artifact.sizeBytes >= 1024
      ? `${(artifact.sizeBytes / 1024).toFixed(1)} KB`
      : `${artifact.sizeBytes} B`;

  return (
    <div
      ref={rootRef}
      className={
        fullscreen
          ? 'fixed inset-0 z-50 flex flex-col bg-white overflow-hidden'
          : 'my-2.5 rounded-lg border border-slate-200 bg-white overflow-hidden'
      }
    >
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-slate-50/60">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-md border border-slate-200 bg-white flex items-center justify-center shrink-0">
            <Icon className="w-4 h-4 text-blue-600" strokeWidth={1.5} />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-900 truncate" title={artifact.title}>
              {artifact.title}
            </div>
            <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5 tabular-nums">
              <span>{FORMAT_LABELS[artifact.format]}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{artifact.fileName}</span>
              <span aria-hidden="true">·</span>
              <span>{sizeLabel}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {artifact.previewContent && (
            <button
              type="button"
              onClick={toggleFullscreen}
              title={fullscreen ? '退出全屏（Esc）' : '全屏查看'}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              {fullscreen ? <Minimize2 className="w-3.5 h-3.5" strokeWidth={1.5} /> : <Maximize2 className="w-3.5 h-3.5" strokeWidth={1.5} />}
              <span>{fullscreen ? '退出全屏' : '全屏'}</span>
            </button>
          )}

          {artifact.previewContent && !fullscreen && (
            <button
              type="button"
              onClick={() => setPreviewOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              {previewOpen ? (
                <EyeOff className="w-3.5 h-3.5" strokeWidth={1.5} />
              ) : (
                <Eye className="w-3.5 h-3.5" strokeWidth={1.5} />
              )}
              <span>{previewOpen ? '收起预览' : '预览内容'}</span>
            </button>
          )}

          {(artifact.format === 'html' || artifact.format === 'svg') && previewOpen && (
            <button
              type="button"
              onClick={() => setShowHtmlSource((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Code2 className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>{showHtmlSource ? (artifact.format === 'svg' ? '图形视图' : '网页视图') : artifact.format === 'svg' ? 'SVG 源码' : 'HTML 源码'}</span>
            </button>
          )}

          {artifact.format === 'svg' && artifact.previewContent && (
            <button
              type="button"
              onClick={() => {
                setPngError(null);
                exportSvgAsPng(artifact.previewContent as string, artifact.fileName.replace(/\.svg$/i, '')).catch((e: unknown) =>
                  setPngError(e instanceof Error ? e.message : '导出失败'),
                );
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:bg-slate-50 transition-colors"
              title="导出 2 倍清晰度的 PNG 图片（在浏览器本地生成）"
            >
              <FileImage className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>导出 PNG</span>
            </button>
          )}

          <a
            href={artifact.downloadUrl}
            download={artifact.fileName}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>下载</span>
          </a>
        </div>
      </div>

      {pngError && (
        <div className="px-4 py-1.5 text-xs text-red-700 bg-red-50 border-t border-red-100">PNG 导出失败：{pngError}</div>
      )}

      {previewOpen && artifact.previewContent && (
        <div className={`border-t border-slate-200 bg-white ${fullscreen ? 'flex-1 min-h-0 overflow-auto' : ''}`}>
          {artifact.format === 'svg' && !showHtmlSource ? (
            <div className="p-3 bg-white flex justify-center">
              <img
                alt={artifact.title}
                src={svgDataUrl(artifact.previewContent)}
                className={`block max-w-full w-auto h-auto ${fullscreen ? '' : 'max-h-[520px]'}`}
              />
            </div>
          ) : artifact.format === 'svg' && showHtmlSource ? (
            <pre className={`p-4 overflow-auto bg-slate-50 font-mono text-xs text-slate-800 ${fullscreen ? '' : 'max-h-[340px]'}`}>
              {artifact.previewContent}
            </pre>
          ) : artifact.format === 'html' && !showHtmlSource ? (
            <iframe
              title={artifact.title}
              srcDoc={artifact.previewContent}
              sandbox="allow-scripts"
              className={`w-full bg-white block ${fullscreen ? 'h-full' : 'h-[380px]'}`}
            />
          ) : artifact.format === 'html' && showHtmlSource ? (
            <pre className={`p-4 overflow-auto bg-slate-50 font-mono text-xs text-slate-800 ${fullscreen ? '' : 'max-h-[340px]'}`}>
              {artifact.previewContent}
            </pre>
          ) : (
            <div className={`p-4 sm:p-5 text-[13px] text-slate-800 leading-relaxed space-y-2.5 ${fullscreen ? 'max-w-[900px] mx-auto' : 'max-h-[420px] overflow-y-auto'}`}>
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  h1: ({ children }) => (
                    <h1 className="text-base font-bold text-slate-900 pb-1.5 border-b border-slate-200 mt-2 mb-2">
                      {children}
                    </h1>
                  ),
                  h2: ({ children }) => (
                    <h2 className="text-sm font-semibold text-slate-900 mt-3.5 mb-1.5">
                      {children}
                    </h2>
                  ),
                  h3: ({ children }) => (
                    <h3 className="text-[13px] font-semibold text-slate-800 mt-2.5 mb-1">
                      {children}
                    </h3>
                  ),
                  blockquote: ({ children }) => (
                    <blockquote className="border-l-2 border-blue-500 bg-blue-50/40 pl-3 py-1.5 my-2 text-slate-700 rounded-r">
                      {children}
                    </blockquote>
                  ),
                  ul: ({ children }) => (
                    <ul className="list-disc pl-5 space-y-1 text-slate-700">{children}</ul>
                  ),
                  ol: ({ children }) => (
                    <ol className="list-decimal pl-5 space-y-1 text-slate-700">{children}</ol>
                  ),
                  table: ({ children }) => (
                    <div className="overflow-x-auto my-2 rounded-lg border border-slate-200">
                      <table className="w-full text-xs text-left border-collapse">{children}</table>
                    </div>
                  ),
                  th: ({ children }) => (
                    <th className="px-3 py-1.5 bg-slate-50 border-b border-slate-200 font-semibold text-slate-700">
                      {children}
                    </th>
                  ),
                  td: ({ children }) => (
                    <td className="px-3 py-1.5 border-b border-slate-100 text-slate-700">
                      {children}
                    </td>
                  ),
                  pre: ({ children }) => (
                    <pre className="p-3 rounded-lg border border-slate-200 bg-slate-50 font-mono text-xs text-slate-800 overflow-x-auto my-2">
                      {children}
                    </pre>
                  ),
                  code: ({ children }) => (
                    <code className="px-1 py-0.5 rounded bg-slate-100 font-mono text-xs text-slate-800">
                      {children}
                    </code>
                  ),
                }}
              >
                {artifact.previewContent}
              </ReactMarkdown>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
