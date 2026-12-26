import { useMemo, useState } from 'react';
import { layoutFigure, parseFigureSpec } from '../shared/figureLayout';
import { prepareDiagram, type DiagramView } from '../shared/diagramLayout';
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
  return <DiagramCard key={lang + code} code={code} lang={lang} isStreaming={isStreaming} />;
}

type Drawing = {
  figure?: SvgSanitizeResult;
  error?: string;
  steps?: { view: DiagramView; figure: SvgSanitizeResult }[];
};

function DiagramCard({ code, lang, isStreaming }: { code: string; lang: 'svg' | 'diagram'; isStreaming: boolean }) {
  const [showSource, setShowSource] = useState(false);
  const [selected, setSelected] = useState(0);
  const [originalSize, setOriginalSize] = useState(false);
  const pending = isStreaming && !(lang === 'svg' ? /<\/svg>\s*$/i.test(code) : isCompleteJson(code));
  const { figure: overview, error, steps = [] } = useMemo((): Drawing => {
    if (pending) return {};
    try {
      if (lang === 'svg') return { figure: sanitizeSvg(code) };
      const spec = parseFigureSpec(code, '', true);
      if ('type' in spec || !spec.views?.length) return { figure: sanitizeSvg(layoutFigure(spec)) };
      const draw = prepareDiagram(spec);
      const figure = sanitizeSvg(draw());
      const steps = spec.views.flatMap(view => {
        try { return [{ view, figure: sanitizeSvg(draw(view)) }]; }
        catch { return []; } // 单步失败不影响已经净化的全图
      });
      return { figure, steps };
    } catch (err) {
      return { error: err instanceof SvgRejectedError ? err.errors[0] ?? err.message : '无法解析' };
    }
  }, [code, lang, pending]);
  const step = steps[selected - 1];
  const figure = step?.figure ?? overview;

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
      {!showSource && steps.length > 0 && (
        <div role="group" aria-label="图示阅读步骤" className="mb-3 flex flex-wrap gap-1.5">
          {['全貌', ...steps.map(({ view }) => view.title)].map((title, i) => (
            <button key={i} type="button" aria-pressed={selected === i} onClick={() => setSelected(i)}
              className="max-w-full break-all rounded-md px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100 aria-pressed:bg-blue-50 aria-pressed:font-semibold aria-pressed:text-blue-800 focus-visible:outline-blue-600">
              {i ? `${i} · ${title}` : title}
            </button>
          ))}
        </div>
      )}
      {showSource ? source : (
        <div className="overflow-x-auto" tabIndex={originalSize ? 0 : undefined}>
          <img
            data-testid="svg-block"
            alt={step ? '图示 · ' + step.view.title : '图示'}
            src={svgDataUrl(figure.svg)}
            style={{ width: displayWidth(figure.width, lang) }}
            className={`block mx-auto h-auto ${originalSize ? 'max-w-none' : 'max-w-full'}`}
          />
        </div>
      )}
      {!showSource && steps.length > 0 && (
        <p aria-live="polite" className="mt-2 break-words text-xs leading-relaxed text-slate-700">
          {step && (step.view.note || step.view.title)}
        </p>
      )}
      <div className="mt-2 flex justify-end gap-4">
        {!showSource && lang === 'diagram' && steps.length > 0 && (
          <button type="button" aria-pressed={originalSize} onClick={() => setOriginalSize(v => !v)}
            className="text-[11px] text-slate-600 hover:text-slate-900">
            {originalSize ? '适应宽度' : '原始尺寸'}
          </button>
        )}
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
