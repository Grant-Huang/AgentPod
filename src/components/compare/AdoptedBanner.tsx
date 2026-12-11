/**
 * 采用对照实验某一侧后，新会话顶部的来源提示：
 *  - 说明这个会话从哪个实验、哪一侧继续而来，用的是什么设置；
 *  - 本会话有会话级设置覆盖时，提供"改用全局设置"（只影响本会话，不改全局）；
 *  - 对照里被拦下的写入只在这里列出来（未执行、未保存），需要的话请在本会话里重新说明。
 */
import { ArrowLeftRight } from 'lucide-react';
import type { AdoptedFrom } from '../../shared/types';

export function AdoptedBanner({
  adopted,
  overridden,
  canOpenSource,
  onUseGlobal,
  onOpenSource,
}: {
  adopted: AdoptedFrom;
  /** 本会话是否带有会话级设置覆盖 */
  overridden: boolean;
  /** 原对照会话是否还在（被删除时不提供跳转） */
  canOpenSource: boolean;
  onUseGlobal: () => void;
  onOpenSource: () => void;
}) {
  const sideName = adopted.side.toUpperCase();
  return (
    <div className="mx-auto mt-3 w-full max-w-[900px] px-4" data-testid="adopted-banner">
      <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 px-4 py-2.5 text-xs text-indigo-950 leading-relaxed space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <ArrowLeftRight className="w-3.5 h-3.5 shrink-0 text-indigo-600" strokeWidth={1.5} />
          <span>
            从对照实验 {adopted.experimentIndex} 采用了<strong className="font-semibold">组合 {sideName}</strong>（{adopted.label}）继续。
            {overridden ? '本会话沿用该组合的设置，不影响其他会话和全局设置。' : '该组合的设置与当前全局设置一致，本会话跟随全局设置。'}
          </span>
          {overridden && (
            <button type="button" onClick={onUseGlobal} className="text-indigo-700 underline hover:text-indigo-900">
              改用全局设置
            </button>
          )}
          {canOpenSource && (
            <button type="button" onClick={onOpenSource} className="text-indigo-700 underline hover:text-indigo-900">
              查看原对照实验
            </button>
          )}
        </div>
        {adopted.blockedWrites.length > 0 && (
          <div className="text-amber-900" data-testid="adopted-blocked">
            该组合在对照中想执行、但被拦下的写入（未执行，也没有保存）：{adopted.blockedWrites.join('；')}。需要的话请在本会话里重新说明。
          </div>
        )}
      </div>
    </div>
  );
}
