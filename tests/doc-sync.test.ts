/**
 * 文档与代码常态化对齐校验（Doc-as-Test）：
 *  1. README.md 与 docs/*.md 的相对 Markdown 链接无断链；
 *  2. 文档中反引号标注的仓库代码/文档路径均真实存在；
 *  3. DESIGN_ARCHITECTURE.md 所列内置工具与 src/shared/types.ts 中的 SkillToolId 一致；
 *  4. 已下线的旧组件/旧算法名（CompareConfigModal / DesktopCreateModal / pruneDesktopVersions）未回流到文档；
 *  5. 服务端声明的本地运行时持久化文件（.agentpod_*.json / .sheetflow_*.json）均已纳入 .gitignore；
 *  6. 部署验收清单里每个测试项（### T-xxx-nn）都在 1.1 结果汇总表里有一行，且优先级一致。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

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
});
