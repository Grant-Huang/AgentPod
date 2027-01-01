/**
 * 停机损失 HTML 简报的固定版式（#485 R24）。
 * 合计、最大项和缺报的影响由代码按提问写，模型只写建议，因此不会断言全厂损失的高低或自加班次。
 * 提问里有任何认不出的内容，就返回 undefined，仍由模型写判断和限制。
 */
import type { ArtifactSource, BriefFigure } from './exec/artifactFacts.ts';
import type { BriefContent } from './operationsBrief.ts';
import { adviceList, clausesOf, isWritingRule, limitsSource } from './briefAdvice.ts';

const TITLE = /^请?(?:做|写|制作|生成|整理)(?:一份)?(停机(?:损失)?简报)$/;
const VISUAL = /^用图(?:示|形)突出最大损失(?:项)?$/;
const MISSING = /^([A-Za-z0-9]+线)(?:尚|仍|还)?未上报$/;

export function lossBrief(source: ArtifactSource, figure: BriefFigure) {
  const line = /^([A-Za-z0-9]+线)停机合计/.exec(figure.caption)?.[1];
  if (!line || !limitsSource(source.prompt)) return;
  const rest = figure.inputs.reduce((text, part) => text.replace(part, ''), source.prompt.replace(/\s/g, ''));
  let title = '';
  const missing: string[] = [];
  for (const clause of clausesOf(rest)) {
    const name = TITLE.exec(clause)?.[1], absent = MISSING.exec(clause)?.[1];
    if (name) title = name;
    else if (absent && absent !== line) missing.push(absent);
    else if (!isWritingRule(clause) && !VISUAL.test(clause)) return;
  }
  if (!title || !missing.length) return;
  const headline = figure.caption + '，' + figure.detail;
  const limit = `以上仅为${line}已上报的停机时长。${missing.join('、')}未上报，不能视为零，也无法判断全厂停机总量。`;
  return {
    declaration: { hint: headline + '。' + limit, format: 'html', compact: true,
      adviceIntro: '生成可下载的停机简报。系统已核算并排好停机合计、最大项和缺报限制，brief 只写建议，不新增事实或判断。提问没有给统计日期，标题不要加日期。' },
    render(raw: unknown, _title: string): BriefContent {
      const rows = figure.parts.map(([label, value]) => ({ label, value: value + ' ' + figure.unit }));
      return { content: briefHtml(title, headline, limit, rows, adviceList(raw, source), figure.basis, '建议（不属于事实）') };
    },
  };
}

const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** 横条简报的网页排版。actions 多于一条时逐条列出 */
export function briefHtml(title: string, lead: string, context: string, rows: { label: string; value: string }[], actions: string[], basis: string, actionTitle = '下一步') {
  const max = Math.max(...rows.map(row => parseFloat(row.value)));
  const bars = rows.map(row => {
    const value = parseFloat(row.value);
    return `<div><span>${escape(row.label)}</span><b>${escape(row.value)}</b></div>
      <i><em style="width:${100 * value / max}%;background:${value === max ? '#096655' : '#647e91'}"></em></i>`;
  });
  const advice = escape(actionTitle) + (actions.length > 1 ? '<ul>' + actions.map(a => `<li>${escape(a)}</li>`).join('') + '</ul>' : '　' + escape(actions[0]));
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title>
<style>
body{font:17px/1.55 system-ui,sans-serif;color:#173043;margin:4vh auto;padding:0 6vw;max-width:720px;overflow-wrap:anywhere}
header,summary{color:#456071}h1{font-size:clamp(23px,4vw,34px);line-height:1.3;margin:.45em 0}
p{font-weight:600}div{display:flex;justify-content:space-between;gap:12px}b{white-space:nowrap}
i,em{display:block;height:14px;border-radius:3px}i{background:#edf1f4;margin:5px 0 16px}
aside{border-left:4px solid #096655;padding:10px 16px;background:#eff8f6;margin:24px 0}ul{margin:6px 0 0;padding-left:1.2em}summary{cursor:pointer}
</style></head><body><header>${escape(title)}</header><main><h1>${escape(lead)}</h1><p>${escape(context)}</p>
${bars.join('')}<aside>${advice}</aside><details><summary>计算依据</summary>${escape(basis)}</details></main></body></html>`;
}
