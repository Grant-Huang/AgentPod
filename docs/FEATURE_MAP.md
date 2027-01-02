# AgentPod 功能地图（Feature Map）

**版本与核验历史**　见 `server/exec/documentVersions.ts`、`server/exec/reviewHistory.ts`，覆盖全文汇总及交付核验。回归见 `tests/semantic-history.test.ts`、`tests/semantic-quality.test.ts`。用 [离线评测](../datasets/semantic/README.md) 重评同源 HTML 与运行记录。

**文档交付前事实核验**　见 `server/exec/factReview.ts`、`server/harness/factDelivery.ts`。Native 文本回答、分章写作、文件工具文本字段共用原文检索、疑点补读和引文校验。回归见 `tests/fact-review.test.ts` 和 `tests/answer-notes.test.ts`（核对说明集中写在回答末尾），本地模型联调见 `scripts/fact-review-live.mjs`。

**语义保真与纠偏**　见 `server/exec/semanticEvidence.ts`、`server/exec/semanticReview.ts`。原文属性和纠偏位置随附件证据存储。Native 复用核验预算和事件，按证据支持关系修正正文。会议事实在归并前按已核引文检查限定条件。回归见 `tests/semantic-fidelity.test.ts` 和 `tests/reading-delivery.test.ts`。

**观点时序和报告一致性**　见 `server/exec/reportContinuity.ts` 与 `tests/report-continuity.test.ts`。在同一资料内按澄清原句和前后证据核对先后，低置信度时保留原文顺序。局部恢复仅回填唯一候选原句。HTML 对照实际环节数和明确枚举检查首尾。

**网站文档来源**　普通会话识别紧接中文提问的文档链接、按目录选页补读、报告抓取错误并清除无正文的普通会话入口、保存完整解析正文和目录快照、续读时检查目录缺口和正文批次。两种章节写作路径通过 `server/exec/chapterReading.ts` 按主题回查原文。见 `server/exec/documentSite.ts`、`server/exec/publicDocs.ts` 和 `tests/document-site.test.ts`。Python 官方教程经代理取页、本地 Qwen2.5-1.5B 实测选批与断点恢复。模型动作、原文段号与进度复核回归见 `tests/doc-skill.test.ts`、`tests/pdf-reading.test.ts`。部署网络直连、线上模型及 Tavily 待验收。

**YouTube 会话素材**　见 server/exec/youtube.ts 和 server/exec/orchestrator.ts。Native 与 Pi 共用字幕文档。带时间戳的字幕全文作为文档输入，可用于问答、复杂分析和分章写作。Native 按任务执行阅读和写作，工具循环与 Pi 在用户消息中引用全文，仍受模型上下文窗口限制。回归见 tests/youtube.test.ts，真实外网待验收。
**Native 普通问答上下文**　`server/harness/contextBudget.ts` 负责请求副本和预算预检。模拟回放见 `tests/context-budget.test.ts`，本地假模型与 stdio 假世界联测见 `tests/world-query-harness.test.ts`。真实 GLM 与 MOM-MCP 联调待验收。
**新会话快捷开始**　`src/components/session/WelcomePanel.tsx` 提供生产经营看板、产线瓶颈诊断、制造业 AI 应用趋势调研（重点为工业软件）和经营分析 PPT 四个示例。

**普通问答追问**　Direct 和 Native 在正文后通过 `server/followUps.ts` 生成追问，失败时输入框不沿用上一轮建议。回归见 `tests/exec.test.ts`，使用模拟模型。

**MOM 联合读取**　分页失效、价值流阶段数组和可省略阶段字段见 [World 协议](WORLD_PROTOCOL.md)，回归见 `tests/world-mom.test.ts`。
**实验评测契约**　[设计与实施](AB_EVALUATION.md) · `src/shared/evaluation.ts`、`src/components/compare/EvaluationPlan.tsx`、`server/evaluation.ts`、`server/judge.ts`，模拟回归 `tests/evaluation.test.ts`，真实模型待校准。

**对照实验断流恢复与模型连接报错**　`src/shared/compareRecovery.ts`、`server/gateway.ts` 的 `connectionError`。回归见 `tests/compare-recovery.test.ts`。已用假模型服务加真实浏览器掐断连接验证，真实部署网络待验收。

**追问合并重做**　补充发出后，新回复开头先回应一句（`src/components/AssistantMessageView.tsx`）。`src/shared/followUpMerge.ts`、`server/exec/reuse.ts`、`server/exec/chapterWriter.ts` 的章节沿用、`server/exec/queryReuse.ts` 的查询结果沿用。回归见 `tests/follow-up-merge.test.ts`、`tests/query-reuse.test.ts`、`tests/dag-sources.test.ts`、`tests/source-dag.test.ts`。已用假模型服务加真实浏览器走通（停旧任务、不重读附件、沿用两章、改交付格式），真实模型对“哪些章节可沿用”的判断待验收。查询结果沿用只用假模型、假搜索和 stdio 假世界验证，真实 MOM-MCP 与真实搜索待验收。

**会话自动命名**　普通会话有一轮结束就用轻量模型命名，依据保存的会话状态判断（`src/shared/sessionTitle.ts`），刷新页面、插话取代首轮后仍会补上；失败后等下一轮再试，手动改过的名不覆盖。对照会话在第一个实验后命名。回归见 `tests/session-title.test.ts`；已用假模型服务加真实浏览器走通刷新与插话，真实模型未测。

**会话留存**　全部会话存在服务端，换浏览器或重启后仍在；浏览器只暂存没存上去的，恢复后自动补存，保存失败会提示。读取失败时只给重试，不显示空列表。单机单用户，未加密；同一会话在两个页面同时修改时，后保存的覆盖先保存的。`server/sessionStore.ts`、`src/app/sessionSync.ts`、`src/app/SessionLoader.tsx`。回归见 `tests/session-store.test.ts`

**会话附件**　未发出的显示胶囊，发出后收成“会话附件 N”，失效的标红并在发送前拦下；内容存盘，服务重启后仍可用（`server/attachmentStore.ts`）。`src/components/SessionAttachments.tsx`、`server/docParser.ts` 的 `missingDocumentIds`、`POST /api/document/status`。回归见 `tests/attachment-status.test.ts`、`tests/attachment-store.test.ts`；界面用假模型加真实浏览器走通。

**长附件 HTML 讲稿**　Native 解析与分章见 `server/exec/modelOutput.ts`、`server/exec/chapterWriter.ts`，章节图见 `server/exec/chapterFigure.ts`、`src/shared/figureLayout.ts`（五种图型，每章 0–2 张、插在对应段落之后；`tests/lecture.test.ts`、`tests/figure-layout.test.ts`；用 glm-5.3-flash 把一篇约 1.6 万字的讲座从通读到成稿完整跑过一次：7 章各 1 张、四种图型、均插在文中，1280 与 390px 宽度下页面无横向溢出；Pi 选图型未用真实模型试过；另用 Groq 上的 gpt-oss-120b 实写过一篇 3 章讲稿，3 张图一次通过，桌面与 390px 宽度下页面无横向溢出；带审核的原文写作 DAG 用 glm-5.3-flash 写作、glm-5.4 审核完整跑过一次：7 章 10 张图、五种图型，均插在文中，1280 与 390px 宽度下页面无横向溢出）。Pi 自主读写与校验见 `server/exec/piRunner.ts`、`server/exec/lectureTools.ts`（含画图工具 `figure_append`；用 gpt-oss-120b 经 Pi 实写过 2 章短稿，画出 1 张）。普通报告默认 6000 字（每章至多 1000 字），深入或详细档没写字数时按资料长度估算（报告 6000～12000 字，讲稿 6000～28000 字）。缺图示时修复一次后降级为仅正文并注明章节，不让整个任务失败。长附件先分段通读提取要点再写大纲，原文里找不到的引文由代码去掉引号改为转述并写明，交付前复查清单数量和提问轮次覆盖（`server/exec/sourceFidelity.ts`，测试 `tests/source-fidelity.test.ts`）。预算反馈见 `server/exec/feedback.ts`。回归见 `tests/lecture.test.ts`、`tests/long-delivery.test.ts` 和 [四组对照](CHAT_DEPLOYMENT_TESTS.md#agentnexus)。模拟响应已验证，真实模型待验收。

**普通会话部署验证**　[测试要求、模拟附件与机器预期](CHAT_DEPLOYMENT_TESTS.md) · [回归检查](../tests/chat-dataset.test.ts)。真实部署待验收。

**长文故障恢复**　见 `server/exec/chapterWriter.ts`、`server/exec/piRunner.ts`、`server/appRoutes.ts`。大纲契约与字数说明见 `server/exec/outlineContract.ts`，缝合、精简与删除站不住说法的把关规则见 `server/exec/polish.ts`，取段与审核用例见 `tests/source-dag.test.ts`。大纲截断及网络故障用例见 `tests/long-delivery.test.ts`，断流计量见 `tests/chat-stream-reducer.test.ts`。

**联网取材写报告**　取材见 `server/exec/webMaterials.ts`，引用标注与来源列表见 `server/exec/citations.ts`，识别规则在 `server/exec/documentPlan.ts` 的 `wantsWebSources`；写作和两道审核复用原文写作 DAG。测试见 `tests/web-materials.test.ts`，模型和 Tavily 都是假服务。另用 Groq 上的 gpt-oss-20b 写作、gpt-oss-120b 审核实跑过一篇 4 章报告（素材为维基百科条目的节选），流程走完并交付，但小模型仍有误读和过度推论，审核能指出、返工未必能改好（当时的整章返工现已取消，改为逐句核对）。未用真实 Tavily 密钥验证。

**报告的证据清单**　生成见 `server/exec/evidenceManifest.ts`，格式见 `src/shared/evidenceManifest.ts`，展示见 `src/components/EvidenceManifestView.tsx`；由 `server/exec/chapterWriter.ts` 在写作前和成稿后各发一次。测试见 `tests/evidence-manifest.test.ts` 和 `tests/data-materials.test.ts`（假模型、假世界服务）。真实 MOM-MCP 和真实模型写作未测。

**业务系统证据包**　列清单、补取和判断停不停见 `server/exec/dataMaterials.ts`，取包、检查和成稿回查见 `server/exec/evidencePack.ts`，停下的说明和同意后继续见 `server/exec/heldMaterials.ts`，协议客户端见 `server/world/evidence.ts`。测试见 `tests/evidence-pack.test.ts`（假模型、假世界服务）。另用本机 stdio 的真实 MOM-MCP 程序（模拟数据、脚本扮演模型）跑通过三项操作的取包、读回和回查；真实工厂数据、HTTP 部署和真实模型写作未测。

**取数与分析分段**　判断何时分段、写分析和核对数字见 `server/exec/analysisSplit.ts`，接入主流程见 `server/harness/analysis.ts`，路由见 `server/exec/orchestrator.ts`，默认关闭。测试见 `tests/analysis-split.test.ts`（假模型、假世界服务）。另用智谱 `glm-4-flash`、`glm-4.5-air` 对示例工作簿各跑过一次；业务系统加真实模型、真实工厂数据和分析质量未验证。

**表格、业务系统、知识库取材写报告**　合并与沿用见 `server/exec/materials.ts`，三类来源见 `server/exec/dataMaterials.ts`，业务系统分页读到末页、时间段比对和统一见 `server/exec/worldPages.ts`（测试 `tests/world-pages.test.ts`、`tests/world-windows.test.ts`），逐个提问核实数据依据见 `server/exec/questionCoverage.ts`（测试 `tests/question-coverage.test.ts`），业务系统数据的精简与代码合计见 `server/exec/dataDigest.ts`（测试 `tests/data-digest.test.ts`），报告开头的直接回答见 `server/exec/directAnswer.ts`，识别见 `server/exec/documentPlan.ts` 的 `wantedSources`。提问里说明的事实见 `server/exec/statedFacts.ts`（测试 `tests/stated-facts.test.ts`）。测试见 `tests/data-materials.test.ts`：真实 sql.js 工作簿和 stdio 假世界服务，模型与 Tavily 是假服务。另用 Groq 上的 gpt-oss-20b 实跑过一次取材（示例工作簿、假世界服务），6 条 SQL 和两步引用查询均成功；这次没有实跑后面的写作和审核。真实 MOM-MCP 待联调。

**一份定稿输出多种格式**　格式识别见 `server/exec/documentPlan.ts` 的 `documentOutputs`，分页与 Excel 见 `server/exec/outputs.ts`，交付顺序见 `server/exec/chapterWriter.ts`。测试见 `tests/multi-output.test.ts`：假模型，真实打开 docx、pptx、xlsx 核对内容。版面用 LibreOffice 渲染样稿看过，未在 Microsoft Office 里打开过。用 Groq 真实模型试跑过一次，写到第 2 章时模型服务超时中止，没有走到多格式输出，真实模型的效果尚未验证。

**后续追问沿用定稿**　识别与保存见 `server/exec/finalDraft.ts`，接入见 `server/exec/orchestrator.ts` 的 `followFinal`。测试见 `tests/final-follow-up.test.ts`：假模型，经 `handleUserMessage` 走完写作、换格式、改内容和提问；用 Groq 真实模型（gpt-oss-120b 与 20b）按 7000 字符附件试跑过写报告、转 PPT、转 Word、加一章案例，每步单独起进程：旧章节原样沿用，定稿重启后可用。当时短附件没有评审，正文出现了附件里没有的数字，现已改为同样评审。短附件带评审的完整流程随后也跑过一次（20b 写作、120b 审核，约 9 分钟、13.4 万 Token，3 章交付）：审核查出第 3 章编造的指标并改掉；第 1、2 章 20b 改稿没改好，退回原稿，疑点列在交付说明里；全文核对因试跑时压低了单次输出上限被截断，没有完成。整章返工的做法现已换成先有依据再写作，见下面“原文写作 DAG”。

**不谎称完成**　核对见 `server/exec/workClaims.ts`，接入见 `server/exec/direct.ts`、`server/exec/orchestrator.ts` 和 `server/harness/finalAnswer.ts`。测试见 `tests/work-claims.test.ts` 和 `tests/final-follow-up.test.ts`（假模型）。

**没有依据的工厂数值不显示**　比对见 `server/world/planAnswer.ts`，接入见 `server/exec/direct.ts`、`server/harness.ts` 和 `server/harness/finalAnswer.ts`。测试见 `tests/world-plan-answer.test.ts` 和 `tests/route-context.test.ts`。

**在定稿上局部修改**　识别见 `server/exec/finalDraft.ts` 的 `asksFix`，核实与替换见 `server/exec/finalEdit.ts`，接入见 `server/exec/orchestrator.ts` 的 `followFinal` 和 `server/harness/chapters.ts`。测试见 `tests/final-edit.test.ts`：假模型，经 `handleUserMessage` 走完更正、图文同步、与资料冲突时不改、确认后照改、更正自己说过的情况时直接改并更新说明。更正自己说过的情况，用 Qwen 35B 写作、GLM 核实和模拟工厂数据实测过。用 Groq 真实模型和虚构会议试跑过核实与替换（不含完整界面流程）：gpt-oss-120b 在“原稿对、助手先前说错”和“原稿确实错”两种情形下结果正确；gpt-oss-20b 核实不稳定，曾把较早的提议当成定论，核实应配置强推理模型。其他流程生成的单个 HTML 见 `server/exec/pageEdit.ts`，测试见 `tests/page-edit.test.ts`：假模型，经 `handleUserMessage` 走完生成页面、更正、与资料冲突时不改、确认后接着改。用 Groq 上的 gpt-oss-120b 和虚构短网页各试跑一次（只跑核实与替换）：更正时正文、表格、图和脚本一起改、没动同为 12 的另一项，与资料冲突时没有改；未试过真实的长网页、其他模型和完整界面流程。

**原文写作 DAG**　匹配与节点配置见 `server/exec/sourceDag.ts`，内置定义在 `server/dagEngine.ts`，执行在 `server/exec/chapterWriter.ts`，大纲依据核对与逐句核对在 `server/exec/grounding.ts`，节点编辑在 `src/components/UnifiedSettingsModal.tsx`。结论先行与递进两种结构、点名事项见 `server/exec/documentPlan.ts` 和 `server/exec/outlineContract.ts`，定稿前的全文核对见 `server/exec/factCheck.ts`，资料自身的存疑检查见 `server/exec/sourceDoubts.ts`（自动测试之外只用真实模型测过单次请求，未跑完整流程）。测试见 `tests/source-dag.test.ts`、`tests/lecture.test.ts`，完整流程用 glm-5.3-flash 写作、glm-5.4 审核实跑过一次约 1.7 万字的附件（7 章、约 8200 字，约 44 万 Token、13 分半），流程走完并交付，仍有未解决的疑点写进交付说明；次日用新主干再跑一次（8 章、9 张图，约 48 万 Token、12 分钟），全文核对和复查都完成；全文核对的单次请求用 Groq 上的 qwen3.8-27b 和 gpt-oss-120b 试过虚构材料。数字出处核对用 Groq 真实模型单独审过两章已知有编造的稿子：qwen3.8-27b 审核并改稿后，编造的数字删除；gpt-oss-20b 审核时把稿件当成资料，编造保留，gpt-oss-120b 按代码意见改稿后仍留下两处以上，因此现在由代码直接删句。以上长附件的试跑都在改为“先有依据，再写作”之前。“先有依据，再写作”用 Groq 真实模型按 7000 字符英文附件试过（2026-12-26）：较早一版从头到尾跑完一次（15 次调用、约 6.7 万 Token、6 分半钟，2 章约 1100 字），附件没有的“投入时机”“2030 年左右商业化”两处结论在大纲阶段被收窄。加上“写作时标依据”后，沿用已有大纲只跑了写作和核对（qwen3.8-27b 写作与逐句核对、gpt-oss-120b 全文核对，全文核对之后的收尾没跑完）：3 章 60 句，人工对照原文，约 10 句没有依据或说过头（如“固体电解质的制备工艺复杂”、把“许多公司”写成“多数公司”），另有数句轻微引申；没有编造的数字，但丰田开始研究的年份由 2012 误成 2011。此后又收紧了“建议”的判定并修正全文核对误删，这些修正只用假模型测过；最终版没有从头到尾跑过，也没有重复多次。长附件另由别的会话用约 4 万字的会议记录实跑三次，每个提交各一次（glm-5.3-flash 写作、glm-5.4 审核；改之前同一份资料为 1003 秒、71 万 Token）：c1c3b4d 为 476 秒、36.2 万；623130d 为 625 秒、42.5 万，抽查三章约 78 句、约 10 句没有依据或说过头；1c76f78 为 658 秒、45.3 万，同样三章约 72 句、约 8 句。抽查是该会话一方的判断，没有发现编造的数字。空结论、“资料不够”误报、删句断点在最后一次没有再出现；“排查同一处错误”没有触发，未经真实模型验证。最后一次发现的漏写章末结论和正文漏出内部行号已修正，只用假模型测过；漏写重要内容、先后说反、已完成的事写成待办，当时没有机制保证，后来的处理见下面“反查遗漏与最终说法”。

**交付前验收**　缺项、未介绍就使用的名称、病句和每篇字数，查出后重写对应小节再验，见 `server/exec/acceptance.ts`；写大纲前提取必讲清单并核对都有章节负责，见 `server/exec/inventory.ts`；均由 `server/exec/chapterWriter.ts` 调用；配图与正文的对照也在这里。测试见 `tests/acceptance.test.ts`，第一版用真实模型跑过 4 次，全部不合格（分组失效漏查字数、漏列论文、改写后断句等）；第二版跑过 1 次，字数、章数、配图和论文清单都达标，但仍有 5 处内容问题；第三版跑过 1 次，代码能查的项目为 0 个问题，仍有漏项和图示问题；第四、五版各跑过 1 次，结构和覆盖达标，仍有前后重复，第五版还把讲座怎么策划写进了正文；第六版重复明显减少，仍有字数略缺、改写弄坏结构和策划内容漏进开场章的问题；之后加的读者验收（`server/exec/readerCheck.ts`）只用假服务测过。各版整体都不合格。按结果再改的这一版只用假模型测过。

**防漏写与最终说法**　最终说法（前后改口、是否本期、是否已完成）见 `server/exec/settled.ts`，补提要点和安排没用到的要点见 `server/exec/coverage.ts`；都只负责拼请求、核实模型输出，由 `server/exec/chapterWriter.ts` 在长资料（超过 12000 字符）上调用。测试见 `tests/coverage.test.ts` 和 `tests/source-dag.test.ts`。上一版（定稿前对照漏写再补句）用 glm-5.3-flash 写作、glm-5.4 审核在两份约 4 万字的资料上各跑过一次，约 58 万 Token、11～15 分钟：漏写对照 4 处里有 3 处误报，还把较早的说法当成最终口径（关系表把先后说反）。因此改为动笔前安排要点，说反的关系由代码丢弃；改后的完整流程只用假模型测过。说话人张冠李戴（把对某人说的话当成某人的决定）没有机制保证。

**小模型写作流程（评测中，默认关闭）**　入口与选择见 `server/exec/small/flow.ts`，写作、取材、紧凑表格、定稿核对、图示核对分别见同目录的 `chapterWriter.ts`、`dataMaterials.ts`、`compactTable.ts`、`claimCheck.ts`、`figureCheck.ts`、`audit.ts`（自用的审核辅助）；变量 `writing_flow` 见 `src/shared/experiment.ts`。对照题、模拟工厂和检查器在 `datasets/small-writing/`。测试见 `tests/small-writing.test.ts` 和 `tests/small-writing-dataset.test.ts`（假模型、假世界服务）。桌面生成没有接入。

**写作请求顺序对照**　`server/exec/chapterWriter.ts` 与 `src/shared/experiment.ts`（变量 `prompt_order`），两侧共用通读与大纲见 `server/sharedResults.ts`，测试见 `tests/source-dag.test.ts`、`tests/compare-experiment.test.ts`，只用假模型服务验证过。

**讲述主线与换主线**　`server/exec/storyline.ts`（推断结果、换主线请求接回原提问、分析复用）。**模型上下文窗口**　`server/modelContext.ts`，设置项在 `src/components/UnifiedSettingsModal.tsx`。两者测试见 `tests/source-dag.test.ts`，只用假模型服务验证过。llama.cpp 的窗口读取另在本机两个真实服务上核对过（35B 读到 262144，9B 读到 32768）。

**执行记录运行摘要**　折叠标题后用括号写当前用的模型，Pi 执行时加 pi，如“审核大纲 (glm-5.3-flash)”“(pi, glm-5.3-flash)”；标题已含模型名或该步骤不调用模型时不加。后台任务执行中、已完成等状态不再单独占一行，只有等待审批（批准执行 / 拒绝）和失败（重试）时显示操作行。标题行右侧显示总 Token（输入/输出/缓存命中，单位 k）与总耗时，进行中动态更新。总耗时 = Direct 分派用时 + 任务各次运行之和，不含排队与等待审批；由服务端随 `done` / 终态 `task_update` 的 `durationMs` 给出，出错或手动停止时按本机计时。步骤成功后只显示步骤名，不附加“已完成”；未成功时在末尾以“ · 失败 / 超时 / 预算耗尽 / 已取消”标明。每个模型步骤显示“(执行器, 模型, 思考深度) · Token · 耗时”，说明行后附“（输入 缓存命中 · 输出 · 预算 814.2k 已用 7.8%）”，已用是整个任务累计用量占预算的百分比，预算以 k 为单位；预算是整个任务所有模型调用的 Token 上限（超出即中止），不是模型窗口；两处括号仅供开发测试，用 `src/shared/stepRuntime.ts` 的 `SHOW_STEP_RUNTIME` 关闭。输入含缓存命中，服务商没返回缓存计数写“—”。展示在 `src/components/ExecutionTraceAccordion.tsx`，测试见 `tests/step-runtime.test.ts`。

**路由决策与对照**　`server/exec/decision.ts` 定义协议与预算。`tests/direct-decision.test.ts` 和 `tests/exec.test.ts` 验证规则与执行链路。`scripts/direct-ab.ts` 回放新旧规则。交付需求的小模型填表（旁路、默认关闭）见 `server/exec/deliveryIntent.ts`，题库 `datasets/routing/cases.json`，对比脚本 `scripts/delivery-eval.ts`，测试 `tests/delivery-intent.test.ts`；在 Groq 的 gpt-oss-20b 和 qwen3.8-27b 上实测过，其他模型未测。详见[路由架构](DIRECT_FIRST_ARCHITECTURE.md)。

**长文写作与用量对比**　见 `server/exec/chapterWriter.ts`、`server/exec/piContext.ts`、`src/shared/tokenUsage.ts` 和 `src/components/compare/ExperimentCard.tsx`。回归测试见 `tests/token-consumption.test.ts` 和 `tests/long-delivery.test.ts`。

**长文档交付**　[路由、预算与断点](DIRECT_FIRST_ARCHITECTURE.md) 涉及 `server/exec/documentPlan.ts`、`server/harness.ts`、`server/exec/piRunner.ts`、`server/exec/tasks.ts` 和 `src/shared/executionLimits.ts`。测试见 `tests/long-delivery.test.ts`、`tests/chat-stream-reducer.test.ts`。Native 与 Pi 使用本地模拟模型，未做真实供应商验收。

**分篇长文成品质量评分**　见 `datasets/chat/quality.mjs`，经 `datasets/chat/grade.mjs` 接入 `nexus-lectures-split`；只看交付的 HTML，判断逻辑与写作流程独立。用法与合并门槛见 [普通会话集成测试要求](CHAT_DEPLOYMENT_TESTS.md)。测试见 `tests/chat-quality.test.ts`。审核模型已用 glm-5.4 低档对真实成品实跑。

**世界接入（#202–#205）**：AgentPod 的 World Client / Registry 只消费协议。范围与来源按读取传递，桌面宿主展示范围并在来源变化后重建页面，试算报告固定证据。见 `src/shared/worldEvidence.ts`、`server/world/registry.ts`、`server/world/snapshotLedger.ts`。假服务回归在 `tests/world-tools.test.ts`、`tests/world-query-registry.test.ts`、`tests/world-narrow.test.ts`、`tests/scenario-snapshot-contract.test.ts`。另用 MOM-MCP `ad46c98` 的本地预热数据验证了实际来源范围、时间基和缺域拒绝，并用 Chromium 验证了假来源 A → B 的桌面重新读取。员工隔离仍属[后续阶段](AUTH.md)。


> 用途：一张表看清「有哪些功能 → 代码在哪 → 有没有自动测试 → 验证到了哪一层」。
> 写给接手的工程师、验收人员和部署 Agent。**只记录事实**：没核查过的写「—」，不写成已验证。
> 详细行为以各专题文档为准（见文末索引），本文不重复。

## 1. 怎么读这张表

**验证等级**

| 等级 | 含义 |
| :-- | :-- |
| **A** | 有自动测试覆盖（`npm test`，不依赖外部环境） |
| **B** | 另外在真实浏览器 / 真实子进程里实测过（脚本化模型或假服务，不是真实模型） |
| **C** | 依赖本仓库验证环境之外的东西（真实模型密钥、真实 MOM-MCP 部署、Cloudflare、真实输入法、非 Chromium 浏览器等），**尚未验证**，对应条目见 [`docs/DEPLOYMENT_TEST_CHECKLIST.md`](DEPLOYMENT_TEST_CHECKLIST.md) |
| **—** | 本轮没有专门核查，不能据此判断好坏 |

一行可以同时有多个等级，例如「A + C」表示自动测试通过，但真实环境部分未验。

**「自动测试」列**只列出 `tests/` 下真实存在、且主题对得上的文件；写「无专门测试」表示我 grep 过没有找到以该模块为主题的测试（可能被其他测试间接覆盖，但没有专门保证）。

## 2. 对话与执行

| ID | 功能与可验收结果 | 代码 | 自动测试 | 验证 |
| :-- | :-- | :-- | :-- | :-- |
| F-EXEC-01 | Direct / Native / Pi 三级路由：简单问答不建任务，工具类走 Native，复杂自主执行走 Pi；已配置外部世界且提问涉及产线 / 班次 / 工序等业务实体时规则直达 Native，不让没有工具面的 Direct 凭空作答（issue #122）；新闻与工厂混问时两边的工具都给，新闻检索、列出外部系统和（只有一个可用系统时）看能力说明由代码先做；问当班、上一班或某几天的产量（今天、昨天、上周、上个月、近 7 天、本季度、前三季度、上半年、今年、周末、上旬、月初、月底、季度末、年中、年底、截至某日、12月24日、A 到 B 等，认法见 `server/world/outputDates.ts`；单独问也一样）且只有一条产线时，再按来源的站点日期和班次状态读好对应各班的达成，并由代码按天和整段合计合格数，待检另列，没有记录或还没到的日子单独写明（`server/harness/plantPrefetch.ts`），查外部世界按 L 档预算（#271） | `server/exec/router.ts`、`server/exec/direct.ts`、`server/exec/orchestrator.ts` | `tests/exec.test.ts`、`tests/route-context.test.ts`、`tests/pi.test.ts` | A；Pi 与真实模型部分 C |
| F-EXEC-02a | 用过 SQL／世界工具的运行，步数用尽不转 Pi（Pi 没有业务工具），由强模型继续收口 | `server/exec/runners.ts` | `tests/exec.test.ts` | A；真实模型是否仍会因步数不足答不完需验证 → C |
| F-EXEC-02 | 任务状态、取消、重试、审批、断线按序号回放、重启后恢复。Native 最终总结调用失败（限流、超时）或返回空文本时任务如实失败并带原因，可重试，不用“请查看上方”的句子收尾 | `server/exec/tasks.ts`、`server/exec/abort.ts`、`server/harness/finalAnswer.ts` | `tests/exec.test.ts`、`tests/stop.test.ts`、`tests/harness-abort.test.ts`、`tests/harness-synth-failure.test.ts` | A；最终总结失败的情形由 Groq 限流实际触发过（修复前） |
| F-EXEC-02b | 任务订阅断流后的页面恢复：心跳与 45 秒空闲判定、断线后按退避核对任务真实状态并续传（不再停在旋转状态）、固定提示文案 | `src/shared/taskRecovery.ts`、`src/app/useTaskTracking.ts`、`src/app/useSendMessage.ts`、`src/app/useExperiments.ts`、`server/appRoutes.ts` | `tests/task-recovery.test.ts`、`tests/exec.test.ts` | B |
| F-EXEC-03 | 风险守卫：写类操作（改参数、取消订单、控制设备）进入待审批，只读分析不误拦 | `server/exec/guard.ts` | `tests/exec-guard.test.ts` | A；「停机／停止」作名词、「统计关闭订单数」这类计数口径，以及「已经发给了哪些客户」「停机多的设备」这类查询已放行，查询后面跟着指令的照旧拦（`tests/exec-guard.test.ts`）；其他同类写法是否误判需真实提问验证 → C |
| F-EXEC-04 | 路径约束与沙箱：任务只能在自己的临时目录内读写 | `server/exec/confine.ts`、`server/exec/dockerSandbox.ts` | `tests/sandbox.test.ts` | A；Docker 沙箱未在本环境实跑 → C |
| F-EXEC-05 | 会话与执行分离，结果回流原会话，路由日志落盘 | `server/exec/conversations.ts`、`server/exec/routelog.ts` | `tests/exec.test.ts` | A |

## 3. 模型网关与思考强度

| ID | 功能与可验收结果 | 代码 | 自动测试 | 验证 |
| :-- | :-- | :-- | :-- | :-- |
| F-GW-01 | 已移除的服务商提示重新选择。轻量档本地默认端口随模型切换（9B 用 8201，35B 用 8200）。轻量预设（本地 Qwen3.8-9B、Qwen4-35B-A3B，MiniMax M3.1-Flash），重推理档本地仅提供 `qwen4-35b-a3b`，智谱默认 `glm-5.4`、可选 `glm-5.3-flash`。双档（lightweight / escalation）路由，业务代码不写死模型 ID，确定性熔断升级。可选的 `settings.native` 单独指定 Native 起步模型（回归 `tests/native-model-slot.test.ts`，仅假模型端点验证）。可选的 `settings.desktop` 单独指定桌面设计模型，缺省跟随 `escalation`（回归 `tests/desktop-model-slot.test.ts`，未用真实模型验证） | `server/gateway.ts`、`server/harness.ts` | `tests/gateway.test.ts` | A（含智谱 Coding Plan 默认端点与双档预设）；各服务商真实调用 C（未用真实密钥逐家实测） |
| F-GW-02 | 思考强度统一等级与按模型下发参数 | `server/thinking.ts`、`server/model-capabilities.json` | `tests/thinking.test.ts`、`tests/deepseek-reasoning.test.ts`、`tests/groq-thinking.test.ts`、`tests/nvidia-thinking.test.ts`、`tests/zhipu-minimax-thinking.test.ts` | A；真实服务商未实测 C（含智谱 Coding Plan 的 GLM-5.3-Flash / GLM-5.4 预设） |
| F-GW-03 | 模型调用流式请求与“无响应”看门狗：兼容 OpenAI 协议的服务商流式读取，首字 / 块间空闲两层上限，到点以固定文案按 504 中止；服务端忽略 `stream` 或不认 `stream_options` 时自动降级；断流整体丢弃；截断的工具参数带 `argsError`，生成文件时报错而不是产出空文件；路由命中产物生成的任务才放宽总超时；主循环的模型调用被总超时中止时，失败原因追加“最后一次模型调用的进度”（区分卡死与太慢） | `server/modelStream.ts`、`server/gateway.ts`、`server/exec/tasks.ts`、`server/harness/modelCall.ts` | `tests/model-stream.test.ts`、`tests/harness-abort.test.ts` | A（流解析、看门狗、对回环假服务的降级与卡死中止、任务超时放宽）；C（真实服务商是否按标准分块返回工具参数、MiniMax 等的首字耗时与合适的上限取值，均未实测） |

## 4. 数据、文档、检索、产物

| ID | 功能与可验收结果 | 代码 | 自动测试 | 验证 |
| :-- | :-- | :-- | :-- | :-- |
| F-DATA-01 | Excel 每个工作表转内存 SQLite，只读 SQL 查询；查询在独立线程执行，10 秒超时中止且不影响后续查询，行数上限 200（写了最外层 `LIMIT` 时 5000） | `server/excelToSql.ts`、`server/sqlWorker.ts` | `tests/sql-sandbox.test.ts` | A |
| F-DATA-01a | Excel 日期按整列统一写法：全列没有时刻时只写日期，否则写到分，有秒写到秒；只有时刻或时长的列写成 `22:35`、`26:00`。疑似合计行（合计、小计、总计等字样）只提示模型和用户，不删数据 | `server/excelToSql.ts`、`src/shared/totalRows.ts` | `tests/data-check.test.ts` | A |
| F-DATA-01b | 数据故事工作流的“数据完备性校核”由代码汇总取数时查出的问题：失败查询、空结果、空值、可能没取全的结果、没查到的表和疑似合计行，交给成稿节点说明。口径是否正确不在检查范围 | `server/dataCheck.ts`、`server/dagEngine.ts` | `tests/data-check.test.ts` | A |
| F-DATA-02 | 多格式文档解析（txt/md/docx/pptx/pdf/csv/json/html），PDF 无文本层明确报错；长文档片段注入附完整章节大纲与载入状态，总结 / 产物生成任务按位置均匀取样 | `server/docParser.ts`、`server/harness/prompts.ts`（`buildDocumentsPrompt`） | `tests/doc-skill.test.ts`、`tests/pdf-parse.test.ts` | A |
| F-DATA-03 | 联网检索与新闻链路（头条与英文新闻问法同样受来源约束，“新闻网站”等名称不算问新闻）、限流回退。新闻流程没有检索到来源就不给出带日期或引用的新闻：由代码检索一次（有对话历史时先提醒模型一次），仍没有来源就如实说没有查到；`[n]` 必须对应真实来源编号。翻译润色给出的文字、要求不联网时收起联网工具并拒绝调用；带附件时代码不自行检索，也不接受整段文字作检索词 | `server/search.ts`、`server/harness/newsEvidence.ts`、`server/harness.ts`（`correctNews`）、`server/harness/finalAnswer.ts`（`verifyNews`） | `tests/search.test.ts`、`tests/news-flow.test.ts`、`tests/news-resilience.test.ts`、`tests/news-evidence.test.ts` | A（脚本化假模型 + 本地假搜索服务）；真实 Tavily 调用 C |
| F-DATA-04 | 多格式产物打包与预览。PPTX 支持 Editorial Deck、Brand Deck、多区正文和品牌首尾页，缺省项目自动选版、超量换网格或续页，校验结构与页数，并读取所选 PDF 页的指标及分组 Logo | `server/artifacts.ts`、`server/editorialDeck.ts`、`server/pptxLimits.ts`、`server/pptxRequest.ts`、`server/pptxPdfSources.ts` | `tests/editorial-deck.test.ts`、`tests/sandbox.test.ts` | A（PPTX 会话工具与文件结构）；B（LibreOffice 样张） |
| F-DATA-05 | Mermaid 图表：提示词内置语法规则（只写 flowchart/sequenceDiagram/mindmap，含标点的节点文字加双引号，时间线用表格或 `chart` 的 gantt），技能/DAG 不再强制画图；前端渲染失败时显示原文并提示“图表语法有误”，且不再向页面泄漏 Mermaid 自带的错误图 | `server/mermaidRules.ts`、`server/skills.ts`、`server/harness/prompts.ts`、`server/dagEngine.ts`、`src/components/MermaidBlock.tsx`、`src/components/mermaidConfig.ts` | `tests/mermaid-rules.test.ts`、`tests/mermaid-config.test.ts` | A（提示词注入点、配置）；B（真实 `MermaidBlock` 在 Chromium 里：错误图不泄漏、提示条出现）；**提示词规则对真实模型的实际效果 C，未测**（见 PR 说明里的小实验，样本小，仅为倾向） |
| F-DATA-11 | 缺报时逐项核对全厂偏差断言。 进度按完成量核算，续页不得把合格占计划写成合格率。普通会话四种文件在登记前核对实际采用的正文。Word 结构损坏时，摘要表不能替代明确要求按顺序叙述的正文。单独要求 PPTX 时，不登记其他格式作为替代交付。达标所需单量与实绩分开核对。停机时长可换算为小时，待判品处置量不能超过同批待判总量。剩余计划量不能证明尚未开工，面向某人写纪要也不代表授权其执行放行。拒绝仅重复标题的 DOCX，按来源分项优先匹配停机时长，各页共用同批次完成量。按内容边界核对数量、合格率区间和分母（含 #451 实稿回放）。单份短简报按数据覆盖和任务约束精简首轮声明，重试保留完整正文。四格式共用比例和限制，续页情景与区间按已完成批次核对，区间端点冲突退回，存疑项在文件卡片提示。PPTX 长说明续页，参数与创建轨迹可关联。核对同项上下限算式，区分达标门槛与实绩，单文件 brief 无警告成功后结束工具循环。见[第三轮逐份复核](TASTE_451_R3_REVIEW.md)、[第四轮复核](TASTE_451_R4_REVIEW.md)、[第五轮待判情景与授权核对](TASTE_451_R5_REVIEW.md)、[第六轮延期上限与续页复核](TASTE_451_R6_REVIEW.md)、[第七轮月报时段与待判口径](TASTE_451_R7_REVIEW.md)、[第八轮业务断言与小计](TASTE_451_R8_REVIEW.md)和[第九轮执行授权与合格下限](TASTE_451_R9_REVIEW.md)、[第十轮统计期与放行授权](TASTE_451_R10_REVIEW.md)、[第十一轮月报命名与待判分母](TASTE_451_R11_REVIEW.md)、[第十二轮统计期与退回核验](TASTE_451_R12_REVIEW.md)、[第十三轮原件与分母复核](TASTE_451_R13_REVIEW.md)、[第十三轮停机标题日期、试制阶段与分项占比](TASTE_WRITING_CONTRACT.md) | `server/harness/step.ts`、`server/gateway.ts`、`server/operationsBrief.ts`、`server/exec/artifactFacts.ts`、`server/artifacts.ts`、`tests/artifact-facts.test.ts` |
| F-DATA-10 | 产物右侧栏：普通会话里新生成的产物在宽屏自动打开，对话流只留一行卡片；网页与矢量图可在新窗口打开（仍在沙箱内）。HTML 预览接管链接点击：页内 `#` 链接滚动，外部链接开新标签页，指向不存在文件的相对链接给提示 | `src/components/ArtifactCard.tsx`、`src/components/ArtifactHtmlFrame.tsx`、`src/shared/artifactPreview.ts`、`src/app/useOpenArtifact.ts`、`src/components/session/SessionWorkspace.tsx` | `tests/artifact-preview.test.ts` | A（链接规则与外壳）；B（Chromium 本机实测） |
| F-DATA-06 | SVG 设计产物（信息图 / 流程图）与 HTML 内联 SVG：`create_artifact` 增加 `svg` 格式；html 格式可带 `svgs` 并用 `<!--svg:id-->` 占位，逐张校验后内联、id 自动加前缀、多张图的问题一次汇总；服务端解析后按白名单重新生成并给出可读的拒绝原因与版面警告；内置技能 `artifact-svg-design` 与路由（含 `isSvgDesignRequest`；回答里要配图用 `wantsInlineFigure`）；预览用 `<img>`、可看源码、下载与前端导出 PNG；聊天正文与 Markdown 预览渲染 ` ```svg ` 代码块；概念图选图与画法规则；`diagram` 按内容选图型（时间线、对照、逐项检查、循环、关系图）并自动排版；同一份内容可作为 A2UI 看板里的 `figure` 组件（`src/shared/a2uiFigure.ts`） | `src/shared/svgSanitize.ts`、`src/shared/diagramLayout.ts`、`src/shared/figureLayout.ts`、`server/svgSanitize.ts`、`server/svgRules.ts`、`src/components/SvgBlock.tsx`、`server/artifacts.ts`、`server/skills.ts`、`server/exec/router.ts`、`src/components/ArtifactCard.tsx` | `tests/svg-sanitize.test.ts`、`tests/diagram-layout.test.ts`、`tests/figure-layout.test.ts`、`tests/a2ui-figure.test.ts` | A；B（只验证了技术路径：清洗后的 SVG 用 `<img>` 显示、画布导出 PNG、事件属性不执行；以及“两张同名 id 的内联图在真实 Chromium 里互不影响、随窗口缩放”。产物卡片里 html 预览带内联图未单独截图；会话里用脚本化假模型跑过一张信息图，不是真实模型）；9 张外部样图经聊天渲染器与 Markdown 预览在 Chromium 里显示正常；`diagram` 用 Groq 上的真实模型试过：gpt-oss-120b 走完整工具链路生成架构图，qwen3.8-27b 在精简提示词下输出 ` ```diagram ` 代码块，成图均无重叠和线穿框；C（非分章的单次生成 HTML 带多图受测试账号额度限制未跑通；模型手写的复杂 SVG 仍可能有布局瑕疵；中文字宽估算偏差、多设备字体差异未验证） |
| F-DATA-07 | 生成文件任务的确定性兜底（issue #235 / #238 / #236）：① 任务被路由为 `artifact_creation` 却没有任何 `artifact` 事件 → 任务判定 failed 并给出明确原因（不再静默 completed）；② 回复正文里 `/api/artifacts/<id>/download` 指向不存在产物时，流出前改写成“文件并未生成”（harness 与 DAG 终稿）；③ HTML 里以 `data:image/svg+xml` 嵌入的图片（`<img>`、CSS `url()`）解码 → UTF-8 校验 → 走同一套 `sanitizeSvg` → 重新编码，坏 base64 / 残缺 viewBox 抛 `SvgRejectedError` 退给模型重试 | `server/exec/tasks.ts`、`server/artifactLinks.ts`、`server/svgSanitize.ts`（`sanitizeDataUriSvgs`）、`server/artifacts.ts`、`server/harness/finalAnswer.ts`、`server/dagEngine.ts` | `tests/artifact-postcondition.test.ts` | A；B（只用脚本化假运行器和手造的坏 base64 验证；未用真实本地模型（qwen3.8-9b）复现原问题，也未在真实 Chromium 里看修复后的 HTML 预览）；C（后置条件会把“模型只提澄清问题、没出文件”的任务也判为失败，是否过严需结合真实使用判断；是否自动用 escalation 模型重试未实现） |
| F-DATA-12 | 普通会话手绘条形图比例核对：HTML 内联 SVG 的横向条形按来源数值核对长短次序，画反时退回，带标签的条超出画布时提示；竖向柱图、折线、饼图和用了 transform 的图不判断。见[第十八轮云端批次复核](TASTE_WRITING_CONTRACT.md) | `server/exec/chartScale.ts`、`server/exec/artifactFacts.ts` | `tests/artifact-facts.test.ts` | A；历史原件离线回放；C（竖向柱图、折线和饼图不查） |
| F-DATA-13 | 短交接纪要固定版式：要求“先背景，再决定”且提问能逐句认全时，背景、决定、责任和待确认由代码按原文排版，模型只写建议；认不全时用完整正文。见[交接纪要固定版式](TASTE_WRITING_CONTRACT.md#交接纪要固定版式) | `server/handoverBrief.ts`、`server/operationsBrief.ts`、`server/gateway.ts` | `tests/handover-brief.test.ts` | A；B（GLM 实测原题 6 次开发自测，R23 6 次）；C（其他题面和模型未测） |
| F-DATA-14 | 班前会 PPT 固定版式：提问能逐句认全且限定事实来源时，进度、合格率区间和限制由代码核算排版，模型只写建议，首次退回仍只改建议；认不全时由模型写判断和限制。见[班前会 PPT 固定版式](TASTE_WRITING_CONTRACT.md#班前会-ppt-固定版式) | `server/shiftBrief.ts`、`server/briefAdvice.ts`、`server/operationsBrief.ts`、`server/gateway.ts` | `tests/shift-brief.test.ts` | A；LibreOffice 渲染；C（真实模型见 PR 说明，其他题面和模型未测） |
| F-DATA-15 | 停机 HTML 简报固定版式：提问能逐句认全、限定事实来源且有线未上报时，合计、最大项和缺报限制由代码排版，模型只写建议；认不全时由模型写判断和限制。见[停机简报固定版式](TASTE_WRITING_CONTRACT.md#停机简报固定版式) | `server/lossBrief.ts`、`server/briefAdvice.ts`、`server/operationsBrief.ts` | `tests/loss-brief.test.ts` | A；Chromium 渲染 390 与 1366 宽；C（真实模型见 PR 说明，其他题面和模型未测） |

## 5. 技能、工具、DAG、治理

| ID | 功能与可验收结果 | 代码 | 自动测试 | 验证 |
| :-- | :-- | :-- | :-- | :-- |
| F-SK-01 | 技能 / 工具持久化定制，内置项可还原 | `server/skills.ts` | `tests/doc-skill.test.ts`（仅文档技能部分） | — |
| F-SK-02 | 防重与冲突治理（ID、规范化名称、触发词重叠） | `server/governance.ts` | 无专门测试 | — |
| F-DAG-01 | DAG 状态机与预算控制，内置 7 套工作流 | `server/dagEngine.ts` | `tests/dag-sources.test.ts`（仅覆盖研究员多次检索的来源编号） | 状态机与预算本身无专门测试 → — |
| F-DAG-05 | **工作流取数**：研究员节点声明 `run_sql` / `world_query` 时，用分章写作的取数和检查，下游按编号引用材料；材料不够时停下问人；成稿核对数字、附来源列表和证据清单（规则见 [证据包 §7.4](EVIDENCE_PACK.md)） | `server/exec/dagMaterials.ts`、`server/dagEngine.ts`、`server/dataCheck.ts` | `tests/dag-materials.test.ts`、`tests/data-check.test.ts` | A；B（真实 MOM-MCP 程序加智谱 `glm-4.5-air` 各环节走通一次，模拟数据；模型选错了要读的数据，分析质量未验证） |
| F-DAG-02 | 脚本节点 / 并发 map 节点 / 运行参数 | `server/dagScripts.ts` | `tests/dag-map-script.test.ts` | A |
| F-DAG-03 | **可审核工作流**（#268）：从 SOP、成功任务和已确认专家条件生成候选，保留步骤来源和人工节点，剔除密钥、工单常量和临时结果。交班简报与延期分析共享当班核查步骤，换工单后重新查询且输出隔离。派生发布后旧模板仍固定原依赖版本；依赖停用后阻断，不隐式升级。缺参数、循环、超预算、人工步骤和写入请求安全退出，轨迹脱敏。桌面刷新不触发写入。当班查询使用本机假源样例 | `src/shared/workflowTemplates.ts`、`server/workflowTemplates.ts`、`src/components/WorkflowTemplatePanel.tsx` | `tests/workflow-templates.test.ts` | A；B（本机 Chromium：资产中心提取候选、交班简报按工单运行、人工步骤暂停、依赖停用后阻断。当班查询为假源） |
| F-DAG-04 | 技能、工具设置、DAG、应用内密钥、会议词典、数据缺口、工作区偏好、认知数据、任务记录的状态文件：损坏时拒绝写入并保留原件，修好后无需重启；写入失败报错且内存不变；权限 0600。工具设置损坏时所有工具按关闭处理，工作区偏好损坏时重名一律拦截；任务记录例外：读不出来或存不下时任务照常在内存里执行，`GET /api/tasks` 的 `storageError` 给出原因 | `server/jsonFile.ts`、`server/skills.ts`、`server/dagEngine.ts`、`server/gateway.ts`、`server/meeting/glossary.ts`、`server/world/gaps.ts`、`server/governance.ts`、`server/cognition.ts`、`server/exec/tasks.ts` | `tests/state-files.test.ts`、`tests/cognition-storage.test.ts`、`tests/exec.test.ts`、`tests/meeting-preprocess.test.ts`、`tests/world-gaps.test.ts` | A |

## 6. 对照实验与评测

| ID | 功能与可验收结果 | 代码 | 自动测试 | 验证 |
| :-- | :-- | :-- | :-- | :-- |
| F-AB-01 | A/B 单变量对照、终止、单侧重试、采纳、指标、分享（`ExperimentCard` 默认直连统一内联图表/看板渲染器 `A2UIRichMessageBody`） | `src/components/compare/`、`src/components/A2UISurfaceRenderer.tsx`、`server/compareGuard.ts`、`src/shared/experiment.ts`、`src/shared/metrics.ts` | `tests/compare-experiment.test.ts`、`tests/compare-render.test.ts`、`tests/compare-guard.test.ts`、`tests/compare-adopt.test.ts`、`tests/compare-metrics.test.ts`、`tests/compare-runmode.test.ts`、`tests/compare-share.test.ts`、`tests/compare-advice.test.ts` | A |
| F-AB-02 | 评测模型分析：机检幻觉、结构化指标、换位复评 | `server/judge.ts`、`src/shared/judge.ts` | `tests/ab-judge.test.ts`、`tests/ab-judge-swap.test.ts`、`tests/ab-judge-experiment.test.ts`、`tests/ab-judge-perspective.test.ts`、`tests/ab-judge-route.test.ts`、`tests/ab-switches.test.ts` | A；真实评测模型 C |

## 7. 会议纪要

| ID | 功能与可验收结果 | 代码 | 自动测试 | 验证 |
| :-- | :-- | :-- | :-- | :-- |
| F-MTG-01 | 转写预处理（切片、说话人、词典标注），不调用模型 | `server/meeting/preprocess.ts`、`server/meeting/normalize.ts`、`server/meeting/transcript.ts` | `tests/meeting-preprocess.test.ts`、`tests/meeting-formats.test.ts`、`tests/meeting-pdf-transcript.test.ts`、`tests/meeting-batch-limits.test.ts` | A |
| F-MTG-02 | 长转写按实际用量分配额度、截断补跑、有效片覆盖率检查、双视角联合渲染与降级提示。常规抽取 → 归并 → 多视角渲染，引文逐字核对 | `server/meeting/pipeline.ts`、`server/meeting/batch.ts`、`server/meeting/extract.ts`、`server/meeting/merge.ts`、`server/meeting/render.ts` | `tests/meeting-pipeline.test.ts`、`tests/meeting-extract-thinking.test.ts`、`tests/meeting-batch-limits.test.ts` | A；抽取步轻量档按能力表决定思考（DeepSeek 显式关闭），按思考开关切片；输出额度被思考耗尽时关思考重试一次，步骤携带结束原因和 token（假端点复现）；真实模型质量与 DeepSeek 真实表现 C |
| F-MTG-04 | 会议和长文共用原文状态复核，日常与对照可选弹性或严格预算，通读汇总保留证据与 HTML 交付，见 `tests/reading-delivery.test.ts`，中断保留部分成果 | `server/stateReview.ts`、`server/exec/dagBudget.ts`、`server/exec/tasks.ts` | `tests/state-review.test.ts`、`tests/dag-map-script.test.ts` | A |
| F-MTG-03 | 会议词典管理（待确认 / 已确认、冲突校验） | `server/meeting/glossary.ts`、`src/components/GlossaryPanel.tsx` | `tests/glossary-admin.test.ts` | A |

## 8. 认知体系（Memory · Soul · Taste）

| ID | 功能与可验收结果 | 代码 | 自动测试 | 验证 |
| :-- | :-- | :-- | :-- | :-- |
| F-COG-01 | 分层记忆（按工作簿附件 ID 隔离，同名不互用）、Soul 提案审批、Taste 规则 | `server/cognition.ts`、`src/components/CognitionSettingsPanel.tsx` | `tests/compare-guard.test.ts`（对照运行里的写入拦截）；其余无专门测试 | — |
| F-COG-06 | 认知数据文件读不出来时拒绝写入，不用默认值覆盖原文件；写入改为临时文件加原子替换 | `server/cognition.ts`（`CognitionFileError`、`editSnapshot`）、`server/appRoutes.ts`、`src/components/CognitionSettingsPanel.tsx` | `tests/cognition-storage.test.ts` | A；另用损坏文件起真实服务，核对过接口错误响应与设置页提示条（本机，未在部署环境验证） |
| F-COG-02 | 普通回答完成后复用系统轻量档按原话证据、长期价值和具体改善筛选业务记忆、人设与准则、输出品味、会议词典（`found` / `nothing_to_save` / `parse_failed`，坏输出同模型重试一次，脱敏诊断区分模型空结果与过滤原因），识别阶段不写库；有候选才显示大脑图标，逐条预览影响，遇相似项选择合并或替代，多选后统一确认，未选自动忽略，取消保留，准则待审批、新词待确认 | `server/cognition.ts`（`detectMemoryCandidatesWithLLM`、`saveMemoryCandidates`）、`src/components/useReplyMemory.ts`、`src/components/ReplyActions.tsx` | `tests/cognition-fixes.test.ts` | A；第五轮覆盖周期扩写拦截、工作簿隔离、词典方向、品味归属与独立双候选。36 题三次稳定性 由 `scripts/cognition-replay.mjs --judge` 在部署端复测 |
| F-COG-03 | 「请记住… / 以后按… / 调整你的身份」由路由层确定性升到 Native；`propose_soul_update`（只出待审批提案）与 `save_memory` 都按措辞提供，不常驻；两层共用同一套意图规则 | `server/cognitionIntent.ts`、`server/exec/router.ts`、`server/harness/toolSelection.ts` | `tests/cognition-fixes.test.ts` | A；规则按措辞模式匹配，不是语义理解，没覆盖的说法仍会漏；未在真实模型上验证 |
| F-COG-04 | A/B 蒸馏 taste 规则不复读已有规范：提示词带上已启用规范，落库前相似度去重（阈值 0.3），近乎重复或模型判断没有新偏好时不新增 | `server/cognition.ts`（`distillTasteFromCompareWithLLM`、`findSimilarTasteRule`）、`src/app/useExperiments.ts`（评审入口） | `tests/cognition-fixes.test.ts` | A；阈值依据内置规则实测，未在真实蒸馏输出上调过 |
| F-COG-07 | 六维 Writing Style Profiler，校准提交即用，按交付意图和成稿任务筛选维度与样稿，文件格式不覆盖结构偏好，日常 A/B 只提名，复核后按场景启用 | `WritingCalibrationPanel.tsx`、`writingCalibration.ts`、`server/writingStyle.ts`、`server/cognition.ts`、`server/gateway.ts` |
| F-COG-05 | 稳定提示头选 Taste 规范不被自动提炼的同类规则挤占：超过 8 条时命中场景优先，再选手写 / 内置，同一维度最多 3 条，其余按权重补满，保持原顺序；终审质检仍用全部规范；选择结果经快照字段 `headerTasteRuleIds` 可见，设置页标「未进提示头」；Direct 路径用 `buildDirectHeader(600)` 按行、按同一优先级取，不再从句子中间截断 | `server/cognition.ts`（`selectHeaderTasteRules`、`rankTasteRulesForHeader`、`buildDirectHeader`、`buildCognitivePromptBlocks`、`getCognitionSnapshot`）、`server/exec/direct.ts`、`src/components/CognitionSettingsPanel.tsx` | `tests/taste-header.test.ts` | A；设置页摘要与标记已在真实页面里看过（本机种子数据）；优先级与“每维度 3 条”是设计取舍，未在真实模型输出上验证效果；Direct 缺不缺规范对输出质量的影响同样未用真实模型测过，部署上 Soul 被改长时 Direct 可能一条规范都放不下（部署 agent 未回报 Soul 长度）；部署环境上的真实规则表待部署 agent 复测（#180） |

## 9. 登录与部署

| ID | 功能与可验收结果 | 代码 | 自动测试 | 验证 |
| :-- | :-- | :-- | :-- | :-- |
| F-AUTH-01 | 单用户登录门：签名 Cookie、7 天有效期、`/api` 整体守卫，失败默认关门 | `server/auth.ts` | `tests/auth.test.ts` | A |
| F-AUTH-02 | 防暴力破解（递增延迟与锁定）、非回环监听或代理模式无登录拒绝启动、本机直连检查 | `server/auth.ts`、`server.ts` | `tests/auth.test.ts` | A；经 Cloudflare 的真实来源地址 C |
| F-AUTH-03 | 经反向代理 / Tunnel 的 `Secure` Cookie、`trust proxy`、`CF-Connecting-IP` | `server/auth.ts` | — | **C**（见清单 T-NET 系列） |
| F-AUTH-04 | 长连接（SSE）经 Cloudflare 不被超时切断 | `server/appRoutes.ts`、`server/desktopRoutes.ts` | `tests/desktop-spec.test.ts`（仅桌面生成流的心跳） | **C**：三条流都有 15 秒心跳，经 Cloudflare 未实测；规格对话不是流式，没有心跳（T-NET-03） |
| F-AUTH-06 | 模型、搜索接口的报错与未处理的请求异常只给固定短语；原文脱敏后写服务日志 | `server/publicErrors.ts`、`server/gateway.ts`、`server/modelStream.ts`、`server/exec/piRunner.ts` | `tests/public-errors.test.ts`、`tests/news-resilience.test.ts`、`tests/model-stream.test.ts` | A；Gemini 与 Pi 两路未用真实报错验证 |
| F-AUTH-05 | 员工身份与按员工授权、按员工隔离连接与缓存 | — | — | **尚未实现** |

## 10. 外部世界（World Protocol）

| ID | 功能与可验收结果 | 代码 | 自动测试 | 验证 |
| :-- | :-- | :-- | :-- | :-- |
| F-WLD-01 | 协议客户端：`describe` / `observe` / `query` / `subscribe` 解码与校验，版本不符拒收 | `server/world/wire.ts`、`server/world/protocolClient.ts`、`server/world/validate.ts` | `tests/world-protocol.test.ts`、`tests/world-card.test.ts`、`tests/world-describe.test.ts` | A；B（真实子进程） |
| F-WLD-01a | 数据库来源：客户系统只能提供数据库访问时，由 MOM-MCP 按映射只读客户库，AgentPod 不直连数据库，设备桌面与其他来源走同一条读取路径 | `server/desktopEquipment.ts`、`server/desktopDeviceList.ts`（无专用代码） | `tests/database-source-real.test.ts`（可选，需设置 `MOM_MCP_ADAPTER_BIN` 与 `MOM_MCP_DATABASE_FIXTURE`） | B（真实 MOM-MCP 程序读 SQLite、PostgreSQL 和 SQL Server 上的两套仿客户库）；真实客户库未验证 → C |
| F-WLD-02 | stdio 传输：子进程不继承宿主环境变量 | `server/world/stdioCaller.ts` | `tests/world-protocol-real.test.ts` | A；B |
| F-WLD-03 | Streamable HTTP 传输：令牌来自环境变量或仅本人可读的令牌文件，非回环必须 https | `server/world/httpCaller.ts` | `tests/world-http.test.ts`、`tests/world-http-real.test.ts`（可选，需设置 `MOM_MCP_HTTP_BIN` 与 `MOM_MCP_HTTP_SNAPSHOT`） | A；B（本机回环，含真实 MOM-MCP 默认启动：一致性检查通过、`world_query` 两步查询走通；这条真实服务测试跑的是 `analysis_snapshot` 示例，**没有覆盖 `mes-world` 的 HTTP 入口**）；`mes-world` 的 HTTP + 公网 + TLS：部署侧已回报端到端通过（[#183](https://github.com/Grant-Huang/AgentPod/issues/183)），本仓库未独立复现，仍按 C |
| F-WLD-04 | 能力卡片 v1.1 / v1.2（`query` 类操作、`source`、`maturity`、`identifiers`），未知操作类型只忽略该项 | `server/world/validate.ts`、`server/world/types.ts` | `tests/world-card.test.ts`、`tests/world-query.test.ts` | A |
| F-WLD-05 | `world_query` 命名查询：引用必须出自上一步返回，模型编造被拒；integer / number 参数可在卡片里声明 `min_value` / `max_value`，超限在本地拒绝并说明（#142） | `server/world/queryGuard.ts`、`server/world/tools.ts`、`server/world/validate.ts`、`server/world/conformance.ts` | `tests/world-query-tool.test.ts`、`tests/world-query-registry.test.ts`、`tests/world-query-harness.test.ts`、`tests/world-query-bounds.test.ts`、`tests/world-query.test.ts` | A；真实模型调用 C；来源（MOM-MCP）是否在卡片里写出边界：未核实（见 #142） |
| F-WLD-06 | 普通会话的设备桌面清单按来源、能力、读取、表格分步提供工具，未读取时不开放表格。六个只读世界工具：`world_list` / `world_describe` / `world_observe` / `world_poll` / `world_query` / `record_gap`（配置世界后同步解锁 `emit_report_ui` 输出 A2UI 看板） | `server/world/tools.ts`、`server/harness/step.ts` | `tests/world-tools.test.ts`、`tests/world.test.ts`、`tests/declarative-e2e.test.ts` | A；真实模型会不会按预期组合调用 C |
| F-WLD-07 | 管理员策略收窄（只能关、不能开）；策略文件损坏时全部世界停用并保留原件，不会重新放开 | `server/world/policy.ts`、`server/world/registry.ts` | `tests/world-narrow.test.ts` | A |
| F-WLD-22 | 只读调用共享重试预算：鉴权失败立即停止，限流和短暂不可用最多再试两次；同一工具版本若丢掉上次成功出现过的声明字段则拒绝，合法空集单列，声明可空的父对象为 null 或省略时子字段不算丢失；连续来源故障暂停该工具，30 秒冷却后自动试探一次，成功即恢复（连接测试通过或刷新世界可立即恢复）；暂停按 `WORLD_UNAVAILABLE` 返回，桌面保留已显示的数据。各世界并行探测，坏世界失败后只在后台重试，不拖慢其他世界。连接测试分开返回连通、工具验证、能力可用。`GET /api/world/call-metrics` 给出脱敏的首轮接入率、首次/最终成功率、拒绝、空集、超时、P95 和样本量；端到端分析完成率在没有真实会话样本时为 null | `server/world/callBudget.ts`、`server/world/registry.ts`、`server/world/connectionTest.ts`、`server/world/routes.ts`、`src/components/WorldSettingsPanel.tsx` | `tests/world-call-budget.test.ts`、`tests/world-probe-isolation.test.ts` | A（假调用与假世界）；B（本机 Chromium 假世界设置页已看到连通、工具验证、能力三态）；真实 MOM-MCP 限流与部署基线 C |
| F-WLD-08 | 设置页只读展示 + 适配器刷新 + 连接测试，不暴露命令、参数、环境变量、地址与令牌；支持全量刷新（`POST /api/world/refresh`）与单世界刷新（`POST /api/world/:worldId/refresh`）；设置页精简为「业务系统与域」「数据缺口」2 个子页签，主列表按业务域归组，单世界「能力开关」与「高级诊断（含模型实际可见内容）」收进各自展开抽屉；能力开关按用途（读取 / 查询 / 订阅 / 写入）分组，可折叠、可搜索、可按状态筛选 | `server/world/routes.ts`、`server/world/config.ts`、`server/world/registry.ts`、`src/components/WorldSettingsPanel.tsx`、`src/shared/worldOpsView.ts` | `tests/world-routes.test.ts`、`tests/world-overview-reason.test.ts`、`tests/world-ops-view.test.ts` | A；B（此前版本用夹具验证过；全量/单世界刷新由自动化测试覆盖 A；新版 2 页签与展开抽屉尚未在真实浏览器/真实 MOM-MCP 部署中实测 C） |
| F-WLD-09 | 缺口账本：模型主动记录与服务端从失败自动记录，去重，管理员可见 | `server/world/gaps.ts`、`server/world/gapRoutes.ts`、`server/world/gapTool.ts`、`src/components/GapLedgerPanel.tsx` | `tests/world-gaps.test.ts`、`tests/world-gaps-harness.test.ts` | A；B |
| F-WLD-10 | 一致性检查 CLI（C01–C19，声明[证据包](EVIDENCE_PACK.md)的世界另有 C20、C23；stdio 与 HTTP） | `server/world/conformance.ts`、`server/world/conformance-cli.ts` | `tests/world-protocol.test.ts` | A；对真实 MOM-MCP 跑过一次，见 [`docs/MOM_MCP_GAP.md`](MOM_MCP_GAP.md) |
| F-WLD-11 | 对话里的「缺口 N」标记 | `src/components/AssistantMessageView.tsx`、`src/components/GapLedgerPanel.tsx` | 无专门测试 | B |
| F-WLD-12 | 连接失败时给出安全的原因提示（被禁端口、拒绝连接、域名解析、证书、重定向、超时；HTTP 404/405 提示「可能不是 MCP 监听端口」，用于指到工作台端口的情形；401 提示核对令牌值，403 单独提示「不是令牌值错误，查服务端访问防护与代理」；令牌格式不合法按空值 / 含空白 / 含非 ASCII 区分），文案固定，不含地址、端口与令牌；设置页的连接测试也会带上，测试结果与缓存状态不一致时自动同步单世界状态 | `server/world/httpCaller.ts`、`server/world/connectionTest.ts`、`src/components/WorldSettingsPanel.tsx` | `tests/world-http-errors.test.ts`、`tests/world-http.test.ts`（令牌格式、401 / 403、环境变量首尾空白） | A；B（真实本机网络：被禁端口、拒绝连接、重定向）；域名解析与证书类原因只用模拟错误验证，真实网络 C；401 / 403 文案只用模拟响应验证，来源真实 403 的原因（Host / Origin 白名单）依据 rmcp 3.10.0 源码阅读，未在部署上复现 |
| F-WLD-13 | 无附件普通问答未读即答空时最多提醒补查一次，仍答空则说明无法确认。弱模型对外部系统问题「只写计划不执行」：世界工具可用却一次不调、回答像计划或否认接入时，重提示一次；仍不执行则在回答前如实标注「没有执行查询」，不当作外部系统数据。问本厂现场数据、没读成却给出业务数值（正文或看板）：提醒一次，仍如此则不显示这些数字；历史、提问、联网结果可能有依据或只读到一部分时，保留并标明未核实。产线、班次等必填参数能从某个查询取到时，不向用户索要，提醒一次去查。同时问新闻和工厂时，新闻由代码先检索一次，步数留给工厂查询并多给两步；只查了新闻就作答时提醒一次去查工厂。只按数值是否出现在给过模型的内容里判断，读成之后的换算错误查不出 | `server/world/planAnswer.ts`、`server/harness.ts`、`server/harness/finalAnswer.ts`（`inventsPlantFigures`）、`server/harness/dataTools.ts`、`server/harness/step.ts` | `tests/world-plan-answer.test.ts`、`tests/prompt-prefix.test.ts`、`tests/plant-prefetch.test.ts` | A（脚本化假模型 + 变异检查）；真实 9B 模型在重提示后是否会改为调用工具 C |
| F-WLD-14 | 业务域声明：基础卡片必须配置 `domain`，缺域仅供诊断。正式连接参加“每个业务域只有一个权威来源”的检查；与卡片声明不一致则拒绝使用；`other` 不参加检查；同一外部系统（如 Odoo）可按不同业务域以多个身份接入；设置页按业务域归组展示在线权威与同域备用、多角色系统汇总、未声明提示；来源离线仍占着业务域，同域另一个不自动顶上，断开或切换后才启用；多个世界并存的判定规则（含同一运行 ID 不检查、已固化桌面的已知限制）见 `docs/WORLD_ADAPTER.md` §9.1 | `server/world/config.ts`、`server/world/registry.ts`、`src/shared/worldDomains.ts`、`src/components/WorldSettingsPanel.tsx` | `tests/world-domain-declare.test.ts`、`tests/world-routes.test.ts`、`tests/world-probe-isolation.test.ts`、`tests/world-domain-real.test.ts`（可选，需设置 `MOM_MCP_HTTP_BIN` 与 `MOM_MCP_HTTP_SNAPSHOT`） | A；B（用夹具和真实 MOM-MCP 验证过同域冲突；新增的按域分组视图由自动化测试覆盖底层逻辑 A，浏览器/实际部署 C） |
| F-WLD-15 | 会话侧的**时间基**规则：`time_base` 为 `rfc3339` 时按来源钟点说明时间，不用本机时区重算；`time_context.kind` 为 `run` 时必须说明是仿真数据。来源仍按别的时间基计（如「按运行虚拟分钟计」）时原样写出，不换算成日期或钟点；规则对任何来源通用，不写死具体名称；只在提示词与 `world_query` 说明里要求，**不在服务端改写回包**（#150；桌面设计器侧的同类规则是 #145，测试见 `tests/desktop-time-basis.test.ts`） | `server/harness/prompts.ts`（外部系统数据规则）、`server/world/tools.ts`（`world_query` 说明；`capQueryData` 裁剪只缩短数组，标量字段保留） | `tests/world-time-basis.test.ts`、`tests/desktop-time-basis.test.ts` | A（规则在提示词里、`time_base` 原样到达模型已有测试）；真实模型是否照做 C，需部署环境用真实会话验收（问「WO-1 是否迟交、迟了多久」并确认回答说明了这是仿真数据） |
| F-WLD-19 | **绑定时间基与分列时间上下文**（#244）：`decodeDescribe` 保留 `capabilities.binding.time_basis`（`run_virtual_minute` / `per_request` / `snapshot`）；Observe/Query/Subscribe 可选透传 `time_context`（业务截止、采集、原观测、结构化范围、水位及冻结规则）；工具与桌面盖 `received_at`；仅有 `as_of` 时标「口径未声明」。只读刷新不推进仿真。桌面可导出读取证据，业务截止与本机接收保持分列 | `server/world/wire.ts`、`server/world/validate.ts`、`server/world/types.ts`、`server/world/tools.ts`、`server/desktops.ts`、`src/shared/worldTime.ts`、`src/shared/desktopReadLog.ts`、`src/components/DesktopWorkspace.tsx` | `tests/world-time-semantics.test.ts`、`tests/world-protocol.test.ts`、`tests/desktop-read-log.test.ts` | A（假服务与纯函数）；双传输 + 真实 MOM 冻结分钟联调 C（对接 MOM-MCP#448） |
| F-WLD-20 | **来源权威站点投影**（#245）：`site_time` 原样展示；班次窗口格式化沿用 `shift.start` 固定偏移，不用本机 IANA tzdb 重投影；站点投影与业务 UTC 冲突则拒收。桌面导出保留来源站点时刻、偏移和规则版本 | `src/shared/worldTime.ts`、`src/shared/scenarioShiftCapacityCore.js`、`server/world/validate.ts`、`src/shared/desktopReadLog.ts`、`src/components/DesktopWorkspace.tsx` | `tests/world-time-semantics.test.ts`、`tests/scenario-shift-capacity.test.ts`、`tests/desktop-read-log.test.ts` | A；跨 Node/浏览器 tzdb 与真实 MOM chrono-tz 规则版本对照 C（对接 MOM-MCP#449） |
| F-WLD-23 | **站点班次窗口**（#262）：维护者配置固定偏移、生产日起点和班次后，服务端按本轮固定时刻解析当前班次与上一班。夜班跨午夜归开班日。仿真和快照只用来源站点时刻，不用墙钟。缺配置时停止班次判断。会话顶栏和桌面顶栏显示同一班次；回到前台时重读 `GET /api/world/shift-window`，已保存的报告窗口不改写 | `src/shared/siteShift.ts`、`src/shared/worldTime.ts`、`server/world/siteCalendar.ts`、`server/world/tools.ts`、`server/world/routes.ts`、`src/app/useShiftLine.ts`、`src/components/DesktopWorkspace.tsx` | `tests/site-shift.test.ts` | A；真实 MOM 班历联调 C（对接 MOM-MCP#457） |
| F-WLD-21 | **相对日期与跨源对账**（#246）：`describeToday` 只约束现实/新闻日期；世界工具按来源投影给出 `relative_window`（站点今天、缺锚只报分钟、有站点班次配置时给出当前班和上一班，否则上一班不可用、最近 24 小时按 1440 分钟）；同一次分析读到第二个世界后，`TimeSliceLedger` 调用 `assessCrossWorldReconcile`，无共同截止、同一运行提交证据或完整覆盖时标不可精确对账；桌面在已读两个世界时显示同一结论 | `server/clock.ts`、`server/harness/dataTools.ts`、`server/world/tools.ts`、`server/world/timeSliceLedger.ts`、`src/shared/worldTime.ts`、`src/shared/desktopReadLog.ts`、`src/components/DesktopWorkspace.tsx` | `tests/world-time-semantics.test.ts`、`tests/world-time-basis.test.ts`、`tests/world-tools.test.ts`、`tests/desktop-read-log.test.ts` | A（提示词、服务端结论与桌面展示）；真实模型样例与同屏 MES/ERP 对账 C（对接 MOM-MCP#450） |
| F-WLD-16 | 配置文件自动定位（`AGENTPOD_WORLDS_FILE` + 常见目录探测并在设置页展示路径；策略文件同目录跟随且支持 `AGENTPOD_WORLD_POLICY_FILE`）、统一外部系统探测入口（`POST /api/world/probe` 自动识别单个世界（读 `world.describe`）vs 外部通用 MCP 只读审计；接入走 `POST /api/world/connect` + Agent 评估报告可复制；HTTP/HTTPS only，按需保存令牌至 `.agentpod_world_tokens.json` `0600`，拦截链路本地/云元数据 SSRF） | `server/world/config.ts`、`server/world/policy.ts`、`server/world/discovery.ts`、`server/world/routes.ts`、`server/world/httpCaller.ts`、`server/world/mcpCommon.ts`、`src/components/WorldSettingsPanel.tsx` | `tests/world-discovery.test.ts`、`tests/auth.test.ts` | A（用本地 HTTP 单世界假服务、通用 MCP 与假服务测试通过）；浏览器界面交互、真实远程 MOM-MCP 与真实模型摘要表现 C |
| F-WLD-17 | 外部世界**停用 / 启用 / 切换**：设置页可停用已配置的世界（不探测、不进模型视野、调用按“不存在”拒绝、业务域声明立即撤销，同域另一个世界马上恢复），再启用时先握手确认业务域，同域已有权威来源则返回 409 由界面确认“是否切换”，切换一次落盘；停用记录只存策略文件（跟随 `AGENTPOD_WORLDS_FILE` 目录），配置与令牌不动；同域停用备用直接陈列在所属业务域下支持一键切换；全部停用时模型工具面不出现 world 工具 | `server/world/registry.ts`、`server/world/policy.ts`、`server/world/routes.ts`、`server/world/config.ts`、`src/shared/worldDomains.ts`、`src/components/WorldSettingsPanel.tsx` | `tests/world-connection.test.ts`、`tests/world-discovery.test.ts` | A（注册表、策略文件、HTTP 路由与汇总自动测试；新版同域备用直连切换布局未在浏览器实测 C） |
| F-WLD-18 | **同一业务域同一时刻只绑定一个外部来源；没有对照源**。多个连接可以同时配在清单里，只有“已连接”的才算绑定（停用的不占名额，可在设置页切换）；桌面和对话走同一个出口，没有“只读对照源”。新增、同 ID 改绑和启用共同校验候选，确认绑定到请求及文件状态（回环 HTTP 与 `tests/world-settings-binding.test.ts` 的交互逻辑测试）。**部署锁** `AGENTPOD_WORLD_LOCK=1`：服务端对停用 / 启用 / 切换、新增世界与发现探测（含 `POST /api/world/probe`）直接 HTTP 403，设置页隐藏相关入口并显示说明；操作开关、确认来源变化、测试连接与刷新不受影响；只认 `1`，其他取值不算锁定 | `server/world/lock.ts`、`server/world/routes.ts`、`server/world/registry.ts`、`server/world/config.ts`、`src/components/WorldSettingsPanel.tsx` | `tests/world-routes.test.ts`、`tests/world-tools.test.ts`、`tests/world-domain-declare.test.ts`、`tests/world-connection.test.ts` | A（路由、注册表与加载边界的自动测试）；**设置页只读的界面表现没有在浏览器里核对**；部署环境下锁是否生效 C，见部署验收清单 T-WLD-01 |

#262 对照旧单的覆盖：

| 旧单 | 已由既有交付覆盖 | #262 补上的缺口 | 仍未测 |
| :-- | :-- | :-- | :-- |
| #244 时间基与分列时间 | 绑定时间基、业务截止 / 采集 / 接收分列、只读不推进仿真 | 一次分析固定服务端时刻；延迟数据单独标出业务截止 | 真实 MOM 冻结分钟联调 |
| #245 站点投影 | 来源 `site_time` 原样展示，不用本机 tzdb 重投影 | 无投影时只用维护者固定偏移归班；偏移不一致则停止班次判断 | 真实 MOM 规则版本对照 |
| #246 相对日期与对账 | 站点今天、缺锚只报分钟、跨源不可对账时披露缺口 | 有班次配置时给出当前班和上一班；仿真缺站点时刻仍不可用 | 真实模型会话与同屏对账 |

## 11. 制造运营工作桌面（G-UI）

| ID | 功能与可验收结果 | 代码 | 自动测试 | 验证 |
| :-- | :-- | :-- | :-- | :-- |
| F-DSK-C2 | 专属会话按设备编号关联同一只读来源的设备总览与当前区间，拒绝跨水位拼接，名称缺失保留编号。 | `server/desktopDeviceList.ts`、`server/desktopEquipment.ts` | `tests/desktop-equipment.test.ts`、`tests/world-query-harness.test.ts` | 隔离回包与草稿读写，现场待验 |
| F-DSK-LIVE | 会话凭据、新桌面首次固化、班次/生产日/工作日滚动、HTML 只读业务区块拆分与整页恢复、统一布局验证和固化、跨版本删除保护与归档恢复、自动刷新 | `server/componentBinding.ts`、`server/componentDraft.ts`、`src/components/LayoutPreview.tsx`、`src/components/ComponentDraft.tsx`、`src/components/HomeBoard.tsx` | `tests/world-query-harness.test.ts`、`tests/site-shift.test.ts`、`tests/component-layout-browser.test.ts`、`tests/desktop-blocks-browser.test.ts` | A（工具链和接口）；B（Chromium 通过本地草稿接口和模拟制造来源验证零桌面首次固化与打开，模拟接口验证声明式区块读数、预览刷新与断网时清除旧核验结果、定时、暂停、手动刷新和布局发布切换） |
| F-DSK-HOME | 个人首页静态快照、批量加入、排序和移除。按桌面展开会话，跨域搜索，设计专注与草稿预览 | `src/components/HomeBoard.tsx`、`src/components/ComponentDraft.tsx`、`server/componentDraft.ts`、`src/components/ChatHistorySidebar.tsx` | `tests/component-draft.test.ts` | A（存储）；B（本机 Chromium，模拟普通会话，批量添加、排序、专注切换、跨域搜索） |
| F-DSK-01 | 侧栏「会话 \| 工作桌面」切换。进入桌面先读清单：加载中不给建议，失败只提示重试；有桌面时按上次运行、置顶、清单首项恢复；空清单只给一个提议（有核对过的分析时附最多 6 条可直接选用），不自动新建设计会话，也不显示重复的新建按钮。运行桌面默认保留左侧栏原有开合与宽度，只占右栏；标签栏最右侧图标进入完整全屏（隐藏侧栏和标签栏，声明式画布），右上角浮动图标或 `Esc` 退出。运行态收起重新设计和源码到「更多」，浮动会话仍可拖动、展开、最小化 | `src/shared/desktopEntry.ts`、`src/components/ChatHistorySidebar.tsx`、`src/app/useDesktopStore.ts`、`src/app/useDesktopEntry.ts`、`src/components/DesktopWorkspace.tsx`、`src/shared/sidebarLayout.ts` | `tests/desktop-entry.test.ts`、`tests/sidebar-layout.test.ts` | A；B（本机 Chromium：延迟、失败重试、空清单、归档计数、带附件草稿往返资产中心、桌面与手机宽度打开已有桌面） |
| F-UI-01 | 会话右上角「资产与能力」打开全页中心，迁入业务连接、技能和工作流。`?settings=` / `#settings=` 以及应用内旧跳转：world、skills、dag 进中心对应页，模型、密钥、记忆和高级权限仍开设置。打开中心不丢输入、附件、滚动和侧栏偏好 | `src/app/useSettingsSurfaces.ts`、`src/components/SettingsSurfaces.tsx`、`src/components/UnifiedSettingsModal.tsx`、`src/shared/settingsTabs.ts`、`src/components/WorldSettingsPanel.tsx` | `tests/settings-tabs.test.ts` | A；B（本机 Chromium：右上角进入全页中心、`?settings=skills` 旧链接、返回后草稿和附件仍在） |
| F-UI-02a | **班次达成偏差**：来源声明 `shift_attainment@2` 并通过验证才可用，不依赖本机班历。须给齐产线、班次、开班日期。翻完订单页，同窗读设备损失与质量良率（缺了照常出结论并记缺口），时间窗裁到数据已覆盖的时刻（仿真与实时来源同一规则），截面不一致整组重读一次。来源无法按产线归属时合格量标为运行级，不给达成率；待检量一律标为运行级；`-0.0` 归一。每条结论带证据编号 。资产中心「可做的分析」里填范围直接运行，展示事实（含本线 / 整个运行标记）、线索、说明、缺口和证据编号。「写入会话」由轻量模型复述，服务端核对证据编号和数字，不过就按报告原样列出。来源无法按产线归属时可做单产线确认（策略文件，受部署锁约束，绑定产线名与来源指纹，换源失效） | `server/shiftAttainment.ts`、`server/analysisCatalog.ts`、`src/shared/analysisCatalog.ts`、`src/shared/shiftAttainment.ts`、`src/components/ShiftAttainmentRunner.tsx`、`src/components/AnalysisCatalogPanel.tsx`、`server/attainmentNarration.ts`、`server/world/policy.ts`、`server/world/registry.ts`、`server/world/routes.ts` | `tests/shift-attainment.test.ts`、`tests/attainment-narration.test.ts` | A（假世界子进程；模型用桩函数）；B（本机 Chromium 接假世界：[界面](evidence/shift-attainment.png)、[写入会话（模板分支）](evidence/shift-attainment-chat.png)、[单产线确认](evidence/shift-attainment-single-line.png)）；真实 MOM-MCP 与真实模型未联调 |
| F-UI-02b | **FMEA 现场证据核对**：上传含 FMEA、频度评分表和控制计划的 Excel，或用内置模拟样例。按“现场代码”精确对应缺陷现象和设备故障，用 95% 区间判断频度评分是否不符，列出发生过但 FMEA 没覆盖的失效和控制计划缺口。S、D 只照抄，不调用模型，文件不保存（[规则](FMEA_EVIDENCE_CHECK.md)） | `src/shared/fmeaEvidence.ts`、`server/fmeaCheck.ts`、`src/components/FmeaCheckPanel.tsx` | `tests/fmea-check.test.ts` | A（假世界子进程）；B（线上 MOM-MCP 模拟工厂数据加模拟 FMEA）；真实 FMEA 与真实工厂数据未验证 |
| F-UI-03 | **知识与规则**（#267）：条款保存版本、生效区间、适用对象和审批状态。事件按发生时间选版本，实时按当前版本重验。阈值相等、超限、单位不一致和冲突分别处理。会话和浮窗选段纠错默认不入库；勾选提交后进入中心，可共用任务、批量标注，确认时须写明单位、阈值和边界。只有 SOP、没有现场数据时只起草清单 | `src/shared/knowledgeRules.ts`、`server/knowledgeStore.ts`、`src/components/KnowledgePanel.tsx`、`src/components/CorrectionAction.tsx` | `tests/knowledge-rules.test.ts` | A |
| F-UI-03a | **知识候选**：FDE 点“整理会话”后，用轻量模型从会话中用户自己的话里提取口径、名称对应、规则和经验。代码核对原话真实存在，合并相同说法，提示同主题的不同说法，把影响数字、被纠正过、多次出现的排在前面。确认前须写适用范围，本机的候选不参与回答和计算；确认后导出，由维护者导入 MOM-MCP，之后见 F-WLD-KN。每条消息只看前 4000 字，附件内容不参与。已用 4 个虚构会话在本地 Qwen 9B 和真实浏览器走通，真实会话的提取质量待验收 | `server/knowledgeCandidates.ts`、`src/shared/knowledgeCandidates.ts`、`src/components/KnowledgeCandidates.tsx` | `tests/knowledge-candidates.test.ts` | A |
| F-UI-03b | **指标口径核对（FDE 取数引导）**：写下客户的指标和定义，轻量模型分两步从能力卡片里挑候选字段，只能按代码给的序号选；模型超时或输出无效时改按文字相似度找，并在界面说明。没有合适的字段时生成连接器任务说明。FDE 试读几条，对照原系统后记一致或不一致。来源绑定、映射版本或字段说明变了，记录自动失效且不再导出。导出文件由 MOM-MCP 导入后，写报告时的口径检查才会用到。已用真实 MOM-MCP 程序（模拟工厂数据）、glm-4.5-air 和真实浏览器走通查找、试读、登记、导入、生效；真实工厂和本地模型待验收。模型可能给出不相关的字段（glm-4-flash 对来源里没有的“客户投诉数”仍给了 3 个），要靠 FDE 判断；引用别的查询返回值的参数不能在这里试读 | `server/metricChecks.ts`、`src/shared/metricChecks.ts`、`src/components/MetricChecks.tsx` | `tests/metric-checks.test.ts` | A |
| F-WLD-KN | **已确认的业务知识**：来源发布 `produces: confirmed_knowledge@1` 的查询时，写分章报告和分段分析在读到该来源的业务数据后，由代码自动附上，写明不是现场数据、只在适用范围内使用；与要求最像的排在前面，放不下时写明截断；读不到时照常写并说明。只有知识、没有业务数据时不附，不算取到材料。普通问答、数据故事流程和 Pi 不自动附上，模型可以自己查。已用真实 MOM-MCP 程序走通导出、导入、取材；知识对成稿质量的影响未验证 | `server/exec/dataMaterials.ts`、`server/world/types.ts` | `tests/evidence-pack.test.ts` | A |
| F-UI-02 | **可做的分析**（#263）：中心分两栏：「可以做成工作桌面」列出按已接入来源试读过的建议（同 F-DSK-02），「直接在会话里分析」列出分析定义，文字和业务域筛选同时作用于两栏。班次产能只在来源声明 `shift_capacity_snapshot@2` 且连接验证通过后标为可用；缺站点班次时为部分可用，并区分缺文件、无匹配、多重匹配和无效配置。只安装技能或只有文档时不可用。同一分析只出现一次。开始分析只写入空草稿；缺班历时草稿写明仅可读快照，班次判断不可用，按钮为「读取快照」。缺产线与缺班历分开拒绝。同一轮里班次快照在班历缺口下只向来源读取一次。`enterpriseAssets: none` 时会话不调用世界工具，Direct 和 Native 都隔离历史与文档。限定范围按卡片传入产线、班次、开班日期并复核返回值。使用最新连接验证，换源或策略变更后要求复验。缺基线不推断产能 | `src/shared/analysisCatalog.ts`、`server/analysisCatalog.ts`、`src/components/AnalysisCatalogPanel.tsx`、`src/components/SettingsSurfaces.tsx`、`server/harness.ts` | `tests/analysis-catalog.test.ts` | A；[假源界面](evidence/analysis-catalog.png)。本地 MOM-MCP 3f115f62 隔离仿真验证范围、证据和缺基线降级，真实部署仍待验证 |
| F-UI-04 | 会话收集桌面快照（#264），按目标和基础版本隔离，版本冲突拒绝覆盖，撤权试算保留占位 | `server/componentDraft.ts`、`src/components/ComponentDraft.tsx`、`src/shared/componentDraft.ts` | `tests/component-draft.test.ts` | A；[隔离会话界面](evidence/component-draft.png) |
| F-UI-05 | 本机网格预览（#265），增量填空、锁定位置、显式重排、撤销重做 | `src/shared/componentLayout.ts`、`src/components/LayoutPreview.tsx` | `tests/component-layout.test.ts` | A；[离线预览](evidence/layout-preview.png) |
| F-UI-06 | 浮窗意图、候选版本冲突与重复提交（#266） | `src/shared/desktopIntent.ts`、`server/desktopRoutes.ts`、`server/desktops.ts` | `tests/desktop-intent.test.ts`、`tests/desktops.test.ts`、`tests/desktop-blocks.test.ts` | A；[隔离界面](evidence/floating-layout.png) |
| F-UI-08 | 站内只读检查（#270） | `server/watch.ts`、`src/components/WatchPanel.tsx`、`src/shared/watch.ts` | `tests/watch.test.ts` | A；[模拟发现与追问](evidence/watch.png) |
| F-UI-09 | 看板参数写坏（键名混进 JSON 标点、`childrenJson` 无法解析）时不显示，改由模型在正文里写组合看板，没写时只附查询明细；`emit_report_ui` 只声明常用字段 | `server/boardCheck.ts`、`server/harness/dataTools.ts`、`server/harness/modelCall.ts`、`server/gateway.ts` | `tests/board-check.test.ts` | A；坏参数取自 qwen3.8-27b 的真实输出；写坏后改在正文里写，用它在应用里试过一次，图表、表格、图示都显示。glm-5.3-flash 与 glm-5.4 用工具在应用里出“数据 + 流程”看板，各 2 次均完整显示。服务商直接拒绝的情形只用假模型测过 |
| F-UI-10 | 表格分析查询占满步数时，最后一次调用用来出看板；图表认得 `labels` / `values` 按列写法，正文里画不出来的图表给出提示并收起源码；控制图刻度和控制限按数据跨度取小数位 | `server/harness/step.ts`、`server/harness/finalAnswer.ts`、`server/harness/a2ui.ts`、`src/shared/chartRows.ts`、`src/components/A2UISurfaceRenderer.tsx` | `tests/board-check.test.ts`、`tests/chart-rows.test.ts`、`tests/a2ui-figure.test.ts`、`tests/spc-chart-browser.test.ts` | A；数据写法取自 qwen3.8-27b 的真实输出，最后一步出看板只用假模型测过成功的情形 |
| F-UI-07 | 依据本机摘要提供唯一整理入口（#269） | `src/shared/desktopHistory.ts`、`src/components/HistoryPicker.tsx` | `tests/desktop-history.test.ts` | A；[选择与来源](evidence/history-picker.png) |
| F-DSK-02 | 创建桌面首屏只有一个输入框，不选模型、分类、数据源；首屏只列已用真实数据试读通过的分析建议，要用户给的信息逐项带示例，算不出的写明原因。同一份清单也用于没有工作桌面时的首页（最多 6 条）和资产中心，选中即新建设计会话并带上已核验方案 | `src/app/useDesktopSuggestions.ts`、`src/components/DesktopDesignIntro.tsx`、`src/components/DesktopSuggestionPicker.tsx`、`src/components/DesktopDesignSessionView.tsx`、`src/shared/desktopSuggestions.ts`、`server/desktopSuggestions.ts` | `tests/desktop-suggestions.test.ts`、`tests/desktop-entry.test.ts`（假来源）；首页和资产中心入口用假来源在本机 Chromium 走通；原有 17 条主题在隔离的真实 MOM-MCP（七天模拟数据）上逐条填值试读通过；新增的「尺寸做得稳吗（Cpk）」按规格版本分段，MOM-MCP#579 修复后，同一来源上 10 段全部算得出。另有 5 条「返工吃掉多少时间」「哪些在制拖得久」「量具测得准吗（MSA）」「不良跟着哪台机床」「保养逾期的设备在出故障吗」在同一来源上试读通过，未生成页面。返工成功率、停机损失的待机原因和「缺陷长什么样」用线上真实 MOM-MCP（模拟工厂数据）试读通过，共 24 条全部通过，未生成页面 | B |
| F-DSK-02a | **AI 提议的分析**：资产中心点「让 AI 再想几项」，桌面设计模型根据接口说明（不含业务数据）提出最多 6 项预设主题之外的分析。代码只接受枚举和布尔参数，填了编号、时间等条件或名称里写了时间范围、百分比的整条不列，拒绝写入类和跨来源，不采纳模型写的“允许为空”、统计范围、异常状态、接口用途和单位，再用同一套核验逐条试读，并在试读结果里写明实际读取条件；通过的标明 AI 提议，没通过的列原因。来源说明有变化或服务重启后失效。接口说明按窗口由详到略选用 | `server/desktopProposals.ts`、`server/desktopDesigner.ts`、`src/shared/desktopSuggestions.ts`、`src/components/AnalysisCatalogPanel.tsx`、`src/components/DesktopSuggestionPicker.tsx` | `tests/desktop-proposals.test.ts` | A（假来源、桩模型）；B（真实 MOM-MCP 模拟工厂数据 + `glm-5.4`，跑过一次：提 5 项，3 项通过，2 项因没有数据未列出，约 138 秒；本机 Chromium 从生成到打开已核验方案走通）。提议是否有业务价值未评估，本地 35B 约需 7 分半（时限 15 分钟），首次提 5 项过 1 项，修正汇总区块类型的写法后再跑一次，提 5 项过 4 项，1 项没有数据 |
| F-DSK-03 | #254 服务端固定复核项目，必要条件阻断，范围外建议须确认（模型桩测试）。桌面设计 Agent 读取能力卡、逐项试读、复核字段、用户确认。必需缺口或关键问题阻止生成。规划疑点经独立复核后须显式确认范围（#258），生成及固化时重验。#293 传递与版本绑定的区块纠错摘要；反馈有效时不重复试读，缺失或过期时才按当前规格补读一次，并区分接口试读成功和区块失败。现场待验。设计请求的预算按所用模型的上下文窗口设置计算，读不到时按 32768；复核备注写成单键对象时按代码处理。页面生成写满输出上限时放宽额度重试一次，并在执行记录和日志里写明思考用量 | `src/shared/desktopSpec.ts`、`src/shared/desktopData.ts`、`src/shared/desktopCorrection.ts`、`server/desktopAudit.ts`、`server/desktopDataCheck.ts`、`server/desktopDesigner.ts`、`server/desktopRoutes.ts`、`src/components/DesktopDesignOfferCard.tsx` | `tests/desktop-spec.test.ts`、`tests/desktop-data-check.test.ts`、`tests/desktop-conversation.test.ts`、`tests/desktop-correction-feedback.test.ts` | A |
| F-DSK-04 | 对话先行：「可生成」卡片是唯一生成入口，文字「生成吧」不触发；输入框只有一个发送按钮 | `src/components/DesktopDesignOfferCard.tsx`、`src/shared/desktopConversation.ts` | `tests/desktop-conversation.test.ts`（卡片状态判定，含规格变化后卡片过期） | A；B（模型为脚本化） |
| F-DSK-05 | 候选用版本号标识，固化时沿用候选编号 | `src/components/DesktopDesignRoundCard.tsx`、`src/shared/desktopTypes.ts` | `tests/desktops.test.ts` | A |
| F-DSK-06 | 右侧桌面预览面板，支持全屏（页内覆盖层，声明式画布） | `src/components/DesktopDesignPreviewPanel.tsx` | — | B；非 Chromium、真实生成页面 C |
| F-DSK-07 | 窄屏「对话 \| 预览」分段切换；两栏收成单栏时停在预览（输入框有焦点时留在对话） | `src/components/DesktopDesignPreviewPanel.tsx`、`src/components/DesktopDesignSessionView.tsx` | — | B（仅 Chromium） |
| F-DSK-08 | 输入法组合输入时 Enter 不误发送 | `src/shared/ime.ts` | `tests/ime.test.ts` | A；真实中文输入法 C |
| F-DSK-09 | 固化：审查权限差异，同一桌面 ID 原地换新激活版，旧版可归档 | `server/desktops.ts`、`src/components/DesktopSolidifyModal.tsx`、`src/components/DesktopArchiveModal.tsx` | `tests/desktops.test.ts` | A |
| F-DSK-10 | 运行态只读激活版；`/:id/invoke` 不信任请求体里的模式 | `server/desktopRoutes.ts` | `tests/desktops.test.ts` | A |
| F-DSK-11 | 宿主渲染清单，不执行桌面 HTML | `src/components/DeclarativeLiveDesktop.tsx` | `tests/desktop-blocks-browser.test.ts` | B（Chromium 模拟接口） |
| F-DSK-12 | 服务端刷新频率下限，按桌面与绑定计数；多个页面的相同读取 5 秒内共用一次结果，同一来源操作合计每分钟有上限（进程内存，重启清零） | `server/desktopThrottle.ts` | `tests/desktop-throttle.test.ts` | A；只限制桌面读取，对话里的世界工具不受限 |
| F-DSK-13 | 专属桌面会话、可展开的执行过程、绑定来源只读设备表和手动收集快照（#306 C2） | `src/components/DesktopFloatingChat.tsx`、`src/components/A2UISurfaceRenderer.tsx`、`server/desktopRoutes.ts`、`server/desktopDeviceList.ts`、`src/components/ComponentDraft.tsx` | `tests/world-query-harness.test.ts`、`tests/component-draft.test.ts` | #306 |
| F-DSK-14 | #306 W2 在裁剪前从用户原话提取显式排除与恢复，随规格签名并计入每次规划预算，识别到的模糊约束保留原文，命中排除的候选不写回（模型桩验证，非任意自然语言语义识别）。规划请求计入系统指令，本地模板分词或 UTF-8 字节估算，超限保留末句与规格并停止（#293，回环模拟验证）。设计会话全程重推理档，截断后保持高推理重试，解析失败或输出不含有效规格时同预算重试一次（每轮至多一次额外规划调用），失败回复区分截断、非有效规格 JSON 与未包含有效规格三种原因，成功后提供续问、模型 JSON 字符串的裸控制字符可原地恢复、整页 HTML 被多转义一层时还原一次（gpt-oss-120b 实测）、失败有诊断、Manifest 参数名按可见卡片核对，同世界精确匹配时归一重复前缀；生成提示仅为规格绑定展开完整字段，其他操作保留摘要；按字段类型和已声明路径生成界面，只读刷新 SDK 在读取失败时保留最近成功界面，提示错误或等待秒数并恢复刷新按钮 | `server/desktopDesigner.ts`、`server/desktopRoutes.ts`、`src/shared/desktopTypes.ts` | `tests/desktop-spec.test.ts`、`tests/desktops.test.ts`、`tests/desktop-operation-resolve.test.ts`、`tests/desktop-world-contract.test.ts`、`tests/declarative-e2e.test.ts` | A（脚本化模型、卡片与直连模板）；用 Qwen3-4B-Instruct-2507、MOM-MCP `340e562` 的 SITE-A 仿真数据与 Chromium 验证「精益生产主管监控台」的查询、真实限流和模拟网络中断恢复；其余部署场景见 T-MODEL-01、T-MODEL-02 |
| F-DSK-15 | 画布到专属会话的上下文桥接。①宿主在受控读取中记录服务端真实返回的读取结果（来源、参数、观测时间与时间基、范围限制、行数、按行截断的原始行），提问时附给 agent，这是**事实依据**；②用户划选文字或点组件上的「问问这个」生成**一个**引用（上限 800 字，超出如实标注），发送一次后清除；组件正文取宿主算好的结果，图和长表留首尾并写明省略行数；预览里没有入口；③页面上筛选/输入控件的当前值与跳转联动参数一并带入。②③中的页面内容都是**页面自报、未验证**（联动参数由宿主记录，除外），上下文里逐段标注；组件声明的绑定操作只有宿主读取记录里真有才写“已确认”。**未做**：agent 自行按绑定操作重读；引用多个组件 | `src/shared/desktopReadLog.ts`、`src/shared/desktopQuote.ts`、`src/components/DeclarativeDesktopView.tsx`（两个引用入口）、`src/components/LayoutPreview.tsx`（拆分桌面）、`src/components/DeclarativeLiveDesktop.tsx`、`src/components/DesktopWorkspace.tsx`、`src/components/DesktopFloatingChat.tsx`、`src/app/desktopChat.ts`（`withDesktopContext`）、`server/desktopDesigner.ts`（生成规则） | `tests/desktop-read-log.test.ts`、`tests/desktop-quote.test.ts`、`tests/desktop-blocks-browser.test.ts`（Chromium 里点两个入口） | A（纯逻辑单测；Chromium 里挂载真实运行页组件，点组件入口和划选入口并核对引用内容）；旧 iframe 版曾在真实应用里端到端跑过，换成声明式运行页后**未重跑**：拆分桌面、触屏和部署机上的完整问答归 C 级待测 |
| F-DSK-16 | 声明式图表、明细、零值、缺失字段及文本转义 | `src/components/DeclarativeDesktopView.tsx` | `tests/desktop-chart-layout.test.ts`、`tests/declarative-e2e.test.ts` | A |
| F-DSK-18 | A2UI `scenario / shift_capacity` 班次稳态产能与人员配置试算的**确定性计算内核**（issue #104 首个 PR）：有效分钟、人员匹配、可行性约束、三态结论、证据、方案对比、陈旧判断。会话报告渲染见 F-DSK-19，旧桌面脚本试算已移除 | `src/shared/scenarioShiftCapacityCore.js`、`src/shared/scenarioShiftCapacity.ts`、`docs/A2UI_SCENARIO_GUIDE.md` | `tests/scenario-shift-capacity.test.ts` | A |
| F-DSK-19 | A2UI `scenario` 组件进入会话报告（issue #104 第二步）与**输入契约**：`emit_report_ui` 声明 `kind='scenario'`，模型只传 `snapshotId` 和要试的改动，快照与事实基线由服务端从本次分析的世界读取结果（命中 `produces: shift_capacity_snapshot@2` 的 `world_query`）取出，模型直接写的快照/基线一律拒绝；模型只拿摘要，没法照着抄；渲染端用同一内核现算并显示数据来源与时点；内核 `shift_capacity@1.1.0` 增加人数池（班组汇总、无姓名）和效率系数（缺省按名义节拍并明说）。参数草案、重算、「已过期」提示、恢复基线、方案对比、选中工序证据、不可行 / 无法核验 / 无法计算的如实展示 | `src/components/ScenarioCard.tsx`、`src/components/A2UISurfaceRenderer.tsx`、`src/shared/scenarioShiftCapacity.ts`、`server/world/snapshotLedger.ts`、`server/world/tools.ts`、`server/harness/dataTools.ts`、`server/gateway.ts`、`docs/SCENARIO_SNAPSHOT_CONTRACT.md` | `tests/scenario-card.test.ts`、`tests/scenario-snapshot-contract.test.ts`、`tests/scenario-pools-efficiency.test.ts`、`tests/scenario-shift-capacity.test.ts` | A + B + 部分 C 已验（真实 Chromium 点过交互但**早于输入契约收口**，用的是夹具数据；假世界上走通了完整主循环。**部署 agent 2026-12-15 在 [#119](https://github.com/Grant-Huang/AgentPod/issues/119#issuecomment-7747071173) 报告：真实 9B 模型 `qwen3.8-9b` 在会话里完成 `world_query`（读快照）→ `world_describe` → `emit_report_ui`，`scenario` 组件被触发；`record_gap` 被账本按防噪规则拒绝（本轮读取未失败、只是维度缺失），模型如实说明缺可用总人数；无越界写入。** 我只核对了账本拒绝文案在 `server/world/gaps.ts`，其余来自该评论，未独立复跑。**同一 issue 后续补记（[评论](https://github.com/Grant-Huang/AgentPod/issues/119#issuecomment-7747300708)）**：MOM-MCP 提交 `1742bb2`（我核对过它含 `ca493f0`，其后另有 9 个提交；但评论里写的合并标题 #355 与该提交号对不上，`1742bb2` 实为 #358 的合并，#355 是 `96065a4`）；登记、一致性检查（15 通过 / 0 失败 / 1 提醒 / 2 跳过）、能力卡片带 `produces`、快照字段带时区偏移且班组匿名、缺班组与工时的班次省略字段而不是补零、读取前后水位一致、越界产线被拒，均报告通过。**数据是部署 agent 自己在测试场景里登记的，不是真实工厂数据；这些步骤的原始输出只在评论里，我没有独立复跑。** 评论里「73 条抽取、引文 73/73」一句看起来是会议纪要的结果，和本功能无关，我没有采信。**仍未验证**：真实工厂的登记数据，见 C） |
| F-DSK-20 | 桌面专属会话沿用会话试算路径，旧页面脚本入口已移除 | `server/world/snapshotLedger.ts` | `tests/scenario-card.test.ts` | A（会话组件） |
| F-DSK-21 | 已固化桌面绑定的世界不可用时，在桌面顶部提示原因（issue #121）：`GET /api/desktops` 的摘要带 `affectedWorlds`（业务域冲突、服务不可用、已不在配置中），界面显示世界名与固定说明；只标注，不改调用行为；读总览最多等 3 秒，失败或超时不影响列表 | `server/desktops.ts`、`server/desktopRoutes.ts`、`src/shared/desktopTypes.ts`、`src/components/DesktopWorkspace.tsx` | `tests/desktop-affected-worlds.test.ts` | A + B（真实服务加两个同业务域假世界，真实 Chromium 看提示条，1400 与 390 宽度；脚本化假世界，不是真实 MOM-MCP。「显式 pin 只读世界并存」（#99 方向）没做；列表只在重新读取时刷新，「刷新」按钮不会重读） |
| F-DSK-22 | 桌面绑定 ID 由服务端先定（issue #133）：规格里每个绑定的标准 ID 由 `worldId` + `operationId` 确定性派生，写进设计器提示词要求 Manifest 与页面 `invoke` 原样使用；模型输出后只校验不改写，不一致时在 `warnings` 里报告。固化路径本来就不改写 ID，此前的差异来自同一端点在不同提示词下让模型起了不同的名字；规格之外模型自己加的操作仍由模型起名 | `src/shared/desktopSpec.ts`、`server/desktopDesigner.ts` | `tests/desktop-binding-ids.test.ts`、`tests/desktop-binding-id-stability.test.ts` | A（自动测试 + 4 个变异检查）。**未验证模型是否真的照提示词用约定 ID**：需要部署 agent 用 #133 里的两个请求在真实模型上复测；这是降低漂移，不是保证 |
| F-DSK-23 | 绑定的操作名与世界卡片对账（issue #139）：模型把带域前缀的操作 `mes.analysis.read_work_order_flow` 写成裸名 `read_work_order_flow` 时，此前规格与固化都放行，运行态按卡片 ID 精确匹配才报「该世界没有这项查询操作」。现在 `resolveOperationId` 对账：卡片里恰好一个操作以「.<该名字>」结尾才归一成完整 ID（边界必须是点号），多个对应不猜，对不上只给「最近似」提示、绝不自动采用。**规格阶段**（`normalizeSpec`）：归一并写进假设；对应多个操作变成必须回答的问题（规格被阻止）；对不上转成带提示的数据缺口。**Manifest 阶段**（`verifyAndNormalizeManifest`，设计预览、预览调用、固化三条路径都会经过）：把 `operationId` 改成完整 ID，页面调用用的绑定 `id` 不变，并在 `warnings` 里说明；对不上时报「最近似」。设计器提示词也要求 `operationId` 逐字照抄卡片里的完整 ID | `src/shared/desktopSpec.ts`、`server/desktopDesigner.ts` | `tests/desktop-operation-resolve.test.ts` | A（自动测试 + 7 个变异检查；含「裸名运行态返回 400、归一后返回 200」的端到端对照）。**未用部署环境的真实世界卡片复测**。**已固化的旧桌面不会自动修复**：它们存的仍是裸名，需要重新进入设计会话再固化一次；对不上卡片的绑定目前只告警，不阻止固化（管理员关闭的操作在设计预览里同样查不到，若直接阻止会误伤） |
| F-DSK-24 | 固化前页面脚本语法检查（issue #152）：模型写的页面脚本有语法错误（例如三元表达式缺 else）时，整块脚本不解析，页面永远停在「正在初始化…」。现在 `solidify-round` 在固化前对每个无 `src` 的内联经典脚本做只解析不执行的语法检查，失败返回 400（`PAGE_SCRIPT_SYNTAX`，带脚本块序号、页面行号与引擎报错），不新建也不替换，旧版本原样保留；设计出稿时同样检查，但只把问题写进预览的 `warnings`，不阻止查看草稿。`type="module"`、带 `src`、JSON 数据块不检查 | `server/pageScriptCheck.ts`、`server/desktopRoutes.ts`、`server/desktopDesigner.ts` | `tests/page-script-check.test.ts` | A（7 条自动测试 + 2 个变异检查：关掉路由闸门、让检查函数不再解析，测试都会失败）。**部署环境已验证**（部署 agent 复测，[#144](https://github.com/Grant-Huang/AgentPod/issues/144)，部署提交 `8af9cb0`，真实 Chromium）：坏页面返回 400 加行号且桌面数不变；v3 试算台的 html 原样固化返回 200，不误报；重新设计并固化 `desk_mxp3n79s` 后无 `SyntaxError`、页面不再卡在「正在初始化…」。试算卡的重算、恢复基线、缺 `currentAllocation` 时的「无法试算」是用**拦截注入的合成快照**验证的；用真实快照读取时因 `NOT_VISIBLE` 失败，页面如实显示失败，没有编造数据。**设计出稿时的 `warnings` 提示没有自动测试**（需要真实模型输出，部署复测中模型这次没写出语法错误，所以也没有在真实输出上看到）；**已固化的旧桌面不会被回头检查**，只有 `desk_mxp3n79s` 已重新固化；**只检查语法**，页面是否使用 scenario 组件不受约束（模型可能自绘表单，部署 agent 已观察到） |
| F-DSK-25 | Observe、Subscribe、Query 顶层时间基及 Query 的 data.time_base 贯穿解码、模型、桌面；副顶栏按世界区分来源，并固定标明仿真 / 实时 / 历史快照（取自 `time_context.kind`）。时刻统一为带偏移的 RFC 3339，区块、时间轴、趋势、设备清单和班次达成对仿真与实时来源用同一套代码 | `server/world/wire.ts`、`server/desktops.ts`、`src/shared/desktopTypes.ts`、`src/components/DeclarativeLiveDesktop.tsx` | `tests/world-tools.test.ts`、`tests/world-protocol.test.ts`、`tests/desktop-time-basis-status.test.ts`、`tests/desktop-time-sources.test.ts`、`tests/desktop-equipment.test.ts` | stdio 假服务与纯函数测试；用本地真实 MOM-MCP（MOM-MCP#581 分支）联调：五域样例双端测试 9 项通过；2 天近期仿真数据上 23 个分析主题全部试读通过，把同一份回包改称实时来源后结论一致。真实客户的实时来源未验证。统一时刻之前的记录：MOM-MCP `ad46c98` 本地预热 120 分钟、种子 43，核对了 Observe 时钟 120、首事件时钟 45 和 `run_virtual_minute` |
| F-DSK-26 | 运行态写入返回 HTTP 403 与 WRITE_NOT_ENABLED，预览与运行入口分离 | `server/desktops.ts`、`src/components/DeclarativeLiveDesktop.tsx` | `tests/desktops.test.ts` | A（服务端） |
| F-DSK-27 | #193：单对象读前校验 ID；显式列表继续应用列表策略 | `server/desktops.ts` | `tests/desktop-world-contract.test.ts` | A（预览、运行态、策略与调用次数）；真实部署见 T-UI-07 |
| F-DSK-28 | #194：桌面文件落盘后发布状态；损坏原件保留；固化元数据和归档副本一起保存 | `server/desktops.ts`、`server/desktopRoutes.ts` | `tests/desktop-world-contract.test.ts` | A（写入与重命名故障、重启读回及重试） |
| F-DSK-29 | #195、#196：试读筛选与枚举控件、世界摘要约束和完整定义 | `server/desktops.ts`、`server/desktopDesigner.ts`、`server/desktopRoutes.ts` | `tests/desktop-world-contract.test.ts` | A（引导清单、运行期策略与参数约束）；真实部署见 T-UI-07 |
| F-DSK-30 | 桌面顶部证据去重：来源、观测时间、时间基、成熟度由**外壳**统一显示，页面不再重复。副顶栏与原证据条合成一行：来源、业务时间、成熟度、时间基常驻，结果被截断或只读到一部分时「数据范围」按钮直接写明；采集、站点、本机接收时间、各项读取范围、成熟度说明和“导出证据”在点开的弹层里，运行态与设计预览共用同一组件。范围相同的操作合并成一行，只有一个来源时不重复来源名；成熟度不是“已验证”时顶栏显示“数据未验证 / 原型数据”标签，悬停说明列出哪些操作、为什么、怎么看，缺失或不认识的成熟度值按“未验证”处理，不显示原始英文值。设计器提示词改为：页面不要在标题区重画这些全局信息，只在对应数据块旁提示这一块自己的缺失（截断与分页由系统提示，见 F-DSK-33） | `src/shared/desktopEvidenceView.ts`、`src/components/DesktopEvidenceTags.tsx`、`src/components/DeclarativeLiveDesktop.tsx`、`src/components/DesktopWorkspace.tsx`、`src/components/DesktopDesignPreviewPanel.tsx`、`server/desktopDesigner.ts` | `tests/desktop-evidence-view.test.ts`、`tests/desktop-evidence-tags.test.ts` | A（纯逻辑单测）；B（真实应用 + 假世界里看过顶栏、合并与悬停说明）。**已生成的旧桌面里页面自己画的重复内容不会消失，需重设计**；新提示词是否让真实模型不再重复未验证（模型行为只能压低不能保证），归 C 级待测 |
| F-DSK-31 | 按追踪编号串查桌面加载、画布、读取与世界请求，记录失败和各阶段耗时 | `server/observability.ts`、`server/desktopRoutes.ts`、`src/components/DeclarativeLiveDesktop.tsx` | `tests/observability.test.ts` | A（统一追踪及异常分类）；部署日志留存由运行环境控制 |
| F-DSK-32 | 必需区块的字段路径、派生计算和预览证据。宿主按清单读取并校验 | `src/shared/desktopBlockCore.js`、`src/components/DeclarativeLiveDesktop.tsx` | `tests/desktop-blocks.test.ts`、`tests/desktop-blocks-browser.test.ts` | A（计算）、B（浏览器模拟接口） |
| F-DSK-33 | **部分数据固定提示**：列表只读到一部分时由系统写明条数和是否还有更多，不依赖页面文字，设计预览与运行态一致。列表区块写在表格下方（并列入核验文字），统计区块写在算法说明里；页面脚本自己画的表格宿主改不了，提示固定在画布上方；列表区块一行都没读到但来源还有更多时，也写在画布上方。只有图的区块写在图下。区块自动续页后，所有续页字段都以最后读到的一页为准。判断只取自读取结果：`has_more`、`next_cursor` / `next_offset` / `next_after_*`、`truncated`；总数只用来源给的 `total`，没有就写“来源未提供总数”；只有 `total`、没有续页字段时，与读到的位置相等算读全，更大时并列两个数并写“可能还有更多”；来源没说明而条数顶到上限（如 Observe）时写“未说明是否还有更多”。读完整时不显示。宿主只知道读了多少，不知道页面脚本实际画了几行 | `src/shared/desktopBlockCore.js`、`src/shared/desktopCoverage.ts`、`src/components/DeclarativeDesktopView.tsx`、`src/components/DeclarativeDesktopView.tsx`、`src/components/DeclarativeLiveDesktop.tsx` | `tests/desktop-coverage.test.ts`、`tests/declarative-e2e.test.ts` | A；B（真实 MOM-MCP 数据、真实 Chromium，手写页面；预览组件与运行态各看过部分、完整、总数已知、来源未说明四种情况）。真实模型生成的页面未测 |

路由策略设置与质量报表见「设置 → 路由与执行 → 路由」。`tests/route-report.test.ts` 使用固定五场景做生产 HTTP 链路回放，覆盖筛选、分位数、单次追踪和脱敏导出。外部世界和模型为测试端点。

## 12. 自动测试覆盖不到的功能（汇总）

以下功能目前没有以其为主题的自动测试，修改时需格外手动回归：

- `server/excelToSql.ts` 的列名清洗与列类型推断
- `server/governance.ts`（防重与冲突治理）
- `server/cognition.ts`（Memory · Soul · Taste）
- `server/cognitionIntent.ts`（记忆 / 宪章意图规则，路由与工具门控共用）
- `server/artifacts.ts`（产物打包）
- `server/skills.ts`（技能中心，仅文档技能有测试）

## 13. 已知未实现

员工身份与按员工授权（F-AUTH-05）、世界写入阶段（提议 → 人批准 → 受信服务执行 → 回读确认）、事件消费辅助（去重、先持久化再前移游标）。

## 14. 维护约定

- 新增、删除、重命名功能时同步更新本表；`tests/doc-sync.test.ts` 会检查文中引用的路径是否存在，但**检查不了**「验证」列写得对不对，这一列只能由改动者如实更新。
- 「验证」列写 B 的，必须是实际跑过的；只按文档或假服务推断的，不要写 B。
- 把 C 改成 B / A 之前，先在 [`docs/DEPLOYMENT_TEST_CHECKLIST.md`](DEPLOYMENT_TEST_CHECKLIST.md) 里留下可复查的结果。

## 15. 专题文档索引

[`README.md`](../README.md) · [`docs/DESKTOP_ARCHITECTURE_PRINCIPLES.md`](DESKTOP_ARCHITECTURE_PRINCIPLES.md) · [`docs/OPERATIONS_DESKTOP_SPEC.md`](OPERATIONS_DESKTOP_SPEC.md) · [`docs/OPERATIONS_DESKTOP_DESIGN.md`](OPERATIONS_DESKTOP_DESIGN.md) · [`docs/DIRECT_FIRST_ARCHITECTURE.md`](DIRECT_FIRST_ARCHITECTURE.md) · [`docs/DESIGN_ARCHITECTURE.md`](DESIGN_ARCHITECTURE.md) · [`docs/AUTH.md`](AUTH.md) · [`docs/WORLD_PROTOCOL.md`](WORLD_PROTOCOL.md) · [`docs/WORLD_ADAPTER.md`](WORLD_ADAPTER.md) · [`docs/WORLD_CARD_V1_1.md`](WORLD_CARD_V1_1.md) · [`docs/WORLD_CARD_V1_2.md`](WORLD_CARD_V1_2.md) · [`docs/WORLD_GAP_LEDGER.md`](WORLD_GAP_LEDGER.md)

分批部署与隔离恢复证据见 [#271 检查清单](DEPLOYMENT_TEST_CHECKLIST.md#271-分批验证与回退记录)。现场签收仍待完成。


### Issue 验收与成果索引

- 入口为 GitHub Actions 的 Issue handoff。总控与计划任务保留七字段，专项任务可按 README 的分类提交证据。取消不计入完成。
- 规则与索引维护见 `scripts/issue-handoff.mjs`。用 `node --test scripts/issue-handoff.test.mjs` 在模拟 API 验证类型、作者、重开与回填。现场证据由验收者核实。

### 工程验收巡检
`scripts/issue-handoff-watch.mjs` 在 Issue handoff 定时及手动运行时汇总已合并 PR 的同仓引用、原单记录、#259 独立永久链接和部署复核项。用 `node --test scripts/issue-handoff.test.mjs` 验证引用过滤、单评论幂等更新与回链隔离。此表不改变任务状态。

**#306 D2**　设备查询识别与截断复查见 server/desktopDeviceList.ts，否定说明与拒绝后决定保留见 server/desktopDecisions.ts、server/desktopDesigner.ts。回归见 tests/world-query-harness.test.ts、tests/desktop-spec.test.ts。

**#306 W2（方案 A）**　排除决定只核对结构：分区、指标、区块（标识、名称、路径、列、派生值）和绑定实参。goal、assumptions、绑定理由只是说明，不参与判定，与决定冲突时以决定为准。移除后不再被区块使用的专属绑定一并删除，仍被使用的共享接口保留。对话中新带回排除项的一轮会被拒绝；原规格里仍含排除项的组合图不拦其他修改，但会点名提示。只要规格里还有已排除内容，生成、核验、固化都返回 409；页面里的列名、图例或字段读取命中时，核验与固化同样拒绝，标题与正文段落不查。名称带展示或时间修饰词（“产量趋势”“当班产量”）、字段写成 `OEEValue` 或 `oee2` 仍算同一对象；用户的说法由模型理解、服务端核对名称：只有一处时直接执行，出现在多处、名称对不准或要恢复时列选项让用户选；排除后单独恢复的更具体名称连同它自己的字段放行，规格与页面核验同一规则，后说的算。实现见 server/desktopIntent.ts、server/desktopDecisions.ts、server/desktopDesigner.ts、server/desktopEvidence.ts，回归见 tests/desktop-spec.test.ts。

### #306 D3 隔离回归
设备列表由 server/desktopDeviceList.ts、server/desktopEquipment.ts 按产出契约匹配读取，并校验运行标识与分页水位，见 tests/desktop-equipment.test.ts、tests/world-query-harness.test.ts。server/desktopDecisions.ts、server/desktopDesigner.ts 对明确移除且候选仍含目标的情况从旧规格按名称移除，再执行完整守卫与核验，见 tests/desktop-spec.test.ts。现场待验。

W2 历史裁剪保留无法判定的用户原话，首次与重试都计入预算，必要内容超限不推理。见 tests/desktop-spec.test.ts。

独立工艺图复用 World 只读查询和 SVG 关系布局，正式批准路线和线束仿真分别核验。见[接入验收清单](DEPLOYMENT_TEST_CHECKLIST.md#已批准-svg-工艺路线现场核验)及 scripts/check-process-route.ts。

**文档证据与章节覆盖**　`server/harness/documentEvidence.ts`、`server/exec/chapterEvidence.ts` 按附件持久化复核证据，检索原文补读，比较数值差异与主题缺口。`src/shared/chatStreamReducer.ts` 归并进度，`src/components/ReadingCoverage.tsx` 展示章节、热力图、引文和核对线索。回归见 `tests/reading-coverage.test.ts`、`tests/pdf-reading.test.ts`，使用模拟模型与静态渲染。

**Native 附件问答**　普通附件支持分文件进度、同任务自动续读和逐批证据压缩，A/B 不读写普通断点。回归见 `tests/pdf-reading.test.ts`。分析、总结、精读及报告默认通读，分批覆盖不足时停止成稿。分章与精读 DAG 分别见 `server/exec/chapterReading.ts` 和 `server/dagEngine.ts`，回归见 `tests/dag-map-script.test.ts`、`tests/long-delivery.test.ts`。完整解析文本见 `server/docParser.ts`，意图和预算见 `server/exec/readingPlan.ts`，按需检索、顺序通读和引句校验见 `server/harness/reading.ts`。`tests/doc-skill.test.ts` 以回环模型验证跨批尾部证据进入最终回答，未验证生产模型。

**附件混合检索**　`server/harness/documentSearch.ts` 按页标题定位，按标题、短语和 BM25 排序。单号、金额和跨批页码见 `tests/doc-skill.test.ts`。

**PDF 财报与续读**　`server/pdfFinance.ts` 按坐标提取表格，`server/harness/pageCheck.ts` 独立读取原页并核对金额，`server/harness/readingJournal.ts` 记录全文进度。见 `tests/pdf-reading.test.ts`，真实 PDF 与回环模型，生产视觉模型待验证。

**Native 序列与预算复核**　`server/harness/seriesEvidence.ts`、`server/harness/contextBudget.ts`、`scripts/verify-spc-live.mjs`。本地回归见 `tests/series-evidence.test.ts`、`tests/world-query-harness.test.ts` 和 `tests/live-spc-report.test.ts`，真实部署待 #469 复测。

**普通问答参数核验、空结果纠错与业务截止核对**　`server/world/queryResolution.ts`、`server/world/tools.ts`、`server/world/gapTool.ts`。回归见 `tests/query-resolution.test.ts`、`tests/world-query-harness.test.ts`、`tests/world-gaps.test.ts`，真实部署复核见 #469。

### DAG 批处理
逐次预留与结算、并发批次超时、长会议预检与 A/B 命中提示见 `server/exec/dagBudget.ts`、`server/meeting/pipeline.ts`。回归覆盖见 `tests/exec.test.ts` 和 `tests/meeting-pipeline.test.ts`（本地模拟端点）。
