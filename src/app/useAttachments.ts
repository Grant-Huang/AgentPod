/** 当前会话的附件，以及它们在服务端是否还有效。 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { SessionAttachment } from '../components/SessionAttachments';
import type { EnterpriseAssetScope } from '../shared/analysisCatalog';
import type { ChatSession, UploadedDocumentSummary } from '../shared/types';
import type { SessionStore } from './useSessionStore';

export function useAttachments({ activeSession, documents, workbook, enterpriseAssets, setBannerError }: Pick<SessionStore, 'activeSession' | 'documents' | 'workbook'> & {
  enterpriseAssets: EnterpriseAssetScope;
  setBannerError: (text: string | null) => void;
}) {
  // 服务端已找不到的附件（文档或工作簿）。会话存在浏览器里，两边可能不一致
  const [missingIds, setMissingIds] = useState<ReadonlySet<string>>(new Set());
  const checkAttachments = useCallback(async (docIds: string[], workbookId?: string): Promise<string[]> => {
    if (!docIds.length && !workbookId) return [];
    try {
      const res = await fetch('/api/document/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ docIds, workbookId }),
      });
      if (!res.ok) return [];
      const { missing } = (await res.json()) as { missing: string[] };
      setMissingIds((prev) => new Set([...[...prev].filter((id) => !docIds.includes(id) && id !== workbookId), ...missing]));
      return missing;
    } catch {
      // 查不到状态时放行，发送接口还会再核对一次
      return [];
    }
  }, []);
  const docIdKey = documents.map((d) => d.docId).join(',');
  useEffect(() => {
    void checkAttachments(docIdKey ? docIdKey.split(',') : [], workbook?.workbookId);
  }, [docIdKey, workbook?.workbookId, checkAttachments]);
  /** 重新上传同名文件时，替换掉已失效的那份 */
  const withoutStaleCopy = (docs: UploadedDocumentSummary[], fileName: string) =>
    docs.filter((d) => !(missingIds.has(d.docId) && d.fileName === fileName));
  /** 发送前核对附件；有失效的就提示并返回 false，输入内容和进行中的任务都不动 */
  const attachmentsReady = async (session: ChatSession): Promise<boolean> => {
    if (enterpriseAssets === 'none') return true;
    const missing = await checkAttachments(session.documents.map((d) => d.docId), session.workbook?.workbookId);
    if (!missing.length) return true;
    const names = [
      ...(session.workbook && missing.includes(session.workbook.workbookId) ? [session.workbook.fileName] : []),
      ...session.documents.filter((d) => missing.includes(d.docId)).map((d) => d.fileName),
    ].map((name) => `「${name}」`);
    setBannerError(`附件${names.join('、')}在服务端已失效，请重新上传或移除后再发送。`);
    return false;
  };
  const sessionAttachments = useMemo<SessionAttachment[]>(() => {
    if (!activeSession) return [];
    const sentIds = new Set(
      [...activeSession.messages, ...(activeSession.compareExperiments ?? []).map((e) => e.userMessage)]
        .flatMap((m) => m.attachments?.map((a) => a.id) ?? [])
    );
    return [
      ...(activeSession.workbook
        ? [{ id: activeSession.workbook.workbookId, name: activeSession.workbook.fileName, detail: `${activeSession.workbook.tables.length} 表`, kind: 'excel' as const, sent: sentIds.has(activeSession.workbook.workbookId), missing: missingIds.has(activeSession.workbook.workbookId) }]
        : []),
      ...activeSession.documents.map((d) => ({
        id: d.docId, name: d.fileName, detail: d.fileType.toUpperCase(), kind: 'document' as const,
        sent: sentIds.has(d.docId), missing: missingIds.has(d.docId),
      })),
    ];
  }, [activeSession, missingIds]);

  return { sessionAttachments, attachmentsReady, withoutStaleCopy };
}
