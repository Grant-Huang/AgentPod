/**
 * 命令行：对一个世界服务跑 World Protocol 一致性检查。
 *
 * 本机子进程（stdio）：
 *   npx tsx server/world/conformance-cli.ts [--env K=V]... -- <command> [args...]
 *   例：npx tsx server/world/conformance-cli.ts --env WORLD_DB=/tmp/w.db -- /path/to/mom-mcp mes-world --db <DB> --world-run <RUN> --production-site <SITE>
 *
 * 远端服务（Streamable HTTP）：
 *   npx tsx server/world/conformance-cli.ts --url <https://host/MCP> [--token-env NAME]
 *   令牌只从名为 NAME 的环境变量读取，**不接受命令行传令牌**（会留在 shell 历史和进程列表里）。
 *   例：MOM_MCP_TOKEN=... npx tsx server/world/conformance-cli.ts --url https://mom-mcp.inkpath.cc/mcp --token-env MOM_MCP_TOKEN
 *
 * 退出码：0 通过（可含提醒），1 有失败，2 用法错误 / 无法连接。
 */
import { formatReport, runConformance } from './conformance.ts';
import { McpHttpCaller } from './httpCaller.ts';
import type { McpToolCaller } from './mcpBackend.ts';
import { McpStdioCaller } from './stdioCaller.ts';

const usage = () => {
  console.error('用法：\n  conformance-cli.ts [--env K=V]... -- <command> [args...]\n  conformance-cli.ts --url <地址> [--token-env 环境变量名]');
  process.exit(2);
};

const argv = process.argv.slice(2);
let caller: McpToolCaller;

if (argv.includes('--url')) {
  // ── 远端服务 ──
  let url: string | undefined;
  let tokenEnv: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--url' && argv[i + 1]) url = argv[++i];
    else if (argv[i] === '--token-env' && argv[i + 1]) tokenEnv = argv[++i];
    else {
      console.error(`无法识别的参数：${argv[i]}`);
      usage();
    }
  }
  if (!url) usage();
  const token = tokenEnv ? process.env[tokenEnv] : undefined;
  if (tokenEnv && !token) {
    console.error(`环境变量 ${tokenEnv} 未设置`);
    process.exit(2);
  }
  try {
    caller = await McpHttpCaller.connect(url!, { token });
  } catch (e) {
    console.error(`无法连接世界服务：${e instanceof Error ? e.message : e}`);
    process.exit(2);
  }
} else {
  // ── 本机子进程 ──
  const sep = argv.indexOf('--');
  if (sep < 0 || sep === argv.length - 1) usage();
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
  try {
    caller = await McpStdioCaller.spawn(command, args, { env });
  } catch (e) {
    console.error(`无法启动世界服务：${e instanceof Error ? e.message : e}`);
    process.exit(2);
  }
}

const report = await runConformance(caller);
console.log(formatReport(report));
await caller.close();
process.exit(report.ok ? 0 : 1);
