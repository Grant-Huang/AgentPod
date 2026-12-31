/**
 * 核对“已经做完了”的说法：回复说报告改好了、文件导出了、正在后台执行，实际却没有执行，用户会一直等一份不会出现的文件。
 * 只认说法本身，有没有真的执行由调用方判断。
 */
const FILE = '(?:报告|文稿|文档|文件|讲稿|文章|正文|全文|章节?|内容|网页|演示稿|封面|标题|版本|Word|PPTX?|Excel|PDF|HTML|Markdown)';
const WORK = '(?:生成|导出|输出|保存|制作|修改|改写|重写|改好|改完|改成|改为|改了|更新|更正|替换|新增|加上|补上|删除|删掉)';
const DONE = new RegExp('(?:已|刚刚?)[^，,]{0,40}?' + WORK + '|' + WORK + '(?:好了|完了|完成|完毕|成功)|共改了?\\s*\\d+\\s*处', 'i');
/** “后台执行中”是系统启动任务时才写的话，模型会从对话历史里照抄 */
const PENDING = /后台(?:执行|处理|运行|进行)/;
const PROMISE = new RegExp('(?:我(?:会|来|将|这就|马上|现在就?)|正在|这就|马上)[^，,]{0,30}?(?:' + WORK + '|撰写)', 'i');
const ABOUT_FILE = new RegExp(FILE, 'i');
/** 去掉说法之后，剩下的内容不短于这个长度才保留：短的多半还是围绕那件没做的事在说 */
const KEEP_CHARS = 200;

const clauses = (s: string) => s.split(/[，,。！!？?；;\n]/).map((x) => x.trim()).filter(Boolean);

/** 说自己已经改完、生成好了文件。“检验单已关闭”这类说业务数据的不算 */
export const claimsDone = (text: string) => clauses(text).some((c) => DONE.test(c) && (ABOUT_FILE.test(c) || /^(?:我|已|共改)/.test(c)));
/** 说接下来会去改、去生成，或者正在后台做 */
export const promisesWork = (text: string) => PENDING.test(text) || clauses(text).some((c) => PROMISE.test(c) && ABOUT_FILE.test(c));
/** 最后一句还在说接下来要做什么：“现在把 7 个批次合并成一张表。” */
const NEXT_STEP = /(?:^|[。！!\n])\s*(?:现在|接下来|下面|马上|这就|我(?:来|将|会|先))[^。！!\n]{0,60}(?:合并|汇总|整理|列出|列成|生成|查询|读取|计算|输出)[^。！!\n]{0,40}[。：:！!]?\s*$/;
/** 整条回答只是照抄系统的“后台执行中”，或停在“接下来要做什么”，没有结果。要改文稿、出文件的请求由 correctFalseClaims 说明 */
export const onlyPromises = (text: string, prompt: string) =>
  !asksWork(prompt) && text.length < 200 && (PENDING.test(text) || NEXT_STEP.test(text)) && !/\n\s*[|#>-]/.test(text);
export const ONLY_PROMISES_NUDGE = '你只说了会去处理，没有给出结果，也没有任何任务在后台执行。已经读到数据就直接写出完整答案，还没读就现在调用工具取数；取不到就说明取不到。用户看不到你刚才的回答，不要提到它。';
export const ONLY_PROMISES_REPLY = '这次没有得出结果：模型只说会去处理，没有写出答案，也没有任务在后台执行。请重试，或换用更强的模型。';
/** 说文件已经改完或生成好；必须点明是文件，保存记忆、更新工作流之类不算 */
const claimsFile = (text: string) => clauses(text).some((c) => DONE.test(c) && ABOUT_FILE.test(c));
/** 这次是要改东西、出文件 */
const asksWork = (prompt: string) => /改|导出|生成|制作|新增|[加删换转写]|输出|保存|再[给来做]/.test(prompt);

/** 没有产出任何文件，却说改好了、生成了：换成如实说明。其余内容够长时保留，例如同一条回复里的分析 */
export function correctFalseClaims(text: string, prompt: string): string {
  if (!asksWork(prompt) || !claimsFile(text)) return text;
  const rest = text.split(/(?<=[。！!？?\n])/).filter((s) => !claimsFile(s) && !promisesWork(s) && !/下载/.test(s)).join('').trim();
  const note = '这次没有生成或修改任何文件。要修改上一份文稿，请写明把报告里的哪句话或哪个数字改成什么；要换格式，请说“把刚才的报告导出成 Word”。';
  return rest.length >= KEEP_CHARS ? note + '\n\n' + rest : note;
}
