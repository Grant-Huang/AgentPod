/**
 * 整篇写作的用量控制：按篇数、篇幅和资料量估出软预算和硬上限，并记下钱花在哪。
 *
 * 预计要超软预算时先停可选步骤（每篇第二张图、对拿不准的句子再查一遍全文）；
 * 超过之后只做写完正文、事实核对、错字校对和每篇一张图；到硬上限停下，交付已经写完的部分。
 * 每篇字数、必讲内容、事实核对和限定词不为省用量而省，做不到的写进未达标。
 */
/** source：资料全文的 Token；words：全部成稿的字数；pieces：篇数 */
export interface PieceSize { source: number; words: number; pieces: number; visual: boolean }
/**
 * 资料约多少 Token，只用于算预算：汉字和全角标点每个 0.6，其余字符每个 0.3。
 * 系数取自 DeepSeek 公布的换算比例（https://api-docs.deepseek.com/zh-cn/quick_start/token_usage），智谱没有公布比例，用别的模型会有出入。
 * 判断窗口放不放得下全文时不用它，仍按每字符 0.7 从严估。
 */
export function sourceTokens(text: string): number {
  const wide = (text.match(/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/g) ?? []).length;
  return Math.ceil(wide * 0.6 + (text.length - wide) * 0.3);
}

/** 各阶段的预计用量；系数按“四讲、约 2 万 Token 附件”两次从头整跑的分步记录取整 */
export interface Forecast { front: number; write: number; check: number; proof: number; figures: number }

/** 成稿每字约 0.85 Token */
const TEXT = 0.85;
/** 画一次加核对一次：各带一遍本篇正文，输出两遍图的内容（推算，未实测） */
const FIGURE = 18_000;

/** 每篇写作、核对各带一遍资料全文，后面的篇还带前面写好的正文 */
const eachWrite = (x: PieceSize) => x.source + 7_000 + (x.words * TEXT / x.pieces) * (1 + (x.pieces - 1) / 2);
const eachCheck = (x: PieceSize) => x.source + 6_000 + (x.words * TEXT / x.pieces) * (1 + (x.pieces - 1) / 2);
/** 只拿改过的句子查依据、改没采用的改法 */
const FIXES = 14_000;

export const forecast = (x: PieceSize): Forecast => ({
  // 读资料定分工一遍全文、列要点一遍，再审大纲、安排清单
  front: Math.round(x.source * 2 + 34_000),
  write: Math.round(eachWrite(x) * x.pieces),
  check: Math.round(eachCheck(x) * x.pieces + FIXES),
  proof: Math.round(x.words * TEXT * 1.3),
  figures: x.visual ? FIGURE * x.pieces : 0,
});
export const total = (x: Forecast): number => x.front + x.write + x.check + x.proof + x.figures;

/** 软预算取预计用量的 0.81，使“四讲、每讲 5000 字、约 2 万 Token 附件、要配图”约 40 万；硬上限是它的 2 倍 */
export function pieceBudget(x: PieceSize): { soft: number; hard: number } {
  const soft = Math.round(total(forecast(x)) * 0.81 / 10_000) * 10_000;
  return { soft, hard: soft * 2 };
}

/** 还没做的必做步骤大约还要多少：没写、没核对、没校对、没画图的篇 */
export const mustLeft = (x: PieceSize, left: { write: number; check: number; proof: number; figures: number }): number =>
  Math.round(left.write * eachWrite(x) + left.check * eachCheck(x) + (left.check ? FIXES : 0) + left.proof * forecast(x).proof / x.pieces + (x.visual ? left.figures * FIGURE : 0));

/** 步骤名归到哪一类，交付说明按类写用量 */
export const spendKind = (label: string): string =>
  /图示|步骤图/.test(label) ? '画图' : /^(?:撰写|重写讲|重写第|扩写)|^重写(?!没采用)/.test(label) ? '写正文'
    : /要点|分工|资料|大纲|清单|存疑/.test(label) ? '读资料和定大纲' : '核对和校对';
/** 计划之外多花的：整篇重写、重试、重列 */
export const isExtra = (label: string): boolean => /^重写|重试|重列|补一次|降低思考|修复/.test(label);

const wan = (n: number) => (n / 10_000).toFixed(1).replace(/\.0$/, '') + ' 万';
/** 交付说明里的用量：一句话写清实际用了多少、花在哪，超出时写原因 */
export function spendNote(spent: number, by: Map<string, number>, extra: number, limits: { soft: number; hard: number }, stopped: boolean): string {
  if (spent < 1000) return '';
  const parts = [...by].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([k, n]) => k + ' ' + wan(n)).join('、');
  const why = extra >= 1000 ? '重写和重试用了 ' + wan(extra) : '没有重写和重试，资料和正文本身就要这么多';
  return '本次用量约 ' + wan(spent) + ' Token（' + parts + '）' +
    (stopped ? '，到硬上限 ' + wan(limits.hard) + ' 停下' : '') + (spent > limits.soft ? '，超出软预算 ' + wan(limits.soft) + '，' + why : '') + '。';
}
