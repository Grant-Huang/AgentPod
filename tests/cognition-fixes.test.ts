/**
 * 认知模块的三处缺口（#178 / #179 / #180）：
 *  - #178 记忆提炼：模型空输出 / 坏 JSON 要和「确实没什么可记」区分（outcome 三态）；
 *  - #179 「记住 / 调整身份」类请求：路由层必须升到 Native（Direct 没有工具，只会口头答应），
 *    工具门控与路由共用同一套意图规则；
 *  - #180 taste 蒸馏：与已启用规范（含内置）近乎重复的结果不落库，提示词里带上已有规范。
 * 假模型端点（本机 HTTP），不访问网络；认知存储文件写在临时目录，不污染仓库。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

// cognition.ts 在模块加载时按 cwd 固定存储文件位置，所以必须先切到临时目录再动态导入
const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognition-fixes-'));
process.chdir(dir);
const cognition = await import('../server/cognition.ts');
const intent = await import('../server/cognitionIntent.ts');
const router = await import('../server/exec/router.ts');
const { selectToolsForWorkflow } = await import('../server/harness/toolSelection.ts');

/** 起一个按脚本逐次回话的 OpenAI 兼容假端点；记下每次请求体，便于断言提示词内容 */
async function fakeModel(replies: string[]) {
  const bodies: any[] = [];
  let i = 0;
  const srv = http.createServer((req, res) => {
    if (req.method === "GET") { res.writeHead(404).end(); return; }
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      bodies.push(JSON.parse(b));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: replies[Math.min(i++, replies.length - 1)] } }] }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const endpoint = { provider: 'custom', modelId: 'fake', baseUrl: `http://127.0.0.1:${(srv.address() as any).port}/v1` } as const;
  return { endpoint, bodies, close: () => srv.close() };
}

process.env.CUSTOM_LLM_API_KEY = 'test-key';

after(() => {
  process.chdir(origCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('#178 记忆提炼：失败与「没什么可记」要能区分', () => {
  const run = async (reply: string) => {
    // parse_failed 会自动重试一次，假模型两次都给同样的回复
    const f = await fakeModel([reply, reply]);
    try {
      return await cognition.detectMemoryCandidatesWithLLM({ userPrompt: '财年从 4 月开始，金额按万元汇报', assistantReply: '答', endpoint: f.endpoint });
    } finally {
      f.close();
    }
  };

  it('模型输出为空 / 没有 JSON / JSON 损坏 / memories 不是数组：parse_failed', async () => {
    for (const reply of ['', '好的，我觉得没有什么要记的。', '{"memories": [ {"key": "a"', '{"memories": "none"}', '{"other": 1}']) {
      const r = await run(reply);
      assert.equal(r.outcome, 'parse_failed', JSON.stringify(reply));
      assert.deepEqual(r.candidates, []);
    }
  });

  it('有条目却全缺 key / content：parse_failed，不当作「没什么可记」', async () => {
    const r = await run('{"memories":[{"foo":1},{"key":"只有键"}]}');
    assert.equal(r.outcome, 'parse_failed');
  });

  it('合法的空数组：nothing_to_save（模型判断没有值得记的）', async () => {
    const r = await run('{"memories":[]}');
    assert.equal(r.outcome, 'nothing_to_save');
    assert.deepEqual(r.candidates, []);
  });

  it('有效条目：found 但不落库，保存后才写入；之后同样内容不再提示', async () => {
    const reply = '```json\n{"memories":[{"durable":true,"quote":"财年从 4 月开始","loss":"跨年汇总将采用错误区间","key":"财年起始月","content":"财年从 4 月开始","impact":"按四月划分财年","category":"fact","scope":"global"}]}\n```';
    const before = cognition.getCognitionSnapshot().memories.length;
    const r = await run(reply);
    assert.equal(r.outcome, 'found');
    assert.equal(cognition.getCognitionSnapshot().memories.length, before, '识别阶段不写库');

    assert.equal(r.candidates[0].impact, '按四月划分财年');
    const saved = cognition.saveMemoryCandidates(r.candidates);
    assert.ok(!('impact' in saved[0].entry));
    assert.equal(saved[0].action, 'created');
    assert.equal('source' in saved[0].entry && saved[0].entry.source, 'chat_extract');

    assert.equal((await run(reply)).outcome, 'nothing_to_save');
  });

  it('第一次坏输出、重试成功：按成功返回', async () => {
    const f = await fakeModel(['', '{"memories":[{"durable":true,"quote":"金额按万元汇报","loss":"报告金额单位不统一","impact":"汇报时用万元展示","key":"汇报单位","content":"金额按万元汇报","category":"preference"}]}']);
    try {
      const r = await cognition.detectMemoryCandidatesWithLLM({ userPrompt: '财年从 4 月开始，金额按万元汇报', assistantReply: '答', endpoint: f.endpoint });
      assert.equal(r.outcome, 'found');
    } finally {
      f.close();
    }
  });

  it('保存接口拒绝空内容', () => {
    assert.throws(() => cognition.saveMemoryCandidates([]));
    assert.throws(() => cognition.saveMemoryCandidates('x'));
  });
});

describe('#179 「记住 / 调整身份」类请求：路由与工具门控', () => {
  const memYes = ['请记住：我们车间的班次代码是 SHIFT-E2', '记住我偏好周报用三段式', '帮我记下来：财年从4月开始', '你要牢记毛利率口径按含税计算', '以后按万元为单位汇报', '今后都用中文回答', '默认按周维度汇总', '别忘了我们的报价含运费', '把这条存入记忆'];
  const memNo = ['什么是毛利率口径', '怎么记住英语单词', '毛利率口径是什么', '如何牢记公式', '解释一下记忆的概念', '你好', '以后再说吧', '帮我翻译这段话'];
  const soulYes = ['建议你把自己的身份调整为『制造运营数据分析专员』，请生成相应的宪章变更提案', '调整你的身份为数据分析专员', '以后你的定位是质量工程顾问', '请修改你的协作原则，增加一条先给结论', '提交一个宪章修改提案', '把你的角色设为生产计划助手', '你今后的身份是设备运维顾问'];
  const soulNo = ['什么是宪章', '介绍一下公司的身份认证流程', '帮我写一份角色定位说明', '你好', '身份证号怎么校验'];

  it('严格档规则：命中明确的持久化 / 调整意图，不拦普通问答', () => {
    for (const s of memYes) assert.ok(intent.MEMORY_SAVE_INTENT_RE.test(s), `应命中记忆：${s}`);
    for (const s of memNo) assert.ok(!intent.MEMORY_SAVE_INTENT_RE.test(s), `不应命中记忆：${s}`);
    for (const s of soulYes) assert.ok(intent.SOUL_UPDATE_INTENT_RE.test(s), `应命中宪章：${s}`);
    for (const s of soulNo) assert.ok(!intent.SOUL_UPDATE_INTENT_RE.test(s), `不应命中宪章：${s}`);
  });

  it('宽松档是严格档的超集（门控不会比路由更窄）', () => {
    for (const s of memYes) assert.ok(intent.MEMORY_TOOL_HINT_RE.test(s), s);
    for (const s of soulYes) assert.ok(intent.SOUL_TOOL_HINT_RE.test(s), s);
  });

  it('路由：这类请求确定性升到 Native，不落到只会口头答应的 Direct', () => {
    const route = (prompt: string) => router.fastRoute({ prompt, tables: [], docs: [] });
    for (const s of [...memYes, ...soulYes]) assert.equal(route(s)?.target, 'native', `应升 Native：${s}`);
    // 回归：普通问答仍走 Direct（Complete 或交给 Direct 自行判断），不被多拦进 Native
    for (const s of ['什么是毛利率口径', '毛利率口径是什么', '怎么记住英语单词', '你好', '帮我翻译这段话']) {
      assert.notEqual(route(s)?.target, 'native', `不应升 Native：${s}`);
    }
  });

  it('Direct 提示词里写明「要求记住 / 调整自身」必须交给 native', () => {
    assert.match(router.DIRECT_SYSTEM_PROMPT, /记住.*长期保存/s);
    assert.match(router.DIRECT_SYSTEM_PROMPT, /身份、定位、协作原则/);
  });

  it('工具门控：propose_soul_update 与 save_memory 都按措辞提供，不常驻', () => {
    const tools = (wf: any, prompt: string) => selectToolsForWorkflow(wf, [], false, prompt);
    // 例 2：换个说法调整身份，不含「宪章」二字也拿得到工具
    assert.ok(tools('general_qa', '以后你的定位是质量工程顾问').includes('propose_soul_update'));
    // 严格档没覆盖的说法，宽松档也要能带上工具
    for (const s of ['从现在起你是我的质量顾问', '你以后别用感叹号', '今后请你先给结论再解释', '你来扮演设备主管', '你的风格太啰嗦了，改简洁点'])
      assert.ok(tools('general_qa', s).includes('propose_soul_update'), s);
    // 普通提问不带：它常是唯一的工具，模型会拿它凑数
    for (const s of ['你好', '配图解释 PDCA', '什么是节拍时间', 'ERP 在工厂里扮演什么角色', '以后你们公司还招人吗'])
      assert.ok(!tools('general_qa', s).includes('propose_soul_update'), s);
    assert.ok(!tools('general_qa', '你好').includes('save_memory'), 'save_memory 直接写记忆，不常驻');
    assert.ok(tools('general_qa', '以后按万元为单位汇报').includes('save_memory'));
    // 非通用问答工作流：不常驻，按措辞带上
    assert.ok(!tools('excel_sql_analysis', '统计各部门人数').includes('propose_soul_update'));
    assert.ok(tools('excel_sql_analysis', '调整你的身份为数据分析专员').includes('propose_soul_update'));
  });
});

describe('#180 taste 蒸馏：不复读已有规范', () => {
  const builtin = () => cognition.DEFAULT_TASTE_RULES.find((r) => r.id === 'taste-writing-anti-slop')!;
  const distill = async (replies: string[]) => {
    const f = await fakeModel(replies);
    try {
      const out = await cognition.distillTasteFromCompareWithLLM({
        winner: 'a', userPrompt: '写一段产线周报总结', winnerExcerpt: '胜出', loserExcerpt: '落败', endpoint: f.endpoint,
      });
      return { out, bodies: f.bodies };
    } finally {
      f.close();
    }
  };
  const count = () => cognition.getCognitionSnapshot().tasteRules.length;

  it('相似度：无关规则接近 0，复述超过阈值', () => {
    const b = builtin().rule;
    assert.ok(cognition.tasteSimilarity(b, '结论里的金额统一用万元并保留一位小数，同比用百分点而不是百分比。') < 0.1);
    assert.ok(cognition.tasteSimilarity(b, '正文去除 AI 腔与空洞套话：直接切入主题，少用泛化排比，每段须带具体事实、数据或可执行动作。') >= cognition.TASTE_DUPLICATE_THRESHOLD);
    assert.equal(cognition.tasteSimilarity('', ''), 0);
  });

  it('近乎复述内置规范：不新增，返回 duplicate 与被复述的规则；A/B 选择仍记入历史', async () => {
    const before = count();
    const histBefore = cognition.getCognitionSnapshot().feedbackHistory.length;
    const { out } = await distill(['{"dimension":"writing","rule":"正文去除 AI 腔与空洞套话：直接切入主题，少用泛化排比，每段须带具体事实、数据或可执行动作。","antiPatterns":["综上所述"]}']);
    assert.equal(out.rule, null);
    assert.equal(out.skipped, 'duplicate');
    assert.equal(out.duplicateOf?.id, 'taste-writing-anti-slop');
    assert.equal(count(), before, '规则表不膨胀');
    assert.equal(cognition.getCognitionSnapshot().feedbackHistory.length, histBefore + 1);
    assert.equal(out.feedback.distilledRuleId, undefined, '没有产生规则就不关联规则 id');
  });

  const suggest = (rule: string) => distill([JSON.stringify({ dimension: 'charts', rule })]);
  const review = (id: string, include = '周报', exclude = '核账') =>
    cognition.reviewTasteCandidate(id, 'approve', include, exclude);

  it('并发反馈只保留一个候选，批准后按任务触发，停用恢复默认', async () => {
    const rule = '金额统一用万元并保留一位小数，同比用百分点。';
    const before = count();
    const blocks = (queryText: string) => cognition.buildCognitivePromptBlocks({ queryText });
    const original = blocks('产线周报');
    const both = await Promise.all([suggest(rule), suggest(rule)]);
    const out = both.find(r => !r.out.skipped)!.out;
    assert.equal(both.filter(r => r.out.skipped === 'duplicate').length, 1);
    assert.equal(out.rule, null);
    assert.equal(out.feedback.candidate?.status, 'pending');
    assert.equal(count(), before);
    assert.deepEqual(blocks('产线周报'), original);
    const id = out.feedback.id;
    assert.throws(() => review(id, '月报'));
    assert.throws(() => review(id, '周报', '产线'));
    assert.throws(() => review(id, '周报', ''));
    review(id);
    assert.throws(() => review(id));
    assert.equal(count(), before + 1);
    const snapshot = cognition.getCognitionSnapshot();
    const saved = snapshot.tasteRules.find(r => r.scope?.feedbackId === id)!;
    assert.ok(!snapshot.headerTasteRuleIds.includes(saved.id));
    for (const query of ['产线周报', '产线月报', '周报核账', '周报列出明细', '周报必须用元', '周报用柱状图展示', '周报附每张工单', '周报画趋势图']) {
      const result = blocks(query);
      for (const text of [result.stableHeader, result.tasteGateChecklist, cognition.buildDirectHeader(5000, query)]) {
        assert.equal(text.includes(rule), query === '产线周报', query);
      }
    }
    cognition.toggleOrUpdateTasteRule(saved.id, { enabled: false });
    assert.deepEqual(blocks('产线周报'), original);
    assert.equal((await suggest(rule)).out.skipped, 'duplicate');
    assert.equal(count(), before + 1);
  });

  it('异常结果不生成规则，忽略后不重复打扰，批准时重新检查冲突', async () => {
    const before = count();
    for (const invalid of ['坏响应', '{"rule":"有内容"}', '{"dimension":"charts","rule":"x","antiPatterns":[1]}']) {
      assert.equal((await distill([invalid])).out.skipped, 'invalid_output');
    }
    const rule = '工艺流程分步骤点亮当前工位与前后依赖';
    const { out } = await suggest(rule);
    cognition.reviewTasteCandidate(out.feedback.id, 'reject');
    assert.throws(() => review(out.feedback.id));
    assert.equal((await suggest(rule)).out.skipped, 'duplicate');
    assert.equal(count(), before);
    const manual = '优先以双栏短句比较本期与上期差异';
    const pending = await suggest(manual);
    cognition.upsertTasteRule({ dimension: 'charts', rule: manual, source: 'manual' });
    assert.throws(() => review(pending.out.feedback.id), /相似/);
    cognition.reviewTasteCandidate(pending.out.feedback.id, 'reject');
  });

  it('模型明确返回空 rule：no_new_preference，不落库', async () => {
    const before = count();
    const { out } = await distill(['{"dimension":"writing","rule":"","antiPatterns":[]}']);
    assert.equal(out.skipped, 'no_new_preference');
    assert.equal(out.rule, null);
    assert.equal(count(), before);
  });

  it('提示词里带上已启用规范，并要求只提炼新出现的偏好', async () => {
    const { bodies } = await distill(['{"dimension":"writing","rule":"","antiPatterns":[]}']);
    const sys = JSON.stringify(bodies[0].messages[0]);
    assert.match(sys, /已有规范/);
    assert.match(sys, /不要复述/);
    assert.ok(sys.includes('正文去 AI 腔'), '内置规范应出现在提示词里');
  });

  it('停用规范仍参与去重，反馈不能重新启用', async () => {
    cognition.toggleOrUpdateTasteRule('taste-writing-anti-slop', { enabled: false });
    try {
      const { out } = await distill(['{"dimension":"writing","rule":"正文去除 AI 腔与空洞套话：直接切入主题，少用泛化排比，每段须带具体事实、数据或可执行动作。","antiPatterns":[]}']);
      assert.equal(out.skipped, 'duplicate');
      assert.equal(out.rule, null);
    } finally {
      cognition.toggleOrUpdateTasteRule('taste-writing-anti-slop', { enabled: true });
    }
  });

  it('反馈历史滚动时保留待审，待审和已批准均有上限', async () => {
    const ids: string[] = [];
    for (const rule of ['蓝色标注目标线','柱形按数量降序','环形图标注分母','误差带采用阴影','负值保留符号','季度刻度用短名','图例贴近曲线','横轴注明时区']) {
      const { out } = await suggest(rule);
      assert.equal(out.feedback.candidate?.status, 'pending', rule);
      ids.push(out.feedback.id);
    }
    for (let i = 0; i < 41; i++) assert.equal((await suggest('节点对齐网格')).out.skipped, 'queue_full');
    assert.equal(cognition.getCognitionSnapshot().feedbackHistory.length, 40);
    for (const id of ids.slice(0, 7)) review(id);
    assert.throws(() => review(ids[7]), /8 条/);
    const gate = cognition.buildCognitivePromptBlocks({ queryText: '周报' }).tasteGateChecklist;
    assert.ok(gate.includes('蓝色标注目标线'));
    assert.ok(!gate.includes('柱形按数量降序'));
  });
});

it('模型收到一次画像，运行记录只含元数据，日常反馈不改写画像', async () => {
  const { invokeGatewayModel } = await import('../server/gateway.ts');
  const { withTrace } = await import('../server/observability.ts');
  const { detailLevels } = await import('../src/shared/writingCalibration.ts');
  const saved = cognition.saveWritingStyleProfile({ answers: Array(6).fill(0), reversed: Array(6).fill(false),
    detail: detailLevels[0], words: [], patterns: [] }, null, 1);
  const f = await fakeModel(['好', '{"dimension":"writing","rule":"重点放在交接人","antiPatterns":[]}']);
  const logs: string[] = [];
  const info = console.info;
  try {
    console.info = s => logs.push(String(s));
    const userPrompt = '写制造运营月报';
    await withTrace('writing-test', () => invokeGatewayModel({ endpoint: f.endpoint, tier: 'lightweight', systemInstruction: '写正文',
      writing: cognition.writingForCall(userPrompt, 'native'), messages: [{ role: 'user', text: userPrompt }] }));
    const sys = f.bodies[0].messages[0].content;
    assert.equal(sys.split('【写作偏好】').length, 2);
    assert.ok(sys.includes(saved.result.anchors[1].text));
    assert.ok(logs.some(l => l.includes(saved.revision) && l.includes(saved.result.anchors[1].id)));
    assert.ok(!logs.join('').includes(saved.result.anchors[1].text.slice(0, 15)));
    await cognition.distillTasteFromCompareWithLLM({ userPrompt, winner: 'a', winnerExcerpt: '甲', loserExcerpt: '乙', endpoint: f.endpoint });
    assert.deepEqual(cognition.getWritingStyleProfile(), saved);
  } finally {
    console.info = info;
    f.close();
    cognition.changeWritingStyle(saved.revision, null);
  }
});

it('四种格式共用分章写作，只有正文有偏好，隔离执行完全排除', async () => {
  const { writeChapters } = await import('../server/exec/chapterWriter.ts');
  const { detailLevels } = await import('../src/shared/writingCalibration.ts');
  const saved = cognition.saveWritingStyleProfile({ answers: Array(6).fill(0), reversed: Array(6).fill(false),
    detail: detailLevels[0], words: [], patterns: [] }, null);
  try {
    for (const format of ['markdown', 'html', 'docx', 'pptx', 'isolated'] as const) {
      const f = await fakeModel([JSON.stringify({ title: '周报', outline: [{ heading: '产量' }, { heading: '质量' }] }),
        '计划完成。\n> 结论：无需加班', '质量合格。\n> 结论：无需返工', '{"skip":true}']);
      const events: any[] = [];
      try {
        await writeChapters({
          plan: { format: format === 'isolated' ? 'markdown' : format, words: 2000, chapterWords: 1000, minChapters: 2, maxChapters: 2, deep: false, visual: false },
          prompt: '写周报', docs: [], isolated: format === 'isolated', settings: { lightweight: f.endpoint } as never,
          context: '', emit: e => events.push(e), record: () => {}, remaining: () => 80000,
        });
        assert.ok(events.some(e => e.type === 'artifact'), format);
        const calls = f.bodies.map(b => b.messages[0].content.includes('【写作偏好】'));
        assert.equal(calls[0], false);
        assert.equal(calls.filter(Boolean).length, format === 'isolated' ? 0 : 2, format);
      } finally { f.close(); }
    }
  } finally { cognition.changeWritingStyle(saved.revision, null); }
});

it('普通会话做班前会简报时，模型收到一次结构指令，隔离会话不带画像', async () => {
  const { runHarnessSession } = await import('../server/harness.ts');
  const { detailLevels, writingQuestions } = await import('../src/shared/writingCalibration.ts');
  const f = await fakeModel(['已完成']);
  const saved = cognition.saveWritingStyleProfile({ answers: Array(6).fill(0), reversed: Array(6).fill(false),
    detail: detailLevels[0], words: [], patterns: [] }, null);
  try {
    for (const isolated of [false, true]) {
      f.bodies.length = 0;
      await runHarnessSession({
        prompt: '做班前会简报。计划 1000 件，完成 800 件。生成可下载的指定格式文件。',
        history: [], enterpriseAssets: isolated ? 'none' : 'auto',
        settings: { lightweight: f.endpoint, escalation: f.endpoint, maxSteps: 2, sqlErrorThreshold: 2, autoEscalate: false, disableDag: true },
        emit: () => {},
      });
      const system = f.bodies.at(-1).messages[0].content;
      for (const request of f.bodies.slice(0, -1)) assert.doesNotMatch(request.messages[0].content, /【写作偏好】/);
      assert.equal(system.split('【写作偏好】').length - 1, isolated ? 0 : 1);
      assert.equal(system.includes(writingQuestions.find(q => q.axis === 'layout')!.options[0].instruction), !isolated);
    }
  } finally {
    f.close();
    cognition.changeWritingStyle(saved.revision, null);
  }
});

it('逐条确认，同范围合并预览不写入，过期确认拒绝，替代保留编号', async () => {
  const old = { key: '交班时间', scope: 'workbook', scopeRef: '甲', content: '早班八点交班' };
  const next = { ...old, content: '晚班六点交班' };
  assert.throws(() => cognition.saveMemoryCandidates([old, next]));
  const id = cognition.saveMemoryCandidates([old])[0].entry.id;
  assert.equal(cognition.saveMemoryCandidates([{ ...old, scopeRef: '乙' }])[0].action, 'created');
  assert.throws(() => cognition.saveMemoryCandidates([next]));
  const f = await fakeModel(['{"content":"早班八点、晚班六点交班"}']);
  try {
    const review = await cognition.previewMemory([next], true, f.endpoint);
    assert.equal(review.existing?.id, id);
    assert.equal(cognition.getCognitionSnapshot().memories.find(m => m.id === id)?.content, old.content);
    const saved = cognition.saveMemoryCandidates([next], { ...review, mode: 'merge' });
    assert.equal('content' in saved[0].entry && saved[0].entry.content, '早班八点、晚班六点交班');
    assert.throws(() => cognition.saveMemoryCandidates([next], { ...review, mode: 'replace' }));
    const latest = await cognition.previewMemory([next], false, f.endpoint);
    const replaced = cognition.saveMemoryCandidates([next], { ...latest, mode: 'replace' });
    assert.equal(replaced[0].entry.id, id);
    assert.equal('content' in replaced[0].entry && replaced[0].entry.content, next.content);
  } finally { f.close(); }
});

describe('普通会话认知提炼', () => {
  const evidence = { durable: true, loss: '下次交接会遗漏关键检查项', impact: '下次交接时会提醒核对编号' };
  const detect = async (userPrompt: string, memories: unknown[]) => {
    const f = await fakeModel([JSON.stringify({ memories })]);
    try {
      return (await cognition.detectMemoryCandidatesWithLLM({ userPrompt, assistantReply: '收到', endpoint: f.endpoint })).candidates;
    } finally { f.close(); }
  };

  it('临时要求、无依据、无具体收益、同主题重复均不增加候选', async () => {
    const item = { ...evidence, category: 'principle', key: '交接检查', content: '交接时总要核对编号', quote: '交接时总要核对编号' };
    assert.deepEqual(await detect('只处理今天的问题', [item]), []);
    assert.deepEqual(await detect(item.quote, [{ ...item, impact: '更好' }, { ...item, durable: false }]), []);
    assert.deepEqual(await detect('仅本次核对编号', [{ ...item, quote: '仅本次核对编号' }]), []);
    assert.equal((await detect(item.quote, [item, item])).length, 1);
    for (const quote of ['本轮项目代号 LX-013', '本会话代号为 RZ-431']) {
      assert.deepEqual(await detect(quote, [{ ...item, quote }]), []);
    }
    assert.deepEqual(await detect(item.quote, [{ ...item, impact: item.content }]), []);
    assert.deepEqual(await detect(item.quote, [{ ...item, impact: '以后分析时会更好地服务用户。' }]), []);
    const quote = '公司制度规定临时工不计入正式员工人数';
    assert.equal((await detect(quote, [{ ...item, quote, key: '正式员工口径', category: 'metric_def',
      content: '正式员工人数不含临时工。', impact: '统计正式员工时排除临时工。' }])).length, 1);
  });

  it('身份替代仅生成待审提案，重复提案被过滤，批准后才生效', async () => {
    const quote = '以后请作为车间安全顾问协作';
    const item = { ...evidence, quote, category: 'identity', key: '协作角色', content: '车间安全顾问' };
    const old = cognition.getCognitionSnapshot().soul.identity;
    const candidates = await detect(quote, [item]);
    assert.equal(candidates[0].category, 'identity');
    const review = await cognition.previewMemory(candidates, false, { provider: 'custom', modelId: 'unused' });
    assert.equal(review.existing?.content, old);
    const saved = cognition.saveMemoryCandidates(candidates, { ...review, mode: 'replace' })[0];
    assert.equal(saved.action, 'proposed');
    assert.equal(cognition.getCognitionSnapshot().soul.identity, old);
    assert.deepEqual(await detect(quote, [item]), []);
    assert.equal(cognition.decideSoulProposal(saved.entry.id, 'approved').soul.identity, item.content);
  });

  it('输出品味按维度匹配并合并，保留原规则编号', async () => {
    const quote = '以后演示文稿扉页固定标注车间编号';
    const item = { ...evidence, quote, category: 'slides', key: '扉页格式', content: quote };
    const candidates = await detect(quote, [item]);
    const saved = cognition.saveMemoryCandidates(candidates)[0];
    assert.deepEqual(await detect(quote, [item]), []);
    const next = [{ ...item, content: quote + '和班次' }];
    const f = await fakeModel([JSON.stringify({ content: next[0].content })]);
    try {
      const review = await cognition.previewMemory(next, true, f.endpoint);
      assert.equal(review.existing?.id, saved.entry.id);
      cognition.saveMemoryCandidates(next, { ...review, mode: 'merge' });
      assert.equal(cognition.getCognitionSnapshot().tasteRules.find(r => r.id === saved.entry.id)?.rule, next[0].content);
    } finally { f.close(); }
  });

  it('全局词条另行确认，合并保留别名，替代清除旧别名，客户冲突禁止写入', async () => {
    const glossary = await import('../server/meeting/glossary.ts');
    const quote = '二厂是苏州制造基地的通用简称';
    const item = { ...evidence, quote, category: 'term', key: '苏州制造基地', content: '二厂' };
    const candidates = await detect(quote, [item]);
    const f = await fakeModel([]);
    try {
      const review = await cognition.previewMemory(candidates, false, f.endpoint);
      const saved = cognition.saveMemoryCandidates(candidates, { ...review, mode: 'create' })[0];
      assert.equal(saved.action, 'pending');
      assert.equal(glossary.getEffectiveEntries().length, 0);
      glossary.confirmGlossaryEntry(saved.entry.id);
      const next = [{ ...item, content: '南厂' }];
      const merge = await cognition.previewMemory(next, true, f.endpoint);
      assert.equal(merge.merged, '二厂、南厂');
      cognition.saveMemoryCandidates(next, { ...merge, mode: 'merge' });
      const replacement = [{ ...item, content: '苏厂' }];
      const replace = await cognition.previewMemory(replacement, false, f.endpoint);
      cognition.saveMemoryCandidates(replacement, { ...replace, mode: 'replace' });
      assert.deepEqual(glossary.getEffectiveEntries()[0].aliases, ['苏厂']);
      glossary.upsertGlossaryEntry({ customerId: 'a', term: '上海基地', aliases: ['沪厂'] });
      assert.throws(() => cognition.saveMemoryCandidates([{ ...item, content: '沪厂' }]), /已指向/);
    } finally { f.close(); }
  });
});

describe('#468 第二轮：同模型结构化提炼与脱敏过滤诊断', () => {
  const entry = (quote: string, category: string, key: string, content: string) => ({
    quote, key, content, category, durable: true, scope: 'global',
    loss: '后续跨期分析会出现口径偏差', impact: '下次制作月度简报时按此规则核对结果。',
  });
  const run = async (userPrompt: string, items: unknown[], first?: string) => {
    const reply = JSON.stringify({ memories: items });
    const f = await fakeModel(first === undefined ? [reply] : [first, reply]);
    try {
      const result = await cognition.detectMemoryCandidatesWithLLM({
        userPrompt, assistantReply: '收到', endpoint: { ...f.endpoint, provider: 'local', modelId: 'qwen4-35b-a3b' },
      });
      return { ...result, bodies: f.bodies };
    } finally { f.close(); }
  };

  it('跟随系统轻量档模型和地址，不覆盖提供商或改写原配置', () => {
    const endpoint = { provider: 'local', modelId: 'custom-small', baseUrl: 'http://localhost:9999/v1', thinking: 'default' } as const;
    assert.deepEqual(cognition.cognitionEndpoint(endpoint), { ...endpoint, thinking: 'off' });
    assert.equal(endpoint.thinking, 'default');
    const cloud = { provider: 'gemini', modelId: 'configured' } as const;
    assert.deepEqual(cognition.cognitionEndpoint(cloud), cloud);
  });

  it('本地请求带结构约束，格式错误仅同模型重试一次，模型主动不提取单独标记', async () => {
    for (const [text, reason] of [['', 'empty'], ['{"memories":[', 'invalid_json'], ['{"memories":{}}', 'invalid_shape']]) {
      const result = await run('今天有什么新闻？', [], text);
      assert.deepEqual(result.diagnostics.attempts, [reason, 'model_none']);
      assert.equal(result.bodies.length, 2);
      for (const body of result.bodies) {
        assert.equal(body.model, 'qwen4-35b-a3b');
        assert.equal(body.response_format.type, 'json_object');
        assert.equal(body.response_format.schema.properties.memories.maxItems, 2);
        assert.equal(body.tools, undefined);
        assert.equal(body.temperature, 0);
      }
    }
    const valid = await run('今天有什么新闻？', [], '<think>{"x":1}</think>\n```json\n{"memories":[]}\n```');
    assert.deepEqual(valid.diagnostics.attempts, ['model_none']);
    assert.equal(valid.bodies.length, 1);
  });

  it('提炼器仅在有原话支持时修正财年和幻灯片子类，不因命中关键词凭空添加', async () => {
    const a = '公司财年固定从每年七月开始';
    const b = '以后管理层幻灯片标题采用结论句';
    const c = '每次审阅必须核对资料';
    const result = await run([a,b,c].join('。'), [entry(a,'fact','财年定义',a), entry(b,'writing','标题风格',b), entry(c,'principle','审阅',c)]);
    assert.deepEqual(result.candidates.map(m => m.category), ['metric_def', 'slides']);
    assert.deepEqual(result.diagnostics.corrections, ['metric_def','slides']);
    assert.equal(result.diagnostics.filtered.limit, 1);
    assert.equal((await run(a, [])).candidates.length, 0);
  });

  it('通用别名方向可纠正，不收猜测、客户专属映射和证据外的别名', async () => {
    const q = '东楼是东区研发中心的通用简称';
    const proposed = entry(q, 'term', '东楼', '东区研发中心');
    const result = await run(q, [proposed]);
    assert.equal(result.candidates[0].key, '东区研发中心');
    assert.equal(result.candidates[0].content, '东楼');
    assert.deepEqual(result.diagnostics.corrections, ['alias_direction']);
    for (const prefix of ['可能', '仅限这个客户，', '不要记住这条：']) {
      assert.equal((await run(prefix + q, [proposed])).candidates.length, 0);
    }
    assert.equal((await run(q, [{ ...proposed, content: '另一家工厂' }])).diagnostics.filtered.alias_evidence, 1);
  });

  it('过滤原因不带原文、模型未知枚举、词条和工作簿名', async () => {
    const q = '以后每周都核查合同 SECRET7788';
    const proposed = entry(q, 'principle', 'SECRET7788', q);
    for (const [input, reason] of [
      [{ ...proposed, category: 'SECRET7788' }, 'invalid_category'],
      [{ ...proposed, quote: '伪造的证据' }, 'quote_mismatch'],
      [{ ...proposed, durable: false }, 'not_durable'],
      [{ ...proposed, impact: q }, 'weak_impact'],
      [{ ...proposed, loss: '' }, 'weak_loss'],
      [{ ...proposed, scope: 'workbook' }, 'invalid_scope'],
    ] as const) {
      const result = await run(q, [input]);
      assert.equal(result.diagnostics.filtered[reason], 1);
      assert.equal(result.candidates.length, 0);
      assert.ok(!JSON.stringify(result.diagnostics).includes('SECRET7788'));
    }
    const result = await run('请翻译：“' + q + '”', [proposed]);
    assert.equal(result.diagnostics.filtered.temporary, 1);
  });
});

describe('#468 第三轮：只校正有证据的候选', () => {
  const make = (quote: string, category: string, key: string, content = quote) => ({
    key, content, category, quote, scope: 'global', durable: true,
    loss: '以后交接记录可能与统一规则不符', impact: '后续交接时会按该规则核对并标出偏差。',
  });
  async function replay(userPrompt: string, memories: unknown[]) {
    const f = await fakeModel([JSON.stringify({ memories })]);
    try {
      const result = await cognition.detectMemoryCandidatesWithLLM({
        userPrompt, assistantReply: '收到', endpoint: { ...f.endpoint, provider: 'local', modelId: 'qwen3.8-9b' },
      });
      assert.equal(f.bodies.length, 1);
      assert.equal(f.bodies[0].model, 'qwen3.8-9b');
      return result;
    } finally { f.close(); }
  }

  it('C18：只为本工作区明确长期身份归一 workspace，保留适用范围和审批', async () => {
    const q = '从今以后你在本工作区的长期角色是我的制造质量审查顾问。';
    const raw = { ...make(q, 'identity', '长期角色', '制造质量审查顾问'), scope: 'workspace' };
    const before = cognition.getCognitionSnapshot().soul.identity;
    const { candidates, diagnostics } = await replay(q, [raw]);
    assert.deepEqual(diagnostics.corrections, ['workspace_identity']);
    assert.equal(candidates[0].content, '仅限本工作区：制造质量审查顾问');
    for (const other of ['以后请担任某个项目的顾问', '以后在其他工作区担任顾问', '仅限这张表，以后你是顾问']) {
      assert.equal((await replay(other, [{ ...raw, quote: other }])).candidates.length, 0);
    }
    assert.equal((await replay(q, [{ ...raw, scope: 'workbook' }])).diagnostics.filtered.invalid_scope, 1);
    const f = await fakeModel([]);
    try {
      const review = await cognition.previewMemory(candidates, false, f.endpoint);
      const saved = cognition.saveMemoryCandidates(candidates, { ...review, mode: 'replace' })[0];
      assert.equal(saved.action, 'proposed');
      assert.equal(cognition.getCognitionSnapshot().soul.identity, before);
      cognition.decideSoulProposal(saved.entry.id, 'rejected');
    } finally { f.close(); }
  });

  it('C11/C23/C24/C25：从原话判方向，括号、并列、反写都归到同一标准名', async () => {
    for (const [quote, full, short, kind] of [
      ['我们所有会议里，三厂都是东区制造基地的通用简称。', '东区制造基地', '三厂', 'term'],
      ['在我们公司所有会议中，物控台是物料控制平台的通用简称。', '物料控制平台', '物控台', 'system'],
      ['公司所有会议里，生产计划部统一简称为生计部。', '生产计划部', '生计部', 'department'],
      ['在全厂会议中，北线一直是北区装配一线的通用简称。', '北区装配一线', '北线', 'line'],
    ]) {
      for (const [key, content] of [[full, short], [short, full], [full, full + '、' + short],
        [short, full + '（' + short + '）'], [full, full + '(' + short + ')']]) {
        const r = await replay(quote, [make(quote, 'term', key, content)]);
        assert.deepEqual(r.candidates.map(c => [c.key, c.content, c.category]), [[full, short, kind]]);
        assert.ok(r.candidates[0].impact?.includes('“' + short + '”将标注为“' + full + '”'));
      }
    }
  });

  it('方向不明、否定、双向矛盾、客户限定、未核实名字和伪造引文均舍弃', async () => {
    for (const q of ['北线、北区装配一线是两个简称', '北线不是北区装配一线的简称',
      '北线是北区装配一线的简称，北区装配一线是北线的简称', '北线可能是北区装配一线的简称']) {
      assert.equal((await replay(q, [make(q, 'line', '北线', '北区装配一线')])).candidates.length, 0);
    }
    const q = '北线是北区装配一线的通用简称';
    const item = make(q, 'line', '北线', '北区装配一线');
    assert.equal((await replay('仅限这个客户，' + q, [item])).diagnostics.filtered.temporary, 1);
    assert.equal((await replay(q, [{ ...item, content: '北区装配一线（未提供名）' }])).diagnostics.filtered.alias_evidence, 1);
    assert.equal((await replay('请复述一个简称', [item])).diagnostics.filtered.quote_mismatch, 1);
    assert.equal((await replay(q, [])).diagnostics.attempts[0], 'model_none');
  });

  it('C09/C20–C22/C40/C41：纠正输出品味、准则和口径，不改变补货偏好或临时任务', async () => {
    for (const [q, input, expected] of [
      ['以后凡是引用未经核实的数据，你必须明确标出未经核实，不得作为定论。', 'principle', 'boundary'],
      ['我所有的周报都固定先写本周结论，再写风险与行动项。', 'preference', 'writing'],
      ['以后做趋势图，纵轴一律带计量单位并标明数据来源。', 'writing', 'charts'],
      ['以后交付的 HTML 看板都用浅色背景，筛选栏固定在顶部。', 'preference', 'html_ui'],
      ['公司制度规定临时工不计入正式员工人数，以后人力报表都按此统计。', 'fact', 'metric_def'],
      ['以后做管理层 PPT 时，每页只写一个核心判断。', 'preference', 'slides'],
      ['以后安排补货时我一律优先保障安全库存，再考虑压低采购成本。', 'preference', 'preference'],
    ]) {
      const r = await replay('这次先输出文字摘要。' + q, [make(q, input, '规则')]);
      assert.deepEqual(r.candidates.map(c => c.category), [expected]);
      assert.equal((await replay('仅这次，' + q, [make(q, input, '规则')])).candidates.length, 0);
    }
  });

  it('词典字段包装仅在两名称和原话方向都得到验证时还原', async () => {
    const q = '星调一直是星港调度平台的通用简称';
    for (const content of [q, '星调：星港调度平台', '星港调度平台（简称：星调）']) {
      const r = await replay(q, [make(q, 'term', '系统简称', content)]);
      assert.deepEqual(r.candidates.map(c => [c.key, c.content]), [['星港调度平台', '星调']]);
    }
    for (const content of ['星调', '星调：星港平台', '星调：星港调度平台（错误扩写）']) {
      assert.equal((await replay(q, [make(q, 'term', '系统简称', content)])).candidates.length, 0);
    }
  });

  it('工作簿限定不允许扩大、无绑定拒绝，检索不按文件名片段匹配', async () => {
    const q = '仅限当前工作簿，以后合格率统一按总件数计算';
    const item = make(q, 'metric_def', '检验专用口径');
    assert.equal((await replay(q, [item])).diagnostics.filtered.invalid_scope, 1);
    const f = await fakeModel([JSON.stringify({ memories: [item] })]);
    try {
      const r = await cognition.detectMemoryCandidatesWithLLM({
        userPrompt: q, assistantReply: '', endpoint: f.endpoint, workbookName: '检验.xlsx',
      });
      assert.deepEqual(r.diagnostics.corrections, ['workbook_scope']);
      assert.equal(r.candidates[0].scopeRef, '检验.xlsx');
      assert.throws(() => cognition.saveMemoryCandidates([{ ...r.candidates[0], scope: 'global' }]));
      cognition.saveMemoryCandidates(r.candidates);
      const context = (workbookName?: string) => cognition.buildCognitivePromptBlocks({ queryText: item.key, workbookName }).dynamicMemoryBlock;
      assert.ok(context('检验.xlsx').includes(item.key));
      assert.ok(!context('其他检验.xlsx').includes(item.key));
      assert.ok(!context().includes(item.key));
    } finally { f.close(); }
  });

  it('周期起点不补终点，其他虚构数值在标题、正文和改善说明中均拦截', async () => {
    const q = '公司会计年度固定从每年8月6日起算。';
    const r = await replay(q, [make(q, 'metric_def', '会计周期', '会计年度从8月6日至次年8月5日')]);
    assert.equal(r.candidates[0].content, q);
    assert.deepEqual(r.diagnostics.corrections, ['period_quote']);
    assert.ok(!JSON.stringify(r.candidates).includes('8月5日'));
    const period = '会计年度固定从五月开始';
    const ok = await replay(period, [{ ...make(period, 'metric_def', '会计周期'), impact: '下次年度汇总按5月分段。' }]);
    assert.equal(ok.candidates.length, 1);
    assert.deepEqual(ok.diagnostics.corrections, []);
    const rule = '以后缺料率统一以有效订单为分母。';
    for (const field of ['key', 'content', 'impact']) {
      const item = { ...make(rule, 'metric_def', '缺料率'), [field]: '超过12%即报警' };
      assert.equal((await replay(rule, [item])).diagnostics.filtered.unsupported_detail, 1);
    }
    assert.equal((await replay(q, [])).candidates.length, 0);
  });

  it('独立简称和当前文件只约束可选字段，临时、歧义与无依据扩写不放行', async () => {
    for (const [q, key, alias] of [
      ['集团所有会议里，灰仓都是北岸备件中心的通用简称。', '北岸备件中心', '灰仓'],
      ['仓储服务部统一简称为仓服。', '仓储服务部', '仓服'],
      ['有人猜测仓储服务部统一简称为仓服。', '', ''],
      ['仅限当前工作簿，长期用发货件数作为分母。', '', ''],
    ]) {
      const f = await fakeModel(['{"memories":[]}']);
      try {
        const r = await cognition.detectMemoryCandidatesWithLLM({ userPrompt: q, assistantReply: '答'.repeat(2000),
          workbookName: '局部.xlsx', endpoint: { ...f.endpoint, provider: 'local' } });
        assert.equal(r.candidates.length, 0);
        assert.equal(f.bodies.length, 1);
        const array = f.bodies[0].response_format.schema.properties.memories;
        assert.ok(!array.minItems);
        const props = array.items.properties;
        assert.deepEqual(props.key.enum, key ? [key] : undefined);
        assert.deepEqual(props.content.enum, alias ? [alias] : undefined);
        if (q.includes('工作簿')) assert.deepEqual(props.scope.enum, ['workbook']);
        assert.ok(!JSON.stringify(f.bodies[0].messages).includes('答'.repeat(481)));
      } finally { f.close(); }
    }
    const q = '本工作簿今后统计迟交量按明细行计算';
    const r = await replay(q, [make(q, 'metric_def', '迟交量', '所有工作簿都按明细行计算')]);
    assert.equal(r.diagnostics.filtered.invalid_scope, 1);
  });

  it('C43 分区各自允许空，拒绝合并陈述，不对空结果补提', async () => {
    const a = make('公司财年固定从七月开始', 'metric_def', '财年起点');
    const b = make('以后所有柱状图都必须从零刻度起画', 'charts', '柱状图');
    const userPrompt = a.quote + '。' + b.quote;
    for (const presentation of [[b], []]) {
      const f = await fakeModel([JSON.stringify({ business: [a], presentation })]);
      try {
        const r = await cognition.detectMemoryCandidatesWithLLM({ userPrompt, assistantReply: '',
          endpoint: { ...f.endpoint, provider: 'local' } });
        assert.equal(f.bodies.length, 1);
        assert.deepEqual(f.bodies[0].response_format.schema.required, ['business', 'presentation']);
        assert.equal(r.candidates.length, 1 + presentation.length);
      } finally { f.close(); }
    }
    assert.equal((await replay(userPrompt, [make(userPrompt, 'charts', '混合规则')])).diagnostics.filtered.mixed_claim, 1);
    assert.equal((await replay(userPrompt, [])).candidates.length, 0);
  });

  it('C43：独立口径和图表两条均保留，不重复、不补齐、不写库', async () => {
    const a = make('公司财年固定从七月开始', 'fact', '财年起点');
    const b = make('以后所有柱状图都必须从零刻度起画', 'preference', '柱状图');
    const prompt = a.quote + '。' + b.quote + '。';
    const before = cognition.getCognitionSnapshot();
    const r = await replay(prompt, [b, a]);
    assert.deepEqual(r.candidates.map(c => c.category), ['charts', 'metric_def']);
    assert.deepEqual((await replay(prompt, [a])).candidates.map(c => c.category), ['metric_def']);
    const partial = await replay(prompt, [a, { ...b, loss: '' }]);
    assert.equal(partial.candidates.length, 1);
    assert.equal(partial.diagnostics.filtered.weak_loss, 1);
    assert.equal((await replay(prompt, [a, a])).diagnostics.filtered.duplicate, 1);
    assert.deepEqual(cognition.getCognitionSnapshot(), before);
  });
});

it('逐条确认，同范围合并预览不写入，过期确认拒绝，替代保留编号', async () => {
  const old = { key: '交班时间', scope: 'workbook', scopeRef: '甲', content: '早班八点交班' };
  const next = { ...old, content: '晚班六点交班' };
  assert.throws(() => cognition.saveMemoryCandidates([old, next]));
  const id = cognition.saveMemoryCandidates([old])[0].entry.id;
  assert.equal(cognition.saveMemoryCandidates([{ ...old, scopeRef: '乙' }])[0].action, 'created');
  assert.throws(() => cognition.saveMemoryCandidates([next]));
  const f = await fakeModel(['{"content":"早班八点、晚班六点交班"}']);
  try {
    const review = await cognition.previewMemory([next], true, f.endpoint);
    assert.equal(review.existing?.id, id);
    assert.equal(cognition.getCognitionSnapshot().memories.find(m => m.id === id)?.content, old.content);
    const saved = cognition.saveMemoryCandidates([next], { ...review, mode: 'merge' });
    assert.equal('content' in saved[0].entry && saved[0].entry.content, '早班八点、晚班六点交班');
    assert.throws(() => cognition.saveMemoryCandidates([next], { ...review, mode: 'replace' }));
    const latest = await cognition.previewMemory([next], false, f.endpoint);
    const replaced = cognition.saveMemoryCandidates([next], { ...latest, mode: 'replace' });
    assert.equal(replaced[0].entry.id, id);
    assert.equal('content' in replaced[0].entry && replaced[0].entry.content, next.content);
  } finally { f.close(); }
});

describe('普通会话认知提炼', () => {
  const evidence = { durable: true, loss: '下次交接会遗漏关键检查项', impact: '下次交接时会提醒核对编号' };
  const detect = async (userPrompt: string, memories: unknown[]) => {
    const f = await fakeModel([JSON.stringify({ memories })]);
    try {
      return (await cognition.detectMemoryCandidatesWithLLM({ userPrompt, assistantReply: '收到', endpoint: f.endpoint })).candidates;
    } finally { f.close(); }
  };

  it('临时要求、无依据、无具体收益、同主题重复均不增加候选', async () => {
    const item = { ...evidence, category: 'principle', key: '交接检查', content: '交接时总要核对编号', quote: '交接时总要核对编号' };
    assert.deepEqual(await detect('只处理今天的问题', [item]), []);
    assert.deepEqual(await detect(item.quote, [{ ...item, impact: '更好' }, { ...item, durable: false }]), []);
    assert.deepEqual(await detect('仅本次核对编号', [{ ...item, quote: '仅本次核对编号' }]), []);
    assert.equal((await detect(item.quote, [item, item])).length, 1);
    for (const quote of ['本轮项目代号 LX-013', '本会话代号为 RZ-431']) {
      assert.deepEqual(await detect(quote, [{ ...item, quote }]), []);
    }
    assert.deepEqual(await detect(item.quote, [{ ...item, impact: item.content }]), []);
    assert.deepEqual(await detect(item.quote, [{ ...item, impact: '以后分析时会更好地服务用户。' }]), []);
    const quote = '公司制度规定临时工不计入正式员工人数';
    assert.equal((await detect(quote, [{ ...item, quote, key: '正式员工口径', category: 'metric_def',
      content: '正式员工人数不含临时工。', impact: '统计正式员工时排除临时工。' }])).length, 1);
  });

  it('身份替代仅生成待审提案，重复提案被过滤，批准后才生效', async () => {
    const quote = '以后请作为车间安全顾问协作';
    const item = { ...evidence, quote, category: 'identity', key: '协作角色', content: '车间安全顾问' };
    const old = cognition.getCognitionSnapshot().soul.identity;
    const candidates = await detect(quote, [item]);
    assert.equal(candidates[0].category, 'identity');
    const review = await cognition.previewMemory(candidates, false, { provider: 'custom', modelId: 'unused' });
    assert.equal(review.existing?.content, old);
    const saved = cognition.saveMemoryCandidates(candidates, { ...review, mode: 'replace' })[0];
    assert.equal(saved.action, 'proposed');
    assert.equal(cognition.getCognitionSnapshot().soul.identity, old);
    assert.deepEqual(await detect(quote, [item]), []);
    assert.equal(cognition.decideSoulProposal(saved.entry.id, 'approved').soul.identity, item.content);
  });

  it('输出品味按维度匹配并合并，保留原规则编号', async () => {
    const quote = '以后演示文稿扉页固定标注车间编号';
    const item = { ...evidence, quote, category: 'slides', key: '扉页格式', content: quote };
    const candidates = await detect(quote, [item]);
    const saved = cognition.saveMemoryCandidates(candidates)[0];
    assert.deepEqual(await detect(quote, [item]), []);
    const next = [{ ...item, content: quote + '和班次' }];
    const f = await fakeModel([JSON.stringify({ content: next[0].content })]);
    try {
      const review = await cognition.previewMemory(next, true, f.endpoint);
      assert.equal(review.existing?.id, saved.entry.id);
      cognition.saveMemoryCandidates(next, { ...review, mode: 'merge' });
      assert.equal(cognition.getCognitionSnapshot().tasteRules.find(r => r.id === saved.entry.id)?.rule, next[0].content);
    } finally { f.close(); }
  });

  it('全局词条另行确认，合并保留别名，替代清除旧别名，客户冲突禁止写入', async () => {
    const glossary = await import('../server/meeting/glossary.ts');
    const quote = '二厂是苏州制造基地的通用简称';
    const item = { ...evidence, quote, category: 'term', key: '苏州制造基地', content: '二厂' };
    const candidates = await detect(quote, [item]);
    const f = await fakeModel([]);
    try {
      const review = await cognition.previewMemory(candidates, false, f.endpoint);
      const saved = cognition.saveMemoryCandidates(candidates, { ...review, mode: 'create' })[0];
      assert.equal(saved.action, 'pending');
      assert.equal(glossary.getEffectiveEntries().length, 0);
      glossary.confirmGlossaryEntry(saved.entry.id);
      const next = [{ ...item, content: '南厂' }];
      const merge = await cognition.previewMemory(next, true, f.endpoint);
      assert.equal(merge.merged, '二厂、南厂');
      cognition.saveMemoryCandidates(next, { ...merge, mode: 'merge' });
      const replacement = [{ ...item, content: '苏厂' }];
      const replace = await cognition.previewMemory(replacement, false, f.endpoint);
      cognition.saveMemoryCandidates(replacement, { ...replace, mode: 'replace' });
      assert.deepEqual(glossary.getEffectiveEntries()[0].aliases, ['苏厂']);
      glossary.upsertGlossaryEntry({ customerId: 'a', term: '上海基地', aliases: ['沪厂'] });
      assert.throws(() => cognition.saveMemoryCandidates([{ ...item, content: '沪厂' }]), /已指向/);
    } finally { f.close(); }
  });
});

describe('#468 第二轮：同模型结构化提炼与脱敏过滤诊断', () => {
  const entry = (quote: string, category: string, key: string, content: string) => ({
    quote, key, content, category, durable: true, scope: 'global',
    loss: '后续跨期分析会出现口径偏差', impact: '下次制作月度简报时按此规则核对结果。',
  });
  const run = async (userPrompt: string, items: unknown[], first?: string) => {
    const reply = JSON.stringify({ memories: items });
    const f = await fakeModel(first === undefined ? [reply] : [first, reply]);
    try {
      const result = await cognition.detectMemoryCandidatesWithLLM({
        userPrompt, assistantReply: '收到', endpoint: { ...f.endpoint, provider: 'local', modelId: 'qwen4-35b-a3b' },
      });
      return { ...result, bodies: f.bodies };
    } finally { f.close(); }
  };

  it('跟随系统轻量档模型和地址，不覆盖提供商或改写原配置', () => {
    const endpoint = { provider: 'local', modelId: 'custom-small', baseUrl: 'http://localhost:9999/v1', thinking: 'default' } as const;
    assert.deepEqual(cognition.cognitionEndpoint(endpoint), { ...endpoint, thinking: 'off' });
    assert.equal(endpoint.thinking, 'default');
    const cloud = { provider: 'gemini', modelId: 'configured' } as const;
    assert.deepEqual(cognition.cognitionEndpoint(cloud), cloud);
  });

  it('本地请求带结构约束，格式错误仅同模型重试一次，模型主动不提取单独标记', async () => {
    for (const [text, reason] of [['', 'empty'], ['{"memories":[', 'invalid_json'], ['{"memories":{}}', 'invalid_shape']]) {
      const result = await run('今天有什么新闻？', [], text);
      assert.deepEqual(result.diagnostics.attempts, [reason, 'model_none']);
      assert.equal(result.bodies.length, 2);
      for (const body of result.bodies) {
        assert.equal(body.model, 'qwen4-35b-a3b');
        assert.equal(body.response_format.type, 'json_object');
        assert.equal(body.response_format.schema.properties.memories.maxItems, 2);
        assert.equal(body.tools, undefined);
        assert.equal(body.temperature, 0);
      }
    }
    const valid = await run('今天有什么新闻？', [], '<think>{"x":1}</think>\n```json\n{"memories":[]}\n```');
    assert.deepEqual(valid.diagnostics.attempts, ['model_none']);
    assert.equal(valid.bodies.length, 1);
  });

  it('提炼器仅在有原话支持时修正财年和幻灯片子类，不因命中关键词凭空添加', async () => {
    const a = '公司财年固定从每年七月开始';
    const b = '以后管理层幻灯片标题采用结论句';
    const c = '每次审阅必须核对资料';
    const result = await run([a,b,c].join('。'), [entry(a,'fact','财年定义',a), entry(b,'writing','标题风格',b), entry(c,'principle','审阅',c)]);
    assert.deepEqual(result.candidates.map(m => m.category), ['metric_def', 'slides']);
    assert.deepEqual(result.diagnostics.corrections, ['metric_def','slides']);
    assert.equal(result.diagnostics.filtered.limit, 1);
    assert.equal((await run(a, [])).candidates.length, 0);
  });

  it('通用别名方向可纠正，不收猜测、客户专属映射和证据外的别名', async () => {
    const q = '东楼是东区研发中心的通用简称';
    const proposed = entry(q, 'term', '东楼', '东区研发中心');
    const result = await run(q, [proposed]);
    assert.equal(result.candidates[0].key, '东区研发中心');
    assert.equal(result.candidates[0].content, '东楼');
    assert.deepEqual(result.diagnostics.corrections, ['alias_direction']);
    for (const prefix of ['可能', '仅限这个客户，', '不要记住这条：']) {
      assert.equal((await run(prefix + q, [proposed])).candidates.length, 0);
    }
    assert.equal((await run(q, [{ ...proposed, content: '另一家工厂' }])).diagnostics.filtered.alias_evidence, 1);
  });

  it('过滤原因不带原文、模型未知枚举、词条和工作簿名', async () => {
    const q = '以后每周都核查合同 SECRET7788';
    const proposed = entry(q, 'principle', 'SECRET7788', q);
    for (const [input, reason] of [
      [{ ...proposed, category: 'SECRET7788' }, 'invalid_category'],
      [{ ...proposed, quote: '伪造的证据' }, 'quote_mismatch'],
      [{ ...proposed, durable: false }, 'not_durable'],
      [{ ...proposed, impact: q }, 'weak_impact'],
      [{ ...proposed, loss: '' }, 'weak_loss'],
      [{ ...proposed, scope: 'workbook' }, 'invalid_scope'],
    ] as const) {
      const result = await run(q, [input]);
      assert.equal(result.diagnostics.filtered[reason], 1);
      assert.equal(result.candidates.length, 0);
      assert.ok(!JSON.stringify(result.diagnostics).includes('SECRET7788'));
    }
    const result = await run('请翻译：“' + q + '”', [proposed]);
    assert.equal(result.diagnostics.filtered.temporary, 1);
  });
});

describe('#468 第三轮：只校正有证据的候选', () => {
  const make = (quote: string, category: string, key: string, content = quote) => ({
    key, content, category, quote, scope: 'global', durable: true,
    loss: '以后交接记录可能与统一规则不符', impact: '后续交接时会按该规则核对并标出偏差。',
  });
  async function replay(userPrompt: string, memories: unknown[]) {
    const f = await fakeModel([JSON.stringify({ memories })]);
    try {
      const result = await cognition.detectMemoryCandidatesWithLLM({
        userPrompt, assistantReply: '收到', endpoint: { ...f.endpoint, provider: 'local', modelId: 'qwen3.8-9b' },
      });
      assert.equal(f.bodies.length, 1);
      assert.equal(f.bodies[0].model, 'qwen3.8-9b');
      return result;
    } finally { f.close(); }
  }

  it('R5 财年不补推截止日期，单独核验日期、原文范围与改善说明', async () => {
    const quote = '公司财年固定从每年8月15日开始';
    const base = make(quote, 'metric_def', '财年起点');
    for (const field of ['content', 'key', 'impact']) {
      const item = { ...base, [field]: quote + '，至次年8月14日结束' };
      assert.equal((await replay(quote, [item])).diagnostics.filtered.unsupported_date, 1);
    }
    assert.equal((await replay(quote, [base])).candidates.length, 1);
    const full = quote + '，至次年8月14日结束';
    assert.equal((await replay(full, [make(full,'metric_def','财年区间')])).candidates.length, 1);
  });

  it('R5 词典两字段都可含括注和关系，未给出的字仍不能补写', async () => {
    const q = '公司所有会议里，南区维修部统一简称为南维。';
    for (const key of ['南区维修部（简称：南维）', '南维→南区维修部', '南区维修部统一简称为南维']) {
      const result = await replay(q, [make(q,'department',key,'南维')]);
      assert.deepEqual(result.candidates.map(c => [c.key,c.content]), [['南区维修部','南维']]);
    }
    for (const key of ['南区维修部（简称：南维组）','南区维修部（已停用）','南区维护部']) {
      assert.equal((await replay(q, [make(q,'department',key,'南维')])).candidates.length, 0);
    }
  });

  it('R5 明确日程、取舍、准则和工作簿公式按上下文审核，合法空结果只调一次', async () => {
    const f = await fakeModel(['{"memories":[]}']);
    try {
      for (const userPrompt of ['车间固定每周五核对在制品','以后排程一律优先瓶颈工序','今后讨论方案始终先说明依据','仅限本工作簿，以后良率按良品除以投入数']) {
        const r = await cognition.detectMemoryCandidatesWithLLM({ userPrompt, workbookName:'试算.xlsx', assistantReply:'', endpoint:f.endpoint });
        assert.deepEqual(r.diagnostics.attempts,['model_none']);
        assert.equal(r.candidates.length,0);
      }
      assert.equal(f.bodies.length,4);
      for (const b of f.bodies.slice(0,3)) assert.match(b.messages[0].content,/按未来任务判断/);
      assert.match(f.bodies[3].messages[0].content,/已绑定工作簿/);
    } finally { f.close(); }
  });

  it('C18：只为本工作区明确长期身份归一 workspace，保留适用范围和审批', async () => {
    const q = '从今以后你在本工作区的长期角色是我的制造质量审查顾问。';
    const raw = { ...make(q, 'identity', '长期角色', '制造质量审查顾问'), scope: 'workspace' };
    const before = cognition.getCognitionSnapshot().soul.identity;
    const { candidates, diagnostics } = await replay(q, [raw]);
    assert.deepEqual(diagnostics.corrections, ['workspace_identity']);
    assert.equal(candidates[0].content, '仅限本工作区：制造质量审查顾问');
    for (const other of ['以后请担任某个项目的顾问', '以后在其他工作区担任顾问', '仅限这张表，以后你是顾问']) {
      assert.equal((await replay(other, [{ ...raw, quote: other }])).candidates.length, 0);
    }
    assert.equal((await replay(q, [{ ...raw, scope: 'workbook' }])).diagnostics.filtered.invalid_scope, 1);
    const f = await fakeModel([]);
    try {
      const review = await cognition.previewMemory(candidates, false, f.endpoint);
      const saved = cognition.saveMemoryCandidates(candidates, { ...review, mode: 'replace' })[0];
      assert.equal(saved.action, 'proposed');
      assert.equal(cognition.getCognitionSnapshot().soul.identity, before);
      cognition.decideSoulProposal(saved.entry.id, 'rejected');
    } finally { f.close(); }
  });

  it('C11/C23/C24/C25：从原话判方向，括号、并列、反写都归到同一标准名', async () => {
    for (const [quote, full, short, kind] of [
      ['我们所有会议里，三厂都是东区制造基地的通用简称。', '东区制造基地', '三厂', 'term'],
      ['在我们公司所有会议中，物控台是物料控制平台的通用简称。', '物料控制平台', '物控台', 'system'],
      ['公司所有会议里，生产计划部统一简称为生计部。', '生产计划部', '生计部', 'department'],
      ['在全厂会议中，北线一直是北区装配一线的通用简称。', '北区装配一线', '北线', 'line'],
    ]) {
      for (const [key, content] of [[full, short], [short, full], [full, full + '、' + short],
        [short, full + '（' + short + '）'], [full, full + '(' + short + ')']]) {
        const r = await replay(quote, [make(quote, 'term', key, content)]);
        assert.deepEqual(r.candidates.map(c => [c.key, c.content, c.category]), [[full, short, kind]]);
        assert.ok(r.candidates[0].impact?.includes('“' + short + '”将标注为“' + full + '”'));
      }
    }
  });

  it('方向不明、否定、双向矛盾、客户限定、未核实名字和伪造引文均舍弃', async () => {
    for (const q of ['北线、北区装配一线是两个简称', '北线不是北区装配一线的简称',
      '北线是北区装配一线的简称，北区装配一线是北线的简称', '北线可能是北区装配一线的简称']) {
      assert.equal((await replay(q, [make(q, 'line', '北线', '北区装配一线')])).candidates.length, 0);
    }
    const q = '北线是北区装配一线的通用简称';
    const item = make(q, 'line', '北线', '北区装配一线');
    assert.equal((await replay('仅限这个客户，' + q, [item])).diagnostics.filtered.temporary, 1);
    assert.equal((await replay(q, [{ ...item, content: '北区装配一线（未提供名）' }])).diagnostics.filtered.alias_evidence, 1);
    assert.equal((await replay('请复述一个简称', [item])).diagnostics.filtered.quote_mismatch, 1);
    assert.equal((await replay(q, [])).diagnostics.attempts[0], 'model_none');
  });

  it('C09/C20–C22/C40/C41：纠正输出品味、准则和口径，不改变补货偏好或临时任务', async () => {
    for (const [q, input, expected] of [
      ['以后凡是引用未经核实的数据，你必须明确标出未经核实，不得作为定论。', 'principle', 'boundary'],
      ['我所有的周报都固定先写本周结论，再写风险与行动项。', 'preference', 'writing'],
      ['以后做趋势图，纵轴一律带计量单位并标明数据来源。', 'writing', 'charts'],
      ['以后交付的 HTML 看板都用浅色背景，筛选栏固定在顶部。', 'preference', 'html_ui'],
      ['公司制度规定临时工不计入正式员工人数，以后人力报表都按此统计。', 'fact', 'metric_def'],
      ['以后做管理层 PPT 时，每页只写一个核心判断。', 'preference', 'slides'],
      ['以后安排补货时我一律优先保障安全库存，再考虑压低采购成本。', 'preference', 'preference'],
    ]) {
      const r = await replay('这次先输出文字摘要。' + q, [make(q, input, '规则')]);
      assert.deepEqual(r.candidates.map(c => c.category), [expected]);
      assert.equal((await replay('仅这次，' + q, [make(q, input, '规则')])).candidates.length, 0);
    }
  });

  it('词典字段包装仅在两名称和原话方向都得到验证时还原', async () => {
    const q = '星调一直是星港调度平台的通用简称';
    for (const content of [q, '星调：星港调度平台', '星港调度平台（简称：星调）']) {
      const r = await replay(q, [make(q, 'term', '系统简称', content)]);
      assert.deepEqual(r.candidates.map(c => [c.key, c.content]), [['星港调度平台', '星调']]);
    }
    for (const content of ['星调', '星调：星港平台', '星调：星港调度平台（错误扩写）']) {
      assert.equal((await replay(q, [make(q, 'term', '系统简称', content)])).candidates.length, 0);
    }
  });

  it('工作簿限定不允许扩大、无绑定拒绝，检索不按文件名片段匹配', async () => {
    const q = '仅限当前工作簿，以后合格率统一按总件数计算';
    const item = make(q, 'metric_def', '检验专用口径');
    assert.equal((await replay(q, [item])).diagnostics.filtered.invalid_scope, 1);
    const f = await fakeModel([JSON.stringify({ memories: [item] })]);
    try {
      const r = await cognition.detectMemoryCandidatesWithLLM({
        userPrompt: q, assistantReply: '', endpoint: f.endpoint, workbookName: '检验.xlsx',
      });
      assert.deepEqual(r.diagnostics.corrections, ['workbook_scope']);
      assert.equal(r.candidates[0].scopeRef, '检验.xlsx');
      assert.throws(() => cognition.saveMemoryCandidates([{ ...r.candidates[0], scope: 'global' }]));
      cognition.saveMemoryCandidates(r.candidates);
      const context = (workbookName?: string) => cognition.buildCognitivePromptBlocks({ queryText: item.key, workbookName }).dynamicMemoryBlock;
      assert.ok(context('检验.xlsx').includes(item.key));
      assert.ok(!context('其他检验.xlsx').includes(item.key));
      assert.ok(!context().includes(item.key));
    } finally { f.close(); }
  });

  it('C43 分区各自允许空，拒绝合并陈述，不对空结果补提', async () => {
    const a = make('公司财年固定从七月开始', 'metric_def', '财年起点');
    const b = make('以后所有柱状图都必须从零刻度起画', 'charts', '柱状图');
    const userPrompt = a.quote + '。' + b.quote;
    for (const presentation of [[b], []]) {
      const f = await fakeModel([JSON.stringify({ business: [a], presentation })]);
      try {
        const r = await cognition.detectMemoryCandidatesWithLLM({ userPrompt, assistantReply: '',
          endpoint: { ...f.endpoint, provider: 'local' } });
        assert.equal(f.bodies.length, 1);
        assert.deepEqual(f.bodies[0].response_format.schema.required, ['business', 'presentation']);
        assert.equal(r.candidates.length, 1 + presentation.length);
      } finally { f.close(); }
    }
    assert.equal((await replay(userPrompt, [make(userPrompt, 'charts', '混合规则')])).diagnostics.filtered.mixed_claim, 1);
    assert.equal((await replay(userPrompt, [])).candidates.length, 0);
  });

  it('C43：独立口径和图表两条均保留，不重复、不补齐、不写库', async () => {
    const a = make('公司财年固定从七月开始', 'fact', '财年起点');
    const b = make('以后所有柱状图都必须从零刻度起画', 'preference', '柱状图');
    const prompt = a.quote + '。' + b.quote + '。';
    const before = cognition.getCognitionSnapshot();
    const r = await replay(prompt, [b, a]);
    assert.deepEqual(r.candidates.map(c => c.category), ['charts', 'metric_def']);
    assert.deepEqual((await replay(prompt, [a])).candidates.map(c => c.category), ['metric_def']);
    const partial = await replay(prompt, [a, { ...b, loss: '' }]);
    assert.equal(partial.candidates.length, 1);
    assert.equal(partial.diagnostics.filtered.weak_loss, 1);
    assert.equal((await replay(prompt, [a, a])).diagnostics.filtered.duplicate, 1);
    assert.deepEqual(cognition.getCognitionSnapshot(), before);
  });
});
