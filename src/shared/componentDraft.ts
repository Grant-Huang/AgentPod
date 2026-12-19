import type { A2UIComponent } from './types.ts';

export interface CollectedSnapshot {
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
  snapshot?: A2UIComponent;
  issue?: string;
}
export interface ComponentDraft {
  target: string;
  base: string | null;
  revision: number;
  items: DraftItem[];
  stale?: boolean;
}
