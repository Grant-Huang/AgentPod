import { tokenPolicy } from '../../src/shared/tokenPolicy.ts';
import { DagBudget, withDagBudget, currentDagBudget } from './dagBudget.ts';
import { SEARCH_REUSE_MS, type QueryRecord } from './queryReuse.ts';
import { describePrevious, reusableDraft } from './reuse.ts';
import { runsDurationMs } from '../../src/shared/stepRuntime.ts';
import { sumUsage, estimatedCost } from '../../src/shared/tokenUsage.ts';
import { getDocumentContexts } from '../docParser.ts';
import { chapterBudget, documentOutput, writingPlan } from './documentPlan.ts';
import { matchWriting } from './small/flow.ts';
import { loadFinal, saveFinal, type LatestFinal } from './finalDraft.ts';
import { withRedraw, withRework } from './rework.ts';
import { reusableMaterials } from './materials.ts';
import { pageFinal } from './pageEdit.ts';
import { limitMs, WORLD_TASK_MS, type TimeoutSettings } from '../../src/shared/executionLimits.ts';
import { emptyRouteMetrics } from '../../src/shared/routingReport.ts';
import { errorOutcome, traceStage, withTrace } from '../observability.ts';
import { currentSharedScope, runInSharedScope } from '../sharedResults.ts';
/**
 * TaskManager：Execution 层。
 *
 * - 每次执行有独立 Task ID；每个 Agent Run（含升级/重试）有独立 Run ID；
 * - 任务与 Conversation / Message 关联，事件带序号，支持 SSE 断线重连；
 * - 任务在后台运行，不依赖发起它的 HTTP 请求；客户端离开不会中断；
 * - 并发上限 + 排队；预算（步数/Token/时间）；取消、重试、审批、升级；
 * - 幂等（conversationId + messageId）；审计日志；JSON 持久化与重启后状态恢复。
 */
import path from 'path';
import { isPlainObject, readJsonFile, writeJsonFile } from '../jsonFile.ts';
import type {
  AgentOutputPart,
  AgentRunRecord,
  ExecutionBudget,
  ExecutionState,
  ExecutionTier,
  PiConfig,
  StreamEvent,
  TaskAuditEntry,
  TaskRecord,
} from '../../src/shared/types.ts';
import { TaskAbortedError } from './abort.ts';
import type { AgentRunner, ChatInput } from './runner.ts';

export interface SeqEvent {
  seq: number;
  event: StreamEvent;
}

const TERMINAL: ExecutionState[] = ['completed', 'failed', 'cancelled'];
export const isTerminalState = (s: ExecutionState): boolean => TERMINAL.includes(s);
const ACTIVE: ExecutionState[] = ['queued', 'running', 'awaiting_approval'];
export const isActiveState = (s: ExecutionState): boolean => ACTIVE.includes(s);

const MAX_PERSISTED_TASKS = 200;
const MAX_EVENTS_PER_TASK = 400;

let idCounter = 0;
const newId = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}${(idCounter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export interface CreateTaskParams {
  traceId?: string;
  conversationId: string;
  /** 被本任务取代的旧任务断点（追问合并重做时传入） */
  reuse?: ChatInput['checkpoint'];
  /** 被取代的旧任务留下的查询记录 */
  reusedQueries?: QueryRecord[];
  messageId: string;
  prompt: string;
  tier: ExecutionTier;
  input: ChatInput;
  budget?: Partial<ExecutionBudget>;
  /** 需要人工审批：任务停在 awaiting_approval，批准后才入队 */
  approvalReason?: string;
}

export interface TaskManagerOptions {
  /** 持久化文件；null 表示不落盘（测试） */
  file?: string | null;
  maxConcurrent?: number;
  getRunner: (tier: ExecutionTier) => AgentRunner;
}

/** 生成文档 / 页面产物任务的总超时（毫秒）；只在路由命中产物生成时才替换默认的 3 分钟 */
function artifactTimeoutMs(values?: TimeoutSettings): number {
  const v = Number(process.env.AGENTPOD_NATIVE_ARTIFACT_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? v : limitMs('artifact', values);
}

export function defaultBudget(tier: ExecutionTier, maxSteps: number, pi?: PiConfig, values?: TimeoutSettings): ExecutionBudget {
  const envInt = (k: string, d: number) => {
    const v = Number(process.env[k]);
    return Number.isFinite(v) && v > 0 ? v : d;
  };
  const clamp = (val: number | undefined, min: number, max: number, fallback: number) => {
    if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
    return Math.max(min, Math.min(max, Math.round(val)));
  };
  return tier === 'pi'
    ? {
        maxSteps: clamp(pi?.maxSteps, 1, 100, 50),
        maxTokens: clamp(pi?.maxTokens, 10_000, 5_000_000, envInt('AGENTPOD_PI_MAX_TOKENS', 500_000)),
        timeoutMs: clamp(
          typeof pi?.timeoutMinutes === 'number' ? pi.timeoutMinutes * 60_000 : undefined,
          60_000,
          120 * 60_000,
          envInt('AGENTPOD_PI_TIMEOUT_MS', 30 * 60_000)
        ),
      }
    : {
        maxSteps: Math.max(1, Math.min(8, maxSteps || 4)),
        maxTokens: envInt('AGENTPOD_NATIVE_MAX_TOKENS', 80_000),
        timeoutMs: envInt('AGENTPOD_NATIVE_TIMEOUT_MS', limitMs('native', values)),
      };
}

interface PersistedEntry {
  task: TaskRecord;
  input: ChatInput;
  events: SeqEvent[];
}

/** 有一条读不懂就按损坏处理：悄悄丢掉它，下次保存就永久没了 */
const isTaskFile = (raw: unknown): raw is { entries: PersistedEntry[] } =>
  isPlainObject(raw) &&
  Array.isArray(raw.entries) &&
  raw.entries.every((e) => {
    if (!isPlainObject(e) || !isPlainObject(e.task) || !isPlainObject(e.input) || !Array.isArray(e.events)) return false;
    const t = e.task;
    return (
      ['taskId', 'conversationId', 'messageId', 'state', 'createdAt', 'updatedAt'].every((k) => typeof t[k] === 'string') &&
      [t.runs, t.outputs, t.audit].every(Array.isArray)
    );
  });

/** 任务路由为生成文件、却没有任何文件产出时的失败原因（会展示给用户） */
export const ARTIFACT_MISSING_MESSAGE =
  '本次要求生成文件，但模型没有真正产出文件（未成功调用 create_artifact）。回复正文里的代码块、排版说明或下载链接都不是可下载的产物。请重试，或换用能力更强的模型。';

export function taskFailureCode(detail?: string): string {
  if (detail === ARTIFACT_MISSING_MESSAGE) return 'ARTIFACT_MISSING';
  if (/执行超时|没有(?:开始)?返回(?:新)?内容/.test(detail ?? '')) return 'TIMEOUT';
  if (/预算耗尽/.test(detail ?? '')) return 'BUDGET_EXCEEDED';
  return 'FAILED';
}

/** 业务系统数据不额外落盘：素材和据此提取的断点不写进任务文件，重启后重试会重新取证 */
function persistable(input: ChatInput): ChatInput {
  if (!input.checkpoint?.materials?.docs.some((d) => d.data?.kind === 'world')) return input;
  return { ...input, checkpoint: { docs: input.checkpoint.docs } };
}

export class TaskManager {
  private tasks = new Map<string, TaskRecord>();
  private inputs = new Map<string, ChatInput>();
  /** 各任务查到的数据与从旧任务接过来的数据：只在内存，不落盘（见 queryReuse.ts） */
  private readonly queries = new Map<string, QueryRecord[]>();
  private readonly reusedQueries = new Map<string, QueryRecord[]>();
  private events = new Map<string, SeqEvent[]>();
  private listeners = new Map<string, Set<(e: SeqEvent) => void>>();
  private controllers = new Map<string, AbortController>();
  private idem = new Map<string, string>();
  private queue: string[] = [];
  private running = 0;
  private stateListeners = new Set<(t: TaskRecord) => void>();
  private persistTimer: NodeJS.Timeout | null = null;
  private readonly file: string | null;
  private loaded = false;
  /** 任务记录读不出来或存不下的原因；正常时为 null */
  storageError: string | null = null;
  private readonly maxConcurrent: number;
  private readonly getRunner: (tier: ExecutionTier) => AgentRunner;

  constructor(opts: TaskManagerOptions) {
    this.file = opts.file === undefined ? path.resolve(process.cwd(), '.agentpod_tasks.json') : opts.file;
    this.maxConcurrent = opts.maxConcurrent ?? 4;
    this.getRunner = opts.getRunner;
    this.load();
  }

  // ───────────────────────── 查询 ─────────────────────────
  get(taskId: string): TaskRecord | undefined {
    if (!this.tasks.has(taskId)) this.load();
    return this.tasks.get(taskId);
  }

  /** 本次运行的查询记录；顺带清掉早已过期的旧记录，避免内存一直增长 */
  private openQueryLog(taskId: string): QueryRecord[] {
    for (const map of [this.queries, this.reusedQueries])
      for (const id of map.keys()) {
        const task = this.tasks.get(id);
        if (!task || (isTerminalState(task.state) && Date.now() - Date.parse(task.updatedAt) > SEARCH_REUSE_MS)) map.delete(id);
      }
    const log: QueryRecord[] = [];
    this.queries.set(taskId, log);
    return log;
  }

  /** 被追问取代的旧任务能交给新任务的资料 */
  reuseMaterial(taskId: string): { previous: string; checkpoint?: ChatInput['checkpoint']; queries: QueryRecord[] } {
    const task = this.must(taskId);
    const input = this.inputs.get(taskId);
    return {
      // 旧任务还没产出就又被追问时，沿用它自己收到的上一版资料
      previous: describePrevious(task, this.getEvents(taskId)) || input?.previous || '',
      checkpoint: input?.checkpoint,
      // 旧任务还没开始执行就又被追问时，把它收到的记录原样传下去
      queries: (this.queries.get(taskId)?.length ? this.queries.get(taskId) : this.reusedQueries.get(taskId)) ?? [],
    };
  }

  list(filter?: { conversationId?: string; activeOnly?: boolean }): TaskRecord[] {
    this.load();
    return [...this.tasks.values()]
      .filter((t) => !filter?.conversationId || t.conversationId === filter.conversationId)
      .filter((t) => !filter?.activeOnly || isActiveState(t.state))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** 本会话最近一份交付的文件所依据的定稿；分章文稿用留下的定稿，其他流程交付的单个 HTML 用文件本身，都不是时返回空。final 为空表示已失效 */
  latestFinal(conversationId: string): LatestFinal | undefined {
    const last = this.list({ conversationId }).find((t) => t.outputs.some((o) => o.kind === 'data' && o.name === 'artifact'));
    if (!last) return;
    const input = this.inputs.get(last.taskId);
    return input?.finalId ? { id: input.finalId, prompt: last.prompt, final: loadFinal(input.finalId) }
      : isActiveState(last.state) ? undefined : pageFinal(last, getDocumentContexts(input?.docIds ?? []));
  }

  latestVideo(conversationId: string, isolated: boolean) {
    const last = this.list({ conversationId })[0];
    const input = last && this.inputs.get(last.taskId);
    if (input && (input.enterpriseAssets === 'none') === isolated) return input.videoDocId;
  }

  findByMessage(conversationId: string, messageId: string): TaskRecord | undefined {
    const id = this.idem.get(`${conversationId}:${messageId}`);
    return id ? this.tasks.get(id) : undefined;
  }

  getEvents(taskId: string, afterSeq = 0): SeqEvent[] {
    return (this.events.get(taskId) || []).filter((e) => e.seq > afterSeq);
  }

  onTaskState(cb: (t: TaskRecord) => void): () => void {
    this.stateListeners.add(cb);
    return () => this.stateListeners.delete(cb);
  }

  // ───────────────────────── 创建 / 幂等 ─────────────────────────
  /** 幂等：同一 (conversationId, messageId) 重复创建返回已有任务，不会重复执行 */
  create(p: CreateTaskParams): { task: TaskRecord; created: boolean } {
    const key = `${p.conversationId}:${p.messageId}`;
    const existing = this.idem.get(key);
    if (existing && this.tasks.has(existing)) {
      return { task: this.tasks.get(existing)!, created: false };
    }

    const now = new Date().toISOString();
    const budget: ExecutionBudget = {
      ...defaultBudget(p.tier, p.input.settings?.maxSteps, p.input.settings?.pi, p.input.settings?.timeouts),
      ...(p.budget || {}),
    };
    const policy = p.tier === 'native' && !process.env.AGENTPOD_NATIVE_MAX_TOKENS &&
      (p.input.settings?.tokenPolicy || currentSharedScope()) ? tokenPolicy(p.input.settings?.tokenPolicy) : undefined;
    if (policy && !p.budget?.maxTokens) budget.maxTokens = policy.target;
    // Only a planned soft target may expand an explicit task limit. Sharing is independent of budgeting.
    if (p.tier === 'native' && !process.env.AGENTPOD_NATIVE_MAX_TOKENS && policy?.mode !== 'strict'
      && (!p.budget?.maxTokens || p.budget.softTokens === budget.maxTokens)) {
      budget.softTokens = budget.maxTokens;
      budget.hardTokens = p.budget?.hardTokens ?? policy?.cap ?? budget.maxTokens * 2;
    } else {
      delete budget.softTokens;
      delete budget.hardTokens;
    }
    const brief = p.prompt.replace(/\s+/g, ' ').trim();
    const task: TaskRecord = {
      taskId: newId('task'),
      traceId: p.traceId,
      routeMetrics: p.traceId ? emptyRouteMetrics() : undefined,
      routeQueuedAt: p.approvalReason ? undefined : now,
      conversationId: p.conversationId,
      messageId: p.messageId,
      title: brief.length > 40 ? `${brief.slice(0, 40)}…` : brief,
      prompt: p.prompt,
      tier: p.tier,
      state: p.approvalReason ? 'awaiting_approval' : 'queued',
      budget,
      runs: [],
      createdAt: now,
      updatedAt: now,
      outputs: [],
      audit: [],
      tokens: 0,
      lastEventSeq: 0,
      approval: p.approvalReason ? { reason: p.approvalReason } : undefined,
    };
    this.tasks.set(task.taskId, task);
    const input = { ...p.input, compare: currentSharedScope() };
    // 沿用定稿的任务自带断点
    if (!input.checkpoint && input.enterpriseAssets !== 'none' && documentOutput(input.prompt)) {
      const docs = getDocumentContexts(input.docIds ?? []);
      if (docs.reduce((n, d) => n + d.fullText.length, 0) > 14000 ||
          (p.tier === 'native' && writingPlan(input.prompt, docs, input.workbookId ? 1 : 0, input.settings.maxSteps)))
        input.checkpoint = { docs };
    }
    // 追问合并重做：新任务仍是分章写作时，带上旧任务的通读要点与章节
    if (input.checkpoint && p.reuse && p.tier === 'native') {
      input.checkpoint.materials = reusableMaterials(p.reuse.materials, input.prompt);
      input.checkpoint.stated = p.reuse.stated;
      const draft = reusableDraft(p.reuse, input.checkpoint);
      if (draft) input.checkpoint.draft = draft;
    }
    this.inputs.set(task.taskId, input);
    if (p.reusedQueries?.length) this.reusedQueries.set(task.taskId, p.reusedQueries);
    this.events.set(task.taskId, []);
    this.idem.set(key, task.taskId);
    this.audit(task, 'direct', 'task_created', `tier=${p.tier}`);

    if (task.state === 'awaiting_approval') {
      this.audit(task, 'system', 'awaiting_approval', p.approvalReason);
      this.pushEvent(task, { type: 'approval_required', taskId: task.taskId, reason: p.approvalReason! });
      this.pushUpdate(task, p.approvalReason);
    } else {
      this.pushUpdate(task, '已排队');
      this.enqueue(task.taskId);
    }
    this.schedulePersist();
    return { task, created: true };
  }

  // ───────────────────────── 审批 / 取消 / 重试 ─────────────────────────
  decideApproval(taskId: string, approved: boolean): TaskRecord {
    const task = this.must(taskId);
    if (task.state !== 'awaiting_approval') throw new Error(`任务不在待审批状态（当前: ${task.state}）`);
    task.approval = { ...(task.approval || { reason: '' }), approved, decidedAt: new Date().toISOString() };
    this.audit(task, 'user', approved ? 'approved' : 'rejected');
    if (approved) {
      task.routeQueuedAt = new Date().toISOString();
      this.setState(task, 'queued', '审批通过，已排队');
      this.enqueue(taskId);
    } else {
      this.setState(task, 'cancelled', '审批被拒绝');
    }
    return task;
  }

  cancel(taskId: string, by: TaskAuditEntry['actor'] = 'user'): TaskRecord {
    const task = this.must(taskId);
    if (isTerminalState(task.state)) return task;
    this.audit(task, by, 'cancel_requested');
    if (by === 'user') task.routeUserCancelled = true;
    this.queue = this.queue.filter((id) => id !== taskId);
    const ctrl = this.controllers.get(taskId);
    // 先落终态再通知 Runner：之后 Runner 仍在发的事件会被丢弃
    this.closeOpenRun(task, 'cancelled', '用户取消');
    this.setState(task, 'cancelled', '已取消');
    ctrl?.abort(new TaskAbortedError('cancelled'));
    return task;
  }

  /** 失败/取消/被中断的任务可重试：复用原输入，产生新的 Agent Run。带 rework 时按意见只改点到的章，带 redraw 时只重画指定的图，已完成的也可以 */
  retry(taskId: string, changes: { rework?: unknown; redraw?: unknown } = {}): TaskRecord {
    const { rework, redraw } = changes;
    const editing = rework !== undefined || redraw !== undefined;
    if (rework !== undefined && redraw !== undefined) throw new Error('rework 和 redraw 一次只能用一种');
    const task = this.must(taskId);
    const kept = this.inputs.get(taskId);
    if (editing && kept?.exportAs) throw new Error('这个任务只是导出，请对写出文稿的那个任务返修');
    if (editing && kept && ['failed', 'cancelled', 'completed'].includes(task.state)) {
      // 按章返修：交付过的从定稿接着改，没交付的从断点接着改；意见不合格时什么都不动
      const from = kept.checkpoint ?? (kept.finalId ? loadFinal(kept.finalId)?.checkpoint : undefined);
      const draft = redraw !== undefined ? withRedraw(from?.draft, redraw) : withRework(from?.draft, rework);
      kept.checkpoint = { ...from!, draft };
    } else if (!['failed', 'cancelled'].includes(task.state)) throw new Error(`仅失败或已取消的任务可重试（当前: ${task.state}）`);
    if (!this.inputs.has(taskId)) throw new Error('缺少原始输入，无法重试');
    const input = this.inputs.get(taskId)!;
    input.attemptStartTokens = task.tokens;
    if (task.budget.softTokens) task.budget.maxTokens = task.budget.softTokens;
    task.error = undefined;
    task.interrupted = false;
    this.audit(task, 'user', 'retry');
    task.routeRetries = (task.routeRetries ?? 0) + 1;
    task.routeQueuedAt = new Date().toISOString();
    this.setState(task, 'queued', input.checkpoint ? '已从长文档断点重新排队' : '已重新排队');
    this.enqueue(taskId);
    return task;
  }

  // ───────────────────────── 订阅 / 跟随 ─────────────────────────
  /** 先回放 seq>afterSeq 的历史事件，再接收实时事件。返回取消订阅函数。 */
  subscribe(taskId: string, afterSeq: number, cb: (e: SeqEvent) => void): () => void {
    for (const e of this.getEvents(taskId, afterSeq)) cb(e);
    let set = this.listeners.get(taskId);
    if (!set) this.listeners.set(taskId, (set = new Set()));
    set.add(cb);
    return () => set!.delete(cb);
  }

  /**
   * 将任务事件转发给 emit，直到任务终态 / 进入待审批(stopOnApproval) / 客户端断开(signal)。
   * 客户端断开只会停止转发，不会影响任务本身。
   */
  follow(
    taskId: string,
    opts: { afterSeq?: number; stopOnApproval?: boolean; signal?: AbortSignal; emit: (e: SeqEvent) => void }
  ): Promise<void> {
    return new Promise((resolve) => {
      let unsub: (() => void) | null = null;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        unsub?.();
        opts.signal?.removeEventListener('abort', finish);
        resolve();
      };
      const check = () => {
        const t = this.tasks.get(taskId);
        if (!t) return finish();
        if (isTerminalState(t.state)) return finish();
        if (opts.stopOnApproval && t.state === 'awaiting_approval') return finish();
      };
      if (opts.signal?.aborted) return finish();
      opts.signal?.addEventListener('abort', finish, { once: true });
      // 回放历史事件时不能逐条判断“是否结束”：check() 看的是任务的当前状态，
      // 对已结束的任务从头回放，会在第一条 task_update 就提前收尾，后面的产出和完成帧全丢。
      // 所以回放阶段只管转发，回放完再统一判断一次；之后的实时事件才逐条判断。
      let replaying = true;
      unsub = this.subscribe(taskId, opts.afterSeq ?? 0, (e) => {
        if (settled) return;
        opts.emit(e);
        if (!replaying && e.event.type === 'task_update') check();
      });
      replaying = false;
      // 回放阶段就已结束时 finish 看不到 unsub，这里补一次清理，避免监听器泄漏
      if (settled) unsub();
      else check();
    });
  }

  // ───────────────────────── 内部：队列与执行 ─────────────────────────
  private enqueue(taskId: string) {
    this.queue.push(taskId);
    queueMicrotask(() => this.pump());
  }

  private pump() {
    while (this.running < this.maxConcurrent && this.queue.length > 0) {
      const id = this.queue.shift()!;
      const task = this.tasks.get(id);
      if (!task || task.state !== 'queued') continue;
      this.running++;
      if (task.traceId) task.routeMetrics ??= emptyRouteMetrics();
      runInSharedScope(this.inputs.get(id)?.compare, () =>
        task.traceId ? withTrace(task.traceId, () => this.execute(task), task.routeMetrics) : this.execute(task))
        .catch((err) => {
          // execute 自身已处理所有预期错误；这里只兜底，避免未处理的 rejection
          this.finalize(task, 'failed', err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          this.running--;
          this.pump();
        });
    }
  }

  private async execute(task: TaskRecord): Promise<void> {
    const input = this.inputs.get(task.taskId)!;
    if (task.routeQueuedAt) {
      task.routeQueueMs = (task.routeQueueMs ?? 0) + Math.max(0, Date.now() - Date.parse(task.routeQueuedAt));
      task.routeQueuedAt = undefined;
    }
    this.setState(task, 'running', '开始执行');

    const checkpoint = input.checkpoint;
    const saveDraft = (content: string) => {
      if (!checkpoint || !content || content.length > 512000 || isTerminalState(task.state)) return;
      checkpoint.draft = content;
      this.schedulePersist();
    };
    let handoff = [input.handoff, checkpoint?.notes].filter(Boolean).join('\n') || undefined;
    // 最多允许一次 Native→Pi 升级，避免来回升级
    for (let attempt = 0; attempt < 2; attempt++) {
      const runner = this.getRunner(task.tier);
      const run: AgentRunRecord = {
        runId: newId('run'),
        tier: task.tier,
        state: 'running',
        startedAt: new Date().toISOString(),
        tokens: 0,
      };
      task.runs.push(run);
      this.audit(task, task.tier, 'run_started', run.runId);

      const ctrl = new AbortController();
      this.controllers.set(task.taskId, ctrl);
      const runStartedMs = Date.now();
      let timer: NodeJS.Timeout | undefined;
      /** 以本次运行开始时刻为起点，在 totalMs 处触发总超时 */
      const armTimeout = (totalMs: number) => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(
          () => ctrl.abort(new TaskAbortedError('timeout', `执行超时（>${Math.round(task.budget.timeoutMs / 1000)}s）`)),
          Math.max(0, totalMs - (Date.now() - runStartedMs))
        );
        timer.unref?.();
      };
      armTimeout(task.budget.timeoutMs);

      const partial = new Map<string, string>();
      const dag = new DagBudget({
        save: (id, text) => { if (text.trim() && partial.size < 100) partial.set(id, text.slice(0, 900)); },
        grow: needed => {
          const b = task.budget;
          if (!b.softTokens || !b.hardTokens || ctrl.signal.aborted) return;
          const next = Math.min(b.hardTokens, b.maxTokens + Math.max(Math.ceil(b.softTokens / 4), Math.ceil(needed)));
          if (next <= b.maxTokens) return;
          b.maxTokens = next;
          this.pushUpdate(task, '有效进展或已知分片需求，弹性预算增加至 ' + next + ' Token，硬上限 ' + b.hardTokens);
        },
        remaining: () => task.budget.maxTokens - task.tokens + (input.attemptStartTokens ?? 0),
        charge: usage => {
          run.usage = sumUsage(run.usage, usage);
          run.tokens += usage.totalTokens;
          task.tokens += usage.totalTokens;
          this.schedulePersist();
        },
        stop: error => ctrl.abort(error),
        extend: ms => {
          if (task.tier !== 'native' || process.env.AGENTPOD_NATIVE_TIMEOUT_MS || input.settings?.timeouts?.native
            || ![limitMs('native'), WORLD_TASK_MS].includes(task.budget.timeoutMs) && task.budget.timeoutMs !== plannedTimeout
            || ms <= task.budget.timeoutMs) return;
          plannedTimeout = task.budget.timeoutMs = ms;
          armTimeout(ms);
        },
      });
      let plannedTimeout = 0;
      let sawError: string | null = null;
      // 本次运行是否被路由为“生成文件”，以及是否真的产出过文件（用于结束时的后置条件检查）
      let routedToArtifact = false;
      let sawArtifact = false;
      const emit = (ev: StreamEvent) => {
        if (ev.type === 'error') sawError = ev.message;
        if (ev.type === 'artifact') sawArtifact = true;
        // 以最后一次路由为准：取材后发现材料不够、停下来问人时会改成普通回答
        if (ev.type === 'route') routedToArtifact = ev.intent === 'artifact_creation';
        // 路由确定是“生成文档/页面产物”后，只对这一类放宽总超时：长输出是慢但健康的，
        // 真正卡死的请求由模型调用层的“无响应超时”单独、更早地中止，不靠总超时兜底。
        if (ev.type === 'route' && ev.intent === 'artifact_creation' && task.tier === 'native') {
          let extended = artifactTimeoutMs(input.settings?.timeouts);
          // 分章长文按章节数再放宽；环境变量或设置页里显式给过超时的，以显式值为准
          if (!process.env.AGENTPOD_NATIVE_ARTIFACT_TIMEOUT_MS && !input.settings?.timeouts?.artifact) {
            const docs = input.checkpoint?.docs ?? [];
            const tables = input.workbookId ? 1 : 0;
            const plan = matchWriting(input.settings, { prompt: input.prompt, docs, tables, maxSteps: input.settings.maxSteps,
              disabled: input.enterpriseAssets === 'none' || input.settings.disableDag })?.plan
              ?? writingPlan(input.prompt, docs, tables, input.settings.maxSteps);
            if (plan) extended = Math.max(extended, chapterBudget(plan).timeoutMs);
          }
          if (extended > task.budget.timeoutMs) {
            task.budget.timeoutMs = extended;
            armTimeout(extended);
          }
        }
        if (!dag.active && ev.type === 'tool_result' && ev.ok && !ev.blockedWrite && !ctrl.signal.aborted) {
          dag.progress(JSON.stringify([ev.tool, ev.sql, ev.rowCount, ev.previewRows]).slice(0, 800));
        }
        this.record(task, run, ev, ctrl);
      };

      try {
        const result = await traceStage('task.run', () =>
          withDagBudget(dag, () => runner.run({ task, runId: run.runId, input, emit, signal: ctrl.signal, handoff, saveDraft,
            reusedQueries: this.reusedQueries.get(task.taskId), queryLog: this.openQueryLog(task.taskId) })),
        { tier: run.tier, runId: run.runId, taskId: task.taskId }, (response) => {
          if (ctrl.signal.aborted) return errorOutcome(ctrl.signal.reason);
          if (response.outcome === 'upgrade') return { outcome: 'ok', code: 'UPGRADE' };
          const failure = sawError || (routedToArtifact && !sawArtifact ? ARTIFACT_MISSING_MESSAGE : undefined);
          if (!failure) return { outcome: 'ok' };
          const code = taskFailureCode(failure);
          return { outcome: code === 'TIMEOUT' ? 'timeout' : 'error', code };
        });
        if (isTerminalState(task.state)) return; // 已被取消
        if (ctrl.signal.aborted) throw ctrl.signal.reason;
        if (result.outcome === 'upgrade') {
          run.state = 'cancelled';
          run.endedAt = new Date().toISOString();
          run.reason = `升级到 ${result.to}: ${result.reason}`;
          this.audit(task, task.tier, 'upgrade', result.reason);
          task.routeTransitions = [...new Set([...(task.routeTransitions ?? []), 'native_to_pi' as const])];
          handoff = [handoff, result.handoff].filter(Boolean).join('\n\n') || undefined;
          task.tier = result.to;
          // 升级后用 Pi 的预算（保留用户配置的 Pi 参数）
          task.budget = defaultBudget(result.to, input.settings?.maxSteps, input.settings?.pi, input.settings?.timeouts);
          this.pushUpdate(task, `升级到 ${result.to.toUpperCase()}：${result.reason}`);
          continue;
        }
        if (sawError) {
          this.finalize(task, 'failed', sawError);
        } else if (routedToArtifact && !sawArtifact) {
          // 后置条件（issue #235 / #238）：任务被路由为“生成文件”，却没有任何文件产出。
          // 小模型常把 SVG 写成正文代码块、只写排版说明或编造下载链接后就“正常结束”，
          // 这不能当作完成：由代码判定失败，用户据此重试或换更强的模型。
          const msg = ARTIFACT_MISSING_MESSAGE;
          this.pushEvent(task, { type: 'error', message: msg });
          this.finalize(task, 'failed', msg);
        } else {
          this.finalize(task, 'completed');
        }
        return;
      } catch (err) {
        if (isTerminalState(task.state)) return;
        if (ctrl.signal.aborted && ctrl.signal.reason instanceof TaskAbortedError) err = ctrl.signal.reason;
        if (err instanceof TaskAbortedError) {
          if (task.tier === 'native' && (err.reason === 'budget' || err.reason === 'timeout')) {
            const savedDraft = input.checkpoint?.draft;
            // Internal chapter checkpoints contain JSON, not user-facing prose.
            const draft = savedDraft?.startsWith('chapters-v1\n') ? undefined : savedDraft;
            const content = task.outputs.some(p => p.kind === 'text' && p.text.trim()) ? ''
              : draft?.slice(0, 12000) || [...partial].sort().map(([id, text]) => id + ' · ' + text).join('\n\n').slice(0, 12000);
            const delta = '\n\n> ' + (err.reason === 'budget' ? '预算不足' : '任务超时') +
              '，未完成最终汇总。' + (content ? '以下为部分材料，尚未全局核对。\n\n' + content : '仅保留已输出内容。');
            const ev = { type: 'text_delta' as const, delta };
            this.collectPart(task, ev);
            this.pushEvent(task, ev);
          }
          if (err.reason === 'cancelled') this.finalize(task, 'cancelled', '已取消');
          else if (err.reason === 'timeout') this.finalize(task, 'failed', err.message);
          else if (err.reason === 'budget') this.finalize(task, 'failed', err.message);
          else this.finalize(task, 'failed', err.message);
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          this.pushEvent(task, { type: 'error', message: msg });
          this.finalize(task, 'failed', msg);
        }
        return;
      } finally {
        if (timer) clearTimeout(timer);
        this.controllers.delete(task.taskId);
      }
    }
    // 只有「升级后的 Run 又请求升级」才会走到这里
    this.finalize(task, 'failed', '升级后仍无法完成（已达升级次数上限）');
  }

  /** 统一事件入口：打序号、归并输出部件、Token 计量、预算检查、分发 */
  private record(task: TaskRecord, run: AgentRunRecord, ev: StreamEvent, ctrl: AbortController) {
    if (isTerminalState(task.state)) return; // 取消后迟到的事件丢弃

    // Token 计量：done 事件携带整轮权威总量；其余按增量累加
    const usage =
      ev.type === 'route' || ev.type === 'step_done' || ev.type === 'tool_result' ? ev.usage : undefined;
    if (ev.type === 'done' && ev.usage) {
      if (ev.usage.totalTokens >= run.tokens) run.usage = ev.usage;
      const delta = Math.max(0, ev.usage.totalTokens - run.tokens);
      run.tokens += delta;
      task.tokens += delta;
    } else if (usage?.totalTokens && !currentDagBudget()) {
      run.usage = sumUsage(run.usage, usage);
      run.tokens += usage.totalTokens;
      task.tokens += usage.totalTokens;
    }

    const input = this.inputs.get(task.taskId)!;
    if (run.tier === 'pi' && run.usage) run.piCost = estimatedCost(run.usage, input.settings.pi?.prices);
    const used = task.tokens - (input.attemptStartTokens ?? 0);
    if (input.checkpoint && ev.type === 'text_delta') {
      input.checkpoint.notes = ((input.checkpoint.notes || '') + ev.delta).slice(-3000);
    }
    if (ev.type === 'step_done' && usage) {
      if (input.checkpoint) this.schedulePersist();
      const pi = run.tier === 'pi' ? input.settings.pi : undefined;
      const cost = run.usage && estimatedCost(run.usage, pi?.prices);
      const cap = pi?.maxCost;
      const overCost = cost !== undefined && typeof cap === 'number' && cap > 0 && cost >= cap;
      if (overCost && !ctrl.signal.aborted) ctrl.abort(new TaskAbortedError('budget', 'Pi 预估费用预算耗尽（' + cost.toFixed(6) + '/' + cap + '）'));
      const over = used > task.budget.maxTokens || overCost;
      ev = { ...ev, cumulativeUsage: this.taskUsage(task), ok: over ? false : ev.ok,
        budget: { used, limit: task.budget.maxTokens, cost },
        detail: [ev.detail, overCost ? '费用预算耗尽' : over ? 'Token 预算耗尽' : ''].filter(Boolean).join(' · ') };
    }
    if (task.routeMetrics) {
      if (ev.type === 'route') {
        task.routeIntent = ev.intent;
        task.routeSkillCount = ev.matchedSkills?.length ?? 0;
        task.routeBuiltinSkills = ev.matchedBuiltinSkills;
      } else if (ev.type === 'tool_call') task.routeMetrics.toolCalls++;
      else if (ev.type === 'tool_result') task.routeMetrics.toolMs += ev.durationMs;
      else if (ev.type === 'artifact') task.routeMetrics.artifacts++;
      else if (ev.type === 'escalation') {
        task.routeTransitions = [...new Set([...(task.routeTransitions ?? []), ev.reason])];
      }
    }

    this.collectPart(task, ev);
    this.pushEvent(task, ev);

    if (used > task.budget.maxTokens && !ctrl.signal.aborted) {
      ctrl.abort(
        new TaskAbortedError('budget', `Token 预算耗尽（${used}/${task.budget.maxTokens}）`)
      );
    }
  }

  /** 把现有事件映射为统一输出部件，供三条执行路径共用同一份结构 */
  private collectPart(task: TaskRecord, ev: StreamEvent) {
    const parts: AgentOutputPart[] = task.outputs;
    if (ev.type === 'text_delta') {
      const last = parts[parts.length - 1];
      if (last?.kind === 'text') last.text += ev.delta;
      else parts.push({ kind: 'text', text: ev.delta });
    } else if (ev.type === 'a2ui_surface') {
      parts.push({ kind: 'ui', surface: ev.surface });
    } else if (ev.type === 'artifact') {
      parts.push({ kind: 'data', name: 'artifact', payload: ev.artifact });
    } else if (ev.type === 'sources') {
      parts.push({ kind: 'data', name: 'sources', payload: ev.items });
    } else if (ev.type === 'evidence_manifest') {
      // 成稿后的清单替换写作前的那份
      const part = { kind: 'data' as const, name: 'evidence_manifest', payload: ev.manifest };
      const at = parts.findIndex((o) => o.kind === 'data' && o.name === part.name);
      if (at < 0) parts.push(part);
      else parts[at] = part;
    }
  }

  private closeOpenRun(task: TaskRecord, state: ExecutionState, reason?: string) {
    const run = task.runs[task.runs.length - 1];
    if (run && !run.endedAt) {
      run.state = state;
      run.endedAt = new Date().toISOString();
      if (reason) run.reason = reason;
    }
  }

  private finalize(task: TaskRecord, state: ExecutionState, detail?: string) {
    if (isTerminalState(task.state)) return;
    if (state === 'failed') {
      task.error = detail;
      const elapsedMs = Math.max(0, Date.now() - Date.parse(task.createdAt));
      console.warn(
        `[tasks] task=${task.taskId} tier=${task.tier} state=failed elapsedMs=${elapsedMs} tokens=${task.tokens} :: ${detail || '未知原因'}`
      );
    }
    const input = this.inputs.get(task.taskId);
    if (input?.checkpoint) {
      if (state === 'completed') {
        // 导出任务更新原来那份（补上了演示页等），写作和局部修改留下新的一份
        input.finalId = saveFinal(input, input.exportAs && !input.editFinal ? input.finalId : undefined) ?? input.finalId;
        delete input.checkpoint;
      }
      else if (state === 'failed') {
        detail = (detail || '任务失败') + (input.checkpoint.draft ? '。部分草稿已保存，重试可继续' : '。已保存材料断点，重试可继续');
        task.error = detail;
      }
    }
    this.closeOpenRun(task, state, detail);
    this.setState(task, state, detail);
  }

  private setState(task: TaskRecord, state: ExecutionState, detail?: string) {
    task.state = state;
    task.updatedAt = new Date().toISOString();
    this.audit(task, 'system', `state:${state}`, detail);
    this.pushUpdate(task, detail);
    for (const cb of this.stateListeners) {
      try {
        cb(task);
      } catch {
        /* 监听器异常不得影响任务 */
      }
    }
    this.schedulePersist();
  }

  private taskUsage(task: TaskRecord) {
    return task.runs.reduce((sum, r) => r.usage ? sumUsage(sum, r.usage) : sum,
      this.inputs.get(task.taskId)?.directUsage);
  }

  private pushUpdate(task: TaskRecord, detail?: string) {
    this.pushEvent(task, {
      type: 'task_update',
      usage: this.taskUsage(task),
      taskId: task.taskId,
      state: task.state,
      tier: task.tier,
      detail,
      tokens: task.tokens,
      durationMs: isTerminalState(task.state) ? runsDurationMs(task.runs) : undefined,
    });
  }

  private pushEvent(task: TaskRecord, event: StreamEvent) {
    const seq = ++task.lastEventSeq;
    const entry: SeqEvent = { seq, event };
    const list = this.events.get(task.taskId)!;
    list.push(entry);
    // 内存中保留的事件上限，防止长任务无限增长；断线重连只能回放保留部分
    if (list.length > MAX_EVENTS_PER_TASK * 2) list.splice(0, list.length - MAX_EVENTS_PER_TASK);
    for (const cb of [...(this.listeners.get(task.taskId) || [])]) {
      try {
        cb(entry);
      } catch {
        /* 订阅者（如已断开的 SSE）异常不得影响任务 */
      }
    }
  }

  private audit(task: TaskRecord, actor: TaskAuditEntry['actor'], action: string, detail?: string) {
    task.audit.push({ at: new Date().toISOString(), actor, action, detail });
    if (task.audit.length > 200) task.audit.splice(0, task.audit.length - 200);
  }

  private must(taskId: string): TaskRecord {
    const t = this.tasks.get(taskId);
    if (!t) throw new Error(`任务不存在: ${taskId}`);
    return t;
  }

  // ───────────────────────── 持久化与恢复 ─────────────────────────
  private schedulePersist() {
    if (!this.file || this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistNow();
    }, 300);
    this.persistTimer.unref?.();
  }

  persistNow() {
    if (this.persistTimer) { clearTimeout(this.persistTimer); this.persistTimer = null; }
    this.load(); // 记录文件还是坏的就不保存，任务照常在内存里运行
    if (!this.file || !this.loaded) return;
    const entries: PersistedEntry[] = this.list()
      .slice(0, MAX_PERSISTED_TASKS)
      .map((task) => ({
        task,
        input: persistable(this.inputs.get(task.taskId)!),
        events: (this.events.get(task.taskId) || []).slice(-MAX_EVENTS_PER_TASK),
      }));
    try {
      writeJsonFile(this.file, '任务记录', { version: 1, entries }, 0);
      this.storageError = null;
    } catch (err) {
      this.reportStorageError(err); // 任务已经在跑，不能撤回；下次状态变化时会再存一次
    }
  }

  /** 记下原因供接口返回；同一原因只写一次日志 */
  private reportStorageError(err: unknown) {
    const message = err instanceof Error ? err.message : '任务记录读写失败';
    if (message !== this.storageError) console.warn(`[tasks] ${message}；任务照常执行，但重启后会丢失`);
    this.storageError = message;
  }

  /**
   * 读入历史任务，只在成功后标记完成。文件损坏时不当成“没有历史”，也不覆盖原件；
   * 之后每次查询和保存都会重试，修好文件后无需重启，期间新建的任务会一并保留。
   */
  private load() {
    if (this.loaded) return;
    let entries: PersistedEntry[] = [];
    try {
      if (this.file) entries = readJsonFile(this.file, '任务记录', isTaskFile)?.entries ?? [];
    } catch (err) {
      this.reportStorageError(err);
      return;
    }
    this.loaded = true;
    this.storageError = null;
    let recoveredAny = false;
    for (const { task, input, events } of entries) {
      this.tasks.set(task.taskId, task);
      this.inputs.set(task.taskId, input);
      this.events.set(task.taskId, events);
      // 文件损坏期间同一条消息可能已重新执行：以新任务为准
      const key = `${task.conversationId}:${task.messageId}`;
      if (!this.idem.has(key)) this.idem.set(key, task.taskId);
      // 重启时没有存活的 Runner：queued/running 的任务只能标记为被中断，由用户决定重试
      if (task.state === 'queued' || task.state === 'running') {
        recoveredAny = true;
        task.interrupted = true;
        this.closeOpenRun(task, 'failed', '服务重启导致中断');
        task.error = '服务重启导致任务中断，可点击重试';
        this.audit(task, 'system', 'interrupted_by_restart');
        task.state = 'failed';
        task.updatedAt = new Date().toISOString();
        this.pushUpdate(task, task.error);
      }
    }
    if (recoveredAny) this.schedulePersist();
  }
}
