/**
 * 输入框里的附件区。
 * - 还没随消息发出的附件：逐个显示胶囊；
 * - 已发出过的附件：收成“会话附件 N”，点开可查看、移除；
 * - 服务端已找不到的附件：标红并提示重新上传，不收起。
 */
import { useEffect, useState } from 'react';
import { AlertCircle, ChevronDown, FileSpreadsheet, FileText, Paperclip, X } from 'lucide-react';

export interface SessionAttachment {
  id: string;
  name: string;
  detail: string;
  kind: 'excel' | 'document';
  /** 已随某条消息发出过 */
  sent: boolean;
  /** 服务端已没有内容，需要重新上传 */
  missing: boolean;
}

function Chip({ item, onRemove }: { item: SessionAttachment; onRemove: (id: string) => void }) {
  const Icon = item.missing ? AlertCircle : item.kind === 'excel' ? FileSpreadsheet : FileText;
  const tone = item.missing
    ? 'border-red-200 bg-red-50 text-red-800'
    : 'border-slate-200 bg-slate-50 text-slate-800';
  return (
    <div className={`inline-flex max-w-[280px] items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs ${tone}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
      <span className="truncate font-medium" title={item.name}>{item.name}</span>
      <span className="shrink-0 text-[11px] opacity-70">{item.missing ? '已失效' : item.detail}</span>
      <button
        type="button"
        onClick={() => onRemove(item.id)}
        className="shrink-0 opacity-60 hover:opacity-100"
        aria-label={`移除 ${item.name}`}
      >
        <X className="h-3 w-3" strokeWidth={1.5} />
      </button>
    </div>
  );
}

export function SessionAttachments({
  sessionId,
  items,
  onRemove,
  onReupload,
}: {
  sessionId: string;
  items: SessionAttachment[];
  onRemove: (id: string) => void;
  onReupload: () => void;
}) {
  const [open, setOpen] = useState(false);
  // 切换会话后恢复收起
  useEffect(() => setOpen(false), [sessionId]);

  if (!items.length) return null;
  const settled = items.filter((i) => i.sent && !i.missing);
  const visible = items.filter((i) => !i.sent || i.missing);
  const missing = items.some((i) => i.missing);

  return (
    <div className="mb-1.5 flex flex-wrap items-center gap-2 border-b border-slate-100 pb-2">
      {visible.map((item) => <Chip key={item.id} item={item} onRemove={onRemove} />)}
      {missing && (
        <button type="button" onClick={onReupload} className="text-xs font-medium text-red-700 hover:underline">
          重新上传
        </button>
      )}
      {settled.length > 0 && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          title="这些附件在本会话的后续提问里继续有效"
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-slate-500 hover:bg-slate-100 hover:text-slate-800"
        >
          <Paperclip className="h-3.5 w-3.5" strokeWidth={1.5} />
          会话附件 {settled.length}
          <ChevronDown className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`} strokeWidth={1.5} />
        </button>
      )}
      {open && settled.map((item) => <Chip key={item.id} item={item} onRemove={onRemove} />)}
    </div>
  );
}
