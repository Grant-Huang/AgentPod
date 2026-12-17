/**
 * 制造运营工作桌面 · G-UI 设计会话首屏（还没有任何一轮原型时显示）。
 *
 * 只做三件事，不再有任何要选或要填的配置：
 *  1. 一句话告诉用户"直接在下方输入框描述想看什么"；
 *  2. 给几个「试试」示例（点击只是把提示词填进输入框）和一个「载入示例桌面」入口；
 *  3. 只读地说明这次会用到哪些外部世界（范围在「设置 → 外部世界」里收窄，这里不提供勾选）。
 *
 * 业务分类、桌面名称由模型生成，固化时可改名；设计模型统一用全局重推理档（缺密钥属于全局问题，这里不提示）。
 */
import { useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { DESKTOP_DESIGN_PRESETS, describeWorldsLine, type DesktopWorldOption } from '../shared/desktopTypes';

interface DesktopDesignIntroProps {
  /** 重设计会话时为目标桌面名称；全新设计为空 */
  targetDesktopName?: string;
  /** null = 还在加载或获取失败：不显示世界那一行 */
  worlds: DesktopWorldOption[] | null;
  /** 点「试试」示例：把提示词填进输入框 */
  onPickPrompt: (prompt: string) => void;
  /** 载入示例桌面（重设计会话里不提供） */
  onLoadStarter?: () => Promise<void>;
}

export function DesktopDesignIntro({
  targetDesktopName,
  worlds,
  onPickPrompt,
  onLoadStarter,
}: DesktopDesignIntroProps) {
  const [starterBusy, setStarterBusy] = useState(false);
  const [starterError, setStarterError] = useState<string | null>(null);

  return (
    <div className="mx-auto max-w-2xl py-10 sm:py-14 text-center space-y-5">
      <div className="w-10 h-10 rounded-xl border border-blue-200 bg-blue-50 mx-auto flex items-center justify-center text-blue-600">
        <Sparkles className="w-5 h-5" strokeWidth={1.75} />
      </div>

      <div className="space-y-1.5">
        <h2 className="text-base font-semibold text-slate-900">
          {targetDesktopName ? `重新设计「${targetDesktopName}」` : '想看什么、要做什么？'}
        </h2>
        <p className="text-xs text-slate-500 leading-relaxed">
          {targetDesktopName
            ? '在下方说明要改什么，会基于当前版本继续迭代。'
            : '在下方用一句话描述你的看板或表单，生成后可以逐轮修改，满意再固化。'}
        </p>
      </div>

      {!targetDesktopName && (
        <div className="flex flex-wrap items-center justify-center gap-1.5 text-[11px]">
          <span className="text-slate-500 mr-0.5">试试：</span>
          {DESKTOP_DESIGN_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onPickPrompt(p.prompt)}
              className="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-slate-700 hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 transition-colors"
            >
              {p.label}
            </button>
          ))}
          {onLoadStarter && (
            <>
              <span className="text-slate-300 mx-1" aria-hidden="true">|</span>
              <span className="text-slate-500">没有想法？</span>
              <button
                type="button"
                disabled={starterBusy}
                onClick={async () => {
                  setStarterBusy(true);
                  setStarterError(null);
                  try {
                    await onLoadStarter();
                  } catch (error) {
                    setStarterError(error instanceof Error ? error.message : '加载引导桌面失败，请重试。');
                  } finally {
                    setStarterBusy(false);
                  }
                }}
                className="inline-flex items-center gap-1 text-blue-600 hover:underline font-medium disabled:opacity-50"
              >
                {starterBusy && <Loader2 className="w-3 h-3 animate-spin" />}
                <span>载入示例桌面</span>
              </button>
            </>
          )}
        </div>
      )}

      {starterError && <p role="alert" className="text-xs text-red-700">{starterError}</p>}
      {worlds && (
        <div className="text-[11px] text-slate-400">{describeWorldsLine(worlds)}</div>
      )}
    </div>
  );
}
