/**
 * 维护者站点班次配置。文件与世界清单同目录，缺文件或某世界未配置时不猜班次。
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseSiteCalendar, type SiteCalendar } from '../../src/shared/siteShift.ts';
import { resolveWorldConfigFile } from './config.ts';

export function siteCalendarPath(): string {
  const fromEnv = process.env.AGENTPOD_SITE_CALENDAR_FILE?.trim();
  if (fromEnv) return fromEnv;
  return path.join(path.dirname(resolveWorldConfigFile().path), '.agentpod_site_calendar.json');
}

export type CalendarGapCode = 'missing_file' | 'no_match' | 'multiple_match' | 'invalid';

export interface CalendarLookup {
  calendar: SiteCalendar | null;
  gap: CalendarGapCode | null;
  reason: string | null;
}

const GAP_REASON: Record<CalendarGapCode, string> = {
  missing_file: '站点班历文件不存在，仅可读快照，班次判断不可用。请维护者补配站点班次',
  no_match: '该世界没有匹配的站点班次，仅可读快照，班次判断不可用。请维护者补配站点班次',
  multiple_match: '该世界匹配到多份站点班次，不能选择其中一份。仅可读快照，班次判断不可用。请维护者只保留一份配置',
  invalid: '站点班次配置无效，仅可读快照，班次判断不可用。请维护者修正配置',
};

function rawSiteListsWorld(raw: unknown, worldId: string): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const worldIds = (raw as { worldIds?: unknown }).worldIds;
  return Array.isArray(worldIds) && worldIds.includes(worldId);
}

function readCalendarFile(): { kind: 'missing' } | { kind: 'invalid' } | { kind: 'ok'; sites: unknown[]; calendars: SiteCalendar[] } {
  const file = siteCalendarPath();
  if (!fs.existsSync(file)) return { kind: 'missing' };
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { sites?: unknown };
    if (!Array.isArray(raw.sites)) return { kind: 'invalid' };
    return {
      kind: 'ok',
      sites: raw.sites,
      calendars: raw.sites.map(parseSiteCalendar).filter((item): item is SiteCalendar => item !== null),
    };
  } catch {
    return { kind: 'invalid' };
  }
}

export function loadSiteCalendars(): SiteCalendar[] {
  const file = readCalendarFile();
  return file.kind === 'ok' ? file.calendars : [];
}

/** 区分缺文件、无匹配、多重匹配和无效配置。任何一种都不猜班次。 */
export function lookupCalendarForWorld(worldId: string): CalendarLookup {
  const file = readCalendarFile();
  if (file.kind === 'missing') return { calendar: null, gap: 'missing_file', reason: GAP_REASON.missing_file };
  if (file.kind === 'invalid') return { calendar: null, gap: 'invalid', reason: GAP_REASON.invalid };
  if (file.sites.some((site) => rawSiteListsWorld(site, worldId) && parseSiteCalendar(site) === null)) {
    return { calendar: null, gap: 'invalid', reason: GAP_REASON.invalid };
  }
  const hits = file.calendars.filter((item) => item.worldIds.includes(worldId));
  if (hits.length === 1) return { calendar: hits[0], gap: null, reason: null };
  if (hits.length > 1) return { calendar: null, gap: 'multiple_match', reason: GAP_REASON.multiple_match };
  return { calendar: null, gap: 'no_match', reason: GAP_REASON.no_match };
}

export function calendarForWorld(worldId: string, calendars = loadSiteCalendars()): SiteCalendar | null {
  const hits = calendars.filter((item) => item.worldIds.includes(worldId));
  return hits.length === 1 ? hits[0] : null;
}

/**
 * 本轮分析或桌面班次读取使用的服务端时刻。
 * 未设置 AGENTPOD_FIXED_NOW_FILE 时用墙钟。文件里是一条带偏移的 ISO 时刻，供换班回归冻结时钟。
 */
export function analysisClockNow(): Date {
  const file = process.env.AGENTPOD_FIXED_NOW_FILE?.trim();
  if (!file) return new Date();
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return new Date(ms);
  } catch {
    /* 文件缺失或无法解析时退回墙钟，避免班次接口整体失败 */
  }
  return new Date();
}
