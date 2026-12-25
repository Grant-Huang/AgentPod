/**
 * 小模型写作流程的入口：计划、分步模型和取材。只在 `GatewaySettings.writingFlow === 'small'` 时使用，默认关闭。
 *
 * 与原文写作流程分开存放，用来在对照实验里比较。原流程的计划、取材和写作器都不改，这里在它们的结果上调整：
 * - 计划：编号提问逐条作为必答题；没写字数的业务数据报告按 3000 字；“交付为 HTML”也认作 HTML；
 * - 模型：写作各步都用 Native 模型位，两道审核和核对用强推理位，避免自己审自己；
 * - 取材：业务系统数据写成紧凑表格，合计、比率和判断由代码算好（见 dataMaterials.ts、compactTable.ts）。
 */
import type { GatewaySettings, ModelEndpointConfig } from '../../../src/shared/types.ts';
import type { Stages } from './chapterWriter.ts';
import { MATERIAL_CAPS } from '../documentPlan.ts';
import { continues, withoutContinue } from '../heldMaterials.ts';
import { gatherMaterials, NoMaterialsError, type MaterialContext, type Materials } from '../materials.ts';
import { matchSourceWriting, stagesFromDag } from '../sourceDag.ts';
import { gatherWorld } from './dataMaterials.ts';

/** 紧凑表格放宽篇幅后，业务系统素材的总上限；预算按它算 */
const WORLD_CHARS = 90_000;
/** 没写字数时，业务数据报告的篇幅：小模型写得越长，重复和错误越多 */
const BRIEF_WORDS = 3000;

type MatchInput = Parameters<typeof matchSourceWriting>[0];
type Matched = NonNullable<ReturnType<typeof matchSourceWriting>>;

/** 分行编号的提问（“1. ……？”），每条都要有一章回答 */
export function numberedQuestions(prompt: string): string[] {
  const asked = [...prompt.matchAll(/^\s*\d{1,2}[.、)）]\s*(.{4,120}?)[？?]\s*$/gm)].map((m) => m[1].trim());
  return asked.length >= 2 && asked.length <= 8 ? asked : [];
}

/** 参数与 matchSourceWriting 相同，返回按小模型调整过的计划 */
export function matchSmallWriting(p: MatchInput): Matched | undefined {
  const prompt = p.prompt.replace(/交付\s*[为成]\s*(?=HTML?|Markdown|PPTX?|Word|DOCX)/gi, '交付 ');
  const found = matchSourceWriting({ ...p, prompt });
  if (!found) return;
  const { plan } = found;
  const world = plan.gather?.includes('world');
  const brief = !plan.asked && !plan.deep && plan.structure === 'report' && plan.gather?.some((k) => k === 'world' || k === 'sql');
  const words = brief ? Math.min(plan.words, BRIEF_WORDS) : plan.words;
  const minChapters = brief ? Math.max(2, Math.ceil(words / plan.chapterWords)) : plan.minChapters;
  const topics = numberedQuestions(prompt);
  return {
    ...found,
    plan: {
      ...plan, words, minChapters,
      ...(topics.length ? { topics } : {}),
      // 每个问题一章，外加开头的结论和结尾的行动
      maxChapters: Math.max(brief ? minChapters + 2 : plan.maxChapters, topics.length ? topics.length + 2 : 0),
      audit: plan.audit + (world ? WORLD_CHARS - MATERIAL_CAPS.world.chars : 0),
    },
  };
}

/** 按设置选择写作流程；预算、超时和执行都从这里取计划，避免三处不一致 */
export const matchWriting = (settings: Pick<GatewaySettings, 'writingFlow'>, p: MatchInput) =>
  settings.writingFlow === 'small' ? matchSmallWriting(p) : matchSourceWriting(p);

/** 讲述主线用高思考；大纲、分章用低思考（实测大纲用高思考会写满额度仍没有结果）；审核仍用流程里配置的模型位 */
export function smallStages(dag: Matched['dag'], settings: GatewaySettings, base: ModelEndpointConfig): Stages {
  const stages = stagesFromDag(dag, settings, base);
  const write = <T extends Stages['outline']>(stage: T, thinking: ModelEndpointConfig['thinking']): T =>
    ({ ...stage, tier: 'lightweight', endpoint: { ...base, thinking } });
  return {
    ...stages,
    storyline: stages.storyline && write(stages.storyline, 'high'),
    outline: write(stages.outline, 'low'),
    sections: write(stages.sections, 'low'),
  };
}

/** 上次向用户说明过的取材问题：用户同意按现有数据继续后不再重问。只放内存，服务重启后会再问一次 */
const asked = new Map<string, string[]>();
const MAX_ASKED = 8;

/** 业务系统用小模型流程自己的取材，其余来源沿用原流程；清单顺序仍为网页、工作簿、业务系统、知识库 */
export async function gatherSmallMaterials(c: MaterialContext): Promise<Materials> {
  if (c.isolated || !c.kinds.includes('world')) return gatherMaterials(c);
  const prompt = withoutContinue(c.prompt.split('\n换主线：')[0]);
  const others = c.kinds.filter((k) => k !== 'world');
  const [world, rest] = await Promise.all([
    gatherWorld({ ...c, prompt }),
    others.length ? gatherMaterials({ ...c, kinds: others }).catch((e: unknown) => {
      // 其他来源没有材料时，仍可以只依据业务系统数据写
      if (e instanceof NoMaterialsError) return e;
      throw e;
    }) : undefined,
  ]);
  const missing = rest instanceof NoMaterialsError ? rest : undefined;
  const other = rest instanceof NoMaterialsError ? undefined : rest;
  const docs = [...(other?.docs ?? []), ...world.docs];
  const order = (d: Materials['docs'][number]) => ['web', 'sql', 'world', 'knowledge'].indexOf(d.web ? 'web' : d.data!.kind);
  docs.sort((a, b) => order(a) - order(b));
  const held = [...(other?.held ?? []), ...(missing?.missing ?? []), ...(world.held ?? [])];
  if (!docs.length && !c.docs.length)
    throw new NoMaterialsError('业务系统取材失败，没有材料可写，已停止，避免凭空编写。原因：' + (world.problems[0] ?? '没有取到内容') +
      (missing ? '；' + missing.message : ''), held);
  const notes = [
    ...(other?.notes ?? []),
    ...(missing ? [missing.message] : []),
    ...(world.docs.length ? world.problems : ['业务系统取材失败，本文没有用到这个来源：' + (world.problems[0] ?? '没有取到内容')]),
  ];
  const key = JSON.stringify([prompt, c.docs.map((d) => d.docId), c.kinds]);
  const accepted = continues(c.prompt) ? asked.get(key) ?? [] : [];
  asked.delete(key);
  if (held.length) {
    asked.set(key, held);
    if (asked.size > MAX_ASKED) asked.delete(asked.keys().next().value!);
  }
  const waiting = held.some((x) => !accepted.includes(x));
  return {
    docs, kinds: [...c.kinds], reads: world.reads ?? [],
    // 与 materials.ts 的 scopeOf 写法一致，沿用前由 stillValid 核对
    scope: JSON.stringify([c.workbookId ?? '', [...c.disabledTables].sort()]),
    notes: waiting ? notes : [...held, ...notes],
    ...(waiting ? { held } : {}),
  };
}
