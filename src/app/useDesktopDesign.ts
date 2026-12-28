/** 桌面设计会话：规格对话、生成预览轮次、中止与固化。 */
import React, { useRef, useState } from 'react';
import { nextVersionNumber, turnsToModelMessages, versionLabel } from '../shared/desktopConversation';
import type { SuggestionPick } from '../components/DesktopSuggestionPicker';
import type { DesktopDesignSpec } from '../shared/desktopSpec';
import type { VerifiedComponentSeed } from '../shared/desktopEligibility';
import type { DesktopProposals } from '../shared/desktopSuggestions';
import type {
  DesktopDesignConfig,
  DesktopDesignRound,
  DesktopDesignRoundCandidate,
  DesktopDesignStreamEvent,
  DesktopDesignTurn,
  DesktopSolidifyOptions,
  DesktopTabState,
  OperationsDesktop,
} from '../shared/desktopTypes';
import {
  desktopDesignEndpoint,
  type ChatSession,
  type ChatTraceItem,
  type GatewaySettings,
  type ModelTokenRecord,
  type TokenUsage,
} from '../shared/types';
import { createEmptySession } from './appStorage';

/** 由 App 传入的状态与函数 */
interface DesktopDesignDeps {
  setSessions: React.Dispatch<React.SetStateAction<ChatSession[]>>;
  setSidebarMode: React.Dispatch<React.SetStateAction<"desktop" | "sessions">>;
  setActiveDesktopTabId: React.Dispatch<React.SetStateAction<string | null>>;
  setOpenDesktopTabs: React.Dispatch<React.SetStateAction<DesktopTabState[]>>;
  setDesktopDetails: React.Dispatch<React.SetStateAction<Record<string, OperationsDesktop>>>;
  updateSession: (sessionId: string, updater: (prev: ChatSession) => ChatSession, touchTimestamp?: boolean) => void;
  sessions: ChatSession[];
  settings: GatewaySettings;
  desktopDetails: Record<string, OperationsDesktop>;
  beginStream: (sessionId: string, controller: AbortController) => void;
  recordUsageIntoStats: (sessionId: string, usage?: TokenUsage, breakdown?: ModelTokenRecord[]) => void;
  endStream: (sessionId: string, controller: AbortController) => void;
  setBannerError: (text: string | null) => void;
  abortControllersRef: React.RefObject<Map<string, Set<AbortController>>>;
  handleDesktopMutated: (updated: OperationsDesktop, nextArchivedCount?: number) => void;
}

/** 设计会话的各项操作 */
export function useDesktopDesign(deps: DesktopDesignDeps) {
  const {
    setSessions,
    setSidebarMode,
    setActiveDesktopTabId,
    setOpenDesktopTabs,
    setDesktopDetails,
    updateSession,
    sessions,
    settings,
    desktopDetails,
    beginStream,
    recordUsageIntoStats,
    endStream,
    setBannerError,
    abortControllersRef,
    handleDesktopMutated,
  } = deps;

  /** 规格对话（design-turn）进行中的设计会话：独立执行试读和字段复核，不占用 beginStream 的"生成中"状态 */
  const designTurnPendingRef = useRef<Set<string>>(new Set());
  const [designTurnPendingIds, setDesignTurnPendingIds] = useState<string[]>([]);

  const handleStartDesignSession = (
    targetDesktop?: OperationsDesktop,
    initialRequest?: string,
    componentSeeds?: VerifiedComponentSeed[],
  ): ChatSession => {
    const seeds = componentSeeds?.length ? componentSeeds : undefined;
    const config: DesktopDesignConfig = targetDesktop
      ? { initialRequest, targetDesktopId: targetDesktop.id, targetDesktopName: targetDesktop.name, componentSeeds: seeds }
      : { initialRequest, componentSeeds: seeds };

    const sess: ChatSession = {
      ...createEmptySession(targetDesktop ? `重设计 · ${targetDesktop.name}` : 'G-UI 新建桌面设计', {
        scope: 'desktop',
        desktopId: targetDesktop?.id,
      }),
      mode: 'desktop_design',
      desktopDesignConfig: config,
      desktopDesignRounds: [],
      desktopDesignTurns: [],
      desktopDesignSpecRevision: 0,
    };
    const tabKey = `design:${sess.id}`;
    setSessions((prev) => [sess, ...prev]);
    setSidebarMode('desktop');
    setActiveDesktopTabId(tabKey);
    setOpenDesktopTabs((prev) => [
      ...prev,
      {
        desktopId: targetDesktop?.id || '',
        tabId: tabKey,
        kind: 'design',
        designSessionId: sess.id,
      },
    ]);
    if (targetDesktop) {
      setDesktopDetails((prev) => ({ ...prev, [targetDesktop.id]: targetDesktop }));
    }
    return sess;
  };

  /** 让模型补充预设主题之外的分析。用桌面设计模型；不属于任何会话，用量只计入总数 */
  const proposeAnalyses = async (): Promise<DesktopProposals> => {
    // 生成要几分钟，连接可能先被代理断开；服务端会继续跑完并缓存
    const interrupted = '连接中断了，服务端可能仍在生成。请过几分钟重新打开这里查看，不用重复点击';
    const res = await fetch('/api/desktops/suggestions/propose', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: desktopDesignEndpoint(settings) }),
    }).catch(() => { throw new Error(interrupted); });
    const data = await res.json().catch(() => ({ error: interrupted }));
    if (!res.ok || !Array.isArray(data.proposals?.items)) throw new Error(data.error || 'AI 提议失败，请稍后再试');
    recordUsageIntoStats('', data.usage as TokenUsage | undefined, data.usageBreakdown);
    return data.proposals as DesktopProposals;
  };

  /** 从首页或资产中心点开一条建议：新建设计会话并直接提交，用户看到的是已试读的方案 */
  const handleStartFromSuggestion = (text: string, pick: SuggestionPick) => {
    void submitDesignTurn(handleStartDesignSession(), text, pick);
  };

  const handleUpdateDesignConfig = (sessionId: string, next: DesktopDesignConfig) => {
    updateSession(
      sessionId,
      (s) => ({
        ...s,
        desktopDesignConfig: next,
      }),
      false
    );
  };

  /**
   * 按规格生成一版（由对话里「可生成」卡片触发）。规格由服务端重新判定，未就绪会返回 409；
   * 同一时间只允许一个生成。
   */
  const handleRunDesignRound = async (sessionId: string, spec: DesktopDesignSpec) => {
    const sess = sessions.find((s) => s.id === sessionId);
    if (!sess) return;
    if ((sess.desktopDesignRounds ?? []).some((r) => r.status === 'streaming')) return;
    const prompt = spec.goal;
    const config: DesktopDesignConfig = sess.desktopDesignConfig ?? {};
    // 设计模型取全局设置（桌面设计模型，未指定时跟随复杂任务模型），不在设计会话里单独选
    const endpoint = desktopDesignEndpoint(settings);
    const existingRounds = sess.desktopDesignRounds ?? [];

    let baseVersion: { name: string; description?: string; html: string; manifest: OperationsDesktop['versions'][number]['manifest'] } | undefined;
    let baseLabel: string | undefined;

    if (config.baseRoundId) {
      const baseIdx = existingRounds.findIndex(
        (r) => r.id === config.baseRoundId && r.status === 'done' && r.candidate
      );
      if (baseIdx >= 0) {
        const picked = existingRounds[baseIdx];
        if (picked.candidate) {
          baseVersion = {
            name: picked.candidate.name,
            description: picked.candidate.description,
            html: picked.candidate.html,
            manifest: picked.candidate.manifest,
          };
          baseLabel = versionLabel(picked.versionNumber);
        }
      }
    } else if (config.targetDesktopName) {
      baseLabel = `${config.targetDesktopName}（当前版）`;
    }

    const roundId = `dr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    // 版本号：新桌面从 v1 起；重设计接着目标桌面已有的版本号往后排；失败的版本不占号
    const targetDetail = config.targetDesktopId ? desktopDetails[config.targetDesktopId] : undefined;
    const baseMaxVersion = targetDetail ? Math.max(0, ...targetDetail.versions.map((v) => v.versionNumber)) : 0;
    const newRound: DesktopDesignRound = {
      baseActiveVersionId: targetDetail?.activeVersionId,
      id: roundId,
      createdAt: new Date().toISOString(),
      prompt,
      versionNumber: nextVersionNumber(baseMaxVersion, existingRounds),
      spec,
      specRevision: sess.desktopDesignSpecRevision ?? 0,
      baseLabel,
      model: {
        provider: endpoint.provider,
        modelId: endpoint.modelId,
        thinking: endpoint.thinking === 'max' ? 'max' : 'high',
      },
      status: 'streaming',
      liveStatus: '正在准备读取外部世界与设计上下文…',
      traces: [],
    };

    updateSession(sessionId, (s) => ({
      ...s,
      desktopDesignRounds: [...(s.desktopDesignRounds ?? []), newRound],
    }));

    const ac = new AbortController();
    beginStream(sessionId, ac);
    const t0 = Date.now();
    let usage: TokenUsage | undefined;
    let modelCalls = 1;
    try {
      const res = await fetch('/api/desktops/design-preview', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream, application/json',
        },
        signal: ac.signal,
        body: JSON.stringify({
          stream: true,
          prompt,
          spec,
          endpoint,
          docIds: sess.documents.map((d) => d.docId),
          targetDesktopId: config.targetDesktopId,
          baseVersion,
        }),
      });

      const contentType = res.headers.get('content-type') || '';
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        usage = data.usage;
        modelCalls = data.modelCalls ?? 1;
        throw new Error(data.error || `G-UI 生成失败 (${res.status})`);
      }

      let candidate: DesktopDesignRoundCandidate | undefined;
      let durationMs = Date.now() - t0;

      if (contentType.includes('text/event-stream') && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        const handleSsePayload = (ev: DesktopDesignStreamEvent) => {
          if (ev.type === 'trace') {
            updateSession(
              sessionId,
              (s) => ({
                ...s,
                desktopDesignRounds: (s.desktopDesignRounds ?? []).map((r) => {
                  if (r.id !== roundId) return r;
                  const existingTraces = r.traces ?? [];
                  const idx = existingTraces.findIndex((t) => t.id === ev.item.id);
                  const mergedItem: ChatTraceItem =
                    idx >= 0
                      ? {
                          ...existingTraces[idx],
                          ...ev.item,
                          startedAt: ev.item.startedAt ?? existingTraces[idx].startedAt,
                        }
                      : ev.item;
                  const nextTraces =
                    idx >= 0
                      ? existingTraces.map((t, i) => (i === idx ? mergedItem : t))
                      : [...existingTraces, mergedItem];
                  return {
                    ...r,
                    liveStatus:
                      mergedItem.status === 'running' ? mergedItem.label : r.liveStatus,
                    traces: nextTraces,
                  };
                }),
              }),
              false
            );
          } else if (ev.type === 'plan') {
            // 设计思路先于页面到达：立刻写进本轮，界面马上能看到
            updateSession(
              sessionId,
              (s) => ({
                ...s,
                desktopDesignRounds: (s.desktopDesignRounds ?? []).map((r) =>
                  r.id === roundId ? { ...r, plan: ev.plan } : r,
                ),
              }),
              false
            );
          } else if (ev.type === 'done') {
            candidate = ev.candidate;
            usage = ev.usage;
            modelCalls = ev.modelCalls ?? 1;
            if (typeof ev.durationMs === 'number') durationMs = ev.durationMs;
          } else if (ev.type === 'error') {
            usage = ev.usage;
            modelCalls = ev.modelCalls ?? 1;
            throw new Error(ev.error || '生成工作桌面原型失败');
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            for (const line of frame.split(/\r?\n/)) {
              if (!line.startsWith('data:')) continue;
              const raw = line.slice(5).trim();
              if (!raw) continue;
              handleSsePayload(JSON.parse(raw) as DesktopDesignStreamEvent);
            }
          }
        }
        if (buffer.trim()) {
          for (const line of buffer.split(/\r?\n/)) {
            if (!line.startsWith('data:')) continue;
            const raw = line.slice(5).trim();
            if (!raw) continue;
            handleSsePayload(JSON.parse(raw) as DesktopDesignStreamEvent);
          }
        }
      } else {
        const data = await res.json().catch(() => ({}));
        if (!data.candidate) {
          throw new Error(data.error || '未返回有效桌面原型');
        }
        candidate = data.candidate as DesktopDesignRoundCandidate;
        usage = data.usage as TokenUsage | undefined;
        modelCalls = data.modelCalls ?? 1;
        if (typeof data.durationMs === 'number') durationMs = data.durationMs;
      }

      if (!candidate) {
        throw new Error('未获得有效桌面原型结果');
      }
      const finalCandidate = candidate;

      updateSession(sessionId, (s) => {
        const shouldAutoRename =
          (s.desktopDesignRounds?.length ?? 0) === 1 &&
          !s.titleAutoGenerated &&
          !s.desktopDesignConfig?.targetDesktopId;
        return {
          ...s,
          title: shouldAutoRename ? finalCandidate.name || s.title : s.title,
          desktopDesignConfig: {
            ...(s.desktopDesignConfig ?? config),
            baseRoundId: roundId,
          },
          desktopDesignRounds: (s.desktopDesignRounds ?? []).map((r) =>
            r.id === roundId
              ? {
                  ...r,
                  status: 'done',
                  liveStatus: undefined,
                  candidate: finalCandidate,
                  usage,
                  durationMs,
                  traces: (r.traces ?? []).map((t) =>
                    t.status === 'running'
                      ? {
                          ...t,
                          status: 'done' as const,
                          ok: true,
                          durationMs: t.startedAt ? Date.now() - t.startedAt : t.durationMs,
                        }
                      : t
                  ),
                }
              : r
          ),
        };
      });
    } catch (err) {
      const errMsg = ac.signal.aborted
        ? '已中止本轮生成'
        : err instanceof Error
          ? err.message
          : '生成工作桌面原型失败';
      updateSession(sessionId, (s) => ({
        ...s,
        desktopDesignRounds: (s.desktopDesignRounds ?? []).map((r) =>
          r.id === roundId
            ? {
                ...r,
                status: 'error',
                liveStatus: undefined,
                error: errMsg,
                traces: (r.traces ?? []).map((t) =>
                  t.status === 'running'
                    ? {
                        ...t,
                        status: 'error' as const,
                        ok: false,
                        detail: errMsg,
                        durationMs: t.startedAt ? Date.now() - t.startedAt : t.durationMs,
                      }
                    : t
                ),
              }
            : r
        ),
      }));
    } finally {
      recordUsageIntoStats(sessionId, usage, [
        {
          provider: endpoint.provider,
          modelId: endpoint.modelId,
          tier: 'escalation',
          promptTokens: usage?.promptTokens ?? 0,
          completionTokens: usage?.completionTokens ?? 0,
          totalTokens: usage?.totalTokens ?? 0,
          calls: modelCalls,
        },
      ]);
      endStream(sessionId, ac);
    }
  };

  /** 失败的版本按它自己的规格重新生成（服务端仍会重新判定规格） */
  const handleRegenerateDesignRound = (sessionId: string, round: DesktopDesignRound) => {
    if (!round.spec?.reviewId) return;
    const current = sessions.find(s => s.id === sessionId);
    if (designTurnPendingRef.current.has(sessionId) || current?.desktopDesignTurns?.at(-1)?.readiness?.scope !== round.spec.reviewId) {
      setBannerError('请重新核对最新的数据范围后生成');
      return;
    }
    void handleRunDesignRound(sessionId, round.spec);
  };

  /**
   * 设计会话提交一条发言：只更新规格、回复用户，不生成页面。
   * 响应里的 readiness 由服务端判定，是「可生成」卡片的唯一依据；本函数不自己推断。
   */
  const handleSubmitDesignMessage = async (sessionId: string, text: string, pick?: SuggestionPick) => {
    const sess = sessions.find((s) => s.id === sessionId);
    if (sess) await submitDesignTurn(sess, text, pick);
  };

  /** 直接收会话对象：刚新建的会话还不在这次渲染的 sessions 里 */
  const submitDesignTurn = async (sess: ChatSession, text: string, pick?: SuggestionPick) => {
    const sessionId = sess.id;
    const content = text.trim();
    if (!content) return;
    if (designTurnPendingRef.current.has(sessionId)) return;
    designTurnPendingRef.current.add(sessionId);
    setDesignTurnPendingIds((prev) => [...prev, sessionId]);

    const makeTurnId = () => `dt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const existingTurns = sess.desktopDesignTurns ?? [];
    const userTurn: DesktopDesignTurn = { id: makeTurnId(), createdAt: new Date().toISOString(), role: 'user', text: content };
    const isDefaultTitle = sess.title === 'G-UI 新建桌面设计' || sess.title.startsWith('重设计 · ');
    const nextTitle =
      existingTurns.length === 0 && (sess.desktopDesignRounds?.length ?? 0) === 0 && isDefaultTitle && !sess.titleAutoGenerated
        ? content.replace(/\s+/g, ' ').slice(0, 18) || sess.title
        : sess.title;
    updateSession(sessionId, (s) => ({
      ...s,
      title: nextTitle,
      desktopDesignTurns: [...(s.desktopDesignTurns ?? []), userTurn],
    }));

    const endpoint = desktopDesignEndpoint(settings);
    try {
      const res = await fetch(pick ? '/api/desktops/suggestions/start' : '/api/desktops/design-turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pick ? {
          ...pick,
          specRevision: sess.desktopDesignSpecRevision ?? 0,
          skippedTasteIds: sess.desktopDesignConfig?.blueprintDraft?.taste.skippedRuleIds,
        } : {
          messages: turnsToModelMessages([...existingTurns, userTurn]),
          planningFeedback: existingTurns.at(-1)?.readiness?.planningFeedback,
          spec: sess.desktopDesignSpec,
          specRevision: sess.desktopDesignSpecRevision ?? 0,
          componentSeeds: sess.desktopDesignConfig?.componentSeeds,
          skippedTasteIds: sess.desktopDesignConfig?.blueprintDraft?.taste.skippedRuleIds,
          endpoint,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.spec || !data.readiness || typeof data.reply !== 'string') {
        throw new Error(data.error || `规格对话失败 (${res.status})`);
      }
      const assistantTurn: DesktopDesignTurn = {
        id: makeTurnId(),
        createdAt: new Date().toISOString(),
        role: 'assistant',
        text: data.reply,
        spec: data.spec as DesktopDesignSpec,
        readiness: data.readiness,
        specRevision: typeof data.specRevision === 'number' ? data.specRevision : 0,
      };
      // A late planning response must not overwrite a newer design or a reset session.
      updateSession(sessionId, (s) => s.desktopDesignTurns?.at(-1)?.id !== userTurn.id ||
        s.desktopDesignSpecRevision !== sess.desktopDesignSpecRevision ? s : ({
        ...s,
        desktopDesignTurns: [...(s.desktopDesignTurns ?? []), assistantTurn],
        desktopDesignSpec: assistantTurn.spec,
        desktopDesignSpecRevision: assistantTurn.specRevision,
      }));
      recordUsageIntoStats(sessionId, data.usage as TokenUsage | undefined, data.usageBreakdown);
    } catch (err) {
      const errTurn: DesktopDesignTurn = {
        id: makeTurnId(),
        createdAt: new Date().toISOString(),
        role: 'assistant',
        text: `这一步没有成功：${err instanceof Error ? err.message : '规格对话失败'}。可以再发一次。`,
        isError: true,
      };
      updateSession(sessionId, (s) => ({ ...s, desktopDesignTurns: [...(s.desktopDesignTurns ?? []), errTurn] }));
    } finally {
      designTurnPendingRef.current.delete(sessionId);
      setDesignTurnPendingIds((prev) => prev.filter((id) => id !== sessionId));
    }
  };

  const handleAbortDesignRound = (sessionId: string) => {
    const controllers = abortControllersRef.current.get(sessionId);
    controllers?.forEach((c) => c.abort());
  };

  const handleSolidifyDesignRound = async (
    sessionId: string,
    round: DesktopDesignRound,
    opts: DesktopSolidifyOptions
  ) => {
    const sess = sessions.find((s) => s.id === sessionId);
    const candidate = round.candidate;
    if (!sess || !candidate) return;
    const targetDesktopId = sess.desktopDesignConfig?.targetDesktopId;
    // 更新已有桌面保持原名；新建桌面用固化确认弹窗里确认过的名称（缺省为模型起的名字）
    const name = targetDesktopId
      ? sess.desktopDesignConfig?.targetDesktopName?.trim() || candidate.name
      : opts.name?.trim() || candidate.name;

    const res = await fetch('/api/desktops/solidify-round', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetDesktopId,
        baseActiveVersionId: round.baseActiveVersionId,
        activationKey: round.id,
        name,
        description: candidate.description,
        category: candidate.category,
        prompt: round.prompt,
        spec: round.spec,
        summary: candidate.summary,
        html: candidate.html,
        manifest: candidate.manifest,
        previousBehavior: opts.previousBehavior,
        previewEvidence: opts.previewEvidence,
        versionNumber: round.versionNumber,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.desktop || !data.version) {
      throw new Error(data.error || '固化失败');
    }
    const createdOrUpdated = data.desktop as OperationsDesktop;
    const solidifiedVersion = data.version as OperationsDesktop['versions'][number];
    handleDesktopMutated(
      createdOrUpdated,
      typeof data.archivedCount === 'number' ? data.archivedCount : undefined
    );

    updateSession(sessionId, (s) => ({
      ...s,
      desktopId: createdOrUpdated.id,
      desktopDesignConfig: {
        ...(s.desktopDesignConfig ?? {}),
        targetDesktopId: createdOrUpdated.id,
        targetDesktopName: createdOrUpdated.name,
      },
      desktopDesignRounds: (s.desktopDesignRounds ?? []).map((r) =>
        r.id === round.id
          ? {
              ...r,
              solidified: {
                desktopId: createdOrUpdated.id,
                desktopName: createdOrUpdated.name,
                versionId: solidifiedVersion.id,
                versionNumber: solidifiedVersion.versionNumber,
                solidifiedAt: solidifiedVersion.solidifiedAt || new Date().toISOString(),
              },
            }
          : r
      ),
    }));
  };

  return {
    designTurnPendingIds,
    handleStartDesignSession,
    handleStartFromSuggestion,
    proposeAnalyses,
    handleUpdateDesignConfig,
    handleSubmitDesignMessage,
    handleRunDesignRound,
    handleRegenerateDesignRound,
    handleAbortDesignRound,
    handleSolidifyDesignRound,
  };
}
