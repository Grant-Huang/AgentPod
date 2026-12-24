/** 顶栏右侧：Token 用量、资产与能力、上下文。会话顶栏和工作桌面共用。 */
import { Blocks, Layers } from 'lucide-react';

interface HeaderActionsProps {
  tokenCount: number;
  /** 用量为 0 时是否也显示 */
  showZeroTokens?: boolean;
  contextCount: number;
  onOpenUsage: () => void;
  onOpenAssetCenter: () => void;
  onOpenContext: () => void;
}

export function HeaderActions({ tokenCount, showZeroTokens = false, contextCount, onOpenUsage, onOpenAssetCenter, onOpenContext }: HeaderActionsProps) {
  return (
    <>
      {(tokenCount > 0 || showZeroTokens) && (
        <button
          type="button"
          onClick={onOpenUsage}
          title="查看 Token 用量统计"
          className="hidden sm:inline-flex items-center gap-1 text-[11px] font-mono text-slate-400 hover:text-slate-700 tabular-nums transition-colors whitespace-nowrap shrink-0"
        >
          <span>{tokenCount.toLocaleString('zh-CN')} tok</span>
        </button>
      )}

      <button
        type="button"
        onClick={onOpenAssetCenter}
        data-testid="open-asset-center"
        title="资产与能力"
        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
      >
        <Blocks className="w-3.5 h-3.5" strokeWidth={1.5} />
        <span>资产与能力</span>
      </button>

      <button
        type="button"
        onClick={onOpenContext}
        title="查看并编辑当前会话上下文"
        aria-label="编辑当前会话上下文"
        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
          contextCount > 0
            ? 'border-blue-200 bg-blue-50/70 text-blue-700 hover:bg-blue-100/70'
            : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50'
        }`}
      >
        <Layers className="w-3.5 h-3.5" strokeWidth={1.5} />
        <span className="hidden sm:inline">上下文</span>
        {contextCount > 0 && (
          <span className="font-mono text-[11px] tabular-nums">{contextCount}</span>
        )}
      </button>
    </>
  );
}
