/**
 * POST /api/ab/judge 的入参校验：旧版"从两侧输入反推实验定义"的回退已删除，
 * 现在没有有效的对照变量（experiment）就直接 400，不会走到任何模型调用。
 *
 * 这里只测"请求被拒绝"的几条路径：它们都在调用评审模型之前返回，所以不需要假模型端点，
 * 也不会产生真实调用与费用。校验顺序（和 server/appRoutes.ts 一致）：
 *   实验定义 → 视角口径只适用于提示词 → 评审模型 → 对比内容。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { registerApiRoutes } from '../server/appRoutes.ts';

describe('POST /api/ab/judge 入参校验', () => {
  const origCwd = process.cwd();
  let dir = '';
  let server: import('node:http').Server;
  let url = '';

  before(async () => {
    // 路由注册会引用若干按 cwd 落盘的单例，切到临时目录，避免碰到仓库根目录的运行时文件
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abjudge-'));
    process.chdir(dir);
    const router = express.Router();
    registerApiRoutes(router);
    const app = express();
    app.use(express.json());
    app.use(router);
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** 发一次评审请求，返回状态码与错误文案；调用方传入的 body 只覆盖需要的字段 */
  async function post(body: Record<string, unknown>): Promise<{ status: number; error: string }> {
    const res = await fetch(`${url}/api/ab/judge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as { error?: string };
    return { status: res.status, error: json.error ?? '' };
  }

  // 一份合法的实验定义：变量必须是已知值（这里用"模型"），其余字段会被规整成短文本
  const validExperiment = { variable: 'model', a: 'A 模型', b: 'B 模型', attributable: true };
  it("拒绝未确认的动态评测契约",async()=>{const {defaultContract}=await import("../src/shared/evaluation.ts"); const r=await post({experiment:validExperiment,contract:defaultContract("问题"),endpoint:{provider:"local",modelId:"demo"},userPrompt:"问题",sideA:{content:"A"},sideB:{content:"B"}}); assert.equal(r.status,400);assert.match(r.error,/确认/)});

  it('不带 experiment：400，且说明缺的是实验定义', async () => {
    const r = await post({ userPrompt: '问题', sideA: { content: 'a' }, sideB: { content: 'b' } });
    assert.equal(r.status, 400);
    assert.equal(r.error, '缺少有效的实验定义（对照变量），无法评审。');
  });

  it('experiment 的变量不是已知值：同样 400（不会把畸形输入带进提示词）', async () => {
    const r = await post({ experiment: { variable: '随便写的变量', a: 'x', b: 'y' }, userPrompt: '问题' });
    assert.equal(r.status, 400);
    assert.equal(r.error, '缺少有效的实验定义（对照变量），无法评审。');
  });

  it('experiment 不是对象（字符串、数字）：400', async () => {
    for (const experiment of ['model', 1, true]) {
      const r = await post({ experiment, userPrompt: '问题' });
      assert.equal(r.status, 400, `experiment=${JSON.stringify(experiment)}`);
    }
  });

  it('视角口径只适用于提示词对比：变量是模型时选视角口径被拒绝', async () => {
    const r = await post({ experiment: validExperiment, mode: 'perspective', userPrompt: '问题' });
    assert.equal(r.status, 400);
    assert.equal(r.error, '视角口径只适用于提示词对比。');
  });

  it('实验定义合法但没选评审模型：400', async () => {
    const r = await post({ experiment: validExperiment, userPrompt: '问题', sideA: { content: 'a' }, sideB: { content: 'b' } });
    assert.equal(r.status, 400);
    assert.equal(r.error, '请先选择评审模型。');
  });

  it('实验定义与评审模型都有，但缺对比内容：400', async () => {
    const r = await post({
      experiment: validExperiment,
      endpoint: { provider: 'local', modelId: 'any-model' },
      userPrompt: '问题',
    });
    assert.equal(r.status, 400);
    assert.equal(r.error, '缺少对比内容，无法评审。');
  });
});
