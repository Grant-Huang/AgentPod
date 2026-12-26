/**
 * 由模型提出预设主题之外的分析，再由服务端逐条试读（docs/OPERATIONS_DESKTOP_DESIGN.md 4.0.3）。
 *
 * 模型只看到来源的能力说明，看不到业务数据；它给出的只是候选。能不能展示由代码决定：
 * 只读、单一来源、不带模型自填的编号或日期（填了就整条不列，不能去掉条件却保留名称）、不允许空区块，并通过与生成、固化相同的 reviewDesktopScope。
 * 规格留在服务端，前端只拿到编号，点开时按编号取出并重新试读。
 */
import { createHash } from 'node:crypto';
import type { DesktopDesignSpec, SpecReadiness } from '../src/shared/desktopSpec.ts';
import { matchDesktopTopics, type DesktopProposal, type DesktopProposals } from '../src/shared/desktopSuggestions.ts';
import type { DesktopWorldOperation, DesktopWorldOption } from '../src/shared/desktopTypes.ts';
import { reviewDesktopScope } from './desktopDataCheck.ts';
import { SuggestionInputError, type Normalize } from './desktopSuggestions.ts';
import type { WorldRegistry } from './world/registry.ts';

const MAX_PROPOSALS = 6;
/** 同时试读的条数，与预设主题的核验一致，避免压到来源 */
const PARALLEL = 3;
/** 写进规格，随桌面一起保留：试读通过不等于口径正确 */
const NOTICE = '这项分析由 AI 根据接口说明提出，试读只证明读得到、算得出，指标口径请使用者核对';

export const PROPOSAL_INSTRUCTION = `你是制造运营分析顾问。下面是已接入来源的能力卡片（只有接口说明，没有业务数据）。请提出最多 ${MAX_PROPOSALS} 项值得做成工作桌面的分析。

要求：
- 不要重复「已有分析」里的问题，换个说法也算重复。没有值得补充的就返回空数组，不要凑数。
- label 写成使用者会问的问题，20 字以内；goal 写谁用它做什么决定，40 字以内。你没有看到数据，不要写任何结论、数值或趋势判断；名称、目标和区块名里也不要写日期、时间范围、产线或编号，读取时不会按它们限定。
- 每项只用一个来源（同一个 worldId），只用 kind 为 query 或 observe 的操作。worldId 与 operationId 逐字照抄卡片。
- arguments 只能填卡片里有 enum 的参数或布尔参数。不要填编号、日期、时间窗口、数量或阈值；操作有这类必填参数时不要选它。填了的整项作废。
- blocks 每项 2～5 个：id（字母开头的英文标识）、label、worldId、operationId、type（list/number/string/boolean）、path。query 的 path 以 data. 开头，observe 以 objects 开头，字段只用卡片“字段”里列出的名字，不要猜；形如 items.qty 的字段表示 items 是数组，path 写 data.items，columns 的 key 写 qty。
- list 要给 columns（key 是相对每行的字段，label 是中文列名）或 derived。需要计数、合计、比率时用 derived，此时 type 必须是 list、path 指向数组：{ agg: count|sum|avg|min|max|ratio, field, denominator }，单位由系统按卡片填写。
- 适合画图时加 chart：{ kind:"pareto", label:类别字段, value:求和字段 } 找主因；{ kind:"trend", label:时间字段, series:[{key,label}] } 看变化，横轴必须是时间；{ kind:"timeline", label, state, start, end } 看状态时段。拿不准就不画图。
- 按“先看异常，再看原因，最后是明细”排列区块。

只返回 JSON 对象：
{ "proposals": [{ "label": "...", "goal": "...", "bindings": [{ "worldId": "...", "operationId": "...", "reason": "...", "arguments": {} }], "blocks": [{ "id": "...", "label": "...", "worldId": "...", "operationId": "...", "type": "list", "path": "data.items", "columns": [{ "key": "...", "label": "..." }] }] }] }`;

/** 模型可以填的参数：取值范围由卡片写死的。编号、日期、阈值没有依据，不让模型填 */
const fillable = (p: NonNullable<DesktopWorldOperation['parameters']>[number]) => Boolean(p.enum?.length) || p.type === 'boolean';

/** 只把能用的操作给模型：写入、订阅、未接入、被关闭的不出现；必填参数模型不能填、上游也给不出的，提了也过不了试读 */
export function readableWorlds(worlds: DesktopWorldOption[]): DesktopWorldOption[] {
  return worlds.filter((w) => !w.unavailable)
    .map((w) => ({ ...w, operations: w.operations.filter((o) => o.status === 'enabled' && !o.disabledByPolicy
      && (o.kind === 'query' || (o.kind === 'observe' && o.mode === 'list'))
      && (o.parameters ?? []).every((p) => !p.required || fillable(p) || p.fromOperation)) }))
    .filter((w) => w.operations.length > 0);
}

/** 卡片压成紧凑文本：真实来源有几十个操作，完整 JSON 放不进默认 32K 窗口。meaningChars 限制字段说明长度 */
function compactCards(worlds: DesktopWorldOption[], meaningChars: number): string {
  return readableWorlds(worlds).map((w) => [
    `### worldId=${w.worldId}（${w.label}）`,
    ...w.operations.map((o) => {
      const params = (o.parameters ?? []).filter((p) => fillable(p) || p.required)
        .map((p) => `${p.name}${p.required ? '（必填）' : ''}${p.enum?.length ? `=${p.enum.join('|')}` : p.fromOperation ? `（由 ${p.fromOperation} 的 ${p.fromField} 自动带入）` : '=true|false'}`);
      const fields = (o.fields ?? []).map((f) => `${f.name}:${f.type}${f.unit ? `(${f.unit})` : ''}${f.meaning && meaningChars ? ` ${f.meaning.slice(0, meaningChars)}` : ''}`);
      return `- ${o.id}｜${o.label}｜${o.kind}${params.length ? `\n  参数：${params.join('；')}` : ''}\n  字段：${fields.join('；') || '（卡片未列出）'}`;
    }),
  ].join('\n')).join('\n\n');
}

/**
 * 由详到略的几份提示词，调用方取窗口放得下的第一份。
 * full 是不截断字段的同一批来源：明细字段常排在第 12 个之后，看不到就只能猜
 */
export function proposalPrompts(worlds: DesktopWorldOption[], full: DesktopWorldOption[] = worlds): string[] {
  const { matches, missing } = matchDesktopTopics(worlds);
  const known = [...new Set([...matches.map((m) => m.topic.label), ...missing.map((m) => m.label)])];
  return ([[full, 60], [full, 24], [full, 0], [worlds, 24], [worlds, 0]] as const).map(([cards, chars]) => `## 已有分析\n${known.map((l) => `- ${l}`).join('\n') || '（无）'}\n\n## 能力卡片（每个操作：编号｜名称｜kind，字段名是相对回包业务数据的路径）\n${compactCards(cards, chars)}`);
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** 比较名称时忽略标点和空格 */
const sameKey = (label: string) => label.replace(/[\s\p{P}]/gu, '').toLowerCase();

type Block = DesktopDesignSpec['blocks'][number];
type Item = Record<string, unknown>;
type OperationOf = (id: string) => DesktopWorldOperation | undefined;

/** 翻页参数不是业务条件：模型填了就忽略，不因此拒绝整条 */
const PAGING = new Set(['cursor', 'offset', 'limit']);
const isEmpty = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && !v.trim())
  || (typeof v === 'object' && Object.keys(v).length === 0);
const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** 模型实际填写的条件；空值等于没填 */
const argsOf = (item: Item): Array<[string, unknown]> => (isPlainObject(item.arguments)
  ? Object.entries(item.arguments).filter(([k, v]) => !isEmpty(v) && !PAGING.has(k)) : []);
/**
 * 模型常顺手写的说明和展示字段，不带入规格也不显示，忽略即可；值是对象时仍可能藏着条件，不忽略。
 * sort、top、groupBy 这类会改变结果含义的不要加进来。
 */
const NOTES = ['title', 'name', 'description', 'note', 'notes', 'reason', 'unit', 'kind', 'mode', 'format', 'objectType', 'source', 'category', 'priority',
  'summary', 'purpose', 'rationale', 'why', 'question', 'audience', 'tags', 'domain', 'decision', 'worldLabel', 'operationLabel', 'meaning', 'alias',
  'width', 'height', 'size', 'layout', 'align', 'color', 'icon', 'display', 'visible', 'required', 'optional', 'round', 'type'];
/**
 * 条件只认 arguments。各层只允许已知字段，其余一律当作不会生效的条件：
 * 模型写条件的键名（query、time_range、大小写不同的 Params……）列不完，不能靠黑名单。
 * window、grain、alert 等另由 trustedBlock 去掉。
 */
const KNOWN = {
  proposal: ['id', 'label', 'goal', 'worldId', 'operationId', 'bindings', 'blocks', 'sections', 'metrics', 'assumptions', 'dataGaps', 'questions', 'scopeNotes', 'decisions', 'pendingChoices'],
  item: ['id', 'label', 'worldId', 'operationId', 'reason', 'arguments', 'type', 'path', 'columns', 'derived', 'chart', 'allowEmpty'],
  derived: ['agg', 'field', 'denominator', 'unit', 'window', 'grain', 'label'],
  chart: ['kind', 'label', 'state', 'start', 'end', 'order', 'value', 'series', 'process', 'wait', 'move', 'wip', 'count', 'takt', 'alert', 'unit'],
  // 单位只取卡片的，写了也不采用；真实接口有名为 unit 的参数，不能因此误拒
  column: ['key', 'label', 'type', 'unit'],
};
const isScalar = (v: unknown) => typeof v !== 'object' || (Array.isArray(v) && v.every((x) => typeof x !== 'object'));
/** 不认识且有内容的字段。params 是所用接口的参数名：与说明字段重名时仍算条件 */
function unknownKeys(value: unknown, known: string[], params: ReadonlySet<string> = new Set()): string[] {
  return isPlainObject(value) ? Object.keys(value).filter((k) => !isEmpty(value[k]) && !known.includes(k) && !PAGING.has(k) && !(NOTES.includes(k) && isScalar(value[k]) && !params.has(k))) : [];
}

/**
 * 模型写的条件是不是都会真的用于读取。不会生效的不能悄悄去掉：名称、目标是按这些条件写的，
 * 去掉后读的是来源的默认范围，却仍显示“LINE-9 最近 24 小时”。返回不列出的原因。
 * 拿不准的一律拒绝：条件的写法不认识、对不上已确认的接口，都不能跳过检查。
 */
function unusableArguments(raw: Item, spec: DesktopDesignSpec, operationOf: OperationOf): string | undefined {
  const items = (v: unknown) => list(v).filter((x): x is Item => !!x && typeof x === 'object');
  const noBasis = (names: string[]) => `用到了没有依据的条件（${names.slice(0, 4).join('、')}），需要由使用者提供`;
  const allowedOf = (id: string) => new Set((operationOf(id)?.parameters ?? []).filter(fillable).map((p) => p.name));
  // 先查真正会发给来源的参数，不依赖下面对原始写法的识别
  for (const b of spec.bindings) {
    const allowed = allowedOf(b.operationId);
    const guessed = Object.keys(b.arguments ?? {}).filter((k) => !allowed.has(k));
    if (guessed.length) return noBasis(guessed);
  }
  const misplaced = (names: string[]) => `写了不认识的字段（${names.slice(0, 4).join('、')}），无法确认是不是读取条件`;
  const outer = unknownKeys(raw, KNOWN.proposal);
  if (outer.length) return misplaced(outer);
  for (const item of [...items(raw.bindings), ...items(raw.blocks)]) {
    // 写成文字的空对象等于没填
    const blank = typeof item.arguments === 'string' && /^\s*(?:\{\s*\}|\[\s*\]|null)\s*$/.test(item.arguments);
    if (!blank && !isEmpty(item.arguments) && !isPlainObject(item.arguments)) return '读取条件的格式不正确，无法生效';
    // 与规整绑定时一致：去掉首尾空格，允许省略域前缀
    const id = String(item.operationId ?? '').trim();
    const binding = id ? spec.bindings.find((b) => b.operationId === id) ?? spec.bindings.find((b) => b.operationId.endsWith(`.${id}`)) : undefined;
    const params = new Set(((binding ? operationOf(binding.operationId)?.parameters : undefined) ?? []).map((p) => p.name));
    const stray = [
      ...unknownKeys(item, KNOWN.item, params), ...unknownKeys(item.derived, KNOWN.derived, params), ...unknownKeys(item.chart, KNOWN.chart, params),
      ...[...list(item.columns), ...list(isPlainObject(item.chart) ? item.chart.series : undefined)].flatMap((c) => unknownKeys(c, KNOWN.column, params)),
    ];
    if (stray.length) return misplaced(stray);
    const written = argsOf(item);
    if (!written.length) continue;
    // 接口不存在，或超出数量上限被截掉
    if (!binding) return `条件（${written.slice(0, 4).map(([k]) => k).join('、')}）对应的接口不在读取范围内，无法生效`;
    const allowed = allowedOf(binding.operationId);
    const guessed = written.filter(([k]) => !allowed.has(k)).map(([k]) => k);
    if (guessed.length) return noBasis(guessed);
    // 同一接口只读一次：后写的条件、只写在区块上的条件都不会生效
    if (written.some(([k, v]) => JSON.stringify(binding.arguments?.[k]) !== JSON.stringify(v))) return '同一个接口用了不同的条件，无法同时生效';
  }
  return undefined;
}

// 时间范围和百分比的常见说法。读取没有按时间限定，模型也没看过数据，写出来只会误导。
// 只是辅助：词表认不全，产线、编号更认不出，由确认卡上的读取条件兜底
const UNFOUNDED = new RegExp([
  String.raw`\d+(?:\.\d+)?\s*%`,
  String.raw`\d{4}-\d{1,2}-\d{1,2}`,
  // “3 月龄”是库龄口径；“1 班与 2 班”是班次名称，只有“最近 2 班”才是范围
  String.raw`\d+\s*(?:h(?![a-z])|个?\s*(?:分钟|小时|天|日|周|星期|月(?!龄)|季度|年))`,
  String.raw`(?:过去|近|前)\s*[一二两三四五六七八九十半几\d]+\s*个?\s*(?:分钟|小时|天|日|周|星期|月|季度|年)`,
  // “目前三班”“当前三班”“附近三班”说的是班次，不是范围；“目前三天”仍算
  String.raw`(?:过去|(?<!附)近|(?<![目当])前)\s*[一二两三四五六七八九十半几\d]+\s*个?\s*班`,
  '今[天日年]|昨[天日]|前天|明天|去年|当[日月年]|[本当]班(?!组)|上一班',
  // “本周期”“线下周转”“上下周转”“以上月份”不是范围；“本周转运量”“以上月报废为基准”仍算
  '(?!(?<=[线上])下周转|(?<=以)[上下]月份)[本这上下]个?(?:周(?!期)|星期|月|季度)',
].join('|'), 'i');
/** 全角数字、字母、百分号先转成半角再查 */
const unfoundedIn = (t: string) => t.normalize('NFKC').match(UNFOUNDED)?.[0];

/** 相对每一行的字段在卡片里的声明 */
function fieldOf(block: Block, key: string, operation: DesktopWorldOperation | undefined) {
  const root = block.path.replace(/^(?:data|objects)(?:\.|$)/, '');
  return operation?.fields?.find((f) => f.name === (root ? `${root}.${key}` : key));
}

/** 列标题、折线名里的范围说法，只有卡片的字段含义里也这么写（如“本月累计”）才算有依据；比对时不计空格，数字要对得上整个数（“24 小时”不能给“4 小时”作依据） */
function unfoundedHeading(block: Block, operation: DesktopWorldOperation | undefined): string | undefined {
  const compact = (t: string) => t.normalize('NFKC').replace(/\s/g, '');
  return [...(block.columns ?? []), ...(block.chart?.series ?? [])].map(({ key, label }) => {
    const hit = label && unfoundedIn(label);
    if (!hit) return undefined;
    const words = compact(hit).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\d.])${words}`, 'i').test(compact(fieldOf(block, key, operation)?.meaning ?? '')) ? undefined : hit;
  }).find(Boolean);
}

/** 单位只取卡片字段声明的；涉及的字段单位不一致或没有声明时不写 */
function declaredUnit(units: Array<string | undefined>): string | undefined {
  return units[0] && units.every((u) => u === units[0]) ? units[0] : undefined;
}

/**
 * 去掉模型替用户写的口径：时间范围和粒度会由宿主当作口径说明显示，异常状态要由用户确认，“允许为空”也只能由用户同意；单位改按卡片填写。
 */
function trustedBlock({ allowEmpty: _allowEmpty, derived, chart, ...block }: Block, operation: DesktopWorldOperation | undefined): Block {
  const unitOf = (keys: Array<string | undefined>, extra: Array<string | undefined> = []) => {
    const unit = declaredUnit([...keys.map((k) => k && fieldOf(block as Block, k, operation)?.unit), ...extra]);
    return unit ? { unit } : {};
  };
  // 价值流图的加工、等待、搬运和节拍共用一个单位，用到的都要一致；节拍写的是从回包根开始的路径
  const flowUnits = () => unitOf([chart!.process, chart!.wait, ...(chart!.move ? [chart!.move] : [])],
    chart!.takt ? [operation?.fields?.find((f) => `data.${f.name}` === chart!.takt)?.unit] : []);
  const { unit: _u, window: _w, grain: _g, ...calc } = derived ?? {};
  const { unit: _cu, alert: _alert, ...draw } = chart ?? {};
  return {
    ...block,
    // 计数和比率的单位不是字段的单位，不写
    ...(derived ? { derived: { ...calc, ...(derived.agg === 'count' || derived.agg === 'ratio' ? {} : unitOf([derived.field])) } as Block['derived'] } : {}),
    ...(chart ? { chart: { ...draw, ...(chart.kind === 'vsm' ? flowUnits() : unitOf(chart.kind === 'trend' ? (chart.series ?? []).map((s) => s.key)
      : chart.kind === 'pareto' ? [chart.value] : [chart.start, chart.end])) } as Block['chart'] } : {}),
  };
}

/** 候选 → 规格。只取需要的几项，模型多写的字段（如疑点、决定、问题）一律不带入；不合规时返回原因。full 是不截断字段的同一批来源 */
function toSpec(raw: Record<string, unknown>, label: string, goal: string, worlds: DesktopWorldOption[], full: DesktopWorldOption[], normalize: Normalize): DesktopDesignSpec | string {
  // 汇总只能对明细行做，模型常把它的类型写成结果的 number；含义没有歧义，统一成 list，路径是不是数组仍由试读核验
  const blocks = list(raw.blocks).map((b) => (b && typeof b === 'object' && (b as { derived?: unknown }).derived ? { ...b, type: 'list' } : b));
  let spec: DesktopDesignSpec;
  try {
    // 空字符串等于没填，不发给来源。reason 会原样显示在确认卡的“试读成功”下面，模型写的范围和数值没有依据，不采用
    const bindings = list(raw.bindings).map((b) => (b && typeof b === 'object' ? { ...b, reason: '', arguments: Object.fromEntries(argsOf(b as Item)) } : b));
    spec = normalize({ goal, sections: blocks.map((b) => (b as { label?: unknown } | null)?.label), metrics: [], bindings, blocks, assumptions: [] }, worlds);
  } catch {
    return '接口参数格式不正确';
  }
  if (new Set(spec.bindings.map((b) => b.worldId)).size > 1) return '需要拼接多个来源，口径无法核对';
  const operationOf = (id: string) => full.find((w) => w.worldId === spec.bindings[0]?.worldId)?.operations.find((o) => o.id === id);
  if (spec.bindings.some((b) => !['query', 'observe'].includes(operationOf(b.operationId)?.kind ?? ''))) return '用到了写入或订阅类接口';
  const unusable = unusableArguments(raw, spec, operationOf);
  if (unusable) return unusable;
  const unfounded = [label, goal, ...spec.blocks.map((b) => b.label)].map(unfoundedIn).find(Boolean)
    ?? spec.blocks.map((b) => unfoundedHeading(b, operationOf(b.operationId))).find(Boolean);
  if (unfounded) return `名称、目标或标题里写了没有依据的范围或数值（${unfounded}）`;
  return { ...spec, blocks: spec.blocks.map((b) => trustedBlock(b, operationOf(b.operationId))), assumptions: [NOTICE] };
}

interface Stored { key: string; view: DesktopProposals; specs: Map<string, DesktopDesignSpec> }
const store = new WeakMap<WorldRegistry, Stored>();
const running = new WeakMap<WorldRegistry, { key: string; value: Promise<DesktopProposals> }>();

/** 能力说明有任何变化（来源、开关、字段、参数）都算不同，旧提议不再展示。要传不截断字段的清单：单位取自完整字段 */
const keyOf = (worlds: DesktopWorldOption[]) => createHash('sha256').update(JSON.stringify(worlds)).digest('hex');

/** 已生成且来源没变的提议；不调用模型。full 是不截断字段的清单 */
export function storedProposals(reg: WorldRegistry, full: DesktopWorldOption[]): DesktopProposals | undefined {
  const hit = store.get(reg);
  return hit?.key === keyOf(full) ? hit.view : undefined;
}

/**
 * 生成并逐条试读。ask 负责调用模型并返回解析后的 JSON。
 * 同一来源状态下同时只跑一次，重复点击共用结果；失败时保留上一份。
 * full 是不截断字段的同一批来源，用来查字段单位、判断来源有没有变化。
 */
export function generateProposals(reg: WorldRegistry, worlds: DesktopWorldOption[], normalize: Normalize, ask: () => Promise<Record<string, unknown>>, full: DesktopWorldOption[] = worlds): Promise<DesktopProposals> {
  const key = keyOf(full);
  const active = running.get(reg);
  if (active?.key === key) return active.value;
  const value = (async () => {
    if (!readableWorlds(worlds).length) throw new SuggestionInputError('还没有可读取的来源，请先接入业务系统');
    const raw = list((await ask()).proposals).slice(0, MAX_PROPOSALS);
    const specs = new Map<string, DesktopDesignSpec>();
    const rejected: DesktopProposals['rejected'] = [];
    const { matches, missing } = matchDesktopTopics(worlds);
    const seen = new Set([...matches.map((m) => m.topic.label), ...missing.map((m) => m.label)].map(sameKey));
    const queue: Array<{ label: string; goal: string; spec: DesktopDesignSpec }> = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const o = item as Record<string, unknown>;
      const label = text(o.label, 30);
      const goal = text(o.goal, 80);
      if (!label || !goal || seen.has(sameKey(label))) continue;
      seen.add(sameKey(label));
      const spec = toSpec(o, label, goal, worlds, full, normalize);
      if (typeof spec === 'string') rejected.push({ label, reason: spec });
      else queue.push({ label, goal, spec });
    }
    const checked: Array<DesktopProposal | undefined> = new Array(queue.length);
    let next = 0;
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      for (let i = next++; i < queue.length; i = next++) {
        const { label, goal, spec } = queue[i];
        const readiness = await reviewDesktopScope(spec, worlds, reg);
        if (readiness.state !== 'ready') {
          rejected.push({ label, reason: readiness.blockers[0] ?? '没有通过试读' });
          continue;
        }
        const world = worlds.find((w) => w.worldId === spec.bindings[0].worldId)!;
        const id = `ai:${createHash('sha256').update(JSON.stringify([label, spec])).digest('hex').slice(0, 16)}`;
        specs.set(id, spec);
        checked[i] = { id, label, goal, worldId: world.worldId, worldLabel: world.label, ...(world.domainId ? { domain: world.domainId } : {}) };
      }
    }));
    const view: DesktopProposals = { generatedAt: new Date().toISOString(), items: checked.filter((p) => p !== undefined), rejected };
    store.set(reg, { key, view, specs });
    return view;
  })();
  running.set(reg, { key, value });
  const done = () => { if (running.get(reg)?.value === value) running.delete(reg); };
  value.then(done, done);
  return value;
}

export const isProposalId = (id: string) => id.startsWith('ai:');

/** 点开一条提议：用服务端存的规格重新试读，不再调用模型 */
export async function startProposal(reg: WorldRegistry, worlds: DesktopWorldOption[], id: string, signal?: AbortSignal, full: DesktopWorldOption[] = worlds): Promise<{ reply: string; spec: DesktopDesignSpec; readiness: SpecReadiness }> {
  const hit = store.get(reg);
  const spec = hit?.key === keyOf(full) ? hit.specs.get(id) : undefined;
  if (!spec) throw new SuggestionInputError('这条 AI 提议已失效（来源有变化或服务重启过），请在资产与能力里重新生成');
  const readiness = await reviewDesktopScope(spec, worlds, reg, signal);
  const reply = readiness.state === 'ready'
    ? `已用当前来源的数据试读通过：${spec.blocks.map((b) => b.label).join('、')}。这是 AI 提议的分析，请先核对指标口径是否符合你们的规则，再决定是否生成；也可以告诉我要增减什么。\n${(readiness.checks ?? []).map((c) => `读取条件（${spec.bindings.find((b) => b.worldId === c.worldId && b.operationId === c.operationId)?.label ?? c.operationId}）：${c.conditions}`).join('\n')}`
    : `这次没有通过试读：${readiness.blockers.slice(0, 3).join('；')}。可以稍后再试，或告诉我想怎么改。`;
  return { reply, spec: structuredClone(spec), readiness };
}
