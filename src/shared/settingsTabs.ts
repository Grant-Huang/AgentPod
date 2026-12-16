/**
 * 设置弹窗的 4 组一级页签与子视图映射（前后端/测试共用纯逻辑，不依赖 DOM 或 Node 模块）。
 *
 * 将原本 9 个平铺一级 Tab 收拢为 4 个清晰分组：
 *  1. models       模型与密钥（双层模型路由 + 服务商/搜索密钥）
 *  2. capabilities 技能与编排（技能中心 + 工具中心 + 工作流 DAG + 防重与冲突策略）
 *  3. knowledge    知识与词典（记忆/Soul/Taste 认知体系 + 会议词典）
 *  4. world        外部世界（MCP World Adapter 连接、域权威矩阵、能力收窄、模型视图与缺口账本）
 *
 * 同时完整兼容所有历史深链参数（initialTab='gateway'|'keys'|'dag'|'cognition'|'glossary'|'skills'|'tools'|'world'|'global'）。
 */

export type SettingsGroupTab = 'models' | 'capabilities' | 'knowledge' | 'world';

export type ModelsSubTab = 'gateway' | 'keys';
export type CapabilitiesSubTab = 'skills' | 'tools' | 'dag' | 'policy';
export type KnowledgeSubTab = 'cognition' | 'glossary';

export type SettingsSubSection = ModelsSubTab | CapabilitiesSubTab | KnowledgeSubTab | 'world';

export type SettingsModalTab =
  | SettingsGroupTab
  | 'gateway'
  | 'keys'
  | 'dag'
  | 'cognition'
  | 'glossary'
  | 'skills'
  | 'tools'
  | 'global';

export interface ResolvedSettingsRoute {
  group: SettingsGroupTab;
  section: SettingsSubSection;
}

export function resolveSettingsRoute(tab: SettingsModalTab = 'gateway'): ResolvedSettingsRoute {
  switch (tab) {
    case 'models':
    case 'gateway':
      return { group: 'models', section: 'gateway' };
    case 'keys':
      return { group: 'models', section: 'keys' };
    case 'capabilities':
    case 'skills':
      return { group: 'capabilities', section: 'skills' };
    case 'tools':
      return { group: 'capabilities', section: 'tools' };
    case 'dag':
      return { group: 'capabilities', section: 'dag' };
    case 'global':
      return { group: 'capabilities', section: 'policy' };
    case 'knowledge':
    case 'cognition':
      return { group: 'knowledge', section: 'cognition' };
    case 'glossary':
      return { group: 'knowledge', section: 'glossary' };
    case 'world':
      return { group: 'world', section: 'world' };
  }
}
