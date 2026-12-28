import { DagBudget, withDagBudget } from '../server/exec/dagBudget.ts';
/**
 * DAG 通用引擎 M3：script 节点（白名单脚本，0 Token）、map 节点（有限并发逐条处理）、运行参数。
 * 用内置的「长文档分段精读」DAG 端到端验证：整份文档都被读到，而不是只看前几千字。
 * 假模型端点按提示词内容应答，不访问网络。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import type { DagNodeSpec, GatewaySettings, StreamEvent, UploadedDocumentContext } from '../src/shared/types.ts';
import {
  applyDagParams,
  BUILT_IN_DAGS,
  defaultFallbackNodes,
  executeDagWorkflow,
  LONG_DOC_DIGEST_DAG_ID,
  matchDagForPrompt,
  resolveDagParams,
  sanitizeParams,
  validateScriptAndMapNodes,
} from '../server/dagEngine.ts';
import { getDagScript, MAX_MAP_ITEMS } from '../server/dagScripts.ts';

const mkDoc = (fileName: string, text: string, id = fileName): UploadedDocumentContext => ({
  docId: id, fileName, fileType: 'txt', sizeBytes: text.length, charCount: text.length,
  excerpt: text.slice(0, 40), fullText: text, uploadedAt: '2026-12-11T00:00:00.000Z',
});

/** 约 30k 字：头部、中部、尾部各有一个只出现一次的标记，用来验证"整份文档都被读到" */
function longText(): string {
  const paras: string[] = [];
  for (let i = 0; i < 60; i++) {
    let body = `第${i}节：这一节讨论现场流程的若干细节，包括交接、对账与例外处理的口径。`.repeat(14);
    if (i === 1) body += ' MARK-HEAD ';
    if (i === 30) body += ' MARK-MID ';
    if (i === 58) body += ' MARK-TAIL ';
    paras.push(body);
  }
  return paras.join('\n\n');
}

describe('运行参数', () => {
  const dag = BUILT_IN_DAGS.find((d) => d.id === LONG_DOC_DIGEST_DAG_ID)!;

  it('命中一个选项用它；没命中用默认；多个选项同时命中（有歧义）也回落默认，不猜', () => {
    assert.equal(resolveDagParams(dag, '请通读全文做详细总结')[0].value, 'detailed');
    assert.equal(resolveDagParams(dag, '请通读全文做详细总结')[0].source, 'prompt');
    assert.equal(resolveDagParams(dag, '通读全文总结')[0].value, 'brief');
    assert.equal(resolveDagParams(dag, '通读全文总结')[0].source, 'default');
    const ambiguous = resolveDagParams(dag, '要点式但要详细')[0];
    assert.equal(ambiguous.value, 'brief');
    assert.equal(ambiguous.source, 'default');
    // 默认值不是第一个选项时才能区分"回落默认"和"取第一个命中"
    const custom = { params: [{ id: 'k', label: 'K', default: 'b', options: [{ value: 'a', label: 'A', keywords: ['甲'] }, { value: 'b', label: 'B', keywords: ['乙'] }] }] };
    assert.equal(resolveDagParams(custom, '甲和乙都要')[0].value, 'b', '歧义 → 默认值，而不是第一个命中项');
    assert.equal(resolveDagParams(custom, '只要甲')[0].value, 'a');
  });

  it('applyDagParams：替换 {{id}}；未声明的占位符原样保留，便于发现拼写错误', () => {
    const p = resolveDagParams(dag, '详细');
    assert.equal(applyDagParams('风格：{{style}}，{{ style }}，{{typo}}', p), '风格：详细式（保留关键细节与数据），详细式（保留关键细节与数据），{{typo}}');
  });

  it('sanitizeParams：非法 id / 无选项的参数被丢弃；默认值不在选项里时取第一项', () => {
    const out = sanitizeParams([
      { id: '1bad', label: 'x', options: [{ value: 'a', label: 'A' }], default: 'a' },
      { id: 'empty', label: 'x', options: [], default: '' },
      { id: 'ok', label: '好', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], default: 'zzz' },
    ] as never);
    assert.deepEqual(out?.map((p) => [p.id, p.default]), [['ok', 'a']]);
  });
});

describe('script / map 节点的配置校验（错误直接报，不静默改写）', () => {
  const node = (over: Partial<DagNodeSpec>): DagNodeSpec => ({
    id: 'n', name: '节点', role: 'section_writer', description: 'd', tier: 'lightweight', promptTemplate: 'p', dependsOn: [], ...over,
  });

  it('脚本节点：没写脚本 / 引用未注册脚本 → 拒绝（脚本只能选白名单）', () => {
    assert.throws(() => validateScriptAndMapNodes([node({ role: 'script' })]), /必须指定 script/);
    assert.throws(() => validateScriptAndMapNodes([node({ role: 'script', script: 'rm_rf' })]), /未注册的脚本「rm_rf」/);
    assert.doesNotThrow(() => validateScriptAndMapNodes([node({ role: 'script', script: 'split_documents' })]));
  });

  it('map 节点：mapOver 必须是它依赖的脚本节点', () => {
    const split = node({ id: 'split', role: 'script', script: 'split_documents' });
    const llm = node({ id: 'llm', role: 'section_writer' });
    assert.throws(() => validateScriptAndMapNodes([split, node({ id: 'm', role: 'map' })]), /必须指定 mapOver/);
    assert.throws(() => validateScriptAndMapNodes([split, node({ id: 'm', role: 'map', mapOver: 'nope', dependsOn: ['split'] })]), /必须是工作流里的一个脚本节点/);
    assert.throws(() => validateScriptAndMapNodes([llm, node({ id: 'm', role: 'map', mapOver: 'llm', dependsOn: ['llm'] })]), /必须是工作流里的一个脚本节点/);
    assert.throws(() => validateScriptAndMapNodes([split, node({ id: 'm', role: 'map', mapOver: 'split', dependsOn: [] })]), /dependsOn 必须包含/);
    assert.doesNotThrow(() => validateScriptAndMapNodes([split, node({ id: 'm', role: 'map', mapOver: 'split', dependsOn: ['split'] })]));
  });

  it('节点缺失时的兜底沿用经典写作流程，而不是数组第一项（那是展示用的专用 DAG）', () => {
    const roles = defaultFallbackNodes().map((n) => n.role);
    assert.ok(roles.includes('section_writer') && roles.includes('budget_tracker'));
    assert.ok(!roles.includes('script') && !roles.includes('map'));
  });
});

describe('split_documents 脚本', () => {
  const run = (docs: UploadedDocumentContext[], args: Record<string, string | number> = {}) =>
    getDagScript('split_documents')!.run({ docs, prompt: '', args }) as { text: string; items: Array<{ text: string; title: string }>; notes: string[] };

  it('分段首尾相接、不丢不重：所有条目拼起来恰好是原文', () => {
    const text = longText();
    const r = run([mkDoc('长文.txt', text)]);
    assert.ok(r.items.length >= 4, `应切成多段，实际 ${r.items.length}`);
    assert.equal(r.items.map((i) => i.text).join(''), text);
  });

  it('总段数会超过上限时自动放大分段，而不是丢条目', () => {
    const docs = Array.from({ length: 8 }, (_, i) => mkDoc(`d${i}.txt`, longText().repeat(2), `doc${i}`));
    const total = docs.reduce((n, d) => n + d.charCount, 0);
    const r = run(docs);
    assert.ok(r.items.length <= MAX_MAP_ITEMS, `实际 ${r.items.length} 段`);
    assert.equal(r.items.reduce((n, i) => n + i.text.length, 0), total, '字数守恒，没有丢内容');
    assert.ok(r.notes.some((n) => /放大/.test(n)));
  });

  it('文档上传时已被截断 → 提示尾部不在范围内；没有文档 → 如实说明', () => {
    const r = run([mkDoc('超长.txt', `${longText()}\n\n...（文档较长，已截断保留前 80000 字符）`)]);
    assert.ok(r.notes.some((n) => /已被截断/.test(n)));
    assert.ok(!r.items.some((i) => i.text.includes('已截断保留')), '截断标记本身不进入条目');
    const empty = run([]);
    assert.deepEqual(empty.items, []);
    assert.match(empty.text, /没有载入文档/);
  });
});

describe('DAG 匹配：长文档精读', () => {
  const long = mkDoc('长文.txt', longText());
  it('文档够长且明确要"全文/整份"总结 → 命中；泛泛的"总结这份文档"、短文档、无文档都不触发', () => {
    assert.equal(matchDagForPrompt('请通读全文并总结', [], [long])?.id, LONG_DOC_DIGEST_DAG_ID);
    assert.equal(matchDagForPrompt('帮我总结整份文档的要点', [], [long])?.id, LONG_DOC_DIGEST_DAG_ID);
    assert.notEqual(matchDagForPrompt('总结这份文档', [], [long])?.id, LONG_DOC_DIGEST_DAG_ID);
    assert.notEqual(matchDagForPrompt('请通读全文并总结', [], [mkDoc('短.txt', '很短的文档。')])?.id, LONG_DOC_DIGEST_DAG_ID);
    assert.notEqual(matchDagForPrompt('请通读全文并总结', [], [])?.id, LONG_DOC_DIGEST_DAG_ID);
  });
});

// ───────────────────────── 端到端 ─────────────────────────

interface Fake {
  url: string;
  calls: Array<{ system: string; user: string }>;
  maxInFlight: () => number;
  close: () => void;
}

async function fake(respond: (system: string, user: string) => string | number, delayMs = 0): Promise<Fake> {
  const calls: Fake['calls'] = [];
  let inFlight = 0;
  let peak = 0;
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', async () => {
      const body = JSON.parse(b);
      const system = String(body.messages.find((m: any) => m.role === 'system')?.content ?? '');
      const user = String(body.messages.filter((m: any) => m.role === 'user').at(-1)?.content ?? '');
      calls.push({ system, user });
      inFlight++;
      peak = Math.max(peak, inFlight);
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      inFlight--;
      const out = respond(system, user);
      if (typeof out === 'number') {
        res.statusCode = out;
        res.end(JSON.stringify({ error: { message: 'boom' } }));
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: out } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as any).port}/v1`, calls, maxInFlight: () => peak, close: () => server.close() };
}

const settingsOf = (light: Fake, big: Fake): GatewaySettings => ({
  lightweight: { provider: 'local', modelId: 'light-m', baseUrl: light.url },
  escalation: { provider: 'local', modelId: 'big-m', baseUrl: big.url },
  maxSteps: 4, sqlErrorThreshold: 2, autoEscalate: false,
});

const digestOf = (user: string) => {
  const marks = ['MARK-HEAD', 'MARK-MID', 'MARK-TAIL'].filter((m) => user.includes(m));
  return marks.length ? `发现标记：${marks.join('、')}` : '本段未涉及';
};

describe('端到端：长文档分段精读 DAG', () => {
  const dag = BUILT_IN_DAGS.find((d) => d.id === LONG_DOC_DIGEST_DAG_ID)!;

  async function run(opts: { text?: string; prompt?: string; lightRespond?: (s: string, u: string) => string | number; delay?: number; signal?: AbortSignal } = {}) {
    const light = await fake(opts.lightRespond ?? ((_s, u) => digestOf(u)), opts.delay ?? 0);
    const big = await fake(() => '## 全文综述\n合并结果');
    const events: StreamEvent[] = [];
    try {
      await executeDagWorkflow({
        dag, prompt: opts.prompt ?? '请通读全文并总结', tables: [], docs: [mkDoc('长文.txt', opts.text ?? longText())], history: [],
        settings: settingsOf(light, big), emit: (e) => events.push(e), signal: opts.signal,
      });
    } finally {
      light.close();
      big.close();
    }
    return { events, light, big, peak: light.maxInFlight() };
  }

  it('长文汇总能核对跨片状态，即使每片摘要遗漏最后的修订', async () => {
    const { big } = await run({ text: '提交报告待办。' + longText() + '。报告已提交。最终确定延期三天。', lightRespond: () => '提交报告待办' });
    assert.match(big.calls[0].user, /状态变化候选原文/);
    assert.match(big.calls[0].user, /报告已提交/);
    assert.match(big.calls[0].user, /最终确定延期三天/);
  });

  it('map 预检拒绝无力覆盖的批次，正常预算下每次调用只结算一次', async () => {
    let remaining = 5000;
    let calls = 0;
    const budget = new DagBudget({
      remaining: () => remaining, charge: usage => { remaining -= usage.totalTokens; },
      extend: () => {}, stop: error => { throw error; },
    });
    await assert.rejects(withDagBudget(budget, () => run({
      lightRespond: () => { calls++; return 'x'; },
    })), /预计超出 Token 预算/);
    assert.equal(calls, 0);
    remaining = 80000;
    const { light, big, events } = await withDagBudget(budget, () => run());
    assert.equal(big.calls.length, 1);
    assert.equal(80000 - remaining, (light.calls.length + big.calls.length) * 15);
    assert.ok(events.some(e => e.type === 'step_done' && e.usage?.totalTokens === light.calls.length * 15));
  });

  it('整份文档都被读到：头/中/尾三个标记分别出现在不同分段的调用里，汇总节点看到全部摘要', async () => {
    const { light, big, events } = await run();
    const users = light.calls.map((c) => c.user);
    for (const m of ['MARK-HEAD', 'MARK-MID', 'MARK-TAIL']) {
      assert.ok(users.some((u) => u.includes(m)), `${m} 应被某个分段处理到`);
    }
    assert.ok(light.calls.length >= 4, '多段文档对应多次轻量调用');
    assert.equal(big.calls.length, 1, '汇总只调用一次强模型');
    const synthInput = big.calls[0].user;
    for (const m of ['MARK-HEAD', 'MARK-MID', 'MARK-TAIL']) assert.ok(synthInput.includes(m), `汇总输入里应有 ${m} 的摘要`);
    // 顺序保持：HEAD 在 MID 之前，MID 在 TAIL 之前
    assert.ok(synthInput.indexOf('MARK-HEAD') < synthInput.indexOf('MARK-MID'));
    assert.ok(synthInput.indexOf('MARK-MID') < synthInput.indexOf('MARK-TAIL'));
    assert.equal((events.at(-1) as any).type, 'done');
  });

  it('脚本节点不花 Token；map 节点有限并发（>1 且 ≤3）', async () => {
    const { events, peak } = await run({ delay: 60 });
    const stepDone = events.filter((e: any) => e.type === 'step_done') as any[];
    assert.match(stepDone[0].detail, /0 Token/);
    assert.equal(stepDone[0].usage, undefined);
    assert.ok(peak > 1, `应并发执行，实际峰值 ${peak}`);
    assert.ok(peak <= 3, `并发不应超过 3，实际峰值 ${peak}`);
  });

  it('运行参数：提问里写"详细"→ 每段提示词用详细式；默认用要点式；step_done 里说明参数来源', async () => {
    const detailed = await run({ prompt: '请通读全文并做详细总结' });
    assert.ok(detailed.light.calls.every((c) => c.system.includes('详细式')));
    const brief = await run({ prompt: '请通读全文并总结' });
    assert.ok(brief.light.calls.every((c) => c.system.includes('要点式')));
    const first = (detailed.events.filter((e: any) => e.type === 'step_done') as any[])[0];
    assert.match(first.detail, /输出风格=详细式.*（来自提问）/);
    assert.match(((brief.events.filter((e: any) => e.type === 'step_done') as any[])[0]).detail, /（默认）/);
  });

  it('某一段处理失败：只记录，其余照常；汇总节点被明确告知哪一段没覆盖', async () => {
    const { big, events } = await run({ lightRespond: (_s, u) => (u.includes('MARK-MID') ? 500 : digestOf(u)) });
    assert.match(big.calls[0].user, /该条处理失败/);
    assert.match(big.calls[0].user, /没有进入汇总/);
    assert.ok(big.calls[0].user.includes('MARK-TAIL'), '其他段不受影响');
    const mapDone = (events.filter((e: any) => e.type === 'step_done') as any[])[1];
    assert.match(mapDone.detail, /失败 1 个/);
    assert.equal((events.at(-1) as any).type, 'done');
  });

  it('用户取消：向上抛出，汇总不再调用，也不发 done', async () => {
    const ac = new AbortController();
    const light = await fake(() => {
      ac.abort(new Error('用户已停止'));
      return '摘要';
    });
    const big = await fake(() => '综述');
    const events: StreamEvent[] = [];
    try {
      await assert.rejects(() =>
        executeDagWorkflow({
          dag, prompt: '请通读全文并总结', tables: [], docs: [mkDoc('长文.txt', longText())], history: [],
          settings: settingsOf(light, big), emit: (e) => events.push(e), signal: ac.signal,
        })
      );
      assert.equal(big.calls.length, 0);
      assert.ok(!events.some((e) => e.type === 'done'));
    } finally {
      light.close();
      big.close();
    }
  });
});
