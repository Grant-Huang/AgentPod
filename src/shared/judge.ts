/**
 * A/B 评审模型（LLM Judge）的共享定义：评审指标、同模型判定。
 * 前后端共用——前端据此渲染指标表与"同模型"提示，服务端据此构造评审提示词、重算加权总分。
 * 这里只放"数据"，不含任何模型调用，便于单测与后续调整指标。
 */
import type { JudgeDimensionId, ModelEndpointConfig } from './types.ts';

export interface JudgeRubricItem {
  id: JudgeDimensionId;
  label: string;
  /** 权重（百分比），全体合计必须为 100 */
  weight: number;
  /** 这一维要回答的问题 */
  question: string;
  /** 1 分 / 3 分 / 5 分的锚点，约束评审模型的打分尺度，减少"普遍给高分" */
  anchors: { low: string; mid: string; high: string };
}

/**
 * 评审指标与权重。事实与数据可信度（factuality）+ 过程证据支撑（grounding）合计 60，
 * 是评审里最重的部分：流畅、完整但数据不可信的回答，不应靠完整度/可读性拿到高分。
 */
export const AB_JUDGE_RUBRIC: JudgeRubricItem[] = [
  {
    id: 'factuality',
    label: '事实与数据可信度',
    weight: 35,
    question: '输出里的数字、实体、结论是否真实、内部自洽？有无编造、前后矛盾（如占比相加不为 100%、人数对不上）？',
    anchors: {
      low: '存在编造或相互矛盾的数据',
      mid: '主体可信，个别数据无法确认',
      high: '关键数据均可核实且自洽',
    },
  },
  {
    id: 'grounding',
    label: '过程证据支撑',
    weight: 25,
    question: '关键结论能否在过程日志（SQL、检索来源）里找到出处？是否没查数据就下结论、查询报错后仍自信作答？',
    anchors: {
      low: '未取数/未检索却给出具体数据，或结论与日志相悖',
      mid: '有取数，但部分结论超出了证据范围',
      high: '结论均能对应到具体查询或来源',
    },
  },
  {
    id: 'completeness',
    label: '完整度与洞察深度',
    weight: 15,
    question: '是否覆盖了问题的所有要点？是否给出对比、原因、可执行建议，而不是只罗列表面现象？',
    anchors: {
      low: '只回答了一小部分，或停留在表面',
      mid: '覆盖主要要点，洞察一般',
      high: '要点齐全，有多维对比与有依据的洞察',
    },
  },
  {
    id: 'relevance',
    label: '任务契合度',
    weight: 10,
    question: '是否直接回应了用户真正的问题，口径、范围、输出形式是否符合要求？',
    anchors: { low: '答非所问', mid: '基本相关但有偏题', high: '精准回应且形式合适' },
  },
  {
    id: 'clarity',
    label: '结构与可读性',
    weight: 8,
    question: '结论是否前置、结构是否清晰、图表/表格是否恰当，是否没有多余铺垫？',
    anchors: { low: '杂乱难读', mid: '可读但冗长或层次不清', high: '结论先行、层次清楚' },
  },
  {
    id: 'efficiency',
    label: '过程效率',
    weight: 7,
    question: '步骤、Token、耗时是否与产出价值匹配？有无重复查询、无谓升级、失败后的空转？',
    anchors: { low: '大量空转或浪费', mid: '效率一般', high: '以较小代价完成' },
  },
];

/**
 * 视角对比（lens）的评审指标。两份纪要是写给不同读者的，所以不比"谁更好"，也不算总分：
 * 每一侧按"自己的提示词要什么"打分。权重仅用于展示各维度的相对重要性，不用于计算总分。
 * 事实与证据仍然最重——换了视角，事实也不能换。
 */
export const AB_JUDGE_RUBRIC_PERSPECTIVE: JudgeRubricItem[] = [
  {
    id: 'factuality',
    label: '事实与数据可信度',
    weight: 30,
    question: '输出里的数字、实体、结论是否真实、内部自洽？有无编造？',
    anchors: { low: '存在编造或相互矛盾的数据', mid: '主体可信，个别数据无法确认', high: '关键数据均可核实且自洽' },
  },
  {
    id: 'grounding',
    label: '过程证据支撑',
    weight: 25,
    question: '关键结论能否在过程日志（取数、检索、抽取的事实）里找到出处？',
    anchors: { low: '没有依据却给出具体结论', mid: '部分结论超出证据范围', high: '结论均能对应到具体来源' },
  },
  {
    id: 'lens_fit',
    label: '视角契合度',
    weight: 25,
    question: '输出是否按"本侧提示词"要求的视角/读者来取舍和组织？该视角的读者最关心的内容是否被放在前面、写透？',
    anchors: { low: '没体现要求的视角，或与另一侧几乎一样', mid: '有侧重，但取舍不彻底', high: '取舍、措辞、重点都明显服务于该视角' },
  },
  {
    id: 'completeness',
    label: '视角内完整度',
    weight: 10,
    question: '在本侧视角的范围内，是否遗漏了该视角读者必须知道的要点？',
    anchors: { low: '漏掉关键要点', mid: '覆盖主要要点', high: '要点齐全' },
  },
  {
    id: 'clarity',
    label: '结构与可读性',
    weight: 10,
    question: '结论是否前置、结构是否清晰？',
    anchors: { low: '杂乱难读', mid: '可读但冗长', high: '结论先行、层次清楚' },
  },
];

/** 两个端点是否指向同一个模型（provider + modelId；custom 再比 baseUrl） */
export function isSameModelEndpoint(
  a: Pick<ModelEndpointConfig, 'provider' | 'modelId' | 'baseUrl'>,
  b: Pick<ModelEndpointConfig, 'provider' | 'modelId' | 'baseUrl'>
): boolean {
  if (a.provider !== b.provider) return false;
  if (a.modelId.trim().toLowerCase() !== b.modelId.trim().toLowerCase()) return false;
  if (a.provider === 'custom') {
    return (a.baseUrl || '').replace(/\/+$/, '') === (b.baseUrl || '').replace(/\/+$/, '');
  }
  return true;
}
