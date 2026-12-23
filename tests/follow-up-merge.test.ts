/**
 * 追问合并重做：提问合并、旧回复收口、旧任务产出与分章断点的复用。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { latestFollowUp, mergeFollowUp, supersedeRunningTurns } from '../src/shared/followUpMerge.ts';
import { describePrevious, reusableDraft } from '../server/exec/reuse.ts';
import { buildAck } from '../server/exec/router.ts';
import { stripProvisionalTaskAck } from '../src/shared/chatStreamReducer.ts';
import { documentOutput } from '../server/exec/documentPlan.ts';
import type { ChatMessage, TaskRecord, UploadedDocumentContext } from '../src/shared/types.ts';

const msg = (over: Partial<ChatMessage>): ChatMessage => ({ id: 'm', role: 'assistant', content: '', createdAt: '', ...over });
const running = [
  msg({ role: 'user', content: '根据附件写讲稿' }),
  msg({ content: '我会分章撰写。（后台执行中，你可以继续提问）\n\n第一章', isStreaming: true, taskId: 't1', taskState: 'running' }),
];

describe('追问合并', () => {
  it('合并原问题与追问；再次追问时带上之前的追问', () => {
    const first = mergeFollowUp(running, '语气正式一些');
    assert.equal(first, '根据附件写讲稿\n补充要求（与前面冲突时以此为准）：语气正式一些');
    const again = mergeFollowUp([msg({ role: 'user', content: '语气正式一些', mergedPrompt: first }), running[1]], '加一章案例');
    assert.ok(again.startsWith(first) && again.endsWith('加一章案例'));
  });
  it('追问改交付格式时以追问为准', () => {
    const base = [msg({ role: 'user', content: '生成html文件' }), running[1]];
    assert.equal(documentOutput(mergeFollowUp(base, '不要html了，改成 Word')), 'word');
    assert.equal(documentOutput(mergeFollowUp(base, '换成 PPT')), 'presentation');
    assert.equal(documentOutput(mergeFollowUp(base, '加一章案例')), 'html');
  });
  it('没有进行中的回复时原样发送', () => {
    assert.equal(mergeFollowUp([running[0]], '你好'), '你好');
  });
  it('旧回复收口为已停止，保留正文、去掉确认语', () => {
    const [, old] = supersedeRunningTurns(running);
    assert.equal(old.content, '第一章');
    assert.equal(old.taskState, 'cancelled');
    assert.equal(old.isStreaming, false);
    assert.equal(old.stopped, true);
    assert.equal(old.superseded, true);
  });
  it('确认语引用最近一次补充，而不是重复原问题', () => {
    const base = [msg({ role: 'user', content: '说说两种排产方式各自的优点和缺点以及适用的工厂类型' }), running[1]];
    const first = mergeFollowUp(base, '只看小批量');
    const again = mergeFollowUp([msg({ role: 'user', content: '只看小批量', mergedPrompt: first }), running[1]], '再加\n一个例子');
    assert.equal(latestFollowUp(again), '再加\n一个例子');
    assert.equal(latestFollowUp('普通提问'), undefined);
    const ack = buildAck('native', again, false);
    assert.match(ack, /按补充要求「再加 一个例子」重新处理/);
    // 仍是临时确认语，正文产出后能被清掉
    assert.equal(stripProvisionalTaskAck(ack + '\n\n正文'), '正文');
  });
});

describe('复用旧任务产出', () => {
  const task = (outputs: TaskRecord['outputs']) => ({ outputs }) as TaskRecord;
  it('带上正文、来源和已执行的写操作', () => {
    const block = describePrevious(
      task([
        { kind: 'text', text: '已经写好的结论' },
        { kind: 'data', name: 'sources', payload: [{ title: '来源甲', url: 'https://example.com' }] },
      ]),
      [{ seq: 1, event: { type: 'tool_result', traceId: 'x', step: 1, tool: 'save_memory', ok: true, durationMs: 1, detail: '偏好' } }],
    );
    assert.match(block, /已经写好的结论/);
    assert.match(block, /来源甲 https:\/\/example\.com/);
    assert.match(block, /不要重复执行：\nsave_memory：偏好/);
  });
  it('没有产出时返回空串', () => {
    assert.equal(describePrevious(task([]), []), '');
  });

  const docs = [{ fullText: '原文' }] as UploadedDocumentContext[];
  const draft = 'chapters-v1\n' + JSON.stringify({
    gist: '主线', cards: [{ id: 1 }], readDone: 1, outline: [{ heading: '一' }],
    sections: [{ paragraphs: ['正文'], flow: [], takeaway: '结论' }], reviewed: ['s0', '大纲审核未完成'],
  });
  it('附件相同：保留通读要点，去掉大纲让新任务重新规划', () => {
    const next = JSON.parse(reusableDraft({ docs, draft }, docs)!.slice('chapters-v1\n'.length));
    assert.equal(next.gist, '主线');
    assert.equal(next.readDone, 1);
    assert.equal(next.outline, undefined);
    assert.equal(next.previous.sections.length, 1);
    assert.deepEqual(next.previous.reviewed, [0]);
  });
  it('附件变了就不复用', () => {
    assert.equal(reusableDraft({ docs, draft }, [{ fullText: '另一份' }] as UploadedDocumentContext[]), undefined);
  });
});
