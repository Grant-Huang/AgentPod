/** 按已接入来源核对过的分析建议。设计会话首屏、工作桌面首页和资产中心共用；服务端有短缓存。 */
import { useEffect, useState } from 'react';
import type { DesktopSuggestions } from '../shared/desktopSuggestions';

export type SuggestionsState = DesktopSuggestions | 'loading' | 'failed';

/** enabled 由关变开时重新读取：接入或关闭来源后回到页面，能看到新的结果。重读期间保留上一份。 */
export function useDesktopSuggestions(enabled = true): SuggestionsState {
  const [data, setData] = useState<SuggestionsState>('loading');
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    fetch('/api/desktops/suggestions')
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok || !Array.isArray(body.ready) || !Array.isArray(body.missing)) throw new Error();
        if (active) setData(body as DesktopSuggestions);
      })
      .catch(() => { if (active) setData('failed'); });
    return () => { active = false; };
  }, [enabled]);
  return data;
}
