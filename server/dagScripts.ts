/**
 * DAG 脚本节点的注册表。
 *
 * 安全边界：自定义 DAG 是用户/模型写的 JSON，脚本节点只能"选择"这里注册的脚本 id，
 * 绝不接受内联代码或路径——所以这里的每个脚本都是服务端审阅过的确定性代码。
 * 脚本不调用模型（0 Token）；需要模型参与的步骤用普通节点或 map 节点。
 */
import type { UploadedDocumentContext } from '../src/shared/types.ts';
import { chunkTurns, parseTranscript, stripTruncationMarker } from './meeting/transcript.ts';

/** 脚本产出的一个条目，供下游 map 节点逐条处理 */
export interface DagItem {
  id: string;
  title: string;
  text: string;
}

export interface DagScriptContext {
  docs: UploadedDocumentContext[];
  prompt: string;
  args: Record<string, string | number>;
  signal?: AbortSignal;
}

export interface DagScriptResult {
  /** 给下游节点与用户看的摘要文本（不要塞全文，全文放在 items 里） */
  text: string;
  items?: DagItem[];
  /** 需要提醒用户的事（如自动放大了分段、文档被截断） */
  notes?: string[];
}

export interface DagScriptDef {
  id: string;
  label: string;
  description: string;
  run: (ctx: DagScriptContext) => DagScriptResult | Promise<DagScriptResult>;
}

/** map 节点单次最多处理的条目数：超过就由脚本放大分段，而不是悄悄只处理前 N 个 */
export const MAX_MAP_ITEMS = 40;

const DEFAULT_SPLIT_CHARS = 6000;

/** 把已载入的全部文档按段落边界切成条目，保证不丢不重（所有条目首尾相接铺满原文） */
const splitDocuments: DagScriptDef = {
  id: 'split_documents',
  label: '文档分段',
  description: '把会话里已载入的文档按段落边界切成若干段（默认每段不超过 6000 字，条目总数上限 40，超过会自动放大分段）。',
  run: ({ docs, args }) => {
    if (docs.length === 0) {
      return { text: '当前会话没有载入文档，没有可分段的内容。', items: [], notes: ['没有载入文档。'] };
    }
    const sources = docs.map((d) => {
      const { text, truncated } = stripTruncationMarker(d.fullText);
      return { doc: d, text, truncated };
    });
    const total = sources.reduce((n, s) => n + s.text.length, 0);
    const asked = Math.max(1000, Math.min(20000, Math.round(Number(args.maxChars) || DEFAULT_SPLIT_CHARS)));
    // 条目数会超上限时，自动放大每段长度；不放大就得丢条目，那是静默的覆盖缺口
    const maxChars = Math.max(asked, Math.ceil((total * 1.15) / MAX_MAP_ITEMS));

    const items: DagItem[] = [];
    const notes: string[] = [];
    for (const { doc, text, truncated } of sources) {
      if (!text.trim()) continue;
      if (truncated) notes.push(`《${doc.fileName}》在上传时已被截断（超过 8 万字上限），尾部内容不在本次处理范围内。`);
      const parsed = parseTranscript(text, maxChars);
      const chunks = chunkTurns(parsed.turns, text, { maxChunkChars: maxChars, overlapChars: 0 });
      chunks.forEach((c, i) => {
        items.push({
          id: `${doc.docId.slice(0, 6)}-${String(i + 1).padStart(3, '0')}`,
          title: `${doc.fileName} · 第 ${i + 1}/${chunks.length} 段`,
          text: text.slice(c.start, c.end),
        });
      });
    }
    if (maxChars > asked) notes.push(`文档较长，已把每段放大到约 ${maxChars} 字，使总段数不超过 ${MAX_MAP_ITEMS}。`);
    return {
      text: `已把 ${docs.length} 份文档（共 ${total} 字）切成 ${items.length} 段（每段不超过约 ${maxChars} 字），分段首尾相接、不丢不重。`,
      items,
      notes,
    };
  },
};

const REGISTRY = new Map<string, DagScriptDef>([[splitDocuments.id, splitDocuments]]);

export function getDagScript(id: string | undefined): DagScriptDef | undefined {
  return id ? REGISTRY.get(id) : undefined;
}

export function listDagScripts(): Array<Pick<DagScriptDef, 'id' | 'label' | 'description'>> {
  return [...REGISTRY.values()].map(({ id, label, description }) => ({ id, label, description }));
}
