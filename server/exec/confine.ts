/**
 * 工作目录约束：Pi 的文件类工具运行在宿主进程里，自身不限制路径。
 * 这里通过 Pi 的 tool_call 扩展钩子，在执行前阻断一切解析后落在工作目录之外的路径
 *（含 `..`、绝对路径、符号链接逃逸）。bash 不走这里——有容器沙箱时在容器内执行，否则默认不启用。
 */
import fs from 'fs';
import path from 'path';

/** 取路径中「已存在的最深祖先」的 realpath，再拼回不存在的尾部，用于判断将要创建的文件 */
function realpathLoose(p: string): string {
  let cur = path.resolve(p);
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...tail.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(p);
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

export function isInsideWorkspace(root: string, target: string): boolean {
  const realRoot = realpathLoose(root);
  const abs = path.isAbsolute(target) ? target : path.join(root, target);
  const realTarget = realpathLoose(abs);
  return realTarget === realRoot || realTarget.startsWith(realRoot + path.sep);
}

/** 需要校验路径参数的内置工具（参数名均为 path；ls/find/grep 的 path 可省略，省略即 cwd） */
const PATH_TOOLS = new Set(['read', 'write', 'edit', 'ls', 'find', 'grep']);

/** 返回违规原因；null 表示放行 */
export function checkToolCall(root: string, toolName: string, input: Record<string, unknown> | undefined): string | null {
  if (!PATH_TOOLS.has(toolName)) return null;
  const p = input?.path ?? input?.file_path;
  if (typeof p !== 'string' || p === '') return null; // 省略 path = 工作目录
  // 去掉模型有时会加的 @ 前缀
  const cleaned = p.startsWith('@') ? p.slice(1) : p;
  if (cleaned.startsWith('~')) return `路径 ${p} 超出工作目录，已拒绝`;
  return isInsideWorkspace(root, cleaned) ? null : `路径 ${p} 超出任务工作目录，已拒绝`;
}

/** Pi 内联扩展工厂：阻断越界路径的工具调用 */
export function confinementExtension(root: string) {
  return (pi: { on: (ev: 'tool_call', h: (event: any) => any) => void }) => {
    pi.on('tool_call', (event: any) => {
      const reason = checkToolCall(root, event.toolName, event.input);
      return reason ? { block: true, reason } : undefined;
    });
  };
}
