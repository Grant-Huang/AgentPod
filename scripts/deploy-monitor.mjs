import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

function readFailure(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return undefined;
    throw err;
  }
  return JSON.parse(text);
}

function saveFailure(path, failure) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(failure), { flag: 'wx', mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function warnFailure(failure) {
  const minutes = Math.floor((Date.now() - failure.firstFailedAt) / 60_000);
  console.warn(`[deploy] 自动部署停摆：提交 ${failure.commit}，失败步骤 ${failure.step}，距首次失败 ${minutes} 分钟。`);
}

async function probeGateway(port) {
  try {
    const cookie = process.env.AGENTPOD_DEPLOY_PROBE_COOKIE;
    const response = await fetch(`http://127.0.0.1:${port}/api/gateway/providers`, {
      headers: cookie ? { Cookie: cookie } : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { defaults } = await response.json();
    const tiers = ['lightweight', 'escalation'];
    if (tiers.some((tier) => typeof defaults?.[tier]?.provider !== 'string' || typeof defaults[tier].modelId !== 'string')) {
      throw new Error('响应缺少默认档位的 provider/modelId');
    }
    if (tiers.some((tier) => defaults[tier].provider !== 'local')) {
      const actual = tiers.map((tier) => `${tier}=${defaults[tier].provider}/${defaults[tier].modelId}`);
      console.warn(`[deploy] 网关默认档位漂移：${actual.join('，')}。两档均应为 local。`);
    }
  } catch (err) {
    console.warn(`[deploy] 无法检查网关默认档位：${err.message}`);
  }
}

async function main() {
  const { positionals: [action], values } = parseArgs({
    allowPositionals: true,
    options: {
      state: { type: 'string' },
      commit: { type: 'string' },
      step: { type: 'string' },
      port: { type: 'string', default: process.env.PORT || '3000' },
    },
  });
  const { state, commit, step } = values;
  if (!state || !/^[0-9a-f]{40}$/i.test(commit ?? '') || !['fail', 'tick'].includes(action)) {
    throw new Error('用法：deploy-monitor.mjs fail|tick --state PATH --commit SHA [--step STEP] [--port PORT]');
  }
  const previous = readFailure(state);
  if (action === 'fail') {
    if (!step?.trim()) throw new Error('fail 需要 --step');
    if (previous?.commit !== commit) {
      const failure = { commit, step, firstFailedAt: Date.now(), skippedCycles: 0 };
      saveFailure(state, failure);
      warnFailure(failure);
    }
    return;
  }
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port 需要有效的端口号');
  await probeGateway(port);
  if (previous?.commit === commit) {
    previous.skippedCycles += 1;
    saveFailure(state, previous);
    if (previous.skippedCycles % 4 === 0) warnFailure(previous);
  } else if (previous) {
    rmSync(state);
  }
}

main().catch((err) => {
  console.error(`[deploy] ${err.message}`);
  process.exitCode = 1;
});
