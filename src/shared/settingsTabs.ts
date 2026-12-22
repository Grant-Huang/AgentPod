/**
 * 设置弹窗的一级分组与扁平二级子视图映射（前后端/测试共用纯逻辑，不依赖 DOM 或 Node 模块）。
 *
 * 每组一级页签内最多一层二级切换：
 *  1. models       模型（模型选择与调度 + 服务商与密钥 + Agent）
 *  2. execution    路由与执行（路由 + 权限）
 *  3. knowledge    记忆与词典（业务记忆 + 人设与准则 + 输出品味 + 会议词典）
 *  4. capabilities 技能与工作流（资产中心：技能 + 工作流）
 *  5. world        外部世界（资产中心：World Client 连接、域管理、能力开关与数据缺口）
 *
 * 同时兼容全部历史深链参数（gateway / keys / routing / agent / skills / tools / dag / global / advanced / cognition / glossary / world）。
 */

export type SettingsGroupTab = 'models' | 'execution' | 'capabilities' | 'knowledge' | 'world';

export type ModelsSubTab = 'gateway' | 'keys' | 'agent';
export type ExecutionSubTab = 'routing' | 'advanced';
export type CapabilitiesSubTab = 'skills' | 'dag';
export type KnowledgeSubTab = 'memory' | 'soul' | 'taste' | 'glossary';

export type SettingsSubSection = ModelsSubTab | ExecutionSubTab | CapabilitiesSubTab | KnowledgeSubTab | 'world';

export type SettingsModalTab =
  | SettingsGroupTab
  | 'gateway'
  | 'routing'
  | 'agent'
  | 'keys'
  | 'dag'
  | 'cognition'
  | 'memory'
  | 'soul'
  | 'taste'
  | 'glossary'
  | 'skills'
  | 'tools'
  | 'advanced'
  | 'global';

export interface ResolvedSettingsRoute {
  group: SettingsGroupTab;
  section: SettingsSubSection;
}

/** 业务连接、技能和工作流进入资产中心；模型、路由与执行、记忆留在设置。 */
export type SettingsSurface = 'settings' | 'assets';

const SETTINGS_MODAL_TABS: readonly SettingsModalTab[] = [
  'models',
  'execution',
  'capabilities',
  'knowledge',
  'world',
  'gateway',
  'routing',
  'agent',
  'keys',
  'dag',
  'cognition',
  'memory',
  'soul',
  'taste',
  'glossary',
  'skills',
  'tools',
  'advanced',
  'global',
];

export function isSettingsModalTab(value: string): value is SettingsModalTab {
  return (SETTINGS_MODAL_TABS as readonly string[]).includes(value);
}

export function resolveSettingsSurface(tab: SettingsModalTab = 'gateway'): SettingsSurface {
  const route = resolveSettingsRoute(tab);
  if (route.group === 'world' || route.group === 'capabilities') return 'assets';
  return 'settings';
}

/** 兼容 `?settings=skills` 与 `#settings=world` 这类旧链接。 */
export function readLegacySettingsTab(search: string, hash: string): SettingsModalTab | null {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const fromQuery = params.get('settings');
  if (fromQuery && isSettingsModalTab(fromQuery)) return fromQuery;
  const rawHash = hash.startsWith('#') ? hash.slice(1) : hash;
  const hashParams = new URLSearchParams(rawHash.includes('=') ? rawHash : '');
  const fromHash = hashParams.get('settings') ?? (isSettingsModalTab(rawHash) ? rawHash : null);
  if (fromHash && isSettingsModalTab(fromHash)) return fromHash;
  return null;
}

export function resolveSettingsRoute(tab: SettingsModalTab = 'gateway'): ResolvedSettingsRoute {
  switch (tab) {
    case 'models':
    case 'gateway':
      return { group: 'models', section: 'gateway' };
    case 'keys':
      return { group: 'models', section: 'keys' };
    case 'agent':
      return { group: 'models', section: 'agent' };
    case 'execution':
    case 'routing':
      return { group: 'execution', section: 'routing' };
    case 'tools':
    case 'global':
    case 'advanced':
      return { group: 'execution', section: 'advanced' };
    case 'capabilities':
    case 'skills':
      return { group: 'capabilities', section: 'skills' };
    case 'dag':
      return { group: 'capabilities', section: 'dag' };
    case 'knowledge':
    case 'cognition':
    case 'memory':
      return { group: 'knowledge', section: 'memory' };
    case 'soul':
      return { group: 'knowledge', section: 'soul' };
    case 'taste':
      return { group: 'knowledge', section: 'taste' };
    case 'glossary':
      return { group: 'knowledge', section: 'glossary' };
    case 'world':
      return { group: 'world', section: 'world' };
  }
}
