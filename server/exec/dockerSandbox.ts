/**
 * Docker 沙箱：bash/Python 在一次性容器内执行，工作目录以 bind mount 方式与宿主共享。
 *
 * 加固：--network none（默认）、--cap-drop ALL、no-new-privileges、pids/内存/CPU 限制、
 * 以宿主当前 uid:gid 运行（避免产出文件属主问题）、容器随任务销毁（docker rm -f）。
 * 注意：Pi 的文件类工具（read/write/edit/ls/find/grep）仍在宿主进程里运行，
 * 由 confine.ts 阻断越界路径；容器只隔离 bash 触发的任意进程。
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { SandboxHandle, SandboxProvider } from './piRunner.ts';

export interface DockerSandboxOptions {
  image?: string;
  /** docker 可执行文件（测试可替换） */
  dockerBin?: string;
  /** none（默认，无网络）| bridge */
  network?: 'none' | 'bridge';
  memory?: string;
  cpus?: string;
  pidsLimit?: number;
  /** 单条命令默认超时（秒） */
  commandTimeoutSec?: number;
}

const CONTAINER_WORKDIR = '/workspace';

function run(bin: string, args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => resolve({ code, out, err }));
  });
}

export class DockerSandbox implements SandboxProvider {
  private readonly o: Required<DockerSandboxOptions>;

  constructor(opts: DockerSandboxOptions = {}) {
    this.o = {
      image: opts.image ?? process.env.AGENTPOD_PI_SANDBOX_IMAGE ?? 'python:3.12-slim',
      dockerBin: opts.dockerBin ?? 'docker',
      network: opts.network ?? (process.env.AGENTPOD_PI_SANDBOX_NETWORK === 'bridge' ? 'bridge' : 'none'),
      memory: opts.memory ?? '1g',
      cpus: opts.cpus ?? '1',
      pidsLimit: opts.pidsLimit ?? 256,
      commandTimeoutSec: opts.commandTimeoutSec ?? 120,
    };
  }

  /** 构造 docker run 参数（纯函数，便于测试与审计） */
  buildRunArgs(name: string, hostDir: string): string[] {
    const uid = typeof process.getuid === 'function' ? `${process.getuid()}:${process.getgid?.() ?? 0}` : '1000:1000';
    return [
      'run', '-d', '--rm', '--name', name,
      '--network', this.o.network,
      '--memory', this.o.memory,
      '--cpus', this.o.cpus,
      '--pids-limit', String(this.o.pidsLimit),
      '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges',
      '--user', uid,
      '-e', 'HOME=/tmp',
      '-v', `${hostDir}:${CONTAINER_WORKDIR}`,
      '-w', CONTAINER_WORKDIR,
      this.o.image,
      'sleep', 'infinity',
    ];
  }

  async acquire(taskId: string): Promise<SandboxHandle> {
    const hostDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `agentpod-pi-${taskId.slice(-8)}-`)));
    const name = `agentpod-pi-${taskId.slice(-12).replace(/[^a-zA-Z0-9_.-]/g, '')}-${Math.random().toString(36).slice(2, 6)}`;
    const cleanupDir = () => fs.rmSync(hostDir, { recursive: true, force: true });

    let started;
    try {
      started = await run(this.o.dockerBin, this.buildRunArgs(name, hostDir));
    } catch (err) {
      cleanupDir();
      throw new Error(`无法启动 Docker 沙箱：${err instanceof Error ? err.message : err}`);
    }
    if (started.code !== 0) {
      cleanupDir();
      throw new Error(`Docker 沙箱启动失败：${started.err.trim().slice(0, 300) || `exit ${started.code}`}`);
    }

    const bin = this.o.dockerBin;
    const defaultTimeout = this.o.commandTimeoutSec;
    return {
      cwd: hostDir,
      bashOperations: {
        // Pi 传入的 cwd 是宿主路径，容器内统一使用 /workspace
        exec: (command, _cwd, opts) =>
          new Promise((resolve, reject) => {
            const child = spawn(bin, ['exec', '-i', '-w', CONTAINER_WORKDIR, name, 'bash', '-c', command], {
              stdio: ['ignore', 'pipe', 'pipe'],
            });
            let done = false;
            const finish = (code: number | null) => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              opts.signal?.removeEventListener('abort', onAbort);
              resolve({ exitCode: code });
            };
            const killExec = () => child.kill('SIGKILL');
            const timer = setTimeout(() => {
              killExec();
              opts.onData(Buffer.from(`\n[命令超时 ${opts.timeout ?? defaultTimeout}s，已终止]\n`));
              finish(124);
            }, (opts.timeout ?? defaultTimeout) * 1000);
            const onAbort = () => {
              killExec();
              finish(130);
            };
            if (opts.signal?.aborted) onAbort();
            else opts.signal?.addEventListener('abort', onAbort, { once: true });
            child.stdout.on('data', (d) => opts.onData(d));
            child.stderr.on('data', (d) => opts.onData(d));
            child.on('error', (e) => {
              if (!done) {
                done = true;
                clearTimeout(timer);
                reject(e);
              }
            });
            child.on('close', (code) => finish(code));
          }),
      },
      async dispose() {
        // rm -f 会杀掉容器内所有残留进程
        await run(bin, ['rm', '-f', name]).catch(() => undefined);
        cleanupDir();
      },
    };
  }
}
