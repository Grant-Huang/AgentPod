// Paired replay of deterministic decisions. "model" is an abstention, not an inferred model response.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import * as current from '../server/exec/router.ts';
import * as guard from '../server/exec/guard.ts';
import type { FastRouteContext } from '../server/exec/router.ts';

type Result = 'complete' | 'native' | 'pi' | 'clarify' | 'model';
type Row = { suite: string; prompt: string; route: Result; approval: boolean; context?: { longDoc?: boolean; table?: boolean } & Partial<FastRouteContext> };
// 题目在 datasets/routing/cases.json，与交付需求对照（scripts/delivery-eval.ts）共用
const rows: Row[] = JSON.parse(readFileSync(new URL('../datasets/routing/cases.json', import.meta.url), 'utf8')).cases;
const suiteOf = (name: string) => rows.filter((r) => r.suite === name).map((r): [string, Result, Partial<FastRouteContext>, boolean] => {
  const { longDoc, table, ...extra } = r.context ?? {};
  return [r.prompt, r.route, {
    ...extra,
    ...(longDoc ? { docs: [{ fullText: '讨论内容\n'.repeat(4400) } as never] } : {}),
    ...(table ? { tables: [{} as never] } : {}),
  }, r.approval];
});
const cases = suiteOf('regression');
// Additional industrial paraphrases, scored separately from the regression set.
const validation = suiteOf('paraphrase');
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
