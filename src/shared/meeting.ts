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
