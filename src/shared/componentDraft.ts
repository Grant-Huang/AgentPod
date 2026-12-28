import type { A2UIComponent } from './types.ts';

export const factoryWindows = {
  currentShift: '当前班次',
  previousShift: '上一班次',
  productionDay: '本生产日',
  previousProductionDay: '上一生产日',
  workday: '最近工作日（含当日）',
  previousWorkday: '前一工作日',
};
export type FactoryWindow = keyof typeof factoryWindows;
export interface CollectedSnapshot {
  binding?: string;
  rolling?: FactoryWindow | 'today' | 'yesterday' | '7d' | '30d';
  component: A2UIComponent;
  messageId: string;
  sessionId: string;
  workbookId?: string;
  object: string;
  window: string;
  grain: string;
}
export interface DraftItem extends Omit<CollectedSnapshot, 'component'> {
  id: string;
  title: string;
  source: string;
  unit: string;
  savedAt?: string;
  live?: { snapshot: A2UIComponent; note: string; checkedAt: string };
  kind?: A2UIComponent['kind'];
  snapshot?: A2UIComponent;
  issue?: string;
}
export type BusinessTile = {
  id: string;
  title: string;
  detail: boolean;
  modes?: FactoryWindow[];
  windowLabel?: string;
  result?: import('./desktopBlocks.ts').DesktopBlockResult;
  issue?: string;
  checkedAt?: string;
};
export interface Composition {
  split?: boolean;
  windows?: Record<string, FactoryWindow>;
  items: DraftItem[];
  columns: import('./componentLayout.ts').Columns;
  tiles: import('./componentLayout.ts').Tile[];
  revision: number;
  base: string | null;
  draftBase: string | null;
  /** 纯组件桌面的读取范围。仅用于核对绑定凭据，不授权页面直接调用。 */
  componentQueries?: { worldId: string; operationId: string }[];
}
export interface ComponentDraft {
  blocks?: BusinessTile[];
  layout?: Pick<Composition, 'columns' | 'tiles' | 'split' | 'windows' | 'componentQueries'>;
  target: string;
  base: string | null;
  revision: number;
  items: DraftItem[];
  stale?: boolean;
}

/** 保留的个人首页标识，不属于固化桌面库。 */
export const HOME_ID = 'personal:home';
export const homeDesktop: import('./desktopTypes.ts').OperationsDesktop = {
  id: HOME_ID,
  name: '首页',
  description: '个人组件 · 动态数据与快照',
  category: 'custom',
  versions: [],
  activeVersionId: null,
  createdAt: '',
  updatedAt: '',
};
export const homeSummary: import('./desktopTypes.ts').DesktopSummary = {
  ...homeDesktop,
  activeVersionNumber: null,
  activeVersionStarred: false,
  hasWriteOps: false,
  worldIds: [],
  intents: [],
  acceptsParams: [],
  versionCount: 0,
};

/** 可信单用户阶段不按套餐限制。后续须在服务端按身份和对象授权。 */
export const workspaceCapabilities = {
  compare: true,
  design: true,
  inspectSource: true,
  compose: true,
  homeAdd: true,
  homeRemove: true,
  homeOrder: true,
  limits: { created: Infinity, accessible: Infinity, designs: Infinity, homeItems: Infinity },
};
