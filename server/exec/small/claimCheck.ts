/**
 * 小模型版：成稿的最终核对，全部由代码完成，不经任何模型。
 * 1 张冠李戴：句子里跟在某个对象后面的数字，必须出现在素材中含有该对象的行里；
 * 2 只有利用率一类数据时，把利用率最低的说成瓶颈；
 * 3 把无数据写成 0%；
 * 4 只有利用率一类数据、且没有接近满负荷的对象时，正文、标题或图示仍指定一个瓶颈。
 * 2 和 4 只在素材里没有积压、产能、需求这类数据时检查：有这些数据时瓶颈可以另有所指，由审核模型对照数据判断。
 * 只查能确定的情形；查不到不代表没有错。
 */
const ENTITY = /(?<![A-Za-z0-9-])[A-Z0-9]*[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+(?![A-Za-z0-9-])/g;
const NUMBER = /(?<![\d.A-Za-z/-])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(%|％|件|分钟|小时|次)/g;
export interface ClaimIssue { text: string; why: string }

/** 每个对象在素材里关联到的数字；general 是不属于任何对象的数字（总数、按日汇总、窗口长度等） */
function index(source: string) {
  const numbers = new Map<string, Set<number>>();
  const general = new Set<number>();
  let shared: number[] = [];
  // 整张表都属于同一个对象时（例如 7 张工单都在同一台检验设备上），表里的数字对它都成立
  let owners: string[] = [];
  const nums = (l: string) => (l.replace(ENTITY, ' ').match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  const give = (id: string, list: number[]) => { const set = numbers.get(id) ?? new Set<number>(); list.forEach((n) => set.add(n)); numbers.set(id, set); };
  for (const l of source.split('\n')) {
    if (/^(?:来源|参数|时间|公开范围|限制|字段说明)：/.test(l)) continue;
    // 按类型分组的合计（equipment_type=lathe：…）属于那一组，不当作总数
    if (/^[\w.]+=[A-Za-z_]\w*：\d+ 行/.test(l)) continue;
    if (l.startsWith('【')) { shared = []; owners = []; }
    if (l.startsWith('各行都相同')) { shared = nums(l); owners = l.match(ENTITY) ?? []; shared.forEach((n) => general.add(n)); continue; }
    owners.forEach((id) => give(id, nums(l)));
    const ids = [...l.matchAll(ENTITY)];
    const row = l.includes(' | ');
    if (!ids.length || l.startsWith('合计行') || (!row && /=/.test(l) && !/^[\w.]+=[A-Z0-9-]+：/.test(l) && !/^线索/.test(l))) { nums(l).forEach((n) => general.add(n)); continue; }
    const several = new Set(ids.map((m) => m[0])).size > 1;
    ids.forEach((m, k) => give(m[0], [...nums(several && !row ? l.slice(m.index + m[0].length, ids[k + 1]?.index ?? l.length) : l), ...shared]));
  }
  return { numbers, general };
}
const near = (n: number, digits: number, set: Set<number>) =>
  [...set].some((k) => [1, 100, 1 / 60].some((s) => (k * s).toFixed(digits) === n.toFixed(digits)));

export function checkClaims(paragraphs: string[], source: string): ClaimIssue[] {
  const { numbers: known, general } = index(source);
  const out: ClaimIssue[] = [];
  const seen = new Set<string>();
  const push = (text: string, why: string) => { if (!seen.has(text + why)) { seen.add(text + why); out.push({ text: text.trim().slice(0, 160), why }); } };
  // 利用率线索里最高的和最低的对象。素材另有积压、产能、需求这类数据时，利用率说了不算，这两项不查
  const lines = source.split('\n');
  const richer = lines.some((l) => /^(?:列|各行都相同)：/.test(l) && /queue|wip|backlog|capacity|demand|starv|blocked_(?:minutes|quantity)/i.test(l));
  const verdicts = richer ? [] : lines.filter((l) => l.startsWith('线索（') && l.includes('接近满负荷）：'));
  const best = new Set(verdicts.filter((l) => l.includes('：最接近满负荷的是')).flatMap((l) => l.split('；')[0].match(ENTITY) ?? []));
  // 只追究利用率最低的对象；居中的（例如 VMC-01 所在的工作中心）不算说错
  const ruled = new Set(verdicts.flatMap((l) => l.split('；').slice(1).join('；').match(ENTITY) ?? []));
  const undecided = !best.size && verdicts.some((l) => l.includes('认定不了瓶颈'));
  const sentences = paragraphs.flatMap((p) => p.split(/(?<=[。！？\n])/));
  for (const s of sentences) {
    const plain = s.replace(/\[(?:资料)?\d+\]/g, '').replace(/\*\*/g, '');
    for (const clause of plain.split(/[；。！？\n]/)) {
      const ids = [...clause.matchAll(ENTITY)].filter((m) => known.has(m[0]));
      const table = clause.trim().startsWith('|');
      ids.forEach((m, k) => {
        const next = ids[k + 1]?.index ?? clause.length;
        // 连写的几个对象（A、B、C 共 3 次）数字属于整体，不逐个核
        const joined = (a: number, b: number) => /^\s*(?:、|和|与|及|至|到|[（(/])\s*$/.test(clause.slice(a, b));
        if (!table && ((ids[k + 1] && joined(m.index + m[0].length, next)) || (k && joined(ids[k - 1].index + ids[k - 1][0].length, m.index)))) return;
        let part = clause.slice(m.index + m[0].length, table && ids.length === 1 ? clause.length : next);
        // 说到别的范围就停：差值、合计、其余、阈值、整体
        part = part.split(/其余|其他|合计|共计|整体|相差|高于|低于|超过|阈值|推算|减去|相比|全部|平均/)[0];
        for (const n of part.matchAll(NUMBER)) {
          const raw = n[1].replace(/,/g, '');
          const digits = raw.split('.')[1]?.length ?? 0;
          const set = known.get(m[0])!;
          const v = Number(raw);
          if (near(v, digits, set) || near(v, digits, general)) continue;
          // 由该对象自己的两个数相减得到的余量、差额（21610−21590=20），不是张冠李戴
          const own = [...set].slice(0, 60);
          if (/差|余量|未运行|空闲|[−-]\s*\d/.test(clause) && own.some((x) => own.some((y) => x > y && y > 0 && x !== v && y !== v && near(v, digits, new Set([x - y]))))) continue;
          // “剩下 3 张（19.9、15.4、2.9 小时）”：括号里的一串数说的是括号前那几个对象
          const at = m.index + m[0].length + n.index;
          const open = clause.lastIndexOf('（', at);
          if (open > m.index + m[0].length && !clause.slice(open, at).includes('）') && /\d+\s*(?:张|台|个|件|项)\s*$/.test(clause.slice(m.index + m[0].length, open))) continue;
          // 数字后面紧跟括号注明了它属于谁：“最短 2.9 小时（ARRIVAL-268）”
          const tag = /^\s*[（(]\s*([A-Z0-9-]+)/.exec(clause.slice(m.index + m[0].length + n.index + n[0].length))?.[1];
          if (tag && known.has(tag) && near(v, digits, known.get(tag)!)) continue;
          // 只报数字明确属于别的对象的情形；素材里根本没有的数字由另一道检查负责
          const real = [...known].filter(([, x]) => near(v, digits, x)).map(([id]) => id);
          if (real.length) push(clause, n[0].trim() + ' 是 ' + real.slice(0, 3).join('、') + ' 的数，不是 ' + m[0] + ' 的');
        }
        if (/^[^，；]{0,12}(?:可用率|利用率)[^，；]{0,4}(?<![\d.])0(?:\.0+)?\s*%/.test(part) && !set0(known.get(m[0])!)) push(clause, m[0] + ' 没有可用率数据，不能写成 0%');
      });
      // 逐个分句看：“认定不了瓶颈，但最像瓶颈的是 X”前半句对、后半句错
      if (undecided) for (const part of clause.split(/[，,：:]/)) {
        if (/(?:最像|最可能|就是|首要|真正)[^不未没无]{0,8}瓶颈|瓶颈(?:就?是(?!否)|为(?!什么|何|空)|在于|藏在|落在|位于|出在|候选[是为])/.test(part) && !/不|未|没|无法|难以|尚|待|能否|是否|哪/.test(part))
          push(clause, '数据认定不了瓶颈，不能指定一个');
      }
      if (best.size && /瓶颈/.test(clause)) {
        for (const m of ids) {
          if (best.has(m[0]) || !ruled.has(m[0])) continue;
          const after = clause.slice(m.index);
          const before = clause.slice(0, m.index);
          const claims = /^[^，]{0,40}(?:最像|就是|是|为|列为|列|算|记作)[^，不非]{0,8}瓶颈/.test(after) || /瓶颈[^，]{0,6}(?:是|为|在|落在)[^，]{0,6}$/.test(before);
          if (claims && !/不是|不构成|不能|不算|并非|未必|排除|有余量|非瓶颈/.test(after.slice(0, after.indexOf('瓶颈') + 8)))
            push(clause, m[0] + ' 的利用率最低，数据里也没有积压或产能方面的依据，不能说成瓶颈；利用率最高的是 ' + [...best].slice(0, 2).join('、'));
        }
      }
    }
  }
  return out;
}
const set0 = (s: Set<number>) => s.has(0) && s.size < 2;

/** 读者看不懂的内部写法：英文字段名、“字段=值”、取材过程用语。提问里本来就有的不算 */
export function internalTerms(paragraphs: string[], prompt: string): string[] {
  const text = paragraphs.join('\n').replace(/https?:\/\/\S+/g, '');
  const hits = text.match(/(?<![\w./-])[a-z]+(?:[_.][a-z]+)+(?:=[^\s，。；、）)]+)?|(?<![\w./-])[a-z]{3,}=[^\s，。；、）)]+/g) ?? [];
  return [...new Set(hits)].filter((x) => !prompt.includes(x));
}
