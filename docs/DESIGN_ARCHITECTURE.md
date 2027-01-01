# AgentPod 设计思路与系统架构文档

> 本文档系统整理 **AgentPod（SheetFlow A2UI）** 的核心设计哲学、技术选型依据、关键子系统实现机制，以及面向下一代个人智能体的 **Memory · Soul · Taste** 认知演化蓝图。

---

## 目录

1. [设计哲学与第一性原理](#1-设计哲学与第一性原理)
2. [系统整体架构与请求生命周期](#2-系统整体架构与请求生命周期)
3. [双层模型网关、Thinking 分级与 A/B 对比沙盒](#3-双层模型网关thinking-分级与-ab-对比沙盒)
4. [上下文工程与 Token 成本治理](#4-上下文工程与-token-成本控制)
5. [四层能力编排体系：Tools · Skills · DAG 状态机 · 防重治理](#5-四层能力编排体系tools--skills--dag-状态机--防重治理)
6. [A2UI 声明式可视化与产物工坊规范](#6-a2ui-声明式可视化与产物工坊规范)
7. [认知体系演进：Memory · Soul · Taste（核心已落地）](#7-认知体系演进memory--soul--taste核心已落地)
8. [Direct-first 三级执行架构：Direct · Native · Pi](#8-direct-first-三级执行架构direct--native--pi)

---

## 1. 设计哲学与第一性原理

AgentPod 并非传统的“单一聊天框 + 大模型盲盒包装”，而是遵循四条工程第一性原理设计的个人智能体工作台：

1. **算力分层与经济性（Small-First, Escalate-on-Need）**
   - 80% 的意图路由、常规问答、SQL 拼装、搜索摘要、大纲切分与分节初稿可以由低延迟轻量模型在低推理预算下完成；
   - 仅当出现确定性失败（SQL 连续报错、步数超限）或进入高价值收口阶段（跨节去重统稿、红军挑刺、事实交叉核验）时，才将接力棒交给高思考强度的强推理模型。
2. **确定性外壳 + 概率性内核（Deterministic Harness around Probabilistic LLMs）**
   - 算术核数交给 SQLite（`sql.js`），字数统计与预算重算交给确定性状态机节点（`BudgetTracker`），防重碰撞交给字符串与集合相似度计算（`findConflictMatch`），排版打包交给 `docx` / `pptxgenjs` / Recharts。
   - 不让大模型承担它不擅长的精确计数、全量数值累加与盲目覆盖管理。
3. **白盒可观测与可介入（Inspectable & Steerable Execution）**
   - 每一次路由判断、模型调用、SQL 执行、Tavily 搜索、DAG 节点流转与熔断升级，都以 SSE `step / tool_call / tool_result / escalation` 事件实时映射为对话内可展开的执行轨迹与 Token 细粒度消耗统计。
   - 用户可在 Context 抽屉直接编辑表备注与文档正文，在设置中心直接修改 Tool、Skill 与 DAG 节点 Prompt。
4. **反“上下文膨胀”与反“能力碎片化”**
   - 上传的文档与表格绝不无脑全量粘贴到每一轮对话；同时，通过规范化冲突检测与覆盖策略阻止多次自主创造 Skill/DAG 后工作区出现大量语义重叠的“僵尸副本”。

---

## 2. 系统整体架构与请求生命周期

### 2.1 分层结构

```mermaid
flowchart LR
    subgraph Client["前端交互层 (React 19 + Tailwind CSS v4)"]
        App["App.tsx<br/>会话流 / A-B 实验对比 / 设计会话"]
        Desktop["DesktopWorkspace<br/>G-UI 沙箱画布 + 专属会话"]
        A2UI["A2UISurfaceRenderer<br/>12列 Bento + 26类图表"]
        Drawer["ContextDrawer<br/>表注 / 文档正文编辑器"]
        Settings["UnifiedSettingsModal<br/>网关 / 密钥 / DAG / 认知 / 词典 / 技能 / 工具 / 世界"]
    end

    subgraph Harness["服务端编排层 (Express + TypeScript)"]
        API["server.ts API & SSE"]
        Direct["Direct 入口 (exec/)<br/>规则路由 + 任务管理"]
        Pi["Pi Agent<br/>Pi SDK + 沙箱"]
        Router["双级路由<br/>Fast-Path + 小模型分类"]
        Loop["Tool Execution Loop<br/>熔断器 & 上下文裁剪"]
        DAG["dagEngine.ts<br/>拓扑排序 & 状态机调度"]
        Gov["governance.ts<br/>防重碰撞 & 冲突策略"]
        GUI["desktops.ts / desktopDesigner.ts<br/>G-UI 预览固化 + 个人归档库"]
    end

    subgraph Capabilities["模型、认知与沙盒执行层"]
        GW["gateway.ts<br/>lightweight / escalation"]
        Cog["cognition.ts<br/>Memory · Soul · Taste"]
        SQL["excelToSql.ts<br/>SQLite 内存沙盒"]
        Doc["docParser.ts<br/>多格式解析 & 片段检索"]
        World["world/<br/>World Protocol + GapLedger"]
        Tavily["Tavily Search<br/>+ 轻量模型摘要"]
        Art["artifacts.ts<br/>MD / HTML / DOCX / PPTX / XLSX"]
    end

    Client <-->|SSE 流 / REST| API
    API --> Direct
    API --> GUI
    GUI --> GW
    GUI --> World
    Direct -->|Native 任务| Router
    Direct -->|Pi 任务| Pi
    Pi --> GW
    Router -->|命中 DAG| DAG
    Router -->|常规任务| Loop
    DAG --> GW
    Loop --> GW
    DAG & Loop --> Capabilities
    DAG & Loop -.持久化.- Gov
```

### 2.2 单轮请求流转路径

> **入口变化**：自 Direct-first 引入后，所有消息先经过 Direct 入口（见第 8 章）：简单问答在此单次模型调用后结束；需要工具的请求作为后台 **Native Task** 进入下述流程；复杂自主任务进入 **Pi Task**。以下步骤描述的是 Native 层内部的流转。

1. **快捷旁路（Fast-Path Zero-Cost Router）**：`shouldBypassSmallModelRouter` 优先用零成本正则与活跃资源状态拦截高确定性请求：
   - 自定义 Skill 触发词直达
   - 明确的 DAG 创建/修改指令（`create_dag` / `update_dag`）
   - `matchDagForPrompt` 命中的可执行 DAG 状态机
   - 纯常规闲聊或明确单表 Excel 分析
2. **轻量意图路由（Small-Model Router）**：当存在多资源歧义（如同时挂载 Excel 与多份 Word 文档）时，调用轻量模型输出严格 JSON 路由决策，决定 `workflow` 类型与激活的 `matchedSkillIds`。
3. **执行分流**：
   - 若命中可运行 DAG（且非 DAG 元工程编辑请求），进入 `executeDagWorkflow` 按节点拓扑顺序流式执行；
   - 否则进入 `harness.ts` 多轮工具调用主循环（受 `maxSteps` 与 `sqlErrorThreshold` 保护）。

---

## 3. 双层模型网关、Thinking 分级与 A/B 对比沙盒

### 3.1 解耦模型 ID，仅绑定能力档位

早期实现常见误区是在检索摘要、生成技能或子工作流里硬编码某个模型名称，导致切换厂商后行为分裂。AgentPod 将系统配置抽象为两个逻辑端点（`src/shared/types.ts`）：
**模型位：设置位置与应用位置**（设置均在「设置 → 模型 → 模型选择与调度」）

| 设置项 | 字段 | 应用位置 | 未指定时 |
| :--- | :--- | :--- | :--- |
| 一、日常默认模型 | `lightweight` | 意图路由、Direct、会话压缩与标题、联网摘要、记忆提炼、会议抽取、工作流轻量节点 | 必填 |
| 二、Native 执行模型 | `native` | Native 工具循环起步与分章写作（`server/harness.ts`、`server/exec/chapterWriter.ts`） | `lightweight` |
| 三、复杂任务模型 | `escalation` | Native 熔断升级、会议归并与成稿、工作流强模型节点、Pi 缺席时的 Native 兜底 | 必填 |
| 四、Agent 执行模型 | `agent` | Pi 任务（`server/exec/piRunner.ts`） | `escalation` |
| 五、评审模型 | `judge` | A/B 评审（单个实验内可临时覆盖） | `escalation` |
| 六、桌面设计模型 | `desktop` | 工作桌面的设计对话、字段复核与页面生成（`server/desktopDesigner.ts`），思考强度最低 high；已固化桌面里的会话不使用它 | `escalation` |

- `settings.native`（可选）：**Native 执行模型** —— Native 工具循环的起步模型与分章写作；缺省沿用 `lightweight`，档位仍记为 `lightweight`（思考默认关闭，可在设置里单独调整）。意图路由、Direct、联网摘要与 DAG 节点不使用它；熔断后仍升级到 `escalation`，升级模型不可用时回退到它。A/B 对照以模型或思考强度为变量时忽略它。
- `settings.lightweight`：**轻量快速档** —— 用于路由分类、会话标题总结、Tavily 搜索结果摘要、普通问答、SQL 探索、DAG 编译、`Planner` / `SectionWriter` / `Researcher` / `Synthesizer`。
- `settings.escalation`：**强推理升级档** —— 用于 Pi Agent 任务、熔断接管、技能自主设计试跑、`Verifier`（事实交叉核验/红军批判）、`Reviewer`（统稿去重与终审）。

### 3.2 显式 Thinking 策略（Gemini 原生与跨厂商一致语义）

默认等级按档位取，用户可在设置里改；实际请求参数由 3.2.1 的能力表解析（`server/thinking.ts`）。以 Gemini 为例：
- 轻量档默认 `off`：支持的模型发 `MINIMAL`，不支持的发最低档 `LOW`，压低思考冗余 Token 与首字延迟；
- 重推理档默认 `high`：发 `HIGH`，充分释放复杂推理与长文全局审查深度。

### 3.2.1 Thinking 强度的声明式配置

各家 thinking 参数写法不一（Gemini 的 `thinkingLevel`、DeepSeek/智谱的 `thinking.type`、本地 Qwen 的 `chat_template_kwargs` 等），且能力按**模型**而非服务商决定。因此采用「统一等级 + 声明式能力表」：

- 统一等级：`off / low / medium / high / max`；档位默认：**轻量 `off`，重推理 `high`**（条目可用 `defaults` 覆盖）。设置页每个档位有「思考强度」下拉，选项来自当前模型的声明。
- 能力表：`server/model-capabilities.json`（内置）+ `.agentpod_model_overrides.json`（可选，热加载，优先，不入库）。每条声明 `providers`、`match`（模型 ID 正则）、`levels`（等级 → 请求体 JSON 补丁；Gemini 为 ThinkingLevel 名）、`applyOnDefault`、`note`。
- 降级规则（`server/thinking.ts`）：模型不支持的等级就近降级，等距取更高档；非 off 不会降成 off；不能关闭的模型选 off 时取最低档；**绝不发送模型会拒绝的值**（例如 Qwen4 模板只接受 off/low/high/xhigh，传其它值会 500）。
- 未收录的模型不发送任何思考参数（由模型自行决定）；`applyOnDefault:false`只在用户手动选择时下发。
- 已收录：Gemini 3/4（行为与旧实现一致）、本地/自定义端点的 Qwen3.8-9B（仅 `enable_thinking` 开关，不发 `reasoning_effort`）与 Qwen4（`reasoning_effort` 与 `enable_thinking` 成对发送；来源均为部署团队实测）。智谱 GLM（Coding Plan）：轻量预设为 GLM-5.3-Flash、强推理预设为 GLM-5.4（官方文档称 5.3-Flash / 5.4 都不再支持关闭思考，`off` 降级为 `low`，强推理默认 `high`；二者都是 Coding Plan 套餐支持的型号）。均未用真实密钥调用过（[官方文档](https://docs.bigmodel.cn/cn/guide/capabilities/thinking.md)）。DeepSeek（deepseek-v4 / deepseek-flash）：思考模式默认开启，所以轻量档显式发 `thinking: disabled`，重推理档发 `enabled` + `reasoning_effort: high`；开启思考且带工具时，必须把 assistant 消息的 `reasoning_content` 随 `tool_calls` 原样回传，否则 400（[官方文档](https://api-docs.deepseek.com/guides/thinking_mode)）。网关已实现：响应里的推理内容只在服务端工具循环内保存（`assistantReasoning`），**只回传给产生它的那一家**，不写入会话存储、不发给前端、不喂评审模型；若历史里有缺本家推理内容的工具调用（如循环中途从别家切来），该次请求自动关闭思考而不是 400。智谱 GLM（[文档](https://docs.bigmodel.cn/cn/guide/capabilities/thinking.md)）：GLM-5.2 可关闭并支持 `reasoning_effort`；GLM-5.4/5.3 不能关闭（off 降级为 low，不发 `disabled`）；GLM-4.7/4.5V 强制思考（默认不下发参数）；GLM-5/5.1/4.6 等只有开/关两档；GLM-4.5-Air 文档没有列出，用真实服务测得同样可开可关，不发参数时会思考并占用输出额度。文档没有写多轮或工具调用是否要回传 `reasoning_content`，所以智谱不采集、不回传。MiniMax（[文档](https://platform.minimax.cn/docs/api-reference/text-openai-api)）：M4 / M3.1-Flash 强制思考（`disabled` 会 400，off 降级为 low），用 `thinking: adaptive` + `reasoning_effort`；M3 只有开/关；思考内容经 `reasoning_split=true` 放进 `reasoning_content`，并按文档要求随对话历史回传（缺失不会报错，所以不做关思考兜底）。NVIDIA Nemotron（[Nano](https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3-nano-30b-a3b)、[3.5 Lightning](https://catalog.ngc.nvidia.com/orgs/nim/nvidia/models/nemotron-3.5-lightning)：`chat_template_kwargs.enable_thinking` 开/关；[Ultra](https://huggingface.co/nvidia/NVIDIA-Nemotron-3-Ultra-550B-A55B-BF16)、[3.5 Super VL](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Super-VL-120B-A12B-BF16)：另有 `medium_effort`，不是 `reasoning_effort`）：轻量档默认关，重推理档默认开；`reasoning_budget` 和 Lightning 的 thinking budget 因文档没有给出可用的服务端参数而未接入，响应字段名与回传要求文档均未说明，所以不采集、不回传。Groq（[文档](https://console.groq.com/docs/reasoning)）：gpt-oss-20b / 120b 不能关闭推理（`reasoning_effort` 只接受 low/medium/high，off 降级为 low），且不支持 `reasoning_format`；qwen3.8-27b 可用 `reasoning_effort=none` 关闭，开启推理时同时发 `reasoning_format=parsed`（该参数默认 raw，思考会以 `<think>` 混进回答），并在网关里对 Groq 回答兜底剥掉 `<think>` 块；文档没有回传要求（qwen 页还建议多轮只带最终输出），所以不采集、不回传。MiniMax M2 系列暂未收录。
- Pi Agent 升级档读取同一解析结果映射到 Pi 的 `thinkingLevel`（`max` 并入 `high`）；注意 Pi 对 OpenAI 兼容自定义模型声明为 `reasoning:false`，该设置主要对 Gemini 生效。

### 3.2.2 流式请求与无响应超时

兼容 OpenAI 协议的服务商一律流式请求（`AGENTPOD_MODEL_STREAM=0` 可关）：收到 `[DONE]` 就结束读取，不等连接关闭（有的代理会一直保持连接，否则完整结果会被误判为卡死）；健康的长输出持续有数据块到达，卡死的请求则“很久没有任何新内容”，由看门狗（首字 `AGENTPOD_MODEL_FIRST_BYTE_MS`、块间 `AGENTPOD_MODEL_IDLE_MS`）单独、尽早中止（只有心跳、没有内容时最多等到上限的 3 倍）；任务总超时不再是唯一防线。断流不完整的结果整体丢弃；服务商中途返回错误（包括智谱内容审核那种不带 `data:` 前缀的错误行）按错误原因提示，不报成断线。工具参数被截断时带 `argsError` 交给调用方处理。主循环的模型调用被任务总超时中止时，失败原因里会追加最后一次调用的进度（数据块数、正文 / 思考 / 工具参数字数），用来分清“请求卡死”和“一直有数据只是太慢”（例如本地模型长时间输出思考内容，块间看门狗不会触发）。Gemini 原生一路未改。细则见 [`docs/DIRECT_FIRST_ARCHITECTURE.md`](DIRECT_FIRST_ARCHITECTURE.md) 的环境变量一节。

### 3.3 密钥分离与本地安全边界

- **`GEMINI_API_KEY` / `CUSTOM_LLM_API_KEY` 只读边界**：严格从服务端环境变量读取（AI Studio 平台在 **Settings > Secrets** 注入），前端不提供任何输入或修改表单，防止密钥泄露。
- **外部与检索密钥热配置**：`TAVILY_API_KEY`、`GROQ_API_KEY`、`NVIDIA_API_KEY`、`ZHIPU_API_KEY`（智谱 Coding Plan）、`DEEPSEEK_API_KEY`、`MINIMAX_API_KEY`（MiniMax 大陆版）支持环境变量与设置面板双源读取（写入 `.agentpod_runtime_keys.json`），「设置 → 模型 → 模型选择与调度」内直接嵌入跳转到「服务商与密钥」页签的入口。

### 3.3.1 OpenAI 兼容端点的适配约定

- **Schema 规范化**：Gemini 的 `Type` 枚举是大写（`OBJECT`），Gemini 自己接受，但 llama.cpp / vLLM / Ollama 按标准 JSON Schema 校验会拒绝整个 `tools[]`。发送前由 `normalizeSchemaForOpenAi()` 深拷贝并把字符串型 `type` 转小写（属性名为 `type` 的字段、枚举值与描述不受影响）。
- **本地 provider 凭据**：Base URL 不再被当作 API Key；仅在设置 `LOCAL_LLM_API_KEY` 时才发送 `Authorization: Bearer`。
- **本地模型分档地址**：`LOCAL_LLM_LIGHTWEIGHT_BASE_URL` / `LOCAL_LLM_ESCALATION_BASE_URL` → `LOCAL_LLM_BASE_URL` → 内置分档默认（轻量 `http://localhost:8201/v1`、重推理 `http://localhost:8200/v1`；未指定档位时为 `http://localhost:11434/v1`），设置中显式填写的地址优先。全局默认模型（`DEFAULT_GATEWAY_SETTINGS`）是内置 Gemini：轻量 `gemini-3.5-flash-lite`、重推理 `gemini-4-hydrogen`，默认配置不写 `baseUrl`。手动选择本地服务商时，轻量档默认 `qwen3.8-9b`（切换为 `qwen4-35b-a3b` 时默认使用重推理服务地址，保留自定义地址），重推理档唯一预设为 `qwen4-35b-a3b`，地址由服务端按档位解析。
- **大陆服务商**：智谱 GLM（预设使用 `https://open.bigmodel.cn/api/coding/paas/v4` 和套餐专用 API Key；套餐仅限官方支持的工具与产品环境使用，AgentPod 不在其清单内，见[套餐适用工具](https://docs.bigmodel.cn/cn/coding-plan/tool/others.md)）、DeepSeek（`api.deepseek.com`）、MiniMax（`api.minimaxi.com/v1`，注意为 minimaxi）。MiniMax 请求带 `reasoning_split` 并兜底剥离 `<think>` 块。预置模型名需对照各家控制台核对，未用真实密钥验证。
- **浏览器模块边界**：`src/shared/types.ts` 同时被前端打包，**不得出现 `process.env`**（会导致前端白屏）；环境变量覆盖只放在服务端 `gateway.ts`，并有回归测试扫描 `src/`。

### 3.4 A/B 模型对比会话（Compare Mode）

- **问题**：调整轻量/强模型配对时，单次切换全局设置难以客观对比不同组合在**推理质量、响应耗时、Markdown/A2UI 排版美感与数据准确性**上的差异。
- **实现**：
  - 新建对比会话时在页首直接呈现单变量对照配置区（`src/components/compare/ExperimentSetup.tsx`，配合 `ExperimentCard.tsx` 与 `AdoptedBanner.tsx`），支持单选对比变量（模型 / 思考强度 / 技能 / DAG / 路由策略 / 提示词 / 写作请求顺序 / 取数与分析分段 / 写作流程 / 整体配置），并为组合 A 与组合 B 独立设定取值；
  - 共用底部单输入框，前端并发向 `/api/chat/stream` 发起 A/B 两路 SSE 请求；对比期间由 `compareGuard.ts` 限制只读执行；
  - 实验卡支持等宽双栏，或折叠一侧、聚焦另一侧精读，并记录各自的耗时与 Token 消耗明细；实验卡内联「评测」步骤，调用评测模型对输出与过程日志核验打分。

---

## 4. 上下文工程与 Token 成本控制

针对多轮对话和文件上传容易出现“一轮消耗近 2 万 Token”的问题，系统从四个层面做了结构化瘦身：

| 优化维度 | 痛点成因 | AgentPod 治理策略 |
| :--- | :--- | :--- |
| **Excel 上下文** | 把原始上千行 CSV/JSON 塞进 Prompt | Excel 入库 `sql.js`，Prompt 仅注入精简表名、列名与 2-3 行脱敏样本，由 `run_sql` 按需取数 |
| **大文档上下文** | 每次提问全量携带长篇 DOCX/PPTX 正文 | 超过阈值的多文档仅按问题关键词动态抽取高相关片段（Chunk Retrieval）注入，并在缺失覆盖时要求模型如实声明边界。片段注入时先附一份**完整章节大纲**（只含标题，上限约 3000 字），每个章节标注〔已载入 / 部分载入 / 正文未载入〕，模型因此知道全貌，也知道哪些章节没看到正文；总结类提示词与产物生成任务按位置**均匀取样**片段，不再偏向关键词或偶数序号。产物生成与总结的注入上限为 7500 / 14000 字。**文档问答**按模型窗口和本次任务剩余预算放宽，放得下就给全文（本地服务读不到窗口时仍用 7500 字）；只能摘录时，最相关的两段带上前后各一段，用户点名的数字权重最高且不把时间戳当命中，避免只看到半句答复、看不到它回答的问题 |
| **图表合成短路** | 输出 A2UI JSON 后又多跑一轮多余的 LLM 文本总结 | 调用 `emit_report_ui` 成功下发图表与关键洞察后可直接收敛结束，避免无意义的二次往返调用 |
| **对话历史窗口** | 无限增长的历史上下文与冗长表结构重复叠加 | `SessionContextConfig.historyWindow` 限制窗口深度，DAG 节点间仅传递结构化前序摘要（~220 字/节）与动态预算指标 |
| **精细化路由与提示** | 每次简单问答也全量拼装 17 个 Tool 描述与长系统提示 | 按意图与外部世界配置精确裁剪 `enabledTools` 列表与激活的 Skill 指令文本 |

---

## 5. 四层能力编排体系：Tools · Skills · DAG 状态机 · 防重治理

为了区分“原子动作”“领域规约”和“有状态多步流”，AgentPod 构建了清晰的能力金字塔：

```text
  [4. 防重治理层]  governance.ts (冲突策略 replace/block/create_copy + 碰撞匹配)
         ▲
  [3. DAG 状态机]  dagEngine.ts (节点拓扑 + 跨模型分层 + BudgetTracker 闭环)
         ▲
  [2. Skill 规约]  skills.ts (触发词 + 工作流指引 + 工具白名单 + skills.sh 编译)
         ▲
  [1. Tool 原语]   run_sql | emit_report_ui | web_search | create_artifact | 元工具...
```

### 5.1 Tools 原子工具层（可定制与还原）
系统内置 **17 个标准工具原语**（按能力域组织）：
- **数据与图表**：`run_sql`、`emit_report_ui`
- **网络与产物**：`web_search`、`create_artifact`
- **外部系统（World & 缺口，仅在配置了外部世界时暴露）**：`world_list`、`world_describe`、`world_observe`、`world_poll`、`world_query`、`record_gap`
- **技能与工作流元工具**：`install_skill`、`import_skills_sh`、`update_skill`、`create_dag`、`update_dag`
- **认知与记忆**：`save_memory`、`propose_soul_update`

所有工具均可在「设置 → 路由与执行 → 权限」动态开关启用状态，或在线修改**显示名称、功能描述、参数摘要与测试提示词**，覆盖结果持久化至 `.agentpod_custom_tools.json`；内置工具随时支持一键还原默认值。

### 5.2 Skills 规约层（内置强化 + 生态导入 + 对话微调）
- **重点强化的内置技能**：
  - *多格式文档深度解析与交叉问答*：覆盖 TXT / Markdown / DOCX / PDF / JSON（另支持 PPTX、CSV、HTML）。**按格式给出定位规则**——PDF 用 `第N页`，DOCX / Markdown 用标题，TXT 摘录原文短句，JSON 用 JSONPath（如 `$.orders[2].amount`），且只能引用解析文本里真实存在的锚点、不得编造页码行号；注入的是片段或已截断时必须限定结论范围，JSON 统计类结论只在整份已注入时给确定数字；输出 `[一致]/[差异]/[待补充]` 对比矩阵（比较前先统一单位与口径），并主动结合 `mermaid` / `chart` / `insight` 丰富呈现；
  - *Markdown 与交互式 HTML 生成器*：要求 `.md` 包含元信息、对比表与检查清单，内容涉及流程/架构时才配 Mermaid 图（不强求）；要求 `.html` 零外部死链、含真实可点交互控件驱动动态图表与导出按钮，严禁 `TODO` 占位符。
  - 上面两项共用一组“忠于原文”规则（`server/exec/sourceFidelity.ts` 的 `SOURCE_FIDELITY_RULES`）：引文须为原句、保留限定词、以后文修正为准、清单列全、自己的建议单独标明。
- **动态扩展与就地演化**：支持一键安装模板、解析 `skills.sh` 链接并编译为本地规约、在设置中用强模型生成并立即跑测试 Prompt，以及在普通对话里直接通过 `install_skill` / `update_skill` 创建和改写任意技能。

原文写作类工作流（节点角色 `source_*`）是另一类：节点只配置模型档位、思考强度、审核与附加要求，执行在分章写作器里，按有无资料和交付意图匹配，见 [原文写作 DAG](DIRECT_FIRST_ARCHITECTURE.md#原文写作-dag通读与两道审核)。

### 5.3 DAG 状态机引擎（以长文预算写作为例）

当复杂任务不能靠单轮 Prompt 一次写透（如长篇报告字数失控、前后章节车轱辘话重复、多源调研未交叉核验）时，交由 `server/dagEngine.ts` 执行显式有向无环图状态机。

以核心内置 DAG **`dag-longform-budget-writer`** 为例：

```mermaid
flowchart LR
    P["1. Planner<br/>(lightweight)<br/>拆解 3-5 节大纲 + 分配 min~max 字数"] --> SW
    SW["2. SectionWriter<br/>(lightweight · loop)<br/>逐节流式生成 · 传入前序摘要防复述"] --> BT
    BT["3. BudgetTracker<br/>(确定性代码 · 非 LLM)<br/>countEffectiveWords + 动态重算剩余章节配额"]
    BT -->|下一节| SW
    BT -->|全部章节完成| R["4. Reviewer<br/>(escalation · high thinking)<br/>跨节去重 · 口径对齐 · 终审润色 / 可选导出"]
```

- **为什么 `BudgetTracker` 必须是确定性代码而非 LLM？**
  大模型无法精确统计中英混排字数。`countEffectiveWords` 剔除 Markdown 标记与代码块外壳后精确计数汉字与英文/数字 Token，并在第 `i` 节完成后**按剩余章节原权重等比例重算第 `i+1 .. N` 节的 `minWords` / `maxWords`**，确保整篇最终稳定收敛在用户目标字数区间内。
- **内置 7 套工作流**，除上面这套外还有：
  - `dag-source-writing`：原文写作（通读与审核），由分章写作器执行，见 [原文写作 DAG](DIRECT_FIRST_ARCHITECTURE.md#原文写作-dag通读与两道审核)。
  - `dag-long-doc-digest`：长文档按段切分 → 并发提取要点 → 强模型汇总。
  - `dag-meeting-minutes`：会议转写预处理 → 分片抽取 → 归并 → 按视角渲染。
  - `dag-deep-research-brief`：Planner → Tavily Researcher → 强模型 Verifier 交叉核验冲突 → Synthesizer 输出带出处简报。
  - `dag-data-story-pipeline`：Planner 规划指标树 → Researcher（`server/exec/dagMaterials.ts`，与分章写作同一套取数，读表格和业务系统；没有可用数据、缺必需数据或关键口径没核对时停下）→ 数据完备性校核（`server/dataCheck.ts`，汇总失败查询、空值、行数上限、未查的表和疑似合计行）→ 强模型 Reviewer 提炼经营洞察。
  - `dag-proposal-critic-loop`：Planner → SectionWriter 初稿 → 强模型 Verifier 红军挑刺 → 强模型 Reviewer 蓝军吸收批评输出加固终版。
- **对话内创建与修改**：用户可在聊天中直接说“帮我创建一个……DAG”或“把长文写作 DAG 改成……”，模型将调用 `create_dag` / `update_dag` 工具落盘 `.agentpod_dags.json`，并在消息流中渲染 `dag_saved` 确认卡片；也可在设置「工作流 DAG」Tab 可视化调整每个节点的 `tier`、字数预算与 Prompt。

### 5.4 防重与冲突治理引擎 (`server/governance.ts`)

在允许模型通过对话创建 Skill 和 DAG 后，如果缺乏治理，工作区很快会被功能相似、触发词重叠的重复条目污染。AgentPod 设计了轻量确定性防重闭环：

1. **三阶碰撞检测 (`findConflictMatch`)**：
   - **同 ID 碰撞** (`same_id`)；
   - **规范化名称碰撞** (`same_name`)：去除空格、连字符、中英文标点与括号后转小写比对；
   - **触发词语义集合碰撞** (`trigger_overlap`)：当重叠触发词 `>= 2` 个，且满足 `Jaccard 相似度 >= 0.45` **或** `包含率 containment >= 0.65` 时判定冲突。
2. **三种可选冲突策略（存储于 `.agentpod_workspace_prefs.json`）**：
   - `replace`（**覆盖替换，默认**）：复用原条目 ID 与历史触发词并集，直接原地更新配置，保持能力库零冗余；
   - `block`（**拦截提醒**）：拒绝新增并返回冲突对象 ID/名称与重叠触发词，引导模型改为调用 `update_skill` / `update_dag`；
   - `create_copy`（**保留副本**）：自动追加递增后缀（如 `(2)`）保存为独立新版本。
   - 偏好文件损坏时无从得知原来的选择，按 `block` 处理并拒绝写入，直到文件修好。
3. **存量一键去重**：设置面板提供「一键去重合并」，按最新更新时间优先保留主条目，自动将相似自定义条目的触发词合并并清理冗余副本。

---

## 6. A2UI 声明式可视化与产物工坊规范

- **26 类制造与精益可视化图谱**：除基础 10 类外，内置制造运营一档（`pareto` / `waterfall` / `spc_control` / `heatmap` / `gauge`）、精益分析一档（`yamazumi` / `histogram` / `dumbbell` / `boxplot` / `quadrant`）与制造/精益二档（`gantt` / `treemap` / `tornado` / `vsm` / `andon` / `sankey`），全部复用平铺行数据结构；完整选型与字段契约见 [`docs/A2UI_CHARTS_GUIDE.md`](A2UI_CHARTS_GUIDE.md)。
- **12 列 Bento 排版纪律**：并排双图使用 `half + half`（6+6）或 `wide + narrow`（7+5）；`insight` 结论卡强制 `full`（跨整行），防止出现孤立半行留白。
- **全量表与零捏造原则**：图表中的每个数值必须来自 `run_sql` 返回行或已解析文档明确原文。
- **SVG 产物（信息图 / 流程图）**：`create_artifact` 的 `svg` 格式。安全底线在确定性代码（`src/shared/svgSanitize.ts`，前后端共用）：解析 → 白名单 → 重新生成，而不是“检查后原样放行”；硬错误（脚本、事件属性、外部引用、结构不合法等）退回给模型重试，版面问题（文字超出画布、引用了不存在的 `#id`）只给警告。预览用 `<img>` 数据地址显示，浏览器在这种方式下不执行脚本、不加载外部资源；设计方法由内置技能 `artifact-svg-design` 承载。第一版不支持滤镜、图案、蒙版、内嵌图片，也不做流式预览（工具参数不是增量下发的），产物仍在服务端内存里，重启后下载会提示过期。
- **正文里的 ` ```svg ` 代码块**：聊天回答与 Markdown 产物预览由 `src/components/SvgBlock.tsx` 渲染：流式未写完时占位，写完后走同一个 `sanitizeSvg`，再用 `<img>` 显示；不合格显示原因和源码。Markdown 产物生成时由 `checkMarkdownSvgs` 检查，只给警告，不改写正文。Direct 层输出额度小，不引导画图；分章长文在正文定稿后逐章配图并插入对应段落之后，见 `server/exec/chapterFigure.ts`。
- **关系图自动排版**：`src/shared/diagramLayout.ts` 接收 `{title, subtitle, zones, edges}`（上限 8 个分区、30 个节点、45 条关系），输出 SVG 后仍走 `sanitizeSvg`。做法：分区排成横带，节点按行列对齐；横线只走行间通道里的车道，跨行竖线只走避开节点和分区标题的空档或图外侧；无文字且同起点或同终点的线合成一束；标签找不到空位时改为编号，说明放在图下。避免不必要的交叉：按最终走线数交叉，有交叉时试着调整分区内的节点顺序，栏宽放得下时也试一行多排一个，取最少的（一样少时保持原样）；还有交叉时再试一行少排几个、把并排的分区改成上下排、调整分区的上下次序，主线方向不倒过来，名称带步骤、上下游、输入输出、前后的分区不换次序（12 个节点以内最多试排约 480 次，更多的约 160 次）；分区之间只有一一对应、并且原本要折行时，改成每组一行直连，整个分区之间的连线从外侧走，不影响成对。文字写了序号、步骤、时间的分区不调整节点顺序，节点之间有先后连线的只在不把连线倒过来时才调整；关系本身避不开的交叉保留，不删关系。字号各图型共用一套，按正文的比例定：主体文字（框内标题、单元格、步骤）比正文略小，约 0.89 倍，说明、编号和连线文字再小一级，图名略大于正文（正文 18 时依次为 16、15、14、19）。整张图以正文栏宽（48em）为上限：太密就换行、多排几行，并排的分区放不下时拆成两排，时间线超过 4 个阶段分两行。折行时末行只剩一个字的，栏宽有余量就略加宽框，否则从上一行匀一个字下来。成品里图宽用 em 写，正文变图跟着变，不随屏幕缩放；手机上放不下时横向滚动。输入有误时把全部问题一次退给模型。四象限、三角、时序条、曲线不在此列，仍由模型手写 SVG。
- **多图型排版**：`src/shared/figureLayout.ts` 是 `diagram` 规格的统一入口，按 `type` 分派：`relation`（缺省，即上一条）、`timeline`（2–6 个阶段，可带进入下一阶段的条件）、`compare`（2–4 个对象 × 2–7 个维度）、`checks`（2–8 项依次通过的检查及不通过的去向，去向可个别留空；写“无”等同留空，至少两项且超过三分之一没有去向的退回，待办和范围清单不是过关，改用其他图型）、`cycle`（3–6 个首尾相接的环节）。另有四种只在整篇写作里用：`parallel`（2–4 条横道，只表示先后和重叠，固定注明“示意”）、`layers`（2–6 层，第一层在最下面）、`bypass`（3–7 步主链加一条旁路，线从被绕过的部分之前连到之后）、`tree`（一个总类分 2–6 支）。除关系图外都以中性灰为底，颜色只表示含义：蓝＝主线或重点，琥珀＝条件，红＝不通过，绿＝通过。章节图、聊天里的 ` ```diagram ` 代码块和 `create_artifact` 的 `diagram` 参数都按内容选图型（规则见 `server/svgRules.ts`、`server/exec/chapterFigure.ts`，参数见 `DIAGRAM_SCHEMA`）。各图型的宽度都随文字收缩：先按上限折行，再取同类框里最长的一行定宽，所以同一列（或同类）的框始终等宽，画布随之变窄；图名比内容宽时只加宽画布，不撑宽框。`SvgBlock` 按原始宽度显示 `diagram`，不放大。聊天里普通对比仍用 Markdown 表格，有具体日期的排程仍用 `chart` 的 gantt。
- **概念图规则**：`server/svgRules.ts`，完整版进入两个产物技能，精简版进入 Native 系统提示。画布边长允许 16–5000。
- **HTML 里的内联 SVG**：html 格式的 `create_artifact` 可带 `svgs`（`[{id, content}]`，最多 12 张），正文里用 `<!--svg:id-->` 占位。每张图走同一个 `sanitizeSvg`，给 id 及其引用加 `id-` 前缀后内联（根不写死宽高，按容器缩放）；占位符缺图、重复、id 不合法、任一图不合格都**整体拒绝**，并把所有原因按图（`第 N 张图（id=…）`）一次性汇总退回，模型一轮改完。只替换占位符，不处理页面里手写的 `<svg>`（可能由脚本操作，如交互图表）。
- **单向极简视觉克制**：前端 UI 坚持编辑级高信噪比设计，线性 `1.5px` 图标，零卡通 Emoji，动态计算浮动输入框高度留白，让内容与图表成为唯一视觉焦点。

---

## 7. 认知体系演进：Memory · Soul · Taste（核心已落地）

在完成“可执行 DAG 状态机 + 持久更新 + 防重治理”之后，AgentPod 为智能体补全了长期个性化与审美一致性闭环——**Memory（记忆）、Soul（灵魂宪章）与 Taste（审美与品味规范）**（实现见 `server/cognition.ts`、持久化 `.agentpod_cognition.json` 与设置面板 `CognitionSettingsPanel.tsx`）。三者职责正交，避免混杂成一团难以控制的 Prompt 垃圾桶：

| 维度 | 解决的核心问题 | 变更频率 | 推荐作用域 | 注入与治理机制 |
| :--- | :--- | :--- | :--- | :--- |
| **Memory（记忆）** | 记住“**事实、上下文与业务口径**”（如公司财年从4月算、某表字段口径说明、用户常用格式偏好） | 高频（模型调用 `save_memory`、手动抽取或用户确认写入） | 分层作用域（全局 / 工作簿绑定） | 写入时防重与矛盾标记（`disputed`）；按相关性检索，严格限制总注入上限（`MEMORY_TOKEN_BUDGET = 800`） |
| **Soul（灵魂）** | 定义智能体的“**人格底色、沟通原则与价值边界**”（如诚实暴露不确定性、拒绝迎合式吹捧、先结论后依据） | 极低频（提案式修改，必须人工审批） | 全局宪法级设定 | 置于 System Prompt 最前端作为 **KV-Cache 稳定前缀** |
| **Taste（品味）** | 固化“**什么是好作品**”的可检验标准（排版密度、反 AI 腔禁词表、A2UI 配色与图型偏好、HTML 交互工艺基线） | 中低频（由用户反馈与 A/B 选择提炼演化） | 分领域维度（`writing` / `charts` / `html_ui` / `slides`） | 直接接入 **A/B 对比偏好提炼** 与 **DAG `Reviewer` / G-UI 设计器质检闸门** |

### 7.1 四层记忆体系（Memory Tiers）

- **L0 Working Memory**：当前单轮执行的 `SessionContextConfig`、已载入 SQLite 表与实时文档片段；
- **L1 Episodic Memory**：历史会话关键结论、被采纳产物的摘要快照与任务结果；
- **L2 Semantic Memory**：结构化长期事实与业务指标口径（带 `confidence`、`source` 与 `status: active | disputed | archived`）；
- **L3 Procedural Memory**：已经沉淀下来的 **Skills 与 DAG 状态机**（即“我学会了怎么做这类事”）。

> **写入前治理复用 `governance.ts`**：新记忆写入前经过与 Skill/DAG 类似的碰撞检验——同义合并刷新时间戳，数值或口径冲突则标为 `disputed` 并在 UI 提示用户裁决，杜绝“记忆越用越矛盾”。

### 7.2 Soul 宪章：稳定、短小、提案式变更

- Agent 绝不静默篡改自身 Soul；若在长期协作中发现某条行为准需要调整，仅能通过 `propose_soul_update` 生成一条 `SoulProposal` 待用户在「设置 > 记忆与偏好」点击批准。
- 提示头最多带八条规范。按具体任务先选择一条适用的已复核规则，再选手写和内置规范，最后选旧自动提炼项。各维度优先分配三条，剩余名额补满。用户当次要求优先，冲突维度退出本次生成。终审使用此任务的全部适用规则。设置页仅展示全局基线，写作画像的实际使用以模型调用记录为准。

### 7.3 Taste 飞轮：把“说不清的好看”变成可执行契约

Taste 与系统核心能力咬合运转：
1. **通用画像与任务规则分开维护**。主动校准写入认知快照的 `writingStyle`。日常对照经 `/api/cognition/taste/from-compare` 提名，用户确认适用词和反例后进入 `taskTaste`。运行时按任务过滤、压缩，网关组装一次并记录元数据。详见[写作对接约定](TASTE_WRITING_CONTRACT.md)。
2. **DAG `Reviewer` 与 G-UI 设计器成为 Taste 质检闸门**：在长文、HTML 或报告 DAG 的最终审校节点以及制造桌面设计器（`server/desktopDesigner.ts`）中注入 `tasteGateChecklist`，并在产出前完成结构化自检。

### 7.4 落地现状与后续深化

1. **已落地能力**：`MemoryEntry` / `SoulCharter` / `TasteRule` 持久化与 `/api/cognition/*` CRUD、设置页「记忆与偏好」编辑与提案审批、对话内置 `save_memory` / `propose_soul_update` 工具、A/B 对比提炼 Taste、DAG 与 G-UI 注入 `tasteGateChecklist`，以及普通会话回答完成后的四类认知提炼、预览与多选确认（跟随系统轻量档，本地提炼使用温度 0 和 llama.cpp JSON Schema 约束，格式错误仅同模型重试一次，诊断只记枚举和计数）。第五轮回放仅允许本机回环轻量端点，固定 36 题各独立运行三次，另测 6 道新题与只读历史。结构约束允许空结果。明确的单一简称关系可约束名称字段，当前工作簿范围由服务端绑定。业务记忆中新增的数字或日期拒绝，清晰单一的周期起点可回退至原句。口径和呈现要求可分别返回零或一项，混合候选拒绝。工作簿记忆、去重、合并和争议提示按 workbookId 隔离。scopeRef 仅显示文件名，旧条目缺 ID 不自动匹配。重新上传会产生新 ID。准则走提案审批，别名须核对原话方向，新词进入待确认区（`POST /api/cognition/memories/detect`、`POST /api/cognition/memories/preview`、`POST /api/cognition/memories/commit`）；
2. **后续深化方向**：更大规模记忆的语义向量召回与多用户作用域隔离。

---

## 8. Direct-first 三级执行架构：Direct · Native · Pi

> 实现细节、API 与限制见 [`DIRECT_FIRST_ARCHITECTURE.md`](DIRECT_FIRST_ARCHITECTURE.md)。本章说明设计取舍。

### 8.1 原则：Direct-first，Agent-on-demand

所有用户消息先进入 **Direct**，优先快速响应；仅在需要时才启动 Agent。用户始终面对同一个会话，不感知底层 Runtime 的切换。

| 层级 | 定位 | 实现 | 典型任务 |
| :-- | :-- | :-- | :-- |
| L1 Direct | 简单、低复杂度请求 | 单次模型调用，不加载工具、轻量上下文 | 问答、解释、翻译、摘要 |
| L2 Native | 日常主力，有限步骤工具调用 | 复用现有 `runHarnessSession`（工具循环 / DAG / A2UI） | 数据查询、报告、可视化 |
| L3 Pi | 复杂自主执行 | 官方 Pi SDK，复用其 Agent Loop | 代码开发与测试、复杂建模、多步骤研究 |

### 8.2 路由

1. `fastRoute`：确定性规则，**0 次模型调用**。
2. 规则未命中：Direct 单次调用同时「判断 + 回答」；能答则答，否则输出 JSON 决策（任务类型、确认语、理由、置信度等，见 `server/exec/decision.ts`），由服务端映射到执行层。解析器另外兼容旧的 `@@ROUTE` 文本行。
3. 路由原则：简单问题优先直接回答；确定性工具 + 有限步骤优先 Native；仅涉及数据/文档/工具**不会**自动升级到 Pi；Pi 仅用于明确的开发、构建测试或多步骤自主研究。
4. 路由结果不永久锁定：Native 步数预算耗尽且 Pi 可用时，携带交接摘要升级到新的 Pi Run（同一 Task，最多一次）。
5. 快速确认不等于执行授权：命中写类操作（改生产参数、取消订单、控制设备）的任务进入 `awaiting_approval`，批准前不执行。

### 8.3 状态与异步

- **Conversation 状态**（`receiving / responding / waiting / continuing`）与 **Execution 状态**（`not_required / queued / running / awaiting_approval / completed / failed / cancelled`）相互独立。
- 每个任务有独立 Task ID 与 Run ID，关联 Conversation / Message；支持并发上限、排队、预算（步数 / Token / 超时）、取消、重试、幂等（`conversationId:messageId`）与审计。
- 事件带序号，SSE 断线后可按序号回放；任务落盘，服务重启后未完成任务标记为中断、可重试。
- 用户在后台任务运行期间可继续提问；结果、进度与异常回流原会话。

### 8.4 Pi 接入与安全边界

- `PiRunner` 实现统一的 `AgentRunner` 接口：Pi 的文字、工具调用事件被映射到与 Direct / Native 相同的事件，共用渲染与 Token 计量。
- 最小权限：每任务独立临时工作目录；不加载扩展 / 技能 / 项目上下文；内存会话；不暴露 AgentPod 业务工具与密钥。
- **路径约束**（`confine.ts`）：执行前阻断落在工作目录之外的读写（`..`、绝对路径、`~`、符号链接逃逸）。
- **沙箱**：`SandboxProvider` 接口；可选 `DockerSandbox`（无网络、去 capability、资源限制、一次性容器）；无沙箱时默认不开 bash。
- **产物回收**：工作目录内的产出文件登记为可下载产物（有数量与大小上限，不跟随符号链接）。
- 降级：Pi SDK 缺失、Node 版本不足或被禁用时，路由到 Pi 的请求降级为 Native 并如实告知。

### 8.5 Generative UI 统一输出

Direct / Native / Pi 的输出统一收集为 Text / Data / UI / Action / Task 部件，沿用现有 A2UI 渲染与卡片；Agent 输出声明式 Schema，不生成可执行前端代码；Action 需经权限与审批校验。**现状**：渲染仍走原 A2UI 事件，Direct 暂不直接产出 UI Schema。

### 8.6 现状与待办（如实说明）

- 网关对兼容端点在传输层是流式读取，但累积成完整回复才返回上层，Direct 的文字在收到完整回复后分块推送，**首字延迟尚未真正降低**；省掉的是单独的路由模型调用。
- 写操作识别为关键词规则，审批无 RBAC（单用户语义）；Native 目前没有写类业务工具，审批门为后续写通道预留；World Protocol 只读接入（`server/world/`）与制造工作桌面 G-UI（`server/desktops.ts`）均已落地，详见 [`WORLD_ADAPTER.md`](WORLD_ADAPTER.md) 与 [`DESKTOP_ARCHITECTURE_PRINCIPLES.md`](DESKTOP_ARCHITECTURE_PRINCIPLES.md)。
- 页面刷新后按消息上的 `taskSeq` 自动重新订阅进行中任务（已实现）；待发送队列仍仅在内存。
- Pi 不是安全边界；Docker 沙箱未在真实 Docker 守护进程上验证；Pi 未用真实模型验证。
- 后续待办：外部日程与会议系统实时连接器（本地长调研会议转写预处理与多视角纪要流水线 M0/M1/M2 已落地，见 `server/meeting/`）、Python Sandbox 的 Native 侧接入、World Phase 2 写通道与三端用户 Token 绑定、多 Agent 协作。
