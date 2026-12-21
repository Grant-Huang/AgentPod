import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelObject, diagnostic } from '../server/exec/modelOutput.ts';
import { markdownChapter } from '../server/exec/chapterWriter.ts';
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
