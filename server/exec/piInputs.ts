/**
 * 将当前会话的上下文与附件物化到 Pi 任务工作目录的 `inputs/` 下，
 * 并生成附在 prompt 末尾的索引说明，让 Pi 可以用 read/grep 真实访问讨论记录与上传文件。
 *
 * 安全要点：
 *  - 所有文件名均做路径穿越清洗，并校验最终路径严格位于 `inputs/` 内；
 *  - 单文件/单表设上限，避免大附件打爆临时盘或上下文；
 *  - `workspaceArtifacts.ts` 会跳过 `inputs/`，不会把输入附件误回收为生成产物。
 */
import fs from 'fs';
import path from 'path';
import { getDocumentContexts, getDocumentPdf } from '../docParser.ts';
import { getWorkbookSession } from '../excelToSql.ts';
import type { ChatInput } from './runner.ts';
import { totalRowsNote } from '../../src/shared/totalRows.ts';
import { sessionRules } from '../../src/shared/desktopReadLog.ts';

const MAX_TEXT_BYTES = 5 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_TABLE_ROWS = 5_000;
const MAX_TABLE_CSV_BYTES = 5 * 1024 * 1024;
const MAX_HISTORY_MESSAGES = 40;
const INLINE_HISTORY_MESSAGES = 6;
const INLINE_HISTORY_ITEM_CHARS = 500;
const TEXT_EXTS = new Set(['.txt', '.md', '.csv', '.json', '.html', '.htm']);

export interface MaterializedPiFile {
  relPath: string;
  label: string;
}

export interface PiMaterializedInputs {
  files: MaterializedPiFile[];
  missing: string[];
  contextSection: string;
}

function sanitizeBaseName(raw: string, fallback: string): string {
  const base = path.basename(raw || fallback);
  const cleaned = base
    .replace(/[\0\r\n]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\.\.+/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

function uniquePath(dir: string, desiredName: string, used: Set<string>): string {
  const parsed = path.parse(desiredName);
  let candidate = desiredName;
  let i = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${parsed.name}_${i}${parsed.ext}`;
    i++;
  }
  used.add(candidate.toLowerCase());
  const full = path.resolve(dir, candidate);
  const root = path.resolve(dir);
  if (!full.startsWith(root + path.sep)) {
    throw new Error(`非法输入文件名：${desiredName}`);
  }
  return full;
}

function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  const s = String(val);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) return { text, truncated: false };
  return { text: buf.subarray(0, maxBytes).toString('utf8'), truncated: true };
}

function clipText(text: string, maxChars: number): string {
  const s = (text || '').trim();
  return s.length > maxChars ? `${s.slice(0, maxChars)}…` : s;
}

/**
 * 将 input 中的文档、Excel 表、历史对话和自定义规则写入 `<cwd>/inputs/`，
 * 并返回可附加到 Pi prompt 的上下文说明段。
 */
export function materializePiInputs(cwd: string, input: ChatInput): PiMaterializedInputs {
  const files: MaterializedPiFile[] = [];
  const missing: string[] = [];
  const usedNames = new Set<string>();
  const inputsDir = path.join(cwd, 'inputs');
  let dirCreated = false;

  const ensureInputsDir = () => {
    if (!dirCreated) {
      fs.mkdirSync(inputsDir, { recursive: true });
      dirCreated = true;
    }
  };

  const writeFile = (desiredName: string, content: string | Buffer, label: string) => {
    ensureInputsDir();
    const full = uniquePath(inputsDir, desiredName, usedNames);
    fs.writeFileSync(full, content);
    files.push({ relPath: `inputs/${path.basename(full)}`, label });
  };

  // ── 1) 上传的文档（docIds） ──
  const docIds = Array.isArray(input.docIds) ? input.docIds.filter(Boolean) : [];
  if (docIds.length > 0) {
    const docs = input.checkpoint?.docs ?? getDocumentContexts(docIds);
    const foundIds = new Set(docs.map((d) => d.docId));
    for (const id of docIds) {
      if (!foundIds.has(id)) missing.push(`文档 ${id}（服务端已找不到，需要重新上传）`);
    }
    for (const doc of docs) {
      const safeName = sanitizeBaseName(doc.fileName, `doc_${doc.docId.slice(-6)}.txt`);
      const ext = path.extname(safeName).toLowerCase();
      const textName = TEXT_EXTS.has(ext) ? safeName : `${path.parse(safeName).name}.txt`;
      if (doc.fullText && doc.fullText.trim()) {
        const { text, truncated } = truncateUtf8((doc.web ? '来源：' + doc.web.url + '\n' : '') + doc.fullText, MAX_TEXT_BYTES);
        writeFile(
          textName,
          truncated ? `${text}\n\n[注：原文超过 5MB，已截断]` : text,
          `上传文档「${doc.fileName}」提取文本（${doc.charCount} 字${truncated ? '，已截断' : ''}）`
        );
      }
      if (doc.fileType === 'pdf') {
        const pdfBuf = getDocumentPdf(doc.docId);
        if (pdfBuf && pdfBuf.byteLength <= MAX_PDF_BYTES) {
          const pdfName = ext === '.pdf' ? safeName : `${path.parse(safeName).name}.pdf`;
          writeFile(pdfName, pdfBuf, `上传文档「${doc.fileName}」原始 PDF`);
        }
      }
    }
  }

  // ── 2) 上传的 Excel 工作簿（workbookId） ──
  if (input.workbookId) {
    const wb = getWorkbookSession(input.workbookId);
    if (!wb) {
      missing.push(`工作簿 ${input.workbookId}（服务端已找不到，需要重新上传）`);
    } else {
      const disabled = new Set(input.contextConfig?.disabledTables || []);
      const enabledTables = wb.tables.filter((t) => !disabled.has(t.tableName));
      const schemaLines: string[] = [`# 工作簿：${wb.fileName}`, ''];
      for (const table of enabledTables) {
        const safeTable = sanitizeBaseName(table.tableName, 'table');
        const safeSqlId = table.tableName.replace(/"/g, '""');
        let exportedRows = 0;
        let truncated = false;
        try {
          const result = wb.db.exec(`SELECT * FROM "${safeSqlId}" LIMIT ${MAX_TABLE_ROWS}`);
          if (result.length > 0) {
            const { columns, values } = result[0];
            const lines: string[] = [columns.map(escapeCsvCell).join(',')];
            let byteSize = Buffer.byteLength(lines[0], 'utf8');
            for (const row of values) {
              const line = row.map(escapeCsvCell).join(',');
              const nextSize = byteSize + 1 + Buffer.byteLength(line, 'utf8');
              if (nextSize > MAX_TABLE_CSV_BYTES) {
                truncated = true;
                break;
              }
              lines.push(line);
              byteSize = nextSize;
              exportedRows++;
            }
            if (table.rowCount > exportedRows) truncated = true;
            writeFile(
              `${safeTable}.csv`,
              lines.join('\n'),
              `Excel 工作表「${table.sheetName}」→ ${table.tableName}（已导出 ${exportedRows}/${table.rowCount} 行${truncated ? '，已截断' : ''}）`
            );
          }
        } catch {
          // 单表导出失败不阻断其他输入
        }
        schemaLines.push(`## 表 \`${table.tableName}\`（工作表：${table.sheetName}，共 ${table.rowCount} 行）`);
        if (input.contextConfig?.tableNotes?.[table.tableName]) {
          schemaLines.push(`备注：${input.contextConfig.tableNotes[table.tableName]}`);
        }
        const totals = totalRowsNote(table.totalRows);
        if (totals) schemaLines.push(`注：${totals}`);
        schemaLines.push(`列：${table.columns.map((c) => `${c.name} (${c.sqlType})`).join('、')}`);
        if (truncated) schemaLines.push(`注：CSV 仅导出前 ${exportedRows} 行（受行数或 5MB 上限限制）。`);
        schemaLines.push('');
      }
      if (enabledTables.length > 0) {
        writeFile('_workbook_schema.md', schemaLines.join('\n'), `Excel 工作簿「${wb.fileName}」结构说明`);
      }
    }
  }

  // ── 3) 会话历史（讨论记录） ──
  const rawHistory = Array.isArray(input.history)
    ? input.history.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    : [];
  const winSetting = input.contextConfig?.historyWindow;
  const maxMsgs =
    typeof winSetting === 'number' && Number.isFinite(winSetting) && winSetting > 0
      ? Math.min(MAX_HISTORY_MESSAGES, Math.round(winSetting))
      : MAX_HISTORY_MESSAGES;
  const rollingSummary = input.enterpriseAssets === 'none' ? '' : (input.rollingSummary?.trim() || '');
  const historySlice = rawHistory.slice(-maxMsgs);
  if (historySlice.length > 0 || rollingSummary) {
    const mdLines: string[] = [];
    if (rollingSummary) {
      mdLines.push('# 更早对话滚动摘要', '', rollingSummary, '');
    }
    if (historySlice.length > 0) {
      mdLines.push(
        `# 当前会话历史记录（最近 ${historySlice.length} 条）`,
        '',
        ...historySlice.map((h, idx) => `### ${idx + 1}. ${h.role === 'user' ? '用户' : '助手'}\n${h.content}`)
      );
    }
    writeFile(
      '_conversation_history.md',
      mdLines.join('\n\n'),
      `会话历史讨论记录（${rollingSummary ? '含滚动摘要，' : ''}${historySlice.length} 条）`
    );
  }

  // ── 组装附加到 prompt 的上下文段 ──
  const sections: string[] = [];

  const customRules = sessionRules(input.contextConfig);
  if (customRules) {
    sections.push(`【会话上下文规则】\n${customRules}`);
  }

  if (rollingSummary) {
    sections.push(`【更早对话滚动摘要】\n${rollingSummary}`);
  }

  if (historySlice.length > 0) {
    const tail = historySlice.slice(-INLINE_HISTORY_MESSAGES);
    const lines = tail.map(
      (h) => `- ${h.role === 'user' ? '用户' : '助手'}：${clipText(h.content, INLINE_HISTORY_ITEM_CHARS)}`
    );
    const extraNote =
      historySlice.length > tail.length
        ? `\n（更早的讨论已完整写入 inputs/_conversation_history.md，共 ${historySlice.length} 条）`
        : '';
    sections.push(`【近期讨论记录】\n${lines.join('\n')}${extraNote}`);
  }

  if (files.length > 0) {
    sections.push(
      `【已挂载的会话输入文件（位于工作目录 inputs/）】\n` +
        files.map((f) => `- \`${f.relPath}\`：${f.label}`).join('\n') +
        `\n提示：请优先使用 read / grep 工具按需读取上述文件；生成的新产物请写入工作目录根目录（不要改动 inputs/，回收产物时会自动跳过 inputs/）。`
    );
  }

  if (missing.length > 0) {
    sections.push(`【未找到的引用附件】\n${missing.map((m) => `- ${m}`).join('\n')}`);
  }

  return { files, missing, contextSection: sections.join('\n\n') };
}
