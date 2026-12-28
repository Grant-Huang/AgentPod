import 'dotenv/config';
import { traceHttp } from './server/observability.ts';
import express from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import type { ViteDevServer } from 'vite';
import { createAuth, isHostedPreviewEnv, loadSessionSecret, requireDirectLocal, resolveAuthMode } from './server/auth.ts';
import { publicErrorHandler } from './server/publicErrors.ts';
import { DESKTOP_HOST_FRAME_SRC_POLICY } from './src/shared/desktopTypes.ts';
import { DEFAULT_GATEWAY_SETTINGS } from './src/shared/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveServerPort(): number {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--port' && args[i + 1]) {
      const n = Number(args[i + 1]);
      if (Number.isFinite(n) && n > 0) return n;
    } else if (arg.startsWith('--port=')) {
      const n = Number(arg.slice('--port='.length));
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  const envPort = process.env.PORT;
  const nginxPort = process.env.NGINX_PORT;
  if (envPort && (!nginxPort || envPort !== nginxPort)) {
    const n = Number(envPort);
    if (Number.isFinite(n) && n > 0) return n;
  }
  const fallback = Number(process.env.DEFAULT_APP_PORT);
  return Number.isFinite(fallback) && fallback > 0 ? fallback : 3000;
}

async function startServer() {
  const app = express();
  const PORT = resolveServerPort();

  // 登录门：启动规则见 server/auth.ts（没配凭据只允许监听本机；监听非本机地址却没配凭据 → 拒绝启动）
  let authMode: ReturnType<typeof resolveAuthMode>;
  try {
    authMode = resolveAuthMode(process.env);
  } catch (err) {
    console.error(`[auth] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  // 位于反向代理 / 隧道之后（例如 cloudflared）时设置，如 AGENTPOD_TRUST_PROXY=loopback：
  // 让 req.ip 与 req.secure 取自 X-Forwarded-*（登录限速按来源计数，cookie 的 Secure 属性依赖它）
  const hostedPreview = isHostedPreviewEnv(process.env);
  if (process.env.AGENTPOD_TRUST_PROXY?.trim()) {
    app.set('trust proxy', process.env.AGENTPOD_TRUST_PROXY.trim());
  } else if (hostedPreview) {
    app.set('trust proxy', true);
  }
  if (!authMode.config && !hostedPreview) app.use(requireDirectLocal);
  const auth = createAuth({
    config: authMode.config,
    secret: authMode.config || hostedPreview ? loadSessionSecret(process.env) : '',
    forceSecureCookie: process.env.AGENTPOD_COOKIE_SECURE === '1' || hostedPreview,
    setupEnabled: hostedPreview && !authMode.config,
    crossSiteIframeCookie: hostedPreview,
  });

  // 限制主站内嵌框架只能加载 srcdoc / data: / blob:，桌面沙箱页面因此无法把自己导航到外部地址（见 desktopTypes.ts）
  app.use((_req, res, next) => {
    res.setHeader('Content-Security-Policy', DESKTOP_HOST_FRAME_SRC_POLICY);
    next();
  });

  app.use(traceHttp);
  // 保存会话的请求体可能很大，由会话路由在登录守卫之后自己解析
  const parseJson = express.json({ limit: '4mb' });
  app.use((req, res, next) => (req.path.startsWith('/api/sessions/') ? next() : parseJson(req, res, next)));

  app.get('/api/health', (req, res) => {
    if (req.query.tiers === '1') {
      const { lightweight, escalation } = DEFAULT_GATEWAY_SETTINGS;
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        localDefaults: {
          lightweight: lightweight.provider === 'local',
          escalation: escalation.provider === 'local',
        },
      });
      return;
    }
    res.json({ ok: true });
  });

  // 顺序很重要：先挂 /api/auth（login / me / logout），再挂守卫；之后注册的所有 /api 路由都需要登录
  app.use('/api/auth', auth.router);
  app.use('/api', auth.guard);

  // 延迟加载业务路由与重型依赖（exceljs / docx / pptxgenjs / unpdf），避免冷启动阻塞端口监听
  const apiRouter = express.Router();
  let apiRoutesError: Error | null = null;
  let apiRoutesPromise: Promise<void> | null = null;

  app.use('/api', async (_req, _res, next) => {
    if (apiRoutesError) {
      next(apiRoutesError);
      return;
    }
    if (apiRoutesPromise) {
      try {
        await apiRoutesPromise;
      } catch (err) {
        next(err);
        return;
      }
    }
    next();
  });
  app.use(apiRouter);

  let viteInitError: Error | null = null;
  let vitePromise: Promise<ViteDevServer> | null = null;

  if (process.env.NODE_ENV !== 'production') {
    app.use(async (req, res, next) => {
      if (viteInitError) {
        next(viteInitError);
        return;
      }
      if (!vitePromise) {
        next();
        return;
      }
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.use(publicErrorHandler);

  const httpServer = app.listen(PORT, authMode.host, () => {
    console.log(`SheetFlow A2UI server listening on http://${authMode.host}:${PORT}`);
    console.log(
      authMode.config
        ? `[auth] 登录已启用（用户：${authMode.config.user}）`
        : hostedPreview
          ? '[auth] 托管预览模式：已启用登录保护（首次访问需初始化管理员密码，或通过 Secrets 配置 AGENTPOD_USER / AGENTPOD_PASSWORD_HASH）'
          : '[auth] 登录未启用：仅监听本机地址。要对外访问，请先配置 AGENTPOD_USER / AGENTPOD_PASSWORD_HASH',
    );
  });

  apiRoutesPromise = import('./server/appRoutes.ts').then(async ({ registerApiRoutes }) => {
    const [{ initAttachmentStore }, { prepareWorkbookEngine }] = await Promise.all([
      import('./server/attachmentStore.ts'),
      import('./server/excelToSql.ts'),
    ]);
    const dir = process.env.AGENTPOD_ATTACHMENTS_DIR ?? '.agentpod_attachments';
    initAttachmentStore(dir && path.resolve(process.cwd(), dir));
    // 引擎加载失败只影响恢复旧工作簿，不能拖垮整个 API
    await prepareWorkbookEngine().catch((err) => {
      console.warn('[attachments] SQLite 引擎预加载失败，重启前上传的工作簿暂不可用：' + (err instanceof Error ? err.message : String(err)));
    });
    registerApiRoutes(apiRouter);
  });
  apiRoutesPromise.catch((err) => {
    apiRoutesError = err instanceof Error ? err : new Error(String(err));
    console.error('Failed to initialize API routes:', apiRoutesError);
  });

  if (process.env.NODE_ENV !== 'production') {
    vitePromise = import('vite').then(({ createServer }) =>
      createServer({
        server: {
          middlewareMode: true,
          hmr: process.env.DISABLE_HMR !== 'true',
          ws: { server: httpServer },
        },
        appType: 'spa',
      })
    );
    vitePromise.catch((err) => {
      viteInitError = err instanceof Error ? err : new Error(String(err));
      console.error('Failed to initialize Vite dev server:', viteInitError);
    });
  }
}

startServer();
