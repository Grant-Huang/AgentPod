/**
 * 已载入表格/文档时的路由：Direct 单次调用既没有表内容也没有工具，不能让它自答。
 * 回归来源：9B 小模型在载入 7 张表的会话里把"分析使用模式和部门差异"判成"可直接回答"，
 * 凭 5 个表名编造了一整篇带数字的分析。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import type { StreamEvent } from '../src/shared/types.ts';
import { runDirect } from '../server/exec/direct.ts';
import { fastRoute } from '../server/exec/router.ts';

const tables: any[] = Array.from({ length: 7 }, (_, i) => ({ tableName: `表${i + 1}` }));
const docs: any[] = [{ fileName: 'a.docx' }];

describe('fastRoute：已载入表格 / 文档时默认 native', () => {
  it('线上翻车的几种问法（不含"这份/表格/数据/统计"等词）→ native', () => {
    for (const p of [
      '分析一下制枢的使用模式和部门、个人使用差异',
      '分析制枢的使用模式，以及部门、个人的使用差异',
      '各部门谁用得最少',
      '为什么设备部用得特别多',
      '解释一下使用差异',
      '概括一下主要问题',
      '帮我看看有什么异常',
    ]) {
      assert.equal(fastRoute({ prompt: p, tables, docs: [] })?.target, 'native', p);
    }
  });

  it('只载入文档时同样 native', () => {
    assert.equal(fastRoute({ prompt: '这里面提到了哪些风险点', tables: [], docs })?.target, 'native');
    assert.equal(fastRoute({ prompt: '简述一下', tables: [], docs })?.target, 'native');
  });

  it('明确不依赖数据的纯文本任务仍交给 Direct（返回 null，由 Direct 自行判定）', () => {
    for (const p of ['你好', '谢谢', '翻译：good morning', '润色这句话：我们明天开会', '改写成更正式的语气：快点交']) {
      assert.equal(fastRoute({ prompt: p, tables, docs: [] }), null, p);
    }
  });

  it('没有载入任何表格/文档时行为不变', () => {
    assert.equal(fastRoute({ prompt: '随便聊聊最近的心情吧', tables: [], docs: [] }), null);
    assert.equal(fastRoute({ prompt: '解释一下什么是 TCP 三次握手', tables: [], docs: [] })?.target, 'complete');
    assert.equal(fastRoute({ prompt: '你好', tables: [], docs: [] })?.target, 'complete');
  });

  it('更高优先级的规则不受影响：pi / 自定义技能 / DAG', () => {
    assert.equal(fastRoute({ prompt: '修复仓库里的登录 bug 并运行测试', tables, docs: [] })?.target, 'pi');
    assert.equal(fastRoute({ prompt: 'abc', tables, docs: [], dagHit: true })?.target, 'native');
  });
});

describe('Direct 提示：明确告知看不到表 / 文档内容', () => {
  async function systemPromptFor(tbls: any[], dcs: any[]): Promise<string> {
    let captured = '';
    const server = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        captured = JSON.parse(b).messages[0].content;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      await runDirect({
        prompt: '你好',
        history: [],
        settings: {
          lightweight: { provider: 'local', modelId: 'm', baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1` },
          escalation: { provider: 'local', modelId: 'm' },
          maxSteps: 4,
          sqlErrorThreshold: 2,
          autoEscalate: false,
        },
        tables: tbls,
        docs: dcs,
        allowRoute: true,
        emit: (_e: StreamEvent) => {},
        startedAt: Date.now(),
      });
    } finally {
      server.close();
    }
    return captured;
  }

  it('载入了表格/文档：提示里写明只有名称、看不到内容，涉及数据必须输出 fixed 或 workflow，禁止编造', async () => {
    const sys = await systemPromptFor(tables, docs);
    assert.match(sys, /看不到/);
    assert.match(sys, /fixed 或 workflow/);
    assert.match(sys, /绝不要.{0,6}编造/);
  });

  it('快速回答写出没有依据的工厂数值：接了业务系统就转给能查数的一层，没接照旧', async () => {
    let reply = '根据 MES 记录，KD-801 在库 140 件，KD-802 在库 160 件。';
    const server = http.createServer((req, res) => {
      req.resume().on('end', () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: reply } }] })); });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const model = { provider: 'local' as const, modelId: 'm', baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1` };
    const ask = (prompt: string, worlds: boolean) => runDirect({ prompt, history: [], tables: [], docs: [], allowRoute: false, worlds, startedAt: Date.now(), emit: () => {},
      settings: { lightweight: model, escalation: model, maxSteps: 4, sqlErrorThreshold: 2, autoEscalate: false } });
    try {
      assert.equal((await ask('这几个成品还剩多少', true)).target, 'native');
      assert.equal((await ask('这几个成品还剩多少', false)).target, 'complete');
      assert.equal((await ask('KD-801 在库 140 件，KD-802 在库 160 件，换个说法', true)).target, 'complete');
      reply = '我手上没有这几个批次的查询结果，请提供导出的数据。';
      assert.equal((await ask('这几个成品还剩多少', true)).target, 'native', '能查就不该向用户要');
      assert.equal((await ask('这几个成品还剩多少', false)).target, 'complete');
    } finally { server.close(); }
  });

  it('没有载入任何内容：不附加该警告', async () => {
    const sys = await systemPromptFor([], []);
    assert.doesNotMatch(sys, /看不到/);
  });
});
