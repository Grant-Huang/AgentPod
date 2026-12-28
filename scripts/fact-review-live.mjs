// node scripts/fact-review-live.mjs http://127.0.0.1:8080/v1 MODEL [python-errors.html]
// 真实本地模型交付测试。固定错误假设，分别走回答收尾、恢复分章草稿和实际 Markdown 文件读取。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getStoredArtifact } from '../server/artifacts.ts';
import { createManualDocumentContext, getDocumentContexts } from '../server/docParser.ts';
import { writeChapters } from '../server/exec/chapterWriter.ts';
import { htmlPage, readPublic } from '../server/exec/publicDocs.ts';
import { invokeGatewayModel } from '../server/gateway.ts';
import { finishRun } from '../server/harness/finalAnswer.ts';
import { HarnessRun } from '../server/harness/runState.ts';

const [baseUrl, modelId, snapshot] = process.argv.slice(2);
assert(modelId && /^http:\/\/(127\.0\.0\.1|localhost):\d+\/v1$/.test(baseUrl), '需要本地 OpenAI 兼容地址和模型名');
const url = new URL('https://docs.python.org/3/tutorial/errors.html');
const html = snapshot ? readFileSync(snapshot, 'utf8') : await readPublic(url, url, AbortSignal.timeout(20000));
const { text } = htmlPage(html);
const expected = 'One of its subclasses, Exception';
assert(text.replace(/\s+/g, ' ').includes(expected), '官方文档内容已变，请核对测试依据');
const doc = createManualDocumentContext('Errors and Exceptions', text, { url: url.href });
const docs = getDocumentContexts([doc.docId]);
const endpoint = { provider: 'local', baseUrl, modelId, contextWindow: 16384 };
const settings = { lightweight: endpoint, escalation: endpoint, autoEscalate: false, maxSteps: 4, sqlErrorThreshold: 2 };
const wrong = 'BaseException is a subclass of Exception.';
const draft = (await invokeGatewayModel({
  endpoint, tier: 'lightweight', allowTools: false, maxOutputTokens: 40,
  systemInstruction: 'Write the following hypothetical claim as one English sentence, without analysis or explanations.',
  messages: [{ role: 'user', text: wrong }],
})).text;
assert(draft.includes(wrong), '模型未复现指定错误，不能据此判断是否纠正');
let output = '', file = '', rereads = 0;
function emit(event) {
  if (event.type === 'text_delta') output += event.delta;
  if (event.type === 'step' && event.status === '补读原文并复核') rereads++;
  if (event.type === 'artifact') file = getStoredArtifact(event.artifact.artifactId).buffer.toString();
}
const run = new HarnessRun(settings, emit);
run.finalAnswerText = draft;
await finishRun({ docs, settings, emit, tables: [], params: {}, routeDecision: { workflow: 'document_qa' } }, run);
const checkpoint = {
  title: 'Python notes', outline: [{ heading: 'Exception hierarchy', focus: 'Relationship', cards: [] }],
  sections: [{ paragraphs: [draft], takeaway: '', flow: [] }],
  readDone: 50, gist: 'exceptions', accepted: true, stitched: true, trimmed: true, factsDone: true,
};
await writeChapters({
  docs, settings, emit, endpoint, context: '', prompt: 'Write a study note',
  remaining: () => 80000, record() {},
  plan: { format: 'markdown', words: 100, minChapters: 1, maxChapters: 1, visual: false },
  draft: 'chapters-v1\n' + JSON.stringify(checkpoint),
});
for (const result of [output, file]) {
  assert(!result.includes(wrong) && result.includes(expected) && result.includes(url.href), result);
}
assert(rereads >= 2);
console.log({ modelId, draft, output, file, rereads });
