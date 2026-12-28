/**
 * 会议纪要流水线（M0：预处理）的共享类型。
 * 前后端共用：服务端用它描述切片清单与词典，后续的词典管理界面（M2）直接复用。
 */

/** 词典条目的类别，仅用于展示与筛选，不影响匹配 */
export type GlossaryKind = 'system' | 'department' | 'line' | 'term' | 'asr_homophone' | 'other';

/**
 * confirmed：人工确认过，预处理会读取并用于标注；
 * pending：新发现、待人工确认——**预处理永远不读取**，避免错误词污染后续任务。
 */
export type GlossaryStatus = 'confirmed' | 'pending';

export interface GlossaryEntry {
  id: string;
  /** 标准写法（系统简称、部门/产线名、规范术语） */
  term: string;
  /** ASR 谐音、口语简称等"原词"。命中后在文本里标注为 ⟦原词→标准词⟧，不替换原文 */
  aliases: string[];
  kind: GlossaryKind;
  status: GlossaryStatus;
  note?: string;
  /** 出处：哪次会议、哪句话触发的（词典回写时必填，便于人工确认） */
  source?: { meeting?: string; quote?: string; at?: string };
  createdAt: string;
  updatedAt: string;
}

export interface GlossaryScopeData {
  entries: GlossaryEntry[];
}

export interface GlossaryStoreData {
  /** 全局领域词表 */
  global: GlossaryScopeData;
  /** 按客户隔离的专属词表 */
  customers: Record<string, GlossaryScopeData & { name: string }>;
}

/** 转写里的一个发言（或无结构文本中的一个段落），offset 均指向"去掉截断标记后的原文" */
export interface TranscriptTurn {
  index: number;
  /** 含本发言的标题行与正文，且与下一个发言首尾相接，所以全部发言恰好铺满原文 */
  start: number;
  end: number;
  speaker?: string;
  /** 原样保留的时间戳，如 "00:12:34" */
  time?: string;
  text: string;
}

export interface TranscriptChunk {
  id: string;
  index: number;
  /** 含与上一片重叠部分的起止 */
  start: number;
  end: number;
  /** 不含重叠的起止：所有切片的 core 区间恰好铺满原文，不重不漏 */
  coreStart: number;
  coreEnd: number;
  /** 发给模型的文本：已按词典标注（⟦原词→标准词⟧） */
  text: string;
  /** 对应的原文（未标注），用于之后核对模型给出的原文引文 */
  rawText: string;
  chars: number;
  timeStart?: string;
  timeEnd?: string;
  speakers: string[];
  annotationCount: number;
}

export interface GlossaryHit {
  alias: string;
  term: string;
  count: number;
}

export interface MeetingManifest {
  source: { docId?: string; fileName?: string; totalChars: number };
  /** 文本是否在上传解析时被 8 万字上限截断（截断时尾部内容已丢失） */
  truncatedAtSource: boolean;
  structure: {
    /** 识别出的转写结构：带说话人/时间戳，还是纯段落 */
    kind: 'structured' | 'paragraphs';
    turnCount: number;
    speakers: string[];
    hasTimestamps: boolean;
  };
  params: { maxChunkChars: number; overlapChars: number; customerId?: string };
  chunkCount: number;
  chunks: Array<
    Pick<TranscriptChunk, 'id' | 'index' | 'start' | 'end' | 'coreStart' | 'coreEnd' | 'chars' | 'timeStart' | 'timeEnd' | 'speakers' | 'annotationCount'>
  >;
  glossary: {
    /** 本次实际参与标注的条目数（只含已确认的全局 + 客户词表） */
    entriesUsed: number;
    annotationCount: number;
    hits: GlossaryHit[];
  };
  warnings: string[];
}

// ───────────────────────── M1：抽取 / 归并 / 渲染 ─────────────────────────

/** 视角：presales=售前/产品（痛点、ROI、兴奋点、切入点），arch=交付/架构（数据源、接口、编码规则、脏数据风险），both=两份 */
export type MeetingLens = 'presales' | 'arch' | 'both';

/**
 * 事实依据：
 *  - stated：发言人明确说出的陈述或现状（必须带可在原文核对的引文）；
 *  - inferred：抽取时的推测、归纳（原文没有明说，或引文无法核对而被降级）。
 */
export type FactBasis = 'stated' | 'inferred';

export type SignalType = 'pain' | 'excitement' | 'concern' | 'expectation';

interface ItemBase {
  /** 形如 c003-f2：片段 + 类型 + 序号，归并时用它引用，不会被模型改写 */
  id: string;
  chunkId: string;
  quote: string;
  /** 引文是否在该片段原文中逐字出现（忽略空白与标点）。机检结果，不是模型自评 */
  verified: boolean;
  speaker?: string;
  time?: string;
}

export interface ExtractedFact extends ItemBase {
  kind: 'fact';
  basis: FactBasis;
  /** 模型标为 stated 但引文核对失败，被降级为 inferred */
  demoted?: boolean;
  topic: string;
  content: string;
}

export interface ExtractedSignal extends ItemBase {
  kind: 'signal';
  signal: SignalType;
  topic: string;
  content: string;
  /** 判断依据的文本线索，如"重复提及""主动举例""耗时抱怨" */
  cue?: string;
}

export interface ExtractedAction extends ItemBase {
  kind: 'action';
  item: string;
  owner?: string;
  deliverable?: string;
  dependency?: string;
  due?: string;
}

export interface ExtractedDisagreement extends ItemBase {
  kind: 'disagreement';
  topic: string;
  positions: string;
}

export interface ExtractedSuspect {
  id: string;
  chunkId: string;
  term: string;
  context: string;
  reason: 'asr_homophone' | 'new_term' | 'new_system';
}

export type ExtractedItem = ExtractedFact | ExtractedSignal | ExtractedAction | ExtractedDisagreement;

export interface ChunkExtraction {
  chunkId: string;
  items: ExtractedItem[];
  suspects: ExtractedSuspect[];
  /** 该片段抽取失败的原因（限流、输出无法解析等）；失败的片段不会让整个流水线中断 */
  failed?: string;
}

/** 归并后的主题簇：同一主题下跨片段重复出现的事实与信号合在一起 */
export interface FactCluster {
  /** 渲染时用 F1、F2… 引用 */
  id: string;
  title: string;
  summary: string;
  itemIds: string[];
  /** 涉及的不同片段数：跨片段重复提及越多越值得关注（确定性统计，不是模型判断） */
  chunkCount: number;
  basisCounts: { stated: number; inferred: number };
  signalCounts: Partial<Record<SignalType, number>>;
  timeStart?: string;
  timeEnd?: string;
  /** 排序用强度：不同片段数×2 + 已核对引文数 */
  strength: number;
  /** 模型没有归入任何簇、由代码补成单条簇的 */
  unmerged?: boolean;
}

export interface ValidatedAction {
  review?: { subject: string; remaining: string; label: string; source: string; quote: string };
  id: string;
  item: string;
  /** 负责人只能来自说话人或原文点名；否则固定为"待认领"，绝不让模型猜 */
  owner: string;
  ownerAssigned: boolean;
  deliverable: string;
  dependency: string;
  due: string;
  refs: string[];
  /** 缺失的要素，用于标"未闭环" */
  missing: Array<'owner' | 'deliverable' | 'dependency' | 'due'>;
}

export interface MeetingFactBase {
  clusters: FactCluster[];
  actions: ValidatedAction[];
  disagreements: Array<{ id: string; topic: string; positions: string; refs: string[] }>;
  suspects: Array<{ term: string; reason: ExtractedSuspect['reason']; context: string; count: number }>;
  /** 引文核对统计 */
  quoteStats: { total: number; verified: number; demoted: number };
}
