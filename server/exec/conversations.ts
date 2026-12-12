/**
 * Conversation 状态（与 Execution 状态分离、独立管理）。
 *
 *  receiving   收到用户消息
 *  responding  Direct 正在即时响应（含确认语）
 *  waiting     有后台任务运行中，会话仍可接收新消息
 *  continuing  无进行中的任务，会话继续
 */
import type { ConversationSnapshot, ConversationState } from '../../src/shared/types.ts';
import type { TaskManager } from './tasks.ts';
import { isActiveState } from './tasks.ts';

export class ConversationRegistry {
  private states = new Map<string, ConversationState>();
  private updatedAt = new Map<string, string>();
  /** 正在处理中的回合数：回合进行中不应被后台任务的状态变化覆盖为 waiting/continuing */
  private busyTurns = new Map<string, number>();
  private readonly tasks: TaskManager;

  constructor(tasks: TaskManager) {
    this.tasks = tasks;
    // 后台任务状态变化 → 若会话当前没有进行中的回合，则重新结算
    tasks.onTaskState((t) => {
      if ((this.busyTurns.get(t.conversationId) || 0) === 0) this.settle(t.conversationId);
    });
  }

  get(conversationId: string): ConversationSnapshot {
    const active = this.tasks
      .list({ conversationId })
      .filter((t) => isActiveState(t.state))
      .map((t) => t.taskId);
    return {
      conversationId,
      state: this.states.get(conversationId) ?? (active.length ? 'waiting' : 'continuing'),
      activeTaskIds: active,
      updatedAt: this.updatedAt.get(conversationId) || new Date().toISOString(),
    };
  }

  beginTurn(conversationId: string): ConversationState {
    this.busyTurns.set(conversationId, (this.busyTurns.get(conversationId) || 0) + 1);
    return this.set(conversationId, 'receiving');
  }

  responding(conversationId: string): ConversationState {
    return this.set(conversationId, 'responding');
  }

  /** 回合结束：有活跃任务 → waiting，否则 → continuing */
  endTurn(conversationId: string): ConversationState {
    this.busyTurns.set(conversationId, Math.max(0, (this.busyTurns.get(conversationId) || 1) - 1));
    return this.settle(conversationId);
  }

  private settle(conversationId: string): ConversationState {
    // 含待审批任务：会话仍在等待该任务的结果
    const hasActive = this.tasks.list({ conversationId, activeOnly: true }).length > 0;
    return this.set(conversationId, hasActive ? 'waiting' : 'continuing');
  }

  private set(conversationId: string, state: ConversationState): ConversationState {
    this.states.set(conversationId, state);
    this.updatedAt.set(conversationId, new Date().toISOString());
    return state;
  }
}
