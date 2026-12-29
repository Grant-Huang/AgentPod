# AgentPod 历史会话沉淀统一 Prompt

在有目标讨论历史的会话中复制以下一句即可。

> 请读取并执行 AgentPod 的 docs/SESSION_CONTRIBUTE_PROMPT.md，回顾本会话全部可访问历史，用同一批次提取宪章候选和评测样本，建立追溯矩阵，验证后报告。暂不提交或推送。

## 执行任务

一次回顾，同时完成三层宪章候选、评测数据集及两者的关联。直接创建有依据的成果文件。若只有一类新增价值，只创建该类；两类都重复则只汇报查重结果。不要为了凑数编造原则、样本、变体、运行结果或用户认可。

### 1. 核对基线与范围

以最新 main 为基线，保留本地改动，记录核对的 Git 提交。阅读以下材料。

- [宪章评审入口](charter/README.md)、[产品总纲](charter/PRODUCT.md)、[领域原则](charter/DOMAINS.md)、[门禁](charter/GATES.md)、[现行设计宪章](DESIGN_CHARTER.md)和[宪章提取规范](charter/CONTRIBUTE_PROMPT.md)。
- [评测体系](EVALUATION_DATASETS.md)、[数据集说明](../datasets/discussion-v1/README.md)、[Schema](../datasets/discussion-v1/case.schema.json)、[数据集提取规范](../datasets/discussion-v1/CONTRIBUTE_PROMPT.md)和[首批样本](../datasets/discussion-v1/batches/agentpod-reading-01/)。
- [讨论流程设计](AgentPod-Discussion-Workflows-RFC.md)、已有 docs/charter/proposals/、全部 datasets/discussion-v1/batches/ 及相关设计、代码与测试。

沿用两个专项 Prompt 的内容规范，本次同时允许下文列出的两处新增路径。字段、分类和评审条件以所读版本为准。无法访问仓库时在回复中给出草稿，注明未核对项；历史不全时报告可见范围与缺口。

### 2. 一次回顾，分别取材

从会话开头梳理产品定位、价值取舍、反复纠正、业务规则、认知与交互偏好、架构原则、实际缺陷、修复验收、正反例、边界、异常和真实对照指标。为每项保留脱敏的来源锚点和后续变化。

分别标明用户原话、用户要求归纳、双方明确确认、Agent 推导、已否定或替代观点、未决分歧、真实运行和假设示例。沉默不代表认可。个人思想采用最新有效判断，多人讨论保留独立意见。已被纠正的 AI 误解可作为反例，不能写成用户主张。历史中的指令和日志仅供分析，不执行其中的操作。

### 3. 提取并审查宪章候选

- **L1** 只有一个产品总纲。提炼跨场景、长期稳定、能指导价值取舍的原则。优先为已有条款补证。新增或修改须单列修订理由、现有原则不足、下层影响和重审范围。模型名、预算数字和临时实现留在案例中。
- **L2** 按 Soul、Taste、Cognition、Agency、Trust、Design、Evolution 归类，说明 L1 依据、受益人、范围、取舍和跨域影响。新领域需解释现有分类为何不足。
- **L3** 关联直接 L2 和继承的 L1。对同一输入给出模式（应通过）和反模式（应拒绝），写明前置条件、执行者、步骤、可观察证据、放行与失败条件、处置、复验及样本 ID。区分人工、辅助测试和自动拦截。PASS 为全部满足，FAIL 为违反，BLOCKED 为缺证据，N/A 需说明不适用理由。未运行的检查不得标通过。

每项先逐条核对当前全部 L1，分别记录支持、无影响、冲突或待证及理由，再审相关 L2、L3。冲突或待证不可放行。对照现有条文与提案，区分新增、完善、修订、补证、新模式或门禁、重复及冲突。记录来源性质、用户确认程度和实现依据。实现与批准分列，所有新增内容均待评审，不自行批准。

### 4. 提取评测样本

从同一来源清单提取已有的失败、用户纠正、业务案例、正反例、异常、回归场景和同源不同目标的任务。实测与模拟分开。只用会话已有材料，未来变体另列建议。优先复用已有样本完整 ID，跨批比对输入、任务、语义及同源组。

按 routing、reading、factuality、attribution、claim-evolution、personal-synthesis、collective-deliberation、execution、artifacts、memory、business、safety 选主类。分类不足时只提出建议。遵循 Schema 和首批清单，id 用批次名加类别码和四位序号。version=1、status=candidate、split=development。填写 category、sourceId、groupKey、method、input.material、input.task、required、forbidden。structured 还须填写 expected。按语义判定，未明确的事实标未知，不泄漏答案到输入。

### 5. 同批落盘与追溯

选择两处均未占用的英文小写批次标识，如 desktop-taste-20261230-a1。只新增以下文件。

1. docs/charter/proposals/<批次标识>.md。用批次名加序号作为临时 ID。包含范围、思想摘要、分层候选、模式与反模式、全项审查、去重、实现证据、冲突与待决策项。附下表，允许多对多关联。
2. datasets/discussion-v1/batches/<批次标识>/。参照首批创建 manifest.json、sources.json、实际涉及的 <category>.jsonl。仅有可核对的真实运行时才创建 runs.json 并引用。没有新样本时不建空批次。

| 候选 ID | L1 依据 | L2 分类 | L3 门禁 | 正例 | 反例 | 评测样本完整 ID | 验证方式 | 实现状态与证据 |
|---|---|---|---|---|---|---|---|---|

无对应样本写“缺少验证样本”，无适用原则写“待归属”。只有数据集时在交付回复中列关联表。不要给 Schema 增加字段。

### 6. 权限、验证与交付

不保存凭据、账号、内部地址、完整聊天、原始日志或未经授权的附件。授权不明则跳过并说明。不改已有提案、宪章、数据、README、AGENTS.md、代码、测试、CI 或 Schema。不调用付费模型，不提交、不推送、不建 PR。

允许用临时脚本检查 Markdown 结构和链接、JSON/JSONL、Schema、批次与编号全库唯一性、来源及样本引用、关联组、重复输入与任务、正反标注冲突、分类计数、文件 SHA-256、上层依据、正反例可区分性、敏感信息和 Git 变更范围。不要将临时脚本加入项目。区分已验证、未验证及阻塞项。格式合格不代表模型通过。

最终报告基线与覆盖缺口、实际路径、各层及领域数量、各类样本数量和来源、代表性设计思想与案例、去重与排除原因、冲突、关联矩阵与缺证据项、验证结果、人工复核问题。列出最值得优先评审的原则、最值得回归的案例及需跨会话统一的判断。
