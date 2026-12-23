/**
 * 会话附件的磁盘存储：文档解析结果、PDF 原件、工作簿数据库和已交付的定稿都按“附件 ID + 后缀”存成文件，服务重启后可继续使用。
 *
 * - 由 server.ts 启动时调用 initAttachmentStore 开启；未开启时（单元测试、显式关闭）全部操作为空操作。
 * - 目录权限 0700、文件 0600；先写临时文件再改名，避免中途崩溃留下半份内容。
 * - 总量超过上限时按最近使用时间删除最旧的附件。
 */
import fs from 'node:fs';
import path from 'node:path';

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const DEFAULT_MAX_BYTES = 1024 * 1024 * 1024;
type Ext = 'doc.json' | 'pdf' | 'wb.json' | 'sqlite' | 'final.json';

let root = '';
let maxBytes = DEFAULT_MAX_BYTES;

/** 开启落盘；dir 为空串表示关闭。目录建不出来时退回只用内存，不影响启动 */
export function initAttachmentStore(dir: string, limit = DEFAULT_MAX_BYTES): void {
  root = '';
  maxBytes = limit;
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

/** 按附件 ID 汇总占用，超过上限时从最久未用的开始删；keep 是刚写入的附件，不删 */
function prune(keep: string): void {
  const groups = new Map<string, { files: string[]; bytes: number; used: number }>();
  let total = 0;
  for (const name of fs.readdirSync(root)) {
    const id = name.slice(0, 36);
    if (!ID.test(id)) continue;
    const file = path.join(root, name);
    const stat = fs.statSync(file);
    const g = groups.get(id) ?? { files: [], bytes: 0, used: 0 };
    g.files.push(file);
    g.bytes += stat.size;
    g.used = Math.max(g.used, stat.mtimeMs);
    groups.set(id, g);
    total += stat.size;
  }
  for (const [id, g] of [...groups].sort((a, b) => a[1].used - b[1].used)) {
    if (total <= maxBytes) return;
    if (id === keep) continue;
    for (const file of g.files) fs.rmSync(file, { force: true });
    total -= g.bytes;
  }
}

export function saveAttachment(id: string, ext: Ext, data: string | Uint8Array): void {
  const file = fileOf(id, ext);
  if (!file) return;
  try {
    fs.writeFileSync(file + '.tmp', data, { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
    prune(id);
  } catch (err) {
    // 写盘失败不影响本次使用，只是重启后需要重新上传
    console.warn('[attachments] 附件写盘失败：' + (err instanceof Error ? err.message : String(err)));
  }
}

/** 读出附件并刷新最近使用时间；不存在时返回 undefined */
export function loadAttachment(id: string, ext: Ext): Buffer | undefined {
  const file = fileOf(id, ext);
  if (!file) return;
  try {
    const data = fs.readFileSync(file);
    const now = new Date();
    fs.utimesSync(file, now, now);
    return data;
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
