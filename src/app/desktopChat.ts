/** 桌面对话发送前，把桌面信息和画布数据并入会话上下文。 */
import { DEFAULT_CONTEXT_CONFIG } from '../components/ContextDrawer';
import type { OperationsDesktop } from '../shared/desktopTypes';
import type { ChatSession } from '../shared/types';

export function withDesktopContext(desktop: OperationsDesktop, session: ChatSession, canvasContext: string): ChatSession {
  const curVer = desktop.versions.find((v) => v.id === desktop.activeVersionId) ?? null;
  const desktopCtxText = [
    `【当前制造运营工作桌面上下文】`,
    '解释当前画面时优先引用画布已有结果并说明范围和时间。询问最新数据时重新只读查询。新增组件只生成候选，不改变运行版。缺少工具、来源或字段时明确缺口和下一步，不用模拟值补齐。',
    `桌面名称：${desktop.name}（分类：${desktop.category}）`,
    curVer ? `当前版本：v${curVer.versionNumber}（已固化运行态）` : '',
    curVer?.manifest.worldIds.length ? `绑定世界：${curVer.manifest.worldIds.join('、')}` : '',
    curVer?.manifest.operations.length
      ? `桌面绑定操作：${curVer.manifest.operations.map((o) => `${o.label}(${o.worldId}.${o.operationId})`).join('、')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const prevCtx = session.contextConfig || DEFAULT_CONTEXT_CONFIG;
  return {
    ...session,
    contextConfig: {
      ...prevCtx,
      desktopWorldIds: curVer?.manifest.worldIds ?? [],
      ...(canvasContext ? { desktopCanvas: canvasContext } : {}),
      // 桌面元数据在前，用户自己的自定义指令排在最后
      customInstructions: [desktopCtxText, prevCtx.customInstructions.trim()].filter(Boolean).join('\n\n'),
    },
  };
}
