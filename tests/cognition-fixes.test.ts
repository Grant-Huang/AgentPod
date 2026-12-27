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
      return await cognition.detectMemoryCandidatesWithLLM({ userPrompt: '问', assistantReply: '答', endpoint: f.endpoint });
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
    const reply = '```json\n{"memories":[{"key":"财年起始月","content":"财年从 4 月开始","category":"fact","scope":"global"}]}\n```';
    const before = cognition.getCognitionSnapshot().memories.length;
    const r = await run(reply);
    assert.equal(r.outcome, 'found');
    assert.equal(cognition.getCognitionSnapshot().memories.length, before, '识别阶段不写库');

    const saved = cognition.saveMemoryCandidates(r.candidates);
    assert.equal(saved[0].action, 'created');
    assert.equal(saved[0].entry.source, 'chat_extract');

    assert.equal((await run(reply)).outcome, 'nothing_to_save');
  });

  it('第一次坏输出、重试成功：按成功返回', async () => {
    const f = await fakeModel(['', '{"memories":[{"key":"汇报单位","content":"金额按万元汇报","category":"preference"}]}']);
    try {
      const r = await cognition.detectMemoryCandidatesWithLLM({ userPrompt: '问', assistantReply: '答', endpoint: f.endpoint });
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
