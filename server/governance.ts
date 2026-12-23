import path from 'path';
import { isPlainObject, readJsonFile, writeJsonFile } from './jsonFile.ts';
import type { ConflictPolicy, MeetingLensPref, WorkspaceGovernancePrefs } from '../src/shared/types.ts';

const PREFS_FILE = path.resolve(process.cwd(), '.agentpod_workspace_prefs.json');

const DEFAULT_PREFS: WorkspaceGovernancePrefs = {
  conflictPolicy: 'replace',
  meetingLens: 'both',
};

const MEETING_LENSES: MeetingLensPref[] = ['presales', 'arch', 'both'];

let prefsCache: WorkspaceGovernancePrefs | null = null;

const CONFLICT_POLICIES: readonly unknown[] = ['replace', 'block', 'create_copy'] satisfies ConflictPolicy[];

const isPrefs = (raw: unknown): raw is Pick<WorkspaceGovernancePrefs, 'conflictPolicy'> & Partial<WorkspaceGovernancePrefs> =>
  isPlainObject(raw) &&
  CONFLICT_POLICIES.includes(raw.conflictPolicy) &&
  (raw.meetingLens === undefined || (MEETING_LENSES as unknown[]).includes(raw.meetingLens));

/** 文件损坏时抛错；只缓存成功的结果，修好文件后无需重启 */
function readPrefs(): WorkspaceGovernancePrefs {
  prefsCache ??= { ...DEFAULT_PREFS, ...readJsonFile(PREFS_FILE, '工作区偏好', isPrefs) };
  return prefsCache;
}

let warnedCorruptPrefs = false;

export function getWorkspaceGovernancePrefs(): WorkspaceGovernancePrefs {
  try {
    return readPrefs();
  } catch (e) {
    if (!warnedCorruptPrefs) {
      warnedCorruptPrefs = true;
      console.warn(`[governance] ${e instanceof Error ? e.message : '偏好读取失败'}；修复前重名的技能和工作流一律拦截`);
    }
    // 无从得知原来选的策略：用不会覆盖任何已有条目的“拦截”，而不是默认的“替换”
    return { ...DEFAULT_PREFS, conflictPolicy: 'block' };
  }
}

export function updateWorkspaceGovernancePrefs(patch: {
  conflictPolicy?: ConflictPolicy;
  meetingLens?: MeetingLensPref;
}): WorkspaceGovernancePrefs {
  const current = readPrefs(); // 损坏时抛错，不覆盖原件
  const next: WorkspaceGovernancePrefs = {
    conflictPolicy:
      patch.conflictPolicy && CONFLICT_POLICIES.includes(patch.conflictPolicy)
        ? patch.conflictPolicy
        : current.conflictPolicy,
    meetingLens:
      patch.meetingLens && MEETING_LENSES.includes(patch.meetingLens) ? patch.meetingLens : current.meetingLens,
  };
  writeJsonFile(PREFS_FILE, '工作区偏好', next);
  prefsCache = next; // 落盘成功才更新内存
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
