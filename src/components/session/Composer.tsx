/** 底部浮动输入区：附件、企业资产范围、输入框、待发队列和对照实验的变量抽屉。 */
import { Loader2, PenLine, Plus, Send, SlidersHorizontal, Square, X } from 'lucide-react';
import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { CHAT_FONT_SCALE } from '../../app/chatView';
import type { Catalog } from '../../app/useCatalog';
import type { ComposerState } from '../../app/useComposer';
import type { ExperimentDraftState } from '../../app/useExperimentDraft';
import type { SessionStore } from '../../app/useSessionStore';
import type { EnterpriseAssetScope } from '../../shared/analysisCatalog';
import { describeExperiment, draftToSpec } from '../../shared/experiment';
import { isSubmitEnter } from '../../shared/ime';
import type { ChatFontSize, GatewaySettings } from '../../shared/types';
import { ExperimentSetup } from '../compare/ExperimentSetup';
import { SessionAttachments, type SessionAttachment } from '../SessionAttachments';
import { SendQueueChips } from './SendQueueChips';

interface ComposerProps {
  store: SessionStore;
  composer: ComposerState;
  draft: ExperimentDraftState;
  catalog: Catalog;
  settings: GatewaySettings;
  chatFontSize: ChatFontSize;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  sessionAttachments: SessionAttachment[];
  enterpriseAssets: EnterpriseAssetScope;
  setEnterpriseAssets: (scope: EnterpriseAssetScope) => void;
  isUploading: boolean;
  onPickFiles: () => void;
  openKeySettings: () => void;
  /** 输入区占用的高度（含间距），消息区据此留白 */
  onHeight: (height: number) => void;
}

export function Composer({
  store, composer, draft, catalog, settings, chatFontSize, textareaRef, sessionAttachments, enterpriseAssets,
  setEnterpriseAssets, isUploading, onPickFiles, openKeySettings, onHeight,
}: ComposerProps) {
  const { activeSession, updateSession, input, setInput, messages, workbook, documents, isStreaming, isBusy, isCompareSession } = store;
  const { sendQueue, removeQueuedMessage, sendQueuedNow, handleStopStreaming, handleSendMessage } = composer;
  const { experiments, activeDraft, setActiveDraft, activeDraftCheck, experimentSetupOpen, setExperimentSetupOpen } = draft;
  const composerWrapperRef = useRef<HTMLDivElement>(null);

  const topRecommendedSuggestion = useMemo(() => {
    // 对照实验之间互相独立，上一个实验的"追问建议"对下一个实验没有意义
    if (isCompareSession) return '';
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === 'assistant' && !m.isStreaming && m.suggestions && m.suggestions.length > 0) {
        return m.suggestions[0];
      }
    }
    return '';
  }, [isCompareSession, messages]);

  // Measure floating composer height dynamically across window resize, mobile keyboards, attachments & multiline input
  useEffect(() => {
    const el = composerWrapperRef.current;
    if (!el) return;

    const measure = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) {
        onHeight(Math.ceil(h) + 20);
      }
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [workbook, documents.length, input, isStreaming, messages.length, onHeight]);

  // Auto-resize textarea smoothly to content height
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(144, Math.max(36, ta.scrollHeight))}px`;
  }, [input, topRecommendedSuggestion]);

  return (
    <div
      ref={composerWrapperRef}
      className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-3 sm:px-6 pt-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-4 bg-gradient-to-t from-white via-white/95 to-transparent"
    >
      <div className="mx-auto max-w-[900px] pointer-events-auto">
        {activeSession && !isCompareSession && (sendQueue[activeSession.id]?.length ?? 0) > 0 && (
          <SendQueueChips
            items={sendQueue[activeSession.id]}
            isBusy={isBusy}
            onSendNow={(item) => void sendQueuedNow(item)}
            onRemove={(id) => removeQueuedMessage(activeSession.id, id)}
          />
        )}
        {isCompareSession && experiments.length > 0 && experimentSetupOpen && (
          <div className="mb-2 rounded-2xl border border-slate-200 bg-white/98 backdrop-blur-md shadow-[0_12px_36px_rgba(15,23,42,0.12)] overflow-hidden">
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-100 bg-slate-50/70">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                <SlidersHorizontal className="w-3.5 h-3.5 text-blue-600" strokeWidth={1.5} />
                <span>调整 A/B 变量</span>
              </div>
              <button
                type="button"
                onClick={() => setExperimentSetupOpen(false)}
                className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900"
              >
                <span>收起</span>
                <X className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            </div>
            <div className="max-h-[52vh] overflow-y-auto p-4">
              <ExperimentSetup
                drawer
                draft={activeDraft}
                onChange={setActiveDraft}
                settings={settings}
                providers={catalog.providers}
                piStatus={catalog.piStatus}
                onJumpToKeys={() => openKeySettings()}
                disabled={isStreaming}
              />
            </div>
          </div>
        )}
        <div className="rounded-2xl border border-slate-200/95 bg-white/95 backdrop-blur-md shadow-[0_10px_32px_rgba(15,23,42,0.08)] px-3 py-2.5 focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-500/15 transition-shadow">
          {activeSession && (
            <SessionAttachments
              sessionId={activeSession.id}
              items={sessionAttachments}
              onRemove={(id) =>
                updateSession(activeSession.id, (s) => ({
                  ...s,
                  workbook: s.workbook?.workbookId === id ? null : s.workbook,
                  documents: s.documents.filter((d) => d.docId !== id),
                }))
              }
              onReupload={() => onPickFiles()}
            />
          )}

          <div className="flex items-center justify-end px-1">
            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
              <span>企业资产</span>
              <select
                value={enterpriseAssets}
                onChange={(event) => setEnterpriseAssets(event.target.value === 'none' ? 'none' : 'auto')}
                aria-label="企业资产使用范围"
                data-testid="enterprise-asset-scope"
                className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-700"
              >
                <option value="auto">自动选择资产</option>
                <option value="none">不使用企业资产</option>
              </select>
            </label>
          </div>

          <div className="flex items-end gap-2">
            <button
              type="button"
              disabled={isUploading}
              onClick={() => onPickFiles()}
              title="上传文件（支持 .xlsx, .docx, .pptx, .pdf, .md, .txt, .csv 等）"
              aria-label="上传文件到上下文"
              className="w-8 h-8 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 hover:border-slate-300 text-slate-700 flex items-center justify-center transition-colors shrink-0 disabled:opacity-50"
            >
              {isUploading ? (
                <Loader2 className="w-4 h-4 animate-spin text-blue-600" strokeWidth={1.5} />
              ) : (
                <Plus className="w-4 h-4" strokeWidth={1.6} />
              )}
            </button>

            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Tab' && !input && topRecommendedSuggestion && !isStreaming) {
                  e.preventDefault();
                  setInput(topRecommendedSuggestion);
                  requestAnimationFrame(() => {
                    const el = textareaRef.current;
                    if (el) {
                      el.selectionStart = el.value.length;
                      el.selectionEnd = el.value.length;
                    }
                  });
                  return;
                }
                // 与所有输入框一致：输入法组合中（确认拼音候选）的 Enter 不提交
                if (isSubmitEnter(e)) {
                  e.preventDefault();
                  handleSendMessage();
                }
              }}
              placeholder={
                isCompareSession
                  ? experiments.length > 0
                    ? '换个问题直接发送，即按当前 A/B 配置再跑一轮；需要改变量可点下方「调整 A/B 变量」'
                    : '输入提示并发送，即运行这一轮对照实验（A、B 收到同一条提示，只差上面选的变量）'
                  : topRecommendedSuggestion
                  ? topRecommendedSuggestion
                  : workbook
                    ? `向 ${workbook.fileName} 提问，或输入任意任务（搜新闻、做 PPT/Word/HTML、skills.sh 导入）...`
                    : documents.length > 0
                      ? `基于已上传文档提问，或搜索新闻、生成 MD/HTML/PPTX/DOCX...`
                      : '输入任意问题、搜索新闻、生成文档、导入/创建 Skill，或点击左侧「+」附加文件...'
              }
              className={`flex-1 resize-none bg-transparent ${CHAT_FONT_SCALE[chatFontSize].body} text-slate-900 placeholder:text-slate-400 focus:outline-none max-h-36 py-1.5 leading-relaxed`}
            />

            {!input && topRecommendedSuggestion && !isStreaming && (
              <button
                type="button"
                onClick={() => {
                  setInput(topRecommendedSuggestion);
                  requestAnimationFrame(() => {
                    const el = textareaRef.current;
                    if (el) {
                      el.focus();
                      el.selectionStart = el.value.length;
                      el.selectionEnd = el.value.length;
                    }
                  });
                }}
                title="采纳推荐建议并编辑（桌面端也可按 Tab 键）"
                aria-label="采纳推荐建议并编辑"
                className="inline-flex items-center justify-center w-7 h-7 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 hover:border-slate-300 text-slate-500 hover:text-slate-900 transition-colors shrink-0 mb-0.5"
              >
                <PenLine className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            )}

            {isStreaming && isCompareSession ? (
              // 对比进行中：不能发新消息，但可以终止两侧
              <button
                type="button"
                onClick={handleStopStreaming}
                aria-label="终止对比"
                title="终止对比（两侧都停止，已停止的实验不能续跑）"
                className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-slate-800 text-white hover:bg-slate-900 transition-colors shrink-0"
              >
                <Square className="w-3.5 h-3.5 fill-current" strokeWidth={1.5} />
              </button>
            ) : isBusy && !input.trim() ? (
              // 执行中（前台回复或后台任务）且输入框为空：方块图标，点击终止，终止后不可重启
              <button
                type="button"
                onClick={handleStopStreaming}
                aria-label="终止任务"
                title="终止任务（终止后不可重启）"
                className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-slate-800 text-white hover:bg-slate-900 transition-colors shrink-0"
              >
                <Square className="w-3.5 h-3.5 fill-current" strokeWidth={1.5} />
              </button>
            ) : (
              // 输入了文字：发送键；执行中则先排队（输入框上方出现消息胶囊，点胶囊可直接发送）
              <button
                type="button"
                disabled={
                  !input.trim() ||
                  (isCompareSession && !activeDraftCheck.ok)
                }
                title={
                  isCompareSession && !activeDraftCheck.ok
                    ? activeDraftCheck.error
                    : isBusy && !isCompareSession
                      ? '加入队列：当前任务结束后自动发送'
                      : undefined
                }
                onClick={() => handleSendMessage()}
                aria-label={isCompareSession ? '运行实验' : isBusy ? '加入队列' : '发送'}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed shrink-0 whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span className="hidden sm:inline">{isCompareSession ? '运行实验' : '发送'}</span>
              </button>
            )}
          </div>
        </div>

        <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-400 px-1 gap-3">
          <span className="truncate">
            {isCompareSession ? (
              activeDraftCheck.ok ? (
                <>{describeExperiment(draftToSpec(activeDraft, settings))}</>
              ) : (
                <>{activeDraftCheck.error}</>
              )
            ) : (
              <>
                轻量路由: <code className="font-mono">{settings.lightweight.modelId}</code> · 升级兜底:{' '}
                <code className="font-mono">{settings.escalation.modelId}</code>
              </>
            )}
          </span>
          <div className="flex items-center gap-3 shrink-0">
            {isCompareSession && experiments.length > 0 && (
              <button
                type="button"
                onClick={() => setExperimentSetupOpen((v) => !v)}
                className={`inline-flex items-center gap-1 font-medium transition-colors whitespace-nowrap ${
                  experimentSetupOpen ? 'text-blue-600' : 'text-slate-500 hover:text-blue-600'
                }`}
              >
                <SlidersHorizontal className="w-3 h-3" strokeWidth={1.5} />
                <span>{experimentSetupOpen ? '收起 A/B 变量' : '调整 A/B 变量'}</span>
              </button>
            )}
            {!isCompareSession && messages.length >= 2 && (
              <button
                type="button"
                disabled={isStreaming}
                onClick={() =>
                  handleSendMessage(
                    '请根据本次历史会话的所有讨论、数据与文档要点，撰写一段条理清晰的结构化总结文字'
                  )
                }
                className="text-slate-500 hover:text-blue-600 font-medium transition-colors whitespace-nowrap"
              >
                总结历史会话
              </button>
            )}
            <span className="hidden sm:inline whitespace-nowrap">
              Enter 发送 · Shift+Enter 换行
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
