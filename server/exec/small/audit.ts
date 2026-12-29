/**
 * 小模型流程自用的两个审核辅助。原流程改成逐句核对后不再需要它们，
 * 这里单独保留，避免小模型流程依赖原流程的内部写法。
 */
import type { FactIssue } from '../factCheck.ts';

const TYPES: Record<FactIssue['type'], string> = {
  conflict: '与原文冲突', unsupported: '全文没有依据', speaker: '发言归属没有依据', inconsistent: '与别章不一致', aside: '写给策划者而不是读者', unclear: '没有交代清楚',
};

/** 写给修改模型看的一条意见 */
export const factProblem = (x: FactIssue) =>
  TYPES[x.type] + '：「' + x.text + '」' +
  (x.evidence ? '，' + (x.type === 'inconsistent' ? '另一章写的是' : x.listed ? '原文列出的是' : '原文是') + '「' + x.evidence + '」' : '') +
  (x.fix ? '，应改为：' + x.fix : '') + '。由它推出的说法一并改掉';

const list = (v: unknown): any[] => Array.isArray(v) ? v : [];
const text = (v: unknown, max: number) => typeof v === 'string' ? v.trim().slice(0, max) : '';

/** 成稿倒推出的每章实际内容；必须覆盖全部章节 */
export function parseReverse(data: any, count: number): string[] {
  const found = new Map(list(data?.chapters).map((c) => [Number(c?.n), c]));
  return Array.from({ length: count }, (_, i) => {
    const c = found.get(i + 1);
    const claim = text(c?.claim, 200);
    if (!claim) throw Error('缺少第 ' + (i + 1) + ' 章的倒推结果');
    return '实际结论：' + claim + '｜承接：' + (text(c.from, 120) || '无') + '｜讲到：' + list(c.points).map((p) => text(p, 60)).filter(Boolean).slice(0, 12).join('、');
  });
}
