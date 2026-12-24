import { Sparkles } from 'lucide-react';
import { TOPIC_GROUPS, suggestDesktopTopics } from '../shared/desktopSuggestions';
import { describeWorldsLine, type DesktopWorldOption } from '../shared/desktopTypes';

interface DesktopDesignIntroProps {
  /** 重设计会话时为目标桌面名称；全新设计为空 */
  targetDesktopName?: string;
  /** null = 还在加载或获取失败：不显示世界那一行 */
  worlds: DesktopWorldOption[] | null;
  /** 点「试试」示例：把提示词填进输入框 */
  onPickPrompt: (prompt: string) => void;
}

export function DesktopDesignIntro({
  targetDesktopName,
  worlds,
  onPickPrompt,
}: DesktopDesignIntroProps) {
  // 建议只来自已接入的能力；能力清单还没到时不显示，不用固定示例充数
  const { ready, missing } = suggestDesktopTopics(worlds ?? []);
  // 同一主题可能来自多个来源，材料只提示一次
  const unlocks = ready.flatMap((s) => (s.unlocks ?? []).map((u) => ({ ...u, topic: s.label })))
    .filter((u, i, all) => all.findIndex((x) => x.topic === u.topic && x.provide === u.provide) === i);
  const multiSource = new Set(ready.map((s) => s.worldId)).size > 1;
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

      {!targetDesktopName && ready.length > 0 && (
        <div className="mx-auto max-w-xl space-y-2 text-left" data-testid="design-suggestions">
          <div className="text-[11px] text-slate-500">按已接入的能力，可以分析：</div>
          {[...TOPIC_GROUPS, '其他' as const].map((group) => {
            const items = ready.filter((s) => s.group === group);
            return items.length ? (
              <div key={group} className="flex items-start gap-2 text-[11px]">
                <span className="w-8 shrink-0 py-1 text-slate-500">{group}</span>
                <div className="flex flex-wrap gap-1.5">
                  {items.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      title={s.prompt}
                      onClick={() => onPickPrompt(multiSource && s.group !== '其他' ? `${s.prompt}\n数据来源用「${s.worldLabel}」。` : s.prompt)}
                      className="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-slate-700 hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 transition-colors"
                    >
                      {multiSource && s.group !== '其他' ? `${s.label} · ${s.worldLabel}` : s.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null;
          })}
          <p className="text-[11px] text-slate-500">
            已接入不等于有数据，设计时会先试读。
            <button type="button" className="ml-1 text-blue-700 hover:underline"
              onClick={() => onPickPrompt('根据已接入的能力，告诉我能做哪些分析、各自帮谁做什么决定，并推荐一个先做。等我确认再生成。')}>
              帮我挑一个
            </button>
          </p>
          {unlocks.length > 0 && (
            <details className="text-[11px] text-slate-500" data-testid="design-unlocks">
              <summary className="cursor-pointer">如果你能补充一些材料，我还能分析更多</summary>
              <ul className="mt-1 space-y-1 pl-4">
                {unlocks.map((u) => (
                  <li key={`${u.topic}:${u.provide}`}>
                    {u.topic}：如果你能提供{u.provide}，我还能{u.gain}。
                    <span className="text-slate-400">{u.via === 'chat' ? '在对话里告诉我即可。' : '需先登记到来源系统。'}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {missing.length > 0 && (
            <details className="text-[11px] text-slate-500">
              <summary className="cursor-pointer">接入更多读取后还可以分析 {missing.length} 项</summary>
              <ul className="mt-1 space-y-0.5 pl-4">
                {missing.map((m) => <li key={m.id}>{m.group} · {m.label}：缺 {m.needs.join('、')}</li>)}
              </ul>
            </details>
          )}
        </div>
      )}

      {worlds && (
        <div className="text-[11px] text-slate-400">{describeWorldsLine(worlds)}</div>
      )}
    </div>
  );
}
