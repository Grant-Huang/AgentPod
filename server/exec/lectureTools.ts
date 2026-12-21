import fs from 'node:fs';
import path from 'node:path';
import { checkPageScripts } from '../pageScriptCheck.ts';

export function inspectLecture(html: string, visual: boolean) {
  const visible = html.replace(/<!--[\s\S]*?-->|<(script|style|head|template)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  const errors = [];
  if (!/<html\b/i.test(visible) || !/<body\b/i.test(visible) || !/<\/body>\s*<\/html>\s*$/i.test(visible))
    errors.push('HTML 文档不完整');
  if (visible.replace(/<[^>]*>|\s/g, '').length < 180) errors.push('讲稿正文不足');
  if (
    visual &&
    !/<svg\b[^>]*>[\s\S]*?<(?:g|circle|rect|path|text|line|polygon|ellipse|polyline|use)\b|<img\b[^>]*src\s*=|<ol\b[^>]*>[\s\S]*?<li\b[\s\S]*?<li\b|<(?:canvas|table)\b|class=["'][^"']*(?:diagram|flow|chart)/i.test(
      visible,
    )
  )
    errors.push('缺少图示');
  if (checkPageScripts(html).length) errors.push('脚本语法错误');
  return errors;
}

export function lectureTools(root: string, visual: boolean) {
  function access(name: string, chunk?: string) {
    if (typeof name !== 'string' || !/^[^./\\\0][^/\\\0]*\.html?$/i.test(name))
      throw Error('仅限根目录 HTML 文件');
    const { O_NOFOLLOW, O_NONBLOCK, O_RDONLY, O_WRONLY, O_APPEND, O_CREAT } = fs.constants;
    const fd = fs.openSync(
      path.join(root, name),
      O_NOFOLLOW | O_NONBLOCK | (chunk === undefined ? O_RDONLY : O_WRONLY | O_APPEND | O_CREAT),
      0o600,
    );
    try {
      const s = fs.fstatSync(fd);
      if (!s.isFile() || s.nlink !== 1 || s.size + Buffer.byteLength(chunk ?? '') > 512000)
        throw Error('文件类型或大小不支持');
      if (chunk === undefined) return fs.readFileSync(fd, 'utf8');
      fs.writeFileSync(fd, chunk);
      return '已追加 ' + chunk.length + ' 字符';
    } finally {
      fs.closeSync(fd);
    }
  }
  const validate = (name: string) => inspectLecture(access(name), visual);
  const tools = ['file_append', 'artifact_validate'].map((name) => {
    const append = name === 'file_append';
    return {
      name,
      label: name,
      description: append ? '按顺序追加 HTML 片段到根目录文件，可新建' : '检查 HTML 讲稿完整性、图示和脚本',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, ...(append ? { content: { type: 'string' } } : {}) },
        required: append ? ['path', 'content'] : ['path'],
      },
      async execute(_: string, args: { path: string; content?: string }) {
        if (append && !args.content) throw Error('缺少追加内容');
        const text = append ? access(args.path, args.content) : validate(args.path).join('，') || '检查通过';
        return { content: [{ type: 'text', text }], details: {} };
      },
    };
  });
  return { tools, validate };
}

// Line coordinates refer to the original materialized text, including fenced examples.
export function outlineTool(docs: { fileName: string; fullText: string }[]) {
  const entries = docs.flatMap((d, i) => {
    let fence = false;
    const lines = d.fullText.split('\n');
    return [
      '资料 ' + (i + 1) + ' ' + d.fileName + ' 共 ' + lines.length + ' 行',
      ...lines.flatMap((line, n) => {
        if (/^\s*(?:```|~~~)/.test(line)) fence = !fence;
        return !fence && /^#{1,6}\s/.test(line)
          ? ['资料 ' + (i + 1) + ' L' + (n + 1) + ' ' + line.slice(0, 100)]
          : [];
      }),
    ];
  });
  return {
    name: 'document_outline',
    label: '附件索引',
    description: '分页列出 Markdown 标题与原文行号。offset 从 0 开始，可用 grep 搜索及 read 核对。',
    parameters: { type: 'object', properties: { offset: { type: 'integer', minimum: 0 } } },
    async execute(_: string, { offset = 0 }: { offset?: number }) {
      const text = entries.slice(offset, offset + 32).join('\n') + '\n共 ' + entries.length + ' 条索引';
      return { content: [{ type: 'text', text }], details: {} };
    },
  };
}
