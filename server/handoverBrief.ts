/**
 * 明确要求“先背景，再决定”的短交接纪要，使用固定版式。
 * 背景、决定、责任和待确认事项由代码按提问原文排版，模型只写建议，因此无处改写事实或给人派任务。
 * 提问里只要有一句认不出（额外事实、版式或语气要求），就返回 undefined，仍走完整正文。
 */
import { checkArtifactFacts, type ArtifactSource } from './exec/artifactFacts.ts';
import type { BriefContent } from './operationsBrief.ts';

const WHEN = '(?:(?:本|下)?周[一二三四五六日天]|今天|明天|后天|\\d{1,2}月\\d{1,2}[日号])';
/** 只说明怎么写、不含业务事实的分句 */
const INSTRUCTIONS = [
  /^请?(?:写|整理|生成|制作|输出|起草)(?:一份)?[^，]{0,16}交接(?:纪要|记录)$/,
  /^面向[^，]{2,20}$/, /^生成可下载的(?:DOCX|Word)(?:格式)?(?:文件|文档)$/i,
  /^(?:只|仅)(?:依据|根据|基于)(?:已给|以上|所给|给定)(?:的)?事实$/, /^建议(?:与|和)事实分开$/,
];
const ORDER = [/^(?:本次)?(?:要求)?先(?:交代|写|说明|讲)背景$/, /^(?:然后)?再(?:交代|写|说明|讲)决定$/];
const STATUS = /^(.{2,16}?)(?:尚|仍|还)?未(?:完成|提交|通过)$/;
const HOLD = /^(?:因此|所以|故)?暂缓(.{2,8})$/;
const DUTY = new RegExp('^由?([\\u4e00-\\u9fa5]{2,8}?)(' + WHEN + ')(?:负责|进行|执行|完成)?([\\u4e00-\\u9fa5]{2,12})$');
const GATE = /^(.{2,30}?)后?(?:方可|才可|才能)(.{2,8})$/;

export function handoverBrief(source: ArtifactSource) {
  const { prompt } = source;
  if (source.docs.length || source.external || !/(?:只|仅)(?:依据|根据|基于)/.test(prompt)) return;
  const statuses: { item: string; text: string }[] = [];
  const duties: { who: string; when: string; work: string }[] = [];
  const gates: { need: string; action: string }[] = [];
  const holds: string[] = [];
  let titled = false, ordered = 0;
  for (const raw of prompt.split(/[，,。；;！\n]/)) {
    const clause = raw.replace(/\s/g, '');
    if (!clause) continue;
    let m: RegExpExecArray | null;
    if (INSTRUCTIONS.some(re => re.test(clause))) titled ||= /交接(?:纪要|记录)$/.test(clause);
    else if (ORDER[ordered]?.test(clause)) ordered++;
    else if ((m = HOLD.exec(clause))) holds.push(m[1]);
    else if ((m = GATE.exec(clause))) {
      // “王宁周三复测，合格且……”省略了主语，用紧邻前一项的工作补回
      const work = duties.at(-1)?.work;
      gates.push({ need: (work && /^(?:合格|通过)/.test(m[1]) ? work.slice(-2) : '') + m[1], action: m[2] });
    } else if ((m = STATUS.exec(clause))) statuses.push({ item: m[1], text: clause });
    else if ((m = DUTY.exec(clause))) duties.push({ who: m[1], when: m[2], work: m[3] });
    else return;
  }
  // 暂缓的事项与放行条件必须一一对应，否则版式会误配
  if (!titled || ordered !== ORDER.length || !statuses.length || holds.length !== 1 || gates.length !== 1 || gates[0].action !== holds[0]) return;
  const [action] = holds, [{ need }] = gates;
  // “复测”只在唯一对应一项未完成工作时补成全称
  const fullName = (work: string) => {
    const hit = statuses.filter(s => s.item.endsWith(work));
    return hit.length === 1 ? hit[0].item : work;
  };
  const jobs = duties.map(d => ({ ...d, work: fullName(d.work) }));
  const facts = [...statuses.map(s => s.text), '暂缓' + action, ...jobs.map(d => d.who + d.when + d.work), need + '后方可' + action];
  return {
    declaration: { hint: facts.join('；'), format: 'docx', compact: true, handover: true },
    render(raw: unknown, _title: string): BriefContent {
      const given = (raw as { suggestions?: unknown } | null)?.suggestions;
      const suggestions = (Array.isArray(given) ? given : [given])
        .filter((s): s is string => typeof s === 'string' && !!s.trim())
        .map(s => s.trim().replace(/^(?:(?:[-•]|\d+[.、）)])\s*)+/, ''));
      if (!suggestions.length) throw Error('brief 需要 suggestions（至少一条建议），或改用完整正文');
      // 先核对模型原句：补上“建议”后，状态断言会被当成建议而漏过
      for (const s of suggestions) checkArtifactFacts(source, s, false);
      return { sectionsJson: JSON.stringify([
        { heading: '一、背景', paragraphs: [statuses.map(s => s.text).join('，') + '，' + action + '条件尚未满足。'] },
        { heading: '二、决定', bullets: [
          '暂缓' + action + '。', ...jobs.map(d => d.who + d.when + '进行' + d.work + '。'),
          need + '后，方可' + action + '。' + (/且|并/.test(need) ? '各项条件须同时满足。' : ''),
        ] },
        ...(jobs.length ? [{ heading: '三、责任与时间', table: { headers: ['事项', '责任人', '时间'], rows: jobs.map(d => [d.work, d.who, d.when]) } }] : []),
        { heading: (jobs.length ? '四' : '三') + '、待确认', bullets: [action + '的执行人未指定，待确认。'] },
        { heading: (jobs.length ? '五' : '四') + '、建议（不属于决定）',
          // 每条都明确标成建议，避免脱离标题后被当成决定
          bullets: suggestions.map(s => /^建议/.test(s) ? s : '建议' + s) },
      ]) };
    },
  };
}
