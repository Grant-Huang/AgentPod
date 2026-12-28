/**
 * 已配置外部世界时的路由（issue #122）：提问涉及具体产线 / 班次 / 工序等业务实体，必须查世界才能如实回答，
 * 不能交给没有工具面的 Direct——小模型会凭空编出 SQL 表与字段。规则是确定性的，不靠 Direct 自己判断。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { GatewaySettings, StreamEvent } from '../src/shared/types.ts';
import { DEFAULT_GATEWAY_SETTINGS } from '../src/shared/types.ts';
import { fastRoute } from '../server/exec/router.ts';
import { asksAboutPlantEntities } from '../server/world/planAnswer.ts';
import { resetWorldRegistryForTests } from '../server/world/config.ts';

process.env.AGENTPOD_TASKS_FILE = ''; // 测试不读写持久化文件
process.env.AGENTPOD_ROUTE_LOG_FILE = '';

/** 线上翻车的原句（部署实测）：不含「工单 / mes / 库存」等原有触发词 */
const ISSUE_PROMPT = 'LINE-A 产线 2030-01-02 的 WA-VMC-A 班次，人手怎么配、能不能满足需求 115 件？';

describe('fastRoute：已配置外部世界 + 业务实体 → native', () => {
  it('线上翻车的原句：配置了世界走 native，原因说明要查世界', () => {
    const r = fastRoute({ prompt: ISSUE_PROMPT, tables: [], docs: [], worldsConfigured: true });
    assert.equal(r?.target, 'native');
    assert.match(r?.reason ?? '', /外部世界/);
  });

  it('没有配置世界：规则不生效，行为与以前一致（交给 Direct 判定）', () => {
    assert.equal(fastRoute({ prompt: ISSUE_PROMPT, tables: [], docs: [] }), null);
    assert.equal(fastRoute({ prompt: ISSUE_PROMPT, tables: [], docs: [], worldsConfigured: false }), null);
  });

  it('不含具体对象的现场问法也走 native（"宁可慢不可错"）', () => {
    for (const p of ['今天一线的人手够不够', '这个班次的产能能不能满足计划', '哪条产线今天停机最多', '明天怎么排班']) {
      assert.equal(fastRoute({ prompt: p, tables: [], docs: [], worldsConfigured: true })?.target, 'native', p);
    }
  });

  it('“上一班”“我们工厂”是现场问题，同形的日常说法不算（#271 第 4 项）', () => {
    for (const p of ['今天和昨天的不良率有什么区别', '昨天不良率最高的是什么', '把今天各产线的停机情况查出来，再翻译成英文', '帮我把上一班各工序的产量翻译成英文表格', '帮我概括一下各产线今天的停机情况', '请帮我概括上一班的产量达成', '上一班的产量是多少，结果用英文怎么说', '为什么上一班的产量没有达成？', '为什么我们工厂上一班不良这么多？', '上一班的产量达成率是多少？', '上个班做了多少件', '过去24小时和今天的不良数量能对上吗', '当班不良有多少', '我们工厂今天做了多少件', '本厂昨天交付如何']) {
      assert.equal(fastRoute({ prompt: p, tables: [], docs: [], worldsConfigured: true })?.target, 'native', p);
    }
    for (const p of ['上一班车几点开', '这个药有什么不良反应', '上班路上听什么好', '上一班飞机晚点了', '本厂商的保修政策怎么写', '上个班级的同学聚会', '上一班火车几点', '上一班航班', '当班长要做什么', '当班主任累吗', '上个班主任是谁', '我的工厂模式代码怎么写', '日本厂有哪些', '不良品牌曝光', '翻译成英文：我们工厂上个月按时交付', '请翻译成英文：上一班产量 160 件', '次品和不良品的区别', '不良率的定义是什么', '请把下面这句话翻译成英文：上一班产量达成 95%', '我们厂长说要尽快达成共识，怎么回复他', '我们厂房租约什么时候交付', '银行业不良率为什么上升', '怎么清洗不良数据', '孩子的不良品行怎么纠正', '分析一下销售达成率为什么下降']) {
      assert.equal(asksAboutPlantEntities(p), false, p);
    }
  });

  it('纯概念解释且没有具体对象：不强制查世界', () => {
    for (const p of ['什么是节拍时间', '解释一下产能利用率', '为什么要做排班优化', '简述一下换型的意义']) {
      assert.equal(asksAboutPlantEntities(p), false, p);
      // 结果和没配置世界时完全一致：这条规则没有改变这类问题的去向
      assert.deepEqual(
        fastRoute({ prompt: p, tables: [], docs: [], worldsConfigured: true }),
        fastRoute({ prompt: p, tables: [], docs: [] }),
        p,
      );
    }
  });

  it('同样是解释开头，但带了具体对象：必须查世界', () => {
    assert.equal(asksAboutPlantEntities('解释一下 LINE-A 产线昨天的停机'), true);
    assert.equal(asksAboutPlantEntities('为什么 2030-01-02 的班次产能不够'), true);
  });

  it('和工厂现场无关的问题不受影响', () => {
    for (const p of ['随便聊聊最近的心情吧', '你好', '推荐一本关于管理的书', '帮我写一首关于春天的诗']) {
      const r = fastRoute({ prompt: p, tables: [], docs: [], worldsConfigured: true });
      assert.notEqual(r?.reason?.includes('外部世界'), true, p);
    }
  });

  it('原有的 Pi / 技能 / 载入表格规则优先级不变', () => {
    assert.equal(fastRoute({ prompt: '修复这个仓库里产线模块的 bug', tables: [], docs: [], worldsConfigured: true })?.target, 'pi');
    assert.equal(fastRoute({ prompt: ISSUE_PROMPT, tables: [], docs: [], customSkillHit: true, worldsConfigured: true })?.reason, '命中自定义技能触发词');
  });
});

describe('端到端：配置世界后，同一句话不再走 Direct 直答', () => {
  const origCwd = process.cwd();
  const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
  let dir = '';
  let server: http.Server;
  let calls = 0;
  let settings: GatewaySettings;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routeworld-'));
    process.chdir(dir);
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        calls++;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: '好的。' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    settings = { ...DEFAULT_GATEWAY_SETTINGS, lightweight: { provider: 'local', modelId: 'fake', baseUrl }, escalation: { provider: 'local', modelId: 'fake-big', baseUrl }, autoEscalate: false };
  });
  after(() => {
    process.chdir(origCwd);
    resetWorldRegistryForTests();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const run = async (conversationId: string) => {
    const { handleUserMessage } = await import('../server/exec/orchestrator.ts');
    const events: StreamEvent[] = [];
    calls = 0;
    await handleUserMessage({
      conversationId, messageId: `m_${Math.random()}`, prompt: ISSUE_PROMPT, history: [], settings, detach: false,
      emit: (e: StreamEvent) => events.push(e),
    } as never);
    return events;
  };

  it('没有配置世界：沿用以前的行为，交给 Direct 单次调用判定', async () => {
    resetWorldRegistryForTests(); // 当前目录没有世界配置
    const route = (await run('rw-none')).find((e) => e.type === 'direct_route') as { target: string; source: string };
    assert.equal(route.source, 'direct_model');
    assert.equal(route.target, 'complete');
  });

  it('配置了世界：规则直达 native，不经 Direct 的单次判定', async () => {
    fs.writeFileSync(path.join(dir, '.agentpod_worlds.json'), JSON.stringify({ worlds: [
      { id: 'w', label: '测试世界', type: 'mcp-world', command: process.execPath, args: [FAKE], env: { CARD: 'on' } },
    ] }));
    resetWorldRegistryForTests();
    const events = await run('rw-world');
    const route = events.find((e) => e.type === 'direct_route') as { target: string; source: string; reason: string };
    assert.equal(route.target, 'native');
    assert.equal(route.source, 'heuristic', '是规则直达，不是 Direct 自己判的');
    assert.match(route.reason, /外部世界/);
    assert.ok(events.some((e) => e.type === 'task_created'), '创建了带工具面的任务');
  });
});
