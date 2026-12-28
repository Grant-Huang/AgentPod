/**
 * 页面脚本语法检查（供 server/exec/pageEdit.ts 与 lectureTools.ts 的生成网页复用）。
 *
 * 工作桌面已全面切换为纯宿主 React 声明式渲染，不再经由 solidify-round 执行内联 HTML 脚本门禁。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkPageScripts, describePageScriptProblems } from '../server/pageScriptCheck.ts';

// #152 的原始写法：`?x.y.z` 之后缺了 `: 0`，逗号变成 num() 的参数分隔符
const BROKEN = `function num(v,d){return typeof v==='number'?v:d}
const state={snap:{currentAllocation:{hours:3}}};
const row={alloc:num(state.snap&&state.snap.currentAllocation?state.snap.currentAllocation.hours,0),};`;

const page = (script: string, attrs = '') =>
  `<!DOCTYPE html>\n<html>\n<body>\n<div id="app">正在初始化…</div>\n<script${attrs}>\n${script}\n</script>\n</body>\n</html>`;

describe('checkPageScripts', () => {
  it('抓到三元表达式缺 else 的语法错误，并给出整份页面里的行号', () => {
    const html = page(BROKEN);
    const problems = checkPageScripts(html);
    assert.equal(problems.length, 1);
    assert.equal(problems[0].block, 1);
    assert.match(problems[0].message, /Unexpected token/);
    // 出错的是脚本第 3 行；脚本正文从页面第 6 行开始，所以应指向页面第 8 行
    assert.equal(problems[0].line, 8);
    assert.match(describePageScriptProblems(problems), /第 1 个脚本块（页面第 8 行）/);
  });

  it('合法脚本、没有脚本的页面都不报错', () => {
    assert.deepEqual(checkPageScripts(page('const a = 1 ? 2 : 0; console.log(a);')), []);
    assert.deepEqual(checkPageScripts('<html><body>x</body></html>'), []);
    assert.deepEqual(checkPageScripts(page('')), []);
  });

  it('只检查内联经典脚本：module、带 src、JSON 数据块都跳过', () => {
    assert.deepEqual(checkPageScripts(page(BROKEN, ' type="module"')), []);
    assert.deepEqual(checkPageScripts(page(BROKEN, ' src="/x.js"')), []);
    assert.deepEqual(checkPageScripts(page('{"a":,}', ' type="application/json"')), []);
    assert.equal(checkPageScripts(page(BROKEN, ' type="text/javascript"')).length, 1);
  });

  it('多个脚本块时分别报告，序号只数被检查的块', () => {
    const html = `<html><body><script>var a = ;</script><script type="module">oops(</script><script>var b = 1;</script><script>if (</script></body></html>`;
    const problems = checkPageScripts(html);
    assert.deepEqual(problems.map((p) => p.block), [1, 3]);
  });

  it('只解析不执行：脚本里的副作用不会在服务端发生', () => {
    const g = globalThis as unknown as { __pageScriptRan?: boolean };
    delete g.__pageScriptRan;
    checkPageScripts(page('globalThis.__pageScriptRan = true;'));
    assert.equal(g.__pageScriptRan, undefined);
  });
});
