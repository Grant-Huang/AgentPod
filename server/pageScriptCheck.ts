/**
 * 桌面页面内联脚本的语法检查（只解析，不执行）。
 *
 * 为什么放在服务端：桌面页面是模型生成的，一处语法错误（例如三元表达式缺 else 分支）
 * 会让整块 <script> 不解析，页面永远停在“正在初始化…”（#152）。
 * 这是确定性的安全/质量闸门，不能靠提示词让模型“别写错”（AGENTS.md §3）。
 *
 * 边界：
 *  - 只检查没有 src 的内联经典脚本；`type="module"` 与 JSON 等数据块不检查（解析模块需要实验开关）。
 *  - `new vm.Script` 只编译不运行，页面里的任何代码都不会在服务端执行。
 */
import vm from 'node:vm';

export interface PageScriptProblem {
  /** 该 <script> 块在页面里的序号（从 1 起，只统计被检查的块） */
  block: number;
  /** 出错位置在整份页面 HTML 里的行号（从 1 起）；解析不出时为 undefined */
  line?: number;
  /** 引擎给出的错误信息，例如 “Unexpected token ','” */
  message: string;
}

const SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const FILENAME = 'agentpod-page-script';

/** 是否是需要检查的经典脚本：无 src，且 type 为空或为 JS 类型 */
function isClassicInline(attrs: string): boolean {
  if (/\bsrc\s*=/i.test(attrs)) return false;
  const m = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
  const type = (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim().toLowerCase();
  return type === '' || type === 'text/javascript' || type === 'application/javascript';
}

/** 返回页面里所有语法有问题的内联脚本；空数组表示都能解析 */
export function checkPageScripts(html: string): PageScriptProblem[] {
  const problems: PageScriptProblem[] = [];
  let block = 0;
  for (const m of html.matchAll(SCRIPT_RE)) {
    const [, attrs = '', code = ''] = m;
    if (!isClassicInline(attrs) || !code.trim()) continue;
    block++;
    // 脚本正文在页面里的起始行：用 lineOffset 让报错行号直接对应整份 HTML
    const bodyStart = (m.index ?? 0) + m[0].indexOf('>') + 1;
    const startLine = html.slice(0, bodyStart).split('\n').length;
    try {
      new vm.Script(code, { filename: FILENAME, lineOffset: startLine - 1 });
    } catch (e) {
      const err = e as Error;
      const lineMatch = new RegExp(`${FILENAME}:(\\d+)`).exec(err.stack ?? '');
      problems.push({
        block,
        line: lineMatch ? Number(lineMatch[1]) : undefined,
        message: err.message,
      });
    }
  }
  return problems;
}

/** 给用户和模型看的一句话说明 */
export function describePageScriptProblems(problems: PageScriptProblem[]): string {
  return problems
    .map((p) => `第 ${p.block} 个脚本块${p.line ? `（页面第 ${p.line} 行）` : ''}：${p.message}`)
    .join('；');
}
