/**
 * 命令行：对一个世界服务跑 World Protocol 一致性检查。
 *   npx tsx server/world/conformance-cli.ts [--env K=V]... -- <command> [args...]
 * 例：
 *   npx tsx server/world/conformance-cli.ts --env WORLD_DB=/tmp/w.db -- /path/to/mom-mcp stdio --world-protocol --world-run <RUN> --db <DB>
 * 退出码：0 通过（可含提醒），1 有失败，2 用法错误 / 无法启动。
 */
import { formatReport, runConformance } from './conformance.ts';
import { McpStdioCaller } from './stdioCaller.ts';

const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
if (sep < 0 || sep === argv.length - 1) {
  console.error('用法：conformance-cli.ts [--env K=V]... -- <command> [args...]');
  process.exit(2);
}
const env: Record<string, string> = {};
for (let i = 0; i < sep; i++) {
  if (argv[i] === '--env' && argv[i + 1]?.includes('=')) {
    const [k, ...v] = argv[++i].split('=');
    env[k] = v.join('=');
  } else {
    console.error(`无法识别的参数：${argv[i]}`);
    process.exit(2);
  }
}
const [command, ...args] = argv.slice(sep + 1);

let caller;
try {
  caller = await McpStdioCaller.spawn(command, args, { env });
} catch (e) {
  console.error(`无法启动世界服务：${e instanceof Error ? e.message : e}`);
  process.exit(2);
}
const report = await runConformance(caller);
console.log(formatReport(report));
await caller.close();
process.exit(report.ok ? 0 : 1);
