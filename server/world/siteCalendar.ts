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

export function loadSiteCalendars(): SiteCalendar[] {
  const file = siteCalendarPath();
  if (!fs.existsSync(file)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { sites?: unknown };
    if (!Array.isArray(raw.sites)) return [];
    return raw.sites.map(parseSiteCalendar).filter((item): item is SiteCalendar => item !== null);
  } catch {
    return [];
  }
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
