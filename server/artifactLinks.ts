/**
 * 回复正文里“下载链接”的真实性校验（issue #235 / #238）。
 *
 * 本地小模型没有真正调用 create_artifact 时，会在正文里编一个 /api/artifacts/<随机id>/download 链接，
 * 用户点开才发现 404。这不能靠提示词杜绝，所以由代码在回复流出之前核对：
 * 链接指向的 id 在产物库里不存在，就改写成明确的“文件并未生成”说明。
 *
 * 纯函数：是否存在由调用方传入的 exists 回调决定，便于测试，也不依赖产物库的实现。
 */

/** 链接里的 id 段：不含空白、斜杠、括号、引号、问号和井号 */
const ID = '([^\\s)\\]"\'<>/?#]+)';
/** 可选的站点前缀（http(s)://host），模型有时会带上 */
const ORIGIN = '(?:https?:\\/\\/[^\\s)\\]"\'<>/]+)?';
/** [文字](链接)：整段链接一起改写，避免留下一个没有目标的括号 */
const MD_LINK_RE = new RegExp(`\\[([^\\]\\n]*)\\]\\(\\s*${ORIGIN}\\/api\\/artifacts\\/${ID}\\/download[^\\s)]*\\s*\\)`, 'g');
/** 裸链接 */
const BARE_LINK_RE = new RegExp(`${ORIGIN}\\/api\\/artifacts\\/${ID}\\/download`, 'g');

export interface ScrubResult {
  text: string;
  /** 被改写的无效链接个数 */
  removed: number;
}

/** 把正文里指向不存在产物的下载链接改写成“文件并未生成”；存在的链接原样保留 */
export function scrubDeadArtifactLinks(text: string, exists: (artifactId: string) => boolean): ScrubResult {
  if (!text || !text.includes('/api/artifacts/')) return { text, removed: 0 };
  let removed = 0;
  // 先处理 Markdown 链接，再处理剩下的裸链接（前者改写后不再含 URL，不会被重复处理）
  let out = text.replace(MD_LINK_RE, (whole, label: string, id: string) => {
    if (exists(id)) return whole;
    removed++;
    const name = label.trim();
    return name ? `${name}（⚠ 文件并未生成，该下载链接无效）` : '（⚠ 文件并未生成，该下载链接无效）';
  });
  out = out.replace(BARE_LINK_RE, (whole, id: string) => {
    if (exists(id)) return whole;
    removed++;
    return '（⚠ 文件并未生成，该下载链接无效）';
  });
  return { text: out, removed };
}
