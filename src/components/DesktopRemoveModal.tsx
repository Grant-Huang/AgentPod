import { useState } from 'react';
import { Archive, Loader2, Trash2, X } from 'lucide-react';
import { DESKTOP_CATEGORY_LABELS, type DesktopSummary } from '../shared/desktopTypes';
import { HeaderToast } from './HeaderToast';

interface DesktopRemoveModalProps {
  desktop: DesktopSummary;
  onArchive: (desktopId: string) => Promise<void>;
  onDelete: (desktopId: string) => Promise<void>;
  onClose: () => void;
}

export function DesktopRemoveModal({
  desktop,
  onArchive,
  onDelete,
  onClose,
}: DesktopRemoveModalProps) {
  const [busyAction, setBusyAction] = useState<'archive' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runAction = async (kind: 'archive' | 'delete') => {
    setBusyAction(kind);
    setError(null);
    try {
      if (kind === 'archive') {
        await onArchive(desktop.id);
      } else {
        await onDelete(desktop.id);
      }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : kind === 'archive' ? '归档失败' : '删除失败');
      setBusyAction(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="删除或归档工作桌面"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden">
        <div className="relative px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
          <HeaderToast
            message={error ? { type: 'err', text: error } : null}
            onClose={() => setError(null)}
            testId="remove-desktop-header-toast"
          />
          <h2 className="text-sm font-semibold text-slate-900 truncate">移除工作桌面 · {desktop.name}</h2>
          <button
            type="button"
            disabled={Boolean(busyAction)}
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100"
            aria-label="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs text-slate-600">
          <div className="text-slate-500">
            <span>{DESKTOP_CATEGORY_LABELS[desktop.category]}</span>
            {desktop.worldIds.length > 0 && (
              <>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span className="font-mono">{desktop.worldIds.join(', ')}</span>
              </>
            )}
          </div>

          <p className="leading-relaxed text-slate-700">
            你可以将此桌面<strong>归档</strong>到个人历史桌面库（平时从工作区隐藏，日后随时可捞回），或者直接<strong>彻底删除</strong>释放资源。
          </p>

          <div className="space-y-2">
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => void runAction('archive')}
              className="w-full text-left rounded-lg border border-slate-200 bg-slate-50/70 hover:bg-blue-50/60 hover:border-blue-300 px-3.5 py-3 transition-colors disabled:opacity-50"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 font-semibold text-slate-900">
                  {busyAction === 'archive' ? (
                    <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                  ) : (
                    <Archive className="w-4 h-4 text-blue-600" />
                  )}
                  <span>归档到历史桌面库</span>
                </span>
                <span className="text-[11px] text-blue-700 font-medium">推荐 · 可随时捞回</span>
              </div>
              <p className="mt-1 pl-6 text-[11px] text-slate-500">
                移出活跃桌面清单并隐藏，仅自己可在「历史桌面库」中查看与恢复。
              </p>
            </button>

            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => void runAction('delete')}
              className="w-full text-left rounded-lg border border-slate-200 bg-white hover:bg-red-50/50 hover:border-red-300 px-3.5 py-3 transition-colors disabled:opacity-50"
            >
              <div className="flex items-center gap-2 font-semibold text-red-700">
                {busyAction === 'delete' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Trash2 className="w-4 h-4" />
                )}
                <span>彻底删除桌面</span>
              </div>
              <p className="mt-1 pl-6 text-[11px] text-slate-500">
                立即永久移除该桌面及其快照，不进入历史桌面库，操作不可撤销。
              </p>
            </button>
          </div>
        </div>

        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex justify-end">
          <button
            type="button"
            disabled={Boolean(busyAction)}
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
