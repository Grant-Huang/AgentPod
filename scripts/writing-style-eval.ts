// Optional local experiment. Run with node-llama-cpp installed and a local GGUF.
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { compileWriting, detailLevels, type StoredWritingStyle } from '../src/shared/writingCalibration.ts';
import { prepareWritingStyle } from '../server/writingStyle.ts';

const runtime = process.env.LLAMA_MODULE ?? createRequire(import.meta.url).resolve('node-llama-cpp');
const { getLlama, LlamaChatSession } = await import(pathToFileURL(runtime).href);
const llama = await getLlama({ gpu: false, build: 'never' });
const model = await llama.loadModel({ modelPath: process.argv[2] });
const context = await model.createContext({ contextSize: 4096, threads: 3 });
const result = compileWriting({ answers: [0,0,0,1,0,1], reversed: Array(6).fill(false), detail: detailLevels[0], words: [], patterns: [] });
const profile: StoredWritingStyle = { schemaVersion: 1, questionnaireVersion: 'v7', revision: 'eval', updatedAt: '', enabled: true, maxAnchors: 0, result };
const queries = [
  '写制造运营月报，供厂长决策。计划交付200单，按期180单，其余20单延期。客户要求按期率至少95%。请说明达标情况并给出建议。',
  '写项目会议纪要。本次决定暂缓切换。王宁周三核对库存，李娜周四复测，复测通过并经主管签字才可上线。交代决定和责任。',
  '为厂长写一份工业软件决策建议。试用节约工时12%，但安全评估未完成。制度要求评估通过才能采购。说明现在能否采购。',
];
for (const [i, query] of queries.entries()) {
  for (const n of [[0,2,6],[2,6,0],[6,0,2]][i]) {
    const { text, trace } = prepareWritingStyle(profile, query, 'native', [], { budget: 2200, maxAnchors: n });
    const seq = context.getSequence();
    const session = new LlamaChatSession({ contextSequence: seq, systemPrompt: '仅依据任务事实写中文正文，限150字。\n' + text });
    const started = performance.now();
    const output = await session.prompt(query + ' /no_think', { temperature: 0, maxTokens: 300 });
    console.log(JSON.stringify({ model: model.description ?? model.fileInfo.metadata.general?.name, query, limit: n, ...trace, tokens: seq.tokenMeter.getState(),
      ms: Math.round(performance.now() - started), output }));
    seq.dispose();
  }
}
await context.dispose();
await model.dispose();
