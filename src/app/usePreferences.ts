/** 存在本地的界面偏好：侧栏、模型设置、个人备注和字号。 */
import { useEffect, useState } from 'react';
import { SIDEBAR_DEFAULT_WIDTH, parseStoredSidebarWidth } from '../shared/sidebarLayout';
import type { ChatFontSize, GatewaySettings } from '../shared/types';
import {
  FONT_SIZE_STORAGE_KEY,
  SETTINGS_STORAGE_KEY,
  SIDEBAR_OPEN_STORAGE_KEY,
  SIDEBAR_WIDTH_STORAGE_KEY,
  USER_MEMORY_STORAGE_KEY,
  loadInitialChatFontSize,
  loadInitialSettings,
  loadInitialUserMemory,
} from './appStorage';

export type Preferences = ReturnType<typeof usePreferences>;

export function usePreferences() {
  // 会话历史栏：展开状态与宽度都记在本地，刷新后保持；分割线可拖拽调宽、点击折叠
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_OPEN_STORAGE_KEY) !== '0';
    } catch {
      return true;
    }
  });
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      return parseStoredSidebarWidth(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY));
    } catch {
      return SIDEBAR_DEFAULT_WIDTH;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_OPEN_STORAGE_KEY, sidebarOpen ? '1' : '0');
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(sidebarWidth));
    } catch {
      /* 隐私模式等场景下写入失败，忽略即可 */
    }
  }, [sidebarOpen, sidebarWidth]);

  const [settings, setSettings] = useState<GatewaySettings>(loadInitialSettings);
  const [userMemoryNote, setUserMemoryNote] = useState<string>(loadInitialUserMemory);
  const [chatFontSize, setChatFontSize] = useState<ChatFontSize>(loadInitialChatFontSize);

  const handleSaveSettings = (next: GatewaySettings) => {
    setSettings(next);
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore
    }
  };

  const handleSaveUserMemory = (note: string) => {
    setUserMemoryNote(note);
    try {
      localStorage.setItem(USER_MEMORY_STORAGE_KEY, note);
    } catch {
      // Ignore
    }
  };

  const handleChangeChatFontSize = (size: ChatFontSize) => {
    setChatFontSize(size);
    try {
      localStorage.setItem(FONT_SIZE_STORAGE_KEY, size);
    } catch {
      // Ignore
    }
  };

  /** 从折叠状态恢复侧栏，宽度回到默认 */
  const expandSidebar = () => {
    setSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
    setSidebarOpen(true);
  };

  return {
    sidebarOpen, setSidebarOpen, sidebarWidth, setSidebarWidth, expandSidebar,
    settings, handleSaveSettings, userMemoryNote, handleSaveUserMemory, chatFontSize, handleChangeChatFontSize,
  };
}
