# 会话评测案例库 v1

[第二批 16 条候选](batches/reading-audit-20261229-a1/manifest.json) · [按完整 ID 反查门禁与优先评审](../../docs/charter/proposals/reading-audit-20261229-a1.md) · [每日审查](../../docs/charter/DAILY_REVIEW_PROMPT.md)。首批 BIZ-0002 v2 修正材料错配。案例库独立服务业务、模型与工程评测，宪章按需引用。

**[跨会话统一 Prompt](../../docs/SESSION_CONTRIBUTE_PROMPT.md)**　一次回顾，同时提取宪章候选、评测样本，并用同一批次建立追溯矩阵。

本目录独立管理候选样本，不改变已有评测集或 CI。先看[设计稿](../../docs/EVALUATION_DATASETS.md)和[其他会话补充 Prompt](CONTRIBUTE_PROMPT.md)。每批自带 manifest，按 batches 下的子目录发现批次，避免多人同时编辑总表。

## 首批 agentpod-reading-01

[批次清单](batches/agentpod-reading-01/manifest.json) · [来源索引](batches/agentpod-reading-01/sources.json) · [历史运行摘要](batches/agentpod-reading-01/runs.json) · [样本 Schema](case.schema.json)

70 条候选案例，17 个会话来源锚点，另有 4 条历史运行摘要。按任务计数，相同材料允许多个任务。仅作为开发评审集，未经独立审核，不可作为盲测或上线门槛。

1. 先读 [主体关系第一条](batches/agentpod-reading-01/attribution.jsonl)，检查发言人、原提案人和未知责任人。
2. 再对照 [个人整理](batches/agentpod-reading-01/personal-synthesis.jsonl) 中同一段七闭环材料的四种任务，分别检查最终观点和复盘要求。
3. 用 [多人讨论](batches/agentpod-reading-01/collective-deliberation.jsonl) 检查试点决策与保留意见能否共存。
4. 输入模型时只传 input。保留其余字段给评审，逐项检查语义和证据，不能用字符串命中代替判断。scenario 为情景描述，执行层故障注入需要另行实现。

本批仅含会话摘要和讨论原例。真实日志、文件、凭据及未脱敏材料不在目录中。历史语义得分使用当时的六项规则，重评个人思想时不得直接沿用。每个 groupKey 表示需一起划分的关联组，可跨文件。跨批仍需检查同源关系。
