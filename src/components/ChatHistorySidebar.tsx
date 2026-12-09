import {
  LineChart,
  Loader2,
  MessageSquare,
  Pin,
  Plus,
  Settings,
  TableProperties,
  Trash2,
} from 'lucide-react';
import type { ChatSession, GatewaySettings } from '../shared/types';

interface ChatHistorySidebarProps {
  sessions: ChatSession[];
  activeSessionId: string;
  pinnedActiveKey: 'ecommerce' | 'saas' | null;
  isLoadingSample: boolean;
  settings: GatewaySettings;
  enabledSkillCount: number;
  enabledToolCount: number;
  onCreateNewSession: () => void;
  onSelectSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
  onSelectPinnedSample: (sampleKey: 'ecommerce' | 'saas') => void;
  onOpenSettings: () => void;
}

function formatTimeShort(iso: string): string {
  try {
    const d = new Date(iso);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    }
    return `${d.getMonth() + 1}/${d.getDate()}`;
  } catch {
    return '';
  }
}

export function ChatHistorySidebar({
  sessions,
  activeSessionId,
  pinnedActiveKey,
  isLoadingSample,
  settings,
  enabledSkillCount,
  enabledToolCount,
  onCreateNewSession,
  onSelectSession,
  onDeleteSession,
  onSelectPinnedSample,
  onOpenSettings,
}: ChatHistorySidebarProps) {
  const regularSessions = sessions.filter((s) => !s.pinned);

  return (
    <aside className="w-[268px] shrink-0 border-r border-slate-200 bg-slate-50/70 flex flex-col h-full overflow-hidden">
      {/* Sidebar Header: 会话历史 + '+' 新建会话 */}
      <div className="px-3.5 py-3 border-b border-slate-200 bg-white flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-900 tracking-wide">会话历史</span>
        <button
          type="button"
          onClick={onCreateNewSession}
          title="新建会话"
          aria-label="新建会话"
          className="w-7 h-7 rounded-md border border-slate-200 bg-white text-slate-700 hover:text-slate-900 hover:border-slate-300 hover:bg-slate-50 flex items-center justify-center transition-colors"
        >
          <Plus className="w-4 h-4" strokeWidth={1.6} />
        </button>
      </div>

      {/* Scrollable Pinned Samples + History List */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-4">
        {/* Pinned Examples */}
        <div className="space-y-1">
          <div className="px-2 py-1 flex items-center gap-1.5 text-[11px] font-medium text-slate-400">
            <Pin className="w-3 h-3" strokeWidth={1.5} />
            <span>置顶示例</span>
          </div>

          <button
            type="button"
            disabled={isLoadingSample}
            onClick={() => onSelectPinnedSample('ecommerce')}
            className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors border ${
              pinnedActiveKey === 'ecommerce'
                ? 'border-blue-200 bg-blue-50/80 text-slate-900'
                : 'border-transparent hover:bg-white hover:border-slate-200 text-slate-700'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              {isLoadingSample && pinnedActiveKey === 'ecommerce' ? (
                <Loader2 className="w-4 h-4 animate-spin text-blue-600 shrink-0" strokeWidth={1.5} />
              ) : (
                <TableProperties className="w-4 h-4 text-blue-600 shrink-0" strokeWidth={1.5} />
              )}
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-900 truncate">电商示例</div>
                <div className="text-[11px] text-slate-500 truncate">订单 · 商品 · 供应链多表</div>
              </div>
            </div>
          </button>

          <button
            type="button"
            disabled={isLoadingSample}
            onClick={() => onSelectPinnedSample('saas')}
            className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors border ${
              pinnedActiveKey === 'saas'
                ? 'border-blue-200 bg-blue-50/80 text-slate-900'
                : 'border-transparent hover:bg-white hover:border-slate-200 text-slate-700'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              {isLoadingSample && pinnedActiveKey === 'saas' ? (
                <Loader2 className="w-4 h-4 animate-spin text-blue-600 shrink-0" strokeWidth={1.5} />
              ) : (
                <LineChart className="w-4 h-4 text-blue-600 shrink-0" strokeWidth={1.5} />
              )}
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-900 truncate">SaaS 示例</div>
                <div className="text-[11px] text-slate-500 truncate">订阅营收 · 客户续费风险</div>
              </div>
            </div>
          </button>
        </div>

        {/* Regular Session History */}
        <div className="space-y-1">
          <div className="px-2 py-1 flex items-center justify-between text-[11px] font-medium text-slate-400">
            <span>历史记录</span>
            <span className="tabular-nums">{regularSessions.length}</span>
          </div>

          {regularSessions.length === 0 ? (
            <div className="px-2.5 py-3 text-[11px] text-slate-400 leading-relaxed">
              暂无自定义会话，点击右上角「+」开始新的对话。
            </div>
          ) : (
            <div className="space-y-0.5">
              {regularSessions.map((session) => {
                const isActive = session.id === activeSessionId;
                const turnCount = session.messages.filter((m) => m.role === 'user').length;
                return (
                  <div
                    key={session.id}
                    className={`group flex items-center justify-between gap-1.5 rounded-lg border px-2.5 py-2 transition-colors ${
                      isActive
                        ? 'border-slate-300 bg-white shadow-2xs'
                        : 'border-transparent hover:border-slate-200 hover:bg-white/80'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectSession(session.id)}
                      className="flex items-center gap-2 min-w-0 flex-1 text-left"
                    >
                      <MessageSquare
                        className={`w-3.5 h-3.5 shrink-0 ${
                          isActive ? 'text-blue-600' : 'text-slate-400'
                        }`}
                        strokeWidth={1.5}
                      />
                      <div className="min-w-0 flex-1">
                        <div
                          className={`text-xs truncate ${
                            isActive ? 'font-semibold text-slate-900' : 'font-medium text-slate-700'
                          }`}
                        >
                          {session.title}
                        </div>
                        <div className="text-[10px] text-slate-400 tabular-nums mt-0.5 truncate">
                          {turnCount > 0 ? `${turnCount} 轮对话` : '空白会话'} ·{' '}
                          {formatTimeShort(session.updatedAt)}
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteSession(session.id);
                      }}
                      title="删除会话"
                      className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 opacity-0 group-hover:opacity-100 transition-opacity shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Unified Bottom-Left Settings Trigger */}
      <div className="p-2.5 border-t border-slate-200 bg-white">
        <button
          type="button"
          onClick={onOpenSettings}
          className="w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg border border-slate-200 bg-slate-50/70 hover:bg-white hover:border-slate-300 transition-colors text-left group"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-md border border-slate-200 bg-white flex items-center justify-center text-slate-700 group-hover:text-blue-600 transition-colors shrink-0">
              <Settings className="w-4 h-4" strokeWidth={1.5} />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900">设置</div>
              <div className="text-[11px] text-slate-500 truncate tabular-nums">
                网关 · {enabledSkillCount} 技能 · {enabledToolCount} 工具
              </div>
            </div>
          </div>
          <span className="text-[10px] font-mono text-slate-400 truncate max-w-[72px]">
            {settings.lightweight.modelId.split('/').pop()}
          </span>
        </button>
      </div>
    </aside>
  );
}
