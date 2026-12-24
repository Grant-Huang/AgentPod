/**
 * 本机 JSON 状态文件的读写。
 *
 * 三条约定：
 *  - 文件损坏时报错而不是当成空文件，否则下一次保存会把用户的原件覆盖掉；
 *  - 先写临时文件再改名，中途失败不会留下半个文件；权限固定为 0600；
 *  - 写入失败必须抛错，不能让界面显示“已保存”。
 * 错误文案是固定短语，不带路径和文件内容（可能会显示到界面上），细节只进 cause。
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';

export class JsonFileError extends Error {}

/** 读取并校验；文件不存在返回 null，读不了、不是 JSON 或结构不对都抛 JsonFileError。 */
export function readJsonFile<T>(file: string, label: string, isValid: (raw: unknown) => raw is T): T | null {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (isValid(raw)) return raw;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new JsonFileError(`${label}文件损坏或无法读取，已停止写入并保留原文件，请修复或从备份恢复后重试`, { cause: e });
  }
  throw new JsonFileError(`${label}文件格式无效，已停止写入并保留原文件，请修复或从备份恢复后重试`);
}

/** 原子写入，权限 0600；失败抛 JsonFileError，原文件保持不变。indent=0 为紧凑格式，用于频繁保存的大文件。 */
export function writeJsonFile(file: string, label: string, data: unknown, indent = 2): void {
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, indent), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw new JsonFileError(`${label}保存失败，请检查磁盘空间和目录权限后重试`, { cause: e });
  }
}

export const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** 密钥类文件读取时收紧为仅本人可读：手工创建或早先写入的文件，同机其他用户可能读得到。 */
export function restrictToOwner(file: string): void {
  try {
    if (fs.statSync(file).mode & 0o077) fs.chmodSync(file, 0o600);
  } catch {
    // 文件不存在，或文件系统不支持权限位：不影响读取
  }
}
