/** 上传工作簿与文档，并附加到指定会话。 */
import React from 'react';
import type { ChatMessage, ChatSession, UploadedDocumentSummary, WorkbookSummary } from '../shared/types';
import { buildWorkbookIntroMessage } from './chatView';

/** 由 App 传入的状态与函数 */
interface FileUploadDeps {
  activeSession: ChatSession;
  setBannerError: (text: string | null) => void;
  setIsUploading: React.Dispatch<React.SetStateAction<boolean>>;
  updateSession: (sessionId: string, updater: (prev: ChatSession) => ChatSession, touchTimestamp?: boolean) => void;
  withoutStaleCopy: (docs: UploadedDocumentSummary[], fileName: string) => UploadedDocumentSummary[];
}

/** 文件上传 */
export function useFileUpload(deps: FileUploadDeps) {
  const { activeSession, setBannerError, setIsUploading, updateSession, withoutStaleCopy } = deps;

  const handleUploadFiles = async (fileList: FileList | File[], targetSessionIdOverride?: string) => {
    const files = Array.from(fileList);
    const targetSessionId = targetSessionIdOverride || activeSession?.id;
    if (files.length === 0 || !targetSessionId) return;

    setBannerError(null);
    setIsUploading(true);

    try {
      for (const file of files) {
        const lower = file.name.toLowerCase();
        const isExcel = lower.endsWith('.xlsx') || lower.endsWith('.xls');

        const arrayBuffer = await file.arrayBuffer();
        if (arrayBuffer.byteLength === 0) {
          throw new Error(`文件 ${file.name} 内容为空。`);
        }

        const safeBlob = new Blob([arrayBuffer], {
          type: file.type || 'application/octet-stream',
        });
        const formData = new FormData();
        formData.append('file', safeBlob, file.name);

        let res: Response | null = null;
        try {
          res = await fetch(isExcel ? '/api/workbook/upload' : '/api/document/upload', {
            method: 'POST',
            body: formData,
            credentials: 'same-origin',
          });
        } catch {
          res = null;
        }

        if (!res || res.status === 502 || res.status === 503) {
          await new Promise((r) => setTimeout(r, 350));
          const rawRes = await fetch('/api/upload/raw', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-File-Name': encodeURIComponent(file.name),
            },
            body: arrayBuffer,
            credentials: 'same-origin',
          });
          const rawData = await rawRes.json().catch(() => ({}));
          if (!rawRes.ok) {
            throw new Error(rawData.error || `文件 ${file.name} 上传解析失败 (${rawRes.status})`);
          }
          if (rawData.kind === 'excel') {
            const wb = rawData.payload as WorkbookSummary;
            const intro = buildWorkbookIntroMessage(wb);
            updateSession(targetSessionId, (s) => ({
              ...s,
              workbook: wb,
              messages: [...s.messages, intro],
            }));
          } else {
            const docSummary = rawData.payload as UploadedDocumentSummary;
            const docMsg: ChatMessage = {
              id: `doc_${Date.now()}_${Math.random()}`,
              role: 'assistant',
              createdAt: new Date().toISOString(),
              content: `已将文档 **${docSummary.fileName}**（${docSummary.fileType.toUpperCase()} · ${docSummary.charCount.toLocaleString('zh-CN')} 字${docSummary.sectionCount ? ` · ${docSummary.sectionCount} 段/页` : ''}）解析为纯文本并加入当前会话上下文。\n\n> 摘要预览：${docSummary.excerpt}${docSummary.charCount > 240 ? '...' : ''}`,
              suggestions: [
                `总结 ${docSummary.fileName} 的核心内容与关键结论`,
                `基于 ${docSummary.fileName} 生成一份可下载的 PPTX 演示文稿`,
                `把 ${docSummary.fileName} 提炼成结构化 Markdown 摘要并导出`,
              ],
            };
            updateSession(targetSessionId, (s) => ({
              ...s,
              documents: [...withoutStaleCopy(s.documents, docSummary.fileName), docSummary],
              messages: [...s.messages, docMsg],
            }));
          }
          continue;
        }

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || `${file.name} 解析失败 (${res.status})`);
        }

        if (isExcel) {
          const wb = data as WorkbookSummary;
          const intro = buildWorkbookIntroMessage(wb);
          updateSession(targetSessionId, (s) => ({
            ...s,
            workbook: wb,
            messages: [...s.messages, intro],
          }));
        } else {
          const docSummary = data as UploadedDocumentSummary;
          const docMsg: ChatMessage = {
            id: `doc_${Date.now()}_${Math.random()}`,
            role: 'assistant',
            createdAt: new Date().toISOString(),
            content: `已将文档 **${docSummary.fileName}**（${docSummary.fileType.toUpperCase()} · ${docSummary.charCount.toLocaleString('zh-CN')} 字${docSummary.sectionCount ? ` · ${docSummary.sectionCount} 段/页` : ''}）解析为纯文本并加入当前会话上下文。\n\n> 摘要预览：${docSummary.excerpt}${docSummary.charCount > 240 ? '...' : ''}`,
            suggestions: [
              `总结 ${docSummary.fileName} 的核心内容与关键结论`,
              `基于 ${docSummary.fileName} 生成一份可下载的 PPTX 演示文稿`,
              `把 ${docSummary.fileName} 提炼成结构化 Markdown 摘要并导出`,
            ],
          };
          updateSession(targetSessionId, (s) => ({
            ...s,
            documents: [...withoutStaleCopy(s.documents, docSummary.fileName), docSummary],
            messages: [...s.messages, docMsg],
          }));
        }
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '文件上传解析失败');
    } finally {
      setIsUploading(false);
    }
  };

  return { handleUploadFiles };
}
