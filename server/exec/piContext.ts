import path from 'node:path';

// Only coalesce successful bounded reads that remain visible. A later write invalidates the index.
export function documentContext(
  phase: () => 'prepare' | 'write' | 'finish',
  compactReads = true,
  feedback?: () => string,
) {
  const ranges = new Map<string, { path: string; first: number; last: number }>();
  function range(input: any) {
    if (typeof input?.path !== 'string') return;
    const file = path.normalize(input.path);
    const first = input.offset ?? 1;
    if (
      !file.startsWith('inputs/') ||
      !Number.isSafeInteger(first) ||
      first < 1 ||
      !Number.isSafeInteger(input.limit) ||
      input.limit <= 0
    )
      return;
    return { path: file, first, last: first + input.limit - 1 };
  }
  return (pi: any) => {
    pi.on('tool_call', (ev: any) => {
      if (['file_append', 'figure_append', 'write', 'edit', 'bash'].includes(ev.toolName)) ranges.clear();
      if (ev.toolName !== 'read') return;
      const r = range(ev.input);
      if (r && [...ranges.values()].some((a) => a.path === r.path && a.first <= r.first && a.last >= r.last))
        return { block: true, reason: '该行区间已在之前的读取结果中，请直接引用或只读取缺失行。' };
    });
    pi.on('tool_result', (ev: any) => {
      if (ev.toolName !== 'read' || ev.isError || ev.details?.truncation?.truncated) return;
      const r = range(ev.input);
      if (r && ev.content.some((c: any) => c.type === 'text')) ranges.set(ev.toolCallId, r);
    });
    pi.on('context', ({ messages }: any) => {
      let remaining = phase() === 'finish' ? 1200 : 6000;
      const visible = new Set<string>();
      const compact = [...messages]
        .reverse()
        .map((m) => {
          if (m.role === 'assistant' && Array.isArray(m.content)) {
            if (m.stopReason === 'length' && !m.content.some((c: any) => c.type === 'toolCall'))
              return { ...m, content: [{ type: 'text', text: '上轮输出被截断，详见实际文件。' }] };
            return {
              ...m,
              content: m.content.map((c: any) => {
                if (c.type !== 'toolCall' || !['file_append', 'figure_append', 'write', 'edit'].includes(c.name)) return c;
                const size = JSON.stringify(c.arguments || {}).length;
                if (size <= 512) return c;
                return {
                  ...c,
                  arguments: {
                    path: c.arguments?.path,
                    summary: '历史写入参数已省略，共 ' + size + ' 字符，结果见对应工具消息。',
                  },
                };
              }),
            };
          }
          if (
            !compactReads ||
            m.role !== 'toolResult' ||
            m.isError ||
            !['read', 'grep', 'find', 'ls', 'document_outline'].includes(m.toolName)
          )
            return m;
          if (m.content.some((c: any) => c.type !== 'text')) return m;
          const original = m.content.map((c: any) => c.text).join('\n');
          const excerpt = original.slice(0, remaining);
          remaining -= excerpt.length;
          if (excerpt === original) visible.add(m.toolCallId);
          const note = excerpt === original ? '' : '（较早资料已压缩，请使用摘录）';
          return { ...m, content: [{ type: 'text', text: excerpt + note }] };
        })
        .reverse();
      for (const id of ranges.keys()) if (!visible.has(id)) ranges.delete(id);
      // Project a transient reminder only, never persist stale counters in the transcript.
      if (feedback)
        compact.push({
          role: 'user',
          timestamp: Date.now(),
          content: [{ type: 'text', text: '【运行状态】' + feedback() }],
        });
      return { messages: compact };
    });
  };
}
