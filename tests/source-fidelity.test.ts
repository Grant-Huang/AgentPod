/** 忠于原文的确定性检查，以及长资料分章写作的“先通读再规划”流程 */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  countMismatches, fidelityReport, promptRounds, readBlocks, unquoteUnverified, unsourcedNumbers, unverifiedQuotes, READ_BLOCK_CHARS,
} from '../server/exec/sourceFidelity.ts';
import { writeChapters } from '../server/exec/chapterWriter.ts';

const doc = (fullText: string) => ({ fileName: '讨论.md', fullText }) as never;

it('引文核对忽略标点与加粗差异，找不到的才报告', () => {
  const docs = [doc('结论：**缺失行为**只有在系统了解预期行为时，才具有分析价值。')];
  assert.deepEqual(unverifiedQuotes('原文说“缺失行为只有在系统了解预期行为时, 才具有分析价值”', docs), []);
  assert.deepEqual(unverifiedQuotes('原文说“跳过检查代表专家判定没有任何必要”', docs), ['跳过检查代表专家判定没有任何必要']);
  // 短引号视作术语
  assert.deepEqual(unverifiedQuotes('所谓“伪经验”', docs), []);
});
it('假引文去掉引号，真引文、短术语不动，嵌套引号一并核对', () => {
  const docs = [doc('缺失行为只有在系统了解预期行为时，才具有分析价值。')];
  const real = '原文说“缺失行为只有在系统了解预期行为时”，这叫“伪经验”。';
  assert.deepEqual(unquoteUnverified(real, docs), { text: real, removed: [] });
  assert.deepEqual(unquoteUnverified('目标是「让评审更可信、更少放行错误」。', docs), {
    text: '目标是让评审更可信、更少放行错误。', removed: ['让评审更可信、更少放行错误'],
  });
  const nested = unquoteUnverified('他说“我们要问「换了模型到底有没有用、多大用」才行”。', docs);
  assert.equal(nested.text, '他说我们要问换了模型到底有没有用、多大用才行。');
  assert.equal(nested.removed.length, 2);
  // 没有附件时无从核对，保持原样
  assert.equal(unquoteUnverified('“这是一句没有附件可以核对的话”', []).text, '“这是一句没有附件可以核对的话”');
});
it('预告数量与清单不一致时报告，节选写法放行', () => {
  assert.equal(countMismatches('## 12 种蛛丝马迹\n\n| 类型 | 例 |\n|---|---|\n| 甲 | 1 |\n| 乙 | 2 |').length, 1);
  assert.deepEqual(countMismatches('分为三层：\n\n1. 甲\n2. 乙\n3. 丙'), []);
  // 同一行提到两个数量时，清单对上其中一个就行
  assert.deepEqual(countMismatches('把二十种资产向上归纳，应该管理三种不同的资产：\n\n- 甲\n- 乙\n- 丙'), []);
  assert.deepEqual(countMismatches('共 12 种，此处列 2 种：\n- 甲\n- 乙'), []);
  assert.match(fidelityReport('<html><body><p>分为五层</p><ul><li>甲</li><li>乙</li></ul></body></html>', [doc('x')]), /实际列了 2 项/);
});
it('按行分段并识别对话导出的提问轮次', () => {
  const text = ['## Prompt:', '问一', '## Response:', 'a'.repeat(READ_BLOCK_CHARS), '## Prompt:', '问二'].join('\n');
  assert.deepEqual(promptRounds([doc(text)]).map((r) => [r.start, r.end, r.question]), [[1, 4, '问一'], [5, 6, '问二']]);
  const blocks = readBlocks([doc(text)]);
  assert.ok(blocks.length >= 2 && blocks.every((b) => b.text.length <= READ_BLOCK_CHARS + 100));
  assert.equal(blocks.at(-1)!.end, 6);
});

it('长资料先通读提取要点，漏掉的提问轮次补进大纲，假引文去掉引号不重写', async () => {
  const source = ['## Prompt:', '怎样评审同源成果', '需要独立建立验收标准才行。', '填充'.repeat(4000),
    '## Prompt:', '如何发现隐性知识', '应当记录业务状态的变化再判断价值。'].join('\n');
  const requests: string[] = [];
  const replies = (body: string) => {
    if (body.includes('通读下面这一段原文')) {
      // 纯填充段没有要点
      if (!body.includes('怎样评审') && !body.includes('如何发现')) return '{"cards":[]}';
      const second = body.includes('如何发现隐性知识');
      return JSON.stringify({ cards: [
        { claim: second ? '记录状态变化' : '独立验收标准', quote: second ? '应当记录业务状态的变化再判断价值' : '需要独立建立验收标准才行' },
        { claim: '编造的要点', quote: '原文里根本没有这一句话' },
      ] });
    }
    if (body.includes('原大纲漏掉了这些提问'))
      return JSON.stringify({ title: '测试', outline: [{ heading: '评审', cards: [1] }, { heading: '发现', cards: [2] }] });
    if (body.includes('只列大纲')) return JSON.stringify({ title: '测试', outline: [{ heading: '评审', cards: [1] }, { heading: '其他', cards: [] }] });
    return body.includes('只写第 1 章') ? '他说“这是一句原文里完全不存在的引文内容”。' : '第二章正文。';
  };
  const server = createServer((req, res) => {
    // 上下文窗口探测（GET /models）：假服务不提供
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw).messages.map((m: { content: string }) => m.content).join('\n');
      requests.push(body);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: replies(body) } }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const events: any[] = [];
  let saved = '';
  try {
    await writeChapters({
      plan: { format: 'markdown', words: 600, chapterWords: 1000, minChapters: 2, maxChapters: 3, deep: false, visual: false },
      prompt: '整理成讲稿',
      docs: [doc(source)],
      settings: { lightweight: { provider: 'custom', modelId: 'fake', baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1` } } as never,
      context: '',
      emit: (e) => events.push(e),
      record: () => {},
      remaining: () => 200_000,
      save: (s) => (saved = s),
    });
  } finally {
    server.close();
  }
  const draft = JSON.parse(saved.slice('chapters-v1\n'.length));
  // 原文里没有的引文不会进入要点
  assert.deepEqual(draft.cards.map((c: any) => c.claim), ['独立验收标准', '记录状态变化']);
  assert.deepEqual(draft.outline.map((c: any) => c.heading), ['评审', '发现']);
  // 假引文只去引号：每章只写一次，正文保留，交付说明写明
  assert.equal(requests.filter((r) => /只写第 \d+ 章/.test(r)).length, 2);
  assert.equal(events.filter((e) => e.ok === false).length, 0);
  assert.deepEqual(draft.sections[0].paragraphs, ['他说这是一句原文里完全不存在的引文内容。']);
  const text = events.find((e) => e.type === 'text_delta').delta;
  assert.match(text, /已分段通读附件/);
  assert.match(text, /1 处引号内容不是原文原句，已去掉引号按转述处理：第 1 章「这是一句原文里完全不存在的引文内容」/);
  assert.doesNotMatch(text, /原文中找不到这些引文/);
});

it('行首的小数和百分比整个核对，不当成序号截断；真正的序号仍不核对', () => {
  const docs = [doc('合格率 91.63%，返工 12 件，共 1234 件')];
  assert.deepEqual(unsourcedNumbers('91.63% 是整体合格率。\n\n### 91.63% 怎么来的\n\n12. 返工 12 件\n\n37、共 1234 件\n\n38.共 1234 件', docs), []);
  assert.deepEqual(unsourcedNumbers('91.64% 是整体合格率。', docs), ['91.64% 是整体合格率']);
});
