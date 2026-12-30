import {validateContract} from '../src/shared/evaluation.ts';
import {planEvaluation, reviewSide,evidence} from './evaluation.ts';
import { watchRouter } from './watch.ts';
import express from 'express';
import multer from 'multer';
import path from 'path';
import { getStoredArtifact } from './artifacts.ts';
import {
  createManualDocumentContext,
  getDocumentDetail,
  ingestDocumentBuffer,
  missingDocumentIds,
  updateDocumentContent,
} from './docParser.ts';
import {
  createSampleWorkbook,
  executeReadOnlySql,
  getWorkbookSession,
  ingestWorkbookBuffer,
} from './excelToSql.ts';
import {
  getKeyStatuses,
  getProviderStatuses,
  isRuntimeKeyId,
  markKeyVerified,
  summarizeSessionTitle,
  updateRuntimeKeys,
  verifyRuntimeKey,
} from './gateway.ts';
import { resolveThinking } from './thinking.ts';
import { worldRouter } from './world/routes.ts';
import { gapsRouter } from './world/gapRoutes.ts';
import { desktopRouter } from './desktopRoutes.ts';
import { analysisRouter } from './analysisCatalog.ts';
import { fmeaRouter } from './fmeaCheck.ts';
import { candidatesRouter } from './knowledgeCandidates.ts';
import { metricChecksRouter } from './metricChecks.ts';
import { knowledgeRouter } from './knowledgeStore.ts';
import { sessionRouter } from './sessionStore.ts';
import { workflowRouter } from './workflowTemplates.ts';
import { readEnterpriseAssetScope } from '../src/shared/analysisCatalog.ts';
import { judgeAbPair, sanitizeJudgeExperiment } from './judge.ts';
import { sanitizeRunInfo } from '../src/shared/runmode.ts';
import { withSharedRun } from './sharedResults.ts';
import {
  confirmGlossaryEntry,
  createCustomer,
  deleteCustomer,
  deleteGlossaryEntry,
  lintGlossary,
  moveGlossaryEntry,
  readGlossaryStore,
  renameCustomer,
  updateGlossaryEntry,
  upsertGlossaryEntry,
} from './meeting/glossary.ts';
import { preprocessTranscript } from './meeting/preprocess.ts';
import { conversations, handleUserMessage, taskManager } from './exec/orchestrator.ts';
import { getPiRuntimeStatus } from './exec/piRunner.ts';
import { getRouteLog, getRouteStats, markRouteAdopted, ROUTE_LOG_LIMIT } from './exec/routelog.ts';
import { buildRouteReport, exportRouteReport, parseRouteReportFilters } from './exec/routeReport.ts';
import {
  compileDagWithLLM,
  dedupeCustomDags,
  deleteCustomDag,
  listAllDags,
  saveDagWithGovernance,
  toggleDagEnabled,
  updateExistingDag,
} from './dagEngine.ts';
import {
  decideSoulProposal,
  deleteMemoryEntry,
  deleteTasteRule,
  distillTasteFromCompareWithLLM,
  reviewTasteCandidate, getWritingStyleProfile, saveWritingStyleProfile, changeWritingStyle, WritingConflict,
  cognitionEndpoint,
  detectMemoryCandidatesWithLLM,
  saveMemoryCandidates,
  previewMemory,
  getCognitionSnapshot,
  resolveMemoryConflict,
  toggleOrUpdateTasteRule,
  updateMemoryStatusOrContent,
  updateSoulCharter,
  upsertMemoryEntry,
  upsertTasteRule,
} from './cognition.ts';
import { JsonFileError } from './jsonFile.ts';
import {
  getWorkspaceGovernancePrefs,
  updateWorkspaceGovernancePrefs,
} from './governance.ts';
import {
  compileSkillWithLLM,
  createAndTestSkillWithLLM,
  dedupeCustomSkills,
  deleteCustomSkill,
  importSkillFromSkillsSh,
  installCustomSkill,
  listAllSkills,
  listAllTools,
  resetToolOverride,
  SKILL_MARKETPLACE_TEMPLATES,
  toggleSkillEnabled,
  toggleToolEnabled,
  updateExistingSkill,
  updateExistingTool,
} from './skills.ts';
import { tokenBuckets } from '../src/shared/tokenUsage.ts';
import { SSE_HEARTBEAT_MS } from '../src/shared/taskRecovery.ts';
import {
  DEFAULT_GATEWAY_SETTINGS,
  normalizeRoutingStrategy,
  type ConflictPolicy,
  type MeetingLensPref,
  type DagNodeSpec,
  type GatewaySettings,
  type MemoryCategory,
  type MemoryScope,
  type MemoryStatus,
  type RuntimeKeyId,
  type SkillToolId,
  type StreamEvent,
  type TasteDimension,
} from '../src/shared/types.ts';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024 },
});

function decodeUploadedFilename(rawName: string): string {
  let fileName = rawName || 'file';
  try {
    const decoded = Buffer.from(rawName, 'latin1').toString('utf8');
    if (decoded && !decoded.includes('\uFFFD')) {
      fileName = decoded;
    }
  } catch {
    fileName = rawName;
  }
  return path.basename(fileName);
}

export function registerApiRoutes(app: express.Router): void {
  app.use('/api/world', worldRouter());
  app.use('/api/gaps', gapsRouter());
  app.use('/api/desktops', desktopRouter());
  app.use('/api/analyses', analysisRouter());
  app.use('/api/fmea', fmeaRouter());
  app.use('/api/knowledge/candidates', candidatesRouter());
  app.use('/api/knowledge/metric-checks', metricChecksRouter());
  app.use('/api/knowledge', knowledgeRouter());
  app.use('/api/sessions', sessionRouter());
  app.use('/api/watch', watchRouter());
  app.use('/api/workflows', workflowRouter());

  app.get('/api/gateway/providers', (_req, res) => {
    res.json({
      providers: getProviderStatuses(),
      keys: getKeyStatuses(),
      defaults: DEFAULT_GATEWAY_SETTINGS,
      piStatus: getPiRuntimeStatus(),
    });
  });

  // 思考强度能力查询：给定端点与档位，返回该模型支持的等级、默认等级与说明
  app.post('/api/gateway/thinking', (req, res) => {
    const endpoint = req.body?.endpoint;
    const tier = req.body?.tier === 'escalation' ? 'escalation' : 'lightweight';
    if (!endpoint || typeof endpoint.provider !== 'string' || typeof endpoint.modelId !== 'string') {
      res.status(400).json({ error: '请求缺少 endpoint.provider / endpoint.modelId。' });
      return;
    }
    const r = resolveThinking(endpoint, tier);
    res.json({
      known: r.known,
      supported: r.supported,
      defaultLevel: r.defaultLevel,
      applied: r.applied,
      clamped: r.clamped,
      willSend: r.willSend,
      note: r.note,
    });
  });

  app.post('/api/gateway/keys', async (req, res) => {
    try {
      const incoming = req.body?.keys;
      if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
        res.status(400).json({ error: '请求缺少 keys 配置对象。' });
        return;
      }
      const patch = incoming as Record<string, unknown>;
      const shouldVerify = req.body?.verify === true;
      const verifiedPairs: Array<[RuntimeKeyId, string]> = [];

      if (shouldVerify) {
        for (const [rawId, rawVal] of Object.entries(patch)) {
          if (!isRuntimeKeyId(rawId) || typeof rawVal !== 'string') continue;
          const cleaned = rawVal.trim();
          if (!cleaned) continue; // 清空密钥不做联网测试
          const check = await verifyRuntimeKey(rawId, cleaned);
          if (!check.ok) {
            res.status(400).json({
              ok: false,
              failedKeyId: rawId,
              error: check.message,
            });
            return;
          }
          verifiedPairs.push([rawId, cleaned]);
        }
      }

      updateRuntimeKeys(patch as Partial<Record<RuntimeKeyId, string>>);
      for (const [id, val] of verifiedPairs) {
        markKeyVerified(id, val);
      }

      res.json({
        ok: true,
        verified: verifiedPairs.map(([id]) => id),
        providers: getProviderStatuses(),
        keys: getKeyStatuses(),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '密钥保存失败';
      res.status(400).json({ error: message });
    }
  });

  // Excel upload -> SQLite
  app.post('/api/workbook/upload', upload.single('file'), async (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: '请先选择需要上传的 Excel (.xlsx) 文件。' });
        return;
      }
      const fileName = decodeUploadedFilename(req.file.originalname || 'workbook.xlsx');
      const summary = await ingestWorkbookBuffer(req.file.buffer, fileName);
      res.json(summary);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Excel 解析失败';
      res.status(400).json({ error: message });
    }
  });

  // General document upload (txt, md, docx, pptx, pdf, csv, json, html) -> parsed text context
  app.post('/api/document/upload', upload.single('file'), async (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: '请先选择要上传的文档文件。' });
        return;
      }
      const fileName = decodeUploadedFilename(req.file.originalname || 'document.txt');
      const summary = await ingestDocumentBuffer(req.file.buffer, fileName);
      res.json(summary);
    } catch (err) {
      const message = err instanceof Error ? err.message : '文档解析失败';
      res.status(400).json({ error: message });
    }
  });

  // 附件是否仍可用：界面据此标红失效附件，并在发送前拦下
  app.post('/api/document/status', (req, res) => {
    const ids = Array.isArray(req.body?.docIds) ? req.body.docIds.map(String).slice(0, 200) : [];
    const workbookId = typeof req.body?.workbookId === 'string' ? req.body.workbookId : '';
    res.json({ missing: [...missingDocumentIds(ids), ...(workbookId && !getWorkbookSession(workbookId) ? [workbookId] : [])] });
  });

  // Document inspection, inline editing, and manual snippet creation for Context Editor
  app.get('/api/document/:id', (req, res) => {
    const detail = getDocumentDetail(String(req.params.id || ''));
    if (!detail) {
      res.status(404).json({ error: '文档上下文已过期或不存在。' });
      return;
    }
    res.json(detail);
  });

  app.put('/api/document/:id', (req, res) => {
    const docId = String(req.params.id || '');
    const nextText = typeof req.body?.fullText === 'string' ? req.body.fullText : '';
    const nextFileName =
      typeof req.body?.fileName === 'string' ? req.body.fileName : undefined;
    if (!nextText.trim()) {
      res.status(400).json({ error: '文档正文不能为空。' });
      return;
    }
    const updated = updateDocumentContent(docId, nextText, nextFileName);
    if (!updated) {
      res.status(404).json({ error: '未找到指定文档上下文。' });
      return;
    }
    res.json(updated);
  });

  app.post('/api/document/manual', (req, res) => {
    try {
      const title = String(req.body?.title || '自定义上下文片段');
      const content = String(req.body?.content || '');
      const summary = createManualDocumentContext(title, content);
      res.json(summary);
    } catch (err) {
      const message = err instanceof Error ? err.message : '创建文本上下文失败';
      res.status(400).json({ error: message });
    }
  });

  // Raw octet-stream upload fallback (resilient against multipart proxy/browser quirks)
  app.post(
    '/api/upload/raw',
    express.raw({ type: '*/*', limit: '30mb' }),
    async (req, res) => {
      try {
        const rawHeader = String(req.headers['x-file-name'] || 'document.txt');
        let fileName = rawHeader;
        try {
          fileName = path.basename(decodeURIComponent(rawHeader));
        } catch {
          fileName = path.basename(rawHeader);
        }
        const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from([]);
        if (buf.length === 0) {
          res.status(400).json({ error: '上传文件内容为空，请重新选择文件。' });
          return;
        }
        const lower = fileName.toLowerCase();
        if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
          const summary = await ingestWorkbookBuffer(buf, fileName);
          res.json({ kind: 'excel', payload: summary });
        } else {
          const summary = await ingestDocumentBuffer(buf, fileName);
          res.json({ kind: 'document', payload: summary });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : '文件解析失败';
        res.status(400).json({ error: message });
      }
    }
  );

  app.post('/api/workbook/sample', async (req, res) => {
    try {
      const sampleKey = req.body?.sampleKey === 'saas' ? 'saas' : 'ecommerce';
      const summary = await createSampleWorkbook(sampleKey);
      res.json(summary);
    } catch (err) {
      const message = err instanceof Error ? err.message : '示例工作簿生成失败';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/sql/query', async (req, res) => {
    const workbookId = String(req.body?.workbookId || '');
    const sql = String(req.body?.sql || '');
    if (!workbookId || !sql) {
      res.status(400).json({ ok: false, error: '缺少 workbookId 或 sql 参数。' });
      return;
    }
    const result = await executeReadOnlySql(workbookId, sql);
    res.json(result);
  });

  // Skills management & autonomous installation
  app.get('/api/skills', (_req, res) => {
    res.json({
      skills: listAllSkills(),
      templates: SKILL_MARKETPLACE_TEMPLATES,
    });
  });

  app.post('/api/skills/install', async (req, res) => {
    try {
      const { templateId, naturalPrompt, name, description, triggers, instructions, tools, settings } =
        req.body || {};

      if (templateId) {
        const tpl = SKILL_MARKETPLACE_TEMPLATES.find((t) => t.id === templateId);
        if (!tpl) {
          res.status(404).json({ error: '未找到对应的技能模板。' });
          return;
        }
        const installed = installCustomSkill({
          id: tpl.id,
          name: tpl.name,
          description: tpl.description,
          workflow: tpl.workflow,
          triggers: tpl.triggers,
          instructions: tpl.instructions,
          tools: tpl.tools,
          sourceLabel: '模板库安装',
        });
        res.json({ skill: installed });
        return;
      }

      if (typeof naturalPrompt === 'string' && naturalPrompt.trim()) {
        const endpoint = settings?.lightweight || DEFAULT_GATEWAY_SETTINGS.lightweight;
        const installed = await compileSkillWithLLM({
          sourceText: naturalPrompt.trim(),
          sourceLabel: '智能编译安装',
          endpoint,
        });
        res.json({ skill: installed });
        return;
      }

      if (!name || !instructions) {
        res.status(400).json({ error: '请填写技能名称与执行指令，或输入自然语言描述自动安装。' });
        return;
      }

      const installed = installCustomSkill({
        name: String(name),
        description: String(description || name),
        triggers: Array.isArray(triggers) ? triggers.map(String) : [],
        instructions: String(instructions),
        tools: Array.isArray(tools) ? (tools.map(String) as SkillToolId[]) : ['create_artifact'],
        sourceLabel: '手动安装',
      });
      res.json({ skill: installed });
    } catch (err) {
      const message = err instanceof Error ? err.message : '技能安装失败';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/skills/import-sh', async (req, res) => {
    try {
      const queryOrUrl = String(req.body?.queryOrUrl || '').trim();
      const settings = req.body?.settings;
      if (!queryOrUrl) {
        res.status(400).json({ error: '请输入 skills.sh 技能名称或链接。' });
        return;
      }
      const endpoint = settings?.lightweight || DEFAULT_GATEWAY_SETTINGS.lightweight;
      const result = await importSkillFromSkillsSh({ queryOrUrl, endpoint });
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'skills.sh 导入失败';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/skills/create-and-test', async (req, res) => {
    try {
      const goalPrompt = String(req.body?.goalPrompt || '').trim();
      const testPrompt =
        typeof req.body?.testPrompt === 'string' ? req.body.testPrompt.trim() : undefined;
      const settings = req.body?.settings;
      if (!goalPrompt) {
        res.status(400).json({ error: '请描述需要创建的技能目标与能力要求。' });
        return;
      }
      const endpoint =
        settings?.escalation || settings?.lightweight || DEFAULT_GATEWAY_SETTINGS.escalation;
      const result = await createAndTestSkillWithLLM({
        goalPrompt,
        testPrompt,
        endpoint,
      });
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : '创建并测试技能失败';
      res.status(400).json({ error: message });
    }
  });

  app.put('/api/skills/:id', (req, res) => {
    const skillId = String(req.params.id || '');
    const { name, description, triggers, instructions, tools, enabled } = req.body || {};
    const updated = updateExistingSkill(skillId, {
      name: typeof name === 'string' ? name : undefined,
      description: typeof description === 'string' ? description : undefined,
      triggers: Array.isArray(triggers) ? triggers.map(String) : undefined,
      instructions: typeof instructions === 'string' ? instructions : undefined,
      tools: Array.isArray(tools) ? (tools.map(String) as SkillToolId[]) : undefined,
      enabled: typeof enabled === 'boolean' ? enabled : undefined,
    });
    if (!updated) {
      res.status(404).json({ error: '未找到指定技能。' });
      return;
    }
    res.json({ skill: updated });
  });

  app.patch('/api/skills/:id', (req, res) => {
    const skillId = String(req.params.id || '');
    const enabled = Boolean(req.body?.enabled);
    const updated = toggleSkillEnabled(skillId, enabled);
    if (!updated) {
      res.status(404).json({ error: '未找到指定技能。' });
      return;
    }
    res.json({ skill: updated });
  });

  app.delete('/api/skills/:id', (req, res) => {
    const skillId = String(req.params.id || '');
    const deleted = deleteCustomSkill(skillId);
    if (!deleted) {
      res.status(404).json({ error: '内置技能不可删除或未找到该技能。' });
      return;
    }
    res.json({ ok: true });
  });

  // Workspace Governance Policy (Anti-duplication / Conflict resolution)
  app.get('/api/workspace/prefs', (_req, res) => {
    res.json({ prefs: getWorkspaceGovernancePrefs() });
  });

  app.put('/api/workspace/prefs', (req, res) => {
    const policy = req.body?.conflictPolicy as ConflictPolicy | undefined;
    if (policy && !['replace', 'block', 'create_copy'].includes(policy)) {
      res.status(400).json({ error: '无效的冲突策略类型。' });
      return;
    }
    const lens = req.body?.meetingLens as MeetingLensPref | undefined;
    if (lens && !['presales', 'arch', 'both'].includes(lens)) {
      res.status(400).json({ error: '无效的会议纪要视角，可选 presales / arch / both。' });
      return;
    }
    const prefs = updateWorkspaceGovernancePrefs({ conflictPolicy: policy, meetingLens: lens });
    res.json({ prefs });
  });

  app.post('/api/skills/dedupe', (_req, res) => {
    const result = dedupeCustomSkills();
    res.json({ ...result, skills: listAllSkills() });
  });

  // Tools Center endpoints (toggle + customizable metadata + reset)
  app.get('/api/tools', (_req, res) => {
    res.json({ tools: listAllTools() });
  });

  app.patch('/api/tools/:id', (req, res) => {
    const toolId = String(req.params.id || '') as SkillToolId;
    const enabled = Boolean(req.body?.enabled);
    const updated = toggleToolEnabled(toolId, enabled);
    if (!updated) {
      res.status(404).json({ error: '未找到指定工具。' });
      return;
    }
    res.json({ tool: updated });
  });

  app.put('/api/tools/:id', (req, res) => {
    const toolId = String(req.params.id || '') as SkillToolId;
    const { name, description, parametersSummary, testPromptHint, enabled } = req.body || {};
    const updated = updateExistingTool(toolId, {
      name: typeof name === 'string' ? name : undefined,
      description: typeof description === 'string' ? description : undefined,
      parametersSummary:
        typeof parametersSummary === 'string' ? parametersSummary : undefined,
      testPromptHint: typeof testPromptHint === 'string' ? testPromptHint : undefined,
      enabled: typeof enabled === 'boolean' ? enabled : undefined,
    });
    if (!updated) {
      res.status(404).json({ error: '未找到指定工具。' });
      return;
    }
    res.json({ tool: updated });
  });

  app.delete('/api/tools/:id', (req, res) => {
    const toolId = String(req.params.id || '') as SkillToolId;
    const reset = resetToolOverride(toolId);
    if (!reset) {
      res.status(404).json({ error: '未找到指定工具。' });
      return;
    }
    res.json({ tool: reset });
  });

  // DAG State-Machine Workflows CRUD + LLM Compile + Dedupe
  app.get('/api/dags', (_req, res) => {
    res.json({ dags: listAllDags() });
  });

  app.post('/api/dags', async (req, res) => {
    try {
      const { naturalPrompt, name, description, triggers, defaultWordBudget, nodes, settings } =
        req.body || {};
      if (typeof naturalPrompt === 'string' && naturalPrompt.trim()) {
        const endpoint = settings?.lightweight || DEFAULT_GATEWAY_SETTINGS.lightweight;
        const compiled = await compileDagWithLLM({
          sourceText: naturalPrompt.trim(),
          sourceLabel: '智能编译 DAG',
          endpoint,
        });
        res.json(compiled);
        return;
      }

      if (!name || !Array.isArray(nodes) || nodes.length === 0) {
        res.status(400).json({ error: '请填写 DAG 名称与节点定义，或输入自然语言描述自动编译。' });
        return;
      }
      const saved = saveDagWithGovernance({
        name: String(name),
        description: String(description || name),
        triggers: Array.isArray(triggers) ? triggers.map(String) : [],
        defaultWordBudget:
          defaultWordBudget &&
          Number.isFinite(Number(defaultWordBudget.min)) &&
          Number.isFinite(Number(defaultWordBudget.max))
            ? { min: Number(defaultWordBudget.min), max: Number(defaultWordBudget.max) }
            : undefined,
        params: Array.isArray(req.body?.params) ? req.body.params : undefined,
        nodes: nodes as DagNodeSpec[],
      });
      res.json(saved);
    } catch (err) {
      const message = err instanceof Error ? err.message : '创建 DAG 失败';
      res.status(400).json({ error: message });
    }
  });

  app.put('/api/dags/:id', (req, res) => {
    const dagId = String(req.params.id || '');
    const { name, description, triggers, defaultWordBudget, nodes, enabled } = req.body || {};
    let updated: ReturnType<typeof updateExistingDag>;
    try {
      updated = updateExistingDag(dagId, {
        name: typeof name === 'string' ? name : undefined,
        description: typeof description === 'string' ? description : undefined,
        triggers: Array.isArray(triggers) ? triggers.map(String) : undefined,
        defaultWordBudget:
          defaultWordBudget === null
            ? null
            : defaultWordBudget &&
                Number.isFinite(Number(defaultWordBudget.min)) &&
                Number.isFinite(Number(defaultWordBudget.max))
              ? { min: Number(defaultWordBudget.min), max: Number(defaultWordBudget.max) }
              : undefined,
        nodes: Array.isArray(nodes) ? (nodes as DagNodeSpec[]) : undefined,
        enabled: typeof enabled === 'boolean' ? enabled : undefined,
      });
    } catch (err) {
      // script / map 节点配置不合法时（未注册脚本、mapOver 指错等）给出可读错误，而不是 500
      res.status(400).json({ error: err instanceof Error ? err.message : '更新 DAG 失败' });
      return;
    }
    if (!updated) {
      res.status(404).json({ error: '未找到指定 DAG 工作流。' });
      return;
    }
    res.json({ dag: updated });
  });

  app.patch('/api/dags/:id', (req, res) => {
    const dagId = String(req.params.id || '');
    const enabled = Boolean(req.body?.enabled);
    const updated = toggleDagEnabled(dagId, enabled);
    if (!updated) {
      res.status(404).json({ error: '未找到指定 DAG 工作流。' });
      return;
    }
    res.json({ dag: updated });
  });

  app.delete('/api/dags/:id', (req, res) => {
    const dagId = String(req.params.id || '');
    const deleted = deleteCustomDag(dagId);
    if (!deleted) {
      res.status(404).json({ error: '内置默认 DAG 不可删除或未找到该工作流。' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/dags/dedupe', (_req, res) => {
    const result = dedupeCustomDags();
    res.json({ ...result, dags: listAllDags() });
  });

  // Cognitive Architecture: Memory, Soul Charter & Taste Rules
  app.get('/api/cognition', (_req, res) => {
    res.json(getCognitionSnapshot());
  });

  app.post('/api/cognition/memories', (req, res) => {
    try {
      const { key, content, category, scope } = req.body || {};
      const book = scope === 'workbook' && typeof req.body.workbookId === 'string' ? getWorkbookSession(req.body.workbookId) : undefined;
      if (!key || !content) {
        res.status(400).json({ error: '请填写记忆主题与具体内容。' });
        return;
      }
      const saved = upsertMemoryEntry({
        key: String(key),
        content: String(content),
        category: category as MemoryCategory | undefined,
        scope: scope as MemoryScope | undefined,
        scopeRef: book?.fileName, workbookId: book?.workbookId,
        source: 'manual',
      });
      res.json({ ...saved, snapshot: getCognitionSnapshot() });
    } catch (err) {
      const message = err instanceof Error ? err.message : '记忆保存失败';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/cognition/memories/detect', async (req, res) => {
    try {
      const userPrompt = String(req.body?.userPrompt || '').trim();
      const assistantReply = String(req.body?.assistantReply || '').trim();
      const book = typeof req.body?.workbookId === 'string' ? getWorkbookSession(req.body.workbookId) : undefined;
      const endpoint = cognitionEndpoint(req.body?.settings?.lightweight);
      if (!userPrompt || !assistantReply) {
        res.status(400).json({ error: '缺少对话内容，无法识别记忆。' });
        return;
      }
      res.json(
        await detectMemoryCandidatesWithLLM({ userPrompt, assistantReply, workbookName: book?.fileName, workbookId: book?.workbookId, endpoint })
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : '记忆识别失败';
      res.status(400).json({ error: message });
    }
  });

  // 预览和确认沿用提炼时的附件，不从当前文件名反推旧候选的归属。
  function checkCandidateWorkbook(input: unknown) {
    const candidate = Array.isArray(input) && input.length === 1 ? input[0] : undefined;
    if (candidate?.scope !== 'workbook') return;
    const book = typeof candidate.workbookId === 'string' && getWorkbookSession(candidate.workbookId);
    if (!book || book.fileName !== candidate.scopeRef) throw new Error('原工作簿不可用或已变化，请重新提炼。');
  }

  app.post('/api/cognition/memories/preview', async (req, res) => {
    try {
      checkCandidateWorkbook(req.body?.candidates);
      res.json(await previewMemory(req.body?.candidates, req.body?.merge === true,
        cognitionEndpoint(req.body?.settings?.lightweight)));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '预览失败' });
    }
  });

  app.post('/api/cognition/memories/commit', (req, res) => {
    try {
      if (req.body?.confirmed !== true || !req.body.decision) throw new Error('请先确认保存。');
      checkCandidateWorkbook(req.body.candidates);
      const results = saveMemoryCandidates(req.body.candidates, req.body.decision);
      res.json({ results, snapshot: getCognitionSnapshot() });
    } catch (err) {
      const message = err instanceof Error ? err.message : '记忆保存失败';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/cognition/memories/:id/resolve', (req, res) => {
    try {
      const snapshot = resolveMemoryConflict(String(req.params.id || ''));
      res.json({ ok: true, snapshot });
    } catch (err) {
      const message = err instanceof Error ? err.message : '冲突裁决失败';
      res.status(400).json({ error: message });
    }
  });

  app.patch('/api/cognition/memories/:id', (req, res) => {
    const updated = updateMemoryStatusOrContent(String(req.params.id || ''), {
      key: typeof req.body?.key === 'string' ? req.body.key : undefined,
      content: typeof req.body?.content === 'string' ? req.body.content : undefined,
      category: req.body?.category as MemoryCategory | undefined,
      status: req.body?.status as MemoryStatus | undefined,
    });
    if (!updated) {
      res.status(404).json({ error: '未找到指定记忆条目。' });
      return;
    }
    res.json({ entry: updated, snapshot: getCognitionSnapshot() });
  });

  app.delete('/api/cognition/memories/:id', (req, res) => {
    const ok = deleteMemoryEntry(String(req.params.id || ''));
    if (!ok) {
      res.status(404).json({ error: '未找到指定记忆条目。' });
      return;
    }
    res.json({ ok: true, snapshot: getCognitionSnapshot() });
  });

  app.put('/api/cognition/soul', (req, res) => {
    const soul = updateSoulCharter({
      identity: typeof req.body?.identity === 'string' ? req.body.identity : undefined,
      principles: Array.isArray(req.body?.principles)
        ? req.body.principles.map(String)
        : undefined,
      boundaries: Array.isArray(req.body?.boundaries)
        ? req.body.boundaries.map(String)
        : undefined,
    });
    res.json({ soul, snapshot: getCognitionSnapshot() });
  });

  app.post('/api/cognition/soul/proposals/:id/decide', (req, res) => {
    try {
      const decision = req.body?.decision === 'approved' ? 'approved' : 'rejected';
      const snapshot = decideSoulProposal(String(req.params.id || ''), decision);
      res.json({ ok: true, snapshot });
    } catch (err) {
      const message = err instanceof Error ? err.message : '提案审批失败';
      res.status(400).json({ error: message });
    }
  });

  app.get('/api/cognition/writing-style', (_req, res) => {
    res.json({ profile: getWritingStyleProfile() });
  });

  app.post('/api/cognition/writing-style', (req, res) => {
    try {
      const { action, expectedRevision, input, maxAnchors } = req.body ?? {};
      if (action === 'save') saveWritingStyleProfile(input, expectedRevision, maxAnchors);
      else if (action === 'delete') changeWritingStyle(expectedRevision, null);
      else if (action === 'enable' || action === 'disable') changeWritingStyle(expectedRevision, action === 'enable');
      else throw new Error('未知的写作偏好操作。');
      res.json({ snapshot: getCognitionSnapshot() });
    } catch (err) {
      res.status(err instanceof WritingConflict ? 409 : 400).json({ error: err instanceof Error ? err.message : '偏好未保存' });
    }
  });

  app.post('/api/cognition/taste', (req, res) => {
    try {
      const dimension = String(req.body?.dimension || 'writing') as TasteDimension;
      const rule = String(req.body?.rule || '').trim();
      const antiPatterns = Array.isArray(req.body?.antiPatterns)
        ? req.body.antiPatterns.map(String)
        : [];
      const saved = upsertTasteRule({
        dimension: ['writing', 'charts', 'html_ui', 'slides'].includes(dimension)
          ? dimension
          : 'writing',
        rule,
        antiPatterns,
        source: 'manual',
      });
      res.json({ rule: saved, snapshot: getCognitionSnapshot() });
    } catch (err) {
      const message = err instanceof Error ? err.message : '品味规范保存失败';
      res.status(400).json({ error: message });
    }
  });

  app.patch('/api/cognition/taste/:id', (req, res) => {
    const updated = toggleOrUpdateTasteRule(String(req.params.id || ''), {
      enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined,
      rule: typeof req.body?.rule === 'string' ? req.body.rule : undefined,
      dimension: req.body?.dimension as TasteDimension | undefined,
      antiPatterns: Array.isArray(req.body?.antiPatterns)
        ? req.body.antiPatterns.map(String)
        : undefined,
    });
    if (!updated) {
      res.status(404).json({ error: '未找到指定品味规则。' });
      return;
    }
    res.json({ rule: updated, snapshot: getCognitionSnapshot() });
  });

  app.delete('/api/cognition/taste/:id', (req, res) => {
    const ok = deleteTasteRule(String(req.params.id || ''));
    if (!ok) {
      res.status(404).json({ error: '内置基础品味规范不可删除或条目不存在。' });
      return;
    }
    res.json({ ok: true, snapshot: getCognitionSnapshot() });
  });

  app.post('/api/cognition/taste/candidates/:id/decide', (req, res) => {
    try {
      reviewTasteCandidate(req.params.id, req.body?.decision, req.body?.include, req.body?.exclude);
      res.json({ snapshot: getCognitionSnapshot() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '复核失败' });
    }
  });

  app.post('/api/cognition/taste/from-compare', async (req, res) => {
    try {
      const winner = req.body?.winner === 'b' ? 'b' : 'a';
      const userPrompt = String(req.body?.userPrompt || '').trim();
      const winnerExcerpt = String(req.body?.winnerExcerpt || '').trim();
      const loserExcerpt = String(req.body?.loserExcerpt || '').trim();
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
      const winnerModel =
        typeof req.body?.winnerModel === 'string' ? req.body.winnerModel : undefined;
      const loserModel =
        typeof req.body?.loserModel === 'string' ? req.body.loserModel : undefined;
      const endpoint = req.body?.settings?.lightweight || DEFAULT_GATEWAY_SETTINGS.lightweight;
      if (!['a', 'b'].includes(req.body?.winner) || !userPrompt || !winnerExcerpt || !loserExcerpt) {
        res.status(400).json({ error: '缺少对比内容，无法提炼品味规范。' });
        return;
      }
      const out = await distillTasteFromCompareWithLLM({
        winner,
        winnerModel,
        loserModel,
        userPrompt,
        winnerExcerpt,
        loserExcerpt,
        reason,
        endpoint,
      });
      res.json({ ...out, snapshot: getCognitionSnapshot() });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'A/B 品味提炼失败';
      res.status(400).json({ error: message });
    }
  });

  // 没有自带 try 的认知路由在数据文件读不出来或保存失败时落到这里，返回固定提示而不是默认错误页
  app.use('/api/cognition', (err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!(err instanceof JsonFileError)) {
      next(err);
      return;
    }
    res.status(409).json({ error: err.message });
  });

  // 会议纪要 M0：转写预处理（解析发言 → 切片 → 按已确认词典标注），不调用模型
  app.post('/api/meeting/preprocess', (req, res) => {
    try {
      const docId = String(req.body?.docId || '');
      const doc = docId ? getDocumentDetail(docId) : null;
      if (!doc) {
        res.status(404).json({ error: '文档上下文已过期或不存在，请重新上传转写文件。' });
        return;
      }
      const { manifest, chunks } = preprocessTranscript({
        text: doc.fullText,
        docId: doc.docId,
        fileName: doc.fileName,
        customerId: typeof req.body?.customerId === 'string' && req.body.customerId ? req.body.customerId : undefined,
        maxChunkChars: Number(req.body?.maxChunkChars) || undefined,
        overlapChars: req.body?.overlapChars === undefined ? undefined : Number(req.body.overlapChars),
      });
      // 默认只回清单；includeText=true 时附上各片文本（供调试与后续节点使用）
      res.json(req.body?.includeText === true ? { manifest, chunks } : { manifest });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '转写预处理失败' });
    }
  });

  // 会议词典：增删改、确认、迁移、客户词表
  app.post('/api/meeting/glossary/entries', (req, res) => {
    try {
      const b = req.body || {};
      const entry = upsertGlossaryEntry({
        customerId: typeof b.customerId === 'string' && b.customerId ? b.customerId : undefined,
        customerName: typeof b.customerName === 'string' ? b.customerName : undefined,
        term: String(b.term || ''),
        aliases: Array.isArray(b.aliases) ? b.aliases.map(String) : [],
        kind: b.kind,
        status: b.status === 'pending' ? 'pending' : 'confirmed',
        note: typeof b.note === 'string' ? b.note : undefined,
        source: b.source && typeof b.source === 'object' ? b.source : undefined,
      });
      res.json({ entry });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '词典写入失败' });
    }
  });

  // —— 词典管理（M2）：所有校验失败都以 400 + 可读中文错误返回，界面原样展示 ——
  const glossaryKinds = ['system', 'department', 'line', 'term', 'asr_homophone', 'other'];
  const glossaryPatch = (b: any) => {
    if (b?.kind !== undefined && !glossaryKinds.includes(b.kind)) throw new Error('无效的词条类别。');
    return {
      term: typeof b?.term === 'string' ? b.term : undefined,
      aliases: Array.isArray(b?.aliases) ? b.aliases.map(String) : undefined,
      kind: b?.kind,
      note: typeof b?.note === 'string' ? b.note : undefined,
    };
  };
  const glossaryRoute = (fn: (req: express.Request) => unknown) =>
    (req: express.Request, res: express.Response) => {
      try {
        res.json(fn(req));
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : '词典操作失败' });
      }
    };

  // 列出全部词条（含待确认区；warnings 为每个条目的提示/冲突说明）。文件损坏时报错，不显示成空词典
  app.get('/api/meeting/glossary', glossaryRoute(() => {
    const glossary = readGlossaryStore();
    return { glossary, warnings: lintGlossary(glossary) };
  }));
  app.patch('/api/meeting/glossary/entries/:id', glossaryRoute((req) => ({ entry: updateGlossaryEntry(String(req.params.id), glossaryPatch(req.body)) })));
  app.delete('/api/meeting/glossary/entries/:id', glossaryRoute((req) => { deleteGlossaryEntry(String(req.params.id)); return { ok: true }; }));
  // 待确认 → 已确认：唯一的晋升入口；疑似 ASR 谐音必须在 body.term 里给出标准写法
  app.post('/api/meeting/glossary/entries/:id/confirm', glossaryRoute((req) => ({ entry: confirmGlossaryEntry(String(req.params.id), glossaryPatch(req.body)) })));
  // 迁移到另一个词表：body.customerId 为空表示全局
  app.post('/api/meeting/glossary/entries/:id/move', glossaryRoute((req) => ({
    entry: moveGlossaryEntry(String(req.params.id), typeof req.body?.customerId === 'string' && req.body.customerId ? req.body.customerId : null),
  })));
  app.post('/api/meeting/glossary/customers', glossaryRoute((req) => ({ customer: createCustomer(String(req.body?.name || '')) })));
  app.patch('/api/meeting/glossary/customers/:id', glossaryRoute((req) => ({ customer: renameCustomer(String(req.params.id), String(req.body?.name || '')) })));
  app.delete('/api/meeting/glossary/customers/:id', glossaryRoute((req) => deleteCustomer(String(req.params.id), req.query.force === 'true')));

  // A/B 评审模型：对两侧输出与过程日志做核实、打分，返回结构化报告（不写入任何偏好/规则）
  app.post('/api/ab/plan', async (req,res)=>{
    const ac=new AbortController();
    res.on('close',()=>{if(!res.writableEnded)ac.abort()});
    try{res.json(await planEvaluation(req.body,ac.signal))}
    catch{if(!ac.signal.aborted)res.status(400).json({error:'评测规划参数无效'})}
  });
  app.post('/api/ab/judge', async (req, res) => {
    // 客户端断开（关闭页面/点取消）时中止评审请求，避免白白消耗 Token
    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });
    try {
      const endpoint = req.body?.endpoint;
      const userPrompt = String(req.body?.userPrompt || '').trim();
      const userPromptB = req.body?.userPromptB ? String(req.body.userPromptB).trim() : undefined;
      // 评审口径：显式传入优先（实验卡在评审步骤里选择），缺省按质量口径
      const mode = ['quality', 'perspective'].includes(req.body?.mode) ? req.body.mode : undefined;
      // 结构化实验定义：只接受已知变量，字段一律规整成字符串/布尔，防止畸形输入进入提示词
      const experiment = sanitizeJudgeExperiment(req.body?.experiment);
      // 运行方式（同时/串行、先后顺序、工具结果是否共用）：只在评审报告里披露，不进评审提示词，避免顺序影响评审
      const run = sanitizeRunInfo(req.body?.run);
      if (!experiment) {
        res.status(400).json({ error: '缺少有效的实验定义（对照变量），无法评审。' });
        return;
      }
      if (mode === 'perspective' && experiment.variable !== 'prompt') {
        res.status(400).json({ error: '视角口径只适用于提示词对比。' });
        return;
      }
      const sideA = req.body?.sideA;
      const sideB = req.body?.sideB;
      if (!endpoint?.provider || !endpoint?.modelId) {
        res.status(400).json({ error: '请先选择评审模型。' });
        return;
      }
      if (!userPrompt || !sideA || !sideB) {
        res.status(400).json({ error: '缺少对比内容，无法评审。' });
        return;
      }
      const contract=req.body.contract===undefined?undefined:validateContract(req.body.contract);
      if(contract && (mode==='perspective'||req.body.confirmed!==true))throw Error('质量评测需要确认有效的评分方案');
      const materials=evidence(req.body.docIds??[]);
      if(req.body.sourceKey && req.body.sourceKey!==materials.key)throw Error('附件内容已变化，请重新制定方案');
      const report = await judgeAbPair({
        contract,source:materials.source,
        endpoint,
        userPrompt,
        userPromptB,
        mode,
        experiment,
        run,
        sideA:await reviewSide(sideA,contract?userPrompt:undefined),
        sideB:await reviewSide(sideB,contract?(userPromptB??userPrompt):undefined),
        hasLoadedContext: Boolean(req.body?.hasLoadedContext),
        // 换位复评默认开启；前端显式传 false 才关闭
        swapCheck: req.body?.swapCheck !== false,
        signal: ac.signal,
      });
      res.json({ report });
    } catch (err) {
      if (ac.signal.aborted) return;
      const message = err instanceof Error ? err.message : 'A/B 评审失败';
      res.status(400).json({ error: message });
    }
  });

  // Download generated artifacts (.md, .html, .svg, .docx, .pptx, .xlsx)
  app.get('/api/artifacts/:id/download', (req, res) => {
    const artifactId = String(req.params.id || '');
    const stored = getStoredArtifact(artifactId);
    if (/^[a-f0-9-]{36}$/i.test(artifactId)) res.locals.traceArtifactId = artifactId;
    res.locals.originTraceId = stored?.meta.traceId;
    if (!stored) {
      res.status(404).json({ error: '文件已过期或不存在。' });
      return;
    }
    const encodedName = encodeURIComponent(stored.meta.fileName);
    res.setHeader('Content-Type', stored.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="download"; filename*=UTF-8''${encodedName}`
    );
    res.send(stored.buffer);
  });

  // Small-model automatic session title summarizer after first turn
  app.post('/api/session/summarize-title', async (req, res) => {
    const userPrompt = String(req.body?.userPrompt || '').trim();
    const assistantReply = String(req.body?.assistantReply || '').trim();
    const endpoint = req.body?.settings?.lightweight || DEFAULT_GATEWAY_SETTINGS.lightweight;
    if (!userPrompt) {
      res.status(400).json({ error: '缺少首轮提问内容。' });
      return;
    }
    const result = await summarizeSessionTitle({
      endpoint,
      userPrompt,
      assistantReply,
    });
    res.json(result);
  });

  // ───────────── Direct-first：任务 / 会话状态 / 路由日志 ─────────────
  app.get('/api/tasks', (req, res) => {
    const conversationId = req.query.conversationId ? String(req.query.conversationId) : undefined;
    const activeOnly = req.query.active === '1';
    const tasks = taskManager.list({ conversationId, activeOnly });
    // 任务记录读不出来或存不下时带上原因，免得把“历史丢了”误认为“没有任务”
    res.json({ tasks, ...(taskManager.storageError ? { storageError: taskManager.storageError } : {}) });
  });

  app.get('/api/tasks/:id', (req, res) => {
    const task = taskManager.get(req.params.id);
    if (!task) {
      res.status(404).json({ error: taskManager.storageError ?? '任务不存在' });
      return;
    }
    res.json({ task });
  });

  // 订阅任务事件：先回放 after 之后的历史，再接收实时事件；断线可用 after=<最后 seq> 重连
  app.get('/api/tasks/:id/stream', async (req, res) => {
    const task = taskManager.get(req.params.id);
    if (!task) {
      res.status(404).json({ error: taskManager.storageError ?? '任务不存在' });
      return;
    }
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    const after = Number(req.query.after) || Number(req.headers['last-event-id']) || 0;
    const clientAbort = new AbortController();
    res.on('close', () => clientAbort.abort());
    // 心跳：长任务在两次事件之间可能很久没有输出；定期写一行注释帧，客户端才能分辨
    // “任务还在跑只是暂时没有新事件”和“连接已经断了”（半开连接两端都不会报错）
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, SSE_HEARTBEAT_MS);
    try {
      await taskManager.follow(task.taskId, {
        afterSeq: after,
        signal: clientAbort.signal,
        emit: ({ seq, event }) => res.write(`id: ${seq}\ndata: ${JSON.stringify(event)}\n\n`),
      });
    } finally {
      clearInterval(heartbeat);
    }
    res.end();
  });

  app.post('/api/tasks/:id/cancel', (req, res) => {
    try {
      res.json({ task: taskManager.cancel(req.params.id) });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : '取消失败' });
    }
  });

  app.post('/api/tasks/:id/retry', (req, res) => {
    try {
      res.json({ task: taskManager.retry(req.params.id, { rework: req.body?.rework, redraw: req.body?.redraw }) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '重试失败' });
    }
  });

  app.post('/api/tasks/:id/approval', (req, res) => {
    try {
      res.json({ task: taskManager.decideApproval(req.params.id, req.body?.approved === true) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '审批失败' });
    }
  });

  app.get('/api/conversations/:id', (req, res) => {
    res.json({ conversation: conversations.get(req.params.id) });
  });

  app.get('/api/routing/stats', (_req, res) => {
    res.json(getRouteStats());
  });

  app.get('/api/routing/log', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ entries: getRouteLog(Math.min(500, Number(req.query.limit) || 100), typeof req.query.traceId === 'string' ? req.query.traceId : undefined) });
  });

  app.get('/api/routing/report', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const filter = parseRouteReportFilters(req.query);
    if (!filter) return void res.status(400).json({ error: '路由报表筛选条件无效。' });
    const offset = Math.min(ROUTE_LOG_LIMIT, Math.max(0, Math.trunc(Number(req.query.offset) || 0)));
    res.json(buildRouteReport(getRouteLog(ROUTE_LOG_LIMIT), filter, offset));
  });

  app.get('/api/routing/export', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const filter = parseRouteReportFilters(req.query);
    if (!filter) return void res.status(400).json({ error: '路由报表筛选条件无效。' });
    res.attachment('routing-report.json').json(exportRouteReport(getRouteLog(ROUTE_LOG_LIMIT), filter));
  });

  app.post('/api/routing/feedback', (req, res) => {
    const { traceId, action } = req.body ?? {};
    if (action !== 'adopted' || typeof traceId !== 'string' || !/^[0-9a-f-]{36}$/i.test(traceId)) {
      return void res.sendStatus(400);
    }
    res.sendStatus(markRouteAdopted(traceId) ? 204 : 404);
  });

  // Streaming chat endpoint (works with or without Excel workbook; supports multi-doc context + editable contextConfig)
  app.post('/api/chat/stream', async (req, res) => {
    const workbookId = req.body?.workbookId ? String(req.body.workbookId) : undefined;
    const docIds = Array.isArray(req.body?.docIds) ? req.body.docIds.map(String) : [];
    const prompt = String(req.body?.prompt || '').trim();
    const history = Array.isArray(req.body?.history) ? req.body.history : [];
    const rollingSummary =
      typeof req.body?.rollingSummary === 'string' && req.body.rollingSummary.trim()
        ? req.body.rollingSummary.trim().slice(0, 4000)
        : undefined;
    const rawSummarizedCount = Number(req.body?.summarizedCount);
    const summarizedCount =
      Number.isFinite(rawSummarizedCount) && rawSummarizedCount > 0
        ? Math.floor(rawSummarizedCount)
        : 0;
    const enterpriseAssets = readEnterpriseAssetScope(req.body?.enterpriseAssets);
    const contextConfig = req.body?.contextConfig;
    const rawStrategy = req.body?.settings?.routingStrategy;
    const routingStrategy =
      rawStrategy !== undefined ? normalizeRoutingStrategy(rawStrategy) : undefined;
    const rawPi = req.body?.settings?.pi;
    const validThinking = new Set(['auto', 'off', 'low', 'medium', 'high']);
    const pi =
      rawPi && typeof rawPi === 'object'
        ? {
            thinkingLevel: validThinking.has(rawPi.thinkingLevel) ? rawPi.thinkingLevel : 'auto',
            maxSteps: Number.isFinite(Number(rawPi.maxSteps)) ? Math.max(1, Math.min(100, Math.round(Number(rawPi.maxSteps)))) : 50,
            maxTokens: Number.isFinite(Number(rawPi.maxTokens)) ? Math.max(10_000, Math.min(5_000_000, Math.round(Number(rawPi.maxTokens)))) : 500_000,
            timeoutMinutes: Number.isFinite(Number(rawPi.timeoutMinutes)) ? Math.max(1, Math.min(120, Math.round(Number(rawPi.timeoutMinutes)))) : 30,
            maxRetries: Number.isFinite(Number(rawPi.maxRetries)) ? Math.max(0, Math.min(5, Math.round(Number(rawPi.maxRetries)))) : 2,
            compactionEnabled: rawPi.compactionEnabled !== false,
            maxCost: Number.isFinite(rawPi.maxCost) && rawPi.maxCost > 0 ? rawPi.maxCost : undefined,
            prices: rawPi.prices && typeof rawPi.prices === 'object'
              ? Object.fromEntries(tokenBuckets.filter(k => Number.isFinite(rawPi.prices[k]) && rawPi.prices[k] >= 0)
                  .map(k => [k, rawPi.prices[k]]))
              : undefined,
            systemPrompt: typeof rawPi.systemPrompt === 'string' ? rawPi.systemPrompt.slice(0, 4000) : '',
          }
        : undefined;
    const rawNative = req.body?.settings?.native;
    const native =
      rawNative && typeof rawNative === 'object' && typeof rawNative.modelId === 'string' && rawNative.modelId.trim()
        ? {
            ...DEFAULT_GATEWAY_SETTINGS.lightweight,
            ...rawNative,
          }
        : undefined;
    const rawAgent = req.body?.settings?.agent;
    const agent =
      rawAgent && typeof rawAgent === 'object' && typeof rawAgent.modelId === 'string' && rawAgent.modelId.trim()
        ? {
            ...DEFAULT_GATEWAY_SETTINGS.escalation,
            ...rawAgent,
          }
        : undefined;
    const rawJudge = req.body?.settings?.judge;
    const judge =
      rawJudge && typeof rawJudge === 'object' && typeof rawJudge.modelId === 'string' && rawJudge.modelId.trim()
        ? {
            ...DEFAULT_GATEWAY_SETTINGS.escalation,
            ...rawJudge,
          }
        : undefined;
    const settings: GatewaySettings = {
      ...DEFAULT_GATEWAY_SETTINGS,
      ...(req.body?.settings || {}),
      routingStrategy,
      pi,
      native,
      agent,
      judge,
      lightweight: {
        ...DEFAULT_GATEWAY_SETTINGS.lightweight,
        ...(req.body?.settings?.lightweight || {}),
      },
      escalation: {
        ...DEFAULT_GATEWAY_SETTINGS.escalation,
        ...(req.body?.settings?.escalation || {}),
      },
    };

    if (!prompt) {
      res.status(400).json({ error: '请输入提问或指令内容。' });
      return;
    }
    // 附件内容丢失时必须停下：继续执行会让模型凭文件名和记忆编写内容，也不会进入通读与审核流程
    const missing = enterpriseAssets === 'none' ? []
      : [...missingDocumentIds(docIds), ...(workbookId && !getWorkbookSession(workbookId) ? [workbookId] : [])];
    if (missing.length) {
      res.status(409).json({
        error: `本会话有 ${missing.length} 份附件在服务端已失效，请重新上传或移除后再发送。`,
        missingIds: missing,
      });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    // A/B streams stay attached during long provider calls with no visible text.
    const heartbeat = setInterval(() => {
      if (!res.destroyed && !res.writableEnded) res.write(': ping\n\n');
    }, SSE_HEARTBEAT_MS);

    const emit = (event: StreamEvent) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    // 客户端断开只停止转发，后台任务继续运行（不会因用户离开会话而中断）
    const clientAbort = new AbortController();
    res.on('close', () => { clearInterval(heartbeat); clientAbort.abort(); });

    // A/B 对照：前端给同一轮的两侧传同一个 compareRunId，两侧对同一工具的相同请求只真正执行一次
    const compareRunId = typeof req.body?.compareRunId === 'string' ? req.body.compareRunId : undefined;
    try {
      // 默认共用；前端显式传 shareToolResults:false 时两侧各自真实执行（compareRunId 仍在，写入拦截照常生效）
      const shareToolResults = req.body?.shareToolResults !== false;
      await withSharedRun(compareRunId, async () => {
        const conversationId = String(req.body?.conversationId || `conv_${Date.now().toString(36)}`);
        const messageId = String(req.body?.messageId || `msg_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
        await handleUserMessage({
          conversationId,
          messageId,
          comparison: Boolean(compareRunId),
          prompt,
          history,
          rollingSummary,
          summarizedCount,
          settings,
          workbookId,
          docIds,
          contextConfig,
          enterpriseAssets,
          detach: req.body?.detach === true,
          supersedes: Array.isArray(req.body?.supersedes)
            ? req.body.supersedes.filter((id: unknown) => typeof id === 'string').slice(0, 5)
            : undefined,
          emit,
          clientSignal: clientAbort.signal,
        });
      }, { share: shareToolResults });
    } catch (err) {
      const message = err instanceof Error ? err.message : '流式会话执行出错';
      emit({ type: 'error', message });
    } finally {
      clearInterval(heartbeat);
      res.end();
    }
  });
}
