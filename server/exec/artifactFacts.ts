import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { fidelityReport, htmlToText, normalizeQuote, numbersOutsideSources, SHORT_SOURCE_CHARS } from './sourceFidelity.ts';
import { sumParts } from './sourceDoubts.ts';
import { checkChartScale } from './chartScale.ts';

export interface ArtifactSource {
  prompt: string;
  docs: UploadedDocumentContext[];
  // 有另取的资料时，不能把提问当作完整数据集。
  external?: boolean;
}

const compact = (s: string) => s.replace(/[\s*#|·：:]/g, '').replace(/％/g, '%').replace(/(?<=\d),(?=\d{3}\b)/g, '');
const roundedLike = (value: number, shown: string) =>
  Number(value.toFixed(Math.min(100, shown.split('.')[1]?.length ?? 0)));
const otherBasis = /(?:目标|要求|计划|预计|上期|未|不|班末)$/;
// “试制阶段结束”是状态断言；“试制阶段结束后 / 前”“待试制阶段结束”只是在说时点或条件
const trialEnded = /(?<!(?:待|等|直到|直至)[^，。；]{0,8})试制(?:阶段(?:工作)?|工作)(?:已经?|现已)?(?:基本)?(?:结束|完成)(?!后|之后|以后|前|之前|以前|时|吗|与否|条件|标准)/;
// 完整日期或年月。单独的“12-30”可能是编号或区间，不认作日期
const calendarDate = /(?<!\d)(?:(?:19|20)\d{2}[-_./年]\d{1,2}(?:[-_./月]\d{1,2}[日号]?|月)?|\d{1,2}月(?:\d{1,2}[日号])?)/;
const lineOf = (s: string) => s.match(/[A-Za-z0-9]+线/g)?.at(-1);
const unique = (s: string, re: RegExp) => {
  const matches = [...s.matchAll(re)];
  return matches.length === 1 ? matches[0] : undefined;
};

// 只比较同一项中的公式和分母说明。其他分母（如已判件数）不能套用完成量。
function checkDenominator(text: string, confirmed: number, actual: number, total: number, unit: string,
  scope: string | undefined, errors: Set<string>) {
  for (const block of text.split(/[。；\n]/)) {
    if (!/合格率|合格占计划|下限|上限/.test(block)) continue;
    const line = lineOf(block);
    if (line && line !== scope) continue;
    const ratios = [...block.matchAll(/(?<![\d.])(\d+)[÷/](\d+)(?![\d.])/g)];
    // 卡片标题可省略指标。只在同项有明确算式时复算，不借用相邻卡片的分母。
    const endpoint = block.match(/^-?(?:下限|上限)(?:[（(][^）)]*[）)])?(\d+(?:\.\d+)?)%/);
    if (endpoint && ratios.length === 1 && +ratios[0][2] === actual &&
        [confirmed, actual].includes(+ratios[0][1]) &&
        /待判|判不合格|全部合格/.test(block) && !/计划|目标/.test(block)) {
      const expected = roundedLike(+ratios[0][1] * 100 / actual, endpoint[1]);
      if (+endpoint[1] !== expected) errors.add(endpoint[0] + '与' + ratios[0][0] + '不符，应为' + expected + '%');
    }
    const drop = block.match(/待判[^，。；]*不合格[^。；]*?合格占计划(?:将|会)?低于(\d+(?:\.\d+)?)%/);
    if (drop && +drop[1] * total <= confirmed * 100 && !/撤销|复判|调整计划|并非|不能推断|不代表|不能说/.test(block))
      errors.add('待判不合格不会减少已确认合格量，合格占计划至少为' + confirmed + '/' + total);
    if (!block.includes('合格率')) continue;
    // 同项只写已完成批次的合格率，却以计划量计算一个或两个端点。
    const claim = block.split('合格率');
    const planRate = /(?:^|[，、])合格率达计划(?:量的?)?(\d+(?:\.\d+)?)%/.exec(block);
    if (total > actual && (planRate && +planRate[1] === roundedLike(confirmed * 100 / total, planRate[1]) ||
        /(?:^|[，、]|时)合格率(?:下限|上限)?(?:为|是)计划量的\d+(?:\.\d+)?%/.test(block)))
      errors.add('合格率的分母应为已完成' + actual + unit + '，使用计划量时请改称合格占计划');
    if (claim.length === 2 && total > actual && ratios.length && ratios.length <= 2 &&
        !otherBasis.test(claim[0]) && !/已判(?:定)?(?:件|量)?$/.test(claim[0]) &&
        !/[，、]|计划/.test(claim[1]) &&
        ratios.every(r => r.index > claim[0].length && +r[2] === total && (+r[1] === confirmed || +r[1] === actual)))
      errors.add('合格率的分母应为已完成' + actual + unit + '，计划量只能计算计划占比');
    const ratio = ratios.length === 1 && ratios[0];
    if (/(?:待判不计入分母|(?:仅按|仅基于|分母为)已判定的?\d+\/)/.test(block) && ratio && +ratio[1] === confirmed && +ratio[2] === actual)
      errors.add(ratio[0] + '的分母' + actual + unit + '已含待判' + (actual - confirmed) + unit);
  }
}

export interface BriefFigure {
  inputs: string[];
  caption: string;
  unit: string;
  parts: [string, number][];
  basis: string;
  detail: string;
}

const percent = (part: number, total: number) => Number((100 * part / total).toFixed(2)) + '%';
const restrictions = (input: string) => input.match(/[^，。；、]{1,16}(?:未上报|未结束|未完成)|待判\d+件/g) ?? [];

function conditions(prompt: string) {
  return prompt.split(/[，。；\n]/).flatMap(clause => {
    const match = /^(.*?)(?:后)?(?:方可|才可|才能)(.+)$/.exec(clause.trim());
    return match ? [match] : [];
  });
}

export function briefFacts(source: ArtifactSource) {
  const input = compact(source.prompt);
  if (source.docs.length || source.external || input.length > SHORT_SOURCE_CHARS) return;
  const figures: BriefFigure[] = [];
  computedFacts(input, '', figures);
  if (figures.length > 1) return;
  const figure = figures[0];
  const limits = restrictions(input).filter(s => !figure?.parts.some(([label]) => s.startsWith(label)));
  for (const [clause, , action] of conditions(source.prompt)) {
    const hold = '暂缓' + compact(action);
    if (input.includes(hold)) limits.push(hold);
    limits.push(clause);
  }
  const remaining = figure?.inputs.reduce((text, part) => text.replace(part, ''), input);
  return { figure, covered: remaining !== undefined && !/\d/.test(remaining), limits: [...new Set(limits)] };
}

// 限定事实来源时，逐句退回 R18 实稿中的三类说法。每句都能由题面直接否定或题面完全没有提供。
function strictClaims(input: string, output: string, warnings: string[], figure?: BriefFigure) {
  // 一次列全，避免模型每轮只改一处
  const reasons = new Set<string>();
  const amount = (label: string) => figure?.parts.find(([name]) => name === label)?.[1];
  const confirmed = amount('已确认合格'), pending = amount('待判');
  const noPeriod = input.includes('停机') && !/月|日期|单日|今日|今天|当日|本班|昨日|昨天|本周|本日|\d[-/]\d/.test(input);
  const noPace = input.includes('未结束') && !/节拍|节奏|剩余时间/.test(input);
  for (const clause of output.split(/[。；！\n]/)) {
    // 题面只给了待判，没有不合格数。放在“建议”豁免之前：建议也会把待判预设成已判不合格
    const defect = pending && !input.includes('不合格') && clause.split('，').some(part => {
      const count = /(?<![\d.])(\d+)(?:件|单|台|套)(?:的)?不合格/.exec(part);
      return count && +count[1] > 0 && !/若|如果|假设|假如|是否|可能|疑似|全部|[？?]/.test(part);
    });
    if (defect) reasons.add('没有不合格数量的依据，待判' + pending + figure!.unit + '尚未判定，不能写成不合格');
    // 同批待判只会让合格数不变或增加，加“可能”也不成立
    if (confirmed !== undefined && pending && !/不会|不能|并非|不可能|是否|班末|复判|撤销|下一批|其他批|[？?]/.test(clause)) {
      // 固定已完成批次的分母不变，待判转合格只能使确认占比上升或持平。
      if (/待判[^。；]*合格率(?:可能|会|将)?(?:上浮或|上升或)?(?:下修|下降|降低|(?:存在)?上下(?:浮动|波动))/.test(clause)
        && !/已判|预测|预计|班次结束|新增|扩大|不一定|不应|不可能|不代表|不意味着|无法判断|未必|历史|环比/.test(clause))
        reasons.add('本批待判结果不会降低已完成中的确认合格占比，请区分班末预测与当前批次');
      // 全部待判都不合格时占比等于现值，因此写成“低于现值”必然不成立；高于现值的门槛不在此列
      const floor = /待判[^。；]*合格率(?:可能|会|将)?(?:跌破|低于|跌至)(\d+(?:\.\d+)?)%/.exec(clause);
      if (floor && +floor[1] <= 100 * confirmed / (confirmed + pending) && !/已判|班末|预测|预计|班次结束|新增|历史|环比|占计划|未必|不一定/.test(clause))
        reasons.add('待判全部不合格时，已完成中的合格占比仍是' + percent(confirmed, confirmed + pending) + '，不会更低');
      const lower = /待判.*?合格(?:品)?(?:产出|产量|数量?|件数|量)(?:可能|会|将)?(?:低于|少于|不足)(?:当前|目前|现有|已确认的?)?(\d+)(?![\d.%])/.exec(clause);
      if (lower && +lower[1] <= confirmed) {
        const reason = '待判结果不会减少已确认合格的' + confirmed + figure!.unit;
        // “若部分不合格”的情景句同样不成立，但属于推演，只提示读者核对
        if (!/若|如果|假设/.test(clause)) reasons.add(reason);
        else if (!warnings.includes(reason)) warnings.push(reason);
      }
      // 确认占比的分母含待判；写成 100% 时才是只按已判定计算
      if (/合格率(?:数据)?(?:仅|只)(?:覆盖|包含|统计|反映|基于)已判/.test(clause) && !clause.includes('100%'))
        reasons.add('合格率的分母已含待判' + pending + figure!.unit + '，不能说只覆盖已判定部分');
    }
    if (/建议|若|如果|是否|可能|假设|不能|无法|[?？]|并非|不代表/.test(clause)) continue;
    if (figure?.unit === '分钟' && !/计划性|计划内|计划外|非计划/.test(input)) {
      const category = /(?:为|属于|计入)(?:非?计划性|计划内|计划外)/.exec(clause);
      if (category && figure.parts.some(([label]) =>
        clause.slice(0, category.index).replace(/\d+(?:\.\d+)?分钟$/, '').endsWith(label)))
        reasons.add('未提供停机分类依据，请勿自行区分计划与非计划停机');
    }
    const pace = noPace && /(?<!无|不)(?:需|应|将|可|能)按(?:现有|当前|目前)(?:节奏|节拍)(?:即可)?(?:追平|赶上|推进|收尾|完成)(?!吗|与否)/.exec(clause);
    if (pace) reasons.add('没有依据断言「' + pace[0] + '」，请只保留已知状态');
    // “当日未上报”沿用文末的核对提示；“本班”凭空指定了班次，直接退回
    if (noPeriod && /本班停机(?:数据|记录|情况|时长)?(?:尚|仍)?未上报/.test(clause))
      reasons.add('未提供停机统计日期，请去掉自行添加的日期和时段');
  }
  return [...reasons];
}

// 只对单一口径、同单位的明确数量关系作硬校验。目标值出现在原文中也不能充当实际值。
function computedFacts(source: string, text: string, figures?: BriefFigure[], warnings?: string[], strict = false) {
  const facts: { label: string; unit: string; value: number; upper?: number; line?: string }[] = [];
  let scope: string | undefined;
  const errors = new Set<string>();
  const put = (label: string, unit: string, value: number, upper?: number) => {
    if (label.length <= 60 && Number.isFinite(value)) facts.push({ label, unit, value, upper, line: scope });
  };
  const rate = (label: string, part: number, total: number) => {
    if (total > 0) put(label, '%', part * 100 / total);
  };
  const plan = unique(source, /计划(?:交付|生产)?(\d+)(件|单|台|套)/g);
  const done = unique(source, /(?<!未)(按期|完成)(?:交付)?(\d+)(件|单|台|套)/g);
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
        // 达标所需单量必须向上取整，不能用本期实绩去核对门槛。
        if (+target[1] <= 100 && Number.isSafeInteger(total)) {
          const minimum = Math.ceil(Number((+target[1] * total / 100).toPrecision(15)));
          put('达标需按期', unit, minimum);
          put('达标线按期率', '%', +target[1]);
          if (minimum > actual) put('距达标差', unit, minimum - actual);
          if (source.includes('其余延期')) {
            put('延期上限', unit, total - minimum);
            rate('延期占比', total - actual, total);
          }
        }
        if (source.includes('其余延期') && +target[1] <= 100) figures?.push({
          inputs: [plan[0], done[0], target[0]],
          caption: `${scope ?? ''}按期率 ${percent(actual, total)}，目标 ≥${target[1]}%，${gap > 0 ? '未达标' : '达标'}`,
          unit, parts: [['按期', actual], ['延期', total - actual]],
          basis: `${actual} ÷ ${total} = ${percent(actual, total)}`,
          detail: `计划 ${total} ${unit}，与目标相差 ${Number(Math.abs(gap).toFixed(2))} 个百分点`,
        });
        if (gap > 0 && /(?:^|[，。；！\n]|按期率(?:为?[0-9.]+%)?)(?:已达标|符合目标|达标|达到目标)(?:[，。；！\n]|$)/.test(text))
          errors.add('按期率低于目标，尚未达标');
      }
    }
    const notStarted = /尚?未(?:开始|开工|生产|执行)|待生?产(?!出)/;
    if (done[1] === '完成' && actual < total && !notStarted.test(source)) {
      const unstarted = new RegExp('^-?剩余(?:计划量?)?' + (total - actual) + unit + '(?:计划量?)?(?:' + notStarted.source + ')$');
      if (text.split(/[，。；！\n]/).some(part => unstarted.test(part))) {
        const reason = '剩余计划量只表示未完成，无法判断是否已经开工';
        if (strict) errors.add(reason);
        else warnings?.push(reason);
      }
    }
    const good = unique(source, /其中合格(\d+)(件|单|台|套)/g);
    if (done[1] === '完成' && good && good[2] === unit && +good[1] <= actual &&
        done.index < good.index && !/[。；]|[A-Za-z0-9]+线/.test(source.slice(done.index, good.index))) {
      const confirmed = +good[1];
      const pending = unique(source, /待判(\d+)(件|单|台|套)/g);
      if (!source.includes('待判')) rate('合格率', confirmed, actual);
      // 只有同批数量闭合时，才知道待判已包含在分母里。
      if (pending && pending[2] === unit && confirmed + +pending[1] === actual && actual > 0 &&
          good.index < pending.index && !/[。；]|[A-Za-z0-9]+线/.test(source.slice(good.index, pending.index))) {
        const low = confirmed * 100 / actual;
        const high = (confirmed + +pending[1]) * 100 / actual;
        // 未明确限定的合格率只能判断是否越界，不能把待判当作不合格。
        if (actual <= total && Number.isSafeInteger(total)) figures?.push({
          inputs: [plan[0], done[0], good[0], pending[0]],
          caption: `${scope ?? ''}完成 ${actual} / ${total} ${unit}（${percent(actual, total)}）`,
          unit, parts: [['已确认合格', confirmed], ['待判', +pending[1]], ['剩余计划量', total - actual]],
          detail: `已完成中确认合格占比 ${percent(confirmed, actual)}，合格占计划 ${percent(confirmed, total)}`,
          basis: `${confirmed} ÷ ${actual}（含待判），${confirmed} ÷ ${total}（计划）`,
        });
        // 同批待判只能增加确认量。省略分母时，两个端点也必须共享一个可行口径。
        for (const clause of text.split(/[。；\n]/)) {
          if (!clause.includes('待判') || /班末|复判|撤销|调整计划/.test(clause)) continue;
          // 可以先处理一部分，但不能超过同批待判总数。
          if (!/其他批|下一批|假设|若|是否|[？?]/.test(clause)) {
            for (const item of clause.matchAll(/(\d+)(件|单|台|套)待判品/g))
              if (item[2] === unit && +item[1] > +pending[1])
                errors.add('待判品数量不能超过本批待判总数' + pending[1] + unit);
          }
          const lower = clause.match(/(?:使合格数|实际合格数可能)低于(?:已确认的?)?(\d+)(?![\d.%])(件|单|台|套)?/);
          if (lower && +lower[1] <= confirmed && !/不会|不能|并非|不可能|是否|[？?]/.test(clause) &&
              (!lower[2] || lower[2] === unit))
            errors.add('待判结果不会减少已确认合格的' + confirmed + unit);
          const ends = clause.match(/待判(?:品)?全(?:部)?合格[，、]?(?:最高|上限)(\d+(?:\.\d+)?)%[，、](?:若)?全(?:部)?不合格[，、]?(?:最低|下限)(\d+(?:\.\d+)?)%/);
          if (!ends) continue;
          const basis = clause.slice(0, ends.index).split(/[，、]/).at(-1)!;
          const bases = /占计划/.test(basis) ? [total] : /合格率|占已完成/.test(basis) ? [actual] : [actual, total];
          if (!bases.some(base => roundedLike(actual * 100 / base, ends[1]) === +ends[1] &&
              roundedLike(confirmed * 100 / base, ends[2]) === +ends[2]))
            errors.add('待判两种情景须共用分母，按已完成量为' + percent(confirmed, actual) + '～100%，按计划为' +
              percent(confirmed, total) + '～' + percent(actual, total));
        }
        put('合格率', '%', low, high);
        rate('已完成中确认合格占比', confirmed, actual);
        rate('合格占计划', confirmed, total);
        if (text.split(/[。；\n]/).some(sentence => sentence.includes(confirmed + unit) &&
            /合格.*(?:未做最终判定|尚未判定)/.test(sentence) && !sentence.includes('待判')))
          warnings?.push('请核对已确认合格量与待判量，不能把两者都视为未判定');
        rate('待判占已完成', +pending[1], actual);
        put('待判', unit, +pending[1]);
        put('已确认合格', unit, confirmed);
        if (actual <= total) put('剩余计划量', unit, total - actual);
        // 数量闭合能证明包含关系，不能证明风险等级或流转授权。
        if (+pending[1] && confirmed && /(?<!不|非)互斥/.test(text) && text.includes('完成') && text.includes('待判') && !source.includes('互斥'))
          warnings?.push('请核对互斥范围：已完成量包含合格和待判');
        if (actual < total && /未结束/.test(source) && /班末合格率(?:在|为|区间)?[0-9]/.test(text))
          warnings?.push('班次未结束，当前批次的合格率区间不能预测班末结果');
        if (+pending[1] && !/基准|标准|目标/.test(source) && /对比[0-9.]+%合格率基准/.test(text))
          warnings?.push('请核对合格率基准：当前确认占比不能证明检验标准');
        put('合格率下限', '%', low);
        put('合格率上限', '%', high);
        if (+pending[1]) checkDenominator(text, confirmed, actual, total, unit, scope, errors);
      }
    }
  }

  const totals = ['停机', '合计', '停机合计'];
  // 同一分句并列给出的停机时长。不能跨产线加总，也不把小计当分项。
  const groups = source.split(/[，。；]/).filter(s => s.includes('分钟'));
  if (source.includes('停机') && groups.length === 1 && !/合计|总计|其中|例如/.test(groups[0])) {
    const parts = groups[0].split('、').map(p => /^([^\d]+)(\d+(?:\.\d+)?)分钟$/.exec(p));
    if (parts.length >= 2 && parts.length <= 40 && parts.every(p => p !== null) && parts.slice(1).every(p => !p[1].includes('线'))) {
      scope = lineOf(parts[0][1]);
      const labels = parts.map(p => p[1].split('线').at(-1)!);
      // 同名事件可能是单次停机，也可能是累计，不能按第一条校验或作图。
      const distinct = new Set(labels).size === labels.length && !labels.includes('');
      const total = sumParts(parts.map(p => +p[2]));
      const max = Math.max(...parts.map(p => +p[2]));
      const largest = parts.filter(p => +p[2] === max);
      if (distinct && total > 0 && Number.isFinite(total) && parts.length <= 6) figures?.push({
        inputs: [groups[0]],
        detail: largest.map(p => p[1].split('线').at(-1)).join('、') +
          (largest.length > 1 ? '并列最大，各占' : '占') + percent(max, total),
        caption: `${scope ?? ''}停机合计 ${total} 分钟`, unit: '分钟',
        parts: parts.map(p => [p[1].split('线').at(-1)!, +p[2]]),
        basis: parts.map(p => p[2]).join(' + ') + ' = ' + total + ' 分钟',
      });
      // 只核算成稿明确列出的同线分项，不枚举组合，也不拿整线总量校验小计。
      if (distinct) for (const m of text.matchAll(/(?:^|[，。；\n])(?:-?建议[:：]?)?([^，。；\n]{1,54}?)合计(?=\d+(?:\.\d+)?分钟)/g)) {
        const names = (scope && m[1].startsWith(scope) ? m[1].slice(scope.length) : m[1]).split(/[与和、]/);
        if (names.length < 2 || new Set(names).size !== names.length || !names.every(n => labels.includes(n))) continue;
        put(m[1] + '合计', '分钟', sumParts(names.map(n => +parts[labels.indexOf(n)][2])));
      }
      for (const label of totals) put(label, '分钟', total);
      if (distinct) for (const p of parts) {
        const label = p[1].split('线').at(-1)!;
        if (!label) continue;
        put(label, '分钟', +p[2]);
        if (!label.endsWith('停机')) put(label + '停机', '分钟', +p[2]);
        rate(label + '占', +p[2], total);
      }
    }
  }
  if (!facts.length) return [];
  // 同一时长按成稿单位核对，避免把小时数直接与分钟比较。
  for (const fact of facts.filter(f => f.unit === '分钟'))
    put(fact.label, '小时', fact.value / 60);
  // 先匹配来源里的完整分项，避免“设备故障停机”同时命中“停机”。
  facts.sort((a, b) => b.label.length - a.label.length);
  // 一次扫描成稿，按指标和单位配对，按成稿精度比较。未绑定指标的数字只作来源提醒。
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)(%|个百分点|分钟|小时|件|单|台|套)/g)) {
    let before = text.slice(Math.max(0, m.index - 80), m.index).split('\n').at(-1)!
      .replace(/(?:为|是|约|在)$/, '')
      .replace(/(?<=^|[，。：、]|整体|当前|生产|完成)进度(?:整体)?$/, '完成率')
      .replace(/达标线(?:换算)?按期率$/, '达标线按期率')
      .replace(/(?:达成\d+(?:\.\d+)?%(?:按期率)?需|达标线(?:换算)?按期率\d+(?:\.\d+)?%对应)按期$/, '达标需按期')
      .replace(/(?<=^|[，。；、（(]|至少|目标|要求|%)需按期$/, '达标需按期')
      .replace(/合格率(?:可能|将|预计)?(?:介于|在|降至|升至)(?=\d+(?:\.\d+)?%[~～—–至-]|$)/, '合格率')
      .replace(/合格率(?:区间|最低|最高|可能)$/, '合格率')
      // 同一分句内区间的另一端也必须使用相同的分母。不要跨过“占计划”等新指标。
      .replace(/合格率(?:区间)?[为在]?(?:\d+[÷/]\d+[（(])?\d+(?:\.\d+)?%[）)]?(?:[~～—–至-]|到)(?:(?!计划|目标|已判|率)[^，。；、\d]){0,16}$/, '合格率')
      .replace(/合格率[（(](下限|最坏情形)[）)]$/, '合格率下限')
      .replace(/合格率[（(]上限[）)]$/, '合格率上限')
      // 同项两个相反情景共享一个指标和产线，不跨行补全省略的下限。
      .replace(/全部合格合格率\d+(?:\.\d+)?%[；;]若?全部不合格$/, '合格率下限')
      .replace(/合格率(?:将?从(?:当前口径的)?\d+(?:\.\d+)?%(?:[（(][^（）()，。；]{1,16}[）)])?)?(?:降至|升至)$/, '合格率')
      .replace(/(?:低于|高于)目标$/, '差距');
    if (before.endsWith('缺') && text.slice(m.index + m[0].length).startsWith('即达标'))
      before = before.slice(0, -1) + '距达标差';
    // 只将明确的延期上限与门槛配对，实际延期仍按当期数量核对。
    before = before.replace(/最多(?:允许)?延期$/, '延期上限');
    // 百分数也可能写在指标前。必须有明确的已完成口径，避免误读“完成率80%，合格率…”。
    if (m[2] === '%') {
      const after = text.slice(m.index + m[0].length);
      const basis = /^合格率仅?(?:为|是|按)已完成(中确认合格)?/.exec(after);
      if (basis) before += basis[1] ? '已完成中确认合格占比' : '合格率';
    }
    // “设备故障占A线停机60分钟”里的 60 是分项，不是总量。只有等于所指分项时放行；
    // “占停机100分钟的60%”仍按总量核对。
    const share = m[2] === '分钟' && !/^(?:的|中|里)/.test(text.slice(m.index + m[0].length)) &&
      /^(.*)占(?:[A-Za-z0-9]+线)?(?:总)?停机(?:合计)?$/.exec(before);
    if (share && facts.some(f => f.unit === '分钟' && !totals.includes(f.label) &&
        share[1].endsWith(f.label) && roundedLike(f.value, m[1]) === +m[1])) continue;
    // A 线的合计不能拿来校验 B 线的数值。
    const line = lineOf(before.split(/[，。；]/).at(-1)!);
    for (const { label, unit, value, upper, line: origin } of facts) {
      if (line && line !== origin) continue;
      if (unit !== m[2] || !before.endsWith(label)) continue;
      if (label === '延期' && before.endsWith('允许延期')) break;
      const prefix = before.slice(0, -label.length);
      if (otherBasis.test(prefix)) break;
      // “将”也可以引出实绩，仅在后文明确指向目标时跳过实绩比较。
      if (label === '按期率' && prefix.endsWith('将') &&
          /^(?:目标|作为目标|设为目标)/.test(text.slice(m.index + m[0].length))) {
        break;
      }
      // “按期率95%要求按期单不少于190单”是按门槛反推，不是实绩。单量写错时改核对单量。
      const target = label === '按期率' && facts.find(f => f.label === '达标线按期率' && f.value === +m[1]);
      if (target && /(?:评估|测算|核算)$/.test(prefix) && /^达标(?:的|所需)/.test(text.slice(m.index + m[0].length))) break;
      const needed = target && /^(?:要求|需要?|对应|意味着)[^，。；\d]{0,8}?(?:不少于|不低于|至少)(\d+)(?:件|单|台|套)/.exec(text.slice(m.index + m[0].length));
      if (needed) {
        const minimum = facts.find(f => f.label === '达标需按期')!;
        if (+needed[1] !== minimum.value) errors.add('按期率' + m[0] + '至少需按期' + minimum.value + minimum.unit);
        break;
      }
      // 区分差额和实绩。动词后的数量修饰任务对象时，不是产量。
      if ((label === '按期' || label === '完成') && /(?<!至)[少多差]$/.test(prefix)) break;
      if (label === '完成' &&
          /^(?:待判品?|产品|物料)?(?:的)?(?:质量|品质|最终)?(?:判定|复测|检验|复核|检测|检查)/.test(text.slice(m.index + m[0].length))) break;
      if (label === '合格率' && /已判(?:定)?(?:件|量)?$/.test(prefix)) break;
      // 未知分项或小计无法证明是整线总量。
      if ((unit === '分钟' || unit === '小时') && totals.includes(label) &&
          !/(?:^|[，。；、-]|线)$/.test(prefix)) break;
      const low = roundedLike(value, m[1]), high = roundedLike(upper ?? value, m[1]);
      if (+m[1] < low || +m[1] > high) {
        const excerpt = text.slice(Math.max(0, m.index - 24), m.index + m[0].length).split(/[。；\n]/).at(-1);
        const basis = label === '合格率' && upper !== undefined ? '（按已完成量计算，使用计划量时请改称合格占计划）' : '';
        errors.add('「' + excerpt + '」' + label + '应为' + low + unit + (low === high ? '' : '～' + high + unit) + basis);
      }
      break;
    }
  }
  if (errors.size) throw Error('文件事实核对未通过：' + [...errors].slice(0, 3).join('，'));
  return facts.map(({ value, unit }) => value + unit);
}

// 在登记文件前检查渲染器实际使用的文本。低置信度问题随文件提示，绝不静默改稿。
export function checkArtifactFacts(source: ArtifactSource, content: string, html: boolean, fileName = ''): string[] {
  const { prompt, docs } = source;
  const prose = html ? htmlToText(content.replace(/<svg\b[^>]*>([\s\S]*?)<\/svg>/gi,
    (_, svg: string) => '\n' + svg.replace(/<\/text>/gi, '\n') + '\n'))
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
  // 保留预览中每个项目、表格行和图中文字节点的边界，避免相邻项拼成错误断言。
  const input = compact(prompt), output = prose.split('\n').map(compact).join('\n');
  if (input.length > SHORT_SOURCE_CHARS) return warnings;
  // 仅在用户明确限定事实来源时退回确定语气的额外结论。建议、疑问和条件句保留人工复核。
  const strict = /(?:只|仅)(?:依据|根据)(?:已给|已知|所给|提供的|上述)(?:事实|信息|数据)/.test(input);
  if (strict) {
    const missingPeriod = input.includes('停机') && !/月|日期|单日|今日|今天|当日|本班|昨日|昨天|本周|本日|\d[-/]\d/.test(input);
    const deliveryReport = input.includes('按期率') && input.includes('月报');
    // 标题与下载名会独立展示。完整生成日期不作为月报口径。
    const period = /(?<!\d)(?:(?:19|20)\d{2}(?:年|[-_.](?:1[0-2]|0?[1-9])(?!\d|[-_.]\d))|(?:1[0-2]|0?[1-9])月)/;
    const headings = [output.split('\n', 1)[0], compact(fileName.replace(/_(?=[年月])/g, ''))];
    headings.push(...(html
      ? [...content.matchAll(/<(title|h1)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map(m => m[2].replace(/<[^>]*>/g, ''))
      : content.match(/^#\s+.+$/gm) ?? []).map(compact));
    if (deliveryReport && !period.test(input) && headings.some(label =>
      label.includes('月报') && period.test(label.replace(/\d{4}年\d{1,2}月\d{1,2}日/g, '').replace(/(?:生成|导出)(?:于)?\d{4}[-_.]\d{1,2}/g, ''))))
      throw Error('文件事实核对未通过：未提供统计年月，请从月报标题和文件名中去掉统计期');
    // 停机简报标题里的日期会被读成统计日期。生成日期、截止日期和建议日期除外；文件名里的日期按生成日处理。
    if (missingPeriod && headings.filter((_, i) => i !== 1).some(label => label.split(/[，。；]/).some(part =>
      !part.includes('建议') && calendarDate.test(part
        .replace(new RegExp('(?:生成|导出|制表)(?:日期|时间|于)?' + calendarDate.source, 'g'), '')
        .replace(new RegExp(calendarDate.source + '(?:之?前|生成|导出|制表)', 'g'), '')))))
      throw Error('文件事实核对未通过：未提供停机统计日期，请从标题中去掉日期');
    const progressClaim = /(?:进度(?:大体|基本|总体|整体)?(?:正常|达标|可控)|剩余\d+(?:件|台|套|单)可控|(?<!未|不|待|拟|将)按计划进度推进中)(?!吗|与否)/;
    const unknownPace = input.includes('未结束') && !/节拍|节奏|剩余时间/.test(input);
    // 建议中的归因也会预设趋势；单个班次快照只能支持核实是否变化。
    const rateChange = /合格率(?:持续|明显)?(?:下滑|下降|上升|回落)/;
    const rateCause = new RegExp(rateChange.source + '的?(?:原因|根因)');
    const snapshot = input.includes('待判') && !rateChange.test(input) && !/同比|环比|上期|上班次|昨日/.test(input);
    for (const clause of output.split(/[。；！\n]/)) {
      // 留样建议也可能预设复测结果，条件式处置仍允许。
      if (input.includes('复测未完成') && !input.includes('不合格') &&
          /(?:留存|保留|封存)[^，。；]{0,16}不合格样品/.test(clause) &&
          !/若|如果|一旦|如有|如发现|可能|疑似|是否|待确认/.test(clause))
        throw Error('文件事实核对未通过：复测未完成，不能预设已有不合格样品');
      if (snapshot && rateCause.test(clause)
        && !/若|如果|是否|假设|可能|无法|不能|未见|并无|不代表|[?？]/.test(clause))
        throw Error('文件事实核对未通过：没有合格率变化依据，请先核实趋势再分析原因');
      // 只看断言之前的限定语，后面的“无法对账”不能撤销先前的断言。
      if (input.includes('未上报')) {
        const direction = /全厂(?:停机)?损失(?:被[低高]估|实际[高低]于(?:当前|现有|已报)(?:汇总|合计|统计))/g;
        for (const claim of clause.matchAll(direction)) {
          if (!input.includes(claim[0]) && !/若|如果|是否|可能|假设|不能|无法|并非|不代表|不足以|不等于/.test(clause.slice(0, claim.index))
            && !/^(?:吗|与否|[?？])/.test(clause.slice(claim.index + claim[0].length)))
            throw Error('文件事实核对未通过：缺报不能确定全厂偏差方向');
        }
      }
      if (/建议|若|如果|是否|可能|假设|不能|无法|[?？]|并非|不代表|不足以|不等于/.test(clause)) continue;
      if (missingPeriod && !/班|时段/.test(input) && /当班(?:[一二三四五六七八九十0-9]+项)?停机/.test(clause))
        throw Error('文件事实核对未通过：未提供停机统计时段');
      if (deliveryReport && !input.includes('合同') && /合同(?:要求|约定|规定)/.test(clause))
        throw Error('文件事实核对未通过：客户要求未注明合同依据，请勿写成合同约定');
      if (missingPeriod && /(?:今日|当日|本班|单日)(?:[A-Za-z0-9]+线)?(?:停机(?:损失|时间)?(?:合计|共)?\d+分钟|最大(?:停机)?损失)/.test(clause))
        throw Error('文件事实核对未通过：未提供停机统计日期，请去掉自行添加的日期和时段');
      // 暂缓放行并不授权额外处置。建议或明确给出的处置仍可保留。
      if (input.includes('暂缓放行')) {
        const disposition = clause.match(/(?<!不|未|无需|禁止|不得|取消)(?:维持现状封存|一律封存|予以封存|退回[^，。；]{0,6}环节整改)/);
        if ([...clause.matchAll(/不得(投产|流转)/g)].some(([, act]) => !input.includes(act)))
          throw Error('文件事实核对未通过：暂缓放行不能自动扩大为禁止投产或流转');
        if (disposition && !input.includes(disposition[0].includes('封存') ? '封存' : '整改'))
          throw Error('文件事实核对未通过：未提供处置决定，请将额外措施列为建议');
      }
      const stage = input.includes('暂缓放行') && !/放行(?:评审|[^，。；]{0,6}(?:阶段|环节))/.test(input) &&
        clause.match(/(?<!未|不|待|拟|将|计划|准备|禁止|不得|方可|才可|才能)(?:进入|转入|处于|已?(?:推进|进行)[至到]|(?:^|[，、])在(?:试制)?)放行(?:评审(?=$|[，、：])|[^，。；]{0,6}(?:阶段|环节))(?!前|后|时|之前|之后|吗|与否)/);
      const pace = unknownPace &&
        clause.match(/(?<!不|未|非|难以)可按(?:现有|当前)节奏(?:收尾|完成)(?!吗|与否)/);
      const progress = unknownPace && !progressClaim.test(input) && clause.match(progressClaim);
      // 复测状态不证明前序工序已经完成。
      const process = input.includes('暂缓放行') && input.includes('复测') && !/尚未确认|未确认|不确定|待确认|没有证据/.test(clause) &&
        clause.match(/(?:(?:工序|初检)已经?(?:全部)?完成|完成首轮[^，。；]{0,12}检验)(?!后|前|时|与否|吗|之后|以前)/);
      const completion = input.includes('暂缓放行') && input.includes('未完成') &&
        clause.match(/试制(?:阶段)?(?:工作)?已完成(?:本)?阶段(?:任务|工作)/);
      const ended = input.includes('暂缓放行') && input.includes('未完成') && !trialEnded.test(input) && clause.match(trialEnded);
      if (input.includes('复测未完成') && !/尚?未执行|未开始/.test(input) &&
          /复测(?:[^，。；]{1,8}但)?尚?未(?:执行|开始)/.test(clause))
        throw Error('文件事实核对未通过：复测未完成不能推断尚未开始');
      const claim = stage || pace || progress || (process && !input.includes(process[0]) && process) || (completion && !input.includes(completion[0]) && completion) || ended;
      if (claim) throw Error('文件事实核对未通过：没有依据断言「' + claim[0] + '」，请只保留已知状态');
    }
  }
  const figure = briefFacts(source)?.figure;
  const claimed = strict ? strictClaims(input, output, warnings, figure) : [];
  if (claimed.length) throw Error('文件事实核对未通过：' + claimed.slice(0, 3).join('；'));
  // 图形画反与数字写错同样误导读者；超出画布属于版式问题，只提示
  const chart = figure && checkChartScale(content, figure.parts);
  if (chart?.reversed.length)
    throw Error('文件事实核对未通过：图中' + chart.reversed.slice(0, 2).join('，') + '，请按数值比例重画条形长度');
  if (chart?.clipped.length) warnings.push('图中条形超出画布会被裁切：' + chart.clipped.slice(0, 3).join('、'));
  // 把可疑断言交给读者核对，不因缺少依据拒绝整份文件。
  if (input.includes('待判') || input.includes('暂缓')) {
    const claims = output.match(/(?<![不未])可直接[^，。；\n]{0,8}(?:入库|放行)|(?<!是否)进度(?:风险[低高]|正常|达标)|(?<!是否)整体风险可控|按计划推进|(?:已完成(?:本阶段|本轮)?试制|(?<!方可|才可|才能)(?:进入|处于)放行|已进入)[^，。；\n]{0,10}(?:阶段|环节|工序|工作)/g);
    const unverified = claims?.filter(c => !input.includes(c));
    if (unverified?.length) warnings.push('请核对判断依据：' + [...new Set(unverified)].slice(0, 3).join('、'));
  }
  if (input.includes('未上报') && !/(?:今日|当日|本班)/.test(input) && /(?:今日|当日|本班)(?:(?!补报)[^，。；\n]){0,12}(?:停机|上报口径)/.test(output))
    warnings.push('未提供停机统计时段，请核对日期或班次');
  if (input.includes('未上报') && /全厂[^，。；\n]{0,12}(?:被[低高]估|(?<!是否|可能)实际[高低]于\d)/.test(output))
    warnings.push('缺报不能确定全厂偏差方向，请核对判断依据');
  const derived = computedFacts(input, output, undefined, warnings, strict);
  if (derived.length) {
    const extra = numbersOutsideSources(prose, [], [prompt, ...derived].join('\n'));
    if (extra.length) warnings.push('下列数字未能从输入或计算中核实：' + extra.slice(0, 3).join('、'));
  }
  const restrictionKey = (s: string) => normalizeQuote(s.replace(/(\d+\s*件)\s*待判(?!\s*\d)/g, '待判$1')).replace(/尚未/g, '未');
  const key = restrictionKey(prose);
  // 缺报、待判和未完成都不能自动归零。允许同义改写，但提醒读者核对未能匹配的原始限制。
  const gaps = restrictions(input);
  const unclear = gaps.filter(g => {
    if (key.includes(restrictionKey(g))) return false;
    // “复测，……该项复测尚未完成”只在同一句内回指前一项。
    if (g.endsWith('未完成')) {
      const subject = g.slice(0, -'未完成'.length);
      const reference = '该项' + subject.slice(-2) + '未完成';
      return !output.replace(/尚未/g, '未').split(/[。；\n]/).some(s => {
        const parts = s.split('，');
        return parts.some((part, i) => part.endsWith(subject) && parts[i + 1]?.includes(reference));
      });
    }
    return true;
  });
  if (unclear.length) warnings.push('请核对原始限制：' + unclear.slice(0, 3).join('、'));
  for (const condition of conditions(prompt)) {
    const missing = condition[1].split(/并且?|且/).filter(x => x.length >= 2 && !key.includes(normalizeQuote(x)));
    // 只拦明确状态断言。“与已放行物料隔离”中的已放行修饰其他对象。
    const action = compact(condition[2]);
    if (input.includes('暂缓' + action) && output.split(/[，。；！？、\n]/)
        .some(s => s.replace(/^[->]*(?:本批次?|当前批次)?/, '') === '已' + action))
      throw Error('文件事实核对未通过：原文要求暂缓' + condition[2] + '，请保留前置条件');
    const reader = input.match(/面向([^，。；、]{2,30})/)?.[1];
    const assigned = (role: string, duty = action) => input.split(/[，。；\n]/).some(s =>
      s.includes(role) && s.includes(duty) && !s.startsWith('面向'));
    const rows = output.split(/[。；\n]/).filter(Boolean);
    if (strict && reader && input.includes('暂缓' + action) && rows.some((row, index) => {
      if (/建议|待确认|是否|无需|不负责/.test(row)) return false;
      // 区分读者、正文指派和面向读者的整节执行要求。
      const section = /(?:面向|对)([^，。；]{2,30})的执行要求$/.exec(row);
      if (section && reader.endsWith(section[1]) && !assigned(section[1], '执行要求')) {
        for (const item of rows.slice(index + 1)) {
          if (/^[一二三四五六七八九十]+、|建议|待确认/.test(item)) break;
          const task = /^(?:[-•]|\d+[.)、])?(跟踪|安排|核验|执行)/.exec(item);
          if (task && !assigned(section[1], task[1]) && !input.includes(item)) return true;
        }
      }
      const duty = /(?:责任岗位|责任人|执行人|责任落实)(.+?)(?:负责)?(跟进执行|执行|跟进|跟踪)/.exec(row);
      return duty && reader.endsWith(duty[1]) && !assigned(duty[1], duty[2]);
    }))
      throw Error('文件事实核对未通过：读者身份不能代替执行授权，请核实责任岗位');
    let conditionAsOwner = false;
    if (input.includes('暂缓' + action) && prose.split('\n').some(row => {
      if (!row.trim().startsWith('|')) return false;
      const [task, owner] = row.slice(row.indexOf('|') + 1).split('|').map(s => s.trim());
      if (!task?.replace(/执行(?:与跟踪)?$/, '').endsWith(action) || !owner || /^(?:待定|未定|待确认|[—-]+)$/.test(owner)) return false;
      if (/^待[^，。]{1,16}后执行$/.test(owner)) {
        if (strict) throw Error('文件事实核对未通过：执行条件不能代替责任人，未指定请写待确认');
        conditionAsOwner = true;
        return false;
      }
      const role = owner.replace(/执行$/, '') || owner;
      const readerOnly = role.length >= 2 && (reader?.endsWith(role) || reader?.startsWith(role));
      if (!assigned(role) && strict && readerOnly && !task.includes('建议'))
        throw Error('文件事实核对未通过：读者身份不能代替' + action + '授权，请将未指定的执行人留待确认');
      return !assigned(role);
    })) warnings.push('请核对' + action + '执行人的授权，前置条件不能代替授权');
    else if (conditionAsOwner) warnings.push('请核对' + action + '责任人栏，执行条件不能代替责任人');
    if (missing.length || !key.includes(normalizeQuote(condition[2]))) warnings.push('请核对前置条件是否完整：' + condition[0].slice(0, 80));
  }
  return warnings.slice(0, 3);
}
