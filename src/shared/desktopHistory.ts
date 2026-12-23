import type { ChatSession } from "./types.ts";
import type { CollectedSnapshot } from "./componentDraft.ts";

export function historySessions(
  sessions: ChatSession[],
  off: boolean,
  explicit?: string,
  now = Date.now(),
) {
  if (off && !explicit) return [];
  const candidates = sessions.filter((s) => {
    const age = now - Date.parse(s.updatedAt);
    return (
      (!explicit || explicit === s.id) &&
      !s.archived &&
      !s.sampleKey &&
      !s.excludeDesktopHistory &&
      s.scope !== "desktop" &&
      (!s.mode || s.mode === "single") &&
      age >= 0 &&
      age <= 30 * 86400000
    );
  });
  const themes = new Map<string, number>();
  for (const s of candidates) {
    const k = s.title.trim();
    if (k && k !== "新会话") themes.set(k, (themes.get(k) ?? 0) + 1);
  }
  return candidates
    .filter(
      (s) => explicit || s.pinned || (themes.get(s.title.trim()) ?? 0) > 1,
    )
    .sort(
      (a, b) =>
        Number(!!b.pinned) - Number(!!a.pinned) ||
        Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    )
    .slice(0, 10);
}

export function historyCards(sources: ChatSession[], now = Date.now()) {
  const seen = new Set<string>();
  const cards: {
    key: string;
    source: string;
    time: string;
    item: CollectedSnapshot;
  }[] = [];
  for (const s of sources)
    for (const m of s.messages.slice(-30).reverse()) {
      const age = now - Date.parse(m.createdAt);
      if (
        m.role !== "assistant" ||
        m.error ||
        m.isStreaming ||
        m.stopped ||
        (m.taskState && m.taskState !== "completed") ||
        !(age >= 0 && age <= 30 * 86400000) ||
        m.traces?.some((t) => t.kind === "world" || t.kind === "sql") ||
        m.sources?.length
      )
        continue;
      for (const surface of m.surfaces ?? [])
        for (const component of surface.components) {
          if (
            component.kind === "scenario" ||
            component.kind === "composite" ||
            component.kind === "figure" ||
            ("sqlRef" in component && component.sqlRef) ||
            (component.kind === "chart" && component.meta?.source)
          )
            continue;
          const identity = JSON.stringify({ ...component, id: undefined });
          if (seen.has(identity)) continue;
          seen.add(identity);
          cards.push({
            key: JSON.stringify([s.id, m.id, surface.surfaceId, component.id]),
            source: s.title,
            time: m.createdAt,
            item: {
              component,
              sessionId: s.id,
              messageId: m.id,
              object: "",
              grain: "",
              window: "",
            },
          });
          if (cards.length === 30) return cards;
        }
    }
  return cards;
}
export const wantsDesktop = (text: string) =>
  /^(?:请)?(?:帮我)?(?:整理|创建|生成|新建|做)(?:一个|个)?(?:工作)?桌面[。！!]?$/.test(
    text,
  );
