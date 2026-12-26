/**
 * 桌面顶部"证据"展示的纯逻辑（前后端共享，可单测）。
 *
 * 要解决的问题：同一份来源、观测时间、时间基、范围声明，在顶栏、证据条和页面自己画的标题 chips 里各出现一遍；
 * 成熟度只露出原始英文值（"数据未验证 (unknown)"），用户不知道指什么、该怎么办。
 * 做法：范围说明收进顶栏「数据范围」弹层，内容相同的操作合并成一行、只有一个来源时不再重复来源名；
 * 成熟度由宿主在顶栏统一显示一个说明清楚的标签。事实仍只取服务端返回的结果，页面不参与。
 * 本文件不得使用 Node 环境变量或 Node 内置模块（会被 Vite 前端打包）。
 */

import type { DesktopReadCoverage } from './desktopBlocks.ts';

export interface EvidenceEntry {
  bindingId: string;
  /** 来源标签（读取结果的 source 或 worldId） */
  source: string;
  /** 范围/时间窗/截断/分页等限制的一句话（worldEvidence.describeEvidence） */
  evidence: string;
  /** 本次结果被截断 */
  truncated: boolean;
  /** 只读到一部分：还有更多 / 可能还有更多；读完整时没有 */
  partial?: DesktopReadCoverage['kind'];
  /** 来源给出了范围声明 */
  scoped: boolean;
}

/**
 * 顶栏「数据范围」按钮的文字：影响判断的情况直接写出来，不用点开才知道。
 * 截断和只读到一部分最重要，其次是来源没有声明范围；都没有时只写「数据范围」。还没有读取时返回 null。
 */
export function summarizeEvidence(entries: EvidenceEntry[] | undefined): { label: string; warn: boolean } | null {
  if (!entries?.length) return null;
  if (entries.some((e) => e.truncated)) return { label: '数据范围：结果已截断', warn: true };
  if (entries.some((e) => e.partial === 'more')) return { label: '数据范围：仅部分数据', warn: true };
  if (entries.some((e) => e.partial)) return { label: '数据范围：可能不完整', warn: true };
  if (entries.some((e) => !e.scoped)) return { label: '数据范围：未声明', warn: false };
  return { label: '数据范围', warn: false };
}

/**
 * 范围说明的行：证据文字相同的操作合并为一行，行首列出这些操作名。
 * 只有一个来源时不写来源名（顶栏已经显示）；有多个来源时才在行首注明来源，避免张冠李戴。
 * 顺序按首次出现，输出稳定。
 */
export function groupEvidenceLines(entries: ReadonlyArray<Pick<EvidenceEntry, 'bindingId' | 'source' | 'evidence'>>): string[] {
  if (entries.length === 0) return [];
  const multiSource = new Set(entries.map((e) => e.source)).size > 1;
  const groups = new Map<string, { source: string; evidence: string; bindings: string[] }>();
  for (const e of entries) {
    const key = `${multiSource ? e.source : ''}\u0000${e.evidence}`;
    const g = groups.get(key);
    if (g) {
      if (!g.bindings.includes(e.bindingId)) g.bindings.push(e.bindingId);
    } else {
      groups.set(key, { source: e.source, evidence: e.evidence, bindings: [e.bindingId] });
    }
  }
  return [...groups.values()].map((g) => `${multiSource ? `${g.source} · ` : ''}${g.bindings.join('、')}：${g.evidence}`);
}

export type Maturity = 'verified' | 'prototype' | 'unknown';

/** 成熟度的中文名；服务端给的值不在表里（含缺失）一律按"未验证"处理，不猜成"已验证" */
const MATURITY_LABEL: Record<Maturity, string> = { verified: '已验证', prototype: '原型', unknown: '未验证' };

export function normalizeMaturity(raw: unknown): Maturity {
  return raw === 'verified' || raw === 'prototype' ? raw : 'unknown';
}

export interface MaturityView {
  /** 顶栏标签文字，如"数据未验证" */
  label: string;
  /** 严重程度：unknown 比 prototype 重，用来选颜色 */
  level: 'unknown' | 'prototype';
  /** 悬停说明：哪些操作、为什么、该怎么看 */
  detail: string;
}

/**
 * 本桌面读到的各操作的成熟度（操作名 → 原值）→ 顶栏标签。全部已验证时返回 null（不显示任何标签）。
 * 标签取最差的一档；悬停说明按档位列出操作名。
 */
export function describeMaturity(byBinding: Record<string, string> | undefined): MaturityView | null {
  if (!byBinding) return null;
  const groups: Record<'unknown' | 'prototype', string[]> = { unknown: [], prototype: [] };
  for (const [id, raw] of Object.entries(byBinding)) {
    const m = normalizeMaturity(raw);
    if (m !== 'verified') groups[m].push(id);
  }
  if (groups.unknown.length === 0 && groups.prototype.length === 0) return null;
  const lines: string[] = [];
  if (groups.unknown.length) {
    lines.push(`${MATURITY_LABEL.unknown}：${groups.unknown.join('、')}。来源没有声明这些读取已经过验证（成熟度 unknown）。`);
  }
  if (groups.prototype.length) {
    lines.push(`${MATURITY_LABEL.prototype}：${groups.prototype.join('、')}。来源标明这些读取还是原型。`);
  }
  lines.push('数值可以参考，但不要当作已确认的事实；做决策前请与来源系统核对。');
  const level = groups.unknown.length ? 'unknown' : 'prototype';
  return { label: level === 'unknown' ? '数据未验证' : '原型数据', level, detail: lines.join('\n') };
}
