import fs from 'fs';
import path from 'path';
import type { ConflictPolicy, MeetingLensPref, WorkspaceGovernancePrefs } from '../src/shared/types.ts';

const PREFS_FILE = path.resolve(process.cwd(), '.agentpod_workspace_prefs.json');

const DEFAULT_PREFS: WorkspaceGovernancePrefs = {
  conflictPolicy: 'replace',
  meetingLens: 'both',
};

const MEETING_LENSES: MeetingLensPref[] = ['presales', 'arch', 'both'];

let prefsCache: WorkspaceGovernancePrefs | null = null;

export function getWorkspaceGovernancePrefs(): WorkspaceGovernancePrefs {
  if (prefsCache) return prefsCache;
  try {
    if (fs.existsSync(PREFS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8')) as Partial<WorkspaceGovernancePrefs>;
      if (
        parsed?.conflictPolicy === 'replace' ||
        parsed?.conflictPolicy === 'block' ||
        parsed?.conflictPolicy === 'create_copy'
      ) {
        // meetingLens 是后加的字段：旧文件里没有时回落到默认值，不让旧配置整体失效
        const lens = MEETING_LENSES.find((l) => l === parsed.meetingLens) ?? DEFAULT_PREFS.meetingLens;
        prefsCache = { conflictPolicy: parsed.conflictPolicy, meetingLens: lens };
        return prefsCache;
      }
    }
  } catch {
    // Ignore corrupt file
  }
  prefsCache = { ...DEFAULT_PREFS };
  return prefsCache;
}

export function updateWorkspaceGovernancePrefs(patch: {
  conflictPolicy?: ConflictPolicy;
  meetingLens?: MeetingLensPref;
}): WorkspaceGovernancePrefs {
  const current = getWorkspaceGovernancePrefs();
  const next: WorkspaceGovernancePrefs = {
    conflictPolicy:
      patch.conflictPolicy &&
      ['replace', 'block', 'create_copy'].includes(patch.conflictPolicy)
        ? patch.conflictPolicy
        : current.conflictPolicy,
    meetingLens:
      patch.meetingLens && MEETING_LENSES.includes(patch.meetingLens) ? patch.meetingLens : current.meetingLens,
  };
  prefsCache = next;
  try {
    fs.writeFileSync(PREFS_FILE, JSON.stringify(next, null, 2), 'utf8');
  } catch {
    // Best-effort persistence
  }
  return next;
}

export function normalizeEntityName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s\-_·.,!！?？，。:：()（）【】[\]「」/]+/g, '')
    .trim();
}

export function dedupeTriggers(triggers: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of triggers) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

export interface ConflictMatch<T extends { id: string; name: string; triggers: string[] }> {
  item: T;
  reason: 'same_id' | 'same_name' | 'trigger_overlap';
  overlapTriggers: string[];
  similarity: number;
}

export function findConflictMatch<T extends { id: string; name: string; triggers: string[] }>(
  candidate: { id?: string; name: string; triggers: string[] },
  existingList: T[],
  excludeId?: string
): ConflictMatch<T> | null {
  const candId = candidate.id?.trim().toLowerCase();
  const candNormName = normalizeEntityName(candidate.name);
  const candTriggers = new Set(dedupeTriggers(candidate.triggers).map((t) => t.toLowerCase()));

  for (const existing of existingList) {
    if (excludeId && existing.id === excludeId) continue;

    if (candId && existing.id.toLowerCase() === candId) {
      return {
        item: existing,
        reason: 'same_id',
        overlapTriggers: [],
        similarity: 1,
      };
    }

    if (candNormName && normalizeEntityName(existing.name) === candNormName) {
      return {
        item: existing,
        reason: 'same_name',
        overlapTriggers: [],
        similarity: 1,
      };
    }

    if (candTriggers.size > 0 && existing.triggers.length > 0) {
      const existingSet = new Set(existing.triggers.map((t) => t.toLowerCase()));
      const overlap = [...candTriggers].filter((t) => existingSet.has(t));
      const unionSize = new Set([...candTriggers, ...existingSet]).size;
      const jaccard = unionSize > 0 ? overlap.length / unionSize : 0;
      const containment = overlap.length / Math.min(candTriggers.size, existingSet.size);

      if (overlap.length >= 2 && (jaccard >= 0.45 || containment >= 0.65)) {
        return {
          item: existing,
          reason: 'trigger_overlap',
          overlapTriggers: overlap,
          similarity: Math.max(jaccard, containment),
        };
      }
    }
  }

  return null;
}
