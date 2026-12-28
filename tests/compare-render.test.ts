/**
 * 对照实验卡片（ExperimentCard）与统一内联渲染器（A2UIRichMessageBody）SSR 渲染测试：
 *  1. ExperimentCard 在未传入自定义 renderMessage 时，内置直接复用 A2UIRichMessageBody；
 *  2. 验证内联 ```chart（Pareto / Yamazumi 等）代码块与 surfaces（emit_report_ui + [[comp_id]] 锚点）均能直接渲染；
 *  3. 验证只有 surfaces 没有正文文字时，「采用并继续」按钮不禁用；
 *  4. 验证 A2UIRichMessageBody 的 fontScale 透传（供主对话字体设置复用）。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExperimentCard } from '../src/components/compare/ExperimentCard.tsx';
import { AssistantMessageView } from '../src/components/AssistantMessageView.tsx';
import { A2UIRichMessageBody } from '../src/components/A2UISurfaceRenderer.tsx';
import type {
  CompareExperiment,
  GatewaySettings,
  ModelEndpointConfig,
  ProviderStatus,
} from '../src/shared/types.ts';

const ep = (modelId: string): ModelEndpointConfig => ({
  provider: 'local',
  modelId,
  baseUrl: 'http://127.0.0.1:8201/v1',
});

const settings: GatewaySettings = {
  lightweight: ep('qwen3.8-9b'),
  escalation: ep('qwen4-35b-a3b'),
  maxSteps: 8,
  sqlErrorThreshold: 3,
  autoEscalate: true,
};

const providers: ProviderStatus[] = [];

describe('ExperimentCard 内嵌图表与统一渲染器复用', () => {
  it('未传 renderMessage 时，直接复用 A2UIRichMessageBody 渲染内联 chart 与 surfaces', () => {
    const paretoCode = JSON.stringify({
      chartType: 'pareto',
      title: 'A线停机柏拉图',
      xKey: 'reason',
      series: [{ dataKey: 'min', name: '停机分钟' }],
      data: [
        { reason: '换型调试', min: 120 },
        { reason: '缺料等待', min: 60 },
        { reason: '点检校准', min: 20 },
      ],
    });

    const experiment: CompareExperiment = {
      id: 'exp_chart_1',
      createdAt: '2026-12-14T10:00:00.000Z',
      spec: {
        base: settings,
        a: { variable: 'model', lightweight: ep('qwen3.8-9b'), escalation: ep('qwen4-35b-a3b') },
        b: { variable: 'model', lightweight: ep('glm-5.3-flash'), escalation: ep('glm-5.4') },
      },
      userMessage: {
        id: 'u1',
        role: 'user',
        content: '分析 A 线停机主因并对比两班山积平衡率',
        createdAt: '2026-12-14T10:00:00.000Z',
      },
      responseA: {
        id: 'ra',
        role: 'assistant',
        activeModel: 'qwen3.8-9b',
        createdAt: '2026-12-14T10:00:02.000Z',
        content: `结论如下：\n\n\`\`\`chart\n${paretoCode}\n\`\`\``,
      },
      responseB: {
        id: 'rb',
        role: 'assistant',
        activeModel: 'glm-5.3-flash',
        createdAt: '2026-12-14T10:00:03.000Z',
        content: '已通过看板输出山积平衡分析：\n\n[[comp_yamazumi]]',
        surfaces: [
          {
            surfaceId: 's_b_1',
            components: [
              {
                id: 'comp_yamazumi',
                kind: 'chart',
                chartType: 'yamazumi',
                title: '总装线山积图',
                xKey: 'station',
                series: [
                  { dataKey: 'va', name: 'VA' },
                  { dataKey: 'nva', name: 'NVA' },
                ],
                thresholds: { target: 60, unit: 's' },
                data: [
                  { station: 'OP10', va: 40, nva: 10 },
                  { station: 'OP20', va: 45, nva: 5 },
                ],
              },
            ],
          },
        ],
      },
      durationMsA: 1200,
      durationMsB: 1500,
    };

    const html = renderToStaticMarkup(
      React.createElement(ExperimentCard, {
        index: 1,
        experiment,
        settings,
        providers,
        judging: false,
        onJudge: () => {},
        onCancelJudge: () => {},
        onReuse: () => {},
        onAdopt: () => {},
        onJumpToKeys: () => {},
      }),
    );

    assert.ok(html.includes('A线停机柏拉图'), '组合 A 应渲染内联 ```chart 标题');
    assert.ok(html.includes('recharts-responsive-container'), '组合 A 应渲染 Recharts 图表容器而非退回原始代码块');
    assert.ok(!html.includes('"chartType":"pareto"'), '组合 A 不应退回成原始 JSON 代码块');
    assert.ok(html.includes('总装线山积图'), '组合 B 应通过 [[comp_id]] 渲染 surface 图表标题');
    assert.ok(html.includes('线平衡率'), '组合 B 应渲染 Yamazumi 线平衡率指标');
  });

  it('仅返回 surfaces（无正文文本）时，采用并继续按钮保持可用', () => {
    const experiment: CompareExperiment = {
      id: 'exp_surface_only',
      createdAt: '2026-12-14T10:00:00.000Z',
      spec: {
        base: settings,
        a: { variable: 'dag', disableDag: false },
        b: { variable: 'dag', disableDag: true },
      },
      userMessage: { id: 'u1', role: 'user', content: '看看板', createdAt: '' },
      responseA: {
        id: 'ra',
        role: 'assistant',
        content: '',
        createdAt: '',
        surfaces: [
          {
            surfaceId: 's_only',
            components: [
              {
                id: 'kpi_only',
                kind: 'metric_grid',
                title: '核心指标',
                items: [{ label: 'OEE', value: '88.2%' }],
              },
            ],
          },
        ],
      },
      responseB: {
        id: 'rb',
        role: 'assistant',
        content: '纯文本回答',
        createdAt: '',
      },
    };

    const html = renderToStaticMarkup(
      React.createElement(ExperimentCard, {
        index: 1,
        experiment,
        settings,
        providers,
        judging: false,
        onJudge: () => {},
        onCancelJudge: () => {},
        onReuse: () => {},
        onAdopt: () => {},
        onJumpToKeys: () => {},
      }),
    );

    assert.ok(html.includes('88.2%'), '纯 surface 回答应渲染核心指标');
    assert.ok(!html.includes('这一侧没有可继续的回答'), '两侧均有回答内容（含纯 surface）时不应显示无回答禁用提示');
  });

  it('A2UIRichMessageBody 支持自定义 fontScale 类名覆盖', () => {
    const html = renderToStaticMarkup(
      React.createElement(A2UIRichMessageBody, {
        content: '# 标题一\n\n正文内容与 `inline_code`',
        fontScale: {
          body: 'text-[15px]',
          h1: 'text-[16.5px]',
          h2: 'text-[15px]',
          h3: 'text-[14.5px]',
          code: 'text-[13px]',
          table: 'text-[13px]',
        },
      }),
    );
    assert.ok(html.includes('text-[15px]'), '应应用传入的 body 字号');
    assert.ok(html.includes('text-[16.5px]'), '应应用传入的 h1 字号');
    assert.ok(html.includes('text-[13px]'), '应应用传入的 code 字号');
  });

  it('聚焦按钮为纯图标、实测对比在评审卡片前且含对比内容摘要、评测方案与评审模型合并于评审卡内', () => {
    const experiment: CompareExperiment = {
      id: 'exp_layout_1',
      createdAt: '2026-12-14T10:00:00.000Z',
      spec: {
        base: settings,
        a: { variable: 'model', lightweight: ep('qwen3.8-9b'), escalation: ep('qwen4-35b-a3b') },
        b: { variable: 'model', lightweight: ep('glm-5.3-flash'), escalation: ep('glm-5.4') },
      },
      userMessage: { id: 'u1', role: 'user', content: '测试问题', createdAt: '' },
      responseA: { id: 'ra', role: 'assistant', content: '答案 A', createdAt: '' },
      responseB: { id: 'rb', role: 'assistant', content: '答案 B', createdAt: '' },
      durationMsA: 1000,
      durationMsB: 1500,
      planning: {
        status: 'ready',
        preferences: { mode: 'auto' },
        docs: [],
        draft: {
          version: 1,
          goal: '评估准确度与表达',
          items: [{ id: 'A1', label: '事实准确', weight: 100, rule: '无编造', why: '核心' }],
        },
      },
    };

    const html = renderToStaticMarkup(
      React.createElement(ExperimentCard, {
        index: 1,
        experiment,
        settings,
        providers,
        judging: false,
        onJudge: () => {},
        onPlanEdit: () => {},
        onReplan: () => {},
        onStopPlan: () => {},
        onCancelJudge: () => {},
        onReuse: () => {},
        onAdopt: () => {},
        onJumpToKeys: () => {},
      }),
    );

    assert.ok(html.includes('aria-label="扩展组合 A，收起组合 B"'), '左侧应有扩展 A 图标按钮的 aria-label');
    assert.ok(html.includes('aria-label="扩展组合 B，收起组合 A"'), '右侧应有扩展 B 图标按钮的 aria-label');
    assert.ok(!html.includes('>聚焦<'), '聚焦按钮不应再显示文字「聚焦」');
    assert.ok(!html.includes('>等宽<'), '聚焦按钮不应再显示文字「等宽」');
    assert.ok(html.includes('data-testid="metrics-summary"'), '实测对比顶部应包含对比内容摘要');
    assert.ok(html.includes('对比内容：'), '实测对比顶部摘要应标注对比内容');

    const metricsIdx = html.indexOf('实测对比（时间、Token');
    const judgeIdx = html.indexOf('核实输出与过程日志');
    const planIdx = html.indexOf('评测方案与评审选项');
    const modelFoldIdx = html.indexOf('评审模型（低频调整）');
    assert.ok(metricsIdx > -1 && judgeIdx > metricsIdx, '实测对比应位于评审卡片之前');
    assert.ok(planIdx > judgeIdx, '评测方案应嵌套在评审卡片之内');
    assert.ok(modelFoldIdx > planIdx, '评审模型应作为低频三级折叠置于评测方案与评审选项之内');
    assert.ok(!html.includes('评审设置 ▶') && !html.includes('评审设置 ▲'), '不应再保留独立的「评审设置」入口');
  });

  it('AssistantMessageView 在 hideCorrection 时隐藏选段纠错，默认仍保留', () => {
    const baseMsg = {
      id: 'm1',
      role: 'assistant' as const,
      content: '一条完整回答',
      createdAt: '2026-12-14T10:00:00.000Z',
      isStreaming: false,
    };
    const hiddenHtml = renderToStaticMarkup(
      React.createElement(AssistantMessageView, {
        message: baseMsg,
        fontSize: 'base',
        isStreaming: false,
        fallbackModelId: 'qwen3.8-9b',
        onDrillDown: () => {},
        onOpenSkillsSettings: () => {},
        onOpenDagSettings: () => {},
        onOpenCognitionSettings: () => {},
        hideCorrection: true,
      }),
    );
    const defaultHtml = renderToStaticMarkup(
      React.createElement(AssistantMessageView, {
        message: baseMsg,
        fontSize: 'base',
        isStreaming: false,
        fallbackModelId: 'qwen3.8-9b',
        onDrillDown: () => {},
        onOpenSkillsSettings: () => {},
        onOpenDagSettings: () => {},
        onOpenCognitionSettings: () => {},
      }),
    );
    assert.ok(!hiddenHtml.includes('data-testid="correction-action"'), 'hideCorrection 为 true 时应隐藏选段纠错');
    assert.ok(defaultHtml.includes('data-testid="correction-action"'), '默认普通会话应保留选段纠错');
  });

  it('串行后启动侧传入 runStartedAt 时，实时计时以实际开跑时间而非 createdAt 计算', () => {
    const oldCreatedAt = new Date(Date.now() - 65_000).toISOString();
    const msg = {
      id: 'm_serial_b',
      role: 'assistant' as const,
      content: '',
      createdAt: oldCreatedAt,
      runStartedAt: Date.now(),
      isStreaming: true,
      traces: [{ id: 't1', kind: 'route' as const, label: '路由中', status: 'running' as const }],
    };
    const html = renderToStaticMarkup(
      React.createElement(AssistantMessageView, {
        message: msg,
        fontSize: 'base',
        isStreaming: true,
        fallbackModelId: 'qwen3.8-9b',
        onDrillDown: () => {},
        onOpenSkillsSettings: () => {},
        onOpenDagSettings: () => {},
        onOpenCognitionSettings: () => {},
        hideCorrection: true,
      }),
    );
    assert.ok(!html.includes('1m '), `实时计时不应包含 createdAt 之前的等待时间，实际 HTML: ${html}`);
    assert.ok(html.includes('0.'), `实时计时应从 0.x 秒开始，实际 HTML: ${html}`);
  });
});
