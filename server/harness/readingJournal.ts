import { createHash } from 'node:crypto';
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { loadAttachmentJson, saveAttachment } from '../attachmentStore.ts';

export type Finding = { summary: string; quote: string };
type RecordData = { version: string; model?: string; prompt: string; size: number; total: number; findings: Finding[] };

export function journal(docs: UploadedDocumentContext[]) {
  const hash = createHash('sha256');
  for (const doc of docs) {
    hash.update(JSON.stringify([doc.docId, doc.fileName, doc.web?.url, doc.fullText.length])).update(doc.fullText);
  }
  const version = hash.digest('hex');
  const id = docs[0].docId;
  const read = () => {
    const record = loadAttachmentJson<RecordData>(id, 'reading.json');
    if (record?.version !== version || typeof record.prompt !== 'string' ||
        !Number.isInteger(record.size) || record.size < 1000 || record.size > 12000 ||
        !Array.isArray(record.findings) || record.findings.some(f => !f || typeof f.summary !== 'string' ||
          !f.summary.trim() || typeof f.quote !== 'string' || !f.quote.trim()) || !Number.isSafeInteger(record.total) ||
        record.total < record.findings.length) return;
    return record;
  };
  return {
    read,
    save(record: Omit<RecordData, 'version'>) {
      saveAttachment(id, 'reading.json', JSON.stringify({ ...record, version }));
    },
  };
}
