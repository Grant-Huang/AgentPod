import type { GatewayTurnMessage } from '../gateway.ts';
import type { StreamEvent } from '../../src/shared/types.ts';

/** 模型发起的一次工具调用，以及把结果写回对话与事件流所需的东西 */
export interface ToolCallContext {
  call: { id: string; name: string; args: Record<string, unknown>; argsError?: string };
  stepCount: number;
  emit: (ev: StreamEvent) => void;
  conversation: GatewayTurnMessage[];
}

/** 模型返回的一次工具调用 */
export type ToolCall = ToolCallContext['call'];
