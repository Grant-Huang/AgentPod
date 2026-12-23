# Direct-first / Agent-on-demand 执行架构（实现说明：第一阶段 + Pi 接入）

执行器每轮接收本次尝试已用与剩余 Token、当前运行已用与剩余秒数。时间和 Token 取较高消耗比例，在 50%、70%、85%、95% 提醒核对进度、保存、检查和收尾。Pi 另报工具步数、写入次数、连续失败或多步没有写入。计量取上一轮结束时已上报的用量，不估算进行中的输出。计时器和硬预算继续由 TaskManager 控制。

## 长文交付故障恢复

Native 大纲仍限制 1400 个输出 Token，接受唯一完整对象及无歧义的尾注和尾逗号，大纲不完整时使用本地计划。正文改用 Markdown 段落、三级标题、结论和箭头流程，兼容旧 JSON。多对象、缺图、截断等只精简重写当前章节一次，仍失败时保留已完成章节。诊断仅记录长度、结束类别与结构符号。

Pi 长附件写作保留 read、grep、write、edit，可分页查 document_outline。讲稿初始摘录上限 4800 字符，提供 file_append 与 artifact_validate。验收检查 HTML 边界、正文、图示标记及经典内联脚本语法，失败时在原预算内给一次补写机会。文件只允许根目录普通 HTML，追加不跟随链接。普通文件任务仍可按配置在临时网络故障时恢复。

聊天接口与任务订阅均每 15 秒发送 SSE 注释心跳。每轮结束传递累计用量快照，断流时仍可查看最后一次已知用量。心跳无法修复上游网络中断，也无法推断未返回的用量。

## 第四版路由决策

`auto` 与 `direct_plus` 复用确定性规则。先识别信息缺口、概念解释、执行动作、已有流程及交付要求。缺少关键对象或附件且没有可用历史时可直接澄清。明确要求复用已命中流程时优先走 Native，涉及代码修复和迭代验证时保留 Pi。文件交付与显式流程同时命中时，Native 检查文件工具是否可用，不能交付的流程让位于文件工作流。

`direct_plus` 对短请求中自主执行与文件或已注册流程竞争的情况额外调用一次轻量模型。风险操作优先按程序审批，长输入避免再次复制。模型可追加审批，不能取消程序审批。规则仍属启发式，未覆盖的写操作需要执行工具自行校验权限。

`decision.ts` 定义结构化字段 task_type、text、reason、confidence、budget_class、needs_approval。服务端映射执行层，模型无权指定工作流 ID 或任意预算。clarify 和 answer 在 Direct 结束，fixed 和 workflow 交 Native，explore 交 Pi。置信度低于 0.6 的模型探索建议回到 Native。解析失败的 JSON 交 Native，保留旧版文本与交接行兼容。置信度是模型自评。

XS、S 分别表示澄清、简答的参考档，Direct 单轮限制模型输出。M、L、XL 的执行预算分别为 30000、80000、150000 Token，均受原配置上限约束。大型 Pi 任务和强制 Pi 沿用已配置上限。最近 500 条日志中最多取 50 条同规则、同执行层、同档记录。至少 10 条中，若 30% 成功任务用到档位的 85%，或 20% 在该水位发生预算失败，M 档预留提高至 L 档。该统计只影响预算。实际费用仅对有四类价格与用量的 Pi 任务统计，切勿混合币种解读。

### 离线 A/B 验证

在含基线提交的仓库运行 `npx --no-install tsx scripts/direct-ab.ts`，对比 4119db1 与当前规则。标签为预期的程序决策，model 代表交给模型裁决。误升级按预期较低档却选择 Native 或 Pi 计，未命中规则单列。下表为本轮开发回放。

| 测试集 | A 基线 | B 首测 | B 修正后 |
|---|---:|---:|---:|
| 34 条定向回归 | 19 | 34 | 34 |
| 16 条补充表达 | 9 | 12 | 16 |

共 7 条写操作，程序漏审批从 7 降至 0。修正用过同一批标签，结果仅衡量回归覆盖率。真实模型的语义准确率和费用需另测。旧版与新版都保留四类 Token 的 A/B 评测功能。

补充验证使用回环 OpenAI 兼容服务，每次固定回答“已收到。”，从 handleUserMessage 进入，两版本均用 auto 与 direct_plus 分别执行以下八条。新旧版本各 16 次请求，旧版共发出 20 次模型调用，新版 10 次。排除写操作两项，新旧分别为 14 和 10 次，HTTP 请求体分别合计 89754 和 49496 字节。这些字节包括工具定义和提示词，不能按比例换算费用。

- 你好
- 分析一下昨天的问题
- 请把附件概括一下
- 解释一下工单
- 帮我汇总今天的质量异常
- 修改系统配置
- 生成报告并发送给客户
- 统计关闭订单数

## 交接提示、长文与用量

Direct 用 `buildAck` 根据审批状态、目标执行器、附件、表格、交付格式与写作计划组合引导语，无需额外模型调用。审批优先。Native 命中分章计划时预告大纲与分章，并给出预计章数、字数、Token 和耗时区间（`estimateWriting`，按附件字数和篇幅档位用固定系数计算，不调用模型，不含修复重试，不参与预算控制）。未识别时引用请求摘要。

Native 的起步模型与分章写作使用 `settings.native`（未配置时为轻量档）；Pi 未接入而降级时，Native 改用升级档。

Native 对 HTML、Markdown、Word 交付复用 `writingPlan`。明确分章或长文要求，或附件超过 14000 字符并命中讲稿、报告等任务时，可进入独立写作流程。需要可用的产物工具及至少三步。单次生成、联网、带表格等任务保留原流程。每章携带有限原文和前文摘要，成功后更新断点，最后本地合并。

附件超过 7500 字符时，写大纲前先按行分段通读（每段约 8000 字符，最多 24 段，超出部分不读并在交付说明中写明），每段提取要点卡片；引文在该段里找不到的卡片丢弃。大纲按卡片组织，对话导出类资料（`## Prompt:` 分轮）漏掉的提问会要求改一次大纲。章节里在原文找不到的长引文（归一化后 12 字以上）由代码去掉引号、按转述保留，不重写，并在交付说明里写明处数和内容；预告的“N 种”须与紧随的清单一致，不满足时带原稿修改一次，仍不满足则照常交付并写明。Pi 依据附件交付 HTML / Markdown 时做同样的引文与数量复查。规则与检查在 `server/exec/sourceFidelity.ts`；它查不出意思是否写反。用户自定义或改过的技能指令在分章写作与 Pi 中同样生效。

篇幅分两档（`server/exec/documentPlan.ts`）：

| 档位 | 判定 | 全文目标 | 每章上限 | 章数 |
| :--- | :--- | :--- | :--- | :--- |
| 普通报告 | 默认 | 6000 字 | 1000 字 | 6～8 |
| 深入分析 / 详细报告 | 提问含“深入、深度、详细、详尽、白皮书”，或写明超过 6000 字 | 28000 字 | 3000 字 | 10～12 |

提问写明的字数（含“2.8万字”写法）优先，最高 28000 字。每章上限写进模型指令，不做硬截断。分章任务的 Token 上限为 `20000 + 最大章数 × 18000 + 通读段数 × 9000`，总超时为最大章数 × 90 秒（深入档 180 秒）加通读段数 × 60 秒，仅放宽不收紧；设置了 `AGENTPOD_NATIVE_MAX_TOKENS`、`AGENTPOD_NATIVE_ARTIFACT_TIMEOUT_MS` 或设置页的文件生成超时时，以显式值为准。不满足分章条件的短材料请求仍是单次生成。

要求图文时，每章提取“图示”步骤（兼容常见的加粗、列表、引用、标题写法和分行步骤）。缺图示只触发一次修复；仍缺则保留已合格的正文继续交付，并在结束语列出缺图章节。每节输出上限按目标字数的 4 倍加 1000 token 计算，再受 8192 与剩余预算限制。以上只用假模型服务验证过。

Pi 对普通附件转 HTML 或 Markdown 精简工具，限制旧资料回传，拦截仍可见的重复读区间，缩短历史写入和编辑参数。保留原有时间和 Token 限额。

A/B 按新增输入、缓存命中、缓存写入、模型输出汇总。OpenAI 风格输入总数含缓存，Anthropic 分开上报。缺项显示 —，Pi SDK 可能把未上报的缓存记为 0。Pi 可按每百万 Token 单价估算费用，四项价格与用量齐全时在每轮结束检查本次执行上限，可能超出一轮费用。更换模型时请核对单价。

### 原文写作 DAG（通读与两道审核）

附件超过 14000 字符，并且提问要求交付讲稿、报告等文件（即命中上面的分章写作条件）时，走内置工作流“原文写作（通读·审核）”（`dag-source-writing`，`server/exec/sourceDag.ts`）。它不由旧的 DAG 执行器运行，节点只提供配置，执行仍在 `chapterWriter.ts`。在设置里停用该工作流、关闭 DAG，或本次选择不使用企业资产时，退回普通分章写作；路由策略为 Pi 时不经过它。

| 节点 | 默认模型与思考 | 做什么 |
| :--- | :--- | :--- |
| 全文通读 | 快速模型 · 关 | 整体读全文得出主线；超过 10 万字符或调用失败（多为超出上下文）时，改用要点归纳 |
| 分段提取要点 | 快速模型 · 关 | 同上文的分段通读，带上主线 |
| 建立逻辑关系 | 快速模型 · 低 | 因果、并列、递进、矛盾、例外、修正；两端对不上要点的关系丢弃 |
| 讲述主线 | 快速模型 · 低 | 推断受众、目的、中心论点和贯穿案例，给两个备选；大纲与各章按它写 |
| 规划大纲 | 快速模型 · 低 | 生成后由强推理模型（低）对照原段落审核，不通过改一次 |
| 分章撰写 | 快速模型 · 关 | 全部写完后逐章审核，再查全篇衔接；有问题的章节带着当前稿件和意见局部修改一次 |

快速模型指 Native 模型位（未配置时为轻量档）。模型档位、思考强度、是否审核和附加要求都可在设置页的工作流里修改；思考强度是否生效取决于模型（见 `server/model-capabilities.json`），开启时单次输出上限放宽 8000（高、最高档 12000）。回复为空且输出被截断时降到最低思考重试一次，本次运行里该模型之后都用低档。审核或返工连续失败 2 次即停止后续审核并写明；通读连续 3 段失败则中止任务，已读部分保留。返工结果不复审。每章写作与审核看到的原文范围一致：围绕本章各要点取段落，至多 9000 字符。审核意见的 JSON 因未转义引号失效、但首尾完整时，按条目取出。审核或返工失败、预算耗尽时保留已写好的章节照常交付，并在结束语写明。交付说明写出“本次按：受众……，主线……”，并把备选做成推荐追问。发送“换主线：要求”（或点备选）时接回历史里最近一次写作提问，同一批附件复用上次的通读、要点和关系，只重写主线、大纲和正文；复用缓存在内存里（最多 8 份），服务重启后会重新通读。

**请求顺序对照**：对照实验的“写作请求顺序”变量（`GatewaySettings.writingPromptOrder`）切换分章写作与逐章审核的请求排列，内容不变。缺省 `task_first` 把任务说明放在原文前；`shared_first` 依次为主线、目录、前章要点、本章原文、任务与格式，审核为原文、章节正文、审核要求。两侧都显式写入时，每次运行在系统提示开头加随机运行标记，避免两侧互相借用前缀缓存；日常运行不加。只对分章写作生效。

**上下文窗口**：模型设置的每个模型位可填“上下文窗口”；本地与自定义服务没填时读 `GET /models` 里的 `max_model_len`（vLLM 的字段，其他服务读不到属正常），见 `server/modelContext.ts`。知道窗口后：全文放不下时不再尝试全文通读；分段、复核原文和章节节选按窗口调小（不调大）；单次输出上限不超过窗口剩余。读不到时沿用固定分量。

通读、关系、主线、大纲、章节和审核进度都写入断点，重试从中断处继续。各步骤之间只传结构化结果，不传对话历史。命中后预算另加附件字符数 × 0.7 + 80000 + 最大章数 × 30000 Token，超时另加 900 秒 + 最大章数 × 180 秒。以上只用假模型服务验证过。

所有用户消息先进入 **Direct**，由它决定：直接回答（Complete）、交给 **Native Agent**、或升级到 **Pi Agent**。
Conversation 持续在线，Execution 以 Task 形式异步运行，结果回流到原会话。

```
用户消息 → handleUserMessage (server/exec/orchestrator.ts)
   ├─ assessRisk            写操作风险（确认≠授权）
   ├─ fastRoute             确定性规则，0 次模型调用
   │     ├─ complete → Direct 澄清或单次模型调用直接回答，结束（不创建 Task）
   │     ├─ native   → 模板确认语(0 调用) + 后台 Native Task
   │     └─ pi       → 确认语 + 后台 Pi Task（Pi 未接入时降级为 Native，并如实告知）
   └─ 未命中或增强模式命中竞争意图 → Direct 单次返回 JSON 决策、回答或确认语
```

**保存记忆 / 调整宪章的请求（issue #179）**：「请记住…」「以后按…」「把你的身份调整为…」这类请求，`fastRoute` 用 `server/cognitionIntent.ts` 的严格档规则直接判 native，Direct 提示词里也写明要交给 native。原因：Direct 没有工具面，落到它只会回一句「好的，我记住了」却什么都没保存。规则只匹配明确的持久化 / 调整意图，不拦「什么是毛利率口径」「怎么记住英语单词」这类普通问答；进了 Native 之后，`propose_soul_update` 在通用问答里常驻（它只生成待审批提案），`save_memory` 仍按措辞门控（它直接写记忆，不常驻以免小模型乱存）。规则按措辞模式匹配，不是语义理解，没覆盖的说法仍会漏。

**已配置外部世界时的一条规则（issue #122）**：`fastRoute` 在配置了至少一个外部世界、且提问里出现产线 / 班次 / 工序 / 产能 / 人手等工厂现场词时，直接判 native，不再交给 Direct 单次调用。Direct 没有工具面，这类问题它只能凭空编出 SQL 表与字段。纯概念解释（如「什么是节拍时间」）且没有具体对象时不强制；带了形如 `LINE-A` 的编号、`2030-01-02` 日期或「115 件」这类数量时，即使以解释开头也走 native。未配置世界时规则不生效。Direct 的系统提示词里同样写了这类问题要升级，但那只是辅助，路由以规则为准。

## 代码结构（`server/exec/`）

| 文件 | 职责 |
| :-- | :-- |
| `orchestrator.ts` | `handleUserMessage`：串联风险判定、路由、Direct 回复与后台 Task 创建 |
| `router.ts` | `fastRoute` 规则路由、Direct 协议解析（JSON，兼容旧交接行）、确认语模板 |
| `direct.ts` | L1 Direct：单次调用、不加载工具、轻量上下文（最近 4 轮压缩历史 + Soul/Taste 稳定头，稳定头限 600 个字符，由 `buildDirectHeader` 按行、按手写/内置优先取，不在句子中间切开） |
| `runner.ts` | `AgentRunner` 统一抽象接口、执行事件与预算结构定义 |
| `runners.ts` | `NativeRunner`（复用现有 `runHarnessSession`）实现与向 Pi 升级衔接 |
| `piRunner.ts` | `PiRunner`：接入 `@earendil-works/pi-coding-agent` 实现 L3 自主执行 |
| `confine.ts` | Pi 工具路径约束，阻断落在任务工作目录之外的文件读写与符号链接逃逸 |
| `dockerSandbox.ts` | `DockerSandbox`：`AGENTPOD_PI_SANDBOX=docker` 时在一次性无网络容器内运行 bash/Python |
| `workspaceArtifacts.ts` | 收集 Pi 工作目录产出并登记为受限下载产物 |
| `tasks.ts` | `TaskManager`：Task/Run ID、并发与排队、预算、取消/重试/审批、幂等、审计、持久化与重启恢复、SSE 回放 |
| `conversations.ts` | Conversation 状态（`receiving/responding/waiting/continuing`），与 Execution 状态独立 |
| `guard.ts` | 写操作风险判定与 Action 校验（企业权限/审批系统的接入点） |
| `routelog.ts` | 路由日志与统计（`/api/routing/stats`） |
| `abort.ts` | 协作式中止（取消/超时/预算/升级），harness 与 DAG 在每轮/每节点/每次工具调用前检查 |

## 状态模型

- Conversation：`receiving → responding → waiting（有后台任务）/ continuing`。
- Execution：`not_required / queued / running / awaiting_approval / completed / failed / cancelled`。
- 两者独立：Direct 回复后会话即回到可输入状态，任务仍可在后台运行；用户可继续提问、取消或重试。

## API

| 接口 | 说明 |
| :-- | :-- |
| `POST /api/ab/plan` | 独立生成推荐契约，不接收参评结果，取消不影响两侧。 |
| `POST /api/ab/judge` | 按确认快照评审，兼容旧固定量表。[设计](AB_EVALUATION.md) |
| `POST /api/chat/stream` | `enterpriseAssets: "none"` 在路由前隔离历史、文档和工作簿，并在 Native 排除技能、DAG、记忆与世界工具。新增可选字段 `conversationId`、`messageId`（幂等）、`detach`、`supersedes`（追问合并重做要取代的任务 ID，只认本会话的任务）。`detach:true`：Direct 确认后结束 SSE，任务后台继续；缺省：SSE 保持到任务结束（A/B 对比沿用） |
| `GET /api/tasks[?conversationId=&active=1]` / `GET /api/tasks/:id` | 任务列表/详情（含 Run、审计、预算、输出部件） |
| `GET /api/tasks/:id/stream?after=<seq>` | 订阅任务事件；先回放再实时；断线用最后的 `id` 重连 |
| `POST /api/tasks/:id/cancel` · `/retry` · `/approval {approved}` | 取消 / 重试 / 审批 |
| `GET /api/conversations/:id` | 会话状态与进行中的任务 |
| `GET /api/routing/stats` · `/api/routing/log` | 路由统计与明细 |

环境变量：`AGENTPOD_DIRECT_FIRST=0` 回退到原单体 harness；`AGENTPOD_NATIVE_MAX_TOKENS` / `AGENTPOD_NATIVE_TIMEOUT_MS` / `AGENTPOD_PI_MAX_TOKENS` / `AGENTPOD_PI_TIMEOUT_MS` 调整预算。

**总超时与“无响应”超时是两层**：

- 任务总超时（Native 默认 180 秒）只兜底“整件事跑太久”。路由确定为“生成文档 / 页面产物”后，这一类任务的总超时放宽到 `AGENTPOD_NATIVE_ARTIFACT_TIMEOUT_MS`（默认 8 分钟）——长输出慢但健康；其他任务不放宽。
- 模型调用层（兼容 OpenAI 协议的服务商）改为**流式请求 + 无响应看门狗**（`server/modelStream.ts`）：请求发出后等第一个数据块不超过 `AGENTPOD_MODEL_FIRST_BYTE_MS`，之后两个数据块之间不超过 `AGENTPOD_MODEL_IDLE_MS`，超过就以固定文案（`模型服务连续 N 秒没有返回新内容，已中止`，不含地址）中止并按 504 上抛，**不占满并发槽位等总超时**。服务端忽略 `stream`（直接回 JSON）、或不认 `stream_options`（400 / 422，自动关掉流式重试一次）都照常工作；`AGENTPOD_MODEL_STREAM=0` 整体回到一次性请求。Gemini 这一路未改。
- 流在没有结束标记时就断了，整次结果丢弃，不把半截内容当完整结果；工具参数不是合法 JSON（多为输出被长度上限截断）时，调用带 `argsError`，生成文件类工具会报错让模型重试，不再拿空参数产出空白文件。

- **总超时失败要能分清是“卡死”还是“太慢”**：模型调用边读边记进度（数据块数、正文 / 思考 / 工具参数字数、首个与最近一个数据块的到达时间）。主循环的模型调用被任务总超时中止时，失败原因在“执行超时（>N s）”后面追加一句固定句式，例如“最后一次模型调用已等待 480 秒，共收到 1320 个数据块（正文 0 字、思考 9800 字、工具参数 0 字），首个数据块在发出请求 10 秒后到达，最近一个在 3 秒前到达”，或“始终没有收到任何数据”；同时在步骤记录里补一条同样说明的 `step_done`。只含秒数和字数，不含地址、端口、服务商的原始报错。用户点“停止”不追加。目前只覆盖主循环的那一次模型调用，会议纪要、路由等其他调用点没有接。

路由明细保留在 `.agentpod_routes.json`，默认保留 30 天，最多 5,000 条，`GET /api/routing/log?traceId=...` 可按编号查询。每条包含决策目标、规则或模型来源、命中原因、计划档位、实际执行顺序、状态、首输出和总耗时。任务未获批准时实际执行顺序可能为空。后台任务终态由任务 ID 回填，重启时根据恢复后的任务状态核对未结束记录。现有 `modelCalls` 表示路由阶段计数。结构化的模型阶段日志可按追踪编号查看实际请求和响应。

路由规则使用稳定 ID 与版本，修改路由语义时同步更新版本。报表显示规则和实际路径的样本数，失败率、超时率以已结束样本为分母。缺失历史计时的样本不计入分位数。排队只计正式入队后的等待，执行计后台运行区间，模型、工具和外部来源累计耗时可能重叠。模型回合包含 Pi 已观察到的 SDK 回合；网关请求计通过 AgentPod 网关发出的尝试，包括原地重试，Pi SDK 内部的 HTTP 重试不在该计数范围内。

`GET /api/routing/report` 支持 `from`、`to`（UTC 日期，含边界）、`ruleVersion`、`ruleId`、`executionPath`、`errorCode`、`outcome`，明细使用 `offset` 每页 50 条。聚合与导出应用同一组筛选，`GET /api/routing/export` 导出筛选范围内全部记录。脱敏导出只保留白名单字段，精确时间降为日期，省略内部标识、自由文本、技能名称、模型名、原始输入及来源回包。显式重试和取消来自任务动作，A/B 采用通过 `POST /api/routing/feedback` 按所选侧的追踪编号幂等标记。

固定样本回放可运行 `npx --no-install tsx --test tests/route-report.test.ts`。同一组样本重复两轮，覆盖普通问答、SVG、模拟外部世界读取、Pi 降级及模型超时。回放断言路由和交付结果，耗时仅用于观察。实际部署的误路由质量评审需使用经授权的对照样本。

同一个 `X-Trace-ID` 串起聊天 HTTP、后台任务、模型及产物阶段。兼容 OpenAI 的模型请求记录首块与响应等待，超时区分等待首块和块间空闲。SVG 记录工具参数、白名单校验或内联、产物登记。日志包含阶段、结果、错误分类、毫秒耗时和关联标识；产物下载通过产物 ID 与生成追踪编号关联。新增阶段日志省略原始输入、SVG 源码和网关报错正文。

## 终止与并行（前端 + 服务端）

- **前台流式按会话隔离**：某会话在等待 Direct 回复时，其它会话仍可发送；Direct 确认后（`detach:true`）输入框立即可用，后台任务不占用输入。
- **发送 / 终止 / 排队规则**（输入框右侧同一个按钮）：
  - 前台回复或后台任务**执行中**且输入框为空：按钮是纯图标的**方块**，点击终止；**终止后的任务不可重启**，消息里没有终止入口，也没有已终止任务的「重试」（执行**失败**的任务仍可重试；审批用的「批准执行 / 拒绝」保留）。
  - 执行中**输入了文字**：按钮是「发送」，点击（或回车）**默认先排队**——输入框上方出现一个 1–2 行的消息胶囊；点击胶囊**合并到当前任务重新处理**（见下一节“追问合并重做”），胶囊右侧 × 可移出队列；会话空闲时（如已暂停的胶囊）点击就是直接发送。
  - 会话空闲（前台回复和后台任务都结束）时，队列按序**自动发出**；点「终止」时**已在队列里的消息**被标记为「已暂停」，不会自动发送（只能点胶囊发送或移出队列），终止**之后**新排的消息照常自动发送。
  - **A/B 对比期间不能发送，但可以终止**：同一位置的方块按钮同时停掉两侧、它们的后台任务和评测方案规划（串行时还没开始的一侧不再运行）。被终止的实验结果不完整，不做评审、被终止的一侧不能「采用并继续」，只能「基于此再来一次」。
  - “执行中”包括后台任务（它不占用前台流），依据是消息上 `isStreaming && taskState ∈ {queued, running}`；页面刷新后 `isStreaming` 会被清掉，所以持久化下来的 running 状态本身不会让终止按钮卡住；真正仍在跑的任务由下面的“页面加载恢复订阅”接回来。
- **追问合并重做**（任务进行中点击排队胶囊）：
  - 前端先取消进行中的任务（取消失败则保留胶囊，不发送），旧回复标为已停止；发给服务端的提问是“原问题 + 补充要求”（`src/shared/followUpMerge.ts`，再次追问会累积），路由和预算按合并后的提问重新判定。请求带 `supersedes`（旧任务 ID）。
  - 服务端复用两层产出（`server/exec/reuse.ts`）：①旧任务的正文结尾、文本类文件摘录（二进制文件只有文件名）、引用来源、已执行的写操作，拼进交接摘要；②分章写作且附件完全相同时，沿用通读要点与关系，按追问重新规划大纲，大纲里标记可沿用的章节原文照搬，交付说明里注明是哪几章。
  - 限制：搜索、SQL、外部世界的查询结果没有单独保存，会重新查询；通读要点按原问题提取，追问换了关注点时可能漏内容；DAG 工作流路径不读交接摘要；取消不会撤销已执行的写操作，只能告知新任务不要重复。
  - 点“追问建议”等程序化发送不经排队，仍是独立的新一轮。
- **终止的实现**：前台流通过 `AbortController` 断开 SSE；服务端 `clientSignal` 会中止进行中的 Direct 模型请求（`invokeGatewayModel({ signal })`），且在 Direct 判定期间被终止时**不会创建后台任务**。已创建的任务（含 A/B 对比的非 detach 任务）以及会话里所有进行中的后台任务，由前端调用 `POST /api/tasks/:id/cancel` 显式取消；客户端单纯断开不会取消已创建的任务。
- **A/B 对比断流恢复**：某一侧的 `/api/chat/stream` 连接中断（或任务未结束就被正常关闭）时，若该侧已建任务，前端按 `src/shared/compareRecovery.ts` 订阅 `GET /api/tasks/:id/stream`：先把消息退回到任务开始前，从头回放任务事件，再次断线按序号续传；任务记录不存在或服务联系不上时给出固定提示。服务端内存里每个任务的事件有上限，早期事件被裁掉时正文改用任务记录的归并输出，过程轨迹可能缺少开头部分。建任务之前就断线的一侧仍按失败处理；页面刷新后进行中的对照实验不会续传。
- **A/B 单侧重试**：失败（非终止）的一侧在实验卡内有「重试组合 A/B」。有后台任务时走 `POST /api/tasks/:id/retry`（长文档从服务端断点继续）；任务其实仍在跑或已完成时只重新订阅；没有任务或服务端已无记录时按原配置重新发起这一侧。重试后旧评审移入历史，实测对比注明该侧重试过。
- **对照作用域随任务保存**：任务输入里记录所属对照轮次，排队、重试和服务重启后执行时据此恢复写入拦截（`server/sharedResults.ts` 的 `runInSharedScope`）。
- 工作桌面的悬浮对话框里，失败的后台任务同样提供「重试」。
- **“进行中”动态耗时**：执行轨迹里运行中的条目显示蓝色「进行中 · 12.3s」，每 200ms 刷新（只重渲染该小组件）。

## 执行预算

Native 默认：最大步数取 `settings.maxSteps`(≤8)、Token 80k、超时 3 分钟；Pi：50 步、500k Token、30 分钟。
超时/Token 超限经 `AbortSignal` 协作式中止并标记 `failed`；取消立即进入 `cancelled`，迟到事件被丢弃。

## Native → Pi 升级

Native 观察 harness 事件，出现「步数预算耗尽仍需强模型兜底」且 Pi 可用时，中止当前 Run，携带交接摘要开启新的 Pi Run
（同一 Task、新 Run ID，审计记录 `upgrade`）。最多升级一次。

**例外：用过业务数据工具就不升级。** 本次运行只要调用过 `run_sql`、`world_*` 或 `record_gap`，步数耗尽时不交给 Pi，
而是让 harness 的强模型带着完整工具面在补步额度（+3 步）里收口。原因是 Pi 按设计只有文件类工具、没有业务系统工具，
交过去会得到"目录为空""没有接入配置"这类答非所问的结果（issue #79）。这是 `runners.ts` 里按工具调用事件做的确定性判断。

## Pi Agent 接入（第二阶段，`server/exec/piRunner.ts`）

接入官方 Pi SDK [`@earendil-works/pi-coding-agent`](https://pi.dev/docs/latest/sdk)（可选依赖，需 Node ≥ 22.19）。`PiRunner` 实现 `AgentRunner`，其余模块无需改动。

- **复用 Pi 的 Agent Loop**：`createAgentSession()` + `session.prompt()`，订阅 `message_update / tool_execution_* / message_end` 映射为 AgentPod 的 `text_delta / step / step_done`，与 Direct、Native 共用同一套渲染与 Token 计量。
- **模型**：Pi 任务优先使用独立的 `settings.agent`（在「设置 → 模型 → 模型选择与调度」配置），未指定时默认跟随 `settings.escalation` 档。Gemini → Pi 内置 `google` provider；Groq/NVIDIA/本地/自定义 → 注入 OpenAI 兼容 provider（`models.json` 写入每任务独立的临时目录，凭据只用 `setRuntimeApiKey` 放内存）。
- **最小权限**：每任务独立临时工作目录；`DefaultResourceLoader` 关闭 extension/skill/prompt/theme/上下文文件发现；内存会话不写 session 文件；不暴露 AgentPod 业务工具与密钥。
- **路径约束**（`confine.ts`）：通过 Pi 的 `tool_call` 钩子，在执行前阻断 `read/write/edit/ls/find/grep` 中解析后落在工作目录之外的路径（`..`、绝对路径、`~`、符号链接逃逸）。
- **Docker 沙箱**（`dockerSandbox.ts`，`AGENTPOD_PI_SANDBOX=docker` 启用）：bash/Python 经 `docker exec` 在一次性容器内执行；`--network none`（默认，`AGENTPOD_PI_SANDBOX_NETWORK=bridge` 可放开）、`--cap-drop ALL`、`no-new-privileges`、内存/CPU/pids 限制、宿主 uid 运行、仅挂载任务工作目录；任务结束 `docker rm -f` 并清理目录。沙箱提供 bash 时自动启用 bash 工具；无沙箱时默认**不开 bash**（`AGENTPOD_PI_ENABLE_BASH=1` 会在宿主执行，不安全）。镜像默认 `python:3.12-slim`（`AGENTPOD_PI_SANDBOX_IMAGE`）。
- **输入挂载**（`piInputs.ts`）：启动时把会话内的上传文档（提取文本 + PDF 原件）、Excel 启用工作表（CSV + `_workbook_schema.md`）和历史讨论记录（`_conversation_history.md`）安全写入工作目录 `inputs/`（路径穿越清洗、单文件/单表设上限），并在 prompt 附带索引与近期讨论摘要；产物回收自动跳过 `inputs/`。
- **产物回收**（`workspaceArtifacts.ts`）：任务结束前把工作目录里的产出文件登记为 Artifact（`format: 'file'`，仅下载；最多 20 个、单个 ≤5MB、合计 ≤20MB；不跟随符号链接，跳过隐藏目录/node_modules/inputs）。html/svg 按 `text/plain`、未知类型按 octet-stream 提供，不会在本站源下执行。
- **预算与中断**：`ctx.signal` → `session.abort()`；Pi 工具步数超过 `budget.maxSteps` 即中止并标记 `failed`；Token 由 TaskManager 统一计量。设置页「模型 → Agent」可配置 `settings.pi`（`maxSteps / maxTokens / timeoutMinutes / maxRetries / compactionEnabled / systemPrompt`；思考深度统一在「模型选择与调度」随 Agent 模型配置），服务端会做安全范围裁剪；`GET /api/gateway/providers` 同时返回只读的 `piStatus`（SDK 可用性、沙箱模式、宿主机 bash 开关与 Docker 镜像/网络）。
- **会话模式（路由策略）与对照实验**：`settings.routingStrategy`（在「设置 → 路由与执行 → 路由」配置，与路由报表同页）预置 3 种模式：`auto`（三阶段自动，默认）、`direct_plus`（Direct 输出确认语后按情况转 Native / Pi）、`pi`（直接交由 Pi 处理全部问题）；加载边界 `normalizeRoutingStrategy` 自动兼容历史旧值（`direct_then_pi`→`direct_plus`、`pi_only`→`pi`、`direct_only`→`auto`）。在 `auto` 与 `direct_plus` 下，Direct 仅允许回答问候、简短普通问答、名词解释、短语翻译、短文摘要等极简短请求；涉及「详细/分析/方案」等稍复杂问题或输入超过 1000 字（`DIRECT_MAX_PROMPT_CHARS`）时，除必要澄清外带结构化交接摘要（`buildHandoffSummary`，写入 `ChatInput.handoff`，同时供 Native / Pi 与重试使用）升级；确认语在任务完成后会从回复正文清理，但保留在 `direct_route` 轨迹中。对照实验新增 `routing` 变量，允许同时调整两侧模型（不刚性锁死，仅非阻塞提示并标记不可单变量归因），实测表展示实际路径、首字延迟、总耗时、Token、工具步数与产出文件数。
- **多轮上下文滚动摘要**（`contextCompaction.ts`）：前端发送 `summarizedCount` 之后的未压缩消息与旧摘要 `rollingSummary`；仅当窗口外溢出消息 ≥ 4 条且估算 ≥ 1500 Token 时触发一次轻量模型增量压缩（固定五段 ≤ 600 字，失败兜底沿用旧摘要，隔离模式跳过），经 `context_summary` 事件回存会话，并统一透传给 Direct、Native 与 Pi（写入 `inputs/_conversation_history.md` 顶部并附在 prompt 摘要段）。
- **降级**：SDK 未安装或 `AGENTPOD_PI_ENABLED=0` 时 `isAvailable()=false`，路由到 Pi 的请求自动降级为 Native 并告知。
- **Sandbox 接入点**：`SandboxProvider` 接口（默认 `TempDirSandbox`，无隔离；可选 `DockerSandbox`）。接入 Compute Fabric / OpenSandbox 时实现该接口（提供 `cwd` + `bashOperations`）即可。

## 模型网关相关约定（与执行架构配套）

- 新增大陆服务商（OpenAI 兼容）：智谱 GLM Coding Plan（`https://open.bigmodel.cn/api/coding/paas/v4`，`ZHIPU_API_KEY` 为套餐专用 Key）、DeepSeek（`https://api.deepseek.com`，`DEEPSEEK_API_KEY`）、MiniMax 大陆版（`https://api.minimaxi.com/v1`，`MINIMAX_API_KEY`）。预置模型名仅为建议，请对照各家控制台核对；这三家均未用真实密钥验证。
- 本地模型按档位取地址：设置中显式填写 > `LOCAL_LLM_LIGHTWEIGHT_BASE_URL` / `LOCAL_LLM_ESCALATION_BASE_URL` > `LOCAL_LLM_BASE_URL` > 内置分档默认（轻量 8201 / 重推理 8200）> `http://localhost:11434/v1`（仅未指定档位时）。Pi 任务（升级档）同样走该解析。
- 发给 OpenAI 兼容端点的工具 schema 会经 `normalizeSchemaForOpenAi()` 把 `type` 转小写；本地 provider 仅在设置 `LOCAL_LLM_API_KEY` 时发送 `Authorization`。
- `GEMINI_API_KEY`、`CUSTOM_LLM_API_KEY` 只读服务端环境变量，不在设置界面提供入口。

## 已知限制（如实说明）

- 网关 `invokeGatewayModel` 对兼容 OpenAI 协议的服务商在传输层是流式读取，但仍累积成完整回复才返回上层：Direct 的 `text_delta` 在拿到完整回复后分块推送，首字延迟尚未真正降低；
  规则路由省掉了路由模型调用，但要实现真流式需要改造网关。
- 写操作识别是关键词规则，可被改写绕过；已对「停机／停止」作名词、「关闭/取消订单数」这类只读统计口径做窄例外，其余同类写法仍可能误判；Direct 模型判 native 时同样只按提示词关键词判风险。生产环境应接入组织的权限/审批服务（`guard.ts`）。
- 审批目前是单用户语义（无身份/RBAC）；审计只记录 `user/system/direct/native/pi`。
- **Pi 不是安全边界**：Pi 工具以宿主进程的系统权限运行。文件类工具靠 `confine.ts` 约束路径，bash 靠 Docker 沙箱；仍存在的风险：约束是路径级检查（理论上存在 TOCTOU 窗口），文件类工具本身仍在宿主进程内执行；挂载目录内容由模型控制。生产建议整个服务再跑在容器/VM 内。
- **DockerSandbox 未在真实 Docker 守护进程上运行过**：开发环境没有 Docker daemon，仅用假 `docker` 脚本验证了命令构造、生命周期、超时与中止；首次启用前请在有 Docker 的环境里手动验证（镜像拉取、挂载权限、`--user` 与镜像内 `/tmp` 可写性）。
- Pi 路径已用真实 SDK + 假 OpenAI 兼容 SSE 服务验证（工具调用、预算、失败上报、越界拒绝、产物回收）；**未用真实 Gemini/外部模型验证**，Gemini 默认模型 ID 是否在 Pi 内置目录中未确认，找不到会如实报错。
- 产物存于进程内存（有数量上限，重启即失效），与既有 Artifact 机制一致。
- Native 现有工具均为只读/生成类，尚无真实写类业务工具；审批门是为后续写类工具预置的。
- World Protocol 只读业务查询（`server/world/`、`world_*` 工具与制造工作桌面 G-UI）及本地会议转写纪要流水线（`server/meeting/`）已落地；日程/会议外部系统连接器、真实 Python/Dev Sandbox（可参考 OpenSandbox）及 World Phase 2 写类执行通道为后续工作；当前 Native 复用既有 SQL/搜索/文档/产物/DAG/World/认知工具。
- 任务事件内存中保留最近约 400 条（落盘同），超过后断线重连只能回放保留部分；Native 失败重试会在原消息后追加内容。
- **订阅中断后的页面恢复**（`src/shared/taskRecovery.ts`）：任务订阅流因断网、服务重启或连接假死中断时，前端不把原始网络错误写进消息，而是先给出“连接中断，正在重新连接…”，再按 1、2、4、8、15、30 秒的间隔查询 `GET /api/tasks/:id`（累计约 60 秒）。联系上后：任务仍在跑或已在断线期间结束，都**从已收到的最后序号续传**，服务端回放错过的事件（含最终产物与完成帧）；服务端明确没有这条任务则标为失败；用尽重试仍联系不上，给出固定提示“连接中断，任务可能仍在后台执行，请稍后刷新页面查看结果”。同一条消息最多自动重新订阅 5 次。**心跳**：任务订阅流每 15 秒写一行注释帧（`: ping`），客户端连续 45 秒没有收到任何字节（含连接建立阶段）就判定连接已死、主动断开再走上述流程。聊天流（`/api/chat/stream`）中断而任务已建立时走同一条恢复路径；聊天流本身没有心跳，Direct 阶段之前的假死不在覆盖范围内。
- **回放必须完整**：`TaskManager.follow` 对历史事件只转发、不逐条判断结束，回放完才统一判断一次；否则对已结束的任务从头回放会在第一条状态事件处提前收尾，断线期间的产出全部丢失（#225 的另一半原因）。
- **页面加载时恢复订阅**：对消息上状态仍是 queued / running 的任务重新订阅任务流，状态与结果继续回流、终止按钮恢复可用。消息上记录了已收到的最后事件序号 `taskSeq`（与内容在同一次更新里落盘），按它续传，避免把已保存的内容再追加一遍；服务端已没有该任务（如服务重启后记录丢失）时，标记为失败并说明原因，不会一直停在“执行中”。旧版本保存的、没有 `taskSeq` 的消息只校正状态、只接收之后的新事件。排队中的待发消息只在内存里，刷新页面会丢。
- Generative UI：`AgentOutputPart`（text/data/ui/action/task）已在 `TaskRecord.outputs` 中统一收集，现有 A2UI 渲染器仍按原事件渲染；Direct 暂未直接产出 UI Schema。

## 长文档交付与重试（路由规则 v3）

Direct 仍保留开发、构建测试等强 Pi 信号。其余请求由 `server/exec/documentPlan.ts` 识别肯定的文件交付要求。Direct 和 Native 的直达、兜底以及 Pi 共用该判断。明确的 HTML、Markdown、Word、演示文稿交付优先于附件、历史总结、普通技能触发词和 DAG 名称。仅当工作流为 custom_skill 时执行匹配的 DAG。不同工作流之间不继承不匹配的技能。概念问答、否定指令和来源格式要分别测试。

设置 → 模型 → 模型选择与调度 → 高级调度与熔断参数 → 高级超时设置。浏览器按秒保存，随新请求发送。已有部署环境变量（毫秒）优先，页面空值和非法值使用 `src/shared/executionLimits.ts` 中的默认值。修改设置不改变已排队任务的配置。

| 环节 | 默认秒数 | 页面允许秒数 |
| --- | ---: | ---: |
| Native 内部路由 | 8 | 1–30 |
| Native 普通任务 | 180 | 1–1800 |
| Native 文件生成 | 480 | 1–3600 |
| Pi 任务（独立 Pi 配置，分钟） | 1800 | 60–7200 |
| OpenAI 兼容网关首块等待 | 120 | 1–600 |
| OpenAI 兼容网关块间空闲 | 60 | 1–600 |

内部路由计入总时间。子请求超时采用确定性回退，父任务取消仍向上传播。文件生成时限只延长普通时限，起点仍为运行开始。网关首块与空闲设置适用于 Direct 和 Native 的兼容通道，Pi SDK 自行处理模型连接。

解析文本合计超过 14000 字符的文件任务按模型上报的累计用量切换阶段。准备阶段按区间提取标题、关键句、首尾与行号。有标题的 Native 文档保留章节大纲与正文选段。Pi 通过隔离目录内的 inputs/ 挂载清单 按需查阅，输入目录不回收为产物。每次发往模型的历史检索结果正文合计最多 6000 字符。达到 55% 后 Native 只允许生成文件，Pi 仅放行 write 和 edit。达到 90% 后提示收尾并压缩资料。阈值在回合边界生效，单次调用仍可能跨越预算。模型回合展示输入、输出及本次累计用量，Pi 另展示缓存读写。

长文档交付任务的私有输入保存解析文本、最近 3000 字符进展和最后一份可用草稿。Pi 保存根目录下不超过 512000 字节的 HTML、Markdown、TXT 或 SVG 普通文件，Native 保存工具提交的文本内容（最多 512000 字符）。状态文件使用任务框架原有的延迟原子写入。成功后移除断点，失败、取消或重启中断后由用户点击重试。新尝试重置预算计量起点，保留历史总用量。Pi 将草稿放入 .inputs/draft.txt，Native 提供尾部 6000 字符供重新生成。不会恢复未返回的模型流、原始二进制附件、完整沙箱或工具进程。断点包含文档原文，应保护任务状态文件。

回归见 `tests/long-delivery.test.ts` 和 `tests/chat-stream-reducer.test.ts`。使用合成讨论和本地脚本模型，不衡量真实模型的写作质量。

### 设备监控清单的会话预算

已配置世界且允许企业资产时，普通会话中明确要求设备桌面或看板清单、没有附件或工作簿、至少四步且未命中已有优先规则的请求，在 Native 内跳过二次模型路由。依次提供来源清单、能力描述、读取及表格工具。读取返回非空对象列表或非空查询对象后才允许提交表格。仍需核实结果字段与实际数据，组件须经用户选择加入草稿。显式文件交付保留原路径。

任务累计预算与单次模型上下文分别核对。工具声明也会占用每轮输入。排查时记录阶段、调用次数、每次输入和输出计数、累计量及是否产生组件，勿从累计数反推单次输入。此路径不提高任务上限。

### C2 桌面专属会话只读列表

现有聊天请求的 contextConfig.desktopWorldIds 仅供当轮选择，不能授予权限。专属会话的简单设备表在幂等检查后、历史压缩前执行，回退 harness 共用同一处理函数。直接发送 route、实际发生的 tool_call / tool_result、可选 a2ui_surface、text_delta 和 done。不排后台任务，不调用模型，不占模型额度。无绑定时不自动选择其他来源。只读工具继续走注册表和策略检查。带附件或复杂分析交给常规路由。
