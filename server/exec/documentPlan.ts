import type { UploadedDocumentContext } from '../../src/shared/types.ts';

// Only positive output clauses count. An input extension or a format mentioned in a question is not an output.
export function documentOutput(prompt: string) {
  const clean = prompt
    .replace(/^附件[:：].*$/gm, '')
    .replace(/[a-z0-9_-]+\.(md|html?|docx?|pptx?)\b/gi, ' 附件 ');
  let result: 'presentation' | 'word' | 'html' | 'markdown' | undefined;
  for (const clause of clean.split(/[。！？；\n]|[，,](?!\s*(?:格式|html|markdown|word|ppt|docx))/i)) {
    const action =
      /(?:生成|创建|制作|交付(?=\s*(?:HTML?|Markdown|PPTX?|Word|DOCX)\b)|导出|做一?份|做个|做一个|写一[个份篇]|另存为|输出|转(?:换)?[成为]|整理(?:成|为|一[个份篇])?|改编成|撰写|编写)/i.exec(
        clause,
      );
    if (
      !action ||
      /(?:不需要|不要|无需|不必|不用|禁止|如何|怎么|为什么|解释|能否介绍)[^，,]*$/.test(
        clause.slice(0, action.index),
      )
    )
      continue;
    const target = clause.slice(action.index).split(/(?:不要|无需|不用|不需要|而非)/)[0];
    if (
      /^(整理|生成|制作|创建).{0,12}(?:html|md|markdown|word|pptx?|docx|网页)\s*(?:文件|文档)?(?:里|中|的内容|标签|语法)/i.test(
        target,
      )
    )
      continue;
    const formats = [
      ...target.matchAll(/\b(?:html?|md|markdown|pptx?|word|docx)\b|网页|单页|幻灯片|演示文稿/gi),
    ];
    const format =
      formats.at(-1)?.[0] ??
      clause
        .slice(0, action.index)
        .match(/(?:用|以|按)\s*(html|markdown|word|pptx?|docx)\s*(?:格式)?\s*$/i)?.[1];
    if (format)
      result = /ppt|幻灯片|演示文稿/i.test(format)
        ? 'presentation'
        : /word|docx/i.test(format)
          ? 'word'
          : /md|markdown/i.test(format)
            ? 'markdown'
            : 'html';
  }
  return result;
}

export function deliveryPhase(used: number, limit: number) {
  return used * 100 >= limit * 90 ? 'finish' : used * 100 >= limit * 55 ? 'write' : 'prepare';
}

// Fixed-cost extractive overview. Keep source line numbers for targeted follow-up.
export function documentBrief(docs: UploadedDocumentContext[], limit: number) {
  if (!docs.length || limit <= 0) return '';
  const perDoc = Math.floor(limit / Math.max(1, docs.length));
  return docs
    .map((doc, index) => {
      const lines = doc.fullText.split('\n');
      const header = '资料 ' + (index + 1) + ' ' + doc.fileName.slice(0, 100) + ' 共' + lines.length + '行\n';
      const room = Math.max(0, perDoc - header.length - 2);
      if (room < 4) return header.slice(0, Math.max(0, perDoc - 2));
      if (doc.fullText.length <= room) return header + doc.fullText;
      const count = Math.min(lines.length, Math.max(1, Math.floor(room / 300)));
      const width = Math.floor(room / count);
      const samples = Array.from({ length: count }, (_, i) => {
        const start = Math.floor((i * lines.length) / count);
        const end = Math.floor(((i + 1) * lines.length) / count);
        const part = lines.slice(start, end);
        const title = part.find((line) => /^#{1,6}\s/.test(line));
        const key = part.find((line) => /结论|核心观点|关键证据|反例|建议|风险|局限|因此|案例/.test(line));
        const focus = [title?.slice(0, 40), key?.slice(0, 80)].filter(Boolean).join(' ');
        const text = part.join('\n');
        const prefix = 'L' + (start + 1) + '-' + end + ' ' + (focus ? focus + ' ' : '');
        const half = Math.max(0, Math.floor((width - prefix.length - 3) / 2));
        return (prefix + text.slice(0, half) + '…' + (half ? text.slice(-half) : '')).slice(0, width - 1);
      });
      return header + samples.join('\n');
    })
    .join('\n\n')
    .slice(0, limit);
}

export function writingPlan(prompt: string, docs: UploadedDocumentContext[], tables: number, maxSteps = 4) {
  const output = documentOutput(prompt);
  if (
    !output ||
    output === 'presentation' ||
    tables ||
    maxSteps < 3 ||
    /一次生成|不要分章|无需分章|单次生成|交互应用|计算器|仪表盘|联网|搜索|逐字|原样转换/.test(prompt)
  )
    return;
  if (!Number.isFinite(maxSteps)) return;
  const explicit = /分章|分节|逐章|先.*大纲.*再|长文|白皮书|深度报告|\d{4,}字/.test(prompt);
  const substantial =
    docs.reduce((n, d) => n + d.fullText.length, 0) > 14000 &&
    /讲稿|讲座|演讲|报告|培训|综述|文章|教材|手册|论文|分享材料/.test(prompt);
  if (!explicit && !substantial) return;
  const format = output === 'word' ? 'docx' : output;
  const maxChapters = Math.min(7, Math.floor(maxSteps) - 1);
  const words = Number(prompt.match(/(\d{3,5})\s*字/)?.[1]) || 2400;
  return {
    format,
    maxChapters,
    words,
    visual: /图文|配图|图示|流程图|插图|可视化|图表/.test(prompt),
  } as const;
}
