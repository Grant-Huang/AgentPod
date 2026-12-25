/**
 * 知识候选：系统从会话里提出、由 FDE 确认的可复用经验和知识。
 * 本文件同时给前端和 Node 加载，不能引用环境变量或 Node 内置模块。
 */

export const CANDIDATE_KINDS = {
  metric: '指标口径',
  mapping: '名称与状态对应',
  rule: '规则与条件',
  experience: '处置经验',
} as const;

export type CandidateKind = keyof typeof CANDIDATE_KINDS;
export type CandidateStatus = 'pending' | 'confirmed' | 'dismissed';

/** 依据：用户在会话里的原话。服务端核对过原话确实出现在该会话中 */
export interface CandidateSource {
  sessionId: string;
  sessionTitle: string;
  messageId: string;
  quote: string;
  at: string;
}

export interface KnowledgeCandidate {
  id: string;
  kind: CandidateKind;
  title: string;
  content: string;
  /** 适用范围；会话里没说清时为空，确认前必须补上 */
  scope: string;
  /** 用户是在纠正助手时说的 */
  corrected: boolean;
  status: CandidateStatus;
  sources: CandidateSource[];
  createdAt: string;
  decidedAt: string | null;
}

/** 列表里的一条：附上排序依据和同主题的其他说法，都在读取时算出，不落盘 */
export interface CandidateView extends KnowledgeCandidate {
  affectsNumbers: boolean;
  /** 出现在几个不同的会话里 */
  sessionCount: number;
  /** 同一主题、说法不同的其他条目（不含已忽略的） */
  related: Array<Pick<KnowledgeCandidate, 'id' | 'content' | 'scope' | 'status'>>;
}

export interface CandidateList {
  candidates: CandidateView[];
  /** 还有新内容没整理的会话数 */
  unscanned: number;
}

/** 整理一段会话的结果；failedSessionId 有值表示模型输出无法解析，这段没有记为已整理 */
export interface CandidateScanResult {
  added: number;
  merged: number;
  remaining: number;
  failedSessionId: string | null;
}
