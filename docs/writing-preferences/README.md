# AgentPod 六维写作偏好 · 开发交接

**请接手写作偏好与 Taste 的集成，先在独立分支验证，暂不合并或部署。** 下方包含完整交接提示词和可复现的业务问题。两轮报告均可直接在 GitHub 阅读，HTML 原件可下载后离线打开。

| 评测 | 主要发现 | 报告原件 |
| --- | --- | --- |
| [第一轮 · 两组相反的写作偏好](baseline.md) | 两份请求均带入偏好，正文只有部分维度拉开差异。 | [下载源文件](AgentPod-AB.html?raw=1) |
| [第二轮 · 在相同条件下增加六段样稿](fewshot.md) | 两组输入分别增加 700 和 716 tokens，开头更相似，采购判断仍有误。 | [下载源文件](AgentPod-fewshot.html?raw=1) |

两轮使用同一道模拟经营题，第二轮沿用第一轮基线。每种条件仅生成一次。请分别评价风格与事实准确性，勿将报告里的采购建议当作验收标准。

## 完整交接提示词

请接手 AgentPod 六维写作偏好模块，并与现有 Taste 系统统一整合。所有代码和设计文档都可从 GitHub 获取，无需 ZIP。

- 写作偏好代码分支 https://github.com/Grant-Huang/AgentPod/tree/codex/writing-preferences-handoff
- 本次提交的完整差异 https://github.com/Grant-Huang/AgentPod/commit/0cff379bf8f552086a25aa133158d97ba50822b2
- 对接约定 v0.1 https://github.com/Grant-Huang/AgentPod/blob/890118f67cd5f40adf39ed3780feeb32dd97dc17/docs/TASTE_WRITING_CONTRACT.md
- Taste 设计 https://github.com/Grant-Huang/AgentPod/blob/91175dc55932b7c73acf17b51a9ac280edc9a5f9/docs/TASTE_SYSTEM_DESIGN.md

先读取仓库 AGENTS.md，核对最新 main、taste/approved-route-441 和写作分支。写作分支基于 c84118b，属于独立交接草稿，尚未合并。请按提交差异选择性复用，避免用旧文件覆盖最新主线。先梳理冲突，回应对接约定第 8 节的四项决定，再在独立工作分支完成集成与验证。暂不合并、部署或修改线上用户数据。

交接分支对应快照已通过全量测试，1875 项通过、8 项跳过。对接文档位于独立文档分支，若将其纳入集成分支，记得同步 README 项目目录，以通过 doc-sync 检查。

1. 优先复用 src/shared/writingCalibration.ts、src/components/WritingCalibrationPanel.tsx 和 tests/writing-calibration.test.ts。保留六维语义、企业样稿、随机左右顺序、选中立即高亮、停留一秒跳题、返回修改和末题提交。入口放在「系统设置 → 记忆与偏好 → 输出品味 → 写作」，上方展示通用画像，下方管理补充规范及候选。支持查看、修改、回放、停用、删除和重新校准。

2. 以对接约定为设计目标。草稿目前将画像挂在特殊 TasteRule 上，需适配统一的画像读写与材料解析接口。保留六维向量、置信度、三档 Style Guide 和六段可回放的样稿。主动校准提交后保存并生效。日常 A/B 沿用 Taste 的脱敏提名、人工复核、适用条件、反例和 taskTaste，勿并行保留两套候选机制。普通胜负不得直接改写画像。

3. 重点核对 server/cognition.ts、server/appRoutes.ts、server/harness.ts、server/dagEngine.ts、server/exec/chapterWriter.ts、src/shared/types.ts 和设置页。由 Taste 统一处理任务覆盖、规则冲突、预算、注入和质检。检查已排除维度是否通过摘要或样稿重新进入提示。保留事实约束，禁止将样稿数字写进业务报告。

4. 按对接文档验收，覆盖 64 种组合、保存与回放、重测取消、停用、重复候选和实际注入。运行仓库规定的全量校验，补充浏览器回归，更新文档并报告测试结果、冲突处理及剩余风险。

5. 模型实验可直接用以下原题。此前 Qwen2.5-1.5B-Instruct Q4_K_M，温度 0、种子 42、输出上限 1536 tokens。两组相反偏好分别选择六轴全 −1 和全 +1，按语义选择。全量样稿使输入多了 700 和 716 tokens，单题未见稳定改善。建议在同一模型和参数下重新比较仅指令、按需 1–2 段和全量 6 段。分别报告风格、事实、决策、成本和延迟。如模型不可用，注明限制。

> 请根据以下模拟经营数据，为工厂管理层撰写一份约400字的决策报告，评估下月是否应增购一台加工设备，并提出建议。仅使用所给信息。
> 某工厂单一产品依次经过加工、装配、终检。每周订单需求为1200件。现有加工、装配、终检的每周可用产能分别为1500件、1000件、1300件。过去四周，平均每周交付980件，装配前的在制品从400件增至800件。增购加工设备需60万元，可将加工产能提高至每周2000件。另有方案是在装配环节试行两周跨岗支援，试行总成本2万元，预计装配产能可提高至每周1250件，实际效果尚未验证。
