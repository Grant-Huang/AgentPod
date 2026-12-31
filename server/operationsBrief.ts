import { askedTopics, shortReportPattern } from './exec/documentPlan.ts';
import { writingAxes } from './writingStyle.ts';
import { requestedOutputs } from '../src/shared/a2uiPresentation.ts';
import { briefFacts, type ArtifactSource } from './exec/artifactFacts.ts';
import { PPTX_ITEM_LIMITS } from './pptxLimits.ts';
import type { PptxRequest } from './pptxRequest.ts';
import { handoverBrief } from './handoverBrief.ts';
import { shiftBrief } from './shiftBrief.ts';

/** 排好版的正文，字段与 createArtifactFile 的参数同名 */
export interface BriefContent {
  content?: string;
  sectionsJson?: string;
  slidesJson?: unknown;
  bar?: { shares: number[]; caption: string };
}

// 只为提问本身已给足口径的短稿提供此选项。模型仍可用完整正文满足其他要求。
export function operationsBrief(source: ArtifactSource, format: string, request?: PptxRequest) {
  if (!['markdown', 'docx', 'html', 'pptx'].includes(format) || request?.branded || request?.count || request?.sourcePages.length) return;
  // 指定“先背景，再决定”的交接纪要另有固定版式，认不全提问时仍走完整正文
  const handover = format === 'docx' && handoverBrief(source);
  if (handover) return handover;
  const axes = writingAxes(source.prompt);
  // 固定版式不能承诺用户指定的叙述顺序，声明与执行共用同一判断。
  if (axes.includes('layout') || askedTopics(source.prompt).length ||
      /顺序|依次|章节|结构|先[^。]*再/.test(source.prompt)) return;
  const { chart, table } = requestedOutputs(source.prompt);
  if (table || chart !== undefined || /纯文字|模板|原样/.test(source.prompt)) return;
  const visual = requestedOutputs(source.prompt, /图示|图形|图解/).chart;
  if (visual === false || (visual && (format === 'docx' || format === 'markdown'))) return;
  const facts = briefFacts(source);
  if (!facts || (!facts.figure && !facts.limits.length)) return;
  const { figure, limits } = facts;
  if ((!figure && format !== 'docx') || (format === 'pptx' && figure && figure.parts.length > PPTX_ITEM_LIMITS.stats)) return;
  const caption = figure?.caption ?? '';
  const rows = figure?.parts.map(([label, value]) => ({ label, value: value + ' ' + figure.unit })) ?? [];
  const total = figure?.parts.reduce((sum, p) => sum + p[1], 0) ?? 0;
  const data = rows.map(item => item.label + ' ' + item.value).join(' · ');
  const hint = [caption, data, figure?.detail, ...limits].filter(Boolean).join('，');
  // 有未覆盖的数值时，完整正文仍可使用。不能仅凭出现一个限制就收窄工具。
  const compact = facts.covered && shortReportPattern(false).test(source.prompt) &&
    !axes.includes('opening');
  // 班前会 PPT 的提问能认全时，判断和限制也由代码写，模型只写建议
  const shift = compact && format === 'pptx' && figure && shiftBrief(source, figure);
  if (shift) return shift;
  return {
    declaration: { hint, format, compact, adviceIntro: '' },
    render(raw: unknown, title: string): BriefContent {
      const field = (name: string) => {
        const value = (raw as Record<string, unknown>)?.[name];
        return typeof value === 'string' ? value.trim() : '';
      };
      // 月报只指定粒度。无月份依据时，去掉指标前擅加的月份，保留行动期限和原有判断。
      const rawLead = field('lead');
      const undated = compact && source.prompt.includes('月报') && !/(?:\d|[本上下一二三四五六七八九十])\s*月/.test(source.prompt);
      let lead = undated
        ? rawLead.replace(/^(?:本|0?[1-9]|1[0-2])\s*月\s*(?=(?:交付按期|按期(?:交付)?)率|(?:计划)?交付\s*\d)/, '')
        : rawLead;
      // 计划是按期率分母，不证明所有订单都已交付。
      if (compact && figure?.inputs[0].startsWith('计划交付')) {
        const quantity = figure.inputs[0].slice(2);
        const line = lead.replace(/\s/g, '');
        if (line.startsWith(quantity) && /^(?:中|[，,])按期/.test(line.slice(quantity.length))) lead = '计划' + lead;
      }
      const action = field('action');
      if (!lead || !action) throw Error('brief 需要 lead 和 action，或改用完整正文');
      const rawLimit = field('limit').replace(/^仅补充影响判断的已知限制\s*[:：]\s*/, '');
      const limitation = undated ? rawLimit.replace(/本月(?=交付数据|按期率)/g, '') : rawLimit;
      const given = [lead, limitation, action].join('。').replace(/\s/g, '');
      const limit = [limitation.replace(/。$/, ''), ...limits.filter(s => !given.includes(s.replace(/\s/g, '')))].filter(Boolean).join('。');
      const detail = figure?.detail && !given.includes(figure.detail.replace(/\s/g, '')) ? figure.detail : '';
      const context = [caption, limit, format === 'pptx' ? '' : detail].filter(Boolean).join('　');
      if (format === 'docx') return { sectionsJson: JSON.stringify([
        { paragraphs: [lead, context, data].filter(Boolean) }, { heading: '下一步', bullets: [action] },
      ]) };
      if (!figure) throw Error('缺少构图数据，请使用完整正文');
      if (format === 'pptx') {
        // 投影页只放完整短句。长说明沿用正文页，保留原文及顺序，不截断条件。
        const overflow: string[] = [];
        const fit = (text: string, size: number, fallback: string) => {
          if (text.length <= size) return text;
          const sentences = text.split(/(?<=[。；！？])/).filter(Boolean);
          const first = sentences[0].length <= size ? sentences.shift()! : fallback;
          overflow.push(...sentences);
          return first;
        };
        const headline = fit(lead, 30, caption);
        const subtitle = [headline === caption ? '' : caption, ...limits,
          fit(limitation, 24, '')].filter((v, i, all) => v && all.indexOf(v) === i).join('　');
        const quote = fit(action, 76, '行动建议见后页');
        const slides = [{ title: headline, subtitle, layout: 'stats', items: rows, quote }];
        const extra = [];
        for (let i = 0; i < overflow.length; i += 5)
          extra.push({ title: '判断依据与行动建议', layout: 'content', bullets: overflow.slice(i, i + 5) });
        return {
          slidesJson: { slides: [...slides, ...extra] },
          bar: { shares: figure.parts.map(([, value]) => value / total), caption: figure.detail },
        };
      }
      if (format === 'markdown') return { content: [
        '# ' + title, '> ' + lead, context, data, '**下一步**　' + action, '计算依据　' + figure.basis,
      ].filter(Boolean).join('\n\n') };
      const headline = lead.length > 42 ? [caption, detail].filter(Boolean).join('，') : lead;
      return { content: briefHtml(title, headline, headline === lead ? context : [lead, limit].filter(Boolean).join('　'),
        rows, action, figure.basis) };
    },
  };
}

const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function briefHtml(title: string, lead: string, context: string, rows: { label: string; value: string }[], action: string, basis: string) {
  const max = Math.max(...rows.map(row => parseFloat(row.value)));
  const bars = rows.map(row => {
    const value = parseFloat(row.value);
    return `<div><span>${escape(row.label)}</span><b>${escape(row.value)}</b></div>
      <i><em style="width:${100 * value / max}%;background:${value === max ? '#096655' : '#647e91'}"></em></i>`;
  });
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title>
<style>
body{font:17px/1.55 system-ui,sans-serif;color:#173043;margin:4vh auto;padding:0 6vw;max-width:720px;overflow-wrap:anywhere}
header,summary{color:#456071}h1{font-size:clamp(23px,4vw,34px);line-height:1.3;margin:.45em 0}
p{font-weight:600}div{display:flex;justify-content:space-between;gap:12px}b{white-space:nowrap}
i,em{display:block;height:14px;border-radius:3px}i{background:#edf1f4;margin:5px 0 16px}
aside{border-left:4px solid #096655;padding:10px 16px;background:#eff8f6;margin:24px 0}summary{cursor:pointer}
</style></head><body><header>${escape(title)}</header><main><h1>${escape(lead)}</h1><p>${escape(context)}</p>
${bars.join('')}<aside>下一步　${escape(action)}</aside><details><summary>计算依据</summary>${escape(basis)}</details></main></body></html>`;
}
