/**
 * 会议纪要 M0：转写预处理（解析发言、切片、词典标注、清单）。
 * 重点是不变量：切片不丢不重、不在发言中间切开（过长发言除外）、标注可精确还原、待确认词绝不参与标注。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  annotateText,
  getEffectiveEntries,
  loadGlossaryStore,
  readGlossaryStore,
  stripAnnotations,
  upsertGlossaryEntry,
} from '../server/meeting/glossary.ts';
import { preprocessTranscript } from '../server/meeting/preprocess.ts';
import { parseTranscript, stripTruncationMarker } from '../server/meeting/transcript.ts';
import type { GlossaryEntry } from '../src/shared/meeting.ts';

/** 造一份"张三 00:00:xx / 内容"格式的转写（飞书、腾讯会议常见） */
function headerFormat(turns: number, bodyLen = 120): string {
  const out: string[] = ['调研会议：产线排产\n参会：张三、李四\n'];
  for (let i = 0; i < turns; i++) {
    const who = i % 2 === 0 ? '张三' : '李四';
    const sec = String(i % 60).padStart(2, '0');
    out.push(`${who} 00:${String(Math.floor(i / 60)).padStart(2, '0')}:${sec}\n${'这是第' + i + '段发言内容。'.repeat(1)}${'排产要先看设备。'.repeat(Math.ceil(bodyLen / 8))}\n`);
  }
  return out.join('\n');
}

const entry = (term: string, aliases: string[], status: GlossaryEntry['status'] = 'confirmed'): GlossaryEntry => ({
  id: `g_${term}`, term, aliases, kind: 'term', status, createdAt: '', updatedAt: '',
});

describe('转写解析', () => {
  it('识别"姓名 时间 + 换行正文"格式', () => {
    const p = parseTranscript(headerFormat(6));
    assert.equal(p.kind, 'structured');
    assert.deepEqual(p.speakers.sort(), ['张三', '李四']);
    assert.equal(p.hasTimestamps, true);
    assert.equal(p.turns[0].speaker, undefined); // 开场的会议信息没有说话人
    assert.equal(p.turns[1].time, '00:00:00');
  });

  it('识别"[时间] 姓名：内容"同行格式', () => {
    const text = ['[00:01:02] 张三：先说排产。', '[00:01:20] 李四：设备不稳定。', '[00:02:00] 张三：那就先做设备。'].join('\n');
    const p = parseTranscript(text);
    assert.equal(p.kind, 'structured');
    assert.equal(p.turns.length, 3);
    assert.equal(p.turns[1].speaker, '李四');
  });

  it('"姓名：内容"需要同一个名字出现多次才认作说话人；"结论：""问题："这类只出现一次的不算', () => {
    const text = ['张三：先说排产', '李四：设备不稳', '结论：先做设备', '张三：同意', '李四：好的', '问题：数据口径'].join('\n');
    const p = parseTranscript(text);
    assert.deepEqual(p.speakers.sort(), ['张三', '李四']);
    assert.ok(!p.speakers.includes('结论'));
    assert.ok(!p.speakers.includes('问题'));
  });

  it('没有结构的文本按空行分段', () => {
    const p = parseTranscript('第一段内容。\n\n第二段内容。\n\n第三段内容。');
    assert.equal(p.kind, 'paragraphs');
    assert.equal(p.turns.length, 3);
    assert.equal(p.hasTimestamps, false);
  });
});

describe('切片不变量', () => {
  for (const [name, text] of [
    ['结构化', headerFormat(80)],
    ['无结构', Array.from({ length: 60 }, (_, i) => `第${i}段。${'讨论内容。'.repeat(30)}`).join('\n\n')],
  ] as const) {
    for (const maxChunkChars of [1000, 2500, 6000]) {
      it(`${name} · maxChunk=${maxChunkChars}：core 区间铺满原文、不丢不重，rawText 对应原文`, () => {
        const { manifest, chunks } = preprocessTranscript({ text, maxChunkChars, overlapChars: 200, glossaryEntries: [] });
        assert.ok(chunks.length >= 2 || text.length <= maxChunkChars);
        let cursor = 0;
        for (const c of chunks) {
          assert.equal(c.coreStart, cursor, `${c.id} 与上一片不相接`);
          assert.equal(c.rawText, text.slice(c.start, c.end));
          assert.ok(c.coreEnd > c.coreStart);
          assert.ok(c.chars <= maxChunkChars + 200, `${c.id} 超过预算 ${c.chars}`);
          cursor = c.coreEnd;
        }
        assert.equal(cursor, text.length);
        assert.equal(manifest.chunkCount, chunks.length);
        assert.equal(manifest.source.totalChars, text.length);
      });
    }
  }

  it('重叠：只取上一片末尾的完整发言、不超过预算；首片没有重叠', () => {
    const text = headerFormat(40);
    const p = parseTranscript(text);
    const starts = new Set(p.turns.map((t) => t.start));
    const { chunks } = preprocessTranscript({ text, maxChunkChars: 1500, overlapChars: 300, glossaryEntries: [] });
    assert.equal(chunks[0].start, chunks[0].coreStart);
    for (const c of chunks.slice(1)) {
      assert.ok(c.start <= c.coreStart);
      assert.ok(c.coreStart - c.start <= 300);
      assert.ok(starts.has(c.start), '重叠必须从发言起点开始');
      assert.ok(starts.has(c.coreStart), '切片必须落在发言边界上');
    }
  });

  it('单个发言超过预算：在句末断开，且仍然不丢不重', () => {
    const long = '张三 00:00:01\n' + '这是一句完整的话。'.repeat(400) + '\n李四 00:09:00\n好的。\n张三 00:09:10\n收到。\n';
    const { chunks } = preprocessTranscript({ text: long, maxChunkChars: 1000, overlapChars: 0, glossaryEntries: [] });
    assert.ok(chunks.length >= 4);
    for (const c of chunks.slice(0, -1)) assert.match(c.rawText, /[。\n]$/, `${c.id} 没有在句末断开`);
    assert.equal(chunks.map((c) => long.slice(c.coreStart, c.coreEnd)).join(''), long);
  });

  it('时间范围与说话人写进清单', () => {
    const { manifest } = preprocessTranscript({ text: headerFormat(30), maxChunkChars: 1200, glossaryEntries: [] });
    assert.equal(manifest.structure.kind, 'structured');
    assert.ok(manifest.chunks.some((c) => c.timeStart && c.timeEnd));
    assert.deepEqual(manifest.structure.speakers.sort(), ['张三', '李四']);
  });
});

describe('截断标记与告警', () => {
  it('剥掉上传解析追加的截断标记并告警，标记不进入任何切片', () => {
    for (const word of ['文档', '内容']) {
      const body = headerFormat(10);
      const withMarker = `${body}\n\n...（${word}较长，已截断保留前 80000 字符）`;
      assert.deepEqual(stripTruncationMarker(withMarker), { text: body, truncated: true });
      const { manifest, chunks } = preprocessTranscript({ text: withMarker, glossaryEntries: [] });
      assert.equal(manifest.truncatedAtSource, true);
      assert.equal(manifest.source.totalChars, body.length);
      assert.ok(manifest.warnings.some((w) => /8 万字/.test(w)));
      assert.ok(chunks.every((c) => !/已截断保留/.test(c.rawText)));
    }
  });

  it('没有说话人 / 没有时间戳各有对应告警；空文本报错', () => {
    const plain = preprocessTranscript({ text: '一段话。\n\n又一段话。', glossaryEntries: [] });
    assert.ok(plain.manifest.warnings.some((w) => /没有识别出说话人/.test(w)));
    const noTime = preprocessTranscript({ text: '张三：a一段\n李四：b一段\n张三：c一段\n李四：d一段', glossaryEntries: [] });
    assert.ok(noTime.manifest.warnings.some((w) => /没有时间戳/.test(w)));
    assert.throws(() => preprocessTranscript({ text: '  \n ', glossaryEntries: [] }), /为空/);
  });
});

describe('词典标注', () => {
  it('标注而非替换：保留原词，追加 ⟦原词→标准词⟧；stripAnnotations 精确还原', () => {
    const raw = '我们用的是慢死系统，慢死的接口不稳定。';
    const r = annotateText(raw, [entry('MES', ['慢死'])]);
    assert.equal(r.text, '我们用的是⟦慢死→MES⟧系统，⟦慢死→MES⟧的接口不稳定。');
    assert.equal(r.count, 2);
    assert.equal(stripAnnotations(r.text), raw);
  });

  it('更长的别名优先且不重叠；ASCII 不区分大小写但保留原文大小写；过短别名和与标准写法相同的别名不参与', () => {
    const r = annotateText('Mes系统和mes都在用', [entry('MES', ['mes']), entry('制造执行系统', ['mes系统']), entry('X', ['a']), entry('Y', ['Y'])]);
    assert.equal(r.text, '⟦Mes系统→制造执行系统⟧和⟦mes→MES⟧都在用');
    assert.equal(annotateText('a Y', [entry('X', ['a']), entry('Y', ['Y'])]).count, 0);
  });

  it('清单里的统计只对整份原文算一次，重叠区不重复计数', () => {
    const text = headerFormat(40).replace('第5段发言内容', '慢死第5段发言内容');
    const { manifest, chunks } = preprocessTranscript({
      text,
      maxChunkChars: 1500,
      overlapChars: 600,
      glossaryEntries: [entry('MES', ['慢死'])],
    });
    assert.equal(manifest.glossary.annotationCount, 1);
    assert.equal(manifest.glossary.hits[0].count, 1);
    // 各片文本里的标注数之和可能因重叠大于 1，这是预期的；但还原后必须等于原文
    for (const c of chunks) assert.equal(stripAnnotations(c.text), c.rawText);
  });

  it('原文含 ⟦ ⟧ 字符时整体跳过标注并告警（否则无法精确还原）', () => {
    const { manifest, chunks } = preprocessTranscript({ text: '张三：⟦特殊⟧慢死\n李四：好\n张三：嗯\n李四：行', glossaryEntries: [entry('MES', ['慢死'])] });
    assert.equal(manifest.glossary.annotationCount, 0);
    assert.ok(manifest.warnings.some((w) => /⟦ ⟧/.test(w)));
    assert.ok(chunks.every((c) => c.text === c.rawText));
  });
});

describe('词典存储：待确认词不参与预处理', () => {
  let dir: string;
  const prev = process.env.AGENTPOD_GLOSSARY_FILE;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossary-'));
    process.env.AGENTPOD_GLOSSARY_FILE = path.join(dir, 'g.json');
  });
  afterEach(() => {
    if (prev === undefined) delete process.env.AGENTPOD_GLOSSARY_FILE;
    else process.env.AGENTPOD_GLOSSARY_FILE = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('getEffectiveEntries 只含已确认的"全局 + 指定客户"，不含待确认和其他客户', () => {
    upsertGlossaryEntry({ term: 'ERP', aliases: ['易尔皮'] });
    upsertGlossaryEntry({ customerId: 'c1', customerName: '客户一', term: 'MES', aliases: ['慢死'] });
    upsertGlossaryEntry({ customerId: 'c1', term: 'WMS', aliases: ['喂慢死'], status: 'pending' });
    upsertGlossaryEntry({ customerId: 'c2', term: 'SCADA', aliases: ['斯卡达'] });
    const terms = getEffectiveEntries('c1').map((e) => e.term).sort();
    assert.deepEqual(terms, ['ERP', 'MES']);
    assert.deepEqual(getEffectiveEntries().map((e) => e.term), ['ERP']);
  });

  it('端到端：预处理用已确认词典标注，待确认的"喂慢死"不会被标注', () => {
    upsertGlossaryEntry({ customerId: 'c1', term: 'MES', aliases: ['慢死'] });
    upsertGlossaryEntry({ customerId: 'c1', term: 'WMS', aliases: ['喂慢死'], status: 'pending' });
    const text = '张三 00:00:01\n慢死和喂慢死都要对接。\n李四 00:00:10\n好的。\n张三 00:00:20\n收到。\n';
    const { chunks, manifest } = preprocessTranscript({ text, customerId: 'c1' });
    assert.match(chunks[0].text, /⟦慢死→MES⟧/);
    assert.doesNotMatch(chunks[0].text, /→WMS/);
    // "喂慢死"里含"慢死"，已确认别名会命中其中一段——这是预期，且原词仍保留可读
    assert.equal(manifest.glossary.entriesUsed, 1);
  });

  it('同一标准写法合并别名；词典文件损坏时预处理按空词典、修改被拒且原件不变', () => {
    upsertGlossaryEntry({ term: 'MES', aliases: ['慢死'] });
    const merged = upsertGlossaryEntry({ term: 'MES', aliases: ['慢思', '慢死'] });
    assert.deepEqual([...merged.aliases].sort(), ['慢思', '慢死']);
    assert.equal(loadGlossaryStore().global.entries.length, 1);
    fs.writeFileSync(process.env.AGENTPOD_GLOSSARY_FILE!, '{坏了', 'utf8');
    assert.deepEqual(loadGlossaryStore(), { global: { entries: [] }, customers: {} });
    // 有一条读不懂也算损坏，不能悄悄丢掉它再保存
    for (const bad of ['{坏了', '{"global":{"entries":[{"id":"g1"}]}}', '{"customers":[]}']) {
      fs.writeFileSync(process.env.AGENTPOD_GLOSSARY_FILE!, bad, 'utf8');
      assert.throws(() => readGlossaryStore(), /会议词典文件/);
      assert.throws(() => upsertGlossaryEntry({ term: 'WMS' }), /会议词典文件/);
      assert.equal(fs.readFileSync(process.env.AGENTPOD_GLOSSARY_FILE!, 'utf8'), bad);
    }
  });
});
