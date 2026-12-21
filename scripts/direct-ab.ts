// Paired replay of deterministic decisions. "model" is an abstention, not an inferred model response.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import * as current from '../server/exec/router.ts';
import * as guard from '../server/exec/guard.ts';
import type { FastRouteContext } from '../server/exec/router.ts';

type Result = 'complete' | 'native' | 'pi' | 'clarify' | 'model';
const cases: [string, Result, Partial<FastRouteContext>?, boolean?][] = [
  ['你好', 'complete'],
  ['什么是 OEE', 'complete'],
  ['解释一下运行测试', 'complete'],
  ['什么是数据建模', 'complete'],
  ['什么是良率', 'complete'],
  ['解释一下工单', 'complete'],
  ['什么是设备报警', 'complete'],
  ['帮我汇总今天的质量异常', 'native'],
  ['生成一份周报 ppt', 'native'],
  [
    '帮我根据这个讨论整理一个对AgentNexus团队分享讲座的讲稿，html格式，图文并茂',
    'native',
    { docs: [{ fullText: '讨论内容\n'.repeat(4400) } as never] },
  ],
  ['按检验标准分类缺陷', 'native'],
  ['按模板生成今日产量日报', 'native'],
  ['每天生成产量日报', 'native'],
  ['按已有流程执行测试并生成 HTML 报告', 'native', { dagHit: true }],
  ['使用已注册技能执行测试', 'native', { customSkillHit: true }],
  ['按流程修复仓库 bug 并运行测试', 'pi', { dagHit: true }],
  ['跨系统追溯这批产品的良率下降原因', 'pi'],
  ['修改代码并生成 HTML 报告', 'pi'],
  ['修复仓库里的登录 bug 并运行测试', 'pi'],
  ['自主研究并反复验证', 'pi'],
  ['分析一下昨天的问题', 'clarify'],
  ['帮我分析一下这个', 'clarify'],
  ['总结这份附件', 'clarify'],
  ['分析一下昨天的问题', 'native', { hasHistory: true }],
  ['分析一下这个', 'native', { tables: [{} as never] }],
  ['取消订单 WO-1', 'native', {}, true],
  ['统计关闭订单数', 'native'],
  ['修改系统配置', 'native', {}, true],
  ['写入生产数据', 'native', {}, true],
  ['发送邮件给客户', 'native', {}, true],
  ['起草一封邮件', 'model'],
  ['生成报告并发送给客户', 'native', {}, true],
  ['随便聊聊最近的心情吧', 'model'],
  ['翻译：' + 'a'.repeat(1200), 'native'],
];
// Additional industrial paraphrases, scored separately from the regression set.
const validation: typeof cases = [
  ['什么是设备利用率？', 'complete'],
  ['查一下这条线的昨天工单', 'native'],
  ['请分析昨日异常', 'clarify'],
  ['请把附件概括一下', 'clarify'],
  ['我们每批按规则分派订单异常', 'native'],
  ['查一下昨天的设备报警', 'native'],
  ['讨论一下如何运行测试', 'complete'],
  ['对比两个季度的库存并生成 HTML 文件', 'native'],
  ['重构登录模块后执行单测', 'pi'],
  ['按已注册的工作流执行测试', 'native', { dagHit: true }],
  ['梳理今天质量异常并推送到钉钉群', 'native', {}, true],
  ['把日报发给供应商', 'native', {}, true],
  ['请将生产数据更新为最新值', 'native', {}, true],
  ['请解释一下什么是工单', 'complete'],
  ['统计本月取消的订单数量', 'native'],
  ['帮我修改代码并反复验证', 'pi'],
];
async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'route-ab-'));
  try {
    const base = '4119db1';
    for (const file of ['router', 'guard', 'documentPlan', 'cognitionIntent']) {
      const src = execFileSync(
        'git',
        ['show', base + ':server/' + (file === 'cognitionIntent' ? '' : 'exec/') + file + '.ts'],
        { encoding: 'utf8' },
      );
      writeFileSync(join(dir, file + '.ts'), src.replace('../cognitionIntent.ts', './cognitionIntent.ts'));
    }
    const load = (id: string) => import(pathToFileURL(join(dir, id + '.ts')).href);
    const old = await load('router'),
      risk = await load('guard');
    for (const suite of [cases, validation]) {
      const results = suite.map(([prompt, expected, extra, approval = false]) => {
        const ctx = { prompt, tables: [], docs: [], ...extra };
        function predict(r: typeof current, g: typeof guard) {
          const hit = r.fastRoute(ctx),
            write = g.assessRisk(prompt).level === 'write';
          const route =
            write && (!hit || hit.target === 'complete')
              ? 'native'
              : hit?.ruleId === 'clarify'
                ? 'clarify'
                : (hit?.target ?? 'model');
          return { route, write };
        }
        return {
          prompt: prompt.slice(0, 70),
          expected,
          approval,
          A: predict(old, risk),
          B: predict(current, guard),
        };
      });
      for (const key of ['A', 'B'] as const) {
        const wrong = results.filter((r) => r[key].route !== r.expected);
        console.log(
          key,
          JSON.stringify({
            total: results.length,
            correct: results.length - wrong.length,
            overEscalations: wrong.filter(
              (r) =>
                r[key].route === 'pi' ||
                (r[key].route === 'native' && ['complete', 'clarify'].includes(r.expected)),
            ).length,
            missedApproval: results.filter((r) => r.approval && !r[key].write).length,
            excessApproval: results.filter((r) => !r.approval && r[key].write).length,
            unresolved: results.filter((r) => r[key].route === 'model').length,
          }),
        );
      }
      console.table(
        results.map((r) => ({
          prompt: r.prompt,
          expected: r.expected,
          A: r.A.route,
          B: r.B.route,
          approval: r.approval,
          guardA: r.A.write,
          guardB: r.B.write,
        })),
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
void main();
