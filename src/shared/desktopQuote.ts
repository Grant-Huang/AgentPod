/**
 * 画布 → 专属会话的"用户正在看什么"：划选文字、组件引用、筛选控件当前值（F-DSK-15 第二步）。纯逻辑，前后端共享。
 *
 * 信任分层（与 desktopReadLog.ts 配套）：
 *  - 读取记录（desktopReadLog）：宿主从服务端返回结果生成，是事实依据；
 *  - 本文件处理的三类内容都由 iframe 里的桥接脚本经 postMessage 报给宿主，**页面脚本能伪造**，
 *    只用来说明"用户指的是哪里、页面上现在选了什么条件"，一律标注"页面自报，未验证"，
 *    宿主只做校验、截断和清理，不据此做任何授权或判定。
 * 本文件不得使用 Node 环境变量或 Node 内置模块（会被 Vite 前端打包）。
 */
import type { DesktopReadRecord } from './desktopReadLog.ts';

/** 引用文字上限（按字符，非字节；产品给定） */
export const QUOTE_MAX_CHARS = 800;
/** 控件最多带几个、每个标签与值的上限、控件部分总字符上限 */
export const MAX_CONTROLS = 30;
export const MAX_CONTROL_LABEL_CHARS = 40;
export const MAX_CONTROL_VALUE_CHARS = 120;
export const MAX_CONTROLS_TOTAL_CHARS = 3000;
/** 引用标签（组件名等）上限 */
export const MAX_QUOTE_LABEL_CHARS = 60;

export type DesktopQuoteKind = 'selection' | 'component';

/** 用户引用到会话里的一段内容。同一时刻最多一个。 */
export interface DesktopQuote {
  kind: DesktopQuoteKind;
  /** 划选文字固定为"划选文字"；组件引用为组件标题（页面自报） */
  label: string;
  /** 引用正文，已清理并截到 QUOTE_MAX_CHARS */
  text: string;
  /** 原文是否超过上限被截断；originalLength 为截断前的字符数 */
  truncated: boolean;
  originalLength: number;
  /** 组件声明的数据绑定操作名（页面自报）；宿主据读取记录核对后才会在上下文里写"已确认" */
  bindingId?: string;
}

/** 页面上一个筛选/输入控件的当前值（页面自报） */
export interface DesktopControlValue {
  label: string;
  value: string;
}

/** 去掉控制字符（保留换行与制表符，之后再折叠） */
function stripControls(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g, '');
}

/** 按字符（码点）截断，不把代理对劈成两半 */
export function clampChars(text: string, max: number): { text: string; truncated: boolean; originalLength: number } {
  const chars = Array.from(text);
  if (chars.length <= max) return { text, truncated: false, originalLength: chars.length };
  return { text: chars.slice(0, max).join(''), truncated: true, originalLength: chars.length };
}

/** 折叠多余空白：行内连续空白压成一个空格，连续空行压成一个，首尾去空 */
function tidy(text: string): string {
  return stripControls(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function oneLine(text: string, max: number): string {
  return clampChars(tidy(text).replace(/\s+/g, ' '), max).text;
}

/**
 * 校验并整理 iframe 报来的一条引用。无效（不是对象、种类不认识、没有正文）返回 null。
 * 原文长度由页面一并报（页面可能只截了前 N 字），宿主取"页面报的长度"与"收到的长度"较大者，
 * 以便界面能如实提示"已截取前 800 字"。
 */
export function sanitizeQuote(raw: unknown): DesktopQuote | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.kind !== 'selection' && r.kind !== 'component') return null;
  if (typeof r.text !== 'string') return null;
  const body = tidy(r.text);
  if (!body) return null;
  const clamped = clampChars(body, QUOTE_MAX_CHARS);
  const reported = typeof r.length === 'number' && Number.isFinite(r.length) ? Math.max(0, Math.floor(r.length)) : 0;
  const originalLength = Math.max(clamped.originalLength, reported);
  const label =
    r.kind === 'selection'
      ? '划选文字'
      : oneLine(typeof r.label === 'string' ? r.label : '', MAX_QUOTE_LABEL_CHARS) || '未命名组件';
  const bindingId =
    typeof r.bindingId === 'string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(r.bindingId.trim()) ? r.bindingId.trim() : undefined;
  return {
    kind: r.kind,
    label,
    text: clamped.text,
    truncated: originalLength > QUOTE_MAX_CHARS,
    originalLength,
    ...(r.kind === 'component' && bindingId ? { bindingId } : {}),
  };
}

/** 校验并整理 iframe 报来的控件列表：条数、标签、值、总长度都有上限；空值与重复项丢弃 */
export function sanitizeControls(raw: unknown): DesktopControlValue[] {
  if (!Array.isArray(raw)) return [];
  const out: DesktopControlValue[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const item of raw) {
    if (out.length >= MAX_CONTROLS) break;
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    if (typeof o.label !== 'string' || typeof o.value !== 'string') continue;
    const label = oneLine(o.label, MAX_CONTROL_LABEL_CHARS);
    const value = oneLine(o.value, MAX_CONTROL_VALUE_CHARS);
    if (!label || !value) continue;
    const key = `${label}\u0000${value}`;
    if (seen.has(key)) continue;
    if (total + label.length + value.length > MAX_CONTROLS_TOTAL_CHARS) break;
    seen.add(key);
    total += label.length + value.length;
    out.push({ label, value });
  }
  return out;
}

export interface InteractionContextInput {
  quote?: DesktopQuote | null;
  controls?: DesktopControlValue[];
  /** 跳转联动带入的参数：由宿主记录（来自导航请求），不是页面自报 */
  hostParams?: Record<string, string | number | boolean>;
  /** 画布读取记录，用来核对组件声明的绑定操作是否真的读过 */
  readLog?: DesktopReadRecord[];
}

/**
 * 生成给 agent 的"用户正在看什么"文字块。三项都为空时返回空串。
 * 每一段都写明出处与可信度；组件声明的绑定操作只有在宿主读取记录里真的出现过才写"已确认"。
 */
export function formatInteractionContext(input: InteractionContextInput): string {
  const sections: string[] = [];

  const params = input.hostParams ?? {};
  const paramKeys = Object.keys(params);
  if (paramKeys.length > 0) {
    sections.push(
      `【跳转联动带入的参数（桌面外壳记录）】\n${paramKeys.map((k) => `${k} = ${String(params[k])}`).join('\n')}`,
    );
  }

  const controls = input.controls ?? [];
  if (controls.length > 0) {
    sections.push(
      [
        '【页面上筛选/输入控件的当前值（页面自报，未验证）】',
        '这是用户此刻在页面上看到的条件，不一定已用于最近一次读取；以"最近读取的数据"里记录的实际调用参数为准，两者不一致时请指出。',
        ...controls.map((c) => `- ${c.label}：${c.value}`),
      ].join('\n'),
    );
  }

  const q = input.quote;
  if (q) {
    const lines: string[] = [];
    if (q.kind === 'selection') {
      lines.push('【用户在桌面上划选的文字（页面显示的内容，未验证）】', '用户的提问很可能指的就是这段文字。');
    } else {
      lines.push(`【用户引用的桌面组件「${q.label}」（组件名与内容为页面自报，未验证）】`, '用户的提问很可能指的就是这个组件。');
      if (q.bindingId) {
        const read = (input.readLog ?? []).some((r) => r.bindingId === q.bindingId);
        lines.push(
          read
            ? `该组件声明的数据来源操作：${q.bindingId}（桌面外壳确认该操作有读取记录，可据"最近读取的数据"核对）。`
            : `该组件声明的数据来源操作：${q.bindingId}（桌面外壳没有这个操作的读取记录，该声明无法核实）。`,
        );
      } else {
        lines.push('该组件没有声明数据来源操作，请结合"最近读取的数据"自行判断它对应哪次读取。');
      }
    }
    lines.push(
      `内容${q.truncated ? `（共 ${q.originalLength} 字，仅带入前 ${QUOTE_MAX_CHARS} 字，其余未带入）` : ''}：`,
      q.text,
    );
    sections.push(lines.join('\n'));
  }

  return sections.join('\n\n');
}
