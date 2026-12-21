import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelObject, diagnostic } from '../server/exec/modelOutput.ts';
import { markdownChapter, writeChapters } from '../server/exec/chapterWriter.ts';
import { createServer } from 'node:http';
import { lectureTools } from '../server/exec/lectureTools.ts';
import { budgetFeedback } from '../server/exec/feedback.ts';

it('单对象容错不拼接多段数据，诊断不泄露正文', () => {
  const raw = '{"paragraphs":["' + '评'.repeat(1274) + '"]}';
  const noisy = raw + ' 以上是第一章';
  assert.equal(raw.length, 1293);
  assert.deepEqual(markdownChapter(noisy), JSON.parse(raw));
  assert.deepEqual(modelObject('\uFEFF说明\n```json\n{"a":["},]",],}\n```'), { a: ['},]'] });
  assert.throws(() => modelObject(raw + raw));
  assert.throws(() => modelObject(raw.slice(0, -1)));
  assert.throws(() => modelObject('[' + raw + ']'));
  assert.doesNotMatch(diagnostic(noisy, 'stop'), /第一章|评/);
});
it('Markdown 章节提取讲词、结论和流程', () => {
  assert.deepEqual(markdownChapter('讲词一\n\n讲词二\n> 结论：审计\n图示：取证 → 验证'), {
    paragraphs: ['讲词一', '讲词二'],
    takeaway: '审计',
    flow: ['取证', '验证'],
  });
});
it('图示行的常见写法都能识别，不足两步时原文保留', () => {
  const variants = [
    '**图示**：取证 → 验证',
    '**图示：** 取证 → 验证',
    '- 图示：取证 --> 验证',
    '> 图示：取证 ⟶ 验证',
    '### 图示要点：取证 => 验证',
    '【图示】：取证 —> 验证',
    '图示：\n\n1. 取证\n2. 验证',
    '图示：\n取证 → 验证',
  ];
  for (const v of variants) {
    const parsed = markdownChapter('讲词\n' + v + '\n> 结论：审计');
    assert.deepEqual(parsed, { paragraphs: ['讲词'], takeaway: '审计', flow: ['取证', '验证'] }, v);
  }
  assert.deepEqual(markdownChapter('讲词\n\n图示：只有一步'), {
    paragraphs: ['讲词', '图示：只有一步'],
    takeaway: '',
    flow: [],
  });
});
// 假模型服务：按顺序返回预置回复，用来验证缺图示时的修复与降级
async function runChapters(replies: { content: string; finish?: string }[]) {
  const requests: any[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      requests.push(JSON.parse(raw));
      const reply = replies[requests.length - 1];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ finish_reason: reply.finish ?? 'stop', message: { content: reply.content } }],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const events: any[] = [];
  const endpoint = {
    provider: 'custom',
    modelId: 'fake',
    baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
  };
  try {
    await writeChapters({
      plan: { format: 'html', maxChapters: 3, words: 2400, visual: true },
      prompt: '图文讲稿',
      docs: [],
      settings: { lightweight: endpoint } as never,
      context: '',
      emit: (e) => events.push(e),
      record: () => {},
      remaining: () => 80000,
    });
  } finally {
    server.close();
  }
  return { requests, events, text: events.find((e) => e.type === 'text_delta')?.delta as string };
}
const outlineReply = {
  content: JSON.stringify({ title: '测试', outline: [{ heading: '甲' }, { heading: '乙' }] }),
};
it('缺图示时修复一次，仍缺则保留正文并说明；修复被截断时沿用首版正文', async () => {
  const run = await runChapters([
    outlineReply,
    { content: '甲章首版' },
    { content: '甲章修复版' },
    { content: '乙章首版' },
    { content: '乙章修复被截', finish: 'length' },
  ]);
  assert.equal(run.requests.length, 5);
  assert.ok(run.events.some((e) => e.type === 'artifact'));
  assert.match(run.text, /第 1、2 章未能生成图示/);
  assert.match(run.events.find((e) => e.ok === false).detail, /输出上限 5800，图示字样无/);
});
it('首版和修复版都不可用时仍然失败', async () => {
  await assert.rejects(
    runChapters([outlineReply, { content: '截断', finish: 'length' }, { content: '截断', finish: 'length' }]),
    /截断/,
  );
});
it('预算提示扣除上次尝试，动态响应进度和超时', () => {
  const ctx = {
    task: {
      runs: [{ runId: '1', startedAt: new Date(Date.now() - 9000).toISOString() }],
      tokens: 140,
      budget: { timeoutMs: 10000, maxTokens: 100 },
    },
    runId: '1',
    input: { attemptStartTokens: 100 },
  };
  const status = budgetFeedback(ctx as never);
  assert.match(status(), /40\/100，剩余 60.*优先检查和交付|40\/100，剩余 60.*收尾/);
  ctx.task.tokens = 198;
  assert.match(status('3 章'), /98\/100，剩余 2.*3 章.*收尾/);
});
it('追加与验收只处理根目录普通文件，拒绝越界、软链接和脚本错误', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lecture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { tools, validate } = lectureTools(dir, true);
  const append = (path: string, content: string) => tools[0].execute('id', { path, content });
  writeFileSync(join(dir, 'protected'), '原样');
  symlinkSync('protected', join(dir, 'link.html'));
  await assert.rejects(append('link.html', 'bad'));
  await assert.rejects(append('../evil.html', 'bad'));
  assert.equal(readFileSync(join(dir, 'protected'), 'utf8'), '原样');
  await append('x.html', '<html><body>' + '正文'.repeat(100));
  assert.ok(validate('x.html').includes('缺少图示'));
  await append('x.html', '<ol><li>资料</li><li>验证</li></ol><script>let =;</script></body></html>');
  assert.deepEqual(validate('x.html'), ['脚本语法错误']);
});
