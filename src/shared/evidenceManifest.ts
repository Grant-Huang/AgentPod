/**
 * 证据清单：一份报告用了哪些数据，来自哪里、什么时间、范围多大、检查出什么问题。
 * 随回复保存在会话里，只记出处和指纹，不含业务数据的原始行。前后端共用。
 */
export type EvidenceKind = 'attachment' | 'web' | 'sql' | 'world' | 'knowledge' | 'prompt';

/** 取材时记下、只有当时才知道的出处与检查结果 */
export interface EvidenceTrace {
  /** 从哪里读的：工作簿名，或世界的系统与实例 */
  source: string;
  /** 做了什么操作 */
  operation?: string;
  /** SQL 语句或读取参数 */
  params?: string;
  times: string[];
  scope?: string;
  /** 来源自己声明的映射版本；不代表口径已核对 */
  mappingVersion?: string;
  checks: string[];
  /** 只对数据内容计算，不含读取时间，因此重新取数后可以比较数据有没有变 */
  digest: string;
}

export interface EvidenceItem extends EvidenceTrace {
  id: string;
  kind: EvidenceKind;
  title: string;
  /** 网页地址 */
  url?: string;
  /** 报告文末“参考来源”里的编号；写完之前和没有被引用时为空 */
  ref?: number;
  /** 业务系统数据由 AgentPod 自己整理，口径未核对（见 docs/EVIDENCE_PACK.md §8） */
  preparedBy?: 'client';
  alignment?: 'unconfirmed';
}

export interface EvidenceManifest {
  items: EvidenceItem[];
  /** drafting：正在写或中途失败；delivered：报告已生成，引用编号有效 */
  status: 'drafting' | 'delivered';
  /** 报告是否标注引用；只依据附件时不标注，不能据此说某份材料没用到 */
  citing: boolean;
}

export const EVIDENCE_KIND_LABEL: Record<EvidenceKind, string> = {
  attachment: '附件', web: '网页', sql: '表格查询', world: '业务系统', knowledge: '知识库', prompt: '用户提供',
};
