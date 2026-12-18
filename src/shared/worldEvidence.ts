/** 只使用来源公开的声明。范围是证据的限制，不能作为访问授权。 */
export interface PublicScope {
  limits: Array<{ dimension: string; value?: string; enforcement: 'source' | 'binding' | 'unverified' }>;
}

export interface EvidenceSource {
  system: string;
  instance: string;
  version: string;
  mappingVersion: string;
  revision: string;
}

export interface ReadEvidence {
  scope: PublicScope | null;
  sourceFingerprint: EvidenceSource | null;
  sourceChanged: boolean;
  readSession: string;
  pageLimit?: number;
}

const enforcementLabel = { source: '来源执行', binding: '绑定限制', unverified: '未验证' };

export function describeScope(scope?: PublicScope | null): string {
  return scope?.limits.length
    ? scope.limits.map((l) => `${l.dimension}=${l.value ?? '未公开'}（${enforcementLabel[l.enforcement]}）`).join('、')
    : '范围未声明';
}

export function describeEvidence(r: Partial<ReadEvidence> & { truncated?: boolean; as_of?: string }): string {
  return [
    describeScope(r.scope),
    !r.scope?.limits.some((l) => l.dimension === 'time_window') && '时间窗未声明',
    !r.as_of && '无观测时间',
    r.truncated && '结果已截断',
    r.pageLimit && `本页最多 ${r.pageLimit} 条`,
    '仅限本次返回，不代表全厂',
  ].filter(Boolean).join(' · ');
}
