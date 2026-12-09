import { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Database,
  FileSpreadsheet,
  FileText,
  Layers,
  Table2,
  X,
} from 'lucide-react';
import type { UploadedDocumentSummary, WorkbookSummary } from '../shared/types';

interface ContextBarProps {
  workbook: WorkbookSummary | null;
  documents: UploadedDocumentSummary[];
  onClearWorkbook: () => void;
  onRemoveDocument: (docId: string) => void;
  onQuickPrompt: (prompt: string) => void;
}

export function ContextBar({
  workbook,
  documents,
  onClearWorkbook,
  onRemoveDocument,
  onQuickPrompt,
}: ContextBarProps) {
  const [expanded, setExpanded] = useState(false);

  const hasContext = Boolean(workbook) || documents.length > 0;
  if (!hasContext) {
    return null;
  }

  const totalRows = workbook?.tables.reduce((acc, t) => acc + t.rowCount, 0) ?? 0;
  const totalDocChars = documents.reduce((acc, d) => acc + d.charCount, 0);

  return (
    <div className="shrink-0 border-b border-slate-200 bg-slate-50/70">
      <div className="mx-auto max-w-[900px] px-4 sm:px-6">
        {/* Compact Summary Ribbon */}
        <div className="h-10 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex items-center gap-2 min-w-0 text-xs text-slate-700 hover:text-slate-900 transition-colors"
          >
            <Layers className="w-3.5 h-3.5 text-blue-600 shrink-0" strokeWidth={1.5} />
            <span className="font-semibold text-slate-800 shrink-0">当前上下文</span>
            <span className="text-slate-300">|</span>

            <div className="flex items-center gap-3 min-w-0 truncate">
              {workbook && (
                <span className="inline-flex items-center gap-1.5 truncate">
                  <FileSpreadsheet className="w-3.5 h-3.5 text-blue-600 shrink-0" strokeWidth={1.5} />
                  <span className="font-medium text-slate-900 truncate">{workbook.fileName}</span>
                  <span className="text-[11px] text-slate-500 tabular-nums shrink-0">
                    ({workbook.tables.length} 表 · {totalRows.toLocaleString('zh-CN')} 行)
                  </span>
                </span>
              )}

              {documents.length > 0 && (
                <span className="inline-flex items-center gap-1.5 truncate">
                  <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" strokeWidth={1.5} />
                  <span className="font-medium text-slate-800 truncate">
                    {documents.length === 1 ? documents[0].fileName : `${documents.length} 份文档`}
                  </span>
                  <span className="text-[11px] text-slate-500 tabular-nums shrink-0">
                    ({totalDocChars.toLocaleString('zh-CN')} 字)
                  </span>
                </span>
              )}
            </div>
          </button>

          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-900 shrink-0 whitespace-nowrap"
          >
            <span>{expanded ? '收起结构' : '展开详情'}</span>
            {expanded ? (
              <ChevronUp className="w-3.5 h-3.5" strokeWidth={1.5} />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
            )}
          </button>
        </div>

        {/* Collapsible Inspector Panel */}
        {expanded && (
          <div className="pb-3 pt-1 grid grid-cols-1 md:grid-cols-2 gap-3 border-t border-slate-200/80">
            {workbook && (
              <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 min-w-0">
                    <Database className="w-3.5 h-3.5 text-blue-600 shrink-0" strokeWidth={1.5} />
                    <span className="truncate">{workbook.fileName}</span>
                  </div>
                  <button
                    type="button"
                    onClick={onClearWorkbook}
                    title="移除工作簿"
                    className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 shrink-0"
                  >
                    <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                  </button>
                </div>

                <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                  {workbook.tables.map((t) => (
                    <div
                      key={t.tableName}
                      className="rounded border border-slate-100 bg-slate-50/70 px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <Table2 className="w-3 h-3 text-blue-600 shrink-0" strokeWidth={1.5} />
                          <span className="font-mono font-semibold text-slate-800 truncate">
                            {t.tableName}
                          </span>
                          <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                            {t.rowCount} 行 · {t.columns.length} 列
                          </span>
                        </div>
                        <div className="text-[10px] font-mono text-slate-500 truncate mt-0.5">
                          {t.columns.map((c) => c.name).join(', ')}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setExpanded(false);
                          onQuickPrompt(`分析表 ${t.tableName} 的核心指标分布与前 10 行明细`);
                        }}
                        className="text-[11px] text-blue-600 hover:underline font-medium shrink-0 whitespace-nowrap"
                      >
                        快速查询
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {documents.length > 0 && (
              <div
                className={`rounded-lg border border-slate-200 bg-white p-3 space-y-2 ${
                  !workbook ? 'md:col-span-2' : ''
                }`}
              >
                <div className="text-xs font-semibold text-slate-900">已解析文本上下文</div>
                <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                  {documents.map((doc) => (
                    <div
                      key={doc.docId}
                      className="rounded border border-slate-100 bg-slate-50/70 px-2.5 py-1.5 flex items-start justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <FileText className="w-3 h-3 text-slate-500 shrink-0" strokeWidth={1.5} />
                          <span className="font-medium text-slate-900 truncate">{doc.fileName}</span>
                          <span className="text-[10px] font-mono text-slate-400 shrink-0">
                            {doc.fileType.toUpperCase()} · {doc.charCount.toLocaleString('zh-CN')} 字
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 line-clamp-1 mt-0.5">
                          {doc.excerpt}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onRemoveDocument(doc.docId)}
                        title={`移除 ${doc.fileName}`}
                        className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 shrink-0"
                      >
                        <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
