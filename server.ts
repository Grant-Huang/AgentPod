import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { getStoredArtifact } from './server/artifacts.ts';
import {
  createManualDocumentContext,
  getDocumentDetail,
  ingestDocumentBuffer,
  updateDocumentContent,
} from './server/docParser.ts';
import {
  createSampleWorkbook,
  executeReadOnlySql,
  ingestWorkbookBuffer,
} from './server/excelToSql.ts';
import { getProviderStatuses, summarizeSessionTitle } from './server/gateway.ts';
import { runHarnessSession } from './server/harness.ts';
import {
  compileSkillWithLLM,
  createAndTestSkillWithLLM,
  deleteCustomSkill,
  importSkillFromSkillsSh,
  installCustomSkill,
  listAllSkills,
  listAllTools,
  SKILL_MARKETPLACE_TEMPLATES,
  toggleSkillEnabled,
  toggleToolEnabled,
  updateExistingSkill,
} from './server/skills.ts';
import {
  DEFAULT_GATEWAY_SETTINGS,
  type GatewaySettings,
  type SkillToolId,
  type StreamEvent,
} from './src/shared/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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

/**
 * Apply server-side env overrides on top of the shipped defaults.
 *
 * The browser bundle (src/App.tsx) loads settings from localStorage and falls back
 * to DEFAULT_GATEWAY_SETTINGS, which is a browser-safe literal — no `process.env`
 * there. This resolver is the server-side counterpart: it lets an operator point
 * the tiers at a different local endpoint via .env without touching source.
 */
function resolveGatewaySettings(
  base: GatewaySettings,
  override?: Partial<GatewaySettings>
): GatewaySettings {
  const localBaseUrl = (process.env.LOCAL_LLM_BASE_URL || '').trim();
  const escalationBaseUrl = (process.env.LOCAL_ESCALATION_BASE_URL || '').trim();

  const merged: GatewaySettings = {
    ...base,
    ...(override || {}),
    lightweight: {
      ...base.lightweight,
      ...(override?.lightweight || {}),
    },
    escalation: {
      ...base.escalation,
      ...(override?.escalation || {}),
    },
  };

  if (localBaseUrl && merged.lightweight.provider === 'local') {
    merged.lightweight.baseUrl = localBaseUrl;
  }
  if (escalationBaseUrl && merged.escalation.provider === 'local') {
    merged.escalation.baseUrl = escalationBaseUrl;
  }
  return merged;
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '4mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/gateway/providers', (_req, res) => {
    res.json({
      providers: getProviderStatuses(),
      defaults: resolveGatewaySettings(DEFAULT_GATEWAY_SETTINGS),
    });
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

  // General document upload (txt, md, docx, pptx, csv, json, html) -> parsed text context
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

  app.post('/api/sql/query', (req, res) => {
    const workbookId = String(req.body?.workbookId || '');
    const sql = String(req.body?.sql || '');
    if (!workbookId || !sql) {
      res.status(400).json({ ok: false, error: '缺少 workbookId 或 sql 参数。' });
      return;
    }
    const result = executeReadOnlySql(workbookId, sql);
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

  // Tools Center endpoints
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

  // Download generated artifacts (.md, .html, .docx, .pptx)
  app.get('/api/artifacts/:id/download', (req, res) => {
    const artifactId = String(req.params.id || '');
    const stored = getStoredArtifact(artifactId);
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

  // Streaming chat endpoint (works with or without Excel workbook; supports multi-doc context + editable contextConfig)
  app.post('/api/chat/stream', async (req, res) => {
    const workbookId = req.body?.workbookId ? String(req.body.workbookId) : undefined;
    const docIds = Array.isArray(req.body?.docIds) ? req.body.docIds.map(String) : [];
    const prompt = String(req.body?.prompt || '').trim();
    const history = Array.isArray(req.body?.history) ? req.body.history : [];
    const contextConfig = req.body?.contextConfig;
    const settings: GatewaySettings = resolveGatewaySettings(
      DEFAULT_GATEWAY_SETTINGS,
      req.body?.settings || {}
    );

    if (!prompt) {
      res.status(400).json({ error: '请输入提问或指令内容。' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const emit = (event: StreamEvent) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    try {
      await runHarnessSession({
        workbookId,
        docIds,
        prompt,
        history,
        settings,
        contextConfig,
        emit,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '流式会话执行出错';
      emit({ type: 'error', message });
    } finally {
      res.end();
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const message = err instanceof Error ? err.message : '服务器处理请求时发生异常';
      res.status(400).json({ error: message });
    }
  );

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SheetFlow A2UI server listening on http://localhost:${PORT}`);
  });
}

startServer();
