/**
 * 规范、访谈和纠错的本机存储（#267）。
 * 会话纠错默认只留在本次记录里，不生成候选规则。
 */
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import {
  draftChecklist,
  evaluateKnowledge,
  type EvaluateInput,
  type KnowledgeRule,
} from '../src/shared/knowledgeRules.ts';
import { resolveWorldConfigFile } from './world/config.ts';

export interface InterviewTask {
  id: string;
  topic: string;
  purpose: string;
  status: 'open' | 'paused' | 'confirmed' | 'withdrawn';
  notes: string[];
}

export interface CorrectionRecord {
  id: string;
  excerpt: string;
  stored: boolean;
}

interface KnowledgeFile {
  rules: KnowledgeRule[];
  interviews: InterviewTask[];
  corrections: CorrectionRecord[];
}

export function knowledgePath(): string {
  const fromEnv = process.env.AGENTPOD_KNOWLEDGE_FILE?.trim();
  if (fromEnv) return fromEnv;
  return path.join(path.dirname(resolveWorldConfigFile().path), '.agentpod_knowledge.json');
}

function emptyFile(): KnowledgeFile {
  return { rules: [], interviews: [], corrections: [] };
}

export function loadKnowledge(): KnowledgeFile {
  const file = knowledgePath();
  if (!fs.existsSync(file)) return emptyFile();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<KnowledgeFile>;
    return {
      rules: Array.isArray(raw.rules) ? raw.rules : [],
      interviews: Array.isArray(raw.interviews) ? raw.interviews : [],
      corrections: Array.isArray(raw.corrections) ? raw.corrections : [],
    };
  } catch {
    return emptyFile();
  }
}

function saveKnowledge(data: KnowledgeFile): void {
  fs.writeFileSync(knowledgePath(), JSON.stringify(data, null, 2));
}

function text(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} 必填`);
  return value.trim();
}

export function addCandidate(input: Record<string, unknown>): KnowledgeRule {
  const data = loadKnowledge();
  const rule: KnowledgeRule = {
    id: text(input.id, 'id'),
    version: Number(input.version),
    clause: text(input.clause, 'clause'),
    sourceFragment: text(input.sourceFragment, 'sourceFragment'),
    effectiveFrom: text(input.effectiveFrom, 'effectiveFrom'),
    effectiveTo: typeof input.effectiveTo === 'string' && input.effectiveTo ? input.effectiveTo : null,
    appliesTo: text(input.appliesTo, 'appliesTo'),
    status: 'candidate',
    metric: text(input.metric, 'metric'),
    unit: text(input.unit, 'unit'),
    threshold: Number(input.threshold),
    boundary: input.boundary === 'exclusive' ? 'exclusive' : 'inclusive',
    approvedBy: null,
  };
  if (!Number.isInteger(rule.version) || rule.version < 1) throw new Error('version 须为正整数');
  if (!Number.isFinite(rule.threshold)) throw new Error('threshold 须为数字');
  data.rules.push(rule);
  saveKnowledge(data);
  return rule;
}

export function setRuleStatus(id: string, version: number, status: 'approved' | 'withdrawn'): KnowledgeRule {
  const data = loadKnowledge();
  const rule = data.rules.find((item) => item.id === id && item.version === version);
  if (!rule) throw new Error('没有这条规则');
  rule.status = status;
  rule.approvedBy = status === 'approved' ? '本人' : rule.approvedBy;
  saveKnowledge(data);
  return rule;
}

export function evaluateStored(input: EvaluateInput) {
  return evaluateKnowledge(loadKnowledge().rules, input);
}

export function recordCorrection(excerpt: string, persist: boolean): CorrectionRecord {
  const data = loadKnowledge();
  const record = { id: `c${data.corrections.length + 1}`, excerpt: text(excerpt, 'excerpt'), stored: persist };
  data.corrections.push(record);
  if (persist) {
    data.rules.push({
      id: `from-${record.id}`,
      version: 1,
      clause: record.excerpt,
      sourceFragment: record.excerpt,
      effectiveFrom: '1970-01-01',
      effectiveTo: null,
      appliesTo: '未指定',
      status: 'candidate',
      metric: '未指定',
      unit: '未指定',
      threshold: 0,
      boundary: 'inclusive',
      approvedBy: null,
    });
  }
  saveKnowledge(data);
  return record;
}

export function startInterview(topic: string, purpose: string): InterviewTask {
  const data = loadKnowledge();
  const task = { id: `i${data.interviews.length + 1}`, topic: text(topic, 'topic'), purpose: text(purpose, 'purpose'), status: 'open' as const, notes: [] };
  data.interviews.push(task);
  saveKnowledge(data);
  return task;
}

export function updateInterview(id: string, status: InterviewTask['status'], note?: string): InterviewTask {
  const data = loadKnowledge();
  const task = data.interviews.find((item) => item.id === id);
  if (!task) throw new Error('没有这项访谈');
  task.status = status;
  if (note?.trim()) task.notes.push(note.trim());
  saveKnowledge(data);
  return task;
}

export function checklistFromSop(sop: string) {
  return draftChecklist(text(sop, 'sop'));
}

export function knowledgeRouter(): express.Router {
  const router = express.Router();
  const fail = (res: express.Response, error: unknown) => {
    res.status(400).json({ error: error instanceof Error ? error.message : '知识库请求失败' });
  };
  router.get('/', (_req, res) => {
    res.json(loadKnowledge());
  });
  router.post('/rules', (req, res) => {
    try { res.json(addCandidate(req.body ?? {})); } catch (error) { fail(res, error); }
  });
  router.post('/rules/:id/:version/:action', (req, res) => {
    try {
      const action = req.params.action;
      if (action !== 'approve' && action !== 'withdraw') throw new Error('只支持确认或撤回');
      res.json(setRuleStatus(req.params.id, Number(req.params.version), action === 'approve' ? 'approved' : 'withdrawn'));
    } catch (error) { fail(res, error); }
  });
  router.post('/evaluate', (req, res) => {
    try {
      const body = req.body ?? {};
      res.json(evaluateStored({
        at: text(body.at, 'at'),
        mode: body.mode === 'event' ? 'event' : 'realtime',
        metric: text(body.metric, 'metric'),
        value: Number(body.value),
        unit: text(body.unit, 'unit'),
        appliesTo: text(body.appliesTo, 'appliesTo'),
        fieldData: body.fieldData === true,
      }));
    } catch (error) { fail(res, error); }
  });
  router.post('/corrections', (req, res) => {
    try { res.json(recordCorrection(String(req.body?.excerpt ?? ''), req.body?.persist === true)); } catch (error) { fail(res, error); }
  });
  router.post('/interviews', (req, res) => {
    try { res.json(startInterview(String(req.body?.topic ?? ''), String(req.body?.purpose ?? ''))); } catch (error) { fail(res, error); }
  });
  router.post('/interviews/:id', (req, res) => {
    try {
      const status = req.body?.status;
      if (status !== 'open' && status !== 'paused' && status !== 'confirmed' && status !== 'withdrawn') throw new Error('访谈状态无效');
      res.json(updateInterview(req.params.id, status, typeof req.body?.note === 'string' ? req.body.note : undefined));
    } catch (error) { fail(res, error); }
  });
  router.post('/checklist', (req, res) => {
    try { res.json(checklistFromSop(String(req.body?.sop ?? ''))); } catch (error) { fail(res, error); }
  });
  return router;
}
