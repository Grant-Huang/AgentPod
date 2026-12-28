import { DagBudget, withDagBudget } from '../server/exec/dagBudget.ts';
import { withSharedRun } from '../server/sharedResults.ts';
/**
 * 会议纪要流水线 M1：抽取（引文核对）→ 归并（代码兜底）→ 行动项校验 → 视角渲染。
 *
 * 单元部分是纯函数；端到端部分用"按提示词内容应答"的假模型端点，不访问网络：
 *  - 轻量端点负责抽取，强端点负责归并与渲染，因此能分别统计两档的调用次数；
 *  - 假模型故意"犯错"（编造引文、指派不存在的负责人、引用不存在的簇编号、漏归条目），
 *    断言代码层把这些错误拦住，而不是相信模型。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { GatewaySettings, StreamEvent, UploadedDocumentContext } from '../src/shared/types.ts';
import type { ChunkExtraction, ExtractedAction, ExtractedFact, FactCluster } from '../src/shared/meeting.ts';
import { BUILT_IN_DAGS, executeDagWorkflow, matchDagForPrompt, MEETING_MINUTES_DAG_ID } from '../server/dagEngine.ts';
import { parseRows, parseExtraction, verifyQuote } from '../server/meeting/extract.ts';
import { buildFactBase, reconcileClusters, resolveOwner, validateActions } from '../server/meeting/merge.ts';
import { runMeetingMinutes } from '../server/meeting/pipeline.ts';
import { loadGlossaryStore } from '../server/meeting/glossary.ts';
import { checkCitations, detectLens, loadMinutesSkill, renderActionSection } from '../server/meeting/render.ts';
import { LENS_ARCH, LENS_PRESALES, parseMinutesSkill } from '../server/meeting/template.ts';
import { listAllSkills } from '../server/skills.ts';

const chunk = (id: string, rawText: string) => ({ id, rawText, timeStart: '00:01:00' });

describe('抽取：引文逐字核对', () => {
  const raw = '张三：我们设备部每周要手工导出三次报表，大概耗时两个小时。\n李四：质量部那边首件检验也是手工。';

  it('verifyQuote：忽略标点空白；过短或原文没有的引文不通过', () => {
    assert.equal(verifyQuote('每周要手工导出三次报表', raw), true);
    assert.equal(verifyQuote('每周要 手工导出，三次报表', raw), true, '空白与标点不影响核对');
    assert.equal(verifyQuote('每周要手工导出五次报表', raw), false, '改了数字就对不上');
    assert.equal(verifyQuote('报表', raw), false, '少于 4 个有效字符区分度太低');
  });

  it('stated 且引文核对通过 → 保持 stated；引文是编的 → 降级为 inferred 并标记 demoted', () => {
    const out = parseExtraction(
      JSON.stringify({
        facts: [
          { basis: 'stated', topic: '报表', content: '每周手工导出三次', quote: '每周要手工导出三次报表', speaker: '张三' },
          { basis: 'stated', topic: '预算', content: '预算 50 万', quote: '今年预算大概五十万左右' },
          { basis: 'inferred', topic: '痛点', content: '手工操作多', quote: '' },
        ],
      }),
      chunk('c001', raw)
    );
    const [a, b, c] = out.items as ExtractedFact[];
    assert.equal(a.basis, 'stated');
    assert.equal(a.verified, true);
    assert.equal(b.basis, 'inferred', '编造的引文不能让"陈述"成立');
    assert.equal(b.demoted, true);
    assert.equal(b.verified, false);
    assert.equal(c.basis, 'inferred');
    assert.equal(c.demoted, undefined);
    assert.deepEqual(out.items.map((i) => i.id), ['c001-f1', 'c001-f2', 'c001-f3']);
  });

  it('输出不是 JSON → 标记失败而不是抛错；非法信号类型被丢弃', () => {
    assert.match(parseExtraction('抱歉，我无法处理', chunk('c002', raw)).failed || '', /无法解析/);
    const out = parseExtraction(
      JSON.stringify({ signals: [{ type: 'rage', topic: 't', content: 'x', quote: '' }, { type: 'pain', topic: 't', content: '耗时', quote: '大概耗时两个小时' }] }),
      chunk('c003', raw)
    );
    assert.equal(out.items.length, 1);
  });
});

const fact = (id: string, chunkId: string, over: Partial<ExtractedFact> = {}): ExtractedFact => ({
  id, chunkId, kind: 'fact', basis: 'stated', verified: true, quote: '一段足够长的引文', topic: '报表', content: `事实${id}`, ...over,
});

describe('归并：模型只给分组，其余由代码兜底', () => {
  const items = [fact('c001-f1', 'c001'), fact('c001-f2', 'c001'), fact('c002-f1', 'c002'), fact('c003-f1', 'c003', { verified: false, basis: 'inferred' })];

  it('丢弃不存在的 id；同一条目只入一个簇；漏掉的条目补成单条簇', () => {
    const clusters = reconcileClusters(
      { clusters: [
        { title: '报表', summary: '手工导出', itemIds: ['c001-f1', 'c002-f1', 'c999-f9'] },
        { title: '重复', summary: '不该重复入簇', itemIds: ['c001-f1', 'c001-f2'] },
      ] },
      items
    );
    const ids = clusters.flatMap((c) => c.itemIds).sort();
    assert.deepEqual(ids, ['c001-f1', 'c001-f2', 'c002-f1', 'c003-f1'], '每条恰好出现一次，不丢不重');
    assert.ok(!ids.includes('c999-f9'), '凭空编出来的 id 被丢弃');
    const orphan = clusters.find((c) => c.itemIds.includes('c003-f1'))!;
    assert.equal(orphan.unmerged, true);
  });

  it('强度 = 跨片段数×2 + 已核对条目数；按强度降序并重新编号 F1…', () => {
    const clusters = reconcileClusters(
      { clusters: [{ title: '报表', summary: 's', itemIds: ['c001-f1', 'c002-f1', 'c001-f2'] }] },
      items
    );
    assert.equal(clusters[0].id, 'F1');
    assert.equal(clusters[0].chunkCount, 2);
    assert.equal(clusters[0].strength, 2 * 2 + 3);
    assert.equal(clusters[0].basisCounts.stated, 3);
    assert.ok(clusters.every((c, i) => i === 0 || clusters[i - 1].strength >= c.strength));
  });

  it('模型输出无法解析（null）→ 每条自成一簇，信息不丢', () => {
    const clusters = reconcileClusters(null, items);
    assert.equal(clusters.length, items.length);
    assert.ok(clusters.every((c) => c.unmerged));
  });
});

describe('行动项校验：负责人不许猜', () => {
  const speakers = ['张三', '李四'];

  it('resolveOwner：说话人/原文点名可用；禁用词与凭空指派一律"待认领"', () => {
    assert.deepEqual(resolveOwner('张三', '', speakers), { owner: '张三', assigned: true });
    assert.deepEqual(resolveOwner('王五', '这个让王五去对接接口', speakers), { owner: '王五', assigned: true }, '引文里点名的人可用');
    assert.equal(resolveOwner('王五', '这个回头再说', speakers).owner, '待认领', '名单和引文都没有 → 凭空指派');
    for (const banned of ['相关人员', '各位', '团队', '待定', 'TBD', '客户', '']) {
      assert.equal(resolveOwner(banned, '张三负责', speakers).owner, '待认领', `禁用词：${banned || '空'}`);
    }
  });

  it('跨片段重复的行动项合并引用并补全缺失字段；缺项标未闭环', () => {
    const a = (id: string, over: Partial<ExtractedAction>): ExtractedAction => ({
      id, chunkId: 'c001', kind: 'action', verified: true, quote: '引文足够长啊', item: '确认 MES 接口方式', ...over,
    });
    const out = validateActions(
      [
        a('c001-a1', { owner: '相关人员' }),
        a('c002-a1', { chunkId: 'c002', item: '确认MES接口方式并给出结论', owner: '张三', deliverable: '接口说明文档' }),
        a('c003-a1', { chunkId: 'c003', item: '梳理首件检验字段' }),
      ],
      speakers
    );
    assert.equal(out.length, 2, '前两条是同一事项，应合并');
    assert.deepEqual(out[0].refs, ['c001-a1', 'c002-a1']);
    assert.equal(out[0].owner, '张三', '后出现的明确负责人补全了前者');
    assert.equal(out[0].deliverable, '接口说明文档');
    assert.deepEqual(out[0].missing, ['dependency', 'due']);
    assert.equal(out[1].owner, '待认领');
    assert.deepEqual(out[1].missing, ['owner', 'deliverable', 'dependency', 'due']);
    assert.deepEqual(out.map((v) => v.id), ['A1', 'A2']);
  });

  it('第 6 节由代码生成：表格含状态列，分歧单列', () => {
    const base = buildFactBase(
      [{ chunkId: 'c001', suspects: [], items: [
        { id: 'c001-a1', chunkId: 'c001', kind: 'action', verified: true, quote: '引文足够长啊', item: '对接接口', owner: '相关人员' },
        { id: 'c001-d1', chunkId: 'c001', kind: 'disagreement', verified: true, quote: '引文足够长啊', topic: '切入点', positions: '设备部想先做报表，质量部想先做回写' },
      ] }] as ChunkExtraction[],
      [],
      speakers
    );
    const md = renderActionSection(base);
    assert.match(md, /\| 对接接口 〔A1〕 \| 待认领 \|/);
    assert.match(md, /⚠ 未闭环（缺：负责人、交付物\/验收标准、依赖、时间预期）/);
    assert.match(md, /未闭环的分歧[\s\S]*〔D1〕切入点/);
  });
});

describe('引用校验与视角', () => {
  it('checkCitations：事实库里没有的编号被单独列出', () => {
    const clusters = [{ id: 'F1' }, { id: 'F2' }] as FactCluster[];
    const base = buildFactBase([], clusters, []);
    const r = checkCitations('结论甲〔F1〕〔F2〕；结论乙〔F9〕；〔D3〕', base);
    assert.deepEqual(r.cited.sort(), ['F1', 'F2']);
    assert.deepEqual(r.unknown.sort(), ['D3', 'F9']);
  });

  it('detectLens：提问里明说视角则以提问为准，否则用默认', () => {
    assert.equal(detectLens('整理纪要，按售前视角', 'both'), 'presales');
    assert.equal(detectLens('整理纪要，侧重数据源和接口', 'both'), 'arch');
    assert.equal(detectLens('售前和架构两个视角都要', 'arch'), 'both');
    assert.equal(detectLens('整理纪要', 'arch'), 'arch');
  });

  it('技能 meeting-minutes 是模板唯一来源；视角块可拆分，只加载被选中的', () => {
    const skill = listAllSkills().find((s) => s.id === 'meeting-minutes');
    assert.ok(skill, '内置技能存在');
    const parsed = parseMinutesSkill(skill!.instructions);
    assert.match(parsed.body, /## 6\. 后续跟进项/);
    assert.ok(!parsed.body.includes('<lens'), '正文里不含视角块');
    assert.equal(parsed.lenses.presales, LENS_PRESALES);
    assert.equal(parsed.lenses.arch, LENS_ARCH);
    assert.equal(loadMinutesSkill().fromSkill, true);
  });
});

describe('DAG 匹配：必须已载入文档', () => {
  const doc = { docId: 'd1', fileName: '会议转写.txt', fileType: 'txt', charCount: 10, fullText: 'x' } as UploadedDocumentContext;
  it('载入了转写且提问是整理纪要 → 命中会议纪要 DAG；没有文档不命中', () => {
    assert.equal(matchDagForPrompt('帮我整理这次调研会的纪要', [], [doc])?.id, MEETING_MINUTES_DAG_ID);
    assert.notEqual(matchDagForPrompt('帮我整理这次调研会的纪要', [], [])?.id, MEETING_MINUTES_DAG_ID);
    assert.notEqual(matchDagForPrompt('你好', [], [doc])?.id, MEETING_MINUTES_DAG_ID);
  });
});

// ───────────────────────── 端到端（假模型端点） ─────────────────────────

const LINE_A = '我们设备部每周要手工导出三次报表耗时两个小时';
const LINE_B = '质量部希望首件检验结果能自动回写到系统里';

/** 约 13k 字的转写：A 句在前部，B 句在末尾，切成 3 片左右 */
function makeTranscript(): string {
  const turns: string[] = [];
  for (let i = 0; i < 130; i++) {
    const who = ['张三', '李四', '王经理'][i % 3];
    const mm = String(Math.floor(i / 2)).padStart(2, '0');
    const ss = String((i % 2) * 30).padStart(2, '0');
    let body = `第${i}轮讨论围绕现场流程的细节展开，需要继续对齐口径并补充材料，编号${i}。`.repeat(1);
    if (i === 3) body = `${LINE_A}，这块特别费时间。`;
    if (i === 126) body = `${LINE_B}，这个我们很期待。`;
    turns.push(`[00:${mm}:${ss}] ${who}：${body}`);
  }
  return turns.join('\n');
}

const mkDoc = (text: string): UploadedDocumentContext => ({
  docId: 'doc-meeting', fileName: '制枢调研会议.txt', fileType: 'txt', sizeBytes: text.length, charCount: text.length,
  excerpt: text.slice(0, 50), fullText: text, uploadedAt: '2026-12-11T00:00:00.000Z',
});

interface Fake {
  url: string;
  calls: Array<{ system: string; user: string; limit: number }>;
  close: () => void;
}

/** 按请求内容应答的假 OpenAI 兼容端点；respond 返回字符串则作为 content，返回数字则作为 HTTP 状态码 */
async function fake(respond: (system: string, user: string, n: number) => string | number | { clipped: string }): Promise<Fake> {
  const calls: Fake['calls'] = [];
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      const body = JSON.parse(b);
      const system = String(body.messages.find((m: any) => m.role === 'system')?.content ?? '');
      const user = String(body.messages.filter((m: any) => m.role === 'user').at(-1)?.content ?? '');
      calls.push({ system, user, limit: body.max_tokens });
      const out = respond(system, user, calls.length);
      if (typeof out === 'number') {
        res.statusCode = out;
        res.end(JSON.stringify({ error: { message: 'boom' } }));
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: typeof out === 'string' ? out : out.clipped }, finish_reason: typeof out === 'string' ? 'stop' : 'length' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as any).port}/v1`, calls, close: () => server.close() };
}

const settingsOf = (light: Fake, big: Fake): GatewaySettings => ({
  lightweight: { provider: 'local', modelId: 'light-m', baseUrl: light.url },
  escalation: { provider: 'local', modelId: 'big-m', baseUrl: big.url },
  maxSteps: 4,
  sqlErrorThreshold: 2,
  autoEscalate: false,
});

/** 抽取：含 A 句的片段给出"引文属实"的事实 + 一个行动项（指派"相关人员"）；含 B 句的给"编造引文的 stated"和一个凭空指派的行动项 */
const extractor = (_system: string, user: string): string => {
  const out: Record<string, unknown[]> = { facts: [], signals: [], actions: [], disagreements: [], suspects: [] };
  if (user.includes(LINE_A)) {
    out.facts.push({ basis: 'stated', topic: '报表导出', content: '设备部每周手工导出三次报表', quote: LINE_A, speaker: '张三' });
    out.signals.push({ type: 'pain', topic: '报表导出', content: '导出报表很耗时', quote: '这块特别费时间', cue: '耗时抱怨' });
    out.actions.push({ item: '确认 MES 接口方式', owner: '相关人员', quote: '继续对齐口径并补充材料' });
    out.suspects.push({ term: '制枢', context: '系统简称', reason: 'new_system' });
  }
  if (user.includes(LINE_B)) {
    out.facts.push({ basis: 'stated', topic: '首件检验', content: '质量部希望检验结果自动回写', quote: LINE_B });
    out.facts.push({ basis: 'stated', topic: '预算', content: '预算 50 万', quote: '今年预算大概五十万左右' });
    out.actions.push({ item: '梳理首件检验字段', owner: '赵六', deliverable: '字段清单', quote: '继续对齐口径并补充材料' });
  }
  return JSON.stringify(out);
};

/** 归并：故意犯错——引用不存在的 id，并且只归并前两个 id，其余全部漏掉 */
const merger = (user: string): string => {
  const ids = [...user.matchAll(/\[(c\d+-[fs]\d+)\]/g)].map((m) => m[1]);
  return JSON.stringify({ clusters: [{ title: '报表导出', summary: '手工导出报表且耗时', itemIds: [...ids.slice(0, 2), 'c999-f1'] }] });
};

const isExtract = (s: string) => s.includes('事实与信号抽取器');
const isMerge = (s: string) => s.includes('归并器');
const isRender = (s: string) => s.includes('调研纪要撰写者');

describe('端到端：runMeetingMinutes', () => {
  // 流水线会把存疑词写进词典待确认区：用临时词典文件，避免污染真实词典
  const prevGlossary = process.env.AGENTPOD_GLOSSARY_FILE;
  let tmpDir = '';
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentpod-m1-'));
    process.env.AGENTPOD_GLOSSARY_FILE = path.join(tmpDir, 'g.json');
  });
  after(() => {
    if (prevGlossary === undefined) delete process.env.AGENTPOD_GLOSSARY_FILE;
    else process.env.AGENTPOD_GLOSSARY_FILE = prevGlossary;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function run(opts: { lens?: 'presales' | 'arch' | 'both'; extractFail?: (user: string) => boolean; signal?: AbortSignal } = {}) {
    const light = await fake((s, u) => (opts.extractFail?.(u) ? 500 : extractor(s, u)));
    const big = await fake((s, u) =>
      isMerge(s)
        ? merger(u)
        : '## 1. 一句话结论与合作判断\n- 设备部报表导出是最大痛点〔F1〕\n- 预算已确定〔F99〕\n\n## 2. 业务流程与关键卡点（As-Is）\n- 手工导表〔F1〕'
    );
    const events: StreamEvent[] = [];
    try {
      const result = await runMeetingMinutes({
        docs: [mkDoc(makeTranscript())],
        prompt: '整理这次调研会的纪要',
        settings: settingsOf(light, big),
        emit: (e) => events.push(e),
        lens: opts.lens ?? 'both',
        signal: opts.signal,
      });
      return { result, events, light, big };
    } finally {
      light.close();
      big.close();
    }
  }

  it('完整流程：抽取按片调用轻量档，归并 1 次 + 每个视角渲染 1 次走强模型', async () => {
    const { result, events, light, big } = await run({ lens: 'both' });
    const extractCalls = light.calls.filter((c) => isExtract(c.system));
    assert.ok(extractCalls.length >= 2, `转写应被切成多片，实际 ${extractCalls.length}`);
    assert.equal(light.calls.length, extractCalls.length, '轻量档只做抽取');
    assert.ok(extractCalls.every(({ user }) => user.split('\n\n').slice(1).join('\n\n').length <= 800),
      '未知思考能力的模型按 800 字符预算切片（含重叠）');
    const extractStep = events.find((event) => event.type === 'step_done' && event.attempts?.length);
    assert.ok(extractStep?.type === 'step_done');
    assert.equal(extractStep.attempts?.length, extractCalls.length);
    assert.equal(extractStep.usage?.completionTokens, extractCalls.length * 5);
    assert.equal(big.calls.filter((c) => isMerge(c.system)).length, 1);
    assert.equal(big.calls.filter((c) => isRender(c.system)).length, 2, 'both = 两个视角各渲染一次');

    const md = result.markdown;
    assert.match(md, /## 视角一：售前 \/ 产品视角/);
    assert.match(md, /## 视角二：交付 \/ 架构视角/);
    // 事件协议：4 个步骤、文本流拼起来就是纪要、有 done 与用量
    assert.equal(events.filter((e) => e.type === 'step').length, 4);
    assert.equal(events.filter((e) => e.type === 'step_done').length, 4);
    const streamed = events.filter((e: any) => e.type === 'text_delta').map((e: any) => e.delta).join('');
    assert.equal(streamed, md);
    const done = events.at(-1) as any;
    assert.equal(done.type, 'done');
    assert.deepEqual(done.usageBreakdown.map((u: any) => u.tier).sort(), ['escalation', 'lightweight']);
    assert.ok(done.usage.totalTokens > 0);
  });

  it('模型的错误被代码拦住：编造的引文降级、凭空负责人变"待认领"、不存在的编号被标出', async () => {
    const { result } = await run({ lens: 'presales' });
    const md = result.markdown;
    // 引用了不存在的 F99
    assert.match(md, /引用校验[\s\S]*〔F99〕/);
    // 负责人："相关人员"（禁用词）和"赵六"（名单/原文里都没有）都不被采信
    assert.match(md, /\| 确认 MES 接口方式 〔A1〕 \| 待认领 \|/);
    assert.match(md, /\| 梳理首件检验字段 〔A2〕 \| 待认领 \|/);
    assert.ok(!md.includes('赵六 |'), '没有依据的指派不能出现在表里');
    // 证据索引里只有核对通过的引文带 ✓，且包含 A 句原话
    assert.match(md, /附录：证据索引/);
    assert.match(md, new RegExp(`✓ 「${LINE_A}」`));
    assert.ok(!md.includes('今年预算大概五十万左右 —'), '编造的引文不应作为证据展示');
  });

  it('视角只加载被选中的块：presales 渲染提示词不含架构视角内容', async () => {
    const light = await fake(extractor);
    const big = await fake((s, u) => (isMerge(s) ? merger(u) : '## 1. x〔F1〕'));
    try {
      await runMeetingMinutes({
        docs: [mkDoc(makeTranscript())], prompt: '整理纪要', settings: settingsOf(light, big), emit: () => {}, lens: 'presales',
      });
      const renders = big.calls.filter((c) => isRender(c.system));
      assert.equal(renders.length, 1);
      assert.ok(renders[0].system.includes('售前/产品视角：侧重痛点与 ROI'));
      assert.ok(!renders[0].system.includes('交付/架构视角：侧重数据源'), '没选的视角块不进上下文');
    } finally {
      light.close();
      big.close();
    }
  });

  it('某个片段抽取失败：只记录并提示，其余片段照常产出纪要', async () => {
    const { result } = await run({ lens: 'presales', extractFail: (u) => u.includes(LINE_B) });
    assert.match(result.markdown, /个片段抽取失败/);
    assert.match(result.markdown, new RegExp(LINE_A), '成功片段的证据仍在');
  });

  it('用户取消：向上抛出，不再继续调用模型，也不发 done', async () => {
    const ac = new AbortController();
    const light = await fake((s, u) => {
      ac.abort(new Error('用户已停止'));
      return extractor(s, u);
    });
    const big = await fake(() => '{}');
    const events: StreamEvent[] = [];
    try {
      await assert.rejects(() =>
        runMeetingMinutes({
          docs: [mkDoc(makeTranscript())], prompt: '整理纪要', settings: settingsOf(light, big), emit: (e) => events.push(e), signal: ac.signal,
        })
      );
      assert.equal(big.calls.length, 0, '取消后不应进入归并/渲染');
      assert.ok(!events.some((e) => e.type === 'done'));
    } finally {
      light.close();
      big.close();
    }
  });

  it('没有载入转写：如实提示，零次模型调用', async () => {
    const light = await fake(() => '{}');
    const big = await fake(() => '{}');
    const events: StreamEvent[] = [];
    try {
      const r = await runMeetingMinutes({ docs: [], prompt: '整理纪要', settings: settingsOf(light, big), emit: (e) => events.push(e) });
      assert.match(r.markdown, /缺少会议转写/);
      assert.equal(light.calls.length + big.calls.length, 0);
    } finally {
      light.close();
      big.close();
    }
  });

  it('截断时只接受完整行，拒绝空记录，保留核对与降级', () => {
    const c = { ...chunk('c001', '本周完成数据核对'), text: '本周完成数据核对' };
    const r = parseRows('事实|数据|核对|本周完成数据核对\n事实|计划|未证实|编造引文\n待办|张三|残缺|截断', c, true);
    assert.deepEqual(r.items.map(i => i.kind === 'fact' && i.basis), ['stated', 'inferred']);
    assert.ok(parseRows('待办|张三|残缺', c, true).failed);
    assert.equal(parseRows('｜事实｜数据｜核对｜本周完成数据核对｜', c, false).items.length, 1);
  });

  it('没有可用条目必须失败，401 中止后续分片', async () => {
    await assert.rejects(run({ extractFail: () => true }), /抽取不足/);
    const light = await fake(() => 401);
    try {
      await assert.rejects(runMeetingMinutes({ docs: [mkDoc(makeTranscript())], prompt: '会议纪要',
        extractConcurrency: 1, settings: settingsOf(light, light), emit: () => {} }), /401/);
      assert.equal(light.calls.length, 1);
    } finally { light.close(); }
  });

  it('双视角正文为空时降级为事实摘要并显示原文结论', async () => {
    const light = await fake(extractor);
    const big = await fake((s, u) => isMerge(s) ? merger(u) : '');
    try {
      const r = await runMeetingMinutes({ docs: [mkDoc(makeTranscript())], prompt: '会议纪要',
        lens: 'both', settings: settingsOf(light, big), emit: () => {} });
      assert.match(r.markdown, /视角叙述生成失败/);
      assert.match(r.markdown, /议题核对清单[\s\S]*手工导出报表/);
    } finally { light.close(); big.close(); }
  });

  it('长文按实际用量回收额度、补跑截断空片、双视角共用输入，覆盖不足不得成功', async () => {
    let broken = false;
    const light = await fake((_s, u, n) => n === 1 ? { clipped: '事实|截断' }
      : broken && u.includes('c002') ? '格式错误' : '事实|现场|讨论生产计划|现场讨论生产计划');
    const big = await fake(() => '售前结论〔F1〕\n<<<ARCH>>>\n交付建议〔F1〕');
    const events: StreamEvent[] = [];
    const execute = () => {
      let left = 80000;
      const budget = new DagBudget({
        remaining: () => left, charge: u => { left -= u.totalTokens; },
        extend: () => {}, stop: e => { throw e; },
      });
      return withDagBudget(budget, () => executeDagWorkflow({
        dag: BUILT_IN_DAGS.find(d => d.id === MEETING_MINUTES_DAG_ID)!,
        prompt: '整理会议纪要', tables: [], history: [], settings: settingsOf(light, big),
        docs: [mkDoc('现场讨论生产计划。'.repeat(5100))], emit: e => events.push(e),
      }));
    };
    try {
      await execute();
      const attempts = events.find(e => e.type === 'step_done' && e.attempts?.length);
      assert.ok(attempts?.type === 'step_done');
      assert.equal(attempts.attempts!.filter(a => a.chunkId === 'c001').length, 2);
      assert.equal(attempts.usage?.totalTokens, light.calls.length * 15);
      assert.ok(light.calls[4].limit > light.calls[0].limit);
      assert.equal(big.calls[0].limit, 16000);
      assert.equal(big.calls.length, 1);
      assert.ok(events.some(e => e.type === 'step_done' && e.detail?.includes('纪要完成')));
      broken = true;
      await assert.rejects(execute(), /抽取不足/);
      assert.equal(big.calls.length, 1);
    } finally { light.close(); big.close(); }
  });

  it('长转写预检、精简抽取和 A/B 命中提示与实际调用一致', async () => {
    const light = await fake(() => '事实|现场|讨论生产计划|现场讨论生产计划');
    const big = await fake((s, u) => isMerge(s) ? merger(u) : '## 纪要〔F1〕');
    const run = async (modelId: string, amount = 80000) => {
      const events: StreamEvent[] = [];
      const budget = new DagBudget({
        remaining: () => amount, charge: usage => { amount -= usage.totalTokens; },
        extend: () => {}, stop: error => { throw error; },
      });
      const settings = settingsOf(light, big);
      settings.lightweight.modelId = modelId;
      await withSharedRun('meeting-budget', () => withDagBudget(budget, () => executeDagWorkflow({
        dag: BUILT_IN_DAGS.find(d => d.id === MEETING_MINUTES_DAG_ID)!,
        prompt: '按售前视角整理纪要', tables: [], history: [], settings,
        docs: [mkDoc(LINE_A + '现场讨论生产计划。'.repeat(4900))],
        emit: e => events.push(e),
      })));
      assert.equal(events.at(-1)?.type, 'done');
      return events.flatMap(e => e.type === 'step_done' ? [e.detail] : []).join(' ');
    };
    try {
      await assert.rejects(run('a', 30000), /抽取预算/);
      assert.equal(light.calls.length, 0);
      assert.match(await run('a'), /未命中共享结果/);
      const count = light.calls.length;
      assert.ok(count >= 7 && count < 12 && light.calls.every(c => c.system.includes('合计最多')));
      assert.match(await run('a'), /复用对照另一侧的事实库/);
      assert.equal(light.calls.length, count);
      assert.match(await run('b'), /未命中共享结果/);
      assert.equal(light.calls.length, count * 2);
      assert.equal(big.calls.filter(c => isRender(c.system)).length, 3);
    } finally {
      light.close();
      big.close();
    }
  });

  it('经 executeDagWorkflow 入口执行：按 id 转交流水线，而不是走通用节点循环', async () => {
    const light = await fake(extractor);
    const big = await fake((s, u) => (isMerge(s) ? merger(u) : '## 1. x〔F1〕'));
    const events: StreamEvent[] = [];
    try {
      await executeDagWorkflow({
        dag: BUILT_IN_DAGS.find((d) => d.id === MEETING_MINUTES_DAG_ID)!,
        prompt: '整理这次调研会的纪要，按售前视角',
        tables: [],
        docs: [mkDoc(makeTranscript())],
        history: [],
        settings: settingsOf(light, big),
        emit: (e) => events.push(e),
      });
      // 提问里写明了售前视角 → 只渲染一次；通用节点循环不会产生"会议纪要"步骤文案
      assert.equal(big.calls.filter((c) => isRender(c.system)).length, 1);
      assert.ok(events.some((e: any) => e.type === 'step' && /会议纪要/.test(e.status)));
      assert.equal((events.at(-1) as any).type, 'done');
    } finally {
      light.close();
      big.close();
    }
  });

  it('存疑词写入词典待确认区：只写 pending、不重复写、带出处；预处理读不到', async () => {
    // 前面的用例已经跑过流水线并写过词典：先清空，单独验证这一次
    fs.rmSync(process.env.AGENTPOD_GLOSSARY_FILE!, { force: true });
    const before1 = loadGlossaryStore().global.entries.length;
    await run({ lens: 'presales' });
    const afterFirst = loadGlossaryStore().global.entries;
    const sus = afterFirst.find((e) => e.term === '制枢');
    assert.ok(sus, '抽取到的存疑词应出现在词典里');
    assert.equal(sus!.status, 'pending');
    assert.equal(sus!.kind, 'system');
    assert.equal(sus!.source?.meeting, '制枢调研会议.txt');
    assert.ok(afterFirst.length > before1);

    // 再跑一次：同一个词不会重复写入
    await run({ lens: 'presales' });
    assert.equal(loadGlossaryStore().global.entries.filter((e) => e.term === '制枢').length, 1);
  });

  it('writeGlossaryDelta=false 时不写词典', async () => {
    fs.rmSync(process.env.AGENTPOD_GLOSSARY_FILE!, { force: true });
    const light = await fake(extractor);
    const big = await fake((s, u) => (isMerge(s) ? merger(u) : '## 1. x〔F1〕'));
    try {
      await runMeetingMinutes({
        docs: [mkDoc(makeTranscript())], prompt: '整理纪要', settings: settingsOf(light, big), emit: () => {},
        lens: 'presales', writeGlossaryDelta: false,
      });
      assert.equal(loadGlossaryStore().global.entries.length, 0);
    } finally {
      light.close();
      big.close();
    }
  });
});
