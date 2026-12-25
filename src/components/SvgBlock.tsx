import { useMemo, useState } from 'react';
import { figureToSvg } from '../shared/figureLayout';
import { sanitizeSvg, SvgRejectedError, type SvgSanitizeResult } from '../shared/svgSanitize';
import { svgDataUrl } from './svgDataUrl';

/**
 * 手写 svg 的小画布按比例放大到便于阅读的宽度，大画布用原始宽度；两者都不超过容器。
 * diagram 的字号固定、画布随文字收缩，按原始宽度显示，否则内容越少字反而越大。
 */
function displayWidth(width: number, lang: 'svg' | 'diagram'): number {
  if (lang === 'diagram') return width;
  return width >= 640 ? width : Math.min(640, Math.round(width * 1.6));
}

function isCompleteJson(code: string): boolean {
  try { JSON.parse(code); return true; } catch { return false; }
}

/**
 * 渲染聊天正文和 Markdown 预览里的 ```svg 和 ```diagram 代码块。
 * diagram 的内容是图型（type）和对应字段的 JSON，先自动排版成 SVG，再走同一套净化。
 * 两道保险：先按白名单重建，再用 <img> 显示，不把源码插进页面。
 * 画不出来时显示原因和源码，内容不丢。
 */
export function SvgBlock({ code, lang = 'svg', isStreaming = false }: { code: string; lang?: 'svg' | 'diagram'; isStreaming?: boolean }) {
  const [showSource, setShowSource] = useState(false);
  // 流式输出时要等内容写完整再解析，避免把没写完的图当成错误
  const pending = isStreaming && !(lang === 'svg' ? /<\/svg>\s*$/i.test(code) : isCompleteJson(code));
  const { figure, error } = useMemo((): { figure?: SvgSanitizeResult; error?: string } => {
    if (pending) return {};
    try {
      // 这里没有机会让模型重写：文字超长就截断显示，完整内容可在“查看源码”里看到
      return { figure: sanitizeSvg(lang === 'diagram' ? figureToSvg(code, '', true) : code) };
    } catch (err) {
      return { error: err instanceof SvgRejectedError ? err.errors[0] ?? err.message : '无法解析' };
    }
  }, [code, lang, pending]);

  if (pending) {
    return (
      <div className="my-3 rounded-lg border border-slate-200 bg-slate-50/70 px-4 py-6 text-xs text-slate-500 text-center">
        正在绘制图示...
      </div>
    );
  }

  const source = (
    <pre className="p-3 rounded-lg border border-slate-200 bg-slate-50 text-xs font-mono text-slate-700 overflow-x-auto">
      {code}
    </pre>
  );

  if (!figure) {
    return (
      <div className="my-2">
        <div data-testid="svg-failed-hint" className="mb-1 text-[11px] text-amber-700">
          图示无法显示，已显示源码：{error}
        </div>
        {source}
      </div>
    );
  }

  return (
    <div className="my-3 rounded-lg border border-slate-200 bg-white p-4">
      {showSource ? source : (
        <img
          data-testid="svg-block"
          alt="图示"
          src={svgDataUrl(figure.svg)}
          style={{ width: displayWidth(figure.width, lang) }}
          className="block mx-auto max-w-full h-auto"
        />
      )}
      <div className="mt-2 text-right">
        <button
          type="button"
          onClick={() => setShowSource((v) => !v)}
          className="text-[11px] text-slate-500 hover:text-slate-800"
        >
          {showSource ? '查看图示' : '查看源码'}
        </button>
      </div>
    </div>
  );
}
