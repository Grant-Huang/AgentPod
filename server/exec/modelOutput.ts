// Only accept a unique complete object. Never infer missing values or close a truncated string.
export function modelObject(raw: string) {
  const text = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/, '')
    .trim();
  const first = text.indexOf('{');
  if (first < 0 || /[\[\]}]/.test(text.slice(0, first))) throw Error('未找到独立 JSON 对象');
  let depth = 0,
    quoted = false,
    escaped = false,
    clean = '';
  for (let i = first; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === ',' && /^\s*[}\]]/.test(text.slice(i + 1))) continue;
    else if (c === '}' && --depth === 0) {
      if (/[{}\[\]]/.test(text.slice(i + 1))) throw Error('包含多个或不完整的 JSON 结构');
      try {
        return JSON.parse(clean + '}');
      } catch {
        throw Error('JSON 字段语法错误');
      }
    }
    clean += c;
  }
  throw Error('JSON 结构不完整');
}

// Structural fingerprint only. No document text, identifiers or credentials in task traces.
export function diagnostic(raw: string, finish?: string) {
  return (
    '响应 ' +
    raw.length +
    ' 字，结束 ' +
    (finish === 'length' ? '截断' : finish === 'stop' ? '正常' : '其他') +
    '，尾部结构 ' +
    raw
      .slice(-48)
      .replace(/[^{}[\]",:]/g, '·')
      .replace(/·+/g, '…')
  );
}
