import { QueryResolution } from '../world/queryResolution.ts';
import { SeriesEvidence } from './seriesEvidence.ts';
/** 一次 Native 运行里会变化的全部状态，以及改变模型档位、累计用量的方法。各阶段只通过它交换进度。 */
import { sumUsage } from '../../src/shared/tokenUsage.ts';
import type {
  GatewaySettings,
  GroundSource,
  ModelEndpointConfig,
  ModelTokenRecord,
  StreamEvent,
  TokenUsage,
} from '../../src/shared/types.ts';
import { prepareReuse } from '../exec/queryReuse.ts';
import type { GatewayTurnMessage } from '../gateway.ts';
import { GapEvidenceCollector, ReferenceLedger } from '../world/index.ts';
import { SnapshotLedger } from '../world/snapshotLedger.ts';
import { TimeSliceLedger } from '../world/timeSliceLedger.ts';

/** 查询结果的一行 */
export type SqlRow = Record<string, string | number | null>;

export class HarnessRun {
  private readonly settings: GatewaySettings;
  private readonly emit: (ev: StreamEvent) => void;

  // ── 模型档位 ──
  /**
   * Native 起步模型：单独配置了 native 就用它，否则沿用轻量档。
   * 档位仍记为 lightweight（思考默认关闭、本地地址按轻量档解析，35B 例外见 localAddressTier）。
   */
  readonly baseEndpoint: ModelEndpointConfig;
  activeTier: 'lightweight' | 'escalation' = 'lightweight';
  activeEndpoint: ModelEndpointConfig;
  escalated = false;
  /** 升级后的强模型本身不可用（如已下线 → 404）时，最多回退到轻量端点重试一次 */
  fellBackToLightweight = false;

  // ── 用量 ──
  readonly totalUsage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  private readonly breakdownMap = new Map<string, ModelTokenRecord>();

  // ── 步数与对话 ──
  readingCalls = 0;
  stepCount = 0;
  conversation: GatewayTurnMessage[] = [];
  finalAnswerText = '';

  // ── 表格查询 ──
  sqlErrorCount = 0;
  sqlExecutions = 0;
  readonly failedSqlLog: string[] = [];
  lastSqlRows: SqlRow[] = [];
  lastSqlColumns: string[] = [];
  lastSqlQuery: string | undefined;

  // ── 已经交付的东西 ──
  emittedSurface = false;
  /** 看板参数写坏过：这轮不再提供看板工具，改在正文里写组合看板 */
  boardFailed = false;
  /** 步数用完、数据已查到、看板还没出：多走一步只出看板。它代替最后单独写总结的那次调用，不增加调用次数 */
  boardStep = false;
  emittedArtifact = false;
  emittedPptx = false;
  nudgedPptx = false;
  emittedInsightSummary = '';
  emittedSuggestions: string[] = [];
  collectedSources: GroundSource[] = [];

  // ── 外部系统（世界） ──
  /** 本轮分析里的世界调用证据：record_gap 要拿它核对"是不是真的查过、真的读不到" */
  readonly gapEvidence = new GapEvidenceCollector();
  /** world_query 的引用记录：只在这一次分析内有效（不持久化）；引用型参数只认本次分析里真正返回过的值 */
  readonly inputFactors = new Map<ModelEndpointConfig, number>();
  readonly queryResolution = new QueryResolution();
  readonly series = new SeriesEvidence();
  readonly componentReads:import('../componentBinding.ts').ComponentRead[]=[];
  readonly worldRefs = new ReferenceLedger();
  /** 试算快照账本：世界按「产出快照的命名查询」返回的快照只存这里，模型只拿引用（见 docs/SCENARIO_SNAPSHOT_CONTRACT.md） */
  routeDiagram?: import('../../src/shared/diagramLayout.ts').DiagramSpec;
  readonly worldSnapshots = new SnapshotLedger();
  readonly worldTimeSlices = new TimeSliceLedger();
  readonly calendarStops = new Set<string>();
  /** 本次分析里是否真的调用过世界工具；以及是否已对"只写计划不执行"重提示过（最多一次） */
  worldToolCalled = false;
  /** 代码已读到达成数据的班次名，用来判断回答有没有漏掉工厂部分 */
  readonly prefetchedShifts: string[] = [];
  worldReadAttempted = false;
  /** 至少一次业务读取成功：之后回答里的数值才可能有依据 */
  worldReadOk = false;
  /** 代码已查明问到的日子都没有可读的班次：写明是哪几天、为什么。此时回答里不该有产量 */
  noShiftNote = '';
  /** 卡片指出能取到必填参数的查询：有它就不必向用户要产线、班次这些值 */
  parameterSource = '';
  /** 新闻已由代码检索成功（同时问新闻和工厂，或模型没有检索就作答） */
  newsSearched = false;
  /** 代码已经替模型检索过一次新闻，不论成败 */
  newsSearchTried = false;
  /** 已提醒过一次“先检索再写新闻” */
  newsNudged = false;
  /** 因参数有误没读成、之后也没补读成功的查询（操作 ID） */
  readonly unfinishedReads = new Set<string>();
  /** 各步发给模型的进度，按当时的最后一条消息记录；记下后不再改，保持请求前缀不变 */
  readonly statusNotes = new WeakMap<object, string>();
  planNudged = false;
  deviceStage: 'list' | 'describe' | 'read' | 'present' = 'list';

  constructor(settings: GatewaySettings, emit: (ev: StreamEvent) => void) {
    this.settings = settings;
    this.emit = emit;
    this.baseEndpoint = settings.native?.modelId?.trim() ? settings.native : settings.lightweight;
    this.activeEndpoint = this.baseEndpoint;
  }

  /** 沿用旧任务查到的数据（追问合并重做） */
  adoptReused(reused: Awaited<ReturnType<typeof prepareReuse>>): void {
    this.lastSqlRows = reused.sql?.rows ?? [];
    this.lastSqlColumns = reused.sql?.columns ?? [];
    this.lastSqlQuery = reused.sql?.query;
    this.collectedSources = [...reused.sources];
    this.worldToolCalled = reused.usedWorld;
    this.worldReadAttempted = reused.usedWorld;
    this.worldReadOk = reused.usedWorld;
  }

  readonly recordUsage = (
    endpoint: ModelEndpointConfig,
    tier: 'lightweight' | 'escalation',
    usage?: TokenUsage
  ) => {
    if (!usage) return;
    Object.assign(this.totalUsage, sumUsage(this.totalUsage, usage));
    const key = `${endpoint.provider}:${endpoint.modelId}:${tier}`;
    const existing = this.breakdownMap.get(key) || {
      provider: endpoint.provider,
      modelId: endpoint.modelId,
      tier,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      calls: 0,
    };
    Object.assign(existing, sumUsage(existing, usage));
    existing.calls += 1;
    this.breakdownMap.set(key, existing);
  };

  /** 熔断升级到强模型；已升级、未开启自动升级或两档是同一模型时不升级，返回 false */
  tryEscalate(
    triggerReason: 'sql_error_threshold' | 'step_budget_exceeded' | 'provider_error',
    detail: string
  ): boolean {
    if (this.escalated || !this.settings.autoEscalate) return false;
    const isSameModel =
      this.settings.escalation.provider === this.activeEndpoint.provider &&
      this.settings.escalation.modelId === this.activeEndpoint.modelId;
    if (isSameModel && triggerReason !== 'provider_error') {
      if (this.settings.escalation.provider !== 'gemini') return false;
    }

    const fromProvider = this.activeEndpoint.provider;
    const fromModel = this.activeEndpoint.modelId;

    this.escalated = true;
    this.activeTier = 'escalation';
    this.activeEndpoint = this.settings.escalation;

    const handoffSummary = [
      `升级触发原因: ${detail}`,
      this.failedSqlLog.length > 0 ? `失败 SQL 记录:\n${this.failedSqlLog.join('\n')}` : '',
      this.lastSqlQuery ? `最近一次成功查询: ${this.lastSqlQuery} (返回 ${this.lastSqlRows.length} 行)` : '',
    ]
      .filter(Boolean)
      .join('\n');

    this.emit({
      type: 'escalation',
      fromProvider,
      fromModel,
      toProvider: this.activeEndpoint.provider,
      toModel: this.activeEndpoint.modelId,
      reason: triggerReason,
      errorCount: this.sqlErrorCount,
      handoffSummary,
    });

    return true;
  }

  /** 发出收尾事件 */
  emitDone(totalSteps = this.stepCount + this.readingCalls): void {
    this.emit({
      type: 'done',
      totalSteps,
      sqlExecutions: this.sqlExecutions,
      escalated: this.escalated,
      activeProvider: this.activeEndpoint.provider,
      activeModel: this.activeEndpoint.modelId,
      usage: this.totalUsage.totalTokens > 0 ? this.totalUsage : undefined,
      usageBreakdown: Array.from(this.breakdownMap.values()),
    });
  }
}
