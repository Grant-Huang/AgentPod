import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Code2,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FileText,
  Presentation,
} from 'lucide-react';
import type { GeneratedArtifact } from '../shared/types';

const FORMAT_LABELS: Record<GeneratedArtifact['format'], string> = {
  markdown: 'Markdown 文档 (.md)',
  html: '交互式网页 (.html)',
  docx: 'Word 文档 (.docx)',
  pptx: 'PowerPoint 演示文稿 (.pptx)',
  file: '任务产出文件',
};

export function ArtifactCard({ artifact }: { artifact: GeneratedArtifact }) {
  const [previewOpen, setPreviewOpen] = useState(artifact.format === 'html');
  const [showHtmlSource, setShowHtmlSource] = useState(false);

  const Icon =
    artifact.format === 'pptx'
      ? Presentation
      : artifact.format === 'html'
        ? FileCode2
        : FileText;

  const sizeLabel =
    artifact.sizeBytes >= 1024
      ? `${(artifact.sizeBytes / 1024).toFixed(1)} KB`
      : `${artifact.sizeBytes} B`;

  return (
    <div className="my-2.5 rounded-lg border border-slate-200 bg-white overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-slate-50/60">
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

          {artifact.format === 'html' && previewOpen && (
            <button
              type="button"
              onClick={() => setShowHtmlSource((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Code2 className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>{showHtmlSource ? '网页视图' : 'HTML 源码'}</span>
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

      {previewOpen && artifact.previewContent && (
        <div className="border-t border-slate-200 bg-white">
          {artifact.format === 'html' && !showHtmlSource ? (
            <iframe
              title={artifact.title}
              srcDoc={artifact.previewContent}
              sandbox="allow-scripts"
              className="w-full h-[380px] bg-white block"
            />
          ) : artifact.format === 'html' && showHtmlSource ? (
            <pre className="p-4 max-h-[340px] overflow-auto bg-slate-50 font-mono text-xs text-slate-800">
              {artifact.previewContent}
            </pre>
          ) : (
            <div className="p-4 sm:p-5 max-h-[420px] overflow-y-auto text-[13px] text-slate-800 leading-relaxed space-y-2.5">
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
