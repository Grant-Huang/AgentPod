/**
 * 缺口账本接口（挂在 /api/gaps，已在登录守卫之内）。
 *
 * 约束：
 *  - 只有"看、改状态、导出文本"：没有新增接口——缺口只能由分析过程里的 record_gap 产生（它要核对证据）。
 *  - 导出只返回文本，不对外发送，也不改状态；要标记"已交付"必须另外显式 PATCH。
 */
import express from 'express';
import { JsonFileError } from '../jsonFile.ts';
import { exportMarkdown, getGapLedger, type GapStatus } from './gaps.ts';

const STATUSES: readonly GapStatus[] = ['open', 'exported', 'dismissed'];
const asStatus = (v: unknown): GapStatus | undefined => (STATUSES as readonly unknown[]).includes(v) ? (v as GapStatus) : undefined;

export function gapsRouter(): express.Router {
  const r = express.Router();
  r.use(express.json({ limit: '4kb' }));

  /** 列表：按「被挡住的分析次数」从多到少。?status=open|exported|dismissed 可筛选。 */
  r.get('/', (req, res) => {
    const raw = req.query.status;
    const status = asStatus(raw);
    if (raw !== undefined && !status) return res.status(400).json({ error: 'status 只能是 open / exported / dismissed' });
    res.json({ gaps: getGapLedger().list(status ? { status } : undefined) });
  });

  /** 导出给运维团队的 Markdown（默认只含待办）。不改状态、不发送。 */
  r.get('/export', (req, res) => {
    const raw = req.query.status;
    const status = raw === undefined ? 'open' : asStatus(raw);
    if (!status) return res.status(400).json({ error: 'status 只能是 open / exported / dismissed' });
    const rows = getGapLedger().list({ status });
    res.json({ count: rows.length, markdown: exportMarkdown(rows) });
  });

  /** 人来改状态（已交付 / 忽略 / 重新打开）。 */
  r.patch('/:id', (req, res) => {
    const status = asStatus(req.body?.status);
    if (!status) return res.status(400).json({ error: 'status 只能是 open / exported / dismissed' });
    const g = getGapLedger().setStatus(req.params.id, status);
    if (!g) return res.status(404).json({ error: '没有这条缺口' });
    res.json({ gap: g });
  });

  // 本机文件读写失败：给出固定短语的原因，其他异常不带细节
  r.use((e: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const known = e instanceof JsonFileError;
    res.status(known ? 503 : 400).json({ error: known ? e.message : '请求失败' });
  });

  return r;
}
