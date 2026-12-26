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
import { CognitionSettingsPanel } from '../src/components/CognitionSettingsPanel.tsx';
import { ExperimentCard } from '../src/components/compare/ExperimentCard.tsx';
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

    const render = () => renderToStaticMarkup(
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

    const html = render();
    assert.match(html, /<details[^>]*><summary[^>]*>提交偏好供复核/);
    const form = html.split('提交偏好供复核')[1].split('</form>')[0];
    assert.doesNotMatch(form, /A线停机柏拉图|总装线山积图|分析 A 线/);
    for (const state of [{ stopped: true }, { isStreaming: true }, { error: '失败' }]) {
      const original = experiment.responseA;
      experiment.responseA = { ...original, ...state };
      assert.doesNotMatch(render(), /提交偏好供复核/);
      experiment.responseA = original;
    }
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
});

it('设置页只展示待审操作，批准前要求适用词和反例词', () => {
  const html = renderToStaticMarkup(React.createElement(CognitionSettingsPanel, {
    section: 'taste', onRefreshCognition: async () => {}, onFeedback: () => {}, onHandoff: () => {},
    snapshot: {
      soul: { identity: '', principles: [], boundaries: [], updatedAt: '' },
      proposals: [], memories: [], tasteRules: [], headerTasteRuleIds: [],
      feedbackHistory: (['pending', 'rejected', 'approved'] as const).map(status => ({
        id: status, winner: 'b' as const, promptSnippet: '产线周报', createdAt: '',
        candidate: { status, dimension: 'charts' as const, rule: '候选-' + status, antiPatterns: [] },
      })),
    },
  }));
  assert.match(html, /待复核偏好（1）/);
  assert.match(html, /候选-pending/);
  assert.doesNotMatch(html, /候选-(approved|rejected)/);
  for (const name of ['include', 'exclude']) assert.match(html, new RegExp('<input[^>]*required[^>]*name="' + name + '"'));
});
