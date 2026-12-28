/**
 * 给用户看的错误提示。
 *
 * 设计宪章第 4 条：对方服务返回的 message 一律不转发，提示用固定短语。上游的错误正文可能带有
 * 账号、部分密钥、内部地址或提问片段，所以这里只读它来**分类**，绝不拼进返回的文字里。
 * 排障用的原文只写服务日志，写之前先抹掉密钥（redactSecrets）。
 */
import type { NextFunction, Request, Response } from 'express';
import { JsonFileError } from './jsonFile.ts';

/** 状态码 → 用户能照着做的提示 */
const STATUS_HINT: Record<number, string> = {
  400: '请求被拒绝，可能是模型不支持当前参数或内容',
  401: '密钥无效或已过期，请检查该服务的密钥',
  402: '账户余额或额度不足，请检查账户用量',
  403: '没有权限，请检查密钥的权限与账户状态',
  404: '模型或接口地址不存在，请检查模型名称和 Base URL',
  408: '服务响应超时，请稍后重试',
  413: '内容过长，请缩短输入或减少附件后重试',
  422: '请求被拒绝，可能是模型不支持当前参数或内容',
  429: '请求过于频繁或额度已用完，请稍后重试',
};

/** 额度用完或欠费：有的服务商也用 429 返回，但等几秒没有用 */
export const quotaExhausted = (body: string): boolean =>
  /insufficient[ _](?:quota|balance)|exceeded your current quota|usage limit reached|余额不足|额度不足|欠费|使用上限/i.test(body);

/** 按状态码和错误正文归类，只返回本文件里写死的短语。 */
export function upstreamHint(status: number | undefined, body: string): string {
  // 这两类用状态码分不出来，但处理办法完全不同，值得单独说清楚
  if (/context[ _](?:length|window)|maximum context|too many tokens|prompt is too long/i.test(body)) {
    return '输入超过了模型的上下文长度，请缩短内容、减少附件或换用上下文更长的模型';
  }
  if (quotaExhausted(body)) return STATUS_HINT[402];
  if (/敏感内容|不安全或敏感|content[ _](?:filter|policy)|content management policy/i.test(body)) {
    return '服务商的内容审核中止了本次请求，请调整提问或检索范围，或换用其他服务商的模型';
  }
  if (status !== undefined && STATUS_HINT[status]) return STATUS_HINT[status];
  if (status !== undefined && status >= 500) return '服务暂时不可用，请稍后重试';
  return '服务返回了错误，请稍后重试；详情见服务日志';
}

/** 写日志前抹掉密钥：已知的密钥原值，以及常见的密钥写法。 */
export function redactSecrets(text: string, ...known: Array<string | undefined>): string {
  let out = text;
  for (const secret of known) if (secret) out = out.replaceAll(secret, '[已隐藏]');
  return out.replace(/bearer\s+[^\s"',]+|\b(?:sk|gsk|tvly|xai)-?_?[\w*.-]{6,}|\bAIza[\w-]{10,}/gi, '[已隐藏]');
}

/** 全局兜底：只放行我们自己写死的文案，其余异常写日志、返回固定短语。 */
export function publicErrorHandler(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) return next(err); // 已经开始输出（如流式回复），交给 Express 断开连接
  const e = (err ?? {}) as { type?: unknown; code?: unknown };
  const reply = (status: number, error: string) => void res.status(status).json({ error });
  if (err instanceof JsonFileError) return reply(400, err.message); // 文案固定，见 jsonFile.ts
  if (e.type === 'entity.parse.failed') return reply(400, '请求内容不是有效的 JSON'); // 原始报错会带请求片段
  if (e.type === 'entity.too.large' || e.code === 'LIMIT_FILE_SIZE') return reply(413, '上传或提交的内容过大');
  if (typeof e.code === 'string' && e.code.startsWith('LIMIT_')) return reply(400, '上传内容不符合要求');
  console.error('[server] 未处理的请求异常：', redactSecrets(err instanceof Error ? (err.stack ?? err.message) : String(err)));
  reply(500, '服务器处理请求时发生异常，详情见服务日志');
}
