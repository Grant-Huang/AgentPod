/**
 * 会话附件的磁盘存储：文档解析结果、PDF 原件、工作簿数据库和已交付的定稿都按“附件 ID + 后缀”存成文件，服务重启后可继续使用。
 *
 * - 由 server.ts 启动时调用 initAttachmentStore 开启；未开启时（单元测试、显式关闭）全部操作为空操作。
 * - 目录权限 0700、文件 0600；先写临时文件再改名，避免中途崩溃留下半份内容。
 * - 不自动删除：旧会话和报告可能还在引用。总量超过提醒线时由界面提示用户自己清理。
 */
import fs from 'node:fs';
import path from 'node:path';

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const DEFAULT_WARN_BYTES = 1024 * 1024 * 1024;
type Ext = 'review.json' | 'site.json' | 'reading.json' | 'evidence.json' | 'chapter-evidence.json' | 'doc.json' | 'pdf' | 'wb.json' | 'sqlite' | 'final.json';

let root = '';
let warnBytes = DEFAULT_WARN_BYTES;

/** 开启落盘；dir 为空串表示关闭。目录建不出来时退回只用内存，不影响启动 */
export function initAttachmentStore(dir: string, warnAt = DEFAULT_WARN_BYTES): void {
  root = '';
  warnBytes = warnAt;
  if (!dir) return;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    root = dir;
  } catch (err) {
    console.warn('[attachments] 无法创建附件目录，附件只保留在内存：' + (err instanceof Error ? err.message : String(err)));
  }
}

/** ID 来自客户端请求，只接受 UUID，避免拼出目录外的路径 */
const fileOf = (id: string, ext: Ext) => (root && ID.test(id) ? path.join(root, id + '.' + ext) : '');

/** 附件占用超过提醒线时返回给用户看的提示；没有超过或未开启落盘时返回 undefined */
export function attachmentWarning(): string | undefined {
  if (!root) return;
  let bytes = 0;
  try {
    for (const name of fs.readdirSync(root)) bytes += fs.statSync(path.join(root, name)).size;
  } catch {
    // 统计途中文件被移走等情况：下次打开页面再统计
    return;
  }
  if (bytes <= warnBytes) return;
  return `附件已占用 ${(bytes / 1024 ** 3).toFixed(1)} GB，系统不会自动删除。需要腾出空间时，请清理服务器上的附件目录`;
}

export function saveAttachment(id: string, ext: Ext, data: string | Uint8Array): void {
  const file = fileOf(id, ext);
  if (!file) return;
  try {
    fs.writeFileSync(file + '.tmp', data, { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  } catch (err) {
    // 写盘失败不影响本次使用，只是重启后需要重新上传
    console.warn('[attachments] 附件写盘失败：' + (err instanceof Error ? err.message : String(err)));
  }
}

/** 读出附件；不存在时返回 undefined */
export function loadAttachment(id: string, ext: Ext): Buffer | undefined {
  const file = fileOf(id, ext);
  if (!file) return;
  try {
    return fs.readFileSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[attachments] 附件读取失败：' + (err instanceof Error ? err.message : String(err)));
    }
    return;
  }
}

/** 读出 JSON 附件；内容损坏时按不存在处理，由界面提示重新上传 */
export function loadAttachmentJson<T>(id: string, ext: Ext): T | undefined {
  const data = loadAttachment(id, ext);
  if (!data) return;
  try {
    return JSON.parse(data.toString('utf8')) as T;
  } catch {
    console.warn('[attachments] 附件内容损坏，已忽略：' + id);
    return;
  }
}

export function removeAttachment(id: string, ext: Ext): void {
  const file = fileOf(id, ext);
  if (file) fs.rmSync(file, { force: true });
}
