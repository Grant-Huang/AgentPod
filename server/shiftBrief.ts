/**
 * 班前会 PPT 的固定版式（#485 R23）。
 * 进度、合格率区间和限制由代码按提问核算，模型只写建议，因此不会混用分母或断言进度可控。
 * 提问里有任何认不出的内容，就返回 undefined，仍由模型写判断和限制。
 */
import type { ArtifactSource, BriefFigure } from './exec/artifactFacts.ts';
import type { BriefContent } from './operationsBrief.ts';
import { adviceList, clausesOf, isWritingRule, limitsSource } from './briefAdvice.ts';

// “当前”是“当前完成 800 件”去掉数量后留下的状语
const KNOWN = [/^请?(?:做|写|制作|生成|整理)(?:一份)?班前会简报$/, /^班次(?:尚|仍|还)?未结束$/, /^用图(?:示|形)说明进度(?:和|与|及)风险$/, /^(?:当前|目前|现)已?$/];
/** 首页行动栏两行能放下的字数，与 operationsBrief 一致 */
const QUOTE_CHARS = 76;
const SLIDE_BULLETS = 5;

export function shiftBrief(source: ArtifactSource, figure: BriefFigure) {
  const [confirmed, pending, left] = figure.parts;
  if (!limitsSource(source.prompt) || pending?.[0] !== '待判' || !pending[1] || !left[1]) return;
  const rest = figure.inputs.reduce((text, part) => text.replace(part, ''), source.prompt.replace(/\s/g, ''));
  const clauses = clausesOf(rest);
  if (!clauses.every(c => isWritingRule(c) || KNOWN.some(re => re.test(c))) || !clauses.some(c => KNOWN[1].test(c))) return;
  const { unit } = figure;
  const done = confirmed[1] + pending[1], total = done + left[1];
  const low = Number((100 * confirmed[1] / done).toFixed(2));
  const facts = [
    `进度：完成 ${done} / ${total} ${unit}，剩余计划量 ${left[1]} ${unit}。`,
    `合格率：按已完成 ${done} ${unit}计算，已确认 ${low}%；待判 ${pending[1]} ${unit}判定后，这批在 ${low}%～100% 之间。`,
    `限制：班次尚未结束，未提供生产节拍和剩余时间，无法判断剩余 ${left[1]} ${unit}能否在班次结束前完成。`,
  ];
  return {
    declaration: { hint: [figure.caption, ...facts].join(' '), format: 'pptx', compact: true,
      adviceIntro: '生成可下载的班前会简报。系统已核算并排好进度、合格率区间和限制，brief 只写建议，不新增事实或判断。' },
    render(raw: unknown, _title: string): BriefContent {
      const advice = adviceList(raw, source);
      // 首页只放一条完整建议，放不下时整条移到后页，不截断条件
      const quote = advice[0].length <= QUOTE_CHARS ? advice.shift()! : '建议见后页';
      const bullets = [...facts, ...advice];
      const pages = [];
      for (let i = 0; i < bullets.length; i += SLIDE_BULLETS)
        pages.push({ title: '判断依据与行动建议', layout: 'content', bullets: bullets.slice(i, i + SLIDE_BULLETS) });
      return {
        slidesJson: { slides: [
          { title: figure.caption, subtitle: '班次尚未结束', layout: 'stats', quote,
            items: figure.parts.map(([label, value]) => ({ label, value: value + ' ' + unit })) },
          ...pages,
        ] },
        bar: { shares: figure.parts.map(([, value]) => value / total), caption: figure.detail },
      };
    },
  };
}
