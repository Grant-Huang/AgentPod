import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_GATEWAY_SETTINGS } from '../src/shared/types.ts';
import {
  COMPACTION_TOKEN_THRESHOLD,
  compactConversationHistory,
  estimateTokens,
  stripNoisyHistoryContent,
} from '../server/exec/contextCompaction.ts';
import { materializePiInputs } from '../server/exec/piInputs.ts';
import { buildHandoffSummary } from '../server/exec/router.ts';

const endpoint = DEFAULT_GATEWAY_SETTINGS.lightweight;

describe('contextCompaction：多轮会话滚动结构化摘要', () => {
  it('stripNoisyHistoryContent 移除临时确认语并折叠代码块', () => {
    const raw =
      '我来处理：「分析产量」。后台执行中，你可以继续提问，完成后结果会回到本会话。\n\n结果如下：\n```json\n{"a":1}\n```\n请查收。';
    const cleaned = stripNoisyHistoryContent(raw);
    assert.ok(!cleaned.includes('后台执行中'));
    assert.ok(!cleaned.includes('{"a":1}'));
    assert.ok(cleaned.includes('[已省略代码块/内嵌组件]'));
    assert.ok(cleaned.includes('请查收。'));
  });

  it('未达到溢出条数或 Token 水位时不触发摘要调用，保留旧摘要', async () => {
    let called = 0;
    const history = Array.from({ length: 8 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `第 ${i + 1} 条短消息`,
    }));
    const r = await compactConversationHistory({
      history,
      existingSummary: '旧摘要',
      existingSummarizedCount: 2,
      historyWindow: 6,
      endpoint,
      summarizer: async () => {
        called++;
        return '新摘要';
      },
    });
    assert.equal(called, 0);
    assert.equal(r.compacted, false);
    assert.equal(r.summary, '旧摘要');
    assert.equal(r.summarizedCount, 2);
    assert.equal(r.recentHistory.length, 6);
  });

  it('溢出条数与 Token 水位同时达标时增量压缩并推进 summarizedCount', async () => {
    const longChunk = '产线良品率统计口径按当日合格品除以投入数计算。'.repeat(20);
    assert.ok(estimateTokens(longChunk) * 4 >= COMPACTION_TOKEN_THRESHOLD);
    const history = Array.from({ length: 10 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: i < 4 ? `${i + 1}:${longChunk}` : `近期消息 ${i}`,
    }));
    let capturedInput = '';
    const r = await compactConversationHistory({
      history,
      existingSummary: '- 目标与进展：初始化分析',
      existingSummarizedCount: 5,
      historyWindow: 6,
      endpoint,
      summarizer: async ({ userText }) => {
        capturedInput = userText;
        return '- 目标与进展：完成口径对齐\n- 已拍板决策与口径：良品率=合格/投入';
      },
    });
    assert.equal(r.compacted, true);
    assert.equal(r.summarizedCount, 9);
    assert.match(capturedInput, /已有摘要/);
    assert.match(capturedInput, /初始化分析/);
    assert.match(r.summary || '', /良品率=合格\/投入/);
    assert.equal(r.recentHistory.length, 6);
  });

  it('压缩模型异常时优雅降级保留旧摘要，不抛错', async () => {
    const longChunk = '工艺参数核对记录与变更说明。'.repeat(30);
    const history = Array.from({ length: 10 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: longChunk,
    }));
    const r = await compactConversationHistory({
      history,
      existingSummary: '原摘要',
      existingSummarizedCount: 3,
      historyWindow: 6,
      endpoint,
      summarizer: async () => {
        throw new Error('gateway timeout');
      },
    });
    assert.equal(r.compacted, false);
    assert.equal(r.summary, '原摘要');
    assert.equal(r.summarizedCount, 3);
    assert.equal(r.recentHistory.length, 6);
  });

  it('隔离模式跳过摘要透传与压缩', async () => {
    let called = 0;
    const longChunk = '内部数据口径说明。'.repeat(30);
    const history = Array.from({ length: 12 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: longChunk,
    }));
    const r = await compactConversationHistory({
      history,
      existingSummary: '内部旧摘要',
      existingSummarizedCount: 4,
      historyWindow: 6,
      endpoint,
      isolated: true,
      summarizer: async () => {
        called++;
        return '不应该调用';
      },
    });
    assert.equal(called, 0);
    assert.equal(r.summary, undefined);
    assert.equal(r.compacted, false);
  });
});

describe('rollingSummary 跨层透传（Pi inputs 与 handoff）', () => {
  it('materializePiInputs 将 rollingSummary 写入 _conversation_history.md 顶部与 prompt 摘要段', () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-summary-test-'));
    try {
      const res = materializePiInputs(cwd, {
        docIds: [],
        prompt: '继续整理报告',
        history: [{ role: 'user', content: '上一轮问题' }],
        settings: DEFAULT_GATEWAY_SETTINGS,
        rollingSummary: '- 已拍板决策与口径：金额单位统一万元',
      });
      assert.match(res.contextSection, /更早对话滚动摘要/);
      assert.match(res.contextSection, /金额单位统一万元/);
      const md = fs.readFileSync(path.join(cwd, 'inputs', '_conversation_history.md'), 'utf8');
      assert.match(md, /更早对话滚动摘要/);
      assert.match(md, /金额单位统一万元/);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('buildHandoffSummary 显式标注是否携带滚动摘要', () => {
    const withSummary = buildHandoffSummary({
      strategy: 'direct_plus',
      target: 'pi',
      reason: '复杂任务',
      tables: [],
      docs: [],
      historyCount: 6,
      isolated: false,
      hasRollingSummary: true,
    });
    assert.match(withSummary, /含更早对话滚动摘要/);
  });
});
