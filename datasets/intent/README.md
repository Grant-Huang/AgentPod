# 智造运营用户提问意图分类数据集

407 条中文问句，18 类意图。切分为 dev 124 条、test 283 条。用于评测意图识别，未接入运行时路由。

**数据性质**：中文问句全部由 AI 编写，不是工厂真实对话，也没有经过制造业人员复核。人名、单号、公司名均为虚构或来自公开数据集。各类条数大致均衡，不代表真实提问的分布。

## 文件

- [`cases.jsonl`](cases.jsonl)：数据，每行一条。
- [`taxonomy.json`](taxonomy.json)：18 类意图的定义、边界和多意图取舍规则。
- [`score.mjs`](score.mjs)：评分脚本，不调用模型。

## 字段

| 字段 | 含义 |
| :--- | :--- |
| `utterance` | 用户问句 |
| `intent` | 主意图 |
| `secondary_intents` | 同一句里的其他意图，可为空 |
| `domain` | 业务域，取值同 `src/shared/worldDomains.ts`；设备类归 `mes`，人事行政类归 `other` |
| `difficulty` | easy / medium / hard，编写时的主观判断 |
| `missing` | 执行前必须追问的信息，只标了明显缺失的 |
| `split` | dev 用于调提示词或规则，test 只用于最后评分；同一来源原句不会跨切分 |
| `source` | 来源数据集、编号、原文；为 null 表示没有来源、直接编写 |
| `source.relation` | `adapted`：意图不变，换成中文制造场景；`seeded`：只借用对象或场景，意图已改 |

BIRD 的编号格式是「库名#行号」，行号从 0 起；WorkBench 的编号是「文件#第几个不重复的 base_template」，从 0 起；MaintIE 的编号是数组下标，从 0 起。

## 各类条数

| 意图 | 名称 | dev | test |
| :--- | :--- | ---: | ---: |
| `metric_query` | 指标与统计值查询 | 8 | 18 |
| `record_query` | 单据与对象状态查询 | 7 | 17 |
| `inventory_query` | 库存与备件查询 | 7 | 16 |
| `compare_rank` | 对比、排名与趋势 | 7 | 15 |
| `root_cause` | 原因诊断 | 7 | 15 |
| `knowledge_lookup` | 查标准、SOP 与概念 | 8 | 17 |
| `fault_report` | 设备报修与安灯 | 8 | 20 |
| `quality_report` | 质量异常上报 | 6 | 15 |
| `dispatch_change` | 派工与单据变更 | 8 | 17 |
| `schedule_change` | 计划与日程调整 | 8 | 17 |
| `material_request` | 叫料、领料与请购 | 7 | 16 |
| `approval` | 审批决定 | 6 | 13 |
| `notify` | 通知与催办 | 6 | 15 |
| `report_generate` | 图表与文档生成 | 8 | 17 |
| `monitor_rule` | 监控与定时规则 | 6 | 14 |
| `simulate` | 试算与预测 | 6 | 14 |
| `out_of_scope` | 闲聊与非业务 | 7 | 16 |
| `ambiguous` | 信息不足，需追问 | 4 | 11 |

## 评分

预测文件每行一个 `{"id": "...", "intent": "..."}`：

```bash
node datasets/intent/score.mjs predictions.jsonl --split test
```

除准确率和宏平均 F1 外，还单列两个数：把只读请求误判成写操作的比例，以及漏判写操作的比例。

## 标签复核

用 Groq 上的两个模型盲标：只给意图定义和问句，不给答案和来源。

| 模型 | 有效条数 | 与标签一致 |
| :--- | ---: | ---: |
| `qwen/qwen3.8-27b` | 407 | 387（95.1%） |
| `openai/gpt-oss-120b`（低推理强度） | 405 | 350（86.4%） |

- 两个模型都不同意的有 10 条。逐条复查后，2 条改了标签，1 条改了问句，7 条按取舍规则保留；另补清了 4 处意图定义。
- 表中数字是修改**之前**测的，修改后没有重测。
- 盲标覆盖了 dev 和 test，且一次问 45 条，所以它只说明标签大体自洽，不能当作这两个模型的正式成绩。

## 来源与许可

| 来源 | adapted | seeded | 版本 | 许可 |
| :--- | ---: | ---: | :--- | :--- |
| [BIRD-SQL 训练集过滤版](https://huggingface.co/datasets/birdsql/bird23-train-filtered) | 58 | 32 | `4068469` | CC BY-SA 4.0 |
| [Spider 2.0-lite](https://github.com/xlang-ai/Spider2) | 15 | 5 | `cafb867` | MIT |
| [WorkBench](https://github.com/olly-styles/WorkBench) | 34 | 7 | `49c7dfd` | MIT |
| [MaintIE](https://github.com/nlp-tlp/maintie) 精标语料 | 27 | 43 | `825e771` | MIT |
| 无来源，直接编写 | 186 条 | | | |

本目录的 `cases.jsonl` 含 BIRD 的改编内容，因此整体按 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) 提供，再分发时须署名并采用相同许可。对原文的改动见 `source.relation`。MIT 来源的版权声明：Spider 2.0 为 Copyright (c) 2024 bird_sql；WorkBench 为 Copyright (c) 2024 Mindsdb；MaintIE 的许可文件未填写版权人，作者见[论文](https://aclanthology.org/2024.lrec-main.954)。许可全文见各仓库。

没有使用的来源：

- **MaintNet**：[数据页](https://people.rit.edu/fa3019/MaintNet/data_facility.html)写明使用数据可能需要向数据所有方申请许可，因此改用同为维修工单文本的 MaintIE。
- **EnterpriseBench**：[HuggingFace 数据页](https://huggingface.co/datasets/AST-FRI/EnterpriseBench)需登录申请访问，本次没有取得数据。办公操作类意图只来自 WorkBench。
