export const writingQuestions = [
  {
    axis: 'opening',
    name: '论证顺序',
    title: '排程系统推广决策',
    genre: '工业软件决策建议',
    options: [
      {
        heading: '结论先行，分述依据',
        instruction: '先给出核心判断，再分层说明依据与适用条件。',
        avoid: '冗长铺垫，延迟呈现结论',
        sample:
          '建议暂缓全厂推广，先在装配车间再试运行两周。\n\n试点期间，排程时间从两小时缩短到二十分钟，但每周仍有三成工单需要人工调整。复盘发现，系统没有计入共用工装的占用时间，导致不同产线同时调用同一套工装。\n\n建议补齐这项约束，待人工调整比例连续两周低于一成，再扩大试点。',
        label: '结论先行',
      },
      {
        heading: '问题先行，逐步推导',
        instruction: '从关键问题出发，逐步分析并推导结论。',
        avoid: '省略推导过程，直接给出判断',
        sample:
          '装配车间的排程时间从两小时缩短到二十分钟，但每周仍有三成工单需要人工调整。\n\n复盘发现，系统没有计入共用工装的占用时间，导致不同产线同时调用同一套工装。\n\n建议暂缓全厂推广，先补齐这项约束，在装配车间再试运行两周。待人工调整比例连续两周低于一成，再扩大试点。',
        label: '逻辑递进',
      },
    ],
  },
  {
    axis: 'density',
    name: '信息密度',
    title: '订单交付表现与延期分析',
    genre: '制造运营月报',
    options: [
      {
        heading: '侧重数据与事实',
        instruction: '优先呈现可核实的事实、指标及比较基准。',
        avoid: '用笼统评价替代已有事实',
        sample:
          '本月到期订单 500 笔，按期交付 475 笔，准时交付率由 91% 升至 95%，距季度目标还差 2 个百分点。\n\n25 笔延期订单中，15 笔曾等待外协件，其中 12 笔涉及两家表面处理供应商。\n\n下月采购组将逐单记录承诺到货日、实际到货日和计划装配日，核查外协件晚到对交付的影响。',
        label: '事实数据',
      },
      {
        heading: '侧重分析与推理',
        instruction: '保留关键事实，分析成因、影响与不同方案的取舍。',
        avoid: '只列数据，缺少解释',
        sample:
          '本月准时交付率由 91% 升至 95%，六成延期订单存在外协件等待记录。\n\n仅凭等待记录尚无法认定延期原因。若外协件晚于承诺日期到货，但在计划装配前已入库，则需进一步核查后续工序的实际进度。\n\n下月采购组将逐单核对承诺到货日、实际到货日和计划装配日，评估到货延迟对装配进度的影响。',
        label: '分析推理',
      },
    ],
  },
  {
    axis: 'voice',
    name: '语域与姿态',
    title: '共享台账审批机制评估',
    genre: '办公协作建议',
    options: [
      {
        heading: '审慎评估，提出建议',
        instruction: '区分事实与推断，对不确定的判断注明条件。',
        avoid: '将推测写成定论',
        sample:
          '建议暂不增加审批环节。\n\n上周共享台账发生的五次误改中，四次源于多人对同一列的填写口径理解不同。增加审批可以拦截部分错误，但仍需逐条核对，也会延长更新周期。\n\n建议先把状态列改成下拉选项，给每个选项附上填写示例。两周后复核误改记录，再决定是否需要审批。',
        label: '客观审慎',
      },
      {
        heading: '明确表态，主张行动',
        instruction: '在依据充分时明确表达立场，说明取舍和行动建议。',
        avoid: '用模糊措辞回避判断',
        sample:
          '现阶段不应增设审批环节。共享台账应优先统一填报标准。\n\n上周五次误改中，四次源于同一列的填报口径不一致。逐条审批虽能拦截部分错误，却会延长每次更新的处理周期，且无法消除填报歧义。\n\n建议将状态列改为下拉选项，逐项附上填报示例。两周后复核误改记录，据此决定是否增设审批。',
        label: '观点鲜明',
      },
    ],
  },
  {
    axis: 'support',
    name: '证据与抽象度',
    title: '来料批次与成品追溯',
    genre: '质量追溯说明',
    options: [
      {
        heading: '阐释原理与边界',
        instruction: '解释事物的运行机制、成立条件和适用边界。',
        avoid: '从单一个案推导普遍规律',
        sample:
          '追溯范围取决于物料消耗记录与成品的关联层级。\n\n领料记录只能证明某批原料进入了工单，无法证明该批原料用于哪件成品。只有在装配时记录原料批次与成品序列号的对应关系，才能逐件识别受影响的产品。\n\n若返工换料后没有同步更新记录，就需要把相关工单的成品一并纳入排查。',
        label: '原理机制',
      },
      {
        heading: '结合案例说明步骤',
        instruction: '用可核实的案例或可执行的步骤说明如何应用。',
        avoid: '仅列概念，缺少应用说明',
        sample:
          '以某批轴承为例。质量人员在领料明细中输入批次号，定位到两张领用该批轴承的工单。\n\n依据装配记录，按轴承批次筛选对应的电机序列号，并核对返工单，确认轴承更换后的追溯记录是否完整。\n\n若第二张工单仅有领料记录，缺少单台电机的装配明细，则将该工单的全部电机纳入排查范围。',
        label: '实践应用',
      },
    ],
  },
  {
    axis: 'rhetoric',
    name: '修辞与节奏',
    title: '冲压线换型时间改善',
    genre: '精益改善简报',
    options: [
      {
        heading: '短句直述，量化成效',
        instruction: '使用准确的动词和简洁短句，减少修饰。',
        avoid: '装饰性比喻和重复排比',
        sample:
          '冲压线每次换型平均停机时间由30分钟降至18分钟。单次缩短12分钟，降幅40%。\n\n原流程在停机后备料。现将备料提前至停机前。备料员领取模具和夹具，核对编号，按使用顺序装车。\n\n停机后，操作员直接换模。首件确认流程保持不变。改善后的数据取自连续10次换型记录。',
        label: '简洁直述',
      },
      {
        heading: '比喻串联，长短交替',
        instruction: '用贴切的类比解释难点，长短句交替。',
        avoid: '堆叠比喻，模糊实际含义',
        sample:
          '冲压线换型如同一场接力。过去，设备停下，备料才起步。如今，停机时刻成了交棒点。\n\n备料员提前领齐模具和夹具，核对编号，按使用顺序装车。设备一停，操作员随即接棒，按原规程换模并确认首件。\n\n连续10次记录显示，平均停机时间从30分钟降至18分钟，每次节省12分钟，降幅40%。',
        label: '形象表达',
      },
    ],
  },
  {
    axis: 'layout',
    name: '结构与排版',
    title: '扫码收货试点安排',
    genre: '项目会议纪要',
    options: [
      {
        heading: '连续段落，依次阐述',
        instruction: '用自然段衔接相邻观点，保持论述连贯。',
        avoid: '将连续论证拆成零散条目',
        sample:
          '会议决定，下周一先在一号库试行扫码收货流程，二号库继续沿用原流程。\n\n周四下班前，仓储主管提交条码缺失的物料清单，采购组联系供应商补码。周五上午，系统管理员用十张真实到货单的副本验证重复扫码拦截功能。\n\n若仍出现重复入账，项目经理当天通知仓库暂缓上线，并在问题修复后重新组织验收。',
        label: '连贯论述',
      },
      {
        heading: '分项标题，清单列示',
        instruction: '用小标题组织层次，并列事项用清单，对比信息可用表格。',
        avoid: '多个独立要点挤在同一段落',
        sample:
          '**试行范围**　下周一先在一号库试行扫码收货流程，二号库继续沿用原流程。\n\n**上线准备**\n• 周四下班前，仓储主管提交条码缺失的物料清单，采购组联系供应商补码。\n• 周五上午，系统管理员用十张真实到货单的副本验证重复扫码拦截功能。\n\n**暂缓条件**　若仍出现重复入账，项目经理当天通知仓库暂缓上线，修复后重新组织验收。',
        label: '结构化呈现',
      },
    ],
  },
] as const;

export const detailLevels = ['按任务决定', '压缩为速查要点', '展开为完整论证'];
export interface WritingInput {
  answers: number[]; // 永远记录语义方向，展示位置由 reversed 单独保存
  reversed: boolean[];
  detail: string;
  words: string[];
  patterns: string[];
}

export function compileWriting(input: WritingInput) {
  const count = writingQuestions.length;
  if (
    !input ||
    !Array.isArray(input.answers) ||
    input.answers.length !== count ||
    !Array.isArray(input.reversed) ||
    input.reversed.length !== count ||
    !detailLevels.includes(input.detail) ||
    writingQuestions.some(
      (_, i) => ![0, 1].includes(input.answers[i]) || typeof input.reversed[i] !== 'boolean',
    )
  ) {
    throw new Error('请完整选择六项写作偏好。');
  }
  const clean = (items: string[]) => {
    if (!Array.isArray(items) || items.some((x) => typeof x !== 'string' || /[\r\n]/.test(x))) {
      throw new Error('禁用词句请逐行填写。');
    }
    return [...new Set(items.map((x) => x.trim()).filter(Boolean))];
  };
  const words = clean(input.words);
  const patterns = clean(input.patterns);
  const antiPatterns = [...new Set([...words, ...patterns])];
  if (antiPatterns.length > 12 || antiPatterns.join('、').length > 120) {
    throw new Error('禁用项合计最多 12 条，含分隔符不超过 120 字。');
  }
  const { answers, reversed, detail } = input;
  const selected = writingQuestions.map((q, i) => q.options[answers[i]]);
  const [o, d, v, e, r, l] = answers;
  const summary = [
    o ? '从关键问题出发，逐步推导结论。' : '开篇给出结论，再分层说明依据。',
    d ? '重点分析成因、影响与取舍，' : '优先呈现事实、数据和比较基准，',
    e ? '通过实例或操作步骤说明如何应用。' : '解释背后的机制与适用边界。',
    v ? '依据充分时明确表达立场，' : '审慎表述判断，区分事实与推测，',
    r ? '适度借助类比和长短句解释难点。' : '用简洁短句直接陈述。',
    l ? '用小标题、清单或表格组织重点。' : '用连贯的自然段展开论述。',
  ].join('');
  const dimensions = Object.fromEntries(
    writingQuestions.map((q, i) => [
      q.axis,
      {
        name: q.name,
        label: selected[i].label,
        negative: q.options[0].label,
        positive: q.options[1].label,
        score: answers[i] * 2 - 1,
        confidence: 'low',
        directional_choices: 1,
      },
    ]),
  );
  const anchors = writingQuestions.map((q, i) => ({
    id: q.axis + '-v7-' + answers[i],
    axis: q.axis,
    label: selected[i].heading,
    displayed_as: answers[i] === Number(reversed[i]) ? 'A' : 'B',
    task: q.genre + '：' + q.title,
    text: selected[i].sample,
  }));
  const avoid = selected.map((x) => x.avoid);
  const profile = {
    version: 8,
    dimension: 'writing',
    source: 'ab_calibration',
    scope: '跨场景商务写作',
    confidence: 'low',
    detail_preference: detail,
    dimensions,
    summary,
    avoid,
    anchor_ids: anchors.map((a) => a.id),
    banned_words: words,
    banned_patterns: patterns,
  };
  const rule =
    '商务写作默认采用正式书面语。' +
    summary +
    (detail === detailLevels[0] ? '' : '默认' + detail + '。') +
    '当前任务的明确要求优先。';
  const style_guide = [
    '按受众和任务采用正式商务书面语，当前任务的明确要求优先。',
    '默认详略｜' + detail,
    '【写作要求】',
    ...selected.map((x, i) => '• ' + writingQuestions[i].name + '｜' + x.instruction),
    '【避免】',
    ...avoid.map((x) => '• ' + x + '。'),
    '【绝对禁止】',
    '禁止虚构事实、数据、案例或引用。仅参考锚点的写法，不照搬样稿中的事实。',
    ...words.map((x) => '禁用词语「' + x + '」'),
    ...patterns.map((x) => '禁用句式「' + x + '」'),
  ].join('\n');
  return {
    input: { answers, reversed, detail, words, patterns },
    profile,
    style_guide,
    anchors,
    agentpod: { dimension: 'writing', rule, antiPatterns },
  };
}

export type WritingCalibration = ReturnType<typeof compileWriting>;

export type WritingAxis = (typeof writingQuestions)[number]['axis'];
export type WritingLevel = 'compact' | 'standard' | 'full';
export interface StoredWritingStyle {
  schemaVersion: 1;
  questionnaireVersion: 'v7';
  revision: string;
  enabled: boolean;
  updatedAt: string;
  result: WritingCalibration;
  maxAnchors: 0 | 1 | 2;
}

export interface WritingContext {
  taskKind: string;
  level: WritingLevel;
  axes: WritingAxis[];
  maxAnchors: number;
}

// 只从允许的轴重新编译。全文摘要和 Style Guide 只作回看，不能带回排除掉的维度。
export function resolveWritingStyle(result: WritingCalibration, context: WritingContext) {
  const questions = writingQuestions.flatMap((q, i) => context.axes.includes(q.axis)
    ? [{ axis: q.axis, option: q.options[result.input.answers[i]] }] : []);
  const matches = result.anchors.filter(a => context.axes.includes(a.axis));
  const selected = context.maxAnchors === writingQuestions.length ? matches : matches
    .map(a => {
      const genre = a.task.split('：')[0];
      const terms = Array.from(genre.slice(1), (_, i) => genre.slice(i, i + 2));
      return { a, score: terms.filter(term => context.taskKind.includes(term)).length };
    })
    .filter((item, _, all) => item.score > 0 && all.every(other => other.score <= item.score))
    .sort((a, b) => b.score - a.score).map(item => item.a);
  return {
    axes: questions.map(q => q.axis),
    instructions: questions.map(({ option }) => context.level === 'compact' ? option.label : option.instruction),
    avoid: context.level === 'full' ? questions.map(({ option }) => option.avoid) : [],
    anchors: selected.slice(0, Math.max(0, context.maxAnchors)),
  };
}
