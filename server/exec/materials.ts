/**
 * 取材总入口：按提问需要的来源（网页、工作簿、业务系统、知识库）分别取材，合成同一份素材清单。
 *
 * 取材与写作分离：这里只产出“素材”，写作器和两道审核只认素材，不关心来源。
 * 各来源互不影响，某一个失败时如实写进交付说明；一份材料都没有就停止，不凭空写。
 */
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { FOLLOW_UP_MARK } from '../../src/shared/followUpMerge.ts';
import { MATERIAL_LABEL, wantedSources, type MaterialKind } from './documentPlan.ts';
import { gatherKnowledge, gatherSql, gatherWorld, knowledgeMaterial, type DataContext, type SourceResult } from './dataMaterials.ts';
import { wantsFresh, worldStillValid, WORLD_REUSE_MS, type WorldQueryRecord } from './queryReuse.ts';
import { continues, withoutContinue } from './heldMaterials.ts';
import { requestedStoryline } from './storyline.ts';
import { gatherWebMaterials, sourcesOf } from './webMaterials.ts';

/** 追问重做时，超过这个时间的网页素材重新搜索 */
const WEB_REUSE_MS = 30 * 60_000;

export interface Materials {
  docs: UploadedDocumentContext[];
  /** 写进交付说明的取材问题，例如某个检索失败 */
  notes: string[];
  kinds: MaterialKind[];
  /** 取材时的工作簿与停用表；变了就不能沿用 */
  scope: string;
  /** 业务系统素材对应的读取记录，沿用前据此重查来源和权限 */
  reads: WorldQueryRecord[];
  /** 要用户先决定的问题；非空时不写，等用户回复。已经同意过的不在这里，而在 notes 里 */
  held?: string[];
}

/** 一份材料都没有。missing 是没取到的必需数据；为空说明没有可读的内容，不是读取失败 */
export class NoMaterialsError extends Error {
  readonly missing: string[];
  constructor(message: string, missing: string[]) {
    super(message);
    this.name = 'NoMaterialsError';
    this.missing = missing;
  }
}

export interface MaterialContext extends DataContext {
  kinds: readonly MaterialKind[];
  /** 本轮选择不使用企业资产：只允许网页取材 */
  isolated: boolean;
}

const kindOf = (d: UploadedDocumentContext): MaterialKind => (d.web ? 'web' : d.data!.kind);
const scopeOf = (c: Pick<MaterialContext, 'workbookId' | 'disabledTables'>) =>
  JSON.stringify([c.workbookId ?? '', [...c.disabledTables].sort()]);

/** 实际的写作要求：去掉“换主线”和“按现有数据继续写”这类只影响怎么处理的行 */
const askedFor = (prompt: string) => withoutContinue(prompt.split('\n换主线：')[0]);

/** “换主线”只改写法，复用上次的素材；只放内存，服务重启后会重新取材 */
const recent = new Map<string, Materials>();
const MAX_RECENT = 8;
const recentKey = (c: MaterialContext) =>
  JSON.stringify([askedFor(c.prompt), c.docs.map((d) => d.docId), c.kinds, scopeOf(c)]);

/** 时间上是否还能沿用：网页 30 分钟，业务系统 10 分钟；工作簿和知识库由 stillValid 核对内容 */
const recentEnough = (m: Materials, now: number) => m.docs.every((d) => {
  const age = now - Date.parse(d.uploadedAt);
  return kindOf(d) === 'web' ? age < WEB_REUSE_MS : kindOf(d) === 'world' ? age < WORLD_REUSE_MS : true;
});

/** 追问合并重做能否沿用旧任务的素材：没有要求新资料或点名取材，并且素材不太旧 */
export function reusableMaterials(old: Materials | undefined, prompt: string, now = Date.now()): Materials | undefined {
  if (!old?.docs.length || wantsFresh(prompt)) return;
  const mark = prompt.lastIndexOf(FOLLOW_UP_MARK);
  if (mark >= 0 && wantedSources(prompt.slice(mark + FOLLOW_UP_MARK.length)).length) return;
  return recentEnough(old, now) ? old : undefined;
}

/** 沿用前重查：来源种类、工作簿范围没变，条款没有撤回或修改，业务系统仍可见且没有换源 */
export async function stillValid(m: Materials, c: MaterialContext): Promise<boolean> {
  if (JSON.stringify(m.kinds) !== JSON.stringify(c.kinds) || m.scope !== scopeOf(c)) return false;
  const internal = m.docs.filter((d) => d.data);
  if (c.isolated && internal.length) return false;
  const knowledge = internal.find((d) => kindOf(d) === 'knowledge');
  if (knowledge) {
    try {
      if (knowledgeMaterial()?.fullText !== knowledge.fullText) return false;
    } catch { return false; }
  }
  const world = internal.filter((d) => kindOf(d) === 'world');
  if (world.length !== m.reads.length) return false;
  for (const read of m.reads) if (!(await worldStillValid(read))) return false;
  return true;
}

/** 沿用素材时把网页来源重新显示到对话里 */
export function announce(m: Materials, c: MaterialContext): void {
  const web = m.docs.filter((d) => d.web);
  if (web.length) c.emit({ type: 'sources', items: sourcesOf(web, c.docs.length) });
}

export async function gatherMaterials(c: MaterialContext): Promise<Materials> {
  const key = recentKey(c);
  const found = recent.get(key);
  // 只放行已经告诉过用户的问题；服务重启后没有记录，会再问一次
  const accepted = continues(c.prompt) ? found?.held ?? [] : [];
  const settle = (m: Materials): Materials => {
    const { held = [], ...rest } = structuredClone(m);
    if (held.some((x) => !accepted.includes(x))) return { ...rest, held };
    return { ...rest, notes: [...held, ...rest.notes] };
  };
  if (requestedStoryline(c.prompt) || continues(c.prompt)) {
    if (found?.docs.length && recentEnough(found, Date.now()) && await stillValid(found, c)) {
      announce(found, c);
      return settle(found);
    }
  }
  const prompt = askedFor(c.prompt);
  const run: Record<MaterialKind, () => Promise<SourceResult>> = {
    web: () => gatherWebMaterials({ ...c, prompt }),
    sql: () => gatherSql({ ...c, prompt }),
    world: () => gatherWorld({ ...c, prompt }),
    knowledge: async () => gatherKnowledge(c),
  };
  const blocked: SourceResult = { docs: [], problems: ['本轮已选择不使用企业资产'] };
  // 各来源并行取材；清单顺序固定为 网页、工作簿、业务系统、知识库，与对话里的来源编号一致
  const results = await Promise.all(c.kinds.map((kind) => (c.isolated && kind !== 'web' ? blocked : run[kind]())));
  const docs = results.flatMap((r) => r.docs);
  const failed = c.kinds.flatMap((kind, i) => (results[i].docs.length ? [] : [{ kind, reason: results[i].problems[0] ?? '没有取到内容' }]));
  const held = results.flatMap((r) => r.held ?? []);
  if (!docs.length && !c.docs.length)
    throw new NoMaterialsError(failed.map((f) => MATERIAL_LABEL[f.kind]).join('、') + '取材失败，没有材料可写，已停止，避免凭空编写。原因：' +
      failed.map((f) => f.reason).join('；'), held);
  const notes = [
    ...failed.map((f) => MATERIAL_LABEL[f.kind] + '取材失败，' + (docs.length ? '本文没有用到这个来源' : '本文只依据附件') + '：' + f.reason),
    ...results.flatMap((r) => (r.docs.length ? r.problems : [])),
  ];
  const result: Materials = { docs, notes, kinds: [...c.kinds], scope: scopeOf(c), reads: results.flatMap((r) => r.reads ?? []), ...(held.length ? { held } : {}) };
  if (docs.length || held.length) {
    recent.delete(key);
    recent.set(key, structuredClone(result));
    if (recent.size > MAX_RECENT) recent.delete(recent.keys().next().value!);
  }
  return settle(result);
}
