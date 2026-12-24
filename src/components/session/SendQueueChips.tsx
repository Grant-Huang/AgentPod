/** 待发队列：每条一个 1–2 行的消息胶囊；任务进行中点击胶囊会停掉旧任务、合并追问后重做，右侧 × 移出队列。 */
import { X } from 'lucide-react';
import type { QueuedMessage } from '../../app/chatView';

interface SendQueueChipsProps {
  items: QueuedMessage[];
  isBusy: boolean;
  onSendNow: (item: QueuedMessage) => void;
  onRemove: (itemId: string) => void;
}

export function SendQueueChips({ items, isBusy, onSendNow, onRemove }: SendQueueChipsProps) {
  return (
    <div className="mb-2 flex max-h-28 flex-col gap-1.5 overflow-y-auto" aria-label="排队中的消息">
      {items.map((item) => (
        <div
          key={item.id}
          className="flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50/95 px-3 py-1.5 text-xs text-blue-900 shadow-sm"
        >
          <button
            type="button"
            onClick={() => onSendNow(item)}
            title={item.held ? '已因终止而暂停，点击发送' : isBusy ? '点击：停止当前任务，合并这条追问后重新处理' : '点击立即发送'}
            className="flex min-w-0 flex-1 items-start gap-2 text-left hover:text-blue-700"
          >
            <span
              className={`mt-px shrink-0 rounded px-1.5 py-px text-[10px] font-medium text-white ${item.held ? 'bg-slate-500' : 'bg-blue-600'}`}
            >
              {item.held ? '已暂停' : '排队中'}
            </span>
            <span className="line-clamp-2 break-words leading-relaxed">{item.text}</span>
          </button>
          <button
            type="button"
            onClick={() => onRemove(item.id)}
            aria-label="移出队列"
            title="移出队列"
            className="mt-px shrink-0 text-blue-400 hover:text-blue-800"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.5} />
          </button>
        </div>
      ))}
    </div>
  );
}
