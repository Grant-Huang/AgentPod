/**
 * 连接测试：对一个已配置的世界跑一遍一致性检查（C01–C14），给设置页的「测试连接」按钮用。
 *
 * 要点：
 *  - 只读：一致性检查不调用任何写入类工具；
 *  - 用一条独立的新连接，不动 Registry 里正在服务的那条（测试失败或超时不会影响正在用的连接）；
 *  - 同一个世界同时只允许一次测试（重复点击返回 busy，不会叠起多个子进程）；
 *  - 整体有超时；启动失败、超时都转成一份"失败"的报告，不透传子进程的原始错误文案（可能含路径）。
 */
import { getWorldRegistry, getWorldConfigEntry, isHttpEntry, openCaller } from './config.ts';
import { runConformance, type ConformanceReport } from './conformance.ts';
import { clearWorldIsolation, describeConnectionStages, recordAccessVerification } from './callBudget.ts';
import { WorldError } from './errors.ts';
import type { McpToolCaller } from './mcpCommon.ts';

const TEST_TIMEOUT_MS = 90_000;
const running = new Set<string>();

export class ConnectionTestBusy extends Error {
  constructor() {
    super('该世界正在测试中');
  }
}

const failed = (detail: string): ConformanceReport => {
  const report: ConformanceReport = {
    ok: false,
    checks: [{ id: 'C01', title: '连接世界服务', status: 'fail', detail }],
  };
  return { ...report, stages: describeConnectionStages(report) };
};

/** 返回 null 表示没有这个世界。 */
export async function testWorldConnection(worldId: string, timeoutMs = TEST_TIMEOUT_MS): Promise<ConformanceReport | null> {
  const entry = getWorldConfigEntry(worldId);
  if (!entry) return null;
  if (running.has(worldId)) throw new ConnectionTestBusy();
  const key = getWorldRegistry().verificationKey(worldId);
  const finish = (report: ConformanceReport): ConformanceReport => {
    if (getWorldRegistry().verificationKey(worldId) !== key) return failed('连接已变更，请重新验证');
    recordAccessVerification(worldId, report.ok, key);
    if (report.ok) clearWorldIsolation(worldId);
    return { ...report, stages: describeConnectionStages(report) };
  };
  running.add(worldId);
  let caller: McpToolCaller | null = null;
  try {
    try {
      caller = await openCaller(entry);
    } catch (e) {
      // 不透传原始错误（可能含路径或地址）；只给能指导排查的固定说明。
      // HTTP 传输的 WorldError 文案本身是固定的（见 httpCaller.ts 的 describeConnectFailure，不含地址与令牌），
      // 可以附在后面，让部署的人看到具体原因（端口被禁、拒绝连接、证书错误等）。
      const reason = isHttpEntry(entry) && e instanceof WorldError ? `（${e.message}）` : '';
      return finish(failed(
        isHttpEntry(entry)
          ? `无法连接世界服务${reason}。请检查 .agentpod_worlds.json 里的 url，以及 tokenEnv 指向的环境变量是否已设置、令牌是否有效`
          : '无法启动世界服务进程，请检查 .agentpod_worlds.json 里的 command / args',
      ));
    }
    const c = caller;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<ConformanceReport>((resolve) => {
      timer = setTimeout(() => resolve(failed(`测试超过 ${Math.round(timeoutMs / 1000)} 秒仍未完成，已中止`)), timeoutMs);
    });
    try {
      return finish(await Promise.race([runConformance(c), timeout]));
    } finally {
      clearTimeout(timer);
    }
  } finally {
    // 超时的情况下，关闭进程会让仍在跑的检查以失败收场，不会泄漏子进程
    await caller?.close().catch(() => {});
    running.delete(worldId);
  }
}
