/**
 * 对照实验里的写入拦截。
 *
 * 对照的前提是"只差一个变量"，而且实验可以随便跑、随便丢。如果两侧的写入类操作（保存记忆、
 * 安装/修改技能、创建/修改 DAG、提交 Soul 提案）真实落盘，就会：
 *  1. 污染全局状态——跑一次实验，记忆库、技能库就变了；
 *  2. 污染变量——A 侧写进去的东西，B 侧后面的步骤能读到。
 * 所以对照运行（带 compareRunId）里，这类操作一律不执行：工具返回"被禁用"，并把"本想做什么"
 * 记在过程日志里，用户想保留就回普通会话重做。
 *
 * 用"白名单、默认拒绝"：只有明确登记为只读、或只产生本次回复产出物的工具才放行；
 * 以后新增的工具默认被拦，不会因为漏登记而悄悄写入。
 *
 * 只对对照请求生效；普通会话（没有 compareRunId）完全不受影响。
 */
import { currentSharedRunId } from './sharedResults.ts';

/** 对照运行里放行的工具：只读，或只产出本次回复的产出物（不写全局状态） */
export const COMPARE_SAFE_TOOLS: ReadonlySet<string> = new Set([
  'run_sql',
  'emit_report_ui',
  'web_search',
  'create_artifact',
  'world_list',
  'world_describe',
  'world_observe',
  'world_poll',
  'world_query',
]);

/** 返回给模型的说明：告诉它这是对照、写入没有发生，请跳过并继续其余任务，减少它因被拒而改走别的路径 */
export const COMPARE_BLOCK_NOTICE =
  '这是对照实验：写入类操作在对照中被禁用，没有保存任何内容。请跳过这一步（不要重试），继续完成用户请求中的其余部分。';

/** 当前是否处在对照运行中，且该工具不在放行名单里 */
export function isWriteBlockedInCompare(toolName: string): boolean {
  return Boolean(currentSharedRunId()) && !COMPARE_SAFE_TOOLS.has(toolName);
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const str = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

/** 把"模型本想做的写入"整理成一句人话，记在过程日志与实验卡里 */
export function summarizeBlockedWrite(toolName: string, args: Record<string, unknown> = {}): string {
  switch (toolName) {
    case 'save_memory': {
      const key = str(args.key) || '长期记忆';
      const content = str(args.content);
      return `保存记忆「${clip(key, 30)}」${content ? `：${clip(content, 60)}` : ''}`;
    }
    case 'install_skill':
      return `安装技能「${clip(str(args.name) || '自定义技能', 30)}」`;
    case 'import_skills_sh':
      return `从 skills.sh 导入技能（${clip(str(args.queryOrUrl) || '未指定', 40)}）`;
    case 'update_skill':
      return `修改技能「${clip(str(args.skillId) || str(args.name) || '未指定', 30)}」`;
    case 'create_dag':
      return `创建 DAG「${clip(str(args.name) || '自定义 DAG 工作流', 30)}」`;
    case 'update_dag':
      return `修改 DAG「${clip(str(args.dagId) || str(args.name) || '未指定', 30)}」`;
    case 'propose_soul_update':
      return `提交 Soul 宪章提案「${clip(str(args.title) || 'Soul 宪章微调建议', 30)}」`;
    default:
      return `执行 ${toolName}`;
  }
}
