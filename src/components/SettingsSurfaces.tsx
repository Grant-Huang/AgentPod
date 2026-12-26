/** 资产中心（整页）与统一设置（弹窗）：两处用同一份目录数据，只是显示的页不同。 */
import type { Catalog } from '../app/useCatalog';
import type { SettingsSurfacesState } from '../app/useSettingsSurfaces';
import type { DesktopProposals } from '../shared/desktopSuggestions';
import type { GatewaySettings } from '../shared/types';
import type { SuggestionPick } from './DesktopSuggestionPicker';
import { UnifiedSettingsModal } from './UnifiedSettingsModal';

interface SettingsSurfacesProps {
  surfaces: SettingsSurfacesState;
  catalog: Catalog;
  settings: GatewaySettings;
  onSaveSettings: (next: GatewaySettings) => void;
  onHandoffToNewSession: (title: string, prompt: string) => void;
  /** 把分析问题带进输入框 */
  onStartAnalysis: (draft: string) => void;
  /** 选中一条分析建议，进入工作桌面设计 */
  onStartSuggestion: (text: string, pick: SuggestionPick) => void;
  /** 让模型补充预设主题之外的分析 */
  onProposeAnalyses: () => Promise<DesktopProposals>;
  /** 把已核对过的分析叙述放进当前会话 */
  onPostAnalysis: (markdown: string) => void;
}

export function SettingsSurfaces({ surfaces, catalog, settings, onSaveSettings, onHandoffToNewSession, onStartAnalysis, onStartSuggestion, onProposeAnalyses, onPostAnalysis }: SettingsSurfacesProps) {
  const { closeAssetCenter } = surfaces;
  const shared = {
    settings,
    providers: catalog.providers,
    keys: catalog.keyStatuses,
    piStatus: catalog.piStatus,
    dags: catalog.dags,
    conflictPolicy: catalog.conflictPolicy,
    skills: catalog.skills,
    templates: catalog.skillTemplates,
    tools: catalog.tools,
    cognition: catalog.cognition,
    onSaveSettings,
    onKeysUpdated: catalog.applyKeys,
    onChangeConflictPolicy: catalog.handleChangeConflictPolicy,
    onRefreshDags: catalog.refreshDags,
    onRefreshSkills: catalog.refreshSkills,
    onRefreshTools: catalog.refreshTools,
    onRefreshCognition: catalog.refreshCognition,
  };
  return (
    <>
      <UnifiedSettingsModal
        {...shared}
        open={surfaces.assetCenterOpen}
        initialTab={surfaces.assetCenterTab}
        initialAssetSection={surfaces.assetCenterSection}
        surface="assets"
        presentation="page"
        onClose={closeAssetCenter}
        onHandoffToNewSession={(title, prompt) => {
          closeAssetCenter();
          onHandoffToNewSession(title, prompt);
        }}
        onStartAnalysis={(draft) => {
          onStartAnalysis(draft);
          closeAssetCenter();
        }}
        onProposeAnalyses={onProposeAnalyses}
        onStartSuggestion={(text, pick) => {
          onStartSuggestion(text, pick);
          closeAssetCenter();
        }}
        onPostAnalysisToChat={(markdown) => {
          onPostAnalysis(markdown);
          closeAssetCenter();
        }}
      />

      {/* Unified Settings Modal (Gateway · Keys · Tools · Cognition) */}
      <UnifiedSettingsModal
        {...shared}
        open={surfaces.settingsModalOpen}
        initialTab={surfaces.settingsInitialTab}
        surface="settings"
        onClose={surfaces.closeSettings}
        onHandoffToNewSession={onHandoffToNewSession}
      />
    </>
  );
}
