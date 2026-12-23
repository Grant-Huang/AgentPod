/**
 * 组合看板里的“图示”组件（kind: 'figure'）。
 *
 * 内容和聊天里 ```diagram 代码块用同一份格式，由 figureLayout.ts 排版，这里只负责接入看板：
 *  - 只在看板里与数据组件搭配；单独一张图用 ```diagram，避免同一件事有两种写法
 *  - 图示是模型归纳的示意，不是测量数据，渲染时固定标注
 * 前后端共用，不能引用 Node 内置模块。
 */
import { figureToSvg, MAIN_FIELD, parseFigureSpec } from './figureLayout.ts';
import { SvgRejectedError } from './svgSanitize.ts';
import type { A2UIComponent } from './types.ts';

export const LONE_FIGURE_REASON =
  '图示组件只能和图表、表格、指标或洞察放在同一个看板里；只需要一张图时，在回答正文里写 ```diagram 代码块';

/** 模型写的图示 → 组件。画不出来时换成一张提示卡，不影响看板里的其他组件，也不悄悄丢掉 */
export function toFigureComponent(raw: Record<string, unknown>, id: string): A2UIComponent {
  // 内容应放在 figure 里；也接受写成 diagram，或直接平铺在组件上
  const flat = 'type' in raw || Object.values(MAIN_FIELD).some((f) => f in raw);
  const source = raw.figure ?? raw.diagram ?? (flat ? raw : undefined);
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  try {
    // 看板生成后本轮就结束，没有机会让模型重写：文字超长时截断
    const spec = parseFigureSpec(source, '', true);
    if (!spec.title) spec.title = Array.from(title).slice(0, 40).join('');
    figureToSvg(spec, '', true);
    return { id, kind: 'figure', title: spec.title || '图示', figure: spec };
  } catch (error) {
    const reason = error instanceof SvgRejectedError ? error.errors[0] ?? error.message : '内容无法解析';
    return { id, kind: 'insight', title: title || '图示', summary: `这张图示没有画出来：${reason}`, tone: 'warning', layout: 'full' };
  }
}

/** 整组只有图示时返回 true：没有数据可搭配，不该做成看板 */
export function onlyFigures(components: A2UIComponent[]): boolean {
  return components.length > 0 && components.every((c) => c.kind === 'figure');
}
