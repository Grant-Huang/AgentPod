# AgentPod · 多模态智能体工作台 (SheetFlow A2UI)

[宪章每日审查 Prompt](docs/charter/DAILY_REVIEW_PROMPT.md) · [门禁与样本双向索引](docs/charter/proposals/reading-audit-20261229-a1.md)　首次和周日全量，其余按上次成功基线增量审查。自动维护通过 PR 送审。

**[跨会话统一 Prompt](docs/SESSION_CONTRIBUTE_PROMPT.md)**　一次回顾，同时提取宪章候选、评测样本，并用同一批次建立追溯矩阵。

**[产品宪章与评审](docs/charter/README.md)**（草案）　先核对[产品原则](docs/charter/PRODUCT.md)，再审[领域宪章](docs/charter/DOMAINS.md)，用[正反例门禁](docs/charter/GATES.md)验证行为。

**[评测数据集](datasets/discussion-v1/README.md)**　首批 12 类、70 条候选案例，用于复查产品行为和补充回归样本。查看[体系设计](docs/EVALUATION_DATASETS.md) · [样本清单](datasets/discussion-v1/batches/agentpod-reading-01/manifest.json) · [仅补充评测数据的 Prompt](datasets/discussion-v1/CONTRIBUTE_PROMPT.md)。

**文档核验**　多份材料会区分版号与明确替代关系。同一附件再次核验相同表述时可以复用有原文定位的判断。要求“重新核验”或运行 A/B 可跳过语义历史。离线质量评测见[使用说明](datasets/semantic/README.md)。

[用户分级与工作桌面规划](docs/USER_TIERS.md) · 用户能力对比、桌面数量限制建议、首页与设计桌面的区别

Native 根据网站文档和附件作答、写作时，会在交付前检索本轮已取得的原文，核对关键陈述、数字、关系和出处。出现矛盾时会补查一次，能够定位证据时用原文修订。请留意回答末尾的“核对说明”。阅读进度和事实核验分别记录。

长文审阅会记录说话人、预期、条件、范围和澄清位置。Native 交付前按风险批量对照原文，区分分析推论与原文陈述。精读 HTML 在涉及观点变化时可展示前后原文。自动审核可能遗漏或误判，涉及重要决策时请回查原文。

分析长对话时，系统会对照澄清前后的原文检查叙述顺序。长文 HTML 还会检查标题、首尾预告与实际章节数，以及结论和正文中明确列出的分类。材料中的提及顺序不能证明业务事件发生的先后。

普通会话粘贴公开 HTTPS 文档入口（例如 https://orca.dev/docs ），可直接提问、追问或要求制作教程和 PPT。支持 docs 后紧接“公开文档”“为什么”等常见表达，遇到歧义请用空格分隔网址和问题。读取失败会提示原因，首次普通读取未取得正文时不沿用该入口。Native 和 Pi 共用网站文档来源。发送“刷新文档”重新取材，“清除文档源”停止沿用。开启附件落盘后，已取得的完整解析正文和会话目录（`<id>.site.json`）可在服务重启后恢复。可发送「通读全文」「查看阅读进度」「继续阅读」。覆盖率仅针对本次发现的目录快照。写作按章节主题回查原文并保留来源。进度查询与续读都会按快照复核批数和引文。覆盖率表示分批处理进度，摘要和结论仍需对照原文。

普通会话支持 YouTube 视频链接。带时间戳的字幕全文作为文档输入，可用于问答、复杂分析和分章写作。Native 按任务执行阅读和写作，工具循环与 Pi 在用户消息中引用全文，仍受模型上下文窗口限制。Native 和 Pi 优先读取人工字幕，再尝试自动字幕。读取失败时，用 Tavily 搜索替代资料（需配置 TAVILY_API_KEY），未取得可核实资料时提示上传文字稿。
日常 Native 任务按路由分档采用弹性预算，L 档以 80,000 Token 为目标，最多 160,000。A/B 默认两侧分别以 80,000 为目标、240,000 为安全上限。日常和对照设置均可选择弹性或严格模式，部署方显式上限优先。工具结果按需精简，剩余额度不足时优先总结。详见 [执行架构](docs/DIRECT_FIRST_ARCHITECTURE.md#native-普通问答上下文)。
普通会话的追问建议根据本轮问答和最近对话生成，生成失败时隐藏。通用推荐仅在新会话欢迎页展示。

[AgentNexus 原始讨论与四组讲稿评测](docs/CHAT_DEPLOYMENT_TESTS.md#agentnexus)。Native 使用 JSON 大纲和 Markdown 正文，Pi 自主选择取材与写入顺序。两者都能看到已用和剩余时间、Token。

[普通会话集成测试要求与部署 Agent 操作步骤](docs/CHAT_DEPLOYMENT_TESTS.md) · [97 例机器预期](datasets/chat/cases.json) · [测试附件](datasets/chat/files/) · [路由与交付需求题库](datasets/routing/cases.json)

没有通读要点时（没带资料，或关闭了 DAG 的短附件），大纲截断可使用本地分章计划；已通读资料的，大纲不可用时重试一次，仍失败则停止并保留通读结果。Pi 支持长附件标题索引、讲稿分段追加和交付检查，A/B 评测按轮显示累计 Token。

Direct 支持缺项澄清、固定任务、工作流与自主探索分流。direct_plus 对部分复合请求额外判断。详见[路由决策与 A/B 回放](docs/DIRECT_FIRST_ARCHITECTURE.md)。

A/B 评测可分别比较新增输入、缓存命中、缓存写入和模型输出。按篇要求字数（如“4 个讲座，每个 5000 字”）且强推理模型读得下全文时，由它看着全文一次写完一篇；其他长附件生成讲稿时，Native 先分段通读提取要点、再列大纲分章写作，交付前复查引文与数量（通读会增加模型调用次数和耗时），Pi 会缩短历史工具参数。Agent 设置中可填写 Pi 四类单价与单次费用上限。

模型设置中的「高级调度与熔断参数」可配置任务和网关超时，按秒保存到当前浏览器。已有环境变量优先。详见[执行架构与长文档断点](docs/DIRECT_FIRST_ARCHITECTURE.md)。

> **Direct-first 三级执行 · 双层模型网关 · 多表 Excel→SQLite 沙盒 · A2UI 声明式图表 · 多格式文档精读 · A/B 模型对比 · 可执行 DAG 状态机 · 防重治理**

AgentPod（项目模板标识 `SheetFlow A2UI`）是一个面向个人与制造运营/专业知识工作者的全栈智能体工作桌面。系统围绕**“轻量小模型承担 80% 常规调度与执行，强推理大模型承担关键核验、熔断兜底与统稿收口”**与**“确定性业务底座 + 生成式工作桌面（G-UI）”**的架构理念构建，集成了制造运营工作桌面、World Protocol 外部系统接入、数据问答、多格式文档精读、Tavily 实时联网搜索、可下载文件工坊、A/B 模型盲测对比以及可持久化编辑的 Skills / Tools / DAG 工作流引擎。

> **AI / 新接手开发者第一时间必读（Onboarding Reading Order）**：如果由另一个 AI 代理或工程师接手阅读与继续开发本仓库，请按以下顺序快速建立全局认知，避免踩进安全边界或旧假设的坑：
> 1. **工程协作约定与完成定义（DoD）**：[`AGENTS.md`](AGENTS.md) —— Node 22 原生 TS 兼容约束、架构红线、文档/代码同步规范与提交前必跑检查。
> 2. **全局入口与目录**（本文档 `README.md`）：先看下方的「核心特性」「项目目录」「快速开始与校验命令」。
> 3. **设计宪章（总纲）**：[`docs/DESIGN_CHARTER.md`](docs/DESIGN_CHARTER.md) —— 一页写清已落实的设计原则与理由，其余设计文档都是它的展开。
> 4. **工作桌面（G-UI）原则、模式与反模式**（**强烈建议优先必读**）：[`docs/DESKTOP_ARCHITECTURE_PRINCIPLES.md`](docs/DESKTOP_ARCHITECTURE_PRINCIPLES.md) —— 明确设计态 vs 运行态隔离、为何不依赖纯 AI 围栏、员工自建桌面安全边界、三端 Token 与用户态业务子集约束。
> 5. **运行架构与安全底线**：[`docs/DIRECT_FIRST_ARCHITECTURE.md`](docs/DIRECT_FIRST_ARCHITECTURE.md)（Direct/Native/Pi 三级执行与审批状态）与 [`docs/AUTH.md`](docs/AUTH.md)（单用户认证与非回环地址拒绝启动规则）。
> 6. **制造桌面与 World 外部系统协议**：[`docs/OPERATIONS_DESKTOP_SPEC.md`](docs/OPERATIONS_DESKTOP_SPEC.md) · [`docs/OPERATIONS_DESKTOP_DESIGN.md`](docs/OPERATIONS_DESKTOP_DESIGN.md) · [`docs/WORLD_PROTOCOL.md`](docs/WORLD_PROTOCOL.md) · [`docs/WORLD_CARD_V1_2.md`](docs/WORLD_CARD_V1_2.md)。
> 7. **总体认知演化蓝图**：[`docs/DESIGN_ARCHITECTURE.md`](docs/DESIGN_ARCHITECTURE.md)（含 Memory · Soul · Taste 与防重策略）。

---

## 核心特性

### 1. 双层模型路由与熔断升级网关 (`server/gateway.ts`)
- **双档分级**：所有执行与工具仅声明 `lightweight` 或 `escalation` 档位，严禁在业务代码或 DAG 节点中硬编码具体模型 ID。
- **可选的 Native 执行模型**：「设置 → 模型 → 模型选择与调度」可为 Native 单独指定模型与思考强度（`settings.native`），用于 Native 的工具调用起步与分章写作；不指定时沿用轻量档。各模型位的设置项与应用位置对照见 [架构文档 §3](docs/DESIGN_ARCHITECTURE.md#3-双层模型网关thinking-分级与-ab-对比沙盒)。意图路由、Direct、联网摘要和 DAG 节点不受影响，熔断后仍升级到强推理档。
- **Thinking 强度分离**：轻量档默认关闭思考（不能关闭的模型取最低档）以换取低延迟与低 Token 消耗；强推理升级档默认 `high`，处理复杂逻辑、红蓝批判与统稿。
- **确定性熔断升级**：当 `run_sql` 连续报错达到 `sqlErrorThreshold`、单轮工具步数耗尽 `maxSteps` 或小模型端点异常时，自动将上下文摘要与错误轨迹平滑交接给强推理层兜底。
- **多厂商统一适配**：原生支持 Google Gemini（`@google/genai`），并通过 OpenAI 兼容协议无缝切换 Groq、NVIDIA NIM、**智谱 GLM（Coding Plan）、DeepSeek、MiniMax（大陆版）**、本地模型（Ollama / vLLM / LM Studio）及自定义端点。MiniMax 轻量预设以 MiniMax-M3.1-Flash 为默认值，重推理预设以 MiniMax-M4 开头。
- **Thinking 强度可配置**：统一等级 off/low/medium/high/max，轻量档默认关闭、重推理档默认 high；各模型的实际请求参数由 `server/model-capabilities.json` 声明（可用 `.agentpod_model_overrides.json` 覆盖），不支持的等级自动就近降级，未收录的模型不下发任何思考参数；智谱 GLM 使用 Coding Plan 预设，轻量档为 `glm-5.3-flash`、强推理档为 `glm-5.4`（未用真实套餐密钥实测）。
- **本地模型分档地址**：轻量档与升级档可指向不同端口（`LOCAL_LLM_LIGHTWEIGHT_BASE_URL` / `LOCAL_LLM_ESCALATION_BASE_URL`，未设置时回退 `LOCAL_LLM_BASE_URL`，再回退内置默认：轻量 `8201` / 重推理 `8200`）；**全局默认模型是内置 Gemini**：轻量档 `gemini-3.5-flash-lite`、重推理档 `gemini-4-hydrogen`；本地 Qwen 需手动选择：轻量档默认 `qwen3.8-9b`（默认端口 8201，切换为 `qwen4-35b-a3b` 时使用 8200）、重推理档仅预设 `qwen4-35b-a3b`；浏览器里已保存过设置的用户沿用原设置，可在「设置 → 模型 → 模型选择与调度」点击恢复默认。
- **OpenAI 兼容端点兼容性处理**：发送工具定义前将 Gemini 风格的大写 schema `type`（如 `OBJECT`）规范化为标准小写；本地 provider 仅在设置 `LOCAL_LLM_API_KEY` 时才发送 `Authorization`；MiniMax 的 `<think>` 推理内容被分离/剥离。

### 2. 多工作表 Excel→SQLite 分析与 A2UI 联动看板 (`server/excelToSql.ts`)
- 上传 `.xlsx/.xls` 后，每个工作表自动转为内存 SQLite 关系表，并提取结构化列画像与样本行。
- 模型通过 `run_sql` 执行严格只读的 `SELECT / WITH` 聚合及多表 `JOIN` 查询，杜绝数字幻觉。查询在独立线程（`server/sqlWorker.ts`）里执行，单条超过 10 秒即中止，不会卡住服务；没写最外层 `LIMIT` 时最多返回 200 行，写了也不超过 5000 行。
- 通过 `emit_report_ui`（或嵌入式代码块）在对话流中直接渲染 **12 列 Bento 组合看板**，支持 `metric_grid` / `chart` / `table` / `insight` / `composite` 5 类通用组件、只能在看板里与数据搭配的概念图示 `figure`，以及结构化试算组件 `scenario`（首版 `shift_capacity` 班次产能与人员配置试算，见 [A2UI_SCENARIO_GUIDE](docs/A2UI_SCENARIO_GUIDE.md)；快照是事实不是模型的产物，会话里模型只传引用，见 [SCENARIO_SNAPSHOT_CONTRACT](docs/SCENARIO_SNAPSHOT_CONTRACT.md)；桌面沙箱的 `renderWidget` 也支持 `scenario`，用同一份内核，页面经桥接读快照后原样传入）、**26 种通用/制造/精益图表**（含 `pareto` / `waterfall` / `spc_control` / `heatmap` / `gauge` / `yamazumi` / `histogram` / `dumbbell` / `boxplot` / `quadrant` / `gantt` / `treemap` / `tornado` / `vsm` / `andon` / `sankey`）与 **5 类制造分析预设**（`energy_flow` / `production_attainment` / `resource_load` / `state_timeline` / `correlation_matrix`），并与 G-UI 沙箱共用同一套统计引擎（样本标准差、缺失值剔除、SPC 7 点规则、规格限 `lsl`/`usl` 分离、全量样本分析与保异常下采样），并在主对话、A/B 对比、外部世界查询与工作桌面专属会话中统一可用，支持点击下钻联动与全宽经营洞察卡片。

### 3. 多格式文档深度解析与交叉问答 (`server/docParser.ts`)

- **财报核验**　新上传的文本型 PDF 按坐标提取科目、列、原始金额和数值。问「分析财报并视觉核验第 3 页」可用当前 Native 模型核对原图。财务问题对已识别的视觉模型自动尝试，单轮最多四个候选页。模型需要支持图片输入。错位、跨页表头和合并单元格仍需人工核对。
- **章节阅读与复核**　普通附件分析、精读和分章报告可展开「章节阅读」查看覆盖热力图。选中色块查看附件、章节、字符或行范围和可用引文。标题横跨多个批次时分开统计进度。覆盖率仅表示解析正文的分段处理进度。相同指标的不同数值、未逐字提及的章节和重点会列为核对线索，可能包含改述或不同统计口径。
- **后续提问**　开启附件落盘后，再次使用同一附件时可复用已核对的证据。新问题会在原文中检索相关片段，交给模型结合旧证据二次精读。显式要求重新通读、变更附件或模型、对照测试时不复用这些卡片。网页和外部业务数据不进入附件证据库。
- **跨会话续读**　开启附件落盘后，在空白普通会话的上下文抽屉中选择「续读其他会话的文档」，沿用相同版本、顺序和 ID 的附件，发送「查看阅读进度」或「继续阅读」。首份附件的 `<id>.reading.json` 保留最近一次通读的原问题、批次大小、摘要及引句，重开通读会覆盖记录。重新上传会获得新 ID。
- 支持解析 `.txt`、`.md`、`.docx`、`.pptx`、`.pdf`、`.csv`、`.json`、`.html`，并提供上下文抽屉支持**在线审阅、编辑文本与手动新增片段**。
  - **PDF**：读取文本层并按「### 第 N 页」分块。**不做 OCR**：扫描件/纯图片 PDF、加密 PDF、损坏文件都会明确报错，不会返回空内容。
- Native 收到附件分析、总结、精读或报告请求时，默认审阅全部解析正文。普通问答按批核对引文和原文区间，分章报告按段提取要点。正文缺失、预算不足或某批失败时停止完整交付，说明覆盖缺口。指定章节、定向查询或明确抽样时保留按需阅读。阅读覆盖率只说明处理范围，不能保证所有结论都正确。
- **按格式溯源**：技能指令按格式规定出处写法——PDF 引用页码，DOCX / Markdown 引用标题，TXT 摘录原文短句，JSON 引用 JSONPath；只引用解析文本里真实存在的锚点。已知的解析限制会在指令里如实告知模型：DOCX 标题层级不保留、表格按单元格拆段（行列关系丢失）；PDF 无 OCR，正文表格压成文字行，另按坐标提取候选财报表格；只注入了片段或已截断时，结论限定在已注入范围，JSON 的计数/求和/占比不给确定数字。

### 4. Tavily 联网检索与小模型摘要 (`server/gateway.ts`)
- `web_search` 接入 Tavily Search API 获取实时新闻与公开网页正文，随后由系统配置的轻量小模型提炼带 `[1]`、`[2]` 编号与可点击外链的结构化简报。
- **时效控制**：`web_search` 支持 `topic`（`general` / `news` / `finance`）、`time_range`（`day` / `week` / `month` / `year`）与域名限定。模型未显式传参时，按检索词与用户原话推断（"今日"→近 1 天等）；**文档、手册、论文类问题不自动加时间过滤**——`time_range` 按发布日期过滤，会丢掉发布日期较旧的官方文档。带时间窗口无结果时自动放宽一次并在轨迹中如实标注。
- **新闻链路省调用**：新闻工作流直接把带 `[n]` 编号、站点与发布时间的原始片段交给回答步骤，一次完成筛选、摘要与引用，不再单独跑一次摘要模型；DAG 研究员、技能导入等其他调用方仍使用"检索 + 轻量摘要"。
- **新闻必须有来源**：只问新闻、模型却没有检索就作答时，由代码检索一次再回答；有对话历史时先提醒模型自己写检索词。仍没有来源就直说没有查到，不列出带日期或引用的新闻。回答里的 `[n]` 逐个核对，对不上真实来源的去掉。翻译或润色给出的新闻、明确要求不联网时不提供联网工具；带附件时代码不会自行检索。规则按措辞判断，没覆盖的说法仍可能漏判；`[n]` 核对的是编号，不核对该来源是否支持这句话。
- **运行时日期**：系统提示会注入服务端当前日期（时区取 `AGENTPOD_TIMEZONE`，缺省为服务器本地时区），避免模型凭印象编造年月。
- **限流与回退**：OpenAI 兼容通道遇到 429 时按 `Retry-After`（或错误正文里的 "try again in …"）原地等待并重试；没写要等多久时按 2 秒起翻倍再试，额度用完或欠费不重试。对话里等待超过 20 秒才升级强模型，分章写作最多重试 4 次；若升级模型本身不可用（如已下线返回 404），回退到轻量模型完成本轮回答。

### 5. 多格式产物工坊 (`server/artifacts.ts`)

普通会话生成文件时，DOCX 会检查实际段落、列表和表格数据。停机分项与整线总量分别核对。已完成数量能由合格和待判数量完整解释时，演示文稿各页沿用同一批次的合格率范围，计划占比单独计算。

普通会话生成制造运营短简报时，系统核算交付、停机或班次构成，模型选择重点、限制和行动。首轮能覆盖输入数字的简单单份短稿优先使用精简的 `create_artifact`，HTML 用横条比较，PPTX 用可编辑的构成条，首页为行动预留两行，长说明另页呈现，MD 和 DOCX 保留精简正文。明确指定叙述顺序时不提供固定版式 brief，唯一例外是要求“先背景，再决定”的短交接纪要：提问能逐句认全时，背景、决定、责任和待确认事项由代码按原文排版，模型只写建议。指定结构、图型、表格、明细、品牌或页数时保留完整正文路径。无警告的单次单文件 brief 成功后结束工具循环。同批待判情景须共用分母，同项上下限与算式冲突时退回。延期上限和当期延期分开核算。详见[文件交付与回放](docs/TASTE_WRITING_CONTRACT.md#普通会话制造运营短简报)。 进度按完成量占计划计算。复测未完成时，留样建议不能预设已有不合格样品。 缺报时不推断全厂损失偏差方向，交接建议不复述排版顺序。

普通会话按交付意图或成稿请求应用写作画像。指定 MD、HTML、DOCX、PPTX 格式保留结构偏好，明确要求列表、段落或模板时优先采用当次结构。

普通会话生成 MD、HTML、DOCX、PPTX 时，在文件登记前检查成稿。Word 结构损坏时，摘要表不能替代明确要求按顺序叙述的正文。单独要求 PPTX 时，不登记其他格式作为替代交付。达标所需单量与实绩分开核对。停机时长可换算为小时，待判品处置量不能超过同批待判总量。剩余计划量不能证明尚未开工，面向某人写纪要也不代表授权其执行放行。按项目和图中文字节点分别核对，待判属于已完成时保留合格率范围。单一口径可确定的计算矛盾退回工具，来源不明的数字、可能漏写的限制在文件卡片提示。详见[写作事实复核范围](docs/TASTE_WRITING_CONTRACT.md#10-普通会话文件的事实复核)。
- 支持调用 `create_artifact` 在服务端真实打包生成并预览/下载五类产物：
  - **Markdown (`.md`)**：自动排版元信息、对比表格、内容适合时配 Mermaid 流程/架构图（提示词内置语法规则）与检查清单。
  - **自包含交互式 HTML5 (`.html`)**：零外部失效依赖的单文件应用，内置联动控件、动态图表与导出按钮，生成后在会话右侧栏自动打开预览（宽屏），可在新窗口打开；页内目录链接与外部链接均可点击。
  - **HTML 里的静态图**：`create_artifact` 的 html 格式可带 `svgs` 参数，页面里用占位符 `<!--svg:图的id-->` 指定位置；服务端逐张校验后**内联**（同一页多张图的 id 自动加前缀，互不串用），整体输出完整页面。只处理占位符，页面里手写、需要脚本操作的 `<svg>` 原样保留。讲稿、文章、说明页会先挑 2–5 个核心关系，再按关系选图型（四象限、三方关系、时序、分层架构、反馈闭环等，规则见 `server/svgRules.ts`）。
  - **关系图自动排版**：框和连线组成的图（架构、流程、分层、闭环），模型只给分区、节点和关系（`diagram`），坐标、走线、标签位置和图例由 `src/shared/diagramLayout.ts` 计算，保证框不重叠、线不穿框，并尽量减少连线交叉。svg 格式、html 的 `svgs`、正文 ` ```diagram ` 代码块三处都能用。
  - **按内容选图型**：聊天、图片产物、分章长文与 Pi 讲稿的配图可用时间线、对照表、逐项检查、循环图和关系图，由 `src/shared/figureLayout.ts` 统一排版，框宽和画布随文字收缩、同类框等宽；分章写作会参考前面各章用过的图型，避免每章一个样。分章写作每章 0–2 张；按篇要求字数、整篇写作的，每篇挑 1～2 处画，另可用并行时间图、分层图、旁路图和树状分类图，由代码按大纲标的关系先筛出 5～6 种再细选。图插在所解释的段落后面，不固定在章末。
  - **正文里的 ` ```svg ` 代码块**：聊天回答和 Markdown 预览会把它画成图（先按同一份白名单重建，再用 `<img>` 显示，可切换查看源码）；不合格时显示原因和源码。Markdown 产物里画不出来的块会作为警告退给模型；其他 Markdown 阅读器可能只显示源码。
  - **矢量图 (`.svg`)**：信息图、流程图、架构图等。模型给出 SVG 源码，服务端（`src/shared/svgSanitize.ts`）解析后只保留白名单元素与属性并**重新生成**，脚本、事件属性、外部引用、内嵌网页一律拒绝，不合格时把具体原因退回让模型重试；预览用 `<img>` 显示（不执行脚本、不加载外部资源），可切换查看源码、下载 `.svg` 或在浏览器里导出 PNG。内置技能 `artifact-svg-design` 写明画布、分行、配色和流程图画法。含数据的图表仍走 `emit_report_ui`，不手画。
  - **Word (`.docx`)** 通过 `docx` 生成结构化报告。**PowerPoint (`.pptx`)** 支持可编辑的 Editorial Deck 和 Brand Deck，缺省版式的项目自动排成卡片，超容量的普通对比和数据栏可换网格或续页，仍校验指定页数与版式，并在选定 PDF 原稿页中复用识别出的指标及 Logo。 [PPTX 生成格式与 PDF 依赖](docs/EDITORIAL_DECK.md)
  - **一份定稿输出多种格式**：写报告时可以一次要多种，例如“输出 HTML、Word、PPT 和 Excel”。文稿先评审定稿再分别输出（`server/exec/outputs.ts`）；Excel (`.xlsx`) 只作为文稿的配套，没有文稿时单独要 Excel 仍走原流程。交付后再说“再给我一份 PPT”或“加一章案例”，会沿用刚才的定稿；说“把报告里的并发数改成 20”，会先对照原资料核实，再只替换相关文字和图并重新导出（`server/exec/finalEdit.ts`）；其他流程生成的单个 HTML 也能这样改，图表脚本里的数据一并替换（`server/exec/pageEdit.ts`）。规则见 [执行架构](docs/DIRECT_FIRST_ARCHITECTURE.md#一份定稿输出多种格式)。

### 6. A/B 模型对照实验与评测 (`src/components/compare/`)
- 点击侧边栏「**新建对比会话**」，页首内嵌单变量对照实验配置区（`ExperimentSetup.tsx`，不再使用独立弹窗）：每次选一个对比变量（模型 / 思考强度 / 技能 / DAG / 路由策略 / 提示词 / 写作请求顺序 / 取数与分析分段 / 写作流程 / 整体配置），为 **组合 A** 与 **组合 B** 分别配置取值并并排对比。
- Thinking 策略直接复用系统规范，输出区通过 `ExperimentCard.tsx`（内置复用统一 `A2UIRichMessageBody` 内联图表/看板渲染器，与主对话及桌面浮窗保持一致）支持等宽分栏与单栏聚焦切换，直观评估输出质量、响应耗时与 Token 成本，并可通过 `AdoptedBanner.tsx` 记录采纳结果。
- **断流续传**：某一侧与服务端的连接中断时，任务仍在服务端执行，页面改订阅任务事件补齐结果（`src/shared/compareRecovery.ts`，细节见[终止与并行](docs/DIRECT_FIRST_ARCHITECTURE.md#终止与并行前端--服务端)）。
- **评测模型分析**（`server/judge.ts`、`src/components/compare/ExperimentCard.tsx`、`src/components/JudgeReportView.tsx`）：[设计与实施计划](docs/AB_EVALUATION.md)。默认并行推荐，双方完成后确认再评分；支持模板、暂缓、调整权重和换位复评。模板存放在浏览器 agentpod-evaluation-templates-v1，草稿和历史报告随实验保存。
  - **核实幻觉**：先做不依赖模型的机检（输出里的具体数字能否在 SQL/检索来源里找到出处；已载入数据却没取数就报数字会被标红），再由评测模型逐条核实关键断言（有证据 / 无出处 / 与日志相悖 / 无法核实）。
  - **旧实验的固定结构化指标**（`src/shared/judge.ts`，权重合计 100）：事实与数据可信度 35、过程证据支撑 25（两项合计 60）、完整度与洞察深度 15、任务契合度 10、结构与可读性 8、过程效率 7。总分与胜负由服务端按权重重算；无证据作答的一侧不会被判单独胜出。机检按“完整数字”核对输出中的数字是否出现在过程日志里（不会把 25 误认为出现在 2025 中）。**评测只针对被点击的那一轮**，不会把前几轮的输出与日志当作证据。
  - **对照开关**：支持针对组合 B 设置「不注入技能指令」（路由与工具集不变，只去掉技能的指令文本）和/或「不走 DAG 状态机」。想单独验证技能或 DAG 的作用时，将单变量切到「技能 / DAG」并保持两侧模型相同即可。评测材料会带上两侧命中的技能，并自动写出"两侧差异"；若模型也不同，会标明差异不止一个、结论不可归因。
  - **换位复评**（默认开，可在弹窗关闭）：把 A/B 顺序对调再评一次，排除评测模型的位置偏好。两次一致则保持结论；一次判胜负一次判平局，置信度最高给「中」；两次结论相反则判平局并提示换评测模型。分项取两次平均；评语、断言核实只采用第一次。代价是评测调用和 Token 约翻倍。
  - 评测时两侧身份匿名，不含模型名。核实只对照过程日志里的内部证据，不联网查证外部事实。报告独立于 Taste，只有你点「填入偏好」才会预填下方的偏好选择。

### 7. 可执行 DAG 状态机与预算控制 (`server/dagEngine.ts`)
- 内置的 DAG 工作流开箱即用（另有会议纪要、长文档精读两套专用流程，见下文），支持在系统设置「工作流 DAG」页签或直接在对话中通过 `create_dag` / `update_dag` 工具创建、修改与持久化：
  1. **先规划大纲与字数区间 · 分步写作状态机**：`Planner 规划大纲与字数区间 → SectionWriter 分节生成 → BudgetTracker 确定性统计中英混合有效字数并动态重算后续节配额 → Reviewer 强模型统稿去重与收口`
  2. **多源联网调研与交叉核验工作流**：`Planner → Researcher (Tavily) → Verifier (强模型核验冲突) → Synthesizer`
  3. **多表指标诊断与数据故事流水线**：`Planner → Researcher（表格 + 业务系统，由代码取数并检查） → 数据完备性校核（代码检查） → Reviewer`，正文带来源编号，材料不够时停下问人
  4. **方案起草 → 红蓝对抗批判 → 终审修订 DAG**：`Planner → SectionWriter → Verifier (红军挑刺) → Reviewer (蓝军加固)`
  5. **原文写作（通读·审核）**：`全文通读 → 分段要点 → 逻辑关系 → 大纲（审核、依据核对）→ 分章（逐句核对）→ 全文核对`。有附件并要求长文、深度报告（不论附件长短），或附件超过 1.4 万字符并要求讲稿、报告，或要求从网上、业务系统（MCP）、知识库取材，或载入表格并要求长文、深度报告时自动匹配（来源可混用，先取材再写作，成稿标注引用并在文末列出来源），每个节点可单独设模型档位、思考强度和是否审核。写稿前自动推断讲述主线，交付后可发送“换主线：……”重写；模型设置里可填上下文窗口。详见 [原文写作 DAG](docs/DIRECT_FIRST_ARCHITECTURE.md#原文写作-dag通读与两道审核)。 报告用结论先行、分项展开、行动收尾的结构，讲稿用层层递进；提问点名的每件事都要有章节直接回答。先有依据再写作：资料撑不住的章节不立，篇幅不超过依据能支撑的字数，并说明缺什么资料；写完逐句核对依据，没有依据的删掉、说错的只换那一句，不整章重写；定稿前带着资料全文再核对一次关键论断和发言归属，最后删去重复和空话。没写字数时篇幅按资料长度估算；写明字数的可在约定上下浮动，差距大时在交付说明里写明原因。

### 8. 技能中心、工具定制与防重治理 (`server/skills.ts`, `server/governance.ts`)
- **Tool 与 Skill 持久化定制**：所有内置与自定义 Tools、Skills 及 DAG 均可在设置中心或对话中修改更新，并持久化到本地 JSON 覆盖层（内置项支持一键还原默认）。支持从 `skills.sh` 解析导入开源技能，以及由强模型自主编写并试跑测试用例。
- **防重与冲突治理**：通过 `findConflictMatch` 检测 `ID 相同`、`规范化名称碰撞` 与 `触发词高度重叠（重叠数 >= 2 且 Jaccard >= 0.45 或包含度 >= 0.65）`。工作区全局支持三种冲突策略：`replace`（自动覆盖替换，默认）、`block`（拦截提醒并引导调用更新接口）与 `create_copy`（保留副本并追加编号），并提供一键去重合并按钮。冲突策略在「工作台系统设置 → 技能与工作流 → 高级与权限」页切换；「技能」与「工作流」页默认展示已安装列表，通过顶部按钮展开新建/导入抽屉，去重合并按钮位于右上角。

---

### 9. Direct-first 三级执行架构（`server/exec/`）

Native DAG 各节点共用任务额度。批处理按调用预留和结算，默认超时按并发批次延长，最长 15 分钟。会议长文会精简抽取并为归并和渲染预留额度，A/B 仅在实际命中时提示复用。详见 `server/exec/dagBudget.ts` 和 `docs/DIRECT_FIRST_ARCHITECTURE.md`。
- 所有消息先进入 **Direct**：简单问答单次模型调用直接完成（不创建任务、不启动 Agent）；工具/业务类交给 **Native Agent**（复用现有 harness）；复杂自主执行（开发、构建测试、多步骤自主研究）交给 **Pi Agent**。
- **Pi Agent**：接入官方 Pi SDK（`@earendil-works/pi-coding-agent`，可选依赖，Node ≥ 22.19）。每任务独立临时工作目录 + 路径约束；可选 Docker 沙箱执行 bash/Python（`AGENTPOD_PI_SANDBOX=docker`）；任务产出文件自动登记为可下载产物。SDK 不可用时自动降级为 Native 并如实告知。
- Native 步数预算耗尽时可携带交接摘要升级到 Pi（用过 SQL 或外部世界工具的运行除外，由强模型继续收口）；写类操作（改生产参数、取消订单、控制设备）进入 **待审批** 状态，批准前不执行。
- Conversation 与 Execution 状态分离，后台任务异步运行、可取消/重试/审批、断线可按序号回放，结果回流原会话；后台任务和结构化路由记录分别落盘，重启后可查询。详见 [`docs/DIRECT_FIRST_ARCHITECTURE.md`](docs/DIRECT_FIRST_ARCHITECTURE.md)。
- 在「设置 → 路由与执行 → 路由」可按 UTC 日期、规则、执行路径和错误类型筛选，查看 P50/P95 及样本数，点追踪编号查看单次记录，或下载当前筛选范围的脱敏 JSON。

---

### 10. 会议纪要流水线 · M0 转写预处理 (`server/meeting/`)
长调研会议转写的确定性预处理，**不调用任何模型**，是后续"分片抽取 → 归并 → 按视角渲染"（M1）的地基。
- **解析与切片**：识别"姓名 时间 + 换行正文""[时间] 姓名：内容""姓名：内容"三种常见转写格式（"姓名："需同名出现多次才认作说话人，避免把"结论：""问题："当成人）；无结构文本按段落切。按发言为单位切片，过长发言才在句末断开，相邻片带少量整发言重叠。所有片的核心区间恰好铺满原文，不丢不重。
- **多格式转写（md / txt / docx / pdf / json）**：切片前先按上传格式把常见排版规范化成上面三种写法（`server/meeting/normalize.ts`，只改排版、不改发言内容，做了什么都写进清单告警）。
  - JSON：自动找出"发言列表"（字段名如 speaker / start / text，兼容嵌套的 paragraphs→sentences，时间按字段名或数值大小判断秒或毫秒），展开成"说话人 时间 / 内容"；带截断标记的 JSON 会恢复到最后一个完整结构；没有发言列表时只提取文本值并告警。展开后的文本就是纪要引用的"原文"，JSON 里的标题、参会人等其它字段不进入纪要。
  - Markdown：识别 **加粗说话人**、`` `时间` ``、引用块；普通的"- 结论：…"会议笔记不动。
  - DOCX：识别"时间 / 说话人 / 内容"分行的表格式转写，合并回带说话人的发言。
  - PDF：沿用页标题剥离；没有文本层（扫描件）的 PDF 在上传时就会报错，不支持 OCR。
  - txt 与「说话人（时间）：内容」写法也统一识别。
- **词典标注**：全局词表 + 按客户隔离的专属词表，命中 ASR 谐音或简称时追加 `⟦原词→标准词⟧`，**标注而非替换**，`stripAnnotations` 可精确还原；只读已确认条目，**待确认词永远不参与**。
- **清单 manifest**：切片范围、说话人、时间范围、词典命中统计，以及告警（原文带有截断标记、无说话人/时间戳等）。
- 接口：`POST /api/meeting/preprocess`（`{docId, customerId?, maxChunkChars?, overlapChars?, includeText?}`）、`GET /api/meeting/glossary`、`POST /api/meeting/glossary/entries`。词典存于 `.agentpod_glossaries.json`（已加入 `.gitignore`）。管理界面与待确认区的晋升流程在后续阶段做。

### 11. 会议纪要流水线 · M1 抽取 → 归并 → 多视角渲染 (`server/meeting/`)
在 M0 预处理之上，把长调研会转写整理成结构化纪要。载入转写后说"整理这次调研会的纪要"即触发内置 DAG `dag-meeting-minutes`（没有载入文档时不会触发）。
- **长转写预算模式**（启用 DAG 预算且超过 12,000 字符）每片最多 4,800 字符，按实际输入动态分配额度，预留 20,000 Token 给后续步骤。逐行解析，截断时保留完整行，有余量再补跑一次。有效片不足 95% 时停止。按内容去重，双视角共用一次渲染，正文缺失时明确提示降级。有效片数只反映解析情况，重要条款仍需对照原文。
- **常规分片抽取**（轻量模型，并发 3）：抽取输出预算 3500 Token，按能力表实际下发的思考设置切片，关闭思考最多 1900 字符，其他最多 800 字符（均含原文重叠）。额度耗尽且内容为空时，可关思考的模型最多重试一次。步骤详情展示结束原因和可用的输出、思考 Token。每片独立抽取事实、痛点/兴奋点线索、行动项、分歧、存疑词。每条必须附原文引文，**代码逐字核对**（忽略空白标点）；模型标成"陈述"却对不上原文的，降级为"推测"并标记。
- **常规归并**（强模型，代码兜底）：模型只负责"哪些条目是同一件事"。引用的条目 id 必须真实存在、同一条只入一个簇；模型漏掉的条目由代码补成单条簇，不丢信息。簇强度（跨片段次数、已核对引文数）由代码统计。
- **行动项强校验**：负责人只能来自参会说话人或原文点名，"相关人员/团队/待定"等一律改成"待认领"；缺交付物/依赖/时间的标"未闭环"。第 6 节行动项表与"未闭环分歧"由代码生成，模型不参与。
- **视角渲染**（强模型）：`presales`（售前/产品：痛点与 ROI）、`arch`（交付/架构：数据源、接口、脏数据）、`both`（两份，共用一张行动项表）。只加载被选中的视角块。提问里写明视角（"按售前视角"）优先，否则用工作区偏好 `meetingLens`（`PUT /api/workspace/prefs`，默认 `both`）。
- **模板单一来源**：章节模板、视角块、行动项规则都在内置技能「长调研会议纪要（多视角）」里（`<lens id="presales|arch">` 包裹），可在技能管理里改写；改过就用改过的，缺视角块时回退到内置默认。
- **可核查输出**：正文每个结论标 `〔F3〕` 指向事实簇；渲染后代码检查编号，不存在的会在文末标出；附录"证据索引"列出被引用簇的原文引文，带 ✓（已核对）/ ✗（未核对）。
- **诚实边界**：情绪只作"文本线索"（重复提及、主动举例、耗时抱怨），不声称识别语气；没有说话人时负责人全部"待认领"；转写含截断标记时，在纪要顶部提示尾部缺失；单片抽取失败会列出片段编号，不让整份作废。
- **词典回写**：纪要里的存疑词/新术语（ASR 谐音、新系统/术语）会写入词典「待确认区」（只增不改；已知词与别名跳过；带出处会议与原话）。待确认条目**不参与标注**，所以模型认错词也不会污染下一次任务。
- **演进状态**：通用 DAG 脚本与并发 map 节点能力已于下述 **M3** 落地；会议纪要流水线仍保留 `server/meeting/pipeline.ts` 专用实现。

### 12. 会议词典管理界面 · M2 (`设置 → 记忆与偏好 → 会议词典`)
- **两个区**：「待确认」与「已确认」，按词表（全局 / 每个客户一份）切换，支持搜索与按类别筛选。
- **确认是唯一的晋升入口**：疑似 ASR 谐音必须填写标准写法才能确认，存疑词自动变成该标准写法的别名；标准写法已存在时合并到同一条，不产生重复。
- **冲突校验**（服务端）：全局与客户词表同时生效，同一别名不能指向两个标准写法；新增、编辑、确认、迁移都会校验，冲突时拒绝并说明对象。每个条目还会提示：别名过短不参与标注、没有别名、与别的条目冲突。
- **其他操作**：编辑、删除、迁移到其他词表（目标已有同名词条则合并；任一方待确认则合并结果仍待确认）、新建/重命名/删除客户词表（非空词表必须二次确认）。
- 接口：`GET /api/meeting/glossary`（含每条提示 `warnings`）、`PATCH|DELETE /api/meeting/glossary/entries/:id`、`POST …/entries/:id/confirm`、`POST …/entries/:id/move`、`POST|PATCH|DELETE /api/meeting/glossary/customers[/:id]`。
- **不在范围内**：纪要流水线暂时没有"选择客户"的入口，存疑词默认写入全局待确认区，可在界面里迁到对应客户词表。

### 13. DAG 通用引擎扩展 · M3：脚本节点 / 并发 map 节点 / 运行参数
- **脚本节点（`role: 'script'`）**：执行服务端注册的确定性脚本，**不调用模型（0 Token）**。脚本只能从白名单（`server/dagScripts.ts`）里按 id 选择，不接受内联代码或路径，所以自定义 DAG 也安全。目前内置 `split_documents`（按段落边界切分已载入文档，分段首尾相接、不丢不重；总段数超过 40 时自动放大分段，而不是丢条目）。
- **map 节点（`role: 'map'`）**：对上游脚本节点产出的条目逐条调用模型，有限并发（默认 3，范围 1～6），结果按原顺序汇总；单条失败只记录并在汇总里如实标出"这一段没有覆盖"，取消信号全程透传。
- **运行参数（`params`）**：工作流可声明参数（如"输出风格"），节点文案里用 `{{id}}` 引用；值由提问里的关键词决定，没命中用默认，**多个选项同时命中（有歧义）也用默认，不猜**；步骤详情里会写明参数值及来源。
- **配置校验**：脚本未注册、`map` 没有指向它依赖的脚本节点等，保存时直接报错（`PUT /api/dags/:id` 返回 400 与原因），不会静默改写成别的角色。LLM 自动编译 DAG 的提示词暂未开放这两种节点。
- **内置示例：长文档分段精读**（`dag-long-doc-digest`）先切段，再并发提取摘要，全部成功后才汇总。失败、空白或被截断的摘要会阻止成稿。普通 Native 全文分析优先走可续读的分批通读流程。
- **未迁移**：会议纪要 DAG 仍由 `meeting/pipeline.ts` 专用流水线执行（它的归并、校验、渲染是专用逻辑，已有完整测试），没有改写成通用节点。

### 14. 制造运营工作桌面（G-UI）与 World Protocol 接入 (`server/desktops.ts`, `server/desktopDesigner.ts`, `server/world/`)
- **G-UI 设计态会话（`mode: 'desktop_design'`）**：支持基于真实 `WorldCard`、L1 术语表、参考文档与审美 Taste 多轮对话生成并实时预览单文件交互式 HTML5 桌面；每轮产出的候选原型可任意分叉修改，写操作在预览期强制服务端 **Dry-run 拦截**。
- **字段与刷新**：设计器只为规格绑定展开完整字段，未声明的嵌套路径按数据缺口处理。生成规范要求临时刷新失败时保留上次成功数据，错误和重试等待时间单独显示。
- **单激活版本 + 个人历史桌面库**：审查 `DesktopManifest` 权限 diff 后「确认固化」上线；替换或移除旧桌面时可选择**归档进个人历史桌面库**（日常不可见、可随时捞回）或**彻底删除释放**。
- **桌面保存与引导**：设计 Agent 先查授权 MCP 能力卡，按目标只读试查，再用字段名复核需求。无数据、缺少必要参数或必需字段时不能生成。用户核对来源、接口与参数后点击「确认数据范围并生成」。规划阶段提出的疑点若不影响本轮已核验的区块，确认卡列出疑点及保留区块，用户须点击「已知晓，仅按核验范围生成」。每次刷新预览时清空上轮核验结果，待本轮读取完成且必需区块通过后才开放固化，服务端重新检查范围和数据。生成后可续问检查缺口、指标口径或下钻机会。文件原子替换成功后才更新状态。
- **资产与能力中心**：会话右上角「资产与能力」打开全页，默认展示当前可做的分析，并管理业务连接、技能和工作流。只安装技能、尚未验证数据时，分析不会标成可用。「可以做成工作桌面」一栏随已接入的来源变化，每条都用真实数据试读过，选中后进入桌面设计会话并带上已核验的方案；没有工作桌面时，桌面首页也直接列出其中几条。点「让 AI 再想几项」可由桌面设计模型补充预设主题之外的分析，同样逐条试读，通过的标明 AI 提议。点击「开始分析」只把问题和范围写入空草稿，不覆盖已有输入，也不自动发送。会话可选择「不使用企业资产」，此时服务端不向外部世界发请求，也不从历史回答补入企业数据。模型、密钥、记忆和高级权限仍在侧栏设置。旧链接 `?settings=world`、`?settings=skills`、`?settings=dag` 进入中心对应页。
- **声明式桌面与专属会话**：进入工作桌面时先读取清单。加载失败时提示重试。运行态与设计预览由 React 宿主根据清单读取并渲染，模型生成的 HTML 骨架仅用于设计与结构校验。服务端核对身份、操作白名单、参数与来源权限。桌面专属会话使用宿主记录的读取结果，界面变更在独立设计会话中进行。
- **只读看板刷新**：同一读取会话中的短时间同参请求可合并。切换桌面、版本或预览模式时重建读取会话。短期限流按服务端提示补读一次，读取失败显示错误，隐藏受影响的旧值。
- **接入职责与权限**：当前只支持可信单用户，操作开关全局生效，[员工级授权](docs/AUTH.md)尚未实现。AgentPod 是 World Client / World Registry，普通 MCP 仅供只读诊断。厂商映射、来源授权、运行绑定和 DES 控制归 MOM-MCP 等外部 World Adapter / World Service。实时桌面按当前授权读取并展示公开范围、时间窗及截断限制。历史试算保留原快照、指纹与证据版本，不跟随换源。
- **世界接入与时钟**：基础卡片须在配置中声明业务域（如 `"domain": "mes"`），缺域仅供诊断。接入和重新启用会验证实际凭据、工具与能力卡片。同 ID 改绑或替换独占域来源时，先核对原来源和受影响桌面，再按 [切换规则](docs/WORLD_ADAPTER.md) 确认。模型和桌面保留来源声明的 `time_base`，分列业务截止、真实采集和本机接收。世界工具回包附带服务端解析的 `relative_window`；同一次分析读到第二个世界后附带 `reconcile`。桌面可导出读取证据，时间列沿用来源投影。MOM-MCP 回包保留类型化水位、窗口端点、一致性令牌、历史原观测以及冻结站点规则。 [World 时间契约](docs/WORLD_PROTOCOL.md)
- **World Protocol 与缺口账本**：通过统一 MCP 协议（stdio / Streamable HTTP）接入 MES/QMS 等外部世界，支持 `describe / observe / query / subscribe` 能力卡片、管理员策略收窄（`server/world/policy.ts`）、每会话 `ReferenceLedger` 约束、`emit_report_ui` 可视化报告，以及 [`docs/WORLD_GAP_LEDGER.md`](docs/WORLD_GAP_LEDGER.md) 记录外部世界数据缺口。只读调用共享重试预算，连接测试分开显示连通、工具验证和能力可用；`GET /api/world/call-metrics` 返回脱敏的首次/最终成功率、拒绝、空集、超时、P95 和样本量。每个业务域同一时刻只绑定一个外部来源（没有“对照源”这种例外），多个连接可以配在清单里、已连接的才算绑定，部署阶段用 `AGENTPOD_WORLD_LOCK=1` 锁住切换，见 [`docs/WORLD_ADAPTER.md`](docs/WORLD_ADAPTER.md) §9.1。

### 15. Memory · Soul · Taste 认知体系 (`server/cognition.ts`, `src/components/CognitionSettingsPanel.tsx`)
- **Memory（分层记忆）**：支持通过 `save_memory` 工具、手动创建或对话中识别后勾选确认保存（`POST /api/cognition/memories/detect` 只识别不写库，`POST /api/cognition/memories/commit` 保存用户确认的内容）沉淀事实、指标口径、偏好与任务结论，写前自动碰撞去重并标记 `disputed` 冲突，注入上限为 800 tokens。
- **认知提炼**：普通会话每轮完成后，复用系统轻量档提炼与合并，不自动切换复杂推理档。若选择云服务，提炼输入会发送到该服务；仅限本机处理时请将轻量档设为本地模型。根据用户原话判断长期必要性、不记录的损失和预期改善。默认零条，通常最多一条，两项独立必要信息才提示两条。点击大脑可多选，逐条查看类别、影响和范围，选择相似项合并或替代（`POST /api/cognition/memories/preview`），支持多选，确认后逐条提交勾选项并忽略其余项，取消保留全部建议，提交失败只保留失败项。业务记忆按范围保存，已有争议先裁决。人设与准则提交待审提案，批准后生效。输出品味按维度保存。会议词典只接收明确的全局标准名与别名，合并取别名并集，新词进入待确认区，编辑保留确认状态并校验客户词表冲突。识别接口返回 `outcome`：`found` / `nothing_to_save` / `parse_failed`（模型输出为空或无法解析，服务端自动重试一次）。「请记住…」「以后按…」这类请求由路由层确定性升到 Native，避免 Direct 只口头答应却没保存。
- **脱敏诊断**：`diagnostics.attempts` 按顺序记录每次提炼解析结果（`empty`、`invalid_json`、`invalid_shape`、`missing_fields`、`model_none`、`proposed`）。`proposed` 计原始条数，`filtered` 统计证据、临时性、敏感信息、价值、别名、作用域、去重、冲突与上限等拦截原因，`corrections` 记录子类及方向修正。合法空数组不重试，不根据关键词补写，诊断不包含引文、候选正文或错误消息。仅明确的本工作区长期身份可以把 workspace 归入本工作区的准则提案。词典核对原话中的方向，括号或并列格式只在每个名称均有依据时归一，方向不明标记 `alias_direction_unknown`。只对输出产物和形式都明确的长期规范纠正品味归属。明确独立的业务定义与展示规范分别审核，允许任一为空，混写标记 mixed_claim。业务数值无依据时标记 unsupported_detail，单一明确周期起点去除补推终点并回退至原话时标记 period_quote。工作簿限定缺少绑定时拒绝，提炼和手动保存工作簿记忆须传 workbookId，检索与冲突提示按附件 ID 隔离。旧记忆仅有文件名时保留但不自动使用。
- **本机只读回放**：在项目根目录运行 `node scripts/cognition-replay.mjs --judge`（Node 22.18+），按七组（含长期要求）各抽至多四个不同会话的轮次，另测固定 C08–C43（16 条正例、10 条反例、10 条边界题，C08–C13 沿用首轮）。第五轮固定题每轮乱序、各独立运行三次（108 次），补充 6 道新题各一次，历史只评一次。交互模式先判历史，再从已保存轮次及未入样会话额外筛选至多 60 轮，目标至少 4 条真实正例，单列补样。historyPositiveCount 为零时不得推断真实召回。只访问本机轻量档（默认 8201/v1，可用 `LOCAL_LLM_LIGHTWEIGHT_BASE_URL` 指定回环地址）。若服务列出多个模型，核实后用 `REPLAY_LIGHTWEIGHT_MODEL` 指定。只读会话，使用临时空库，仅向回环地址请求。先标注历史期望，再对打乱顺序的匿名候选评分。终端会显示本机原文，请勿分享终端记录。省略 --judge 时只统计输出，不评判历史正误。临时目录的 share.json 版本 5 按 run 和编号分组，stability 标注稳定通过、偶发通过、稳定失败或不完整，只含匿名编号、预期与实际类别、范围、状态、评分、耗时及枚举诊断，失败不计入无候选。固定题的 `strictMatch` 要求类别、子类、范围与数量完全匹配，且所有候选均评为 correct 和改善 2 分。C43 只给一条也不通过。`allCasesRun` 表示跑完，`complete` 还要求有历史且没有请求或解析失败。
- **Soul（宪章与提案审批）**：作为 System Prompt 稳定前缀固定注入，禁止静默修改，需经 `propose_soul_update` 提交提案并在「设置 > 记忆与偏好 > 人设与准则」人工批准后生效。
- **输出品味**　在「系统设置 → 记忆与偏好 → 输出品味 → 写作」完成六题，提交即生效。可回看原稿、单项修改、停用或重新校准。默认只发送写作指令，按需开启匹配样稿。补充规范和日常 A/B 候选在下方管理，候选需人工复核适用条件与反例。详见[系统设计](docs/TASTE_SYSTEM_DESIGN.md)和[写作约定](docs/TASTE_WRITING_CONTRACT.md#8-四项架构决定)。

## 系统架构概览

```mermaid
flowchart TB
    UI["React 19 工作台 UI<br/>单会话 / A-B 对比会话 / Context 抽屉 / 统一设置中心 / 任务审批与重试"] -->|SSE / REST| API["Express 服务端 (server.ts, PORT 默认 3000)"]

    API --> Direct["Direct 入口 (server/exec/orchestrator.ts)<br/>规则路由 · 单次调用 · 风险判定"]
    Direct -->|Complete| Reply["直接回答并结束"]
    Direct -->|Native 后台任务| Router
    Direct -->|Pi 后台任务| Pi["Pi Agent (piRunner.ts)<br/>Pi SDK · 路径约束 · Docker 沙箱 · 产物回收"]
    Direct --- TM["TaskManager (tasks.ts)<br/>Task/Run · 预算 · 取消/重试/审批 · 回放"]
    Router -.步数耗尽升级.-> Pi
    Pi --> Gateway

    Router["双级意图路由与 Harness 引擎 (harness.ts)"]
    Router -->|命中 DAG 工作流| DAG["DAG 状态机引擎 (dagEngine.ts)<br/>Planner → Writer/Researcher → BudgetTracker → Reviewer"]
    Router -->|常规任务 / 工具循环| Loop["多轮工具执行与熔断器"]

    DAG --> Gateway["双层模型网关 (gateway.ts)<br/>lightweight (minimal/low) | escalation (high)"]
    Loop --> Gateway

    Loop --> Tools["原子工具层 (skills.ts + governance.ts)"]
    DAG --> Tools
    Tools --> SQL["Excel → SQLite 沙盒 (excelToSql.ts)"]
    Tools --> Doc["多格式文档分片检索 (docParser.ts)"]
    Tools --> Search["Tavily 搜索 + 小模型摘要"]
    Tools --> Art["产物编译 .md/.html/.svg/.docx/.pptx/.xlsx (artifacts.ts)"]
```

---

## 快速开始

### 环境要求
- Node.js 推荐 `>= 22.19`（`npm start` 直接以 `node server.ts` 运行且 Pi SDK 需要 `>= 22.19`；仅开发模式 `npm run dev` 最低需要 `>= 20`，Pi 未满足时自动降级为 Native）
- npm / bun

### 安装与启动

```bash
# 1. 安装依赖
npm install

# 2. 复制环境变量模板（按需填入密钥，也可直接在 UI 设置中填写外部密钥）
cp .env.example .env

# 3. 启动全栈开发服务器（Express + Vite 中间件，监听 3000 端口）
npm run dev
```

访问 `http://localhost:3000` 即可打开工作台。

> **监听与登录**：服务默认只监听本机（`127.0.0.1`），仅本机直连可免登录。声明代理信任或启用安全 Cookie 时必须配齐登录凭据。要对外访问（容器、局域网、Cloudflare Tunnel 等），必须先配置登录——监听非本机地址却没配登录时，服务会拒绝启动。运行 `npm run auth:hash` 生成凭据，详见 [docs/AUTH.md](docs/AUTH.md)。

> **外部世界清单**：接入 MOM-MCP 等外部系统要在部署机上准备 `.agentpod_worlds.json`（本地运行文件，不入库，`deploy.sh.example` 不会创建它）。放在哪里、手写还是在设置页接入、令牌怎么放、部署阶段怎么用 `AGENTPOD_WORLD_LOCK=1` 锁住切换，见 [部署者：创建和维护世界清单](docs/WORLD_ADAPTER.md)（§9.1a）。

### 构建与校验命令

[GitHub Actions CI](.github/workflows/ci.yml) 在 PR 创建或更新时以及推送到 `main` 时运行。CI 分别在 Node.js 22 和 24 上通过 `bun install --frozen-lockfile` 安装锁定依赖，再运行 `npm run lint`、`npm test`、`npm run build` 和 `npm run check:start`（用 `node server.ts` 真实启动并请求健康检查）。

```bash
npm run lint     # TypeScript 类型与未用符号检查 (tsc --noEmit)
npm test         # 路由/任务/World/G-UI/评测及文档一致性测试 (tsx --test)
npm run auth:hash # 生成登录凭据（见 docs/AUTH.md）
npm run build    # 前端 Vite 生产打包 (dist/)
npm run start    # 生产模式运行 server.ts
npm run check:start # 用 node 直接启动服务并请求 /api/health，确认能启动后自动退出
```

桌面混排浏览器回归可单独运行 `node_modules/.bin/tsx --test tests/component-layout-browser.test.ts`。需要可选的 Playwright（支持 page.clock）和 Chromium（Playwright 安装版或 /usr/bin/chromium），缺少依赖时跳过。测试使用模拟接口和浏览器时钟，覆盖改窗口后重新验证、拆分固化、暂停恢复、跨班次刷新、失败隐藏、窄屏单列和恢复整页。真实数据对账另行验收。

本地部署循环可用 `scripts/deploy-monitor.mjs` 记录停摆并检查模型网关档位。接入方式见[部署验收清单](docs/DEPLOYMENT_TEST_CHECKLIST.md#本地部署循环监控)。

---

## 密钥与环境变量配置


环境变量参考 [`.env.example`](.env.example)：

| 变量名 | 用途 | 配置位置 |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | Google Gemini 内置网关密钥 | 仅服务端环境变量（AI Studio 中在项目 **Settings > Secrets** 配置），不在前端 UI 展示或编辑 |
| `TAVILY_API_KEY` | `web_search` 实时联网搜索密钥 | 环境变量 或 应用内「**设置 → 模型 → 服务商与密钥**」 |
| `GROQ_API_KEY` | Groq Cloud 模型网关密钥 | 环境变量 或 应用内「**设置 → 模型 → 服务商与密钥**」 |
| `NVIDIA_API_KEY` | NVIDIA NIM 模型网关密钥 | 环境变量 或 应用内「**设置 → 模型 → 服务商与密钥**」 |
| `ZHIPU_API_KEY` | 智谱 Coding Plan 套餐专用 Key；预设 Base URL 为 `https://open.bigmodel.cn/api/coding/paas/v4` | 环境变量 或 应用内「**设置 → 模型 → 服务商与密钥**」 |
| `DEEPSEEK_API_KEY` | DeepSeek（`api.deepseek.com`）密钥 | 环境变量 或 应用内「**设置 → 模型 → 服务商与密钥**」 |
| `MINIMAX_API_KEY` | MiniMax 大陆版（`api.minimaxi.com`）密钥 | 环境变量 或 应用内「**设置 → 模型 → 服务商与密钥**」 |
| `CUSTOM_LLM_API_KEY` | 自定义 OpenAI 兼容端点 Bearer Token | 仅服务端环境变量 |
| `LOCAL_LLM_LIGHTWEIGHT_BASE_URL` | 本地**轻量档**推理地址（未设置时回退 `LOCAL_LLM_BASE_URL`，再回退 `http://localhost:8201/v1`） | 环境变量 或「设置 → 模型 → 模型选择与调度」自定义 Base URL |
| `LOCAL_LLM_ESCALATION_BASE_URL` | 本地**升级档（重推理）**推理地址（未设置时回退 `LOCAL_LLM_BASE_URL`，再回退 `http://localhost:8200/v1`） | 环境变量 或「设置 → 模型 → 模型选择与调度」自定义 Base URL |
| `LOCAL_LLM_BASE_URL` | 本地推理的通用默认地址（默认 `http://localhost:11434/v1`） | 环境变量 或「设置 → 模型 → 模型选择与调度」自定义 Base URL |
| `AGENTPOD_EPICHUST_ASSET_DIR` | EpicHust 品牌 PPTX 的标志和首尾页标语目录，可选 | 部署环境变量，文件名见 [PPTX 配置](docs/EDITORIAL_DECK.md) |
| `LOCAL_LLM_API_KEY` | 仅严格模式的本地服务（如要求 Bearer 的 vLLM）；不设则不发送 Authorization | 环境变量 |
| `PORT` | 服务监听端口（默认 `3000`） | 环境变量 |
| `NGINX_PORT` / `DEFAULT_APP_PORT` | 托管平台用：`PORT` 与 `NGINX_PORT` 相同时忽略 `PORT`，改用 `DEFAULT_APP_PORT`（未设则 `3000`）。自行部署不用设置 | 环境变量 |
| `APP_URL` / `K_SERVICE` | 托管预览平台自动注入的运行环境标识；与 `NGINX_PORT` 一同用于识别托管预览，在未配登录环境变量时启用首次管理员设置页与 iframe 兼容 Cookie（`SameSite=None; Secure; Partitioned`） | 托管平台注入 |
| `DISABLE_HMR` | 设为 `true` 关闭开发模式的热更新，启动检查时使用 | 环境变量 |
| `AGENTPOD_USER` / `AGENTPOD_PASSWORD_HASH` | 登录凭据，必须同时设置，用 `npm run auth:hash` 生成；对外访问前必配，见 [AUTH](docs/AUTH.md) | 环境变量 |
| `AGENTPOD_HOST` | 监听地址（默认 `127.0.0.1`）；非本机地址且没配登录时拒绝启动 | 环境变量 |
| `AGENTPOD_SESSION_SECRET` | 可选，会话签名密钥（至少 32 字符）；不设则自动生成并保存 | 环境变量 |
| `AGENTPOD_TRUST_PROXY` / `AGENTPOD_COOKIE_SECURE` | 位于反向代理或隧道之后时设置：受信任的代理范围 / 设为 `1` 强制 Cookie 加 `Secure`。两者都要求先配登录 | 环境变量 |
| `AGENTPOD_TIMEZONE` | 注入提示词的当前日期所用时区（IANA 名称，默认服务器本地时区） | 环境变量 |
| `AGENTPOD_NATIVE_MAX_TOKENS` / `AGENTPOD_NATIVE_TIMEOUT_MS` | Native 任务 Token / 超时预算（默认总超时 180 秒，可能查外部系统的任务 420 秒；分章长文按章数自动放宽；按篇要求字数的整篇写作另按篇数、篇幅和资料量算软预算与硬上限，如四讲、约 2 万 Token 附件约 40 万与 80 万；显式设置后以设置值为准） | 环境变量 |
| `AGENTPOD_NATIVE_ARTIFACT_TIMEOUT_MS` | 路由命中“生成文档 / 页面产物”的 Native 任务的总超时（默认 8 分钟）；其他任务仍用上一行的预算 | 环境变量 |
| `AGENTPOD_MODEL_STREAM` | 兼容 OpenAI 协议的服务商是否用流式请求，设为 `0` 关闭（回到一次性请求）；默认开启 | 环境变量 |
| `AGENTPOD_MODEL_FIRST_BYTE_MS` / `AGENTPOD_MODEL_IDLE_MS` | 模型“无响应”判定：请求发出后等第一个数据块的上限（默认 120000）/ 之后两个数据块之间的空闲上限（默认 60000）；只有心跳、没有内容时最多等到上限的 3 倍；设为 `0` 不限 | 环境变量 |
| `AGENTPOD_PI_MAX_TOKENS` / `AGENTPOD_PI_TIMEOUT_MS` | Pi 任务 Token / 超时预算 | 环境变量 |
| `AGENTPOD_ROUTE_LOG_DAYS` | 路由记录保留天数，默认 30 天，范围 1 至 90 天，最多 5,000 条 | 环境变量 |
| `AGENTPOD_DELIVERY_SHADOW` | 设为 `1` 时，每个转交后台的请求多调一次轻量模型读取交付需求，只与现有规则对照并写入路由记录，不影响执行；默认关闭 | 环境变量 |
| `AGENTPOD_ROUTE_LOG_FILE` | 路由记录路径，默认 `.agentpod_routes.json`；设空字符串关闭落盘 | 环境变量 |
| `AGENTPOD_PI_ENABLED` | 设为 `0` 禁用 Pi（路由到 Pi 的请求降级为 Native） | 环境变量 |
| `AGENTPOD_PI_SANDBOX` | 设为 `docker` 启用 Docker 沙箱（`AGENTPOD_PI_SANDBOX_IMAGE` / `AGENTPOD_PI_SANDBOX_NETWORK` 可调镜像与网络） | 环境变量 |
| `AGENTPOD_PI_ENABLE_BASH` | 设为 `1` 在**宿主**启用 Pi bash（无沙箱时不安全，默认关闭） | 环境变量 |
| `AGENTPOD_TASKS_FILE` | 任务持久化文件路径（空字符串表示不持久化） | 环境变量 |
| `AGENTPOD_ATTACHMENTS_DIR` | 上传附件的存储目录（默认 `.agentpod_attachments`；设空字符串则只保留在内存，重启后失效） | 环境变量 |
| `AGENTPOD_SESSIONS_DIR` | 会话记录的存储目录（默认 `.agentpod_sessions`） | 环境变量 |
| `AGENTPOD_DESKTOPS_FILE` | 工作桌面持久化文件路径（默认 `.agentpod_desktops.json`） | 环境变量 |
| `AGENTPOD_WORLDS_FILE` | 外部世界清单文件路径（未设时自动探测当前目录、`config/`、应用根目录及 `/data` 下的 `.agentpod_worlds.json`） | 环境变量 |
| `AGENTPOD_QUERY_DICTIONARY_FILE` | 普通问答的可选只读参数字典 JSON 路径。按世界、来源实例、卡片修订、操作和字段隔离，格式见 [World 协议](docs/WORLD_PROTOCOL.md)。不设置时使用来源声明。 | 环境变量 |
| `AGENTPOD_WORLD_TOKENS_FILE` | 外部世界远端访问令牌文件路径（默认同配置目录下的 `.agentpod_world_tokens.json`，权限 `0600`） | 环境变量 |
| `AGENTPOD_WORLD_POLICY_FILE` | 外部世界策略收窄与停用状态文件路径（默认跟随 `AGENTPOD_WORLDS_FILE` 或探测目录的 `.agentpod_world_policy.json`） | 环境变量 |
| `AGENTPOD_SITE_CALENDAR_FILE` | 站点班次配置路径（默认跟随世界清单目录下的 `.agentpod_site_calendar.json`）。缺配置时停止班次判断 | 环境变量 |
| `AGENTPOD_KNOWLEDGE_FILE` | 规范与访谈存储路径（默认跟随世界清单目录下的 `.agentpod_knowledge.json`） | 环境变量 |
| `AGENTPOD_KNOWLEDGE_CANDIDATES_FILE` | 从会话提取的知识候选存储路径（默认 `.agentpod_knowledge_candidates.json`） | 环境变量 |
| `AGENTPOD_METRIC_CHECKS_FILE` | 指标口径核对记录存储路径（默认 `.agentpod_metric_checks.json`） | 环境变量 |
| `AGENTPOD_WORKFLOW_FILE` | 可审核工作流模板存储路径（默认 `.agentpod_workflow_templates.json`） | 环境变量 |
| `AGENTPOD_WORKFLOW_FIXTURE` | 当班核查假源样例文件。未设置时使用内置样例，不连接真实 MOM | 环境变量 |
| `AGENTPOD_FIXED_NOW_FILE` | 可选。文件内容是一条带偏移的 ISO 时刻，班次解析和本轮分析固定使用它。未设置时用服务端墙钟。只用于换班回归，生产不要设置 | 环境变量 |
| `AGENTPOD_WORLD_LOCK` | 部署锁：设为 `1` 后，外部世界的连接 / 断开 / 切换、新增世界与写令牌（含发现探测）在服务端直接返回 403，设置页变只读；操作开关、测试连接、刷新不受影响。只认 `1`，开发阶段不设 | 环境变量 |
| `AGENTPOD_GLOSSARY_FILE` | 会议词典持久化文件路径（默认 `.agentpod_glossaries.json`） | 环境变量 |
| `AGENTPOD_MODEL_OVERRIDES_FILE` | 思考参数覆盖文件路径（默认 `.agentpod_model_overrides.json`，空字符串表示不使用） | 环境变量 |
| `AGENTPOD_RUNTIME_KEYS_FILE` | 应用内保存的密钥文件路径（默认 `.agentpod_runtime_keys.json`，主要用于测试隔离） | 环境变量 |
| `TAVILY_BASE_URL` | 覆盖 Tavily 接口地址（默认 `https://api.tavily.com`，走代理或测试时使用） | 环境变量 |

> **说明**：`GEMINI_API_KEY` 与 `CUSTOM_LLM_API_KEY` 已从「服务商与密钥」页签移除，仅从服务端环境变量读取；此前在界面保存过的自定义端点 Key 不再生效，请改用环境变量。

> **提示**：在「设置 → 模型 → 模型选择与调度」中，每个模型档位卡片旁均提供直达「服务商与密钥」页签的快捷跳转按钮。

---

## 项目目录与持久化文件

```text
├── AGENTS.md                  # AI 与开发者协作规范、运行时红线与文档同步 DoD
├── server.ts                  # Express 入口、监听端口解析、鉴权门挂载与 Vite 中间件
├── server/
│   ├── appRoutes.ts           # API 路由与重型依赖异步注册入口（避免阻塞冷启动）
│   ├── followUps.ts           # 根据最近对话和本轮问答生成追问建议
│   ├── operationsBrief.ts     # 普通会话制造运营短简报
│   ├── briefAdvice.ts         # 固定版式共用：核对并标明模型的建议
│   ├── shiftBrief.ts          # 班前会 PPT：进度、合格率区间和限制由代码核算，模型只写建议
│   ├── lossBrief.ts           # 停机 HTML 简报：合计、最大项和缺报限制由代码写，模型只写建议；含横条网页排版
│   ├── handoverBrief.ts       # 先背景后决定的短交接纪要：事实段按提问排版，模型只写建议
│   ├── gateway.ts             # 双层模型调用、Thinking 控制、Tavily 检索、运行时密钥存储
│   ├── thinking.ts            # 模型 Thinking 能力声明匹配、降级与推理内容回传规则
│   ├── auth.ts                # 单用户登录门与监听主机安全检查
│   ├── writingStyle.ts        # 写作维度筛选和预算
│   ├── cognition.ts           # Memory / Soul / Taste 认知持久化、碰撞裁决与对比提炼
│   ├── cognitionIntent.ts     # 「记住 / 调整身份」类请求的意图规则（路由与工具门控共用）
│   ├── judge.ts               # A/B 对比评测模型与数字/证据机检打分
│   ├── compareGuard.ts        # A/B 对比会话只读写入拦截护栏
│   ├── mermaidRules.ts        # Mermaid 语法规则（注入技能/DAG/通用提示词，约束模型只写 flowchart/sequenceDiagram/mindmap）
│   ├── concurrency.ts         # 有限并发执行辅助
│   ├── analysisCatalog.ts     # 可做的分析：目录、可用状态与只读运行
│   ├── fmeaCheck.ts           # FMEA 现场证据核对：解析 Excel、按契约读缺陷与故障、模拟样例
│   ├── knowledgeStore.ts      # 规范、访谈和纠错的本机存储与接口
│   ├── knowledgeCandidates.ts # 从会话提取知识候选：核对原话、去重、确认和导出
│   ├── metricChecks.ts        # FDE 取数引导：按指标找字段、试读、记录口径核对、导出给 MOM-MCP
│   ├── watch.ts               # 站内只读检查的订阅与接口
│   ├── clock.ts               # 服务端当前日期与时区
│   ├── search.ts              # 联网检索的参数推断、去重与排序
│   ├── modelStream.ts         # 模型流式读取与无响应看门狗
│   ├── modelContext.ts        # 模型上下文窗口
│   ├── observability.ts       # 追踪编号与阶段日志
│   ├── sharedResults.ts       # A/B 对照两侧共用工具结果与前段产出
│   ├── stateReview.ts         # 会议与长文共用的状态证据、范围和冲突核对
│   ├── evaluation.ts          # 对比评测的方案规划与检查
│   ├── desktops.ts            # 工作桌面存储（单激活版+个人归档库）、三重门禁受控读取
│   ├── desktopDesigner.ts     # G-UI 桌面设计器与 WorldCard Manifest 校验规整
│   ├── boardCheck.ts          # 看板参数检查：键名写坏时不显示，改在正文里写
│   ├── componentBinding.ts    # 会话只读查询凭据、字段校验和动态重读
│   ├── componentDraft.ts      # 会话组件收集草稿的存储与接口
│   ├── desktopAudit.ts        # 桌面规格复核项目与缺口代码
│   ├── desktopDataCheck.ts    # 桌面规格试读核验与范围凭证
│   ├── desktopSuggestions.ts  # 分析建议：按配方组规格并用真实数据核验
│   ├── desktopProposals.ts    # AI 提议的分析：模型给候选，服务端限制参数并逐条试读
│   ├── desktopDecisions.ts    # 设计会话里明确排除与恢复的决定
│   ├── desktopIntent.ts       # 由模型判断用户要去掉或恢复什么，结果交服务端核对
│   ├── desktopDeviceList.ts   # 桌面专属会话的设备清单
│   ├── desktopEquipment.ts    # 设备总览的只读快照（仿真与实时来源同一条路径）
│   ├── desktopEvidence.ts     # 固化前预览证据的签发与校验
│   ├── desktopThrottle.ts     # 桌面读调用的服务端频率限制
│   ├── queryPages.ts          # 桌面列表区块和写作取材按游标读完后续页（同一水位、有上限）
│   ├── upstreamArgs.ts        # 引用型必填参数从上游接口带入（试读与页面运行时共用）
│   ├── pageScriptCheck.ts     # 桌面页面内联脚本语法检查（只解析不执行，固化前闸门）
│   ├── desktopRoutes.ts       # /api/desktops/* 设计预览、固化、归档与运行期调用路由
│   ├── world/                 # World Protocol 客户端、Registry、策略收窄、部署锁（lock.ts）、Query 护栏、GapLedger、试算快照账本（snapshotLedger.ts）与分析内时间截面对账（timeSliceLedger.ts）
│   ├── exec/                  # Direct-first 三级执行：orchestrator / router / direct / tasks / runners / piRunner / confine / dockerSandbox 等；small/ 是评测中的小模型写作流程（默认关闭）
│   ├── meeting/               # 会议转写 M0 预处理、客户隔离词典、M1 抽取/归并/多视角渲染流水线
│   ├── harness.ts             # Native 主流程：路由 → 分章写作 / DAG / 多轮工具循环 → 收尾
│   ├── harness/               # 主流程的各部分：context（不变的输入）/ runState（运行状态、模型升级与用量）/ route（意图路由）/ step（每步的阶段、工具与提示词）/ prompts（提示词拼装）/ toolSelection（选工具）/ modelCall（模型调用与失败处理）/ toolDispatch（工具分发与写入拦截）/ dataTools、contentTools、assetTools（工具执行）/ newsEvidence（新闻来源约束）/ a2ui（看板组件归一化）/ chapters（分章写作）/ analysis（取数后单独写分析，默认关闭）/ finalAnswer（收尾）
│   ├── dagEngine.ts           # DAG 状态机引擎、BudgetTracker 预算重算、LLM 编译与防重持久化
│   ├── dagScripts.ts          # M3 确定性 DAG 脚本节点注册白名单
│   ├── workflowTemplates.ts   # 可审核工作流候选、固定依赖版本与安全退出
│   ├── governance.ts          # 工作区防重策略、名称规范化、触发词碰撞检测算法
│   ├── skills.ts              # 内置/自定义 Skills 与 Tools 管理、skills.sh 导入与试跑测试
│   ├── shiftAttainment.ts     # 班次达成偏差分析：按契约名读取、门禁与事实/线索/缺口分类（界面见 src/components/ShiftAttainmentRunner.tsx）
│   ├── attainmentNarration.ts # 班次达成的会话叙述：模型复述，服务端核对证据编号与数字
│   ├── publicErrors.ts        # 给用户的错误提示：上游报错归类成固定短语，原文脱敏后只写日志
│   ├── jsonFile.ts            # 状态文件安全读写：损坏不覆盖、原子写入、0600、写失败报错
│   ├── dataCheck.ts           # 工作流的数据完备性校核：用查询记录检查取到的数据，不调用模型
│   ├── excelToSql.ts          # Excel 多表转 sql.js SQLite 沙盒与只读查询校核
│   ├── sqlWorker.ts           # 只读 SQL 执行线程（超时可中止，不阻塞主线程）
│   ├── docParser.ts           # 多格式文档解析、正文编辑与片段检索
│   ├── pdfFinance.ts         # 按坐标恢复财报行列并渲染原页 PNG
│   ├── sessionStore.ts        # 会话记录落盘：每个会话一个文件，全量保存（浏览器侧见 src/app/sessionSync.ts）
│   ├── attachmentStore.ts     # 会话附件落盘：文档、PDF 原件与工作簿，重启后可恢复
│   ├── artifacts.ts           # MD / 交互式 HTML / SVG / DOCX / PPTX 生成、XLSX 登记与内存下载缓存
│   ├── artifactLinks.ts       # 回复正文里下载链接的真实性校验
│   ├── editorialDeck.ts       # PPTX 版式生成
│   ├── editorialImages.ts     # PPTX 图片与 SVG 备用图处理
│   ├── pptxLimits.ts          # PPTX 工具和渲染器共用的版式容量
│   ├── pptxRequest.ts         # PPTX 页数、品牌与原稿页要求识别
│   ├── pptxPdfSources.ts      # 从选定 PDF 页提取指标与 Logo
│   ├── svgRules.ts            # 概念图选图与画法规则（注入技能与系统提示）
│   └── svgSanitize.ts         # SVG 的服务端处理：嵌入 HTML、净化 data URI、检查 Markdown 代码块
├── tests/                     # node:test 测试（路由/任务/Pi/沙箱/网关/工作桌面/World 协议/会议/评测）
├── src/
│   ├── shared/                # 前后端共享类型与纯逻辑（types / settingsTabs / desktopEntry / worldDomains / worldOpsView / a2uiTheme / a2uiFormat / a2uiStatsCore / scenarioShiftCapacityCore / scenarioShiftCapacityViews / scenarioShiftCapacity / a2uiCharts / desktopTypes / desktopLayoutManifest / desktopSpec / desktopEligibility / desktopBlueprint / desktopSuggestions / desktopConversation / desktopReadLog / desktopQuote / desktopEvidenceView / desktopCoverage / worldTime / instant / ime / experiment / judge / advice / meeting / metrics / artifactPreview / svgSanitize / diagramLayout / figureLayout / chartRows / knowledgeRules / knowledgeCandidates / totalRows / workflowTemplates 等）
│   ├── auth/AuthGate.tsx      # 登录遮罩与鉴权状态门控
│   ├── App.tsx                # 组合层：创建各份状态、接好依赖，分给侧栏、会话区、工作桌面和弹窗
│   ├── app/                   # 页面状态与逻辑，每份数据只有一个持有者
│   │                          #   状态：SessionLoader（先读出会话再显示页面）/ sessionSync（会话保存与补存）/ useSessionStore（会话、草稿、前台流）/ useCatalog（服务商、技能、工作流、工具、认知）/ usePreferences / useUsageStats / useDesktopStore（桌面清单与标签）/ useSettingsSurfaces / useExperimentDraft / useOpenArtifact / useConversationViewport / appStorage（浏览器本地存储）
│   │                          #   会话：useComposer（发送与终止）/ useSendQueue / useSendMessage（发送与事件流）/ useTaskTracking（任务订阅与恢复）/ useExperiments（对照实验）/ useAttachments / useFileUpload / useSessionActions / useSessionTitles / useSampleSession / useShiftLine / chatView（显示常量）
│   │                          #   桌面：useActiveDesktop / useDesktopEntry / useDesktopSuggestions / useDesktopTabs / useDesktopDesign / desktopChat
│   └── components/
│       ├── compare/           # A/B 实验对照（ExperimentSetup / ExperimentCard / EvaluationPlan / AdoptedBanner）
│       ├── session/           # 会话工作区（SessionWorkspace / SessionTitle / HeaderActions / MessageList / WelcomePanel / ExperimentList / Composer / SendQueueChips / SessionContextDrawer）
│       ├── HomeBoard.tsx      # 首页快照与拖动排序
│       ├── DesktopPane.tsx    # 把桌面数据与操作接到 DesktopWorkspace；含草稿与布局预览浮层
│       ├── SettingsSurfaces.tsx # 资产中心与设置弹窗的接线
│       ├── FileDropZone.tsx   # 整页拖放上传
│       ├── AssistantMessageView.tsx # 一条助手消息：思考轨迹、正文、看板、来源与产物
│       ├── TokenPolicyFields.tsx # Native 日常与对照的预算选择
│       ├── ReadingCoverage.tsx # 章节阅读进度、覆盖热力图、来源和核对提示
│       ├── EvidenceManifestView.tsx # 回复下方的证据清单：报告用了哪些数据
│       ├── JudgeReportView.tsx# A/B 结构化评测报告视图
│       ├── DesktopWorkspace.tsx         # 制造工作桌面多标签工作区、声明式画布与固化入口
│       ├── DeclarativeLiveDesktop.tsx    # 单一宿主 React 实时声明式桌面运行器（零 iframe/postMessage，直连服务端读取与核验）
│       ├── DesktopEvidenceTags.tsx      # 桌面副顶栏的成熟度、时间基与数据范围（运行态与设计预览共用）
│       ├── ComponentDraft.tsx           # 把会话组件收集到桌面草稿
│       ├── LayoutPreview.tsx            # 已收集组件的本机网格预览
│       ├── HistoryPicker.tsx            # 从本机会话记录挑选组件
│       ├── DesktopFloatingChat.tsx      # 工作桌面浮动、可收起、可拖拽移动专属会话框（复用 A2UIRichMessageBody）
│       ├── DesktopDesignSessionView.tsx # G-UI 对话先行的设计会话视图（左对话 + 右桌面预览；窄屏「对话 | 预览」分段；单一发送按钮）
│       ├── DesktopDesignPlanBlock.tsx   # 版本卡片里「本版依据的需求」块（由规格转成的设计计划）
│       ├── DesktopDesignIntro.tsx       # G-UI 设计会话首屏（分析建议与只读的世界说明）
│       ├── DesktopSuggestionPicker.tsx  # 已核验的分析建议与带示例的补充信息表单（设计会话首屏、工作桌面首页、资产中心共用）
│       ├── DesktopDesignOfferCard.tsx   # 对话里的「可生成 / 还差什么」卡片（确认数据范围并生成，只有点它才触发生成）
│       ├── DesktopDesignRoundCard.tsx   # 对话流里「一个版本」的小卡片（需求、构建过程、摘要与警告、在右侧预览 / 基于此版继续改）
│       ├── DesktopBlueprintBar.tsx       # 设计会话顶部全局 7 步设计蓝图折叠条（目标/主题/布局模式/风格/字号/Taste 快照/校验）
│       ├── DeclarativeDesktopView.tsx    # 单一宿主 React 声明式桌面渲染器（零 HTML/iframe，支持 9 类可核验图型）
│       ├── DesktopDesignPreviewPanel.tsx # 设计会话右侧桌面预览面板（版本切换、声明式预览、目标视口缩放、全屏、Manifest/HTML 源码、固化入口）
│       ├── DesktopSolidifyModal.tsx     # 确认固化与权限 Diff 审查弹窗
│       ├── DesktopArchiveModal.tsx      # 个人历史桌面归档库（查看/捞回/删除）
│       ├── DesktopRemoveModal.tsx       # 桌面移除二选一弹窗（归档 / 彻底删除）
│       ├── ExecutionTraceAccordion.tsx  # 通用可折叠执行过程（普通会话轨迹与桌面构建步骤）
│       ├── A2UISurfaceRenderer.tsx      # 12 列 Bento 网格与 26 种制造/精益/通用可视化图表渲染（含帕累托/瀑布/SPC/热力/仪表/山积/直方图/哑铃/箱线/四象限/甘特/矩形树/龙卷风/VSM/安灯/桑基，支持 CSV 与 PNG 导出）
│       ├── a2uiChartPng.ts              # A2UI SVG 图表 2x 白底 PNG 导出（含标题、副标题与元信息脚注）
│       ├── ScenarioCard.tsx             # A2UI scenario 试算组件（会话报告）：参数草案 / 重算 / 恢复基线 / 证据；结果区复用指标卡、图表、表格、提示组件
│       ├── SessionAttachments.tsx       # 输入框附件区：未发送的胶囊、“会话附件 N”与失效提示
│       ├── ArtifactCard.tsx             # 产物卡片、会话右侧栏预览、新窗口打开与全屏
│       ├── ArtifactHtmlFrame.tsx        # HTML 产物沙箱预览框（页内链接滚动，外部链接新标签页打开）
│       ├── ContextDrawer.tsx            # 数据表 Schema 备注、文档正文编辑与会话上下文配置
│       ├── UnifiedSettingsModal.tsx     # 设置弹窗（模型 / 路由与执行 / 记忆与偏好）以及全页「资产与能力」（可做的分析 / 业务连接 / 技能 / 工作流）
│       ├── AnalysisCatalogPanel.tsx     # 资产中心的可做的分析：按已接入数据核对过的桌面建议，加上可在会话里直接运行的分析；按业务域搜索
│       ├── FmeaCheckPanel.tsx           # 资产中心的 FMEA 现场证据核对：选文件或用模拟样例，逐条展示结果
│       ├── KnowledgePanel.tsx           # 资产中心的知识与规则
│       ├── KnowledgeCandidates.tsx      # 资产中心的知识候选：整理会话，FDE 确认、忽略和导出
│       ├── MetricChecks.tsx             # 资产中心的指标口径核对：找字段、试读、记下是否一致
│       ├── CorrectionAction.tsx         # 选段纠错入口
│       ├── WatchPanel.tsx               # 首页的站内只读检查
│       ├── RoutingReportPanel.tsx       # 设置页的路由报表
│       ├── WorkflowTemplatePanel.tsx    # 资产中心的可审核工作流：提取候选、试跑、发布、派生和运行
│       ├── ReplyActions.tsx             # 回答下方的大脑（记忆）与灯泡（推荐追问）
│       ├── useReplyMemory.ts            # 回答完成后识别记忆与保存
│       ├── WritingCalibrationPanel.tsx # 六维校准和回放
│       ├── CognitionSettingsPanel.tsx   # 业务记忆 / 人设与准则 / 输出品味管理面板
│       ├── GlossaryPanel.tsx            # 会议转写词典与客户词表管理面板
│       ├── WorldSettingsPanel.tsx       # 外部世界与业务域管理面板（统一探测接入、按域组织、折叠能力开关与高级诊断）
│       ├── GapLedgerPanel.tsx           # 外部世界数据缺口账本与导出面板
│       ├── ChatHistorySidebar.tsx       # 会话与工作桌面双模导航、置顶/归档与 Token 统计；空清单不显示新建桌面
│       ├── CollapsedSidebarPeek.tsx     # 侧栏收起后的悬停预览
│       ├── SidebarResizer.tsx           # 侧栏宽度拖动
│       ├── SessionIcons.tsx             # 会话图标组
│       ├── HeaderToast.tsx              # 页眉悬浮 Toast（设置与各工作区/弹窗错误信息统一展示）
│       ├── UserProfileModal.tsx         # 个人空间与登录/同步状态弹窗
│       ├── SvgBlock.tsx                 # ```svg / ```diagram 代码块渲染（净化后用 <img> 显示；不合格时显示原因和源码）
│       ├── MermaidBlock.tsx             # Mermaid 图表实时渲染（语法错误时回退为原文并提示“图表语法有误”）
│       └── mermaidConfig.ts             # Mermaid 初始化配置（关闭自带错误图，避免错误图残留在页面）
└── docs/
    ├── charter/                           # 产品宪章、领域宪章、验收门禁与评审流程
    ├── DESIGN_CHARTER.md                  # 设计宪章：已落实的设计原则（总纲）
    ├── DESKTOP_ARCHITECTURE_PRINCIPLES.md # 工作桌面设计原则、架构模式、反模式与权限边界（必读）
    ├── OPERATIONS_DESKTOP_SPEC.md         # 制造运营工作桌面顶层需求规格说明书
    ├── OPERATIONS_DESKTOP_DESIGN.md       # 制造运营工作桌面技术设计与 Phase 1/2 契约
    ├── WORLD_PROTOCOL.md                  # World Protocol v1 客户端/世界服务规范性契约
    ├── WORLD_ADAPTER.md                   # 外部系统接入层设计（stdio / Streamable HTTP）
    ├── WORLD_CARD_V1_1.md                 # 世界能力卡片 v1.1（描述扩展）
    ├── WORLD_CARD_V1_2.md                 # 世界能力卡片 v1.2（命名查询 query）
    ├── EVIDENCE_PACK.md                   # 证据包协议草案：取数与分析的分界；分章写作按清单一次取齐、检查后再写
    ├── WORLD_GAP_LEDGER.md                # 外部世界数据缺口账本（Gap Ledger）
    ├── FEATURE_MAP.md                     # 功能地图：功能 → 代码 → 自动测试 → 验证等级
    ├── MOM_MCP_GAP.md                     # MOM-MCP 对接缺口记录（含基线提交与实测结果）
    ├── DEPLOYMENT_STEPS.md                # 线上部署步骤：与 MOM-MCP 配套更新、备份、验证和回滚
    ├── DEPLOYMENT_TEST_CHECKLIST.md       # 部署验收待测试清单（开发环境无法验证的项）
    ├── DIRECT_FIRST_ARCHITECTURE.md       # Direct-first 三级执行架构实现说明
    ├── AgentPod-Discussion-Workflows-RFC.md # 个人思想整理与多人讨论分析设计评审稿
    ├── SESSION_CONTRIBUTE_PROMPT.md       # 跨会话统一提取宪章候选与评测样本
    ├── EVALUATION_DATASETS.md              # 评测数据集设计、样本规范与跨会话沉淀
    ├── TASTE_451_R3_REVIEW.md          # 第三轮实模 24 次文件逐份复核
    ├── TASTE_451_R4_REVIEW.md          # 第三轮补证与第四轮逐份复核
    ├── TASTE_451_R5_REVIEW.md          # 第五轮下载原件与证据缺口
    ├── TASTE_451_R6_REVIEW.md          # 第五轮补证及第六轮原件逐份核对
    ├── TASTE_451_R7_REVIEW.md          # 第六轮补证与第七轮原件逐份裁决
    ├── TASTE_451_R8_REVIEW.md          # 第八轮原件逐份复核与补证缺口
    ├── TASTE_451_R9_REVIEW.md          # 第九轮授权、合格下限与现场阅读复核
    ├── TASTE_451_R10_REVIEW.md         # 第十轮原件、退回修订与事实核对
    ├── TASTE_451_R11_REVIEW.md         # 第十一轮原件复核及补证缺口
    ├── TASTE_451_R12_REVIEW.md         # 第十二轮交付与证据差异
    ├── TASTE_451_R13_REVIEW.md         # 第十三轮证据与现场阅读复核
    ├── TASTE_451_R14_REVIEW.md         # 第十四轮下载核对与离线复核
    ├── TASTE_SYSTEM_DESIGN.md          # Taste 系统设计
    ├── TASTE_WRITING_CONTRACT.md       # 写作画像对接与验收
    ├── DESIGN_ARCHITECTURE.md             # 完整设计思路与架构演化文档（含 Memory / Soul / Taste 体系）
    ├── DESKTOP_LAYOUT_SPEC.md             # 声明式桌面设计草案（尚未实现）
    ├── DESKTOP_DATA_GOAL_COMPONENT_SPEC.md # 数据源×设计目标×可用组件拉通契约与需求规划（尚未实现）
    ├── FRONTEND_UPGRADE.md                # v1.1 前端升级设计提案
    ├── FRONTEND_UPGRADE_PLAN.md           # v1.1 开发与验收计划
    ├── AB_EVALUATION.md                   # 对比评测契约
    ├── CHAT_DEPLOYMENT_TESTS.md           # 普通会话集成测试要求
    ├── EDITORIAL_DECK.md                  # PPTX 生成格式与 PDF 依赖
    ├── A2UI_CHARTS_GUIDE.md               # 26 类 A2UI 制造运营与精益分析图表、5 类分析预设与统一统计口径指南
    ├── A2UI_SCENARIO_GUIDE.md             # A2UI scenario 组件：班次产能与人员配置试算（shift_capacity）的数据契约与计算规则
    ├── SCENARIO_SNAPSHOT_CONTRACT.md      # 试算快照契约：快照是事实不是模型的产物；会话与桌面两条输入通道、世界一侧的要求
    ├── SHIFT_ATTAINMENT_SCENARIO.md       # 场景设计：班次达成偏差分析（服务端已实现）
    ├── FMEA_EVIDENCE_CHECK.md             # FMEA 现场证据核对：文件格式、判定规则和限制
    ├── USER_TIERS.md                      # 用户能力、桌面数量和首页规划
    └── AUTH.md                            # 单用户登录门与公网暴露安全规范
```

### 运行时本地持久化文件（已加入 `.gitignore`，不入库）
- `.agentpod_desktops.json`：工作桌面与个人历史归档库持久化数据
- `.agentpod_worlds.json` / `.agentpod_world_tokens.json` / `.agentpod_world_policy.json` / `.agentpod_gaps.json`：World 清单（支持 `AGENTPOD_WORLDS_FILE` 与目录探测）、受保护远端令牌（`0600`，不进配置正文）、策略收窄（含外部世界的**断开记录**：设置页可断开/重新连接已配置的世界，只记在策略文件里，配置文件与令牌不动；以及班次达成的**单产线确认**，绑定确认时的来源指纹，换源失效）与数据缺口记录。用 `domain` 声明连接所属业务域（每个业务域同一时刻只绑定一个外部来源，同一外部系统可按不同业务域以多身份接入）。 [World 接入配置](docs/WORLD_ADAPTER.md)
- `.agentpod_site_calendar.json`：维护者站点班次（固定偏移、生产日起点、班次起止）。缺这个文件、没有匹配、匹配到多份或配置无效时停止班次判断，不按浏览器时区推算。可用 `AGENTPOD_SITE_CALENDAR_FILE` 指定路径
- `.agentpod_knowledge.json`：规范条款、访谈任务和纠错记录。可用 `AGENTPOD_KNOWLEDGE_FILE` 指定路径。会话纠错默认不落盘，确认后仅将必要片段转为有编号的访谈，审核规则另行创建
- `.agentpod_knowledge_candidates.json`：从会话提取的知识候选、用户原话和整理进度，未加密。可用 `AGENTPOD_KNOWLEDGE_CANDIDATES_FILE` 指定路径。删除会话不会删掉已提取的候选和其中的原话
- `.agentpod_metric_checks.json`：指标口径核对记录，含指标名称、客户定义、核对人和核对时的字段说明，不含试读到的数据，未加密。可用 `AGENTPOD_METRIC_CHECKS_FILE` 指定路径
- `.agentpod_workflow_templates.json`：可审核工作流模板和运行记录。可用 `AGENTPOD_WORKFLOW_FILE` 指定路径。当班核查默认使用本机假源样例
- `.agentpod_cognition.json`：Memory / Soul / Taste 认知数据。文件存在但读不出来（损坏、结构不对、无读权限）时，认知写入全部拒绝、原文件保持不动；对话照常使用默认准则，设置页「记忆与偏好」显示原因。修复或移走文件后无需重启。保存失败时报错，内存里的数据不变
- `.agentpod_glossaries.json`：会议转写词典（全局与客户专属词表）。损坏时会议转写不做标注，设置页显示原因
- `.agentpod_runtime_keys.json`：UI 中保存的外部模型与 Tavily 密钥（明文，权限 0600）
- `.agentpod_auth.json`：未显式配置 `AGENTPOD_SESSION_SECRET` 时自动生成的会话签名密钥（权限 0600）
- `.agentpod_workspace_prefs.json`：工作区防重策略与会议默认视角等全局偏好（默认 `conflictPolicy: "replace"`）。损坏时重名的技能和工作流一律拦截，避免覆盖已有条目
- `.agentpod_dags.json`：自定义 DAG 与对内置 DAG 的覆盖/启用状态
- `.sheetflow_custom_skills.json`：自定义技能、`skills.sh` 导入技能与内置技能启用/覆盖状态
- `.agentpod_custom_tools.json`：内置工具的启用状态、名称/描述/测试提示覆盖层
  - 密钥、DAG、技能、工具设置、会议词典、工作区偏好和数据缺口（`.agentpod_gaps.json`）文件损坏时都拒绝写入并保留原件，修好后无需重启。修复前：技能与 DAG 只用内置的，密钥视为未配置，工具**全部按关闭处理**（无从得知管理员关过哪些）
- `.agentpod_model_overrides.json`：（可选）模型 thinking 能力声明的本地覆盖
- `.agentpod_routes.json` 保存保留期内的路由决策和执行终态，支持按 `traceId` 查询。
- `.agentpod_attachments/`：上传的文档正文、PDF 原件、工作簿数据和已交付的定稿（`*.final.json`，不含用到业务系统数据的）（目录 0700、文件 0600，未加密），服务重启后继续可用。不自动删除，总量超过 1 GB 时在打开页面时提示。在会话里移除附件或删除会话都不会删除这里的文件，要彻底删除请停服务后清理该目录。可用 `AGENTPOD_ATTACHMENTS_DIR` 改位置
- `.agentpod_sessions/`：全部会话记录，每个会话一个 JSON 文件（目录 0700、文件 0600，未加密），不限个数、不自动删除，在界面删除会话时才删对应文件。读取业务系统的原始结果不在其中，只有回答、看板和执行过程摘要。文件损坏时跳过并提示，原件保留。浏览器只暂存还没存上去的会话，恢复连接后自动补存。可用 `AGENTPOD_SESSIONS_DIR` 改位置
- `.agentpod_tasks.json`：Direct-first 后台任务记录（重启后未完成任务标记为中断，可重试）。损坏时新任务照常执行但不落盘，原件保持不动，`GET /api/tasks` 的 `storageError` 给出原因；修好后无需重启，历史与新任务自动合并

---

## 核心 API 速览

- **认证与健康检查**：`GET /api/health`、`GET /api/auth/me`、`POST /api/auth/setup`（仅托管预览且未配登录环境变量时用于首次初始化管理员密码，完成后或配置环境变量后自动锁定返回 409）、`POST /api/auth/login`、`POST /api/auth/logout`
  - 部署监控可用 `GET /api/health?tiers=1` 查询两档默认是否为 `local`，响应只额外返回 `localDefaults.lightweight` 和 `localDefaults.escalation` 两个布尔值。
- **会话记录**：`GET /api/sessions` 读出全部会话（另返回损坏文件数 `damaged` 和附件占用提示 `attachmentWarning`）；`PUT /api/sessions/:id` 保存整个会话，上限 64MB；`DELETE /api/sessions/:id` 删除会话，附件保留
- **对话与评测**：`POST /api/chat/stream`（SSE 流式执行，支持 `conversationId` / `messageId` / `detach` / `supersedes`（追问合并重做要取代的任务 ID）；`enterpriseAssets: "none"` 表示本轮不使用企业资产）、`POST /api/session/summarize-title`、`POST /api/ab/plan`（隔离规划）、`POST /api/ab/judge`（确认后评分）
- **知识与规则**：`GET /api/knowledge` 读取条款、访谈和纠错；`POST /api/knowledge/evaluate` 按事件时间或当前时间判定；`POST /api/knowledge/corrections` 默认不把会话纠错写入知识库，`persist` 为真时进入待审核并可挂到已有访谈；`POST /api/knowledge/corrections/annotate` 批量标注；`POST /api/knowledge/corrections/:id/withdraw` 撤回；`POST /api/knowledge/interviews`、`POST /api/knowledge/interviews/:id` 新建和更新访谈任务；`POST /api/knowledge/rules` 新建候选规则；`POST /api/knowledge/rules/:id/:version/:action` 批准（`approve`）或撤回（`withdraw`）；`POST /api/knowledge/checklist` 从 SOP 文本提取核查清单；`POST /api/knowledge/corrections/:id/confirm` 须带单位、阈值和边界后才生成候选规则
- **知识候选**：`GET /api/knowledge/candidates` 读取候选和未整理的会话数；`POST /api/knowledge/candidates/scan` 用轻量模型整理一段会话，返回剩余会话数；`POST /api/knowledge/candidates/:id/:action` 确认（`confirm`，可同时改文字，须写适用范围；与已确认的同主题时返回 409，带 `acceptRelated` 才放行）、忽略（`dismiss`）或退回（`reopen`）；`GET /api/knowledge/candidates/export` 导出已确认的知识，不含会话信息和原话
- **指标口径核对**：`POST /api/knowledge/metric-checks/search` 按指标名称和客户定义，用轻量模型从各来源的能力卡片里找最多 3 个候选字段，没有合适的返回连接器任务说明；`POST /api/knowledge/metric-checks/trial` 只读试读几条，不落盘；`GET /api/knowledge/metric-checks` 读取核对记录和是否仍有效；`POST /api/knowledge/metric-checks` 记下一致或不一致，同一指标同一字段再次核对会覆盖原记录；`DELETE /api/knowledge/metric-checks/:id` 删除；`GET /api/knowledge/metric-checks/export` 导出仍有效、且证据包会用到的记录，由 MOM-MCP 的 `scripts/evidence_alignment.py import` 登记
- **可审核工作流**：`GET /api/workflows` 读取模板和运行记录；`POST /api/workflows/extract` 从 SOP、成功任务或已确认专家条件生成候选并返回相似流程；`POST /api/workflows/:id/:version/trial|publish|derive|disable`；`POST /api/workflows/:id/:version/run` 按产线、班次和工单运行。`mode: "desktop_refresh"` 只返回未写入。当班查询使用本机假源样例，真实 MOM 部署未接入
- **可做的分析**：`GET /api/analyses` 返回版本化分析目录和当前可用状态；`POST /api/analyses/:id/run` 按卡片要求传入范围，例如 `{"line":"LINE-A","shift":"SHIFT-0","local_date":"2026-03-08"}`，开班日期按站点时间核对。返回来源、时间、明细及基于当前分配的 `capacity`。缺基线返回 `cannot_compute`。关闭对应查询、换源后未重新验证或选择 `enterpriseAssets: "none"` 时拒绝运行。缺班历、无匹配、多重匹配或配置无效时，目录标为部分可用，快照仍可按已给范围读取，班次判断停止；缺少产线时先要求补产线。同一轮不重复查询同一班次快照。班次达成偏差（`shift-attainment`）须给齐产线、班次、开班日期，返回 `facts`、`clues`、`gaps`、`notes` 和 `evidence`，返回里的 `reportId` 可交给 `POST /api/analyses/shift-attainment/narrate`（`{reportId, settings}`），得到核对过的会话叙述 `markdown`；报告只留在进程内存，过期返回 404。见 [场景设计](docs/SHIFT_ATTAINMENT_SCENARIO.md)。隔离仿真检查使用 `node scripts/check-mom-analysis.mjs <mom-mcp 可执行文件> <MOM-MCP #468 positive/binding.json>`，仅用于该回归夹具
- **FMEA 现场证据核对**：`POST /api/fmea/check` 上传 Excel（表单字段 `file`，不超过 5 MB），或用 `?sample=1` 核对内置模拟样例；返回逐条判定、FMEA 没覆盖的现场失效和控制计划缺口。文件只在内存里处理，不保存，不调用模型。`GET /api/fmea/sample` 下载样例。规则见 [`docs/FMEA_EVIDENCE_CHECK.md`](docs/FMEA_EVIDENCE_CHECK.md)
- **站内只读检查（#270）**：`GET /api/watch` 读取当前订阅，`POST /api/watch` 按 `action` 启动、检查或停用；请求带当前订阅 `id`，不一致返回 409。规则见[站内只读检查](#站内只读检查270)
- **桌面复核（#254）** 按当前规格逐项核验。必要数据不足时阻止生成。额外维度等建议需要用户明确知晓，仅按核验范围生成。更新后请重新核对旧确认卡。详见 [桌面设计](docs/OPERATIONS_DESKTOP_DESIGN.md)。
- **分析建议**：`GET /api/desktops/suggestions` 返回设计会话首屏、工作桌面首页和资产中心共用的建议，每条都已用当前来源的真实数据按固化标准试读（短缓存）；`POST /api/desktops/suggestions/propose` 由模型根据接口说明补充分析，逐条试读后返回通过的和未通过的原因（只在用户点击时调用）；`POST /api/desktops/suggestions/start` 点开一条建议，用户填的值直接作为读取参数，返回已核验规格，不调用模型。
- **设计纠错（#293）**：调用 `POST /api/desktops/design-turn` 时可原样带回上轮 `readiness.planningFeedback`。服务端核对规格、修订号及可见能力后才采用该摘要。反馈有效时不再重复试读。反馈缺失、过期或服务重启后，服务端才按当前规格补读一次，并把接口、区块路径和失败原因交给规划器。字段摘要最多 24 项。`diagnostics` 区分候选变化、截断重试、解析回退、规范化、规划备注和复核新增缺口。客户端自报的 `readiness` 不能放行。生成和固化仍独立校验。
- **制造工作桌面（G-UI）**：设计会话使用「设置 → 模型 → 模型选择与调度」里的桌面设计模型（`settings.desktop`，未指定时跟随复杂任务模型），全程保持高或更高思考强度，能力未知时提示配置，重试不降低。生成与固化均需携带经确认的规格及 spec.reviewId。接口包括 `GET /api/desktops`、`GET /api/desktops/archived`、`GET /api/desktops/worlds`、`GET /api/desktops/taste-rules`（当前启用的 Taste 规范快照）、`POST /api/desktops/resolve-seed-refs`（验票解析会话组件绑定引用，不含历史数值）、`POST /api/desktops/blueprint/validate`（服务端独立复核蓝图与 Taste 反模式）、`POST /api/desktops/layout-manifest/derive`（由全局蓝图确定性派生声明式布局清单与 `DesktopManifest`）、`POST /api/desktops/layout-manifest/validate`（校验声明式布局清单红线边界并推导能力清单）、`POST /api/desktops/design-turn`、`POST /api/desktops/design-preview`、`POST /api/desktops/preview-invoke`、`POST /api/desktops/verify-preview`（服务端重读真实数据逐块核验必需业务区块，通过才签发绑定本次候选的预览证据）、`POST /api/desktops/solidify-round`（页面内联脚本有语法错误时返回 400 / `PAGE_SCRIPT_SYNTAX`，不固化；必须带 `previewEvidence`，缺失、过期、篡改、跨候选复用、区块读错字段或数据已失效均返回 409，不新建也不替换）、`POST /api/desktops/:id/invoke`、`POST /api/desktops/:id/archive|restore`、`GET/PATCH/DELETE /api/desktops/:id`、`POST /api/desktops/telemetry`（宿主上报的固定事件与耗时）、`GET/POST /api/desktops/component-draft`（组件草稿，见[收集会话组件](#收集会话组件)）
- **世界操作定义**：`GET /api/desktops/worlds` 提供卡片参数约束，输出字段摘要最多 12 项，截断时给出 `fieldCount`。可用 `GET /api/desktops/worlds/:worldId/operations/:operationId` 取回已启用操作的完整定义。预览和运行态的单对象读取都要求非空字符串 `object_id` 或 `id`。
  - 规格和预览会转义模型 JSON 字符串内的裸控制字符，保留解码后的换行、制表符等原值；整页 HTML 被模型多转义一层时还原一次。失败时服务端记录路由、模型以及已返回的结束原因和 Token 用量。
- **World 与数据缺口**：`GET /api/world/overview`、`GET /api/world/model-view`、`POST /api/world/refresh`、`POST /api/world/:worldId/refresh`、`PUT /api/world/:worldId/connection`、`POST /api/world/probe`、`POST /api/world/connect`、`POST /api/world/mcp/discover`、`PUT /api/world/:worldId/operations/:opId`、`POST /api/world/:worldId/acknowledge-source`、`PUT /api/world/:worldId/single-line`（`{line}` 确认 / `{line:null}` 撤销，受部署锁约束）、`POST /api/world/:worldId/test`、`GET /api/world/call-metrics`、`GET /api/world/shift-window`、`GET /api/gaps`、`GET /api/gaps/export`、`PATCH /api/gaps/:id`
- **数据、文档与产物**：`POST /api/workbook/upload`、`POST /api/workbook/sample`、`POST /api/sql/query`、`POST /api/document/upload`、`GET/PUT /api/document/:id`、`POST /api/document/status`（传 `docIds`、`workbookId`，返回服务端已失效的 `missing`；`/api/chat/stream` 遇到失效附件返回 409）、`POST /api/document/manual`、`POST /api/upload/raw`、`GET /api/artifacts/:id/download`
- **任务与会话（Direct-first）**：`GET /api/tasks`、`GET /api/tasks/:id`、`GET /api/tasks/:id/stream?after=`、`POST /api/tasks/:id/cancel|retry|approval`（整篇写作的稿件，`retry` 可带 `rework` 意见只改几章，或带 `redraw` 只重画指定的图，见 [Direct-first 架构](docs/DIRECT_FIRST_ARCHITECTURE.md)）、`GET /api/conversations/:id`、`GET /api/routing/stats|log`（明细可用 `?traceId=...` 查询）、`GET /api/routing/report`、`GET /api/routing/export`、`POST /api/routing/feedback`
- **认知与会议词典**：`GET /api/cognition`（返回里的 `headerTasteRuleIds` 是未应用任务条件前的全局 Taste 规范 id，顺序与头部一致；设置页据此给没进头部的规范标「未进提示头」；数据文件读不出来时多带 `loadError`，写接口报错）、`POST /api/cognition/memories`、`PATCH/DELETE /api/cognition/memories/:id`、`POST /api/cognition/memories/:id/resolve`、`POST /api/cognition/memories/detect|preview|commit`、`PUT /api/cognition/soul`、`POST /api/cognition/soul/proposals/:id/decide`、`POST /api/cognition/taste`、`PATCH/DELETE /api/cognition/taste/:id`、`POST /api/cognition/taste/from-compare`、`POST /api/cognition/taste/candidates/:id/decide`、`GET /api/cognition/writing-style`、`POST /api/cognition/writing-style`、`POST /api/meeting/preprocess`、`GET /api/meeting/glossary`、`POST /api/meeting/glossary/entries`、`PATCH/DELETE /api/meeting/glossary/entries/:id`、`POST /api/meeting/glossary/entries/:id/confirm|move`、`POST /api/meeting/glossary/customers`、`PATCH/DELETE /api/meeting/glossary/customers/:id`
- **模型网关、DAG、技能与工具**：`GET /api/gateway/providers`、`POST /api/gateway/thinking`、`POST /api/gateway/keys`、`GET/POST /api/dags`、`PUT/PATCH/DELETE /api/dags/:id`、`POST /api/dags/dedupe`、`GET/PUT /api/workspace/prefs`、`GET /api/skills`、`PUT/PATCH/DELETE /api/skills/:id`、`POST /api/skills/install|import-sh|create-and-test|dedupe`、`GET /api/tools`、`PUT/PATCH/DELETE /api/tools/:id`

---

## 延伸阅读与架构文档索引

- **[`docs/DESIGN_CHARTER.md`](docs/DESIGN_CHARTER.md)**（**总纲**）：设计宪章，一页写清已落实的设计原则、理由与细则出处；其余设计文档都是它的展开。

### 1. 制造工作桌面（G-UI）与安全边界
- **[`docs/DESKTOP_ARCHITECTURE_PRINCIPLES.md`](docs/DESKTOP_ARCHITECTURE_PRINCIPLES.md)**（**核心必读**）：设计原则、推荐模式（Patterns）、严禁反模式（Anti-Patterns）、设计态 vs 运行态会话对比、员工自建桌面风险控制，以及三端 Token 映射与用户态业务子集引导方案。
- **[`docs/OPERATIONS_DESKTOP_SPEC.md`](docs/OPERATIONS_DESKTOP_SPEC.md)**：制造运营工作桌面的顶层业务场景与需求规格说明书。
- **[`docs/OPERATIONS_DESKTOP_DESIGN.md`](docs/OPERATIONS_DESKTOP_DESIGN.md)**：G-UI 工作桌面端到端技术设计、声明式渲染与读取协议、服务端三重门禁及 Phase 2 预留契约。
- **[`docs/DESKTOP_LAYOUT_SPEC.md`](docs/DESKTOP_LAYOUT_SPEC.md)**：声明式桌面（布局清单）**设计草案，尚未实现**：去掉模型自由写页面，改由宿主按清单渲染；含删除清单、宪章修改要点与分步实施。
- **[`docs/DESKTOP_DATA_GOAL_COMPONENT_SPEC.md`](docs/DESKTOP_DATA_GOAL_COMPONENT_SPEC.md)**：数据源×设计目标×可用组件拉通契约与需求规划**（设计草案，尚未实现）**：含字段语义角色、组件资格矩阵、结构化设计目标、三向对齐账本、会话→设计无损手递的类型草案与分期验收。

### 2. World Protocol 与外部系统接入（MES / QMS / ERP）
- **[`docs/WORLD_PROTOCOL.md`](docs/WORLD_PROTOCOL.md)**：AgentPod 与外部世界服务之间的 MCP 规范性协议契约。
- **[`docs/WORLD_ADAPTER.md`](docs/WORLD_ADAPTER.md)**：外部系统接入层设计（stdio / Streamable HTTP 传输、策略收窄与一致性检查）。
- **[`docs/WORLD_CARD_V1_1.md`](docs/WORLD_CARD_V1_1.md)** & **[`docs/WORLD_CARD_V1_2.md`](docs/WORLD_CARD_V1_2.md)**：世界能力卡片结构、`world.describe` 与命名查询 `world.query` 规范。
- **[`docs/WORLD_GAP_LEDGER.md`](docs/WORLD_GAP_LEDGER.md)**：外部数据源或接口缺失时的缺口账本设计。
- **[`docs/FEATURE_MAP.md`](docs/FEATURE_MAP.md)**：功能地图。每个功能对应的代码、自动测试与验证等级（A 自动测试 / B 实测 / C 未验证），以及没有专门测试的模块。
- **[`docs/MOM_MCP_GAP.md`](docs/MOM_MCP_GAP.md)**：MOM-MCP 对接缺口（时点快照，含基线提交、实测结果、双方各自的缺口）。
- **[`docs/FMEA_EVIDENCE_CHECK.md`](docs/FMEA_EVIDENCE_CHECK.md)**：FMEA 频度评分与现场发生次数的核对：文件格式、判定规则和限制。
- **[`docs/SHIFT_ATTAINMENT_SCENARIO.md`](docs/SHIFT_ATTAINMENT_SCENARIO.md)**：生产运行分析首个场景“班次达成偏差”（服务端、资产中心界面和会话叙述已实现，只用假世界验证）：固定读取步骤、服务端门禁、结论分类与来源侧风险。
- **[`docs/DEPLOYMENT_STEPS.md`](docs/DEPLOYMENT_STEPS.md)**：AgentPod 与 MOM-MCP 配套部署的步骤，含备份、验证和回滚。
- **[`docs/DEPLOYMENT_TEST_CHECKLIST.md`](docs/DEPLOYMENT_TEST_CHECKLIST.md)**：**部署 / 验收 Agent 必读**。开发环境里无法验证、需要真实模型、真实 MOM-MCP、Cloudflare 或真实浏览器的待测试项。

### 3. 执行引擎、总体演化与访问安全
- **[`docs/DIRECT_FIRST_ARCHITECTURE.md`](docs/DIRECT_FIRST_ARCHITECTURE.md)**：Direct-first 三级执行架构（Direct / Native / Pi）、任务持久化和写入审批设计。
- **[`docs/DESIGN_ARCHITECTURE.md`](docs/DESIGN_ARCHITECTURE.md)**：系统总体设计思路、双层模型路由、上下文分片治理、DAG 状态机、防重算法及 **Memory · Soul · Taste** 演化蓝图。
- **[`docs/AUTH.md`](docs/AUTH.md)**：单用户登录门、密码哈希生成及非回环监听强制鉴权规则。

## Issue 交接检查

每 6 小时和手动运行 Issue handoff 时，#259 的巡检表会列出仍开放的原单、候选关联 PR、交接缺口及独立回链。标题或正文引用同仓 Issue 才能匹配，依赖关系由总控人工确认。巡检表只更新自己的评论，不自动签收或关闭任务。

总控 #259。自 2026-12-19 18:18:44 UTC 起以完成方式关闭的 Issue 均需交接，包括合并 PR 联动关闭的 Issue。历史结案、PR 本身和取消（not_planned）不计入完成。总控还要求计划内 #260–271 全部完成。新增计划任务时同步维护 scripts/issue-handoff.mjs 的 tasks。

### 按任务选择交接格式

总控和 #260–271 使用下方七项完整模板。其他完成任务也可沿用完整模板。以下专项格式保留负责人、日期、证据和自动回填，标题将“已验收”换成表中类型，每个字段按顺序单独写一行，格式为 `- 字段名：实际内容`。例如 `## 交接｜#234｜调查诊断｜Codex｜2026-12-19`。

|类型|适用范围|依次填写|
|---|---|---|
|缺陷修复|#258 或 bug 标签|修复提交或 PR、复现与修复、回归结果、下一步|
|部署验收|#207、#221、#227、#244–246、#254 或部署验收标签|环境与版本、实测结果、证据链接、遗留风险与下一步|
|调查诊断|#234、#251 或调查诊断标签|调查结果、原因与依据、证据链接、后续建议|
|取消|2026-12-19 23:02 UTC 起使用 not_planned 关闭的重复、过期或撤销任务|关闭原因、替代任务或决策链接|

原单编号优先于标签，多个类型标签冲突时使用完整模板。修复提供 SHA、PR 编号或链接。回归结果和实测结果需明确写“通过”，限制放在下一步。调查允许记录故障或未复现。证据和替代依据使用 HTTPS 永久链接。取消需使用取消格式，不计完成、不写成功索引，计划内取消仍阻止总控完成。旧取消记录不追溯。标签变化也触发复核。

### 完整模板

由仓库所有者、组织成员或协作者在原 Issue 发表独立评论。复制以下内容并填完，去掉代码围栏，使用实际编号、负责人及日期。以最后一条对应编号的交接为准。提交栏写提交短 SHA、PR 编号或证据链接，验收栏逐项列命令、预期、实际和“通过”证据。未测项不能报已验收。

~~~md
## 交接｜#编号｜已验收｜负责 Agent｜日期
- 交付成果与使用入口：
- 基线 → 提交 SHA / PR / 合并状态：
- 改动文件、接口版本、配置与兼容影响：
- 验收逐条：
- 环境与数据：
- 风险、未完成项、阻塞责任方与回退步骤：
- 下一位 Agent：
~~~

工作流合入默认分支后运行。关闭后自动写入或修复总控索引评论，缺交接或回填写入失败会重开并报告。撤回交接、修改回填和重开任务会触发复核。每 6 小时及手动运行可补查被跳过的事件。若 Actions 或 API 不可用，先按待验收处理，恢复后从默认分支手动运行 Issue handoff。检查只验证结构与关联，业务证据须人工复核。撤回工作流可停止自动处理，不删除历史评论。

本地验证用 node --test scripts/issue-handoff.test.mjs。模拟 API 覆盖两个仓库，测试不写真实 Issue。

### 收集会话组件

在含结构化组件的回复下点「加入首页」，或点「选择组件」在成果右栏勾选本次回复或整个会话的组件。首页按顺序追加静态快照，支持拖动、前移、后移、移除与撤销。静态组件选择其他目标只写入组件草稿，可填写对象、窗口和粒度。设计器可查看目标草稿和预览布局，已固化页面不变。

侧栏首行切换会话与工作桌面。「我的桌面」下按桌面展开历史会话，设计按钮可新建或继续设计，专注模式临时收起左栏。搜索（Ctrl/⌘ + K）按两个区域折叠，当前区域优先。桌面浮窗选项支持展开完整面板、把问题带到独立会话草稿，发送前可修改。

需要自动更新时，在「选择组件」中勾选「验证并绑定只读查询」。仅同轮 world_query 完整返回、字段和值可唯一匹配的表格、图表或指标组支持绑定。服务端试读通过后，首页就地展示，已有工作桌面先保存为设计草稿，仅允许该版本已授权的读取操作，布局固化后随版本运行。未勾选、无匹配、历史文件或试算保留快照。

**从会话创建第一个工作桌面**。选择「新桌面 · 组件草稿」，勾选「验证并绑定只读查询」，点击「验证并加入」→「自动布局并创建桌面」。输入桌面名称，调整位置，点击「验证当前布局」，检查读数后点「创建并固化桌面」。只有最后一步复读成功才创建并打开首版。静态快照保留在草稿中。首版只允许凭据对应的只读来源与操作，不开放页面直接调用。后续可从「组件布局」调整并归档旧版。

打开桌面时重读，页面可见时每次完成后等待一分钟再刷新，可暂停、恢复或立即刷新。核验时间与业务截止时间分开显示。默认保留原参数。选择滚动日期后，每次先用原查询获取来源的站点日期，再按站点今天、昨天、近 7 天或近 30 天重读。多日区间含当天和首日。自然日单日期参数支持今天或昨天。快照时间基或无法识别的参数不滚动。来源变化、字段不兼容、结果截断或权限失效时隐藏数值，修复后可重试，契约变化需要重新分析。

POST 同一组件接口时，add 项可携带服务端签发的 binding。传 `{"refresh":true}` 仅读取和核验，不修改修订号。编辑时附带 refreshAfter 可在响应中返回核验结果 live 或问题 issue。GET 不重放动态查询。凭据密钥 `.agentpod_component_key` 首次签发时生成（权限 0600），请妥善保管、单独备份，遗失后需重新分析绑定。

单用户草稿保存在本地 .agentpod_component_drafts.json，包含原始快照和可选的加密查询凭据，请按工作数据保护。历史快照不自动执行查询，不影响运行版本。

登录保护下的 GET /api/desktops/component-draft?target= 返回新桌面草稿。首次固化在同一路径传 base=null、非空 name（最多 64 字符）和下述布局验证参数，改名须重新验证。发布成功返回 desktopId 和 version。已有桌面传入目标 ID，个人首页使用保留目标 `personal:home`。POST 同一路径，传 base、revision 与 add 或 remove。首页还可单独传 order（完整、不重复的原组件 ID 排列），撤销移除可随单项 add 传 insertAt。修订或基础版本冲突返回 409。移除时也必须传入读取草稿时返回的 base，固化前打开的旧标签页需重新读取。每份草稿最多 50 项，单项最多 400000 字节。

**按班历滚动**。在成果栏或拆分后的业务区块中选择兼容的窗口。当前班次和上一班次使用含偏移的起止时间戳，或班次编号加日期。夜班的 shift_date 取开班日期，production_date 按生产日起点归属。本生产日、上一生产日按连续生产日期切换。最近工作日包含当前生产日，前一工作日从昨天开始回溯。时间戳窗口含开始、不含结束。来源必须提供站点投影，或提供可按配置偏移换算的业务截止时间。缺失、配置冲突、跨窗口或来源换线时停止显示受影响的数值。

在 `.agentpod_site_calendar.json` 的对应 sites 条目内配置可选的 workCalendar。周一至周日用 1 至 7 表示。holidays 停工，makeupDays 补班，不能重复指定同一天。未配置工作日历时按每日班表解析班次，不推测法定假期，也不提供工作日选项。

```json
{
  "workCalendar": {
    "weekdays": [1, 2, 3, 4, 5],
    "holidays": ["2026-01-05"],
    "makeupDays": ["2026-01-03"]
  }
}
```

**发布工作桌面布局**。在桌面设计右栏打开「组件 → 布局预览」，也可从运行版「组件布局 → 自动布局」进入。默认整页保留。对已有确认清单、只读绑定与 data-ap-block 占位一一对应的桌面，点「拆为 N 个业务组件」，可独立移动、缩放、固定区块，与会话组件混排。支持的查询可分别设置时间窗口。拆分只使用已确认的指标、表格和图表映射，原页面脚本、导航和筛选不执行。需要这些交互时点「恢复整页」并重新固化。无结构化映射或含写操作的旧桌面保留整页。调整后点「验证当前布局」，检查重读结果，再点「固化为新版本并归档原版」。当前 4、8 或 12 列布局随版本保存，窄屏依次堆叠。静态快照只供预览。移除动态组件同样需要重新固化，后续 HTML 迭代会保留已发布布局并按新权限复核。

组件接口 POST 的 add 项可传 rolling（today、yesterday、7d、30d、currentShift、previousShift、productionDay、previousProductionDay、workday、previousWorkday）。拆分时传 split=true 和 windows（区块 ID 如 block:stat 到班历窗口的映射）。传 layoutAction=verify、base、revision、columns 和 tiles 获取五分钟有效的单次 proof，保持同一布局并改为 layoutAction=publish 携带 proof 再次核验和归档。refresh=true 配合 version 仅读取匹配的运行版本。桌面版本的 composition 保存布局、原始组件及加密绑定，按工作数据保护，刷新结果不写入版本。

仅需保留本机草稿时，选择「自动布局」。使用方向调整按钮、缩放和固定预览结果，取消放弃本次调整。「保留本机布局」按屏幕宽度保存，切换断点前请先保存，不影响运行桌面。

空桌面可用置顶和重复标题的本机会话建议整理。关闭“使用本机会话摘要建议桌面”后不再主动建议。在普通会话输入“帮我创建一个工作桌面”仅整理当前会话。

桌面浮窗可输入“放大趋势图”等指令预览同名草稿组件。业务口径变更会打开隔离设计会话。更新前请重新预览旧客户端生成的候选，基础版本已变化时系统保留原版并拒绝覆盖。

### 站内只读检查（#270）

空会话首页展开「只读检查」，填写带实例标识的来源和无参数 query、已批准的规则编号与版本、间隔（1–1440 分钟）、总查询预算（1–100 次）。默认关闭，主动勾选同意再开始。单用户一次保留一个订阅，替换前请核对。仅在首页打开时每 15 秒核对是否到期，不追补离线期间的次数。停用后可重新授权。带证据追问仅预填输入框。

查询须提供真实业务截止及 data 中的 metric、value、scope、unit、window，匹配规则适用对象。缺字段只给出建议，虚拟时钟、截止过期、来源变更、超时、撤权或预算耗尽暂停。站内显示最近一项，关闭后相同窗口不重复提醒，恢复正常后可再次提醒。仅使用 WorldRegistry.query，不执行外部写入。状态与反馈在工作目录 .agentpod_watch.json，按本机单进程部署，随其他用户数据保护和备份。回退前先停用。

桌面专属会话按来源卡片声明的产出契约（`equipment_overview@2` 或 `equipment_list@2`）找到设备读取，不认操作编号。有总览时用它直接给出的当前状态，读不完整才退回清单，状态留空并写明原因。来源更换后，要先在「资产与能力 → 接入管理 → 外部世界与业务域管理」里确认变化，才会读取当前状态。总览要求必填条件时不替用户猜，改用清单。仿真与实时来源走同一条路径，仿真数据在时间后写明“（仿真）”。设计会话支持“别放 OEE”等明确排除，只有明确恢复才能加回。

设计历史裁剪保留用户原话。预算按设置里填写的模型上下文窗口计算，未填且服务未自报时按 32768。若保留后仍超出，本轮不发模型请求，保留旧规格和修订号。接 MOM-MCP 标准五域来源并使用云端模型时，请填写实际窗口。

独立工艺图复用 World 只读查询和 SVG 关系布局，正式批准路线和线束仿真分别核验。见[接入验收清单](docs/DEPLOYMENT_TEST_CHECKLIST.md#已批准-svg-工艺路线现场核验)及 scripts/check-process-route.ts。

Native 长附件按需搜索使用本轮内存索引。页码匹配解析标题，其他查询结合标题、完整短语和 BM25 词项排序。结果仅用于选择阅读批次，全文审阅仍顺序遍历。

普通问答在未读取业务记录就回答“暂无产量数据”等情况时，最多提醒模型补查一次。没读到数据却给出产量、百分比等数值时同样提醒一次，仍不查就不显示这些数字；提问或历史里可能有依据、或只读到一部分时，保留回答并在前面标明未核实。空查询的时间窗超过来源业务截止时，提示核对同源时间，不自动平移用户指定的日期。详见 [World 协议](docs/WORLD_PROTOCOL.md)。

普通问答对结构化序列保留完整点列用于图表，模型接收统计摘要。第二阶段验证脚本 `scripts/verify-spc-live.mjs` 的执行与隐私要求见 [部署验收清单](docs/DEPLOYMENT_TEST_CHECKLIST.md)。

普通问答遇到混合规格或不可比样本时，要求模型说明指标限制并避免跨口径估算。完成前端构建后，安装可选测试依赖 `npm install --no-save --package-lock=false playwright-core@1.66.1`，可用 `node scripts/verify-series-render.mjs` 在本机 Chromium（默认 `/usr/bin/chromium`，其他位置用 `CHROME_BIN` 指定）验证双图、控制线和异常点。
