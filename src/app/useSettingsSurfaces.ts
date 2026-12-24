/** 设置弹窗与资产中心的开合：打开哪一页，关闭后回到会话原来的位置。 */
import { useEffect, useState } from 'react';
import type { SettingsModalTab } from '../components/UnifiedSettingsModal';
import { readLegacySettingsTab, resolveSettingsSurface } from '../shared/settingsTabs';
import type { ConversationViewport } from './useConversationViewport';

export type SettingsSurfacesState = ReturnType<typeof useSettingsSurfaces>;

export function useSettingsSurfaces({ rememberSessionReturn, restoreSessionReturn }: Pick<ConversationViewport, 'rememberSessionReturn' | 'restoreSessionReturn'>) {
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsModalTab>('gateway');
  const [assetCenterOpen, setAssetCenterOpen] = useState(false);
  const [assetCenterTab, setAssetCenterTab] = useState<SettingsModalTab>('world');
  const [assetCenterSection, setAssetCenterSection] = useState<'analyses' | 'manage'>('analyses');

  useEffect(() => {
    const tab = readLegacySettingsTab(window.location.search, window.location.hash);
    if (!tab) return;
    if (resolveSettingsSurface(tab) === 'assets') {
      setAssetCenterTab(tab);
      setAssetCenterSection('manage');
      setAssetCenterOpen(true);
      return;
    }
    setSettingsInitialTab(tab);
    setSettingsModalOpen(true);
  }, []);

  const openAssetCenter = (tab: SettingsModalTab = 'world', section: 'analyses' | 'manage' = 'manage') => {
    rememberSessionReturn();
    setAssetCenterTab(tab);
    setAssetCenterSection(section);
    setAssetCenterOpen(true);
  };

  useEffect(() => {
    if (!assetCenterOpen) return;
    rememberSessionReturn();
  }, [assetCenterOpen]);

  const closeAssetCenter = () => {
    setAssetCenterOpen(false);
    restoreSessionReturn();
  };

  const openUnifiedSettings = (tab: SettingsModalTab = 'gateway') => {
    if (resolveSettingsSurface(tab) === 'assets') {
      openAssetCenter(tab);
      return;
    }
    setSettingsInitialTab(tab);
    setSettingsModalOpen(true);
  };

  return {
    settingsModalOpen, settingsInitialTab, closeSettings: () => setSettingsModalOpen(false),
    assetCenterOpen, assetCenterTab, assetCenterSection, openAssetCenter, closeAssetCenter, openUnifiedSettings,
  };
}
