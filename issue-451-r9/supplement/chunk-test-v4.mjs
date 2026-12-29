// 对抗性分块无损对照：真实中文 args 组成 SSE data 行，按每个字节位置切分喂入 v4 切行解析器
import fs from 'node:fs';
const args = fs.readFileSync('/tmp/r10-sample-args.txt', 'utf8').trim();
const args2 = '第二工具中文参数：合格 760 件、待判 40 件、剩余 200 件 end';
const payload1 = JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'create_artifact', arguments: args.slice(0, 500) } }] } }] });
const payload2 = JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(500) } }, { index: 1, function: { name: 'create_artifact', arguments: args2 } }] } }] });
const payload3 = JSON.stringify({ choices: [{ delta: { content: '中文正文块：按期率 90%（180/200），延期 20 单。' } }], usage: { prompt_tokens: 111, completion_tokens: 22 } });
const sse = Buffer.from(`data: ${payload1}\n\ndata: ${payload2}\n\ndata: ${payload3}\n\ndata: [DONE]\n`, 'utf8');

function makeParser() {
  const calls = {}; let text = ''; let usage = null; let buf = Buffer.alloc(0);
  const handleDataLine = (utf8line) => {
    if (!utf8line.startsWith('data:')) return;
    const payload = utf8line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    try {
      const j = JSON.parse(payload);
      for (const ch of j.choices ?? []) {
        const delta = ch.delta ?? {};
        if (delta.content) text += delta.content;
        for (const tc of delta.tool_calls ?? []) {
          const i = tc.index ?? 0;
          calls[i] = calls[i] ?? { name: '', args: '' };
          if (tc.function?.name) calls[i].name += tc.function.name;
          if (tc.function?.arguments) calls[i].args += tc.function.arguments;
        }
      }
      if (j.usage) usage = j.usage;
    } catch {}
  };
  return {
    push(rawChunk) {
      buf = Buffer.concat([buf, rawChunk]);
      let idx;
      while ((idx = buf.indexOf(0x0A)) >= 0) {
        const lineBytes = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        handleDataLine(lineBytes.toString('utf8'));
      }
    },
    result() { return { calls, text, usage }; },
  };
}

const base = makeParser(); base.push(sse);
const ref = base.result();

let failures = 0; const total = sse.length;
for (let splitAt = 1; splitAt < total; splitAt++) {
  const p = makeParser();
  p.push(sse.slice(0, splitAt));
  p.push(sse.slice(splitAt));
  const r = p.result();
  if (JSON.stringify(r) !== JSON.stringify(ref)) { failures++; if (failures <= 3) console.log(`FAIL at split ${splitAt}`); }
}
let fail3 = 0; let tested3 = 0;
for (let a = 1; a < total - 1; a += 97) {
  for (let b = a + 1; b < total; b += 89) {
    tested3++;
    const p = makeParser();
    p.push(sse.slice(0, a)); p.push(sse.slice(a, b)); p.push(sse.slice(b));
    if (JSON.stringify(p.result()) !== JSON.stringify(ref)) fail3++;
  }
}
console.log(`bytes=${total}, 2-way splits tested=${total - 1}, failures=${failures}`);
console.log(`3-way splits tested=${tested3}, failures=${fail3}`);
console.log('ref tool0 argsLen:', ref.calls[0]?.args.length, '| tool1 argsLen:', ref.calls[1]?.args.length, '| text:', ref.text.slice(0, 30), '| usage:', JSON.stringify(ref.usage));
console.log(failures === 0 && fail3 === 0 ? 'CHUNK-TEST: ALL PASS' : 'CHUNK-TEST: FAILURES FOUND');
