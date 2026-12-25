/**
 * 概念图的选图与画法规则（注入到会让模型画 SVG 的提示词里）。
 *
 * 为什么需要：只告诉模型“可以画图”，得到的多是几个方框连一条线，不比列表多说什么。
 * 这里要求先找出内容里的关系，再按关系选图型。diagram 支持的五种图型只让模型填内容，
 * 坐标由 src/shared/figureLayout.ts 计算；其余图型仍由模型手写 SVG。
 * 提示词只影响画什么、画得好不好；安全和格式由 src/shared/svgSanitize.ts 的代码把关。
 */

/** 完整版：放进会产出 SVG 的技能指令里。 */
export const CONCEPT_FIGURE_RULES =
  '概念图画法：' +
  '① 先选关系，再画图：从内容里找出读者只看文字难以看清的关系，一张图只讲清一个判断，图名写出这个判断。只是把列表换成方框的图不要画。' +
  '② 按关系选图型，先看 diagram 的五种 type，不要什么都画成方框连线：阶段推进、路线图用 timeline（stages，可写进入下一阶段的条件 gate）；同一组维度比较 2–4 个对象用 compare（columns 只写对象，每行 cells 与它一一对应）；依次过关的检查或排查用 checks（title 写查什么，fail 写不通过怎么处理，result 写全部通过的结果）；3–6 步首尾相接、反复进行用 cycle；分流汇合、上下依赖、分层架构用 relation。同一篇里有几张图时，几种图型都合适就不要连用同一种，但不要为了变化硬套。其他关系手写 SVG：两个独立维度的组合用四象限（轴名和高低两端都要标）；三方互相作用用三角或环形，边上写作用；重叠、并行用时序条或泳道；随时间变化的差距用趋势曲线。' +
  '③ 这五种图一律用 diagram，写明 type、只填该图型的字段，不要手写坐标。relation 的写法：zones 是从上到下的分区，只有同级的分区才并排（给后一个写 beside: true），上游单独占一行；反馈画成线，不另设分区；每个分区放 1–6 个节点，节点写短标题（不超过 12 字）加一行说明；edges 写 from、to、label、kind，kind 用 main（主路径）、optional（可选）、feedback（只用于结果回到前面的环节）、support（支撑）。某一层对整层的关系直接连分区 id，不要逐个节点连。位置、走线、图例由系统生成。' +
  '④ relation 在内容支撑得起时可以画复杂：3–6 个分区、10–25 个节点，至少一条说明结果如何影响前面环节的反馈；关键关系写上传递的内容，不要每条线都写字。内容简单就画简单，不为复杂凑节点。' +
  '⑤ 四象限、三角、时序条、趋势曲线这类图仍手写 SVG：先定网格再写坐标，同类元素等宽等高，宽度按其中最长的一行文字定，画布随内容收窄，文字不压线，不留大片空框。' +
  '⑥ 没有真实数据的曲线、比例和位置，在图内标「示意」，不要写具体数值。';

/** 精简版：放进每轮都带的通用系统提示，控制 Token。 */
export const SVG_INLINE_BRIEF =
  '解释概念时，若关系用文字难讲清，可在讲到它的那一段后面内嵌一张图。用 ```diagram 代码块，只写 JSON、不写坐标，type 只能是下面四种（mindmap、flowchart 是 mermaid 的，不能写进 diagram；下面几类内容优先用 diagram，不用 mermaid）：' +
  '没有具体日期的阶段推进、路线图 {"type":"timeline","title":"","stages":[{"title":"","time":"","points":[""],"gate":"满足什么才进入下一阶段，可空"}]}；' +
  '依次过关的检查或排查，要写每关不通过怎么办的都用它，不用 timeline {"type":"checks","title":"","checks":[{"title":"查什么","detail":"","fail":"不通过怎么处理"}],"result":""}；' +
  '3–6 步反复进行 {"type":"cycle","title":"","steps":[{"title":"","detail":""}],"center":""}；' +
  '分流汇合、层级、架构 {"type":"relation","title":"","zones":[{"id":"a","title":"","beside":false,"nodes":[{"id":"n1","title":"","detail":""}]}],"edges":[{"from":"n1","to":"n2","label":"","kind":"main|optional|feedback|support"}]}，分区从上到下排，beside 表示与上一个并排。标题不超过 12 字，说明不超过 30 字。普通对比直接用 Markdown 表格。四象限、三方关系等用 ```svg 代码块（完整 <svg viewBox="0 0 宽 高">，宽约 800，字号不小于 14，只用基本图形、path 和 text）。示意曲线标「示意」。';
