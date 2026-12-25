/** 回复下方的证据清单：默认收起，展开后逐条看来源、时间、范围和检查提示。 */
import { ClipboardList } from 'lucide-react';
import { alignmentText, EVIDENCE_KIND_LABEL, type EvidenceItem, type EvidenceManifest } from '../shared/evidenceManifest';

function Row({ label, children }: { label: string; children: string }) {
  return (
    <div className="flex gap-2">
      <dt className="w-16 shrink-0 text-slate-500">{label}</dt>
      <dd className="min-w-0 break-words text-slate-700">{children}</dd>
    </div>
  );
}

function Item({ item, showRef }: { item: EvidenceItem; showRef: boolean }) {
  // 表格和业务系统的素材标题已经带了来源种类
  const label = EVIDENCE_KIND_LABEL[item.kind];
  const checks = [...item.checks, ...(item.preparedBy === 'client' ? ['口径未核对'] : [])];
  return (
    <li className="rounded-md border border-slate-200 px-2.5 py-2">
      <div className="font-medium text-slate-700 break-words">
        {item.ref ? `[${item.ref}] ` : ''}
        {item.title.startsWith(label) ? item.title : `${label} · ${item.title}`}
        {showRef && !item.ref && item.kind !== 'prompt' && <span className="ml-1.5 font-normal text-slate-500">正文没有引用</span>}
      </div>
      <dl className="mt-1 space-y-0.5">
        <Row label="来源">{[item.source, item.operation].filter(Boolean).join(' · ')}</Row>
        {item.params && <Row label="查询条件">{item.params}</Row>}
        {item.times.length > 0 && <Row label="时间">{item.times.join('；')}</Row>}
        {item.scope && <Row label="范围">{item.scope}</Row>}
        {item.mappingVersion && <Row label="映射版本">{item.mappingVersion}</Row>}
        {item.alignments && item.alignments.length > 0 && <Row label="口径">{item.alignments.map(alignmentText).join('；')}</Row>}
        {item.recheck && <Row label="回查">{item.recheck === 'match' ? '成稿后按编号读回，内容一致' : '成稿时证据已失效或读不到，没有查成'}</Row>}
        {checks.length > 0 && <Row label="注意">{checks.join('；')}</Row>}
        <Row label="内容指纹">{item.digest.replace('sha256:', '').slice(0, 12)}</Row>
      </dl>
    </li>
  );
}

export function EvidenceManifestView({ manifest }: { manifest: EvidenceManifest }) {
  const delivered = manifest.status === 'delivered';
  return (
    <details className="mt-4 border-t border-slate-100 pt-3 text-xs">
      <summary className="cursor-pointer font-semibold text-slate-500">
        <ClipboardList className="mr-1.5 inline h-3.5 w-3.5 text-blue-600" strokeWidth={1.5} />
        证据清单（{manifest.items.length} 项）{delivered ? '' : '· 报告尚未完成'}
      </summary>
      <p className="mt-2 text-slate-500">只记录出处和检查提示，不含业务数据原文。内容指纹相同，说明数据没有变过。</p>
      <ul className="mt-2 space-y-1.5">
        {manifest.items.map((item) => (
          <Item key={item.id} item={item} showRef={delivered && manifest.citing} />
        ))}
      </ul>
    </details>
  );
}
