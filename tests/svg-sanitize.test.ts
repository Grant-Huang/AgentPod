/**
 * SVG 产物（create_artifact 的 svg 格式）：服务端净化 / 校验 / 路由。
 *
 * 要守住的几件事：
 *  - 安全：脚本、事件属性、外部地址、内嵌网页元素带不过来（解析后按白名单重建，不是“查一下”）；
 *  - 失败要给模型能照着改的原因（拒绝），布局类问题只警告不拒绝；
 *  - 重建后的 SVG 能直接用 <img> 渲染：带命名空间、viewBox、宽高；
 *  - 路由：信息图 / 流程图 / 海报 / 图标走 SVG 技能；点名 Mermaid、要生成 md / html 文件的不被抢走。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createArtifactFile, getStoredArtifact } from '../server/artifacts.ts';
import { fastRoute, isSvgDesignRequest, wantsInlineFigure } from '../server/exec/router.ts';
import { shouldBypassSmallModelRouter } from '../server/harness/route.ts';
import { listAllSkills } from '../server/skills.ts';
import { CONCEPT_FIGURE_RULES } from '../server/svgRules.ts';
import { checkMarkdownSvgs, inlineSvgsIntoHtml, parseInlineSvgsArg } from '../server/svgSanitize.ts';
import { estimateTextWidth, sanitizeSvg, SvgRejectedError } from '../src/shared/svgSanitize.ts';

/** 一个像样的最小流程图：胶囊 + 矩形 + 箭头 + 居中文字 */
const FLOW = `<?xml version="1.0" encoding="UTF-8"?>
<!-- 注释会被去掉 -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" width="600" height="400">
  <title>注册流程</title>
  <defs>
    <marker id="arrow" markerWidth="10" markerHeight="8" refX="9" refY="4" orient="auto"><path d="M0,0 L10,4 L0,8 Z" fill="#475569"/></marker>
    <linearGradient id="g1" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2563eb"/><stop offset="1" stop-color="#1d4ed8"/></linearGradient>
  </defs>
  <rect x="100" y="100" width="240" height="80" rx="40" fill="url(#g1)"/>
  <text x="220" y="148" text-anchor="middle" font-size="20" fill="#fff" font-family="PingFang SC, sans-serif">开始 &amp; 登录</text>
  <line x1="340" y1="140" x2="500" y2="140" stroke="#475569" stroke-width="2" marker-end="url(#arrow)"/>
</svg>`;

const reject = (src: string): string => {
  try {
    sanitizeSvg(src);
  } catch (e) {
    assert.ok(e instanceof SvgRejectedError, '应抛 SvgRejectedError');
    return (e as Error).message;
  }
  assert.fail('应该被拒绝');
};

const wrap = (inner: string): string => `<svg viewBox="0 0 1000 600">${inner}</svg>`;

describe('sanitizeSvg：正常输入', () => {
  it('流程图通过；输出带命名空间、viewBox、宽高（按 viewBox 重写），注释和 XML 声明被去掉', () => {
    const r = sanitizeSvg(FLOW);
    assert.equal(r.width, 1200);
    assert.equal(r.height, 800);
    assert.ok(r.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" width="1200" height="800"'));
    assert.ok(!r.svg.includes('<?xml') && !r.svg.includes('注释'));
    assert.ok(r.svg.includes('marker-end="url(#arrow)"'));
    assert.ok(r.svg.includes('开始 &amp; 登录'), '文字里的 & 重新转义');
    assert.deepEqual(r.warnings, []);
  });

  it('幂等：净化后的结果再净化，内容不变', () => {
    const once = sanitizeSvg(FLOW).svg;
    assert.equal(sanitizeSvg(once).svg, once);
  });

  it('xlink:href 与 style 属性被折算成标准属性；不认识的属性丢弃并给警告', () => {
    const r = sanitizeSvg(
      wrap('<defs><g id="a"><circle cx="5" cy="5" r="4"/></g></defs><use xlink:href="#a" class="x" data-k="1"/><rect width="50" height="20" style="fill:#fff;stroke:#000;position:absolute"/>'),
    );
    assert.ok(r.svg.includes('<use href="#a"/>'));
    assert.ok(r.svg.includes('fill="#fff"') && r.svg.includes('stroke="#000"'));
    assert.ok(!r.svg.includes('style=') && !r.svg.includes('position'));
    assert.ok(r.warnings.some((w) => w.includes('class') && w.includes('data-k')), r.warnings.join('|'));
  });
});

describe('sanitizeSvg：安全（解析后按白名单重建）', () => {
  it('脚本、样式、图片、内嵌网页元素、滤镜、链接都被拒绝，且原因可读', () => {
    const cases: Array<[string, string]> = [
      ['<script>alert(1)</script>', 'script'],
      ['<style>rect{fill:red}</style>', '<style>'],
      ['<image href="http://evil/x.png" width="10" height="10"/>', '<image>'],
      ['<foreignObject width="10" height="10"><div>x</div></foreignObject>', 'foreignObject'],
      ['<filter id="f"><feGaussianBlur stdDeviation="2"/></filter>', '<filter>'],
      ['<a href="http://evil"><rect width="1" height="1"/></a>', '<a>'],
      ['<animate attributeName="x" from="0" to="9"/>', '<animate>'],
    ];
    for (const [inner, hint] of cases) {
      const msg = reject(wrap(inner));
      assert.ok(msg.includes(hint) || msg.includes('不允许'), `${inner} → ${msg}`);
    }
  });

  it('事件属性被丢弃，不会出现在结果里', () => {
    const r = sanitizeSvg(wrap('<rect width="10" height="10" onclick="alert(1)" onload="x()"/>'));
    assert.ok(!/onclick|onload|alert/.test(r.svg), r.svg);
    assert.ok(r.warnings.some((w) => w.includes('onclick')));
  });

  it('外部地址、javascript:、data:、非本图引用一律拒绝', () => {
    for (const v of [
      'fill="url(http://evil/x#a)"',
      'fill="url(&quot;//evil&quot;)"',
      'fill="javascript:alert(1)"',
      'stroke="data:text/html,x"',
      'fill="url(#a) url(x)"',
    ]) {
      assert.ok(reject(wrap(`<rect width="1" height="1" ${v}/>`)).length > 0, v);
    }
    assert.ok(reject(wrap('<use href="http://evil/x.svg#a"/>')).includes('#'));
    assert.ok(reject(wrap('<use href="data:image/svg+xml,x"/>')).includes('#'));
  });

  it('DOCTYPE、实体声明、CDATA、处理指令、未知实体都拒绝', () => {
    assert.ok(reject('<!DOCTYPE svg><svg viewBox="0 0 100 100"/>').includes('DOCTYPE'));
    assert.ok(reject('<!DOCTYPE svg [<!ENTITY x "y">]><svg viewBox="0 0 100 100"/>').includes('DOCTYPE'));
    assert.ok(reject(wrap('<text x="1" y="1"><![CDATA[x]]></text>')).includes('CDATA'));
    assert.ok(reject(wrap('<text x="1" y="1">&nbsp;</text>')).includes('&nbsp;'));
    assert.ok(reject(wrap('<text x="1" y="1">a & b</text>')).includes('&amp;'));
  });

  it('<use> 只能指向同一张图里的元素，且目标里不能再有 <use>（防指数展开）', () => {
    const msg = reject(wrap('<defs><g id="a"><use href="#b"/></g><g id="b"><rect width="1" height="1"/></g></defs><use href="#a"/>'));
    assert.ok(msg.includes('嵌套'), msg);
  });

  it('路径数据和 points 只能含合法字符', () => {
    assert.ok(reject(wrap('<path d="M0 0 L10 10 alert(1)"/>')).includes('d'));
    assert.ok(reject(wrap('<polygon points="0,0 10,10 x"/>')).includes('points'));
  });
});

describe('sanitizeSvg：语法与结构错误给出可改的原因', () => {
  it('缺 viewBox / viewBox 不合法 / 画布过大', () => {
    assert.ok(reject('<svg width="100" height="100"/>').includes('viewBox'));
    assert.ok(reject('<svg viewBox="0 0 0 0"/>').includes('viewBox'));
    assert.ok(reject('<svg viewBox="0 0 99999 100"/>').includes('16 到 5000'));
  });

  it('标签不匹配、前面有说明文字、没有根元素、根不是 svg、重复 id', () => {
    assert.ok(reject('<svg viewBox="0 0 200 200"><g></svg>').includes('不匹配'));
    assert.ok(reject('下面是图：<svg viewBox="0 0 200 200"/>').includes('开头'));
    assert.ok(reject('').includes('为空'));
    assert.ok(reject('<div viewBox="0 0 200 200"/>').includes('根元素必须是 <svg>'));
    assert.ok(reject(wrap('<rect id="a" width="1" height="1"/><rect id="a" width="1" height="1"/>')).includes('重复'));
  });

  it('非空白文字放在 <text> 之外会被指出', () => {
    assert.ok(reject(wrap('<g>漏了 text 标签</g>')).includes('<text>'));
  });

  it('体量上限：过长源码、过多元素', () => {
    assert.ok(reject(`<svg viewBox="0 0 200 200">${'<rect width="1" height="1"/>'.repeat(3100)}</svg>`).includes('元素超过'));
    assert.ok(reject(`<svg viewBox="0 0 200 200"><!--${'x'.repeat(200_001)}--></svg>`).includes('超过'));
  });

  it('一次最多列出几条错误，且只列一遍', () => {
    const msg = reject(wrap('<script/><style/><image/><filter/><pattern/><mask/><symbol/><script/>'));
    const lines = msg.split('\n').filter((l) => /^\d+\./.test(l));
    assert.ok(lines.length <= 6 && lines.length >= 3, msg);
  });
});

describe('sanitizeSvg：布局警告（不拒绝）', () => {
  it('文字估计超出画布右边界 / 左边界', () => {
    const r = sanitizeSvg(
      '<svg viewBox="0 0 400 200"><text x="380" y="50" font-size="20">这是一段非常非常长的中文说明文字</text>' +
        '<text x="10" y="100" font-size="20" text-anchor="end">这是一段非常非常长的中文说明文字</text></svg>',
    );
    assert.ok(r.warnings.some((w) => w.includes('右边界')), r.warnings.join('|'));
    assert.ok(r.warnings.some((w) => w.includes('左边界')), r.warnings.join('|'));
  });

  it('居中放在框里的文字、带 transform 的文字不误报', () => {
    const ok = sanitizeSvg('<svg viewBox="0 0 400 200"><text x="200" y="50" font-size="20" text-anchor="middle">短标题</text></svg>');
    assert.deepEqual(ok.warnings, []);
    const moved = sanitizeSvg('<svg viewBox="0 0 400 200"><g transform="translate(-300,0)"><text x="390" y="50" font-size="20">这是一段非常非常长的中文说明</text></g></svg>');
    assert.deepEqual(moved.warnings, []);
  });

  it('多行 tspan 各自按自己的 x 估算；引用不存在的 id 给警告', () => {
    const r = sanitizeSvg(
      '<svg viewBox="0 0 400 200"><text font-size="20"><tspan x="10" y="30">第一行</tspan><tspan x="380" y="60">第二行超出右边界的文字</tspan></text>' +
        '<rect width="10" height="10" fill="url(#nope)"/></svg>',
    );
    assert.ok(r.warnings.some((w) => w.includes('第二行')), r.warnings.join('|'));
    assert.ok(!r.warnings.some((w) => w.includes('第一行')));
    assert.ok(r.warnings.some((w) => w.includes('#nope')));
  });

  it('文字宽度估算：中文按 1 个字号，英文数字约 0.55 倍', () => {
    assert.equal(estimateTextWidth('中文', 20), 40);
    assert.ok(Math.abs(estimateTextWidth('abcd', 20) - 44) < 1e-9);
    assert.ok(estimateTextWidth('1234', 20) > estimateTextWidth('abcd', 20));
  });
});

describe('create_artifact 的 svg 格式', () => {
  it('登记为 svg 产物：文件名、类型、预览内容是重建后的源码，下载按 image/svg+xml', async () => {
    const a = await createArtifactFile({ format: 'svg', title: '注册流程', content: FLOW });
    assert.equal(a.format, 'svg');
    assert.equal(a.fileName, '注册流程.svg');
    assert.ok(a.previewContent?.startsWith('<svg xmlns='));
    const stored = getStoredArtifact(a.artifactId);
    assert.ok(stored?.mimeType.startsWith('image/svg+xml'));
    assert.equal(stored?.buffer.toString('utf8'), a.previewContent);
  });

  it('净化警告随产物返回（给模型改），不合格抛出可读原因', async () => {
    const warn = await createArtifactFile({
      format: 'svg', title: '超出', content: '<svg viewBox="0 0 400 200"><text x="380" y="50" font-size="20">这是一段非常非常长的中文说明文字</text></svg>',
    });
    assert.ok(warn.warnings && warn.warnings.length > 0);
    await assert.rejects(
      createArtifactFile({ format: 'svg', title: '坏图', content: wrap('<script>alert(1)</script>') }),
      (e: Error) => e instanceof SvgRejectedError && e.message.includes('script'),
    );
    await assert.rejects(createArtifactFile({ format: 'svg', title: '空', content: '' }), /为空/);
  });
});

describe('路由：信息图 / 流程图走 SVG 技能', () => {
  it('isSvgDesignRequest：设计类说法命中；点名 Mermaid、纯概念提问不命中', () => {
    for (const p of [
      '画一张用户注册的流程图', '帮我设计一张产品信息图', '做个公司 logo', '生成一份活动海报', '来一个服务器架构示意图',
      '输出 SVG', '信息图设计一下这份季度回顾', '绘制一个泳道图',
    ]) assert.equal(isSvgDesignRequest(p), true, p);
    for (const p of ['用 mermaid 画一个流程图', '什么是流程图', '流程图和甘特图有什么区别', '帮我总结一下会议纪要']) {
      assert.equal(isSvgDesignRequest(p), false, p);
    }
  });

  it('要求回答配图：规则直接升到 Native；说了不要图、只是谈到图的不算', () => {
    for (const p of ['配图解释 PDCA 为什么能持续改进。', '解释一下看板拉动，配一张图', '画图说明三班倒怎么交接', '图解五个为什么', '用图说明牛鞭效应'])
      assert.equal(fastRoute({ prompt: p, tables: [], docs: [] })?.target, 'native', p);
    for (const p of ['解释 PDCA，不用配图', '什么是流程图', '解释 PDCA 为什么能持续改进'])
      assert.equal(wantsInlineFigure(p), false, p);
  });

  it('fastRoute：直接升到 Native（Direct 没有工具面，只会把源码贴进对话）', () => {
    assert.equal(fastRoute({ prompt: '画一张用户注册的流程图', tables: [], docs: [] })?.target, 'native');
  });

  it('确定性路由：命中内置技能 artifact-svg-design；要生成 html / md 文件的仍走原来的产物技能；有表格不抢走', () => {
    const skills = listAllSkills();
    assert.ok(skills.some((s) => s.id === 'artifact-svg-design' && s.tools.includes('create_artifact')));
    const hit = shouldBypassSmallModelRouter('画一张用户注册的流程图', [], [], skills, 0);
    assert.equal(hit?.workflow, 'artifact_creation');
    assert.deepEqual(hit?.matchedSkillIds, ['artifact-svg-design']);

    const html = shouldBypassSmallModelRouter('生成一个包含流程图的 html 网页', [], [], skills, 0);
    assert.deepEqual(html?.matchedSkillIds, ['artifact-md-html']);

    const withTable = shouldBypassSmallModelRouter('画一张信息图', [{ tableName: '销量' } as never], [], skills, 0);
    assert.notDeepEqual(withTable?.matchedSkillIds, ['artifact-svg-design']);
  });
});

// ─────────────────────────── HTML 里内联 SVG（占位符 + svgs 参数） ───────────────────────────

const flow = (extra = '') =>
  `<svg viewBox="0 0 200 100"><defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10z"/></marker><linearGradient id="g"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#ccc"/></linearGradient></defs><rect id="box" x="10" y="10" width="60" height="30" fill="url(#g)"/><line x1="70" y1="25" x2="150" y2="25" stroke="#333" marker-end="url(#ar)"/>${extra}</svg>`;

describe('sanitizeSvg 选项：id 前缀与错误标签', () => {
  it('idPrefix 同时改写 id、href、url(#…) 引用，并输出可缩放的根', () => {
    const r = sanitizeSvg(
      `<svg viewBox="0 0 100 100"><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient><rect id="r" width="5" height="5"/></defs><use href="#r"/><rect width="9" height="9" fill="url(#g)"/></svg>`,
      { idPrefix: 'a-' }
    );
    assert.ok(r.svg.includes('id="a-g"') && r.svg.includes('id="a-r"'));
    assert.ok(r.svg.includes('href="#a-r"') && r.svg.includes('url(#a-g)'));
    assert.ok(r.svg.includes('width="100%"') && r.svg.includes('max-width:100px'));
    assert.ok(!/ height="100"/.test(r.svg));
  });

  it('label 会加在每一条错误前面，errors 列表可单独取出', () => {
    try {
      sanitizeSvg('<svg viewBox="0 0 100 100"><script>1</script></svg>', { label: '第 2 张图（id=x）：' });
      assert.fail('应当抛错');
    } catch (e) {
      assert.ok(e instanceof SvgRejectedError);
      assert.ok(e.errors.length > 0 && e.errors.every((m) => m.startsWith('第 2 张图（id=x）：')));
    }
  });
});

describe('inlineSvgsIntoHtml：占位符替换', () => {
  const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`;

  it('多张图都带同名 id 也不会串：各自加前缀，占位符被替换，其余 HTML 原样保留', () => {
    const html = page('<h1>说明</h1><!--svg:a--><p>中间</p><!-- svg:b -->');
    const r = inlineSvgsIntoHtml(html, [{ id: 'a', content: flow() }, { id: 'b', content: flow() }]);
    assert.ok(r.html.includes('<h1>说明</h1>') && r.html.includes('<p>中间</p>'));
    assert.ok(!r.html.includes('<!--svg:') && !r.html.includes('svg:b'));
    assert.ok(r.html.includes('id="a-ar"') && r.html.includes('id="b-ar"'));
    assert.ok(r.html.includes('url(#a-g)') && r.html.includes('url(#b-g)'));
    // 每个 id 在整页里只出现一次
    const ids = [...r.html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(ids).size, ids.length);
  });

  it('只处理占位符：HTML 里手写的 <svg>（可能被脚本操作）原样保留', () => {
    const hand = '<svg id="chart" viewBox="0 0 10 10" onclick="x()"><rect class="bar" width="1" height="1"/></svg>';
    const r = inlineSvgsIntoHtml(page(`${hand}<!--svg:a-->`), [{ id: 'a', content: flow() }]);
    assert.ok(r.html.includes(hand));
  });

  it('占位符没有对应的图、占位符重复、svgs 里 id 不合法或重复：一次性全部列出', () => {
    try {
      inlineSvgsIntoHtml(page('<!--svg:a--><!--svg:a--><!--svg:ghost-->'), [
        { id: 'a', content: flow() }, { id: 'a', content: flow() }, { id: '1bad', content: flow() },
      ]);
      assert.fail('应当抛错');
    } catch (e) {
      assert.ok(e instanceof SvgRejectedError);
      const m = e.message;
      assert.ok(m.includes('ghost') && m.includes('多次') && m.includes('重复') && m.includes('不合法'));
    }
  });

  it('某几张图不合格：按图指明原因，其他合格的不影响汇总，且整体拒绝', () => {
    try {
      inlineSvgsIntoHtml(page('<!--svg:ok--><!--svg:bad1--><!--svg:bad2-->'), [
        { id: 'ok', content: flow() },
        { id: 'bad1', content: '<svg viewBox="0 0 10 10"><script>1</script></svg>' },
        { id: 'bad2', content: '<svg><rect width="1" height="1"/></svg>' },
      ]);
      assert.fail('应当抛错');
    } catch (e) {
      assert.ok(e instanceof SvgRejectedError);
      assert.ok(e.message.includes('id=bad1') && e.message.includes('id=bad2'));
      assert.ok(!e.message.includes('id=ok'));
      assert.ok(e.message.includes('svgs'));
    }
  });

  it('没用到的图只给警告；图的警告带上第几张与 id；超过 12 张拒绝', () => {
    const r = inlineSvgsIntoHtml(page('<!--svg:a-->'), [
      { id: 'a', content: '<svg viewBox="0 0 100 100"><text x="90" y="50" font-size="20">超出画布的一行很长的文字</text></svg>' },
      { id: 'unused', content: flow() },
    ]);
    assert.ok(r.warnings.some((w) => w.startsWith('第 1 张图（id=a）：')));
    assert.ok(r.warnings.some((w) => w.includes('unused')));
    const many = Array.from({ length: 13 }, (_, i) => ({ id: `f${i}`, content: flow() }));
    assert.throws(() => inlineSvgsIntoHtml(page(''), many), /最多 12/);
  });

  it('替换内容里的 $ 符号不会被当作替换模式', () => {
    const r = inlineSvgsIntoHtml(page('<!--svg:a-->'), [{ id: 'a', content: '<svg viewBox="0 0 100 100"><text x="5" y="20" font-size="12">$&amp; $1 $$</text></svg>' }]);
    assert.ok(r.html.includes('$&amp; $1 $$'));
  });
});

describe('parseInlineSvgsArg 与 createArtifactFile(html + svgs)', () => {
  it('数组与数组的 JSON 字符串都接受，空或坏输入返回 undefined', () => {
    assert.equal(parseInlineSvgsArg(undefined), undefined);
    assert.equal(parseInlineSvgsArg('不是 json'), undefined);
    assert.equal(parseInlineSvgsArg([]), undefined);
    assert.deepEqual(parseInlineSvgsArg('[{"id":"a","content":"<svg/>"}]'), [{ id: 'a', content: '<svg/>' }]);
    assert.deepEqual(parseInlineSvgsArg([{ id: 'a' }]), [{ id: 'a', content: '' }]);
  });

  it('html 产物：预览与下载内容都是替换后的完整页面；不合格抛错；不带 svgs 时与原来一致', async () => {
    const html = '<!doctype html><html><body><h1>t</h1><!--svg:a--></body></html>';
    const ok = await createArtifactFile({ format: 'html', title: '页', content: html, svgs: [{ id: 'a', content: flow() }] });
    assert.ok(ok.previewContent?.includes('id="a-ar"') && !ok.previewContent?.includes('<!--svg:a-->'));
    await assert.rejects(
      createArtifactFile({ format: 'html', title: '页', content: html, svgs: [{ id: 'a', content: '<svg viewBox="0 0 9 9"><script/></svg>' }] }),
      /id=a/
    );
    const plain = await createArtifactFile({ format: 'html', title: '页', content: html });
    assert.equal(plain.previewContent, html);
  });
});

describe('小图与 Markdown 里的 ```svg 代码块', () => {
  it('时序条、小图标这类小画布通过；过小的仍拒绝', () => {
    assert.equal(sanitizeSvg('<svg viewBox="0 0 140 58"><rect x="4" y="8" width="79" height="16" rx="4"/></svg>').height, 58);
    assert.equal(sanitizeSvg('<svg viewBox="0 0 24 24"><path d="M4 12h16"/></svg>').width, 24);
    assert.ok(reject('<svg viewBox="0 0 8 8"/>').includes('16 到 5000'));
  });

  it('画得出来的不报警告；画不出来的指明第几个；其他语言的代码块不检查', () => {
    const good = '```svg\n<svg viewBox="0 0 200 100"><rect width="9" height="9"/></svg>\n```';
    const bad = '```svg\n<svg viewBox="0 0 200 100"><script>1</script></svg>\n```';
    assert.deepEqual(checkMarkdownSvgs(`# 标题\n\n${good}\n\n\`\`\`xml\n<svg/>\n\`\`\``), []);
    const warnings = checkMarkdownSvgs(`${good}\n\n正文\n\n${bad}\n`);
    assert.ok(warnings.length > 0 && warnings.every((w) => w.startsWith('第 2 个图示代码块（svg）：')), warnings.join('\n'));
  });

  it('markdown 产物：svg 代码块有问题时带警告返回，正文原样保留', async () => {
    const content = '# 文\n\n```svg\n<svg viewBox="0 0 200 100"><image href="http://x/a.png"/></svg>\n```';
    const a = await createArtifactFile({ format: 'markdown', title: '文', content });
    assert.equal(a.previewContent, content);
    assert.ok(a.warnings?.length);
    assert.equal((await createArtifactFile({ format: 'markdown', title: '文', content: '# 无图' })).warnings, undefined);
  });

  it('会产出 SVG 的两个内置技能都带概念图画法', () => {
    for (const id of ['artifact-svg-design', 'artifact-md-html']) {
      assert.ok(listAllSkills().find((s) => s.id === id)?.instructions.includes(CONCEPT_FIGURE_RULES), id);
    }
  });
});
