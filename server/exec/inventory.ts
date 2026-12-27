/**
 * 必讲清单：动笔前从资料里找出成组的并列项（几篇论文、几个方向、几个模块），由代码核对每一项都有章节负责。
 * 不靠大纲模型自觉：漏列就整组不讲，后面的验收也发现不了。
 */
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { normalizeQuote } from './sourceFidelity.ts';

export type SourceList = { id: number; title: string; items: string[] };
type Chapter = { heading: string; focus: string; claim?: string; cards: number[]; keep?: number; must?: string[]; lists?: number[] };
type Card = { id: number; claim: string; quote: string };

const MAX_LISTS = 8;
const MAX_ITEMS = 12;
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export const inventoryRequest = (source: string, prompt: string) =>
  '以下是资料全文。\n' + source + '\n\n必讲清单：从头到尾找出资料里成组出现、写成稿时读者会期待逐项讲到的并列项，例如几篇论文、几个方向、几种方法、几个模块、几个步骤。' +
  '返回单个 JSON 对象 {"lists":[{"title":"这一组是什么","items":["名称"]}]}。同一组分散在资料各处的合并成一组，一项都不能漏；items 只写名称，照资料里的写法逐字抄，中英文都有时写最常用的那个。' +
  '只列与用户要求有关、对理解全文重要的，最多 ' + MAX_LISTS + ' 组；随口举的例子、只有一项的、一句话带过的不列。没有就返回空数组。\n用户要求：' + prompt.slice(0, 800);

/** 资料里找不到的名称去掉；剩下不足两项的、和前面某组大半重合的不要 */
export function parseInventory(data: any, docs: UploadedDocumentContext[]): SourceList[] {
  if (!Array.isArray(data?.lists)) throw Error('缺少 lists');
  const raw = docs.map((d) => normalizeQuote(d.fullText));
  const out: SourceList[] = [];
  for (const x of data.lists) {
    const items = [...new Map<string, string>((Array.isArray(x?.items) ? x.items : []).map((v: unknown) => str(v, 60))
      .filter((v: string) => normalizeQuote(v).length >= 2 && raw.some((t) => t.includes(normalizeQuote(v))))
      .map((v: string) => [normalizeQuote(v), v] as const)).values()].slice(0, MAX_ITEMS);
    const title = str(x?.title, 40);
    if (!title || items.length < 2 || out.length >= MAX_LISTS) continue;
    if (out.some((y) => items.filter((v) => y.items.some((w) => normalizeQuote(w) === normalizeQuote(v))).length > items.length * 0.6)) continue;
    out.push({ id: out.length + 1, title, items });
  }
  return out;
}

export const listLine = (x: SourceList) => '[' + x.id + '] ' + x.title + '：' + x.items.join('、');
export const inventoryText = (lists: SourceList[]) => lists.length
  ? '必讲清单（每一组都要有章节逐项讲全；负责的章用 lists 写上编号，一组分给几章时每章都写）\n' + lists.map(listLine).join('\n') + '\n' : '';

/** 没有任何一章认领的清单 */
export const unclaimed = (lists: SourceList[], outline: Chapter[]) => lists.filter((x) => !outline.some((c) => c.lists?.includes(x.id)));

/** 把清单落到各章的 must：认领的章里谁写到了这一项就归谁；没人认领的，归内容最相近的一章 */
export function assignLists<T extends Chapter>(outline: T[], lists: SourceList[], cards: Card[], from = 0): T[] {
  const open = outline.flatMap((c, i) => (c.keep === undefined && i >= from ? [i] : []));
  if (!open.length || !lists.length) return outline;
  const byId = new Map(cards.map((c) => [c.id, c]));
  const texts = outline.map((c) => normalizeQuote([c.heading, c.focus, c.claim ?? '', ...c.cards.flatMap((id) => [byId.get(id)?.claim ?? '', byId.get(id)?.quote ?? ''])].join('\n')));
  const must = outline.map((c) => [...(c.must ?? [])]);
  for (const x of lists) {
    const claimed = open.filter((i) => outline[i].lists?.includes(x.id));
    const score = (i: number) => x.items.filter((v) => texts[i].includes(normalizeQuote(v))).length + (texts[i].includes(normalizeQuote(x.title)) ? 2 : 0);
    const main = claimed.length ? claimed : [[...open].sort((a, b) => score(b) - score(a))[0]];
    const home = [...main].sort((a, b) => score(b) - score(a))[0];
    for (const item of x.items) {
      const key = normalizeQuote(item);
      // 大纲模型自己已列进某章的不再重复安排
      if (must.some((m) => m.some((v) => normalizeQuote(v) === key))) continue;
      must[main.find((i) => texts[i].includes(key)) ?? home].push(item);
    }
  }
  return outline.map((c, i) => (must[i].length ? { ...c, must: must[i] } : c));
}
