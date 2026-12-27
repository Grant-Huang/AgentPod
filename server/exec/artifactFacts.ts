import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { fidelityReport, htmlToText, normalizeQuote, numbersOutsideSources, SHORT_SOURCE_CHARS } from './sourceFidelity.ts';
import { sumParts } from './sourceDoubts.ts';

export interface ArtifactSource {
  prompt: string;
  docs: UploadedDocumentContext[];
  // 有另取的资料时，不能把提问当作完整数据集。
  external?: boolean;
}

const compact = (s: string) => s.replace(/[\s*#|·：:]/g, '').replace(/％/g, '%').replace(/(?<=\d),(?=\d{3}\b)/g, '');
const lineOf = (s: string) => s.match(/[A-Za-z0-9]+线/g)?.at(-1);
const unique = (s: string, re: RegExp) => {
  const matches = [...s.matchAll(re)];
  return matches.length === 1 ? matches[0] : undefined;
};

// 只对单一口径、同单位的明确数量关系作硬校验。目标值出现在原文中也不能充当实际值。
function computedFacts(source: string, text: string) {
  const facts: { label: string; unit: string; value: number; line?: string }[] = [];
  let scope: string | undefined;
  const errors = new Set<string>();
  const put = (label: string, unit: string, value: number) => {
    if (label.length <= 60 && Number.isFinite(value)) facts.push({ label, unit, value, line: scope });
  };
  const rate = (label: string, part: number, total: number) => {
    if (total > 0) put(label, '%', part * 100 / total);
  };
  const plan = unique(source, /计划(?:交付|生产)?(\d+)(件|单|台|套)/g);
  const done = unique(source, /(按期|完成)(?:交付)?(\d+)(件|单|台|套)/g);
  if (plan && done && plan.index < done.index && plan[2] === done[3] && +plan[1] > 0 &&
      lineOf(source.slice(0, plan.index)) === lineOf(source.slice(0, done.index)) &&
      !/[。；]/.test(source.slice(plan.index, done.index))) {
    scope = lineOf(source.slice(0, plan.index));
    const total = +plan[1], actual = +done[2], unit = plan[2];
    put(done[1], unit, actual);
    rate(done[1] + '率', actual, total);
    if (done[1] === '按期' && actual <= total) {
      if (source.includes('其余延期')) put('延期', unit, total - actual);
      const target = unique(source, /按期率(?:要求)?至少(\d+(?:\.\d+)?)%/g);
      if (target) {
        const gap = (+target[1] * total - actual * 100) / total;
        put('差距', '个百分点', Math.abs(gap));
        if (gap > 0 && /(?:^|[，。；！]|按期率(?:为?[0-9.]+%)?)(?:已达标|符合目标|达标|达到目标)(?:[，。；！]|$)/.test(text))
          errors.add('按期率低于目标，尚未达标');
      }
    }
    const good = unique(source, /其中合格(\d+)(件|单|台|套)/g);
    if (good && good[2] === unit && +good[1] <= actual) rate('合格率', +good[1], actual);
  }

  // 同一分句并列给出的停机时长。不能跨产线加总，也不把小计当分项。
  const groups = source.split(/[，。；]/).filter(s => s.includes('分钟'));
  if (source.includes('停机') && groups.length === 1 && !/合计|总计|其中|例如/.test(groups[0])) {
    const parts = groups[0].split('、').map(p => /^([^\d]+)(\d+(?:\.\d+)?)分钟$/.exec(p));
    if (parts.length >= 2 && parts.length <= 40 && parts.every(p => p !== null) && parts.slice(1).every(p => !p[1].includes('线'))) {
      scope = lineOf(parts[0][1]);
      const total = sumParts(parts.map(p => +p[2]));
      put('停机', '分钟', total);
      put('合计', '分钟', total);
      for (const p of parts) {
        const label = p[1].split('线').at(-1)!;
        if (!label) continue;
        put(label, '分钟', +p[2]);
        rate(label + '占', +p[2], total);
      }
    }
  }
  if (!facts.length) return [];
  // 一次扫描成稿，按指标和单位配对，按成稿精度比较。未绑定指标的数字只作来源提醒。
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)(%|个百分点|分钟|件|单|台|套)/g)) {
    const before = text.slice(Math.max(0, m.index - 80), m.index)
      .replace(/(?:为|是|约)$/, '').replace(/(?:低于|高于)目标$/, '差距');
    // A 线的合计不能拿来校验 B 线的数值。
    const line = lineOf(before.split(/[，。；]/).at(-1)!);
    for (const { label, unit, value, line: origin } of facts) {
      if (line && origin && line !== origin) continue;
      if (unit !== m[2] || !before.endsWith(label) || /(目标|要求|计划|预计|上期)$/.test(before.slice(0, -label.length))) continue;
      const rounded = Number(value.toFixed(Math.min(100, m[1].split('.')[1]?.length ?? 0)));
      if (+m[1] !== rounded) errors.add(label + '应为' + rounded + unit);
    }
  }
  if (errors.size) throw Error('文件事实核对未通过：' + [...errors].slice(0, 3).join('，'));
  return facts.map(({ value, unit }) => value + unit);
}

// 在登记文件前检查渲染器实际使用的文本。低置信度问题随文件提示，绝不静默改稿。
export function checkArtifactFacts(source: ArtifactSource, content: string, html: boolean): string[] {
  const { prompt, docs } = source;
  const prose = html ? htmlToText(content.replace(/<svg\b[^>]*>([\s\S]*?)<\/svg>/gi, '$1'))
    : content.replace(/^### 第 \d+ 页：|^由 SheetFlow 工作台自动生成 .*$|^（字数：\d+）$/gm, '');
  const warnings: string[] = [];
  const report = fidelityReport(prose, docs);
  if (report) warnings.push(report);
  if (source.external) return warnings;
  if (docs.length) {
    // 其他来源可能含有独立口径，不能用提问覆盖；有证据包的任务由原流程回查全量。
    if (!docs.some(d => d.data?.trace?.pack)) {
      const extra = numbersOutsideSources(prose, docs, prompt);
      if (extra.length) warnings.push('资料中未直接找到，可能为推算值：' + extra.slice(0, 3).join('、'));
    }
    return warnings;
  }
  const input = compact(prompt), output = compact(prose);
  if (input.length > SHORT_SOURCE_CHARS) return warnings;
  const derived = computedFacts(input, output);
  if (derived.length) {
    const extra = numbersOutsideSources(prose, [], [prompt, ...derived].join('\n'));
    if (extra.length) warnings.push('下列数字未能从输入或计算中核实：' + extra.slice(0, 3).join('、'));
  }
  const key = normalizeQuote(prose);
  // 缺报、待判和未完成都不能自动归零。允许同义改写，但提醒读者核对未能匹配的原始限制。
  const gaps = input.match(/[^，。；、]{1,16}(?:未上报|未结束|未完成)|待判\d+件/g) ?? [];
  const unclear = gaps.filter(g => !key.includes(normalizeQuote(g)));
  if (unclear.length) warnings.push('请核对原始限制：' + unclear.slice(0, 3).join('、'));
  for (const clause of prompt.split(/[，。；\n]/)) {
    const condition = /^(.*?)(?:后)?(?:方可|才可|才能)(.+)$/.exec(clause.trim());
    if (!condition) continue;
    const missing = condition[1].split(/并且?|且/).filter(x => x.length >= 2 && !key.includes(normalizeQuote(x)));
    if (input.includes('暂缓' + condition[2]) && output.includes('已' + condition[2]))
      throw Error('文件事实核对未通过：原文要求暂缓' + condition[2] + '，请保留前置条件');
    if (missing.length || !key.includes(normalizeQuote(condition[2]))) warnings.push('请核对前置条件是否完整：' + clause.trim().slice(0, 80));
  }
  return warnings.slice(0, 3);
}
