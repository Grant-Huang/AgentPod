/**
 * 生成文件任务的确定性兜底（issue #235 / #238 / #236）：
 *  - 任务被路由为“生成文件”却没有任何文件产出 → 判定失败，不能静默完成；
 *  - 回复正文里指向不存在产物的下载链接 → 流出前改写成“文件并未生成”；
 *  - HTML 里以 data:image/svg+xml 嵌入的图片 → 解码、净化、重新编码；坏的 base64 / 残缺 viewBox 退给模型重试。
 * 这些都由服务端代码执行，不靠提示词。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scrubDeadArtifactLinks } from '../server/artifactLinks.ts';
import { createArtifactFile } from '../server/artifacts.ts';
import { ARTIFACT_MISSING_MESSAGE, TaskManager } from '../server/exec/tasks.ts';
import type { AgentRunner, RunnerContext, RunnerResult } from '../server/exec/runner.ts';
import { sanitizeDataUriSvgs } from '../server/svgSanitize.ts';
import { SvgRejectedError } from '../src/shared/svgSanitize.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) { if (Date.now() - t0 > ms) throw new Error('等待超时'); await sleep(10); }
};

class Runner implements AgentRunner {
  readonly tier = 'native' as const;
  fn: (ctx: RunnerContext) => Promise<void>;
  constructor(fn: (ctx: RunnerContext) => Promise<void>) { this.fn = fn; }
  isAvailable() { return true; }
  async run(ctx: RunnerContext): Promise<RunnerResult> { await this.fn(ctx); return { outcome: 'completed' }; }
}
const input = () => ({ prompt: 'p', workbookId: undefined, docIds: [], history: [], settings: {} } as never);
const route = (intent: string) => ({ type: 'route', intent, tier: 'lightweight', provider: 'local', modelId: 'm', reason: 'r', matchedSkills: [], durationMs: 1 }) as never;

async function runTask(fn: (ctx: RunnerContext) => Promise<void>) {
  const m = new TaskManager({ file: null, getRunner: () => new Runner(fn) });
  const { task } = m.create({ conversationId: 'c', messageId: `m${Math.random()}`, prompt: 'p', tier: 'native', input: input() });
  await waitFor(() => ['completed', 'failed'].includes(m.get(task.taskId)!.state));
  return m.get(task.taskId)!;
}

describe('后置条件：生成文件的任务必须真有文件', () => {
  it('路由为 artifact_creation、只有正文没有产物 → failed，原因明确', async () => {
    const t = await runTask(async (ctx) => {
      ctx.emit(route('artifact_creation'));
      ctx.emit({ type: 'text_delta', delta: '```svg\n<svg/>\n```' });
    });
    assert.equal(t.state, 'failed');
    assert.equal(t.error, ARTIFACT_MISSING_MESSAGE);
  });

  it('路由为 artifact_creation 且产出了文件 → completed', async () => {
    const t = await runTask(async (ctx) => {
      ctx.emit(route('artifact_creation'));
      ctx.emit({ type: 'artifact', artifact: { artifactId: 'a1' } } as never);
    });
    assert.equal(t.state, 'completed');
  });

  it('其他路由没有产物不受影响', async () => {
    const t = await runTask(async (ctx) => {
      ctx.emit(route('general_qa'));
      ctx.emit({ type: 'text_delta', delta: '答案' });
    });
    assert.equal(t.state, 'completed');
  });

  it('已有错误事件时保留原错误，不被后置条件覆盖', async () => {
    const t = await runTask(async (ctx) => {
      ctx.emit(route('artifact_creation'));
      ctx.emit({ type: 'error', message: '模型调用失败' });
    });
    assert.equal(t.state, 'failed');
    assert.equal(t.error, '模型调用失败');
  });
});

describe('编造的下载链接', () => {
  const FAKE = '7f3a2c1e-0000-4000-8000-000000000000';
  const real = new Set(['real-id']);
  const exists = (id: string) => real.has(id);

  it('Markdown 链接指向不存在的产物 → 整段改写，保留链接文字，不留悬空括号', () => {
    const r = scrubDeadArtifactLinks(`请[下载图片](/api/artifacts/${FAKE}/download)。`, exists);
    assert.equal(r.removed, 1);
    assert.ok(!r.text.includes('/api/artifacts/'));
    assert.match(r.text, /下载图片（⚠ 文件并未生成/);
    assert.ok(!r.text.includes('()'));
  });

  it('裸链接与带站点前缀的链接同样处理', () => {
    const r = scrubDeadArtifactLinks(`a ${`https://x.example.com/api/artifacts/${FAKE}/download`} b /api/artifacts/zzz/download c`, exists);
    assert.equal(r.removed, 2);
    assert.ok(!r.text.includes('/api/artifacts/'));
  });

  it('真实存在的链接原样保留；没有链接的正文不动', () => {
    const ok = '[文件](/api/artifacts/real-id/download)';
    assert.deepEqual(scrubDeadArtifactLinks(ok, exists), { text: ok, removed: 0 });
    assert.deepEqual(scrubDeadArtifactLinks('没有链接', exists), { text: '没有链接', removed: 0 });
  });

  it('真假混合：只改写假的', () => {
    const r = scrubDeadArtifactLinks(`[好](/api/artifacts/real-id/download) [坏](/api/artifacts/${FAKE}/download)`, exists);
    assert.equal(r.removed, 1);
    assert.match(r.text, /\[好\]\(\/api\/artifacts\/real-id\/download\)/);
  });
});

describe('HTML 里的 data URI SVG（#236）', () => {
  const GOOD = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><rect x="0" y="0" width="400" height="200" fill="#2563eb"/><text x="10" y="30" font-size="16">中文</text></svg>';
  const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

  it('合法的 base64 SVG：净化后重新编码，仍是可解码的 UTF-8', () => {
    const r = sanitizeDataUriSvgs(`<img src="data:image/svg+xml;base64,${b64(GOOD)}">`);
    const m = /base64,([A-Za-z0-9+/=]+)/.exec(r.html)!;
    const svg = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(m[1], 'base64'));
    assert.match(svg, /viewBox="0 0 400 200"/);
    assert.match(svg, /中文/);
  });

  it('危险内容被白名单重建丢掉：脚本经 data URI 也带不过来', () => {
    const evil = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script></svg>';
    assert.throws(() => sanitizeDataUriSvgs(`<img src="data:image/svg+xml;base64,${b64(evil)}">`), SvgRejectedError);
  });

  it('base64 解出来不是合法 UTF-8 → 拒绝，并提示改用 svgs 占位符', () => {
    const bad = Buffer.from([0x3c, 0x73, 0x76, 0x67, 0xff, 0xfe, 0x3e]).toString('base64');
    assert.throws(
      () => sanitizeDataUriSvgs(`<img src="data:image/svg+xml;base64,${bad}">`),
      (e: unknown) => e instanceof SvgRejectedError && /UTF-8/.test(e.message) && /svgs/.test(e.message)
    );
  });

  it('viewBox 残缺（缺一项）→ 拒绝', () => {
    const noVb = GOOD.replace('viewBox="0 0 400 200"', 'viewBox="1200 0 600"');
    assert.throws(() => sanitizeDataUriSvgs(`<img src="data:image/svg+xml;base64,${b64(noVb)}">`), SvgRejectedError);
  });

  it('base64 字符非法 → 拒绝；百分号编码的 SVG 与 CSS url() 也被处理', () => {
    assert.throws(() => sanitizeDataUriSvgs('<img src="data:image/svg+xml;base64,@@@@">'), SvgRejectedError);
    const pct = encodeURIComponent(GOOD);
    const r = sanitizeDataUriSvgs(`<div style="background:url(data:image/svg+xml;utf8,${pct})"></div>`);
    assert.match(r.html, /data:image\/svg\+xml;base64,/);
  });

  it('没有 data URI SVG 的 HTML 原样返回', () => {
    const html = '<p>hi</p><img src="data:image/png;base64,AAAA">';
    assert.deepEqual(sanitizeDataUriSvgs(html), { html, warnings: [] });
  });

  it('createArtifactFile(html) 走这条校验：坏图抛错、好图入库', async () => {
    const bad = Buffer.from([0xff, 0xfe, 0xfd]).toString('base64');
    await assert.rejects(
      createArtifactFile({ format: 'html', title: 't', content: `<img src="data:image/svg+xml;base64,${bad}">` }),
      SvgRejectedError
    );
    const a = await createArtifactFile({ format: 'html', title: 't', content: `<img src="data:image/svg+xml;base64,${b64(GOOD)}">` });
    assert.equal(a.format, 'html');
  });
});
