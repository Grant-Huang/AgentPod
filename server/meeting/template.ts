/**
 * 会议纪要的输出契约（章节模板 + 视角侧重 + 行动项规则）。
 *
 * 这是"技能指令"的唯一来源：
 *  - 内置技能 meeting-minutes 的 instructions 由这里生成（用户可在技能管理里改写）；
 *  - 流水线渲染时从技能定义里读取（用户改过就用用户的），读不到才回退到这里的默认值。
 * 视角块用 <lens id="presales|arch">…</lens> 包裹，渲染时只加载被选中的视角，避免无关细节挤占上下文。
 */
import type { MeetingLens } from '../../src/shared/meeting.ts';

export const MINUTES_TEMPLATE = `# [会议主题] 调研纪要（YYYY-MM-DD）

## 1. 一句话结论与合作判断
- **核心判断**：（当前处于什么阶段、最大痛点是什么、切入点是否成立）
- **推荐切入路径**：（先做哪个低阻力高感知的 MVP，再往哪走）

## 2. 业务流程与关键卡点（As-Is）
- **端到端链路**：[节点A] -> [节点B] -> [节点C]
- **核心瓶颈**：（系统断层、手工导表/复制、隐性经验依赖、异常无闭环）

## 3. 客户兴奋点与真实诉求（高价值信号）
- **情绪/诉求点**：（引用或概括客户原意 + 背后动机，如减负、防漏、可控、脱产）

## 4. 潜在合作点与方案构想
- **近期可落地（MVP）**：
- **中长期扩展**：
- **人机边界**：（AI 做什么 / 人工审什么）

## 5. 待确认问题与风险提示
- **数据/系统/组织风险**：
- **待核实细节（含 ASR 存疑词）**：

## 6. 后续跟进项（Action Items）
| 事项 | 负责人 | 交付物/完成标准 | 依赖/备注 |
| :--- | :--- | :--- | :--- |
| ... | ... | ... | ... |`;

export const LENS_PRESALES = `售前/产品视角：侧重痛点与 ROI。
- 第 1、3、4 节写得最充实：痛点是什么、耗时/返工/漏检等代价（只引用事实库里出现过的数字）、谁最有感、切入点为什么成立。
- 第 3 节只用"信号"类线索（重复提及、主动举例、耗时抱怨、期望/顾虑），按强度排序；写成"兴奋点/情绪线索"，不要声称识别了语气。
- 第 2、5 节保持精炼，技术细节一笔带过。`;

export const LENS_ARCH = `交付/架构视角：侧重数据源、接口与风险。
- 第 2、5 节写得最充实：涉及的系统与表、数据流向、接口方式、BOM/编码规则、脏数据与口径不一致、权限与组织权责摩擦。
- 第 4 节写成可落地的集成方案雏形与前置条件；第 1、3 节保持精炼。
- 原文没有提到的接口/数据源不要推测补全，列入"待确认问题"。`;

export const ACTION_RULES = `行动项规则（由系统强校验，不要自行编造）：
- 第 6 节的表格由系统根据抽取到的行动项自动生成，你不要写第 6 节。
- 每条行动项必须有：事项、负责人（只能是参会人员，禁止写"相关人员"）、交付物/验收标准、依赖或时间预期；缺失的标"待确认"并列为未闭环。
- 未闭环的分歧单独列出，不替任何一方下结论。`;

/** 内置技能的完整指令：模板 + 两个视角块 + 行动项规则 + 通用约束 */
export function buildMinutesSkillInstructions(): string {
  return [
    '1. 适用于长调研会/访谈转写：只依据已提供的转写与事实库作答，没有的信息写"本次转写未涉及"，严禁臆测补全。',
    '2. 每个结论后用 〔F3〕 这样的编号标注依据（编号来自事实库）；只有"推测"依据的结论要写明"（推测）"。',
    '3. 按下面的模板输出，章节不增不减：',
    '',
    MINUTES_TEMPLATE,
    '',
    '4. 视角（lens）：按用户指定的视角侧重输出，默认 both（两份）。',
    `<lens id="presales">\n${LENS_PRESALES}\n</lens>`,
    `<lens id="arch">\n${LENS_ARCH}\n</lens>`,
    '',
    `5. ${ACTION_RULES}`,
  ].join('\n');
}

export interface ParsedMinutesSkill {
  /** 去掉视角块后的模板与通用规则 */
  body: string;
  lenses: Partial<Record<'presales' | 'arch', string>>;
}

/** 从技能指令里拆出视角块；用户改过的技能没有视角块时，调用方回退到默认值 */
export function parseMinutesSkill(instructions: string): ParsedMinutesSkill {
  const lenses: ParsedMinutesSkill['lenses'] = {};
  const body = instructions
    .replace(/<lens id="(presales|arch)">([\s\S]*?)<\/lens>/g, (_m, id: 'presales' | 'arch', text: string) => {
      lenses[id] = text.trim();
      return '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { body, lenses };
}

export function lensList(lens: MeetingLens): Array<'presales' | 'arch'> {
  return lens === 'both' ? ['presales', 'arch'] : [lens];
}
