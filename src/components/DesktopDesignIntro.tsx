import { Sparkles } from 'lucide-react';
import { useDesktopSuggestions } from '../app/useDesktopSuggestions';
import { DesktopSuggestionPicker, type SuggestionPick } from './DesktopSuggestionPicker';
import { describeWorldsLine, type DesktopWorldOption } from '../shared/desktopTypes';

interface DesktopDesignIntroProps {
  /** 重设计会话时为目标桌面名称；全新设计为空 */
  targetDesktopName?: string;
  /** null = 还在加载或获取失败：不显示世界那一行 */
  worlds: DesktopWorldOption[] | null;
  /** 正在等助手回复 */
  busy: boolean;
  /** 把提示词填进输入框 */
  onPickPrompt: (prompt: string) => void;
  /** 点开一条已核验的建议 */
  onStartSuggestion: (text: string, pick: SuggestionPick) => void;
}

export function DesktopDesignIntro({
  targetDesktopName,
  worlds,
  busy,
  onPickPrompt,
  onStartSuggestion,
}: DesktopDesignIntroProps) {
  const suggestions = useDesktopSuggestions(!targetDesktopName);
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
            : '先说想解决的问题。设计 Agent 会检查 MCP 接口并试读数据，等你确认可用范围后再生成。'}
        </p>
      </div>

      {!targetDesktopName && (
        <div className="mx-auto max-w-xl">
          <DesktopSuggestionPicker data={suggestions} disabled={busy} onStart={onStartSuggestion} onAsk={onPickPrompt} />
        </div>
      )}

      {worlds && (
        <div className="text-[11px] text-slate-400">{describeWorldsLine(worlds)}</div>
      )}
    </div>
  );
}
