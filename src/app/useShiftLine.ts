/** 会话顶栏的当前班次文字。 */
import { useEffect, useState } from 'react';

export function useShiftLine(enabled: boolean): string {
  const [sessionShiftLine, setSessionShiftLine] = useState('');
  // 会话顶栏显示服务端按站点日历解析的当前班次；回到前台时重读，不使用浏览器时区
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const load = async () => {
      try {
        const overview = await fetch('/api/world/overview').then((res) => res.json()) as { worlds?: Array<{ worldId?: string }> };
        const ids = (overview.worlds ?? []).map((world) => world.worldId).filter((id): id is string => Boolean(id)).slice(0, 3);
        const lines: string[] = [];
        for (const id of ids) {
          const body = await fetch(`/api/world/shift-window?world_id=${encodeURIComponent(id)}`).then((res) => res.json()) as {
            relative_window?: { current_shift?: { kind?: string; label?: string; shiftDate?: string; reason?: string } };
          };
          const shift = body.relative_window?.current_shift;
          if (shift?.kind === 'resolved' && shift.label && shift.shiftDate) lines.push(`${shift.label} ${shift.shiftDate}`);
          else if (shift?.reason) lines.push(shift.reason);
        }
        if (!cancelled) setSessionShiftLine(lines.join(' · '));
      } catch {
        if (!cancelled) setSessionShiftLine('');
      }
    };
    void load();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled]);

  return sessionShiftLine;
}
