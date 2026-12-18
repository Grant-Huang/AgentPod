import type { MermaidConfig } from 'mermaid';

/**
 * Mermaid 初始化配置（抽成独立模块，便于测试）。
 *
 * suppressErrorRendering 必须为 true：
 * 模型写出的图表常有语法错误。默认配置下 Mermaid 解析失败时，除了抛异常，
 * 还会把一张“Syntax error in text / mermaid version x.y.z”的错误图直接画进页面
 * （残留在 body 里），于是首页和对话里都会冒出这张错误图，而组件自己的
 * “渲染失败就回退成纯文本代码块”根本拦不住它。
 * 打开后 Mermaid 只抛异常、不往页面里留东西，由 MermaidBlock 的 catch 回退成纯文本。
 *
 * securityLevel 保持 strict：图表文本来自模型输出，不信任。
 */
export const MERMAID_CONFIG = {
  startOnLoad: false,
  theme: 'neutral',
  securityLevel: 'strict',
  suppressErrorRendering: true,
  fontFamily: '"DM Sans", -apple-system, BlinkMacSystemFont, sans-serif',
} satisfies MermaidConfig;
