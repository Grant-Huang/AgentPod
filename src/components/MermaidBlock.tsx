import { useEffect, useId, useState } from 'react';
import mermaid from 'mermaid';

let mermaidInitialized = false;

function ensureMermaidInit() {
  if (!mermaidInitialized) {
    mermaid.initialize({
      startOnLoad: false,
      theme: 'neutral',
      securityLevel: 'strict',
      fontFamily: '"DM Sans", -apple-system, BlinkMacSystemFont, sans-serif',
    });
    mermaidInitialized = true;
  }
}

export function MermaidBlock({
  code,
  isStreaming = false,
}: {
  code: string;
  isStreaming?: boolean;
}) {
  const rawId = useId().replace(/:/g, '_');
  const [svg, setSvg] = useState<string>('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const trimmed = code.trim();
    if (!trimmed) return;

    let cancelled = false;
    ensureMermaidInit();

    const renderDiagram = async () => {
      try {
        const result = await mermaid.render(`mmd_${rawId}_${Date.now()}`, trimmed);
        if (!cancelled) {
          setSvg(result.svg);
          setFailed(false);
        }
      } catch {
        if (!cancelled && !isStreaming) {
          setFailed(true);
        }
      }
    };

    renderDiagram();
    return () => {
      cancelled = true;
    };
  }, [code, rawId, isStreaming]);

  if (!svg && isStreaming && !failed) {
    return (
      <div className="my-3 rounded-lg border border-slate-200 bg-slate-50/70 px-4 py-6 text-xs text-slate-500 text-center">
        正在渲染内嵌 Mermaid 图表...
      </div>
    );
  }

  if (failed || !svg) {
    return (
      <pre className="my-2 p-3 rounded-lg border border-slate-200 bg-slate-50 text-xs font-mono text-slate-700 overflow-x-auto">
        {code}
      </pre>
    );
  }

  return (
    <div className="my-3 rounded-lg border border-slate-200 bg-white p-4 overflow-x-auto">
      <div
        className="flex justify-center [&>svg]:max-w-full [&>svg]:h-auto"
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </div>
  );
}
