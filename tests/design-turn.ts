import { runDesignTurn as run } from '../server/desktopDesigner.ts';

type Params = Parameters<typeof run>[0];
type Judge = NonNullable<Params['invokeIntentModel']>;

/** 假的“去掉 / 恢复”判断模型：固定返回给定的对象，不给就是没有这类要求 */
export const says = (...intents: Array<[kind: 'exclude' | 'restore', target: string]>): Judge =>
  async () => ({ text: JSON.stringify({ intents: intents.map(([kind, target]) => ({ kind, target })) }), toolCalls: [] });

/** 与正式的 runDesignTurn 相同，只是默认认为用户没有要求去掉或恢复内容，让各用例只关心自己的规划调用 */
export const runDesignTurn = (params: Params) => run({ invokeIntentModel: says(), ...params });
