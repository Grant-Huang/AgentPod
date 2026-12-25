/**
 * 会话记录的本机存储：每个会话一个 JSON 文件，全量保存，不自动删除；只有用户删除会话时才删文件。
 *
 * 验证阶段的轻量实现：单机、单用户，内容不加密，列表一次读出全部会话。
 * 会话里只有界面显示过的内容；读取业务系统得到的原始结果不在其中（执行过程只记条数等摘要）。
 */
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { ChatSession } from '../src/shared/types.ts';
import { attachmentWarning } from './attachmentStore.ts';
import { isPlainObject, JsonFileError, readJsonFile, writeJsonFile } from './jsonFile.ts';

/** 编号会拼进文件名，只允许字母、数字、下划线和连字符 */
const ID = /^[\w-]{1,80}$/;
const SUFFIX = '.json';

const sessionsDir = (): string => path.resolve(process.env.AGENTPOD_SESSIONS_DIR || '.agentpod_sessions');
const fileOf = (id: string): string => path.join(sessionsDir(), id + SUFFIX);

/** 只检查存取和排序要用到的字段，其余内容由界面自己解释 */
const isSession = (raw: unknown): raw is ChatSession =>
  isPlainObject(raw) && typeof raw.id === 'string' && ID.test(raw.id) &&
  typeof raw.updatedAt === 'string' && Array.isArray(raw.messages) && Array.isArray(raw.documents);

/** 读出全部会话，最近更新的在前。损坏的文件跳过并计数，原件保留 */
export function listSessions(): { sessions: ChatSession[]; damaged: number } {
  let names: string[];
  try {
    names = fs.readdirSync(sessionsDir()).filter((name) => name.endsWith(SUFFIX));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { sessions: [], damaged: 0 };
    throw new JsonFileError('会话目录无法读取，请检查目录权限', { cause: e });
  }
  const sessions: ChatSession[] = [];
  let damaged = 0;
  for (const name of names) {
    try {
      const session = readJsonFile(path.join(sessionsDir(), name), '会话', isSession);
      if (session) sessions.push(session);
    } catch {
      damaged += 1;
    }
  }
  sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { sessions, damaged };
}

export function saveSession(session: ChatSession): void {
  try {
    fs.mkdirSync(sessionsDir(), { recursive: true, mode: 0o700 });
  } catch (e) {
    throw new JsonFileError('会话目录无法创建，请检查目录权限', { cause: e });
  }
  writeJsonFile(fileOf(session.id), '会话', session, 0);
}

/** 删除会话文件；会话用过的附件不删，其他会话可能还在用 */
export function deleteSession(id: string): void {
  try {
    fs.rmSync(fileOf(id), { force: true });
  } catch (e) {
    throw new JsonFileError('会话删除失败，请检查目录权限', { cause: e });
  }
}

/** 挂在 /api/sessions，已在登录守卫之内 */
export function sessionRouter(): express.Router {
  const r = express.Router();

  r.get('/', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ...listSessions(), attachmentWarning: attachmentWarning() });
  });

  // 长会话会带看板和网页预览，超过全局的 4MB 上限，所以单独解析（server.ts 对这条路径跳过全局解析）
  r.put('/:id', express.json({ limit: '64mb' }), (req, res) => {
    if (!isSession(req.body) || req.body.id !== req.params.id) return res.status(400).json({ error: '会话内容无效' });
    saveSession(req.body);
    res.json({ ok: true });
  });

  r.delete('/:id', (req, res) => {
    if (!ID.test(req.params.id)) return res.status(400).json({ error: '会话编号无效' });
    deleteSession(req.params.id);
    res.json({ ok: true });
  });

  // 本机文件读写失败：给出固定短语的原因；其他错误（例如请求体过大）交给全局处理
  r.use((e: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (e instanceof JsonFileError) return res.status(503).json({ error: e.message });
    next(e);
  });
  return r;
}
