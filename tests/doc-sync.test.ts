/**
 * 文档与代码常态化对齐校验（Doc-as-Test）：
 *  1. README.md 与 docs/*.md 的相对 Markdown 链接无断链；
 *  2. 文档中反引号标注的仓库代码/文档路径均真实存在；
 *  3. DESIGN_ARCHITECTURE.md 所列内置工具与 src/shared/types.ts 中的 SkillToolId 一致；
 *  4. 已下线的旧组件/旧算法名（CompareConfigModal / DesktopCreateModal / pruneDesktopVersions）未回流到文档；
 *  5. 服务端声明的本地运行时持久化文件（.agentpod_*.json / .sheetflow_*.json）均已纳入 .gitignore；
 *  6. 部署验收清单里每个测试项（### T-xxx-nn）都在 1.1 结果汇总表里有一行，且优先级一致；
 *  7. 双向核对：环境变量、REST 接口、源码文件与文档目录、内置工作流、对照变量，代码里有的文档也必须有；
 *  8. 功能地图的编号不重复。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { BUILT_IN_DAGS } from '../server/dagEngine.ts';
import { COMPARE_VARIABLE_LABEL } from '../src/shared/types.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

function getDocFiles(): string[] {
  const docsDir = path.join(ROOT, 'docs');
  const docs = fs
    .readdirSync(docsDir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => path.join('docs', f));
  return ['README.md', 'AGENTS.md', ...docs];
}

const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** 服务端全部 .ts 源文件（相对仓库根目录，统一用正斜杠） */
function getServerFiles(): string[] {
  const nested = fs
    .readdirSync(path.join(ROOT, 'server'), { recursive: true })
    .filter((f): f is string => typeof f === 'string' && f.endsWith('.ts'))
    .map((f) => `server/${f.split(path.sep).join('/')}`);
  return ['server.ts', ...nested];
}

/** 截取从某个标题到下一个分隔线（---）之间的内容；找不到标题直接失败，避免空章节让检查静默通过 */
function section(text: string, heading: string): string {
  const start = text.indexOf(heading);
  assert.ok(start >= 0, `未找到章节：${heading}`);
  const end = text.indexOf('\n---', start);
  return text.slice(start, end > start ? end : undefined);
}

/** 参数名不影响接口含义：/a/:id 与 /a/:taskId 视为同一条 */
const normalizeRoute = (method: string, url: string): string =>
  `${method.toUpperCase()} ${url.replace(/:\w+/g, ':x').replace(/\/+$/, '')}`;

/**
 * 从源码收集全部 /api 路由。子路由文件里只有相对路径，所以先找挂载语句
 * （app.use('/api/world', worldRouter())），再按导出函数名定位文件并补上前缀。
 */
function collectCodeRoutes(): Set<string> {
  const sources = new Map(getServerFiles().map((rel) => [rel, read(rel)]));
  // 主应用直接写完整路径；登录路由以 auth.router 属性挂载，没有工厂函数名，单独列出
  const prefixes = new Map<string, string>([
    ['server.ts', ''],
    ['server/appRoutes.ts', ''],
    ['server/auth.ts', '/api/auth'],
  ]);
  // 子路由还可以再挂子路由（桌面 → 组件草稿），所以反复扫描，直到没有新文件
  for (let grew = true; grew; ) {
    grew = false;
    for (const [rel, prefix] of [...prefixes]) {
      for (const m of sources.get(rel)!.matchAll(/\.use\(\s*['"]([^'"]+)['"]\s*,\s*(\w+)\(/g)) {
        const owner = [...sources].find(([, text]) => text.includes(`export function ${m[2]}(`))?.[0];
        assert.ok(owner, `找不到路由工厂 ${m[2]} 的定义（挂载于 ${rel}）`);
        if (!prefixes.has(owner)) {
          prefixes.set(owner, prefix + m[1]);
          grew = true;
        }
      }
    }
  }

  const routes = new Set<string>();
  for (const [rel, text] of sources) {
    for (const m of text.matchAll(/\b(?:app|router|r)\.(get|post|put|patch|delete)\(\s*['"`](\/[^'"`]*)['"`]/g)) {
      const prefix = prefixes.get(rel);
      assert.ok(prefix !== undefined, `${rel} 声明了路由 ${m[2]}，但没有解析到它的挂载位置`);
      const url = prefix + m[2];
      if (url.startsWith('/api')) routes.add(normalizeRoute(m[1], url));
    }
    // 另一种写法：r.route('/').get(handler).post(handler)
    for (const m of text.matchAll(/\.route\(\s*['"`]([^'"`]*)['"`]\s*\)([^;]*);/g)) {
      const prefix = prefixes.get(rel);
      assert.ok(prefix !== undefined, `${rel} 声明了路由 ${m[1]}，但没有解析到它的挂载位置`);
      for (const verb of m[2].matchAll(/\.(get|post|put|patch|delete)\(/g)) routes.add(normalizeRoute(verb[1], prefix + m[1]));
    }
  }
  return routes;
}

/**
 * 从 README 的“核心 API 速览”解析接口。认两种简写：
 * `GET/PUT /api/x`（多个方法）和 `POST /api/x/a|b`（最后一段的多个取值）。
 */
function collectDocRoutes(): Set<string> {
  const routes = new Set<string>();
  const text = section(read('README.md'), '## 核心 API 速览');
  for (const m of text.matchAll(/`((?:GET|POST|PUT|PATCH|DELETE)(?:\/(?:GET|POST|PUT|PATCH|DELETE))*) (\/api\/[^`\s?]+)[^`]*`/g)) {
    assert.ok(!m[2].includes('*'), `README 接口请逐条写出，不要用通配符：${m[2]}`);
    const [first, ...others] = m[2].split('|');
    const base = first.slice(0, first.lastIndexOf('/') + 1);
    for (const method of m[1].split('/')) {
      for (const url of [first, ...others.map((name) => base + name)]) routes.add(normalizeRoute(method, url));
    }
  }
  return routes;
}

describe('文档与代码一致性护栏 (doc-sync)', () => {
  const docFiles = getDocFiles();

  it('所有 Markdown 相对链接均指向真实存在的文件', () => {
    const broken: string[] = [];
    const linkRe = /\[[^\]]+\]\(([^)#]+)(?:#[^)]*)?\)/g;

    for (const rel of docFiles) {
      const abs = path.join(ROOT, rel);
      const txt = fs.readFileSync(abs, 'utf8');
      const dir = path.dirname(abs);
      let m: RegExpExecArray | null;
      while ((m = linkRe.exec(txt)) !== null) {
        const target = m[1].trim();
        if (!target || /^https?:\/\//.test(target) || target.startsWith('mailto:')) continue;
        const resolved = path.resolve(dir, target);
        if (!fs.existsSync(resolved)) {
          broken.push(`${rel} -> ${target}`);
        }
      }
    }

    assert.deepEqual(broken, [], `发现失效的文档链接:\n${broken.join('\n')}`);
  });

  it('文档中反引号标注的仓库文件路径均真实存在', () => {
    // 外部仓库（MOM-MCP）在对照章节中提及的非本仓库路径白名单
    const externalRepoPaths = new Set([
      'docs/EXTERNAL_ADAPTER_DESIGN.md',
      'docs/EXTERNAL_ANALYSIS_COVERAGE.md',
      'docs/EXTERNAL_ANALYSIS_LIVE_READS.md',
      'docs/ANALYSIS_WORKBENCH_DESIGN.md',
      'docs/acceptance/ADAPTER_CAPABILITIES.md',
      'docs/acceptance/REMOTE_MCP.md',
      'scripts/check-remote-mcp.mjs',
    ]);
    const pathRe = /`((?:server|src|docs|scripts|tests)\/[A-Za-z0-9_.\-/]+\.(?:ts|tsx|mjs|md|json|css))`/g;
    const missing: string[] = [];

    for (const rel of docFiles) {
      const txt = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      let m: RegExpExecArray | null;
      while ((m = pathRe.exec(txt)) !== null) {
        const refPath = m[1];
        if (refPath.includes('*') || externalRepoPaths.has(refPath)) continue;
        if (!fs.existsSync(path.join(ROOT, refPath))) {
          missing.push(`${rel} -> \`${refPath}\``);
        }
      }
    }

    assert.deepEqual(missing, [], `文档引用了不存在的文件路径:\n${missing.join('\n')}`);
  });

  it('DESIGN_ARCHITECTURE.md 内置工具列表与 SkillToolId 类型完全对齐', () => {
    const typesSrc = fs.readFileSync(path.join(ROOT, 'src/shared/types.ts'), 'utf8');
    const match = typesSrc.match(/export type SkillToolId =([\s\S]*?);/);
    assert.ok(match, '未在 src/shared/types.ts 中找到 SkillToolId 定义');

    const toolIds = Array.from(match[1].matchAll(/'([a-z0-9_]+)'/g)).map((m) => m[1]);
    assert.ok(toolIds.length > 0, 'SkillToolId 列表为空');

    const archDoc = fs.readFileSync(path.join(ROOT, 'docs/DESIGN_ARCHITECTURE.md'), 'utf8');
    assert.ok(
      archDoc.includes(`**${toolIds.length} 个标准工具原语**`),
      `docs/DESIGN_ARCHITECTURE.md 应标注 **${toolIds.length} 个标准工具原语**`,
    );

    const missingInDoc = toolIds.filter((id) => !archDoc.includes(`\`${id}\``));
    assert.deepEqual(missingInDoc, [], `docs/DESIGN_ARCHITECTURE.md 漏记了内置工具: ${missingInDoc.join(', ')}`);
  });

  it('已下线旧标识不会回流到文档正文中', () => {
    const retiredTerms = ['CompareConfigModal', 'DesktopCreateModal', 'pruneDesktopVersions'];
    const hits: string[] = [];

    for (const rel of docFiles) {
      const txt = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      for (const term of retiredTerms) {
        if (txt.includes(term)) hits.push(`${rel} 仍包含已下线标识 ${term}`);
      }
    }

    assert.deepEqual(hits, [], hits.join('\n'));
  });

  it('服务端运行时持久化文件均已加入 .gitignore', () => {
    const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
    const serverFiles = [
      'server.ts',
      ...fs
        .readdirSync(path.join(ROOT, 'server'), { recursive: true })
        .filter((f): f is string => typeof f === 'string' && f.endsWith('.ts'))
        .map((f) => path.join('server', f)),
    ];

    const runtimeFiles = new Set<string>();
    const fileRe = /['"](\.(?:agentpod|sheetflow)_[a-z0-9_]+\.json)['"]/g;
    for (const rel of serverFiles) {
      const txt = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      let m: RegExpExecArray | null;
      while ((m = fileRe.exec(txt)) !== null) {
        runtimeFiles.add(m[1]);
      }
    }

    const unignored = Array.from(runtimeFiles).filter((name) => !gitignore.includes(name));
    assert.deepEqual(unignored, [], `.gitignore 缺少运行时持久化文件: ${unignored.join(', ')}`);
  });

  it('部署验收清单：每个测试项都在 1.1 汇总表里有一行，优先级一致', () => {
    const text = fs.readFileSync(path.join(ROOT, 'docs', 'DEPLOYMENT_TEST_CHECKLIST.md'), 'utf8');
    // 章节标题：### T-MODEL-01　标题　P1（标题与优先级之间是全角空格）
    const headings = new Map<string, string>();
    for (const m of text.matchAll(/^### (T-[A-Z]+-\d+)\s.*?\s(P[0-2])\s*$/gm)) headings.set(m[1], m[2]);
    const rows = new Map<string, string>();
    for (const m of text.matchAll(/^\| (T-[A-Z]+-\d+) \| (P[0-2]) \|/gm)) rows.set(m[1], m[2]);
    assert.ok(headings.size >= 20, `应解析出全部测试项，实际 ${headings.size}`);
    const missing = [...headings.keys()].filter((id) => !rows.has(id));
    const extra = [...rows.keys()].filter((id) => !headings.has(id));
    const wrongPriority = [...headings].filter(([id, pr]) => rows.has(id) && rows.get(id) !== pr).map(([id]) => id);
    assert.deepEqual({ missing, extra, wrongPriority }, { missing: [], extra: [], wrongPriority: [] });
  });

  it('README 环境变量表里的每个变量在服务端代码中都有读取', () => {
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    const start = readme.indexOf('## 密钥与环境变量配置');
    assert.ok(start >= 0, '未找到 README 的“密钥与环境变量配置”章节');
    const end = readme.indexOf('\n---', start);
    const section = readme.slice(start, end > start ? end : undefined);

    // 只取表格行首列里反引号包裹的大写变量名（一格里可以并列多个，如 A / B）
    const names = new Set<string>();
    for (const line of section.split('\n')) {
      if (!line.startsWith('|')) continue;
      const firstCell = line.split('|')[1] ?? '';
      for (const m of firstCell.matchAll(/`([A-Z][A-Z0-9_]+)`/g)) names.add(m[1]);
    }
    assert.ok(names.size > 10, `解析到的环境变量过少（${names.size}），表格格式可能变了`);

    const serverFiles = [
      'server.ts',
      ...fs
        .readdirSync(path.join(ROOT, 'server'), { recursive: true })
        .filter((f): f is string => typeof f === 'string' && f.endsWith('.ts'))
        .map((f) => path.join('server', f)),
    ];
    const source = serverFiles.map((rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')).join('\n');

    // 认可的读取写法：env.NAME / process.env.NAME，或作为字符串字面量（envInt('NAME')、envKey: 'NAME'）。
    // 不认注释里的提及，避免“只在注释里出现”的变量蒙混过关。
    const unread = [...names].filter(
      (n) => !new RegExp(`env\\.${n}\\b|['"\`]${n}['"\`]`).test(source),
    );
    assert.deepEqual(unread, [], `README 环境变量表里这些变量在代码中读不到（可能已删除或改名）: ${unread.join(', ')}`);
  });

  it('服务端读取的环境变量都列在 README 环境变量表里', () => {
    const table = section(read('README.md'), '## 密钥与环境变量配置')
      .split('\n')
      .filter((line) => line.startsWith('|'))
      .join('\n');
    // 不是本项目的配置项：前三个由操作系统或 Node 提供，最后一个是 .env.example 里的占位值（代码用它判断“没填”）
    const ignored = new Set(['PATH', 'HOME', 'NODE_ENV', 'MY_GEMINI_API_KEY']);
    const used = new Set<string>();
    for (const rel of getServerFiles()) {
      for (const line of read(rel).split('\n')) {
        if (/^\s*(\/\/|\/?\*)/.test(line)) continue; // 注释里的提及不算读取
        // 直接读取（env.NAME），或以变量名字符串交给辅助函数（envInt('AGENTPOD_…')、envVarName: '…_API_KEY'）
        for (const m of line.matchAll(/\benv\.([A-Z][A-Z0-9_]+)|['"]((?:AGENTPOD|LOCAL_LLM|TAVILY)_[A-Z0-9_]+|[A-Z0-9_]+_API_KEY)['"]/g)) {
          used.add(m[1] ?? m[2]);
        }
      }
    }
    assert.ok(used.size > 40, `解析到的环境变量过少（${used.size}），读取写法可能变了`);
    const missing = [...used].filter((name) => !ignored.has(name) && !table.includes(`\`${name}\``)).sort();
    assert.deepEqual(missing, [], `README 环境变量表漏了: ${missing.join(', ')}`);
  });

  it('README “核心 API 速览”与服务端路由双向一致（方法和路径）', () => {
    const code = collectCodeRoutes();
    const docs = collectDocRoutes();
    assert.ok(code.size > 100, `解析到的路由过少（${code.size}），路由写法可能变了`);
    const undocumented = [...code].filter((r) => !docs.has(r)).sort();
    const removed = [...docs].filter((r) => !code.has(r)).sort();
    assert.deepEqual({ undocumented, removed }, { undocumented: [], removed: [] });
  });

  it('README 项目目录列全服务端顶层模块、界面组件和 docs 文档', () => {
    const tree = section(read('README.md'), '## 项目目录与持久化文件');
    const list = (dir: string, re: RegExp) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => re.test(f));
    const words = new Set(tree.match(/[\w.-]+/g));
    const missing = [
      ...list('server', /\.ts$/).filter((f) => !words.has(f)),
      ...list('docs', /\.md$/).filter((f) => !words.has(f)),
      // compare/ 子目录在目录树里合并成一行，只写组件名
      ...[...list('src/components', /\.tsx$/), ...list('src/components/compare', /\.tsx$/)].filter(
        (f) => !words.has(f) && !words.has(f.replace(/\.tsx$/, '')),
      ),
    ];
    assert.deepEqual(missing, [], `README 项目目录漏了: ${missing.join(', ')}`);
  });

  it('内置工作流的数量与清单在架构文档和功能地图里一致', () => {
    const arch = read('docs/DESIGN_ARCHITECTURE.md');
    const label = `内置 ${BUILT_IN_DAGS.length} 套工作流`;
    for (const rel of ['docs/DESIGN_ARCHITECTURE.md', 'docs/FEATURE_MAP.md']) {
      assert.ok(read(rel).includes(label), `${rel} 应写明“${label}”`);
    }
    const missing = BUILT_IN_DAGS.map((d) => d.id).filter((id) => !arch.includes(`\`${id}\``));
    assert.deepEqual(missing, [], `docs/DESIGN_ARCHITECTURE.md 漏了内置工作流: ${missing.join(', ')}`);
  });

  it('对照实验的变量清单与代码一致', () => {
    const expected = Object.values(COMPARE_VARIABLE_LABEL).join(' / ');
    for (const rel of ['README.md', 'docs/DESIGN_ARCHITECTURE.md']) {
      assert.ok(read(rel).includes(`对比变量（${expected}）`), `${rel} 的对比变量应为：${expected}`);
    }
  });

  it('功能地图的编号不重复', () => {
    const ids = [...read('docs/FEATURE_MAP.md').matchAll(/^\| (F-[A-Z]+-\w+) \|/gm)].map((m) => m[1]);
    assert.ok(ids.length > 80, `解析到的功能编号过少（${ids.length}）`);
    const repeated = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
    assert.deepEqual(repeated, [], `功能编号重复: ${repeated.join(', ')}`);
  });
});
