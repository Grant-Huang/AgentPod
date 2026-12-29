/** A/B 对照实验：评测方案规划、两侧并行执行与断线恢复、重试、评审。 */
import React, { useRef, useState } from 'react';
import type { JudgeRunOptions } from '../components/compare/ExperimentCard';
import { DEFAULT_CONTEXT_CONFIG } from '../components/ContextDrawer';
import { buildAdvice } from '../shared/advice';
import type { EnterpriseAssetScope } from '../shared/analysisCatalog';
import { closeRunningTraces, reduceMessageWithStreamEvent } from '../shared/chatStreamReducer';
import { recoverCompareTask } from '../shared/compareRecovery';
import { defaultContract, validateContract, type Planning } from '../shared/evaluation';
import {
  DEFAULT_RUN_OPTIONS,
  buildSideInput,
  composePrompt,
  draftToSpec,
  resolveSide,
  toJudgeExperiment,
  validateExperiment,
  type ExperimentDraft,
} from '../shared/experiment';
import { computeSideMetrics } from '../shared/metrics';
import { tokenPolicy } from '../shared/tokenPolicy';
import { buildRunInfo } from '../shared/runmode';
import { hasDefaultTitle } from '../shared/sessionTitle';
import {
  RECONNECTED_STATUS,
  RECONNECTING_STATUS,
  SSE_IDLE_LIMIT_MS,
  interruptedPatch,
  lostTaskPatch,
  readWithIdleTimeout,
  settledPatch,
  type TaskProbe,
} from '../shared/taskRecovery';
import type {
  AbJudgeReport,
  ChatAttachmentChip,
  ChatMessage,
  ChatSession,
  CompareExperiment,
  GatewaySettings,
  ModelTokenRecord,
  RunInfo,
  StreamEvent,
  TaskRecord,
  TokenUsage,
} from '../shared/types';

/** 由 App 传入的状态与函数 */
interface ExperimentsDeps {
  updateSession: (sessionId: string, updater: (prev: ChatSession) => ChatSession, touchTimestamp?: boolean) => void;
  settings: GatewaySettings;
  setSessions: React.Dispatch<React.SetStateAction<ChatSession[]>>;
  refreshSkills: () => Promise<void>;
  refreshDags: () => Promise<void>;
  refreshCognition: () => Promise<void>;
  probeTask: (taskId: string) => Promise<TaskProbe>;
  recordUsageIntoStats: (sessionId: string, usage?: TokenUsage, breakdown?: ModelTokenRecord[]) => void;
  userMemoryNote: string;
  enterpriseAssets: EnterpriseAssetScope;
  sessions: ChatSession[];
  abortControllersRef: React.RefObject<Map<string, Set<AbortController>>>;
  beginStream: (sessionId: string, controller: AbortController) => void;
  endStream: (sessionId: string, controller: AbortController) => void;
  isStreaming: boolean;
  setBannerError: (text: string | null) => void;
  requestSessionTitle: (sessionId: string, userPrompt: string, assistantReply: string) => Promise<void>;
}

/** 对照实验的执行与评审 */
export function useExperiments(deps: ExperimentsDeps) {
  const {
    updateSession,
    settings,
    setSessions,
    refreshSkills,
    refreshDags,
    refreshCognition,
    probeTask,
    recordUsageIntoStats,
    userMemoryNote,
    enterpriseAssets,
    sessions,
    abortControllersRef,
    beginStream,
    endStream,
    isStreaming,
    setBannerError,
    requestSessionTitle,
  } = deps;

  /** 正在评审的实验卡 id（评审进行中即使切换会话，结果也会回写到对应实验卡） */
  const [judgingIds, setJudgingIds] = useState<Set<string>>(() => new Set());
  const [judgeErrors, setJudgeErrors] = useState<Record<string, string>>({});
  const judgeAbortRef = useRef<Map<string, AbortController>>(new Map());

  /**
   * 运行一轮对照实验：把共享提示发给 A、B 两侧（各自 = 共享提示 + 该侧追加内容），
   * 两侧用各自还原出的真实设置并发运行；结果写进一张新的实验卡。
   * 每个实验独立（不带历史），所以没有"两侧各自的多轮对话"这回事。
   */
  const planRequests=useRef(new Map<string,AbortController>());
  const editPlanning=(sid:string,id:string,p:Planning)=>updateSession(sid,s=>({...s,compareExperiments:s.compareExperiments?.map(e=>e.id===id?{...e,planning:p}:e)}),false);
  const requestPlanning=async(sid:string,exp:CompareExperiment)=>{
    const previous=exp.planning;
    if(!previous||planRequests.current.has(exp.id))return;
    const ctrl=new AbortController();
    planRequests.current.set(exp.id,ctrl);
    const p:Planning={...previous,status:'pending',preferences:{...previous.preferences,automatic:false}};
    editPlanning(sid,exp.id,p);
    const prompt=composePrompt(exp.userMessage.content,resolveSide(exp.spec,'a').promptAddition);
    const other=composePrompt(exp.userMessage.content,resolveSide(exp.spec,'b').promptAddition);
    const history=p.original?[...(p.history??[]),p.original]:p.history;
    try{
      const res=await fetch('/api/ab/plan',{method:'POST',headers:{'Content-Type':'application/json'},signal:ctrl.signal,
        body:JSON.stringify({prompt,promptB:prompt!==other?other:undefined,docIds:p.docs,focus:[...(p.preferences.priorities??[]),p.preferences.focus].filter(Boolean).join('、'),endpoint:p.preferences.endpoint??settings.lightweight})});
      if(!res.ok)throw Error('规划请求失败');
      const data=await res.json();
      const original=validateContract(data.contract);
      if(!ctrl.signal.aborted)editPlanning(sid,exp.id,{...p,status:'ready',history,key:data.key,original,draft:original,fallback:data.fallback,
        attempts:data.usage?[...(p.attempts??[]),data.usage]:p.attempts});
    }catch{
      if(ctrl.signal.aborted)editPlanning(sid,exp.id,{...p,status:'paused'});
      else{
        const original=defaultContract(prompt);
        editPlanning(sid,exp.id,{...p,status:'ready',key:undefined,original,draft:original,history,fallback:'规划请求失败，使用本地量表'});
      }
    }finally{planRequests.current.delete(exp.id)}
  };

  /** 更新实验卡的一侧；按“会话 id + 实验 id”定位，切换会话后结果仍回到原卡片 */
  const updateExperimentSide = (
    sessionId: string,
    expId: string,
    side: 'a' | 'b',
    updater: (msg: ChatMessage, exp: CompareExperiment) => { msg: ChatMessage; durationMs?: number }
  ) => {
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== sessionId) return s;
        return {
          ...s,
          updatedAt: new Date().toISOString(),
          compareExperiments: (s.compareExperiments || []).map((e) => {
            if (e.id !== expId) return e;
            const res = updater(side === 'a' ? e.responseA : e.responseB, e);
            return side === 'a'
              ? { ...e, responseA: res.msg, durationMsA: res.durationMs ?? e.durationMsA }
              : { ...e, responseB: res.msg, durationMsB: res.durationMs ?? e.durationMsB };
          }),
        };
      })
    );
  };

  /** 一侧事件流的接收状态：断流恢复据此知道任务标识、状态和任务开始前的消息 */
  type SideTracker = {
    /** 任务事件只出现在 Direct 阶段的 done 之后，preTask 只累积 done（含）之前的事件 */
    preTask: ChatMessage;
    replyText: string;
    directDone: boolean;
    taskDoneSeen: boolean;
    taskStartMs: number;
    taskId?: string;
    taskState?: string;
  };
  const newSideTracker = (preTask: ChatMessage): SideTracker => ({
    preTask,
    replyText: '',
    directDone: false,
    taskDoneSeen: false,
    taskStartMs: 0,
  });

  /** 把一个事件应用到一侧消息（首次接收与断线回放共用） */
  const applySideEvent = (sessionId: string, expId: string, side: 'a' | 'b', t0: number, event: StreamEvent) => {
    const elapsed = Math.round(performance.now() - t0);
    const isFirstVisibleDelta = event.type === 'text_delta' && event.delta.trim().length > 0;
    updateExperimentSide(sessionId, expId, side, (m) => {
      const reduced = reduceMessageWithStreamEvent(m, event, refreshSkills, refreshDags, refreshCognition);
      return {
        msg:
          isFirstVisibleDelta && reduced.firstOutputMs === undefined
            ? { ...reduced, firstOutputMs: elapsed }
            : reduced,
        durationMs: event.type === 'done' || event.type === 'error' ? elapsed : undefined,
      };
    });
  };

  /** 浏览器到服务端的流断了，但任务仍在服务端执行：订阅任务事件流补齐这一侧的结果 */
  const recoverExperimentSide = async (
    sessionId: string,
    expId: string,
    side: 'a' | 'b',
    t0: number,
    signal: AbortSignal,
    track: SideTracker
  ) => {
    const id = track.taskId!;
    updateExperimentSide(sessionId, expId, side, (m) => ({ msg: { ...m, isStreaming: true, liveStatus: RECONNECTING_STATUS } }));
    const result = await recoverCompareTask({
      probe: () => probeTask(id),
      open: async (after) => {
        const res = await fetch(`/api/tasks/${id}/stream?after=${after}`, { signal });
        if (!res.ok || !res.body) throw new Error(`任务订阅失败 (${res.status})`);
        return res.body.getReader();
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      reset: () => {
        track.replyText = '';
        updateExperimentSide(sessionId, expId, side, (m) => ({
          msg: { ...track.preTask, isStreaming: true, liveStatus: RECONNECTED_STATUS, firstOutputMs: m.firstOutputMs, routeTraceId: m.routeTraceId, runStartedAt: m.runStartedAt },
        }));
      },
      onEvent: (event) => {
        if (event.type === 'text_delta') track.replyText += event.delta;
        // 原连接已记过任务用量时不重复记
        if (event.type === 'done' && event.usage && !track.taskDoneSeen) {
          recordUsageIntoStats(sessionId, event.usage, event.usageBreakdown);
        }
        applySideEvent(sessionId, expId, side, t0, event);
      },
    });
    updateExperimentSide(sessionId, expId, side, (m) => {
      if (result.kind === 'missing') return { msg: { ...m, ...lostTaskPatch(m) } };
      if (result.kind === 'unreachable') return { msg: { ...m, ...interruptedPatch(m) } };
      const { task, truncated } = result;
      // 早期事件被裁掉时，正文以任务记录里归并好的输出为准
      const text = task.outputs.map((p) => (p.kind === 'text' ? p.text : '')).join('');
      const base = truncated && text ? { ...m, content: text } : m;
      return {
        msg: { ...base, ...settledPatch(base, task) },
        // 耗时按服务端任务起止计算，不把断线重连的等待算进去
        durationMs: task.createdAt && task.updatedAt
          ? Math.min(Math.round(performance.now() - t0), track.taskStartMs + Date.parse(task.updatedAt) - Date.parse(task.createdAt))
          : undefined,
      };
    });
  };

  /** 读完一侧的事件流（聊天流或任务续传流），边读边写回实验卡；返回回答正文 */
  const consumeSideStream = async (
    res: Response,
    sessionId: string,
    expId: string,
    side: 'a' | 'b',
    t0: number,
    createdTaskIds: string[],
    track: SideTracker
  ): Promise<string> => {
    if (!res.ok || !res.body) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `请求失败 (${res.status})`);
    }
    const routeTraceId = res.headers.get('x-trace-id');
    if (routeTraceId) updateExperimentSide(sessionId, expId, side, (m) => ({ msg: { ...m, routeTraceId } }));
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    while (true) {
      // 服务端有心跳：长时间收不到任何字节就是连接已死
      const { done, value } = await readWithIdleTimeout(reader, SSE_IDLE_LIMIT_MS);
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split('\n\n');
      buffer = frames.pop() || '';
      for (const frame of frames) {
        const line = frame.split('\n').find((l) => l.startsWith('data: '));
        if (!line) continue;
        let event: StreamEvent;
        try {
          event = JSON.parse(line.slice(6)) as StreamEvent;
        } catch {
          continue;
        }
        if (event.type === 'task_created') {
          createdTaskIds.push(event.task.taskId);
          track.taskId = event.task.taskId;
          track.taskState = event.task.state;
          track.taskStartMs = Math.round(performance.now() - t0);
        }
        if (event.type === 'task_update') track.taskState = event.state;
        if (event.type === 'text_delta') track.replyText += event.delta;
        if (event.type === 'done' && event.usage) {
          recordUsageIntoStats(sessionId, event.usage, event.usageBreakdown);
          if (track.directDone) track.taskDoneSeen = true;
        }
        if (!track.directDone) track.preTask = reduceMessageWithStreamEvent(track.preTask, event, () => {}, () => {}, () => {});
        if (event.type === 'done') track.directDone = true;
        applySideEvent(sessionId, expId, side, t0, event);
      }
    }
    return track.replyText;
  };

  /** 流结束、被用户停止或出错时给一侧收口 */
  const settleExperimentSide = (sessionId: string, expId: string, side: 'a' | 'b', t0: number, signal: AbortSignal, err?: unknown) => {
    const elapsed = Math.round(performance.now() - t0);
    updateExperimentSide(sessionId, expId, side, (m, e) => {
      const known = side === 'a' ? e.durationMsA : e.durationMsB;
      // 停止优先于错误：中止请求抛出的异常不是这一侧的失败
      const stopped = signal.aborted && m.taskState !== 'completed' && m.taskState !== 'failed';
      const error = stopped ? undefined : err ? (err instanceof Error ? err.message : '流式处理中断') : m.error;
      return {
        msg: {
          ...m,
          isStreaming: false,
          liveStatus: undefined,
          error,
          stopped: stopped || m.stopped,
          taskState: stopped && m.taskId ? 'cancelled' : m.taskState,
          traces: closeRunningTraces(m.traces, !error && !stopped, stopped ? '已终止' : error),
        },
        durationMs: err || stopped ? elapsed : (known ?? elapsed),
      };
    });
  };

  /** 发起一侧的回答请求（首次运行，或没有后台任务可续传时的重跑） */
  const runExperimentSide = async (
    session: ChatSession,
    experiment: CompareExperiment,
    side: 'a' | 'b',
    signal: AbortSignal,
    createdTaskIds: string[]
  ): Promise<string> => {
    const resolved = resolveSide(experiment.spec, side);
    const sessCtx = session.contextConfig || DEFAULT_CONTEXT_CONFIG;
    const combinedInstructions = [
      userMemoryNote.trim() ? `【个人全局记忆】\n${userMemoryNote.trim()}` : '',
      sessCtx.customInstructions.trim() ? `【当前会话上下文规则】\n${sessCtx.customInstructions.trim()}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    // 串行时轮到这一侧才开始计时：t0 用于实测耗时，runStartedAt 用于执行轨迹的实时计时，两者都不含等待另一侧的时间
    const runStartedAt = Date.now();
    const initialMsg = { ...(side === 'a' ? experiment.responseA : experiment.responseB), liveStatus: undefined, runStartedAt };
    const track = newSideTracker(initialMsg);
    updateExperimentSide(session.id, experiment.id, side, (m) => ({ msg: { ...m, liveStatus: undefined, runStartedAt } }));
    const t0 = performance.now();
    try {
      signal.throwIfAborted();
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          workbookId: session.workbook?.workbookId,
          docIds: session.documents.map((d) => d.docId),
          // 该侧实际收到的提示 = 共享提示 + 该侧追加内容（追加为空则与共享提示相同）
          prompt: composePrompt(experiment.userMessage.content, resolved.promptAddition),
          history: [],
          settings: { ...resolved.settings, tokenPolicy: experiment.run?.tokenPolicy },
          contextConfig: { ...sessCtx, customInstructions: combinedInstructions },
          enterpriseAssets,
          // 同一个实验的 A、B 共用运行标识：服务端据此让两侧复用同一次工具结果，差异只来自变量本身；
          // 同时它也是"这是对照运行"的标记（写入拦截靠它），所以关闭共用时只关共用、不去掉它
          compareRunId: experiment.id,
          shareToolResults: experiment.run?.shareToolResults,
        }),
      });
      await consumeSideStream(res, session.id, experiment.id, side, t0, createdTaskIds, track);
      // 连接被正常关闭但任务还没结束（中间代理提前收尾），同样要补齐
      if (!signal.aborted && track.taskId && (track.taskState === 'queued' || track.taskState === 'running')) {
        await recoverExperimentSide(session.id, experiment.id, side, t0, signal, track);
      }
      settleExperimentSide(session.id, experiment.id, side, t0, signal);
    } catch (err) {
      if (track.taskId && !signal.aborted) {
        await recoverExperimentSide(session.id, experiment.id, side, t0, signal, track);
        settleExperimentSide(session.id, experiment.id, side, t0, signal);
      } else {
        settleExperimentSide(session.id, experiment.id, side, t0, signal, err);
      }
    }
    return track.replyText;
  };

  /**
   * 重试实验里失败的一侧。有后台任务时走任务重试（长文档从服务端断点继续），任务若其实还在跑
   * 或已经跑完，只重新订阅；没有任务、或服务端已无记录时，按原配置重新发起这一侧。
   */
  const retryExperimentSide = async (sessionId: string, expId: string, side: 'a' | 'b') => {
    const session = sessions.find((s) => s.id === sessionId);
    const exp = session?.compareExperiments?.find((e) => e.id === expId);
    // 同一会话里一次只跑一件事，避免两个流同时改同一张卡
    if (!session || !exp || (abortControllersRef.current.get(sessionId)?.size ?? 0) > 0) return;
    judgeAbortRef.current.get(expId)?.abort();
    const controller = new AbortController();
    beginStream(sessionId, controller);
    const prev = side === 'a' ? exp.responseA : exp.responseB;
    const cleared: ChatMessage = {
      ...prev,
      content: '',
      surfaces: [],
      artifacts: [],
      sources: [],
      suggestions: [],
      usage: undefined,
      firstOutputMs: undefined,
      durationMs: undefined,
      runStartedAt: Date.now(),
      error: undefined,
      stopped: false,
      isStreaming: true,
      liveStatus: '正在重试',
    };
    // 输出变了，旧的评审与建议不再对应当前结果：评审移入历史
    updateSession(sessionId, (s) => ({
      ...s,
      compareExperiments: (s.compareExperiments || []).map((e) =>
        e.id !== expId
          ? e
          : {
              ...e,
              ...(side === 'a' ? { responseA: cleared, durationMsA: undefined } : { responseB: cleared, durationMsB: undefined }),
              pastReviews: e.judge ? [...(e.pastReviews ?? []), e.judge] : e.pastReviews,
              judge: undefined,
              advice: undefined,
              retried: [...new Set([...(e.retried ?? []), side])],
            }
      ),
    }));
    const createdTaskIds: string[] = prev.taskId ? [prev.taskId] : [];
    const t0 = performance.now();
    try {
      let after: number | undefined;
      if (prev.taskId) {
        const probe = await fetch(`/api/tasks/${prev.taskId}`, { signal: controller.signal });
        if (probe.ok) {
          let { task } = (await probe.json()) as { task: TaskRecord };
          after = 0;
          if (task.state === 'failed') {
            const res = await fetch(`/api/tasks/${prev.taskId}/retry`, { method: 'POST' });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || `重试失败 (${res.status})`);
            task = (data as { task: TaskRecord }).task;
            // 只接收这次重试的事件，不回放上一次失败的过程
            after = Math.max(0, task.lastEventSeq - 1);
          }
        } else if (probe.status !== 404) {
          throw new Error(`读取任务状态失败 (${probe.status})`);
        }
      }
      if (after === undefined) {
        // 重新发起：旧任务标识不能带到新的回答上
        updateExperimentSide(sessionId, expId, side, (m) => ({
          msg: { ...m, taskId: undefined, taskState: undefined, taskDetail: undefined, executionPath: undefined, routingDegraded: undefined, traces: [] },
        }));
        await runExperimentSide(session, exp, side, controller.signal, createdTaskIds);
      } else {
        const res = await fetch(`/api/tasks/${prev.taskId}/stream?after=${after}`, { signal: controller.signal });
        await consumeSideStream(res, sessionId, expId, side, t0, createdTaskIds, newSideTracker(cleared));
        settleExperimentSide(sessionId, expId, side, t0, controller.signal);
      }
    } catch (err) {
      settleExperimentSide(sessionId, expId, side, t0, controller.signal, err);
    } finally {
      if (controller.signal.aborted) {
        for (const id of createdTaskIds) {
          void fetch(`/api/tasks/${id}/cancel`, { method: 'POST' }).catch(() => undefined);
        }
      }
      endStream(sessionId, controller);
    }
  };

  const sendExperimentToSession = async (session: ChatSession, draft: ExperimentDraft, promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || isStreaming) return;
    // 配置快照：base 取运行这一刻的全局设置，之后改设置不会影响这张卡的归因
    const spec = draftToSpec(draft, settings);
    const check = validateExperiment(spec);
    if (!check.ok) {
      setBannerError(check.error);
      return;
    }
    setBannerError(null);
    const sideA = resolveSide(spec, 'a');
    const sideB = resolveSide(spec, 'b');

    const activeAttachments: ChatAttachmentChip[] = [
      ...(session.workbook
        ? [{ id: session.workbook.workbookId, name: session.workbook.fileName, kind: 'excel' as const, detail: `${session.workbook.tables.length} 表` }]
        : []),
      ...session.documents.map((d) => ({ id: d.docId, name: d.fileName, kind: 'document' as const, detail: `${d.charCount} 字` })),
    ];

    if(draft.evaluation?.mode==='template'&&!draft.evaluation.template){setBannerError('请先选择评测模板');return}
    const expId = `exp_${Date.now()}`;
    const userMessage: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: trimmed,
      createdAt: new Date().toISOString(),
      attachments: activeAttachments.length > 0 ? activeAttachments : undefined,
    };
    const makePlaceholder = (side: 'a' | 'b', modelId: string): ChatMessage => ({
      id: `${side}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'assistant',
      content: '',
      createdAt: new Date().toISOString(),
      activeModel: modelId,
      traces: [],
      surfaces: [],
      artifacts: [],
      sources: [],
      installedSkills: [],
      suggestions: [],
      isStreaming: true,
    });
    // 运行方式在发送这一刻决定并记进实验卡：串行时当场随机先后，之后评审与建议都按它披露
    const run: RunInfo = buildRunInfo({ ...(draft.run ?? DEFAULT_RUN_OPTIONS), tokenPolicy: tokenPolicy(draft.run?.tokenPolicy) });
    const waitingSide = run.mode === 'serial' && run.order ? run.order[1] : undefined;
    const preferences={...draft.evaluation,endpoint:draft.evaluation?.endpoint??settings.lightweight};
    const template=preferences.mode==='template'?preferences.template:undefined;
    const experiment: CompareExperiment = {
      planning:{preferences,docs:enterpriseAssets==='none'?[]:session.documents.map(d=>d.docId),original:template,draft:template,
        status:preferences.mode==='off'?'off':template?'ready':preferences.mode==='manual'?'paused':'pending'},
      id: expId,
      createdAt: new Date().toISOString(),
      run,
      spec,
      userMessage,
      responseA: { ...makePlaceholder('a', sideA.settings.lightweight.modelId), liveStatus: waitingSide === 'a' ? '等待另一侧先跑完（串行运行）' : undefined },
      responseB: { ...makePlaceholder('b', sideB.settings.lightweight.modelId), liveStatus: waitingSide === 'b' ? '等待另一侧先跑完（串行运行）' : undefined },
    };

    const targetSessionId = session.id;
    updateSession(targetSessionId, (s) => ({ ...s, compareExperiments: [...(s.compareExperiments || []), experiment] }));

    if(experiment.planning?.status==='pending')void requestPlanning(targetSessionId,experiment);

    // 停止按钮会中止这个控制器（见 handleStopStreaming）
    const controller = new AbortController();
    beginStream(targetSessionId, controller);
    const createdTaskIds: string[] = [];
    const runSide = (side: 'a' | 'b') => runExperimentSide(session, experiment, side, controller.signal, createdTaskIds);

    try {
      let replyA = '';
      if (run.mode === 'serial' && run.order) {
        // 串行：按记录的顺序依次运行；先跑的一侧失败不影响后跑的一侧（runSide 内部自己处理错误）
        for (const side of run.order) {
          const reply = await runSide(side);
          if (side === 'a') replyA = reply;
        }
      } else {
        [replyA] = await Promise.all([runSide('a'), runSide('b')]);
      }
      // 对照会话只在第一个实验后命名
      if (!session.compareExperiments?.length && hasDefaultTitle(session)) void requestSessionTitle(session.id, trimmed, replyA);
    } finally {
      if (controller.signal.aborted) {
        for (const id of createdTaskIds) {
          void fetch(`/api/tasks/${id}/cancel`, { method: 'POST' }).catch(() => undefined);
        }
      }
      endStream(targetSessionId, controller);
    }
  };

  /**
   * 评审一张实验卡：把结构化实验定义与两侧材料发给评审模型，结果与建议一起写回这张实验卡。
   * 回写按"会话 id + 实验 id"定位，所以评审进行中切换会话也不会丢结果。
   */
  const runExperimentJudge = async (sessionId: string, expId: string, opts: JudgeRunOptions) => {
    const session = sessions.find((s) => s.id === sessionId);
    const exp = session?.compareExperiments?.find((e) => e.id === expId);
    if (!session || !exp || judgeAbortRef.current.has(expId)||exp.responseA.isStreaming||exp.responseB.isStreaming||exp.responseA.stopped||exp.responseB.stopped) return;
    const planning=exp.planning;
    if(planning && planning.status!=='ready')return;
    const contract=planning&&opts.mode==='quality'?validateContract(planning.draft):undefined;
    const at=new Date().toISOString();
    if(planning)editPlanning(sessionId,expId,{...planning,confirmed:contract,at,preferences:{...planning.preferences,automatic:false}});

    const sideA = resolveSide(exp.spec, 'a');
    const sideB = resolveSide(exp.spec, 'b');
    const promptA = composePrompt(exp.userMessage.content, sideA.promptAddition);
    const promptB = composePrompt(exp.userMessage.content, sideB.promptAddition);
    const ac = new AbortController();
    judgeAbortRef.current.set(expId, ac);
    setJudgingIds((prev) => new Set(prev).add(expId));
    setJudgeErrors((prev) => {
      const { [expId]: _drop, ...rest } = prev;
      return rest;
    });
    try {
      const res = await fetch('/api/ab/judge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ac.signal,
        body: JSON.stringify({
          endpoint: opts.endpoint,
          contract,confirmed:!!contract,docIds:planning?.docs,sourceKey:planning?.key,
          userPrompt: promptA,
          // 两侧提示不同（提示词变量 / 整体配置带追加）时一并送给评审模型
          userPromptB: promptB !== promptA ? promptB : undefined,
          mode: opts.mode,
          experiment: toJudgeExperiment(exp.spec),
          // 运行方式只用于在报告里披露，不进评审提示词
          run: exp.run,
          sideA: buildSideInput(exp.responseA, exp.durationMsA, exp.responseA.activeModel || sideA.settings.lightweight.modelId, sideA.settings),
          sideB: buildSideInput(exp.responseB, exp.durationMsB, exp.responseB.activeModel || sideB.settings.lightweight.modelId, sideB.settings),
          hasLoadedContext: Boolean(session.workbook) || (planning?.docs.length??session.documents.length)>0,
          swapCheck: opts.swapCheck,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '评审失败');
      const report = data.report as AbJudgeReport;
      report.recommendation=contract?planning?.original:undefined;
      report.confirmedAt=at;
      const metrics = {
        a: computeSideMetrics(exp.responseA, exp.durationMsA),
        b: computeSideMetrics(exp.responseB, exp.durationMsB),
      };
      const advice = buildAdvice({
        variable: exp.spec.a.variable,
        report,
        a: { usage: exp.responseA.usage, durationMs: exp.durationMsA, error: exp.responseA.error },
        b: { usage: exp.responseB.usage, durationMs: exp.durationMsB, error: exp.responseB.error },
        metrics,
        run: exp.run,
      });
      // 评审结论与建议存进实验卡本身，随会话保存
      updateSession(
        sessionId,
        (s) => ({
          ...s,
          compareExperiments: (s.compareExperiments || []).map((e) => (e.id === expId ? { ...e,pastReviews:e.judge?[...(e.pastReviews??[]),e.judge]:e.pastReviews, judge: report, advice:report.unranked?undefined:advice } : e)),
        }),
        false
      );
    } catch (err) {
      if (!ac.signal.aborted) {
        setJudgeErrors((prev) => ({ ...prev, [expId]: err instanceof Error ? err.message : '评审失败' }));
      }
    } finally {
      judgeAbortRef.current.delete(expId);
      setJudgingIds((prev) => {
        const next = new Set(prev);
        next.delete(expId);
        return next;
      });
    }
  };

  return {
    judgingIds,
    judgeErrors,
    judgeAbortRef,
    planRequests,
    sendExperimentToSession,
    runExperimentJudge,
    editPlanning,
    requestPlanning,
    retryExperimentSide,
  };
}
