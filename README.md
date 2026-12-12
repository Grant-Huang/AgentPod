# AgentPod · 多模态智能体工作台 (SheetFlow A2UI)

> **Direct-first 三级执行 · 双层模型网关 · 多表 Excel→SQLite 沙盒 · A2UI 声明式图表 · 多格式文档精读 · A/B 模型对比 · 可执行 DAG 状态机 · 防重治理**

AgentPod（项目模板标识 `SheetFlow A2UI`）是一个面向个人与专业知识工作者的全栈智能体工作桌面。系统围绕**“轻量小模型承担 80% 常规调度与执行，强推理大模型承担关键核验、熔断兜底与统稿收口”**的架构理念构建，集成了数据问答、多格式文档精读、Tavily 实时联网搜索、可下载文件工坊、A/B 模型盲测对比以及可持久化编辑的 Skills / Tools / DAG 工作流引擎。

---

## 核心特性

### 1. 双层模型路由与熔断升级网关 (`server/gateway.ts`)
- **双档分级**：所有执行与工具仅声明 `lightweight` 或 `escalation` 档位，严禁在业务代码或 DAG 节点中硬编码具体模型 ID。
- **Thinking 强度分离**：轻量小模型固定配置 `minimal/low` thinking 以换取低延迟与低 Token 消耗；强推理升级档启用 `high` thinking 处理复杂逻辑、红蓝批判与统稿。
- **确定性熔断升级**：当 `run_sql` 连续报错达到 `sqlErrorThreshold`、单轮工具步数耗尽 `maxSteps` 或小模型端点异常时，自动将上下文摘要与错误轨迹平滑交接给强推理层兜底。
- **多厂商统一适配**：原生支持 Google Gemini（`@google/genai`），并通过 OpenAI 兼容协议无缝切换 Groq、NVIDIA NIM、OpenRouter、**智谱 GLM（大陆版）、DeepSeek、MiniMax（大陆版）**、本地模型（Ollama / vLLM / LM Studio）及自定义端点。
- **Thinking 强度可配置**：统一等级 off/low/medium/high/max，轻量档默认关闭、重推理档默认 high；各模型的实际请求参数由 `server/model-capabilities.json` 声明（可用 `.agentpod_model_overrides.json` 覆盖），不支持的等级自动就近降级，未收录的模型不下发任何思考参数。
- **本地模型分档地址**：轻量档与升级档可指向不同端口（`LOCAL_LLM_LIGHTWEIGHT_BASE_URL` / `LOCAL_LLM_ESCALATION_BASE_URL`，未设置时回退 `LOCAL_LLM_BASE_URL`，再回退内置默认：轻量 `8201` / 重推理 `8200`）；**全局默认模型即为本地 Qwen**：轻量档 `qwen3.8-9b`、重推理档 `qwen4-35b-a3b`；浏览器里已保存过设置的用户沿用原设置，可在「模型网关」页签点击恢复默认。
- **OpenAI 兼容端点兼容性处理**：发送工具定义前将 Gemini 风格的大写 schema `type`（如 `OBJECT`）规范化为标准小写；本地 provider 不再把 Base URL 当作 API Key，仅在设置 `LOCAL_LLM_API_KEY` 时才发送 `Authorization`；MiniMax 的 `<think>` 推理内容被分离/剥离。

### 2. 多工作表 Excel→SQLite 分析与 A2UI 联动看板 (`server/excelToSql.ts`)
- 上传 `.xlsx/.xls` 后，每个工作表自动转为内存 SQLite 关系表，并提取结构化列画像与样本行。
- 模型通过 `run_sql` 执行严格只读的 `SELECT / WITH` 聚合及多表 `JOIN` 查询，杜绝数字幻觉。
- 通过 `emit_report_ui`（或嵌入式代码块）在对话流中直接渲染 **12 列 Bento 组合看板**，支持 `bar`、`horizontal_bar`、`stacked_bar`、`combo`（柱折双轴）、`line`、`area`、`pie`、`scatter`、`radar`、`funnel` 共 10 种专业图表，支持点击下钻联动与全宽经营洞察卡片。

### 3. 多格式文档深度解析与交叉问答 (`server/docParser.ts`)
- 支持解析 `.txt`、`.md`、`.docx`、`.pptx`、`.pdf`、`.csv`、`.json`、`.html`，并提供上下文抽屉支持**在线审阅、编辑文本与手动新增片段**。
  - **PDF**：读取文本层并按「### 第 N 页」分块。**不做 OCR**：扫描件/纯图片 PDF、加密 PDF、损坏文件都会明确报错，不会返回空内容。
- 针对大文档自动启用分片相关性检索与字符预算控制，避免重复轮次把整本长文档全量塞入 Prompt 造成 Token 暴涨；支持文档间对比矩阵以及文档与 Excel 数据的交叉核验。
- **按格式溯源**：技能指令按格式规定出处写法——PDF 引用页码，DOCX / Markdown 引用标题，TXT 摘录原文短句，JSON 引用 JSONPath；只引用解析文本里真实存在的锚点。已知的解析限制会在指令里如实告知模型：DOCX 标题层级不保留、表格按单元格拆段（行列关系丢失）；PDF 无 OCR、表格被压成文字行；只注入了片段或已截断时，结论限定在已注入范围，JSON 的计数/求和/占比不给确定数字。

### 4. Tavily 联网检索与小模型摘要 (`server/gateway.ts`)
- `web_search` 接入 Tavily Search API 获取实时新闻与公开网页正文，随后由系统配置的轻量小模型提炼带 `[1]`、`[2]` 编号与可点击外链的结构化简报。
- **时效控制**：`web_search` 支持 `topic`（`general` / `news` / `finance`）、`time_range`（`day` / `week` / `month` / `year`）与域名限定。模型未显式传参时，按检索词与用户原话推断（"今日"→近 1 天等）；**文档、手册、论文类问题不自动加时间过滤**——`time_range` 按发布日期过滤，会丢掉发布日期较旧的官方文档。带时间窗口无结果时自动放宽一次并在轨迹中如实标注。
- **新闻链路省调用**：新闻工作流直接把带 `[n]` 编号、站点与发布时间的原始片段交给回答步骤，一次完成筛选、摘要与引用，不再单独跑一次摘要模型；DAG 研究员、技能导入等其他调用方仍使用"检索 + 轻量摘要"。
- **运行时日期**：系统提示会注入服务端当前日期（时区取 `AGENTPOD_TIMEZONE`，缺省为服务器本地时区），避免模型凭印象编造年月。
- **限流与回退**：OpenAI 兼容通道遇到 429 时按 `Retry-After`（或错误正文里的 "try again in …"）原地等待并重试，等待超过 20 秒才升级强模型；若升级模型本身不可用（如已下线返回 404），回退到轻量模型完成本轮回答。

### 5. 多格式产物工坊 (`server/artifacts.ts`)
- 支持调用 `create_artifact` 在服务端真实打包生成并预览/下载四类产物：
  - **Markdown (`.md`)**：自动排版元信息、对比表格、Mermaid 架构/流程图与检查清单。
  - **自包含交互式 HTML5 (`.html`)**：零外部失效依赖的单文件应用，内置联动控件、动态图表与导出按钮，支持弹窗实时预览。
  - **Word (`.docx`)** & **PowerPoint (`.pptx`)**：基于 `docx` 与 `pptxgenjs` 编译生成结构化标准办公文档。

### 6. A/B 模型对比会话 (`src/components/CompareConfigModal.tsx`)
- 点击侧边栏「**新建对比会话**」，即可在同一输入上下文与工具链中并排对比 **组合 A（系统默认配置）** 与 **组合 B（自定义轻量/强模型配对）**。
- Thinking 策略直接复用系统规范，输出区支持等宽分栏与单栏聚焦切换，直观评估输出质量、响应耗时与 Token 成本。
- **评测模型分析**（`server/judge.ts`、`src/components/AbJudgeModal.tsx`）：对比结果下方点「评测」，在弹窗里从模型网关列表选一个评测模型（与 A/B 任一方相同时会二次确认），对两侧**最终输出 + 过程日志**做核实与打分。
  - **核实幻觉**：先做不依赖模型的机检（输出里的具体数字能否在 SQL/检索来源里找到出处；已载入数据却没取数就报数字会被标红），再由评测模型逐条核实关键断言（有证据 / 无出处 / 与日志相悖 / 无法核实）。
  - **结构化指标**（`src/shared/judge.ts`，权重合计 100）：事实与数据可信度 35、过程证据支撑 25（两项合计 60）、完整度与洞察深度 15、任务契合度 10、结构与可读性 8、过程效率 7。总分与胜负由服务端按权重重算；无证据作答的一侧不会被判单独胜出。机检按“完整数字”核对输出中的数字是否出现在过程日志里（不会把 25 误认为出现在 2025 中）。**评测只针对被点击的那一轮**，不会把前几轮的输出与日志当作证据。
  - **对照开关**：新建/修改对比会话时，可让组合 B「不注入技能指令」（路由与工具集不变，只去掉技能的指令文本）和/或「不走 DAG 状态机」。想单独验证技能或 DAG 的作用时，把 B 的模型配成与 A 相同、只开开关即可。评测材料会带上两侧命中的技能，并自动写出"两侧差异"；若模型也不同，会标明差异不止一个、结论不可归因。
  - **换位复评**（默认开，可在弹窗关闭）：把 A/B 顺序对调再评一次，排除评测模型的位置偏好。两次一致则保持结论；一次判胜负一次判平局，置信度最高给「中」；两次结论相反则判平局并提示换评测模型。分项取两次平均；评语、断言核实只采用第一次。代价是评测调用和 Token 约翻倍。
  - 评测时两侧身份匿名，不含模型名。核实只对照过程日志里的内部证据，不联网查证外部事实。报告独立于 Taste，只有你点「填入偏好」才会预填下方的偏好选择。

### 7. 可执行 DAG 状态机与预算控制 (`server/dagEngine.ts`)
- 内置 4 套开箱即用 DAG 工作流，支持在系统设置「工作流 DAG」页签或直接在对话中通过 `create_dag` / `update_dag` 工具创建、修改与持久化：
  1. **先规划大纲与字数区间 · 分步写作状态机**：`Planner 规划大纲与字数区间 → SectionWriter 分节生成 → BudgetTracker 确定性统计中英混合有效字数并动态重算后续节配额 → Reviewer 强模型统稿去重与收口`
  2. **多源联网调研与交叉核验工作流**：`Planner → Researcher (Tavily) → Verifier (强模型核验冲突) → Synthesizer`
  3. **多表指标诊断与数据故事流水线**：`Planner → Researcher (SQL) → BudgetTracker (完备性校验) → Reviewer`
  4. **方案起草 → 红蓝对抗批判 → 终审修订 DAG**：`Planner → SectionWriter → Verifier (红军挑刺) → Reviewer (蓝军加固)`

### 8. 技能中心、工具定制与防重治理 (`server/skills.ts`, `server/governance.ts`)
- **Tool 与 Skill 持久化定制**：所有内置与自定义 Tools、Skills 及 DAG 均可在设置中心或对话中修改更新，并持久化到本地 JSON 覆盖层（内置项支持一键还原默认）。支持从 `skills.sh` 解析导入开源技能，以及由强模型自主编写并试跑测试用例。
- **防重与冲突治理**：通过 `findConflictMatch` 检测 `ID 相同`、`规范化名称碰撞` 与 `触发词高度重叠（重叠数 >= 2 且 Jaccard >= 0.45 或包含度 >= 0.65）`。工作区全局支持三种冲突策略：`replace`（自动覆盖替换，默认）、`block`（拦截提醒并引导调用更新接口）与 `create_copy`（保留副本并追加编号），并提供一键去重合并按钮。冲突策略在「工作台系统设置 → 全局设置」页切换；「工作流 DAG」与「技能中心」页的结构一致（已安装与调整 / 新建），去重合并按钮各自在页内右上角。

---

### 9. Direct-first 三级执行架构（`server/exec/`）
- 所有消息先进入 **Direct**：简单问答单次模型调用直接完成（不创建任务、不启动 Agent）；工具/业务类交给 **Native Agent**（复用现有 harness）；复杂自主执行（开发、构建测试、多步骤自主研究）交给 **Pi Agent**。
- **Pi Agent**：接入官方 Pi SDK（`@earendil-works/pi-coding-agent`，可选依赖，Node ≥ 22.19）。每任务独立临时工作目录 + 路径约束；可选 Docker 沙箱执行 bash/Python（`AGENTPOD_PI_SANDBOX=docker`）；任务产出文件自动登记为可下载产物。SDK 不可用时自动降级为 Native 并如实告知。
- Native 步数预算耗尽时可携带交接摘要升级到 Pi；写类操作（改生产参数、取消订单、控制设备）进入 **待审批** 状态，批准前不执行。
- Conversation 与 Execution 状态分离，后台任务异步运行、可取消/重试/审批、断线可按序号回放，结果回流原会话；任务与路由日志落盘，重启后可恢复。详见 [`docs/DIRECT_FIRST_ARCHITECTURE.md`](docs/DIRECT_FIRST_ARCHITECTURE.md)。

---

### 10. 会议纪要流水线 · M0 转写预处理 (`server/meeting/`)
长调研会议转写的确定性预处理，**不调用任何模型**，是后续"分片抽取 → 归并 → 按视角渲染"（M1）的地基。
- **解析与切片**：识别"姓名 时间 + 换行正文""[时间] 姓名：内容""姓名：内容"三种常见转写格式（"姓名："需同名出现多次才认作说话人，避免把"结论：""问题："当成人）；无结构文本按段落切。按发言为单位切片，过长发言才在句末断开，相邻片带少量整发言重叠。所有片的核心区间恰好铺满原文，不丢不重。
- **词典标注**：全局词表 + 按客户隔离的专属词表，命中 ASR 谐音或简称时追加 `⟦原词→标准词⟧`，**标注而非替换**，`stripAnnotations` 可精确还原；只读已确认条目，**待确认词永远不参与**。
- **清单 manifest**：切片范围、说话人、时间范围、词典命中统计，以及告警（上传解析已按 8 万字上限截断、无说话人/时间戳等）。
- 接口：`POST /api/meeting/preprocess`（`{docId, customerId?, maxChunkChars?, overlapChars?, includeText?}`）、`GET /api/meeting/glossary`、`POST /api/meeting/glossary/entries`。词典存于 `.agentpod_glossaries.json`（已加入 `.gitignore`）。管理界面与待确认区的晋升流程在后续阶段做。

### 11. 会议纪要流水线 · M1 抽取 → 归并 → 多视角渲染 (`server/meeting/`)
在 M0 预处理之上，把长调研会转写整理成结构化纪要。载入转写后说"整理这次调研会的纪要"即触发内置 DAG `dag-meeting-minutes`（没有载入文档时不会触发）。
- **分片抽取**（轻量模型，并发 3）：每片独立抽取事实、痛点/兴奋点线索、行动项、分歧、存疑词。每条必须附原文引文，**代码逐字核对**（忽略空白标点）；模型标成"陈述"却对不上原文的，降级为"推测"并标记。
- **归并**（强模型，代码兜底）：模型只负责"哪些条目是同一件事"。引用的条目 id 必须真实存在、同一条只入一个簇；模型漏掉的条目由代码补成单条簇，不丢信息。簇强度（跨片段次数、已核对引文数）由代码统计。
- **行动项强校验**：负责人只能来自参会说话人或原文点名，"相关人员/团队/待定"等一律改成"待认领"；缺交付物/依赖/时间的标"未闭环"。第 6 节行动项表与"未闭环分歧"由代码生成，模型不参与。
- **视角渲染**（强模型）：`presales`（售前/产品：痛点与 ROI）、`arch`（交付/架构：数据源、接口、脏数据）、`both`（两份，共用一张行动项表）。只加载被选中的视角块。提问里写明视角（"按售前视角"）优先，否则用工作区偏好 `meetingLens`（`PUT /api/workspace/prefs`，默认 `both`）。
- **模板单一来源**：章节模板、视角块、行动项规则都在内置技能「长调研会议纪要（多视角）」里（`<lens id="presales|arch">` 包裹），可在技能管理里改写；改过就用改过的，缺视角块时回退到内置默认。
- **可核查输出**：正文每个结论标 `〔F3〕` 指向事实簇；渲染后代码检查编号，不存在的会在文末标出；附录"证据索引"列出被引用簇的原文引文，带 ✓（已核对）/ ✗（未核对）。
- **诚实边界**：情绪只作"文本线索"（重复提及、主动举例、耗时抱怨），不声称识别语气；没有说话人时负责人全部"待认领"；转写超过 8 万字被上传阶段截断时，在纪要顶部提示尾部缺失；单片抽取失败会列出片段编号，不让整份作废。
- **词典回写**：纪要里的存疑词/新术语（ASR 谐音、新系统/术语）会写入词典「待确认区」（只增不改；已知词与别名跳过；带出处会议与原话）。待确认条目**不参与标注**，所以模型认错词也不会污染下一次任务。
- **尚未做**（后续阶段）：脚本/并发节点等通用 DAG 引擎能力（M3）。

### 12. 会议词典管理界面 · M2 (`设置 → 会议词典`)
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
- **内置示例：长文档分段精读**（`dag-long-doc-digest`）：脚本切段 → 并发摘要 → 强模型汇总。对话路径只看文档的"按需片段"，这个 DAG 才覆盖全文（上传上限 8 万字）。**仅在**文档总字数超过 1.2 万字、且提问明确要"全文/整份/通读/精读/逐段"类总结时自动触发（"总结这份文档"这类泛泛说法不触发，避免每次长文档问答都多出十几次模型调用）。
- **未迁移**：会议纪要 DAG 仍由 `meeting/pipeline.ts` 专用流水线执行（它的归并、校验、渲染是专用逻辑，已有完整测试），没有改写成通用节点。

## 系统架构概览

```mermaid
flowchart TB
    UI["React 19 工作台 UI<br/>单会话 / A-B 对比会话 / Context 抽屉 / 统一设置中心 / 任务状态条"] -->|SSE / REST| API["Express 服务端 (server.ts, PORT 默认 3000)"]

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
    Tools --> Art["产物编译 .md/.html/.docx/.pptx (artifacts.ts)"]
```

---

## 快速开始

### 环境要求
- Node.js `>= 20`（启用 Pi Agent 需 `>= 22.19`；未满足时自动降级为 Native）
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

> **监听与登录**：服务默认只监听本机（`127.0.0.1`），本机开发不需要登录。要对外访问（容器、局域网、Cloudflare Tunnel 等），必须先配置登录——监听非本机地址却没配登录时，服务会拒绝启动。运行 `npm run auth:hash` 生成凭据，详见 [docs/AUTH.md](docs/AUTH.md)。

### 构建与校验命令

```bash
npm run lint     # TypeScript 类型检查 (tsc --noEmit)
npm test         # Direct-first 路由/任务/端到端测试 (tsx --test)
npm run auth:hash # 生成登录凭据（见 docs/AUTH.md）
npm run build    # 前端 Vite 生产打包 (dist/)
npm run start    # 生产模式运行 server.ts
```

---

## 密钥与环境变量配置

环境变量参考 [`.env.example`](.env.example)：

| 变量名 | 用途 | 配置位置 |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | Google Gemini 内置网关密钥 | 仅服务端环境变量（AI Studio 中在项目 **Settings > Secrets** 配置），不在前端 UI 展示或编辑 |
| `TAVILY_API_KEY` | `web_search` 实时联网搜索密钥 | 环境变量 或 应用内「**设置 > 密钥与连接**」 |
| `GROQ_API_KEY` | Groq Cloud 模型网关密钥 | 环境变量 或 应用内「**设置 > 密钥与连接**」 |
| `NVIDIA_API_KEY` | NVIDIA NIM 模型网关密钥 | 环境变量 或 应用内「**设置 > 密钥与连接**」 |
| `OPENROUTER_API_KEY` | OpenRouter 聚合网关密钥 | 环境变量 或 应用内「**设置 > 密钥与连接**」 |
| `ZHIPU_API_KEY` | 智谱 GLM（大陆版，`open.bigmodel.cn`）密钥 | 环境变量 或 应用内「**设置 > 密钥与连接**」 |
| `DEEPSEEK_API_KEY` | DeepSeek（`api.deepseek.com`）密钥 | 环境变量 或 应用内「**设置 > 密钥与连接**」 |
| `MINIMAX_API_KEY` | MiniMax 大陆版（`api.minimaxi.com`）密钥 | 环境变量 或 应用内「**设置 > 密钥与连接**」 |
| `CUSTOM_LLM_API_KEY` | 自定义 OpenAI 兼容端点 Bearer Token | 仅服务端环境变量（不再提供 UI 入口） |
| `LOCAL_LLM_LIGHTWEIGHT_BASE_URL` | 本地**轻量档**推理地址（未设置时回退 `LOCAL_LLM_BASE_URL`，再回退 `http://localhost:8201/v1`） | 环境变量 或「模型网关」页签自定义 Base URL |
| `LOCAL_LLM_ESCALATION_BASE_URL` | 本地**升级档（重推理）**推理地址（未设置时回退 `LOCAL_LLM_BASE_URL`，再回退 `http://localhost:8200/v1`） | 环境变量 或「模型网关」页签自定义 Base URL |
| `LOCAL_LLM_BASE_URL` | 本地推理的通用默认地址（默认 `http://localhost:11434/v1`） | 环境变量 或「模型网关」页签自定义 Base URL |
| `LOCAL_LLM_API_KEY` | 仅严格模式的本地服务（如要求 Bearer 的 vLLM）；不设则不发送 Authorization | 环境变量 |
| `PORT` | 服务监听端口（默认 `3000`） | 环境变量 |
| `AGENTPOD_DIRECT_FIRST` | 设为 `0` 回退到原单体 harness（默认启用 Direct-first） | 环境变量 |
| `AGENTPOD_NATIVE_MAX_TOKENS` / `AGENTPOD_NATIVE_TIMEOUT_MS` | Native 任务 Token / 超时预算 | 环境变量 |
| `AGENTPOD_PI_MAX_TOKENS` / `AGENTPOD_PI_TIMEOUT_MS` | Pi 任务 Token / 超时预算 | 环境变量 |
| `AGENTPOD_PI_ENABLED` | 设为 `0` 禁用 Pi（路由到 Pi 的请求降级为 Native） | 环境变量 |
| `AGENTPOD_PI_SANDBOX` | 设为 `docker` 启用 Docker 沙箱（`AGENTPOD_PI_SANDBOX_IMAGE` / `AGENTPOD_PI_SANDBOX_NETWORK` 可调镜像与网络） | 环境变量 |
| `AGENTPOD_PI_ENABLE_BASH` | 设为 `1` 在**宿主**启用 Pi bash（无沙箱时不安全，默认关闭） | 环境变量 |
| `AGENTPOD_TASKS_FILE` | 任务持久化文件路径（空字符串表示不持久化） | 环境变量 |
| `APP_URL` | 应用外部访问地址 | 环境变量 |

> **说明**：`GEMINI_API_KEY` 与 `CUSTOM_LLM_API_KEY` 已从「密钥与连接」页签移除，仅从服务端环境变量读取；此前在界面保存过的自定义端点 Key 不再生效，请改用环境变量。

> **提示**：在「设置 > 模型网关」页签中，每个模型档位卡片旁均提供直达「密钥与连接」页签的快捷跳转按钮。

---

## 项目目录与持久化文件

```text
├── server.ts                  # Express 入口、SSE 流式接口、CRUD API 与 Vite 中间件挂载
├── server/
│   ├── gateway.ts             # 双层模型调用、Thinking 控制、Tavily 检索、运行时密钥存储
│   ├── exec/                  # Direct-first 三级执行：orchestrator / router / direct / tasks / runners / piRunner / confine / dockerSandbox 等
│   ├── harness.ts             # 意图路由、多轮 Tool Loop、失败熔断升级、DAG/Skill 编排入口
│   ├── dagEngine.ts           # DAG 状态机引擎、BudgetTracker 预算重算、LLM 编译与防重持久化
│   ├── governance.ts          # 工作区防重策略、名称规范化、触发词碰撞检测算法
│   ├── skills.ts              # 内置/自定义 Skills 与 Tools 管理、skills.sh 导入与试跑测试
│   ├── excelToSql.ts          # Excel 多表转 sql.js SQLite 沙盒与只读查询校核
│   ├── docParser.ts           # 多格式文档解析、正文编辑与片段检索
│   └── artifacts.ts           # MD / 交互式 HTML / DOCX / PPTX 生成与内存下载缓存
├── tests/                     # node:test 测试（路由/任务/Pi/沙箱/网关，含假 OpenAI 兼容服务）
├── src/
│   ├── shared/types.ts        # 前后端共享 TypeScript 类型定义与默认网关配置
│   ├── App.tsx                # 主工作区、单/对比会话调度、SSE 事件解析与流式状态机
│   └── components/
│       ├── A2UISurfaceRenderer.tsx  # 12 列 Bento 网格与 10 种 Recharts 图表渲染
│       ├── ArtifactCard.tsx         # 产物卡片与 HTML/MD 模态预览
│       ├── CompareConfigModal.tsx   # A/B 对比会话模型 B 配置弹窗
│       ├── AbJudgeModal.tsx         # A/B 评测模型弹窗（选评测模型 + 结构化报告）
│       ├── ContextDrawer.tsx        # 数据表 Schema 备注、文档正文编辑与会话上下文配置
│       ├── UnifiedSettingsModal.tsx # 统一设置中心（网关/密钥/DAG/技能/工具）
│       ├── ChatHistorySidebar.tsx   # 会话列表、置顶/归档与 Token 统计
│       └── MermaidBlock.tsx         # Mermaid 图表实时渲染
└── docs/
    ├── DIRECT_FIRST_ARCHITECTURE.md # Direct-first 三级执行架构实现说明
    └── DESIGN_ARCHITECTURE.md # 完整设计思路与架构演化文档（含 Memory / Soul / Taste 蓝图）
```

### 运行时本地持久化文件（已加入 `.gitignore`，不入库）
- `.agentpod_runtime_keys.json`：UI 中保存的外部模型与 Tavily 密钥
- `.agentpod_workspace_prefs.json`：工作区防重策略等全局偏好（默认 `conflictPolicy: "replace"`）
- `.agentpod_dags.json`：自定义 DAG 与对内置 DAG 的覆盖/启用状态
- `.sheetflow_custom_skills.json`：自定义技能、`skills.sh` 导入技能与内置技能启用/覆盖状态
- `.agentpod_custom_tools.json`：内置工具的启用状态、名称/描述/测试提示覆盖层
- `.agentpod_model_overrides.json`：（可选）模型 thinking 能力声明的本地覆盖
- `.agentpod_tasks.json`：Direct-first 后台任务记录（重启后未完成任务标记为中断，可重试）

---

## 核心 API 速览

- **对话与会话**：`POST /api/chat/stream`（SSE 流式执行）、`POST /api/session/summarize-title`
- **数据与文档**：`POST /api/workbook/upload`、`POST /api/workbook/sample`、`POST /api/sql/query`、`POST /api/document/upload`、`GET/PUT /api/document/:id`、`POST /api/document/manual`、`POST /api/upload/raw`
- **产物下载**：`GET /api/artifacts/:id/download`
- **任务与会话（Direct-first）**：`GET /api/tasks`、`GET /api/tasks/:id`、`GET /api/tasks/:id/stream?after=`、`POST /api/tasks/:id/cancel|retry|approval`、`GET /api/conversations/:id`、`GET /api/routing/stats|log`；`POST /api/chat/stream` 新增可选字段 `conversationId` / `messageId`（幂等）/ `detach`
- **模型网关与密钥**：`GET /api/gateway/providers`、`POST /api/gateway/keys`
- **工作流 DAG 与防重治理**：`GET/POST /api/dags`、`PUT/PATCH/DELETE /api/dags/:id`、`POST /api/dags/dedupe`、`GET/PUT /api/workspace/prefs`
- **技能与工具中心**：`GET /api/skills`、`POST /api/skills/install`、`POST /api/skills/import-sh`、`POST /api/skills/create-and-test`、`PUT/PATCH/DELETE /api/skills/:id`、`POST /api/skills/dedupe`、`GET /api/tools`、`PUT/PATCH/DELETE /api/tools/:id`

---

## 延伸阅读

- **Direct-first 执行架构实现说明**：[`docs/DIRECT_FIRST_ARCHITECTURE.md`](docs/DIRECT_FIRST_ARCHITECTURE.md)
- **完整设计思路与架构文档**：[`docs/DESIGN_ARCHITECTURE.md`](docs/DESIGN_ARCHITECTURE.md)
  - 含 Direct-first 三级执行架构章节；深入阐述双层模型与 Token 成本优化决策、上下文分片治理、DAG + BudgetTracker 状态机设计、防重算法实现细节，以及下一阶段的 **Memory · Soul · Taste** 认知体系演化蓝图。
