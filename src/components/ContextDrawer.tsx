import { useEffect, useState } from 'react';
import {
  Check,
  Database,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  Layers,
  Loader2,
  Pencil,
  Save,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ChatSession,
  SessionContextConfig,
  UploadedDocumentSummary,
  WorkbookSummary,
} from '../shared/types';
import { totalRowsNote } from '../shared/totalRows';
import { HeaderToast } from './HeaderToast';

export const DEFAULT_CONTEXT_CONFIG: SessionContextConfig = {
  customInstructions: '',
  disabledTables: [],
  tableNotes: {},
  historyWindow: 6,
};

interface ContextDrawerProps {
  open: boolean;
  reuseSources?: ChatSession[];
  onReuseDocuments?: (id: string) => void;
  workbook: WorkbookSummary | null;
  documents: UploadedDocumentSummary[];
  contextConfig: SessionContextConfig;
  rollingSummary?: string;
  summarizedCount?: number;
  onClose: () => void;
  onUpdateContextConfig: (next: SessionContextConfig) => void;
  onUpdateRollingSummary?: (summary: string) => void;
  onClearWorkbook: () => void;
  onRemoveDocument: (docId: string) => void;
  onUpdateDocumentSummary: (updated: UploadedDocumentSummary) => void;
  onAddManualDocument: (created: UploadedDocumentSummary) => void;
  onQuickPrompt: (prompt: string) => void;
}

export function ContextDrawer({
  open,
  reuseSources,
  onReuseDocuments,
  workbook,
  documents,
  contextConfig,
  rollingSummary,
  summarizedCount,
  onClose,
  onUpdateContextConfig,
  onUpdateRollingSummary,
  onClearWorkbook,
  onRemoveDocument,
  onUpdateDocumentSummary,
  onAddManualDocument,
  onQuickPrompt,
}: ContextDrawerProps) {
  const [draftConfig, setDraftConfig] = useState<SessionContextConfig>(contextConfig);
  const [draftSummary, setDraftSummary] = useState(rollingSummary || '');
  const [editingDocId, setEditingDocId] = useState<string | null>(null);
  const [editingDocTitle, setEditingDocTitle] = useState('');
  const [editingDocText, setEditingDocText] = useState('');
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [savingDoc, setSavingDoc] = useState(false);

  const [manualOpen, setManualOpen] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualContent, setManualContent] = useState('');
  const [creatingManual, setCreatingManual] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    if (open) {
      setDraftConfig({ ...DEFAULT_CONTEXT_CONFIG, ...contextConfig });
      setDraftSummary(rollingSummary || '');
      setErrorMsg(null);
      setSavedNotice(false);
    }
  }, [open, contextConfig, rollingSummary]);

  if (!open) return null;

  const toggleTableEnabled = (tableName: string) => {
    const disabled = new Set(draftConfig.disabledTables);
    if (disabled.has(tableName)) {
      disabled.delete(tableName);
    } else {
      disabled.add(tableName);
    }
    const next = { ...draftConfig, disabledTables: Array.from(disabled) };
    setDraftConfig(next);
    onUpdateContextConfig(next);
  };

  const handleOpenEditDoc = async (doc: UploadedDocumentSummary) => {
    setErrorMsg(null);
    setEditingDocId(doc.docId);
    setEditingDocTitle(doc.fileName);
    setLoadingDoc(true);
    try {
      const res = await fetch(`/api/document/${encodeURIComponent(doc.docId)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '无法读取文档全文');
      setEditingDocText(data.fullText || doc.excerpt);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '读取文档失败（服务端重启后需重新上传）');
      setEditingDocText(doc.excerpt);
    } finally {
      setLoadingDoc(false);
    }
  };

  const handleSaveDocEdit = async () => {
    if (!editingDocId || !editingDocText.trim()) return;
    setSavingDoc(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/document/${encodeURIComponent(editingDocId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: editingDocTitle,
          fullText: editingDocText,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存文档失败');
      onUpdateDocumentSummary(data as UploadedDocumentSummary);
      setEditingDocId(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingDoc(false);
    }
  };

  const handleCreateManualContext = async () => {
    if (!manualContent.trim()) return;
    setCreatingManual(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/document/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: manualTitle.trim() || '自定义文本上下文',
          content: manualContent,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '创建失败');
      onAddManualDocument(data as UploadedDocumentSummary);
      setManualTitle('');
      setManualContent('');
      setManualOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '创建文本上下文失败');
    } finally {
      setCreatingManual(false);
    }
  };

  const handleSaveInstructions = () => {
    onUpdateContextConfig(draftConfig);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/30 backdrop-blur-[1px]">
      <div
        className="w-full max-w-lg bg-white border-l border-slate-200 shadow-2xl flex flex-col h-full"
        role="dialog"
        aria-modal="true"
        aria-labelledby="context-drawer-title"
      >
        {/* Header aligned h-12 */}
        <div className="relative h-12 shrink-0 px-5 border-b border-slate-200 flex items-center justify-between gap-3">
          <HeaderToast
            message={errorMsg ? { type: 'err', text: errorMsg } : null}
            onClose={() => setErrorMsg(null)}
            testId="context-header-toast"
          />
          <div className="flex items-center gap-2 min-w-0">
            <Layers className="w-4 h-4 text-blue-600 shrink-0" strokeWidth={1.5} />
            <h2 id="context-drawer-title" className="text-sm font-semibold text-slate-900 truncate">
              当前会话上下文编辑器
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
            aria-label="关闭上下文编辑器"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* 1. Custom Session Instructions & Memory Window */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-slate-900">
                  会话指令与业务规则补充
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  实时注入系统提示词，用于约束分析口径、专业术语或回答偏好
                </p>
              </div>
              <button
                type="button"
                onClick={handleSaveInstructions}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-medium text-slate-800 shrink-0"
              >
                {savedNotice ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" strokeWidth={1.5} />
                    <span className="text-emerald-700">已生效</span>
                  </>
                ) : (
                  <>
                    <Save className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>应用规则</span>
                  </>
                )}
              </button>
            </div>

            <textarea
              rows={3}
              value={draftConfig.customInstructions}
              onChange={(e) =>
                setDraftConfig((prev) => ({ ...prev, customInstructions: e.target.value }))
              }
              onBlur={() => onUpdateContextConfig(draftConfig)}
              placeholder="例如：我是财务分析负责人，所有金额统一以万元为单位，先写异常风险结论再展示图表..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50/50 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-blue-500"
            />

            <div className="flex items-center justify-between gap-3 pt-1">
              <span className="text-xs text-slate-600">携带历史对话轮数上限</span>
              <div className="flex items-center gap-1.5">
                {[6, 12, 20, 30].map((win) => (
                  <button
                    key={win}
                    type="button"
                    onClick={() => {
                      const next = { ...draftConfig, historyWindow: win };
                      setDraftConfig(next);
                      onUpdateContextConfig(next);
                    }}
                    className={`px-2 py-1 rounded text-[11px] font-mono tabular-nums border transition-colors ${
                      draftConfig.historyWindow === win
                        ? 'border-blue-600 bg-blue-50 text-blue-700 font-medium'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                    }`}
                  >
                    {win} 条
                  </button>
                ))}
              </div>
            </div>

            {onUpdateRollingSummary && (
              <details className="rounded-lg border border-slate-200 bg-slate-50/50 px-3 py-2 text-xs">
                <summary className="cursor-pointer select-none font-medium text-slate-700 flex items-center justify-between gap-2">
                  <span>历史滚动摘要</span>
                  <span className="text-[11px] font-normal text-slate-500 tabular-nums">
                    {rollingSummary ? `已压缩 ${summarizedCount || 0} 条` : '暂未触发'}
                  </span>
                </summary>
                <div className="mt-2 space-y-2">
                  <textarea
                    rows={4}
                    value={draftSummary}
                    onChange={(e) => setDraftSummary(e.target.value)}
                    placeholder="超出近期窗口且达到水位后会自动生成五段结构化摘要；也可在此手动编辑或清空。"
                    className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
                  />
                  <div className="flex items-center justify-end gap-2">
                    {(rollingSummary || draftSummary.trim()) && (
                      <button
                        type="button"
                        onClick={() => {
                          setDraftSummary('');
                          onUpdateRollingSummary('');
                        }}
                        className="text-[11px] text-red-600 hover:underline"
                      >
                        清空并重算
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onUpdateRollingSummary(draftSummary)}
                      className="px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-700"
                    >
                      保存摘要
                    </button>
                  </div>
                </div>
              </details>
            )}
          </section>

          {/* 2. Excel SQLite Tables Scope & Table Business Notes */}
          <section className="space-y-2.5 pt-4 border-t border-slate-200">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Database className="w-3.5 h-3.5 text-blue-600" strokeWidth={1.5} />
                <h3 className="text-xs font-semibold text-slate-900">结构化数据表上下文</h3>
              </div>
              {workbook && (
                <button
                  type="button"
                  onClick={onClearWorkbook}
                  className="text-[11px] text-red-600 hover:underline"
                >
                  移除工作簿
                </button>
              )}
            </div>

            {workbook ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-xs text-slate-700 bg-slate-50 px-3 py-2 rounded-lg border border-slate-200">
                  <FileSpreadsheet className="w-3.5 h-3.5 text-blue-600 shrink-0" strokeWidth={1.5} />
                  <span className="font-medium truncate">{workbook.fileName}</span>
                  <span className="text-slate-400 tabular-nums shrink-0">
                    ({workbook.tables.length} 张表)
                  </span>
                </div>

                {workbook.tables.map((t) => {
                  const isDisabled = draftConfig.disabledTables.includes(t.tableName);
                  return (
                    <div
                      key={t.tableName}
                      className={`rounded-lg border p-3 space-y-2 transition-colors ${
                        isDisabled
                          ? 'border-slate-200 bg-slate-50/50 opacity-65'
                          : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <label className="flex items-center gap-2 cursor-pointer min-w-0">
                          <input
                            type="checkbox"
                            checked={!isDisabled}
                            onChange={() => toggleTableEnabled(t.tableName)}
                            className="rounded border-slate-300 text-blue-600"
                          />
                          <Table2 className="w-3.5 h-3.5 text-blue-600 shrink-0" strokeWidth={1.5} />
                          <span className="font-mono text-xs font-semibold text-slate-900 truncate">
                            {t.tableName}
                          </span>
                          <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                            {t.rowCount} 行
                          </span>
                        </label>

                        {!isDisabled && (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onQuickPrompt(`分析表 ${t.tableName} 的核心指标分布与前 10 行明细`);
                            }}
                            className="text-[11px] text-blue-600 hover:underline shrink-0"
                          >
                            查询此表
                          </button>
                        )}
                      </div>

                      {totalRowsNote(t.totalRows) && (
                        <div className="pl-5 text-[11px] text-amber-700">{totalRowsNote(t.totalRows)}</div>
                      )}
                      <div className="text-[11px] font-mono text-slate-500 truncate pl-5">
                        字段: {t.columns.map((c) => c.name).join(', ')}
                      </div>

                      {!isDisabled && (
                        <input
                          type="text"
                          value={draftConfig.tableNotes[t.tableName] || ''}
                          onChange={(e) => {
                            const nextNotes = {
                              ...draftConfig.tableNotes,
                              [t.tableName]: e.target.value,
                            };
                            setDraftConfig((prev) => ({ ...prev, tableNotes: nextNotes }));
                          }}
                          onBlur={() => onUpdateContextConfig(draftConfig)}
                          placeholder={`为 ${t.tableName} 添加字段语义或计算口径备注（可选）...`}
                          className="w-full rounded border border-slate-200 bg-slate-50/70 px-2.5 py-1 text-[11px] text-slate-800 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-blue-500"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-slate-200 p-3 text-xs text-slate-400 text-center">
                当前会话未附加 Excel 工作簿，可在输入框点击「+」上传 .xlsx
              </div>
            )}
          </section>

          {/* 3. Editable Documents & Manual Text Context */}
          <section className="space-y-2.5 pt-4 border-t border-slate-200">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-slate-700" strokeWidth={1.5} />
                <h3 className="text-xs font-semibold text-slate-900">
                  文档与文本上下文 ({documents.length})
                </h3>
              </div>

              <button
                type="button"
                onClick={() => setManualOpen((v) => !v)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700"
              >
                <FilePlus2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>{manualOpen ? '取消添加' : '新增文本片段'}</span>
              </button>
            </div>

            {!!reuseSources?.length && !documents.length && !manualOpen && (
              <label className="block text-xs text-slate-600">
                续读其他会话的文档
                <select className="mt-1 block w-full rounded-md border border-slate-200 p-2 text-slate-800"
                  value="" onChange={e => onReuseDocuments?.(e.target.value)}>
                  <option value="" disabled>选择会话并沿用其文档</option>
                  {reuseSources.map(s => <option key={s.id} value={s.id}>{s.title} · {s.documents.length} 份 · {s.documents[0].fileName}</option>)}
                </select>
                仅沿用文档，不复制对话。编辑共享文档会影响原会话并使阅读记录失效。
              </label>
            )}
            {!!documents.length && onReuseDocuments && (
              <div className="flex gap-3 text-xs text-blue-700">
                {['查看阅读进度', '继续阅读'].map(prompt => (
                  <button key={prompt} type="button" onClick={() => { onClose(); onQuickPrompt(prompt); }}>{prompt}</button>
                ))}
              </div>
            )}

            {manualOpen && (
              <div className="rounded-lg border border-blue-200 bg-blue-50/30 p-3 space-y-2.5">
                <input
                  type="text"
                  value={manualTitle}
                  onChange={(e) => setManualTitle(e.target.value)}
                  placeholder="片段名称（例如：Q4 销售口径说明）"
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                />
                <textarea
                  rows={4}
                  value={manualContent}
                  onChange={(e) => setManualContent(e.target.value)}
                  placeholder="粘贴或输入希望加入当前会话上下文的任意文本、Markdown、业务背景或代码..."
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={!manualContent.trim() || creatingManual}
                    onClick={handleCreateManualContext}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-40"
                  >
                    {creatingManual && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>加入上下文</span>
                  </button>
                </div>
              </div>
            )}

            {documents.length === 0 && !manualOpen ? (
              <div className="rounded-lg border border-dashed border-slate-200 p-3 text-xs text-slate-400 text-center">
                暂无文档文本，可点击右上角「新增文本片段」或通过输入框「+」上传文件
              </div>
            ) : (
              <div className="space-y-2">
                {documents.map((doc) => {
                  const isEditingThis = editingDocId === doc.docId;
                  return (
                    <div
                      key={doc.docId}
                      className="rounded-lg border border-slate-200 bg-white p-3 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-slate-900 truncate">
                            {doc.fileName}
                          </div>
                          <div className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                            {doc.fileType.toUpperCase()} · {doc.charCount.toLocaleString('zh-CN')} 字
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              isEditingThis ? setEditingDocId(null) : handleOpenEditDoc(doc)
                            }
                            title="编辑上下文正文"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <Pencil className="w-3 h-3" strokeWidth={1.5} />
                            <span>{isEditingThis ? '收起' : '编辑内容'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveDocument(doc.docId)}
                            title="移出上下文"
                            className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                          </button>
                        </div>
                      </div>

                      {!isEditingThis ? (
                        <p className="text-[11px] text-slate-500 line-clamp-2 leading-relaxed">
                          {doc.excerpt}
                        </p>
                      ) : loadingDoc ? (
                        <div className="flex items-center gap-2 py-3 text-xs text-slate-500">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                          <span>正在读取完整文本...</span>
                        </div>
                      ) : (
                        <div className="space-y-2 pt-1 border-t border-slate-100">
                          <input
                            type="text"
                            value={editingDocTitle}
                            onChange={(e) => setEditingDocTitle(e.target.value)}
                            className="w-full rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-900"
                          />
                          <textarea
                            rows={7}
                            value={editingDocText}
                            onChange={(e) => setEditingDocText(e.target.value)}
                            className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs font-mono text-slate-800 leading-relaxed"
                          />
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingDocId(null)}
                              className="px-2.5 py-1 rounded border border-slate-200 text-xs text-slate-600 hover:bg-slate-50"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={savingDoc || !editingDocText.trim()}
                              onClick={handleSaveDocEdit}
                              className="inline-flex items-center gap-1 px-3 py-1 rounded bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-40"
                            >
                              {savingDoc && <Loader2 className="w-3 h-3 animate-spin" />}
                              <span>保存正文修改</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
