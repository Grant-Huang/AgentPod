import { AsyncLocalStorage } from 'node:async_hooks';
import type { TokenUsage } from '../../src/shared/types.ts';
import { TaskAbortedError } from './abort.ts';

interface Hooks {
  grow?(needed: number): void;
  save?(id: string, text: string): void;
  remaining(): number;
  charge(usage: TokenUsage): void;
  stop(error: TaskAbortedError): void;
  extend(ms: number): void;
}

const context = new AsyncLocalStorage<DagBudget>();

export function withDagBudget<T>(budget: DagBudget, run: () => T): T {
  return context.run(budget, run);
}

// Native tool/reading loops share the policy without enabling gateway double charging.
export function nativeBudget() {
  return context.getStore();
}

export function currentDagBudget() {
  const budget = context.getStore();
  return budget?.active ? budget : undefined;
}

export function startDagBudget() {
  const budget = context.getStore();
  if (budget) budget.active = true;
}

// Providers use different tokenizers. Include message framing and keep a margin for CJK.
export function estimateDagInput(text: string) {
  const ascii = text.match(/[\x00-\x7f]/g)?.length ?? 0;
  return Math.ceil(64 + ascii / 2.6 + (text.length - ascii) * 0.9);
}

export class DagBudget {
  active = false;
  reserved = 0;
  keep = 0;
  private readonly hooks: Hooks;
  private waves = 0;

  constructor(hooks: Hooks) {
    this.hooks = hooks;
  }

  planBatch(count: number, concurrency: number) {
    this.waves += Math.ceil(count / concurrency);
    this.hooks.extend(Math.min(900_000, 120_000 + this.waves * 25_000));
  }

  divideAmong(count: number) {
    this.keep = Math.floor(this.hooks.remaining() * (1 - 1 / count));
  }

  private seen = new Set<string>();

  // Only bounded, known work or a new successful result may unlock headroom.
  provision(required: number) {
    const gap = required - this.available();
    if (gap > 0) this.hooks.grow?.(gap);
  }

  progress(text: string, id?: string) {
    if (!text.trim()) return;
    if (id) this.hooks.save?.(id, text);
    const key = text.slice(0, 500);
    if (this.seen.has(key)) return;
    this.seen.add(key);
    if (this.hooks.remaining() < Math.max(4096, this.keep + 4096)) this.hooks.grow?.(4096);
  }

  available() {
    return this.hooks.remaining() - this.reserved - this.keep;
  }

  fail(message: string): never {
    const error = new TaskAbortedError('budget', message);
    this.hooks.stop(error);
    throw error;
  }

  async call<T extends { usage?: TokenUsage; text: string }>(
    input: number, requested: number, invoke: (limit: number) => Promise<T>
  ): Promise<T> {
    if (this.seen.size && !this.keep) this.provision(input + requested);
    const limit = Math.min(requested, this.available() - input);
    if (limit < Math.min(256, requested)) {
      this.fail(`DAG Token 预算不足，预计输入 ${input}，可用 ${this.available()}，已预留 ${this.keep}`);
    }
    // No await between admission and reservation, including concurrent map workers.
    const held = input + limit;
    this.reserved += held;
    try {
      const result = await invoke(limit);
      const usage = result.usage?.totalTokens ? result.usage : { promptTokens: input, completionTokens: limit, totalTokens: held };
      this.hooks.charge(usage);
      if (this.hooks.remaining() >= 0 && this.keep && result.text) this.progress(result.text);
      if (this.hooks.remaining() < 0) this.fail('DAG Token 预算耗尽，已停止后续请求');
      return { ...result, usage };
    } finally {
      this.reserved -= held;
    }
  }
}
