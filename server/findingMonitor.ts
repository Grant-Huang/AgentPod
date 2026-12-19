/**
 * 经授权的站内只读发现（#270）。
 * 检查只读本机假源，不写外部系统，也不外发。普通对话不调用这里。
 */
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import {
  FINDING_RULE_ID,
  FINDING_RULE_VERSION,
  FINDING_SOURCE_LABEL,
  buildFindingFollowUp,
  delayedEvidence,
  delayedWithoutEvidence,
  findingDedupeKey,
  type FindingEvidence,
  type FindingRecord,
  type FindingSuggestion,
} from '../src/shared/findingMonitor.ts';

export interface FindingSubscription {
  id: string;
  target: string;
  ruleId: string;
  ruleVersion: number;
  frequencyMinutes: number;
  budget: number;
  usedChecks: number;
  enabled: boolean;
  authorized: boolean;
  permission: 'granted' | 'revoked';
  pausedReason: string;
  lastCheckAt: string;
  createdAt: string;
}

export interface FindingCheckLog {
  id: string;
  subscriptionId: string;
  at: string;
  trigger: 'manual' | 'schedule';
  status: 'created' | 'deduped' | 'recovered' | 'suggestion' | 'skipped' | 'paused';
  reason: string;
  writes: 0;
  outbound: 0;
  sourceLabel: string;
}

interface FindingFile {
  subscriptions: FindingSubscription[];
  findings: FindingRecord[];
  suggestions: FindingSuggestion[];
  checks: FindingCheckLog[];
}

interface SourceSnapshot {
  mode: 'ok' | 'timeout' | 'stale' | 'recovered' | 'no_evidence';
  windowId: string;
  observedAt: string;
  dataAsOf: string;
  source: string;
  rows: Array<Partial<FindingEvidence> & { line?: string; planned?: number; reported?: number; ticket?: string }>;
}

const STALE_MS = 30 * 60 * 1000;
let scheduler: ReturnType<typeof setInterval> | null = null;

export function findingPath(): string {
  const fromEnv = process.env.AGENTPOD_FINDING_FILE?.trim();
  if (fromEnv) return fromEnv;
  return path.resolve(process.cwd(), '.agentpod_findings.json');
}

function nowIso(): string {
  return new Date().toISOString();
}

function emptyFile(): FindingFile {
  return { subscriptions: [], findings: [], suggestions: [], checks: [] };
}

export function loadFindings(): FindingFile {
  const file = findingPath();
  if (!fs.existsSync(file)) return emptyFile();
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<FindingFile>;
  return {
    subscriptions: Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [],
    findings: Array.isArray(parsed.findings) ? parsed.findings : [],
    suggestions: Array.isArray(parsed.suggestions) ? parsed.suggestions : [],
    checks: Array.isArray(parsed.checks) ? parsed.checks : [],
  };
}

function saveFindings(data: FindingFile): void {
  fs.writeFileSync(findingPath(), JSON.stringify(data, null, 2));
}

function asPositiveInt(value: unknown, fallback: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) return fallback;
  return n;
}

export function authorizeSubscription(input: Record<string, unknown>): FindingSubscription {
  if (input.authorized !== true) throw new Error('保存监测前需要明确授权');
  const target = typeof input.target === 'string' ? input.target.trim() : '';
  if (!target) throw new Error('缺少监测对象');
  const ruleId = typeof input.ruleId === 'string' && input.ruleId.trim() ? input.ruleId.trim() : FINDING_RULE_ID;
  const ruleVersion = input.ruleVersion == null ? FINDING_RULE_VERSION : Number(input.ruleVersion);
  if (ruleId !== FINDING_RULE_ID || ruleVersion !== FINDING_RULE_VERSION) throw new Error('只接受已固定的规则版本');
  const data = loadFindings();
  const subscription: FindingSubscription = {
    id: `sub-${data.subscriptions.length + 1}`,
    target,
    ruleId,
    ruleVersion,
    frequencyMinutes: asPositiveInt(input.frequencyMinutes, 15, 1440),
    budget: asPositiveInt(input.budget, 8, 100),
    usedChecks: 0,
    enabled: true,
    authorized: true,
    permission: 'granted',
    pausedReason: '',
    lastCheckAt: '',
    createdAt: nowIso(),
  };
  data.subscriptions.push(subscription);
  saveFindings(data);
  return subscription;
}

function findSubscription(data: FindingFile, id: string): FindingSubscription {
  const subscription = data.subscriptions.find((item) => item.id === id);
  if (!subscription) throw new Error('订阅不存在');
  return subscription;
}

export function setSubscriptionEnabled(id: string, enabled: boolean): FindingSubscription {
  const data = loadFindings();
  const subscription = findSubscription(data, id);
  subscription.enabled = enabled;
  if (enabled && subscription.permission === 'granted') subscription.pausedReason = '';
  saveFindings(data);
  return subscription;
}

export function revokeSubscription(id: string): FindingSubscription {
  const data = loadFindings();
  const subscription = findSubscription(data, id);
  subscription.permission = 'revoked';
  subscription.enabled = false;
  subscription.pausedReason = '授权已撤销';
  saveFindings(data);
  return subscription;
}

export function restoreSubscription(id: string): FindingSubscription {
  const data = loadFindings();
  const subscription = findSubscription(data, id);
  if (!subscription.authorized) throw new Error('未授权的订阅不能恢复');
  subscription.permission = 'granted';
  subscription.enabled = true;
  subscription.pausedReason = '';
  saveFindings(data);
  return subscription;
}

function builtinSnapshot(): SourceSnapshot {
  const observedAt = nowIso();
  return {
    mode: 'ok',
    windowId: 'L1-A',
    observedAt,
    dataAsOf: observedAt,
    source: FINDING_SOURCE_LABEL,
    rows: [
      { ticket: 'WO-100', line: 'L1', planned: 10, reported: 6, locator: '假源报工 WO-100' },
      { ticket: 'WO-200', line: 'L1', planned: 8, reported: 8, locator: '假源报工 WO-200' },
    ],
  };
}

function readSnapshot(): SourceSnapshot {
  const fixture = process.env.AGENTPOD_FINDING_FIXTURE?.trim();
  if (!fixture) return builtinSnapshot();
  const parsed = JSON.parse(fs.readFileSync(fixture, 'utf8')) as Partial<SourceSnapshot>;
  const mode = parsed.mode === 'timeout' || parsed.mode === 'stale' || parsed.mode === 'recovered' || parsed.mode === 'no_evidence'
    ? parsed.mode
    : 'ok';
  return {
    mode,
    windowId: typeof parsed.windowId === 'string' && parsed.windowId ? parsed.windowId : 'L1-A',
    observedAt: typeof parsed.observedAt === 'string' ? parsed.observedAt : nowIso(),
    dataAsOf: typeof parsed.dataAsOf === 'string' ? parsed.dataAsOf : nowIso(),
    source: FINDING_SOURCE_LABEL,
    rows: Array.isArray(parsed.rows) ? parsed.rows : [],
  };
}

function appendCheck(data: FindingFile, subscription: FindingSubscription, trigger: 'manual' | 'schedule', status: FindingCheckLog['status'], reason: string): FindingCheckLog {
  const log: FindingCheckLog = {
    id: `chk-${data.checks.length + 1}`,
    subscriptionId: subscription.id,
    at: nowIso(),
    trigger,
    status,
    reason,
    writes: 0,
    outbound: 0,
    sourceLabel: FINDING_SOURCE_LABEL,
  };
  data.checks.push(log);
  subscription.lastCheckAt = log.at;
  return log;
}

function recoverOpen(data: FindingFile, subscription: FindingSubscription, windowId: string): void {
  const key = findingDedupeKey(subscription.target, subscription.ruleId, subscription.ruleVersion, windowId);
  for (const finding of data.findings) {
    if (finding.dedupeKey === key && finding.status === 'open') finding.status = 'recovered';
  }
}

export function checkSubscription(id: string, trigger: 'manual' | 'schedule' = 'manual'): FindingCheckLog {
  const data = loadFindings();
  const subscription = findSubscription(data, id);
  if (subscription.permission !== 'granted' || !subscription.authorized) {
    const log = appendCheck(data, subscription, trigger, 'skipped', '授权已撤销');
    saveFindings(data);
    return log;
  }
  if (!subscription.enabled) {
    const log = appendCheck(data, subscription, trigger, 'skipped', '订阅已停用');
    saveFindings(data);
    return log;
  }
  if (subscription.usedChecks >= subscription.budget) {
    subscription.pausedReason = '预算已耗尽';
    const log = appendCheck(data, subscription, trigger, 'paused', '预算已耗尽');
    saveFindings(data);
    return log;
  }
  if (trigger === 'schedule' && subscription.lastCheckAt) {
    const elapsed = Date.now() - Date.parse(subscription.lastCheckAt);
    if (Number.isFinite(elapsed) && elapsed < subscription.frequencyMinutes * 60 * 1000) {
      const log = appendCheck(data, subscription, trigger, 'skipped', '未到检查频率');
      saveFindings(data);
      return log;
    }
  }

  subscription.usedChecks += 1;
  let snapshot: SourceSnapshot;
  try {
    snapshot = readSnapshot();
  } catch {
    subscription.pausedReason = '来源读取失败';
    const log = appendCheck(data, subscription, trigger, 'paused', '来源读取失败');
    saveFindings(data);
    return log;
  }
  if (snapshot.mode === 'timeout') {
    subscription.pausedReason = '来源超时';
    const log = appendCheck(data, subscription, trigger, 'paused', '来源超时');
    saveFindings(data);
    return log;
  }
  const age = Date.parse(snapshot.observedAt) - Date.parse(snapshot.dataAsOf);
  if (snapshot.mode === 'stale' || !Number.isFinite(age) || age > STALE_MS) {
    subscription.pausedReason = '数据已过期';
    const log = appendCheck(data, subscription, trigger, 'paused', '数据已过期');
    saveFindings(data);
    return log;
  }

  subscription.pausedReason = '';
  const recovered = snapshot.mode === 'recovered'
    || (delayedEvidence(snapshot.rows as FindingEvidence[], subscription.target).length === 0
      && !delayedWithoutEvidence(snapshot.rows, subscription.target));
  if (recovered) {
    recoverOpen(data, subscription, snapshot.windowId);
    const log = appendCheck(data, subscription, trigger, 'recovered', '当前窗口没有异常');
    saveFindings(data);
    return log;
  }
  if (snapshot.mode === 'no_evidence' || delayedWithoutEvidence(snapshot.rows, subscription.target)) {
    data.suggestions.push({
      id: `sug-${data.suggestions.length + 1}`,
      subscriptionId: subscription.id,
      scope: subscription.target,
      ruleId: subscription.ruleId,
      ruleVersion: subscription.ruleVersion,
      windowId: snapshot.windowId,
      observedAt: snapshot.observedAt,
      dataAsOf: snapshot.dataAsOf,
      source: snapshot.source,
      text: '看到可能的延期迹象，但没有可回查证据，仅作为建议。',
    });
    const log = appendCheck(data, subscription, trigger, 'suggestion', '无证据，只保留建议');
    saveFindings(data);
    return log;
  }

  const evidence = delayedEvidence(snapshot.rows as FindingEvidence[], subscription.target);
  const key = findingDedupeKey(subscription.target, subscription.ruleId, subscription.ruleVersion, snapshot.windowId);
  const open = data.findings.find((item) => item.dedupeKey === key && item.status === 'open');
  if (open) {
    const log = appendCheck(data, subscription, trigger, 'deduped', '同一异常已提示');
    saveFindings(data);
    return log;
  }
  const finding: FindingRecord = {
    id: `fnd-${data.findings.length + 1}`,
    subscriptionId: subscription.id,
    scope: subscription.target,
    ruleId: subscription.ruleId,
    ruleVersion: subscription.ruleVersion,
    windowId: snapshot.windowId,
    dedupeKey: key,
    status: 'open',
    observedAt: snapshot.observedAt,
    dataAsOf: snapshot.dataAsOf,
    baseline: '计划数量对照当班报工，报工少于计划视为落后',
    source: snapshot.source,
    evidence,
    causeHypothesis: '待验证：可能是报工滞后，尚未核对停机或缺料记录',
    followUp: '',
    feedback: [],
  };
  finding.followUp = buildFindingFollowUp(finding);
  data.findings.push(finding);
  const log = appendCheck(data, subscription, trigger, 'created', '新建发现');
  saveFindings(data);
  return log;
}

export function runDueFindingChecks(): FindingCheckLog[] {
  const data = loadFindings();
  return data.subscriptions
    .filter((item) => item.enabled && item.permission === 'granted')
    .map((item) => checkSubscription(item.id, 'schedule'));
}

export function startFindingScheduler(): void {
  if (process.env.AGENTPOD_FINDING_SCHEDULER === '0') return;
  if (scheduler) return;
  scheduler = setInterval(() => {
    try {
      runDueFindingChecks();
    } catch {
      // 检查失败不进入对话路径。
    }
  }, 60_000);
  scheduler.unref();
}

export function closeFinding(id: string): FindingRecord {
  const data = loadFindings();
  const finding = data.findings.find((item) => item.id === id);
  if (!finding) throw new Error('发现不存在');
  finding.status = 'closed';
  saveFindings(data);
  return finding;
}

export function restoreFinding(id: string): FindingRecord {
  const data = loadFindings();
  const finding = data.findings.find((item) => item.id === id);
  if (!finding) throw new Error('发现不存在');
  finding.status = 'open';
  saveFindings(data);
  return finding;
}

export function feedbackFinding(id: string, text: string): FindingRecord {
  const data = loadFindings();
  const finding = data.findings.find((item) => item.id === id);
  if (!finding) throw new Error('发现不存在');
  const note = text.trim();
  if (!note) throw new Error('反馈不能为空');
  finding.feedback.push({ at: nowIso(), text: note.slice(0, 200) });
  saveFindings(data);
  return finding;
}

export function findingHome() {
  const data = loadFindings();
  const finding = [...data.findings].reverse().find((item) => item.status === 'open') ?? null;
  const suggestion = finding ? null : (data.suggestions[data.suggestions.length - 1] ?? null);
  return {
    finding,
    suggestion,
    subscriptions: data.subscriptions,
    checks: data.checks.slice(-8),
    sourceLabel: FINDING_SOURCE_LABEL,
    rule: { id: FINDING_RULE_ID, version: FINDING_RULE_VERSION },
  };
}

export function findingRouter(): express.Router {
  const router = express.Router();
  const fail = (res: express.Response, error: unknown, status = 400) => {
    res.status(status).json({ error: error instanceof Error ? error.message : '发现请求失败' });
  };
  router.get('/', (_req, res) => {
    try {
      res.json(findingHome());
    } catch (error) {
      fail(res, error);
    }
  });
  router.post('/subscriptions', (req, res) => {
    try {
      res.json({ subscription: authorizeSubscription(req.body ?? {}) });
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      fail(res, error, message.includes('授权') ? 403 : 400);
    }
  });
  router.post('/subscriptions/:id/disable', (req, res) => {
    try { res.json({ subscription: setSubscriptionEnabled(req.params.id, false) }); } catch (error) { fail(res, error); }
  });
  router.post('/subscriptions/:id/enable', (req, res) => {
    try { res.json({ subscription: setSubscriptionEnabled(req.params.id, true) }); } catch (error) { fail(res, error); }
  });
  router.post('/subscriptions/:id/revoke', (req, res) => {
    try { res.json({ subscription: revokeSubscription(req.params.id) }); } catch (error) { fail(res, error); }
  });
  router.post('/subscriptions/:id/restore', (req, res) => {
    try { res.json({ subscription: restoreSubscription(req.params.id) }); } catch (error) { fail(res, error); }
  });
  router.post('/check', (req, res) => {
    try {
      const id = typeof req.body?.subscriptionId === 'string' ? req.body.subscriptionId : '';
      if (id) {
        res.json({ check: checkSubscription(id, 'manual'), home: findingHome() });
        return;
      }
      const data = loadFindings();
      const checks = data.subscriptions.map((item) => checkSubscription(item.id, 'manual'));
      res.json({ checks, home: findingHome() });
    } catch (error) {
      fail(res, error);
    }
  });
  router.get('/:id', (req, res) => {
    try {
      const finding = loadFindings().findings.find((item) => item.id === req.params.id);
      if (!finding) {
        res.status(404).json({ error: '发现不存在' });
        return;
      }
      res.json({ finding, followUp: finding.followUp });
    } catch (error) {
      fail(res, error);
    }
  });
  router.post('/:id/close', (req, res) => {
    try { res.json({ finding: closeFinding(req.params.id), home: findingHome() }); } catch (error) { fail(res, error); }
  });
  router.post('/:id/restore', (req, res) => {
    try { res.json({ finding: restoreFinding(req.params.id), home: findingHome() }); } catch (error) { fail(res, error); }
  });
  router.post('/:id/feedback', (req, res) => {
    try {
      const text = typeof req.body?.text === 'string' ? req.body.text : '';
      res.json({ finding: feedbackFinding(req.params.id, text) });
    } catch (error) {
      fail(res, error);
    }
  });
  return router;
}
