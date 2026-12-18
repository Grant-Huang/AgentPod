/**
 * Mermaid 图表的语法规则（注入到会让模型写 ```mermaid 的提示词里）。
 *
 * 为什么需要：模型写的 Mermaid 经常有语法错误（典型如：节点文字里有括号/斜杠/加号没加引号，
 * 或者用 gantt 却漏了任务行的冒号），整张图渲染失败。提示词只能降低概率，不是安全边界；
 * 真正的兜底在前端 MermaidBlock：渲染失败只显示原文并提示，不会把 Mermaid 的错误图画进页面。
 *
 * 为什么只开三种图：flowchart / sequenceDiagram / mindmap 的语法最宽松、模型最不容易写错；
 * gantt / timeline 对格式极其严格（任务行必须带冒号），而平台自带的 ```chart 块已有 gantt 图型
 * （xKey / series 形式），两者同名最容易让模型混淆，所以时间线、排程一律引导到表格或 ```chart。
 */

/** 完整版：放进“会让模型画图”的技能指令和 DAG 节点提示词里。 */
export const MERMAID_SYNTAX_RULES =
  'Mermaid 语法规则（写错整张图都会渲染失败）：' +
  '① 只用 flowchart / sequenceDiagram / mindmap 三种；时间线、排程、路线图改用表格，或 ```chart 块的 gantt 图型，不要写 Mermaid 的 gantt / timeline。' +
  '② 节点文字里有括号、斜杠、加号、逗号、冒号、引号等标点时，必须用双引号把整段文字包起来，例如 A["Qwen 4B/70B：稀疏激活"]。' +
  '③ 每条语句独占一行，不要把 subgraph、end 等关键字和其他文字写在同一行。' +
  '④ 一张图节点不超过 12 个，每个节点文案简短。' +
  '⑤ 内容不适合画图、或拿不准语法时，改用表格或列表，不要硬画。';

/** 精简版：放进每轮都带的通用系统提示，只留最容易出错的几条，控制 Token。 */
export const MERMAID_SYNTAX_BRIEF =
  'Mermaid 只用 flowchart / sequenceDiagram / mindmap；节点文字含标点（括号、斜杠、加号、冒号等）要用双引号包起来；每条语句独占一行；时间线、排程用表格或 chart 的 gantt，不要写 Mermaid 的 gantt / timeline；拿不准就不画。';
