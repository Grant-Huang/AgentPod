import assert from 'node:assert/strict';
import { it } from 'node:test';
import { readFileSync } from 'node:fs';
import { ingestWorkbookBuffer, executeReadOnlySql } from '../server/excelToSql.ts';
import { ingestDocumentBuffer, getDocumentDetail } from '../server/docParser.ts';
import { grade, extract } from '../datasets/chat/grade.mjs';
const files = (name: string) => readFileSync('datasets/chat/files/' + name);
const { cases } = JSON.parse(readFileSync('datasets/chat/cases.json', 'utf8'));
it('部署普通会话矩阵完整，包含全部输入格式、长文与并行日程', async () => {
  assert.equal(cases.length, 97);
  assert.equal(new Set(cases.map((c: any) => c.id)).size, cases.length);
  assert.equal(cases.flatMap((c: any) => c.turns).length, 112);
  const names = new Set<string>();
  for (const c of cases) {
    for (const f of c.files) names.add(f);
    for (const { prompt, expect: x } of c.turns) {
      assert.ok(prompt);
      for (const re of [...x.must, ...(x.forbid ?? [])]) new RegExp(re, 'i');
      if (x.inline) {
        names.add(x.inline);
        assert.ok(files(x.inline).toString().length > 1000);
      }
    }
  }
  for (const ext of ['docx', 'pptx', 'xlsx', 'md', 'txt', 'html', 'pdf', 'csv', 'json'])
    for (const out of ['md', 'html', 'xlsx', 'pptx']) {
      const c = cases.find((v: any) => v.id === 'mix-' + ext + '-' + out);
      assert.equal(c.turns[0].expect.artifact, out);
      assert.equal(c.turns[0].expect.sources, 2);
      assert.ok(c.files[0].endsWith('.' + ext));
    }
  for (const name of names)
    if (!name.endsWith('.xlsx')) {
      const doc = await ingestDocumentBuffer(files(name), name);
      const text = getDocumentDetail(doc.docId)!.fullText;
      assert.ok(text.length > 40, name);
      if (name === 'agentnexus-review.md') {
        assert.match(text, /交叉盲审实验[\s\S]*2026-0318-001[\s\S]*76%[\s\S]*19%[\s\S]*组织可以复用的能力/);
        assert.doesNotMatch(text, /chatgpt\.com\/s\//);
      }
      if (name === 'agentnexus.md') {
        assert.equal(text.split('\n').length, 4400);
        assert.match(text, /START-013[\s\S]*MID-482[\s\S]*END-776/);
      }
    }
});
it('真实 Excel 解析和 SQL 重算五轮黄金值', async () => {
  const { workbookId: id } = await ingestWorkbookBuffer(files('april.xlsx'), 'april.xlsx');
  const row = async (sql: string) => (await executeReadOnlySql(id, sql)).rows[0];
  const calc = async (where: string) =>
    Object.values(
      await row(
        'select count(*) n,sum(input) m,sum(first_pass) k,round(100.0*sum(first_pass)/sum(input),2) pct from Production ' +
          where,
      ),
    );
  const b = "where line='B'",
    night = b + " and shift='N' and day>='2026-04-16'";
  assert.deepEqual(await calc(''), [360, 50400, 48870, 96.96]);
  assert.deepEqual(await calc(b), [120, 16800, 16110, 95.89]);
  assert.deepEqual(await calc(night), [30, 4365, 4050, 92.78]);
  assert.equal(
    (await row('select sum(minutes) m from Stops where batch in (select batch from Production ' + night + ')')).m,
    332,
  );
  assert.deepEqual(
    Object.values(await row('select count(*) n,count(*)-count(minutes) missing,sum(minutes) m from Stops')),
    [192, 15, 2869],
  );
});
it('文件必须可解析，网页引用必须来自检索，工具失败与伪造产物不得通过', async () => {
  for (const [name, key] of [
    ['brief.pptx', 'PPT-523'],
    ['review.docx', 'DOC-415'],
    ['april.xlsx', 'WB-842'],
  ]) {
    const ext = name.split('.')[1];
    assert.ok((await extract(ext, files(name))).includes(key));
    await assert.rejects(extract(ext, Buffer.from('fake')));
  }
  const urls = ['https://www.nist.gov/a', 'https://example.org/b'];
  const events = [
    { type: 'direct_route', target: 'native' },
    { type: 'task_created', task: {} },
    { type: 'task_update', state: 'completed' },
    { type: 'tool_result', tool: 'web_search', ok: true },
    { type: 'sources', items: urls.map((url) => ({ url })) },
    { type: 'artifact', artifact: { fileName: 'a.html' } },
  ];
  const exp = { artifact: 'html', must: ['合格'], sources: 2, domain: 'nist.gov', sections: 2 };
  const body = '<html><body><section>合格</section><section>' + urls.join(' ') + '</section></body></html>';
  assert.deepEqual(grade(exp, events, body).failed, []);
  assert.ok(grade(exp, events).failed.includes('download'));
  assert.ok(
    grade(exp, events, body.replace(urls[0], 'https://nist.gov.example.org/a')).failed.includes('authority'),
  );
  assert.ok(grade(exp, events.slice(0, 3), body).failed.includes('web'));
  assert.ok(grade({ must: ['360'] }, [{ type: 'text_delta', delta: '1360' }]).failed.includes('fact-1'));
});
