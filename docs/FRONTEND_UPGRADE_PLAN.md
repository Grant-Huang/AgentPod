# AgentPod v1.1 开发与验收计划

[总跟踪单](https://github.com/Grant-Huang/AgentPod/issues/259) · [设计文档](FRONTEND_UPGRADE.md)

## 分派和验收规则

1. 首批 [#260](https://github.com/Grant-Huang/AgentPod/issues/260)、[#261](https://github.com/Grant-Huang/AgentPod/issues/261)、[#262](https://github.com/Grant-Huang/AgentPod/issues/262) 可独立启动。涉及同一组件时先约定接口。单 Agent 可按编号顺序逐项交付，每项以可独立回退的 PR 提交。
2. P0 完成后能从中心找到并运行真实分析。P1 完成后能从会话积累组件、排版、启用并追问。P2 完成后能复用知识和流程。P3 开启前核查授权、预算和停止机制。
3. 每项在对应 Issue 回帖记录提交、改动范围、测试环境、逐条结果与证据、未测项、风险和回退方法。验收通过后再勾选。[#271](https://github.com/Grant-Huang/AgentPod/issues/271) 可提前准备样例，最后核对同一候选版本。
4. 现有 [#244](https://github.com/Grant-Huang/AgentPod/issues/244)、[#245](https://github.com/Grant-Huang/AgentPod/issues/245)、[#246](https://github.com/Grant-Huang/AgentPod/issues/246)、[#254](https://github.com/Grant-Huang/AgentPod/issues/254)、[#255](https://github.com/Grant-Huang/AgentPod/issues/255)、[#258](https://github.com/Grant-Huang/AgentPod/issues/258) 按各自范围继续跟踪。不得以模拟测试代替真实部署验收。

## 任务清单

> 截至 2026-12-23，#260–#270 已关闭，原单各有「已验收」交接评论，这里据此勾选；#271 仍未关闭。下文各节的验收小项没有逐条回填，以原单交接评论为准。

- [x] [#260](https://github.com/Grant-Huang/AgentPod/issues/260) P0 保留双态导航，独立资产中心与专注桌面入口（可以启动）
- [x] [#261](https://github.com/Grant-Huang/AgentPod/issues/261) P0 验证工具接入并控制调用失败与重试（可以启动）
- [x] [#262](https://github.com/Grant-Huang/AgentPod/issues/262) P0 汇合站点时间与班次规则，补齐跨端回归（可以启动）
- [x] [#263](https://github.com/Grant-Huang/AgentPod/issues/263) P0 发布可做的分析列表并带入会话（依赖 [#260](https://github.com/Grant-Huang/AgentPod/issues/260)、[#261](https://github.com/Grant-Huang/AgentPod/issues/261)、[#262](https://github.com/Grant-Huang/AgentPod/issues/262)）
- [x] [#264](https://github.com/Grant-Huang/AgentPod/issues/264) P1 从洞察组件积累可恢复的桌面草稿（依赖 [#260](https://github.com/Grant-Huang/AgentPod/issues/260)、[#263](https://github.com/Grant-Huang/AgentPod/issues/263)）
- [x] [#265](https://github.com/Grant-Huang/AgentPod/issues/265) P1 实现无需模型的快速自动布局与预览（依赖 [#264](https://github.com/Grant-Huang/AgentPod/issues/264)）
- [x] [#266](https://github.com/Grant-Huang/AgentPod/issues/266) P1 浮动会话调整布局，隔离预览并确认启用（依赖 [#264](https://github.com/Grant-Huang/AgentPod/issues/264)、[#265](https://github.com/Grant-Huang/AgentPod/issues/265)）
- [x] [#267](https://github.com/Grant-Huang/AgentPod/issues/267) P2 从文档和专家访谈沉淀可审核的知识与规则（依赖 [#263](https://github.com/Grant-Huang/AgentPod/issues/263)）
- [x] [#268](https://github.com/Grant-Huang/AgentPod/issues/268) P2 从文档与实际工作提取可复用工作流（依赖 [#263](https://github.com/Grant-Huang/AgentPod/issues/263)、[#267](https://github.com/Grant-Huang/AgentPod/issues/267)）
- [x] [#269](https://github.com/Grant-Huang/AgentPod/issues/269) P2 依据历史积累生成唯一桌面建议（依赖 [#264](https://github.com/Grant-Huang/AgentPod/issues/264)、[#266](https://github.com/Grant-Huang/AgentPod/issues/266)）
- [x] [#270](https://github.com/Grant-Huang/AgentPod/issues/270) P3 主动发现、订阅和异常去重（依赖 [#261](https://github.com/Grant-Huang/AgentPod/issues/261)、[#262](https://github.com/Grant-Huang/AgentPod/issues/262)、[#263](https://github.com/Grant-Huang/AgentPod/issues/263)、[#267](https://github.com/Grant-Huang/AgentPod/issues/267)、[#268](https://github.com/Grant-Huang/AgentPod/issues/268)）
- [ ] [#271](https://github.com/Grant-Huang/AgentPod/issues/271) 验收 全链路部署验证、兼容性和分批上线（依赖 [#260](https://github.com/Grant-Huang/AgentPod/issues/260)、[#261](https://github.com/Grant-Huang/AgentPod/issues/261)、[#262](https://github.com/Grant-Huang/AgentPod/issues/262)、[#263](https://github.com/Grant-Huang/AgentPod/issues/263)、[#264](https://github.com/Grant-Huang/AgentPod/issues/264)、[#265](https://github.com/Grant-Huang/AgentPod/issues/265)、[#266](https://github.com/Grant-Huang/AgentPod/issues/266)、[#267](https://github.com/Grant-Huang/AgentPod/issues/267)、[#268](https://github.com/Grant-Huang/AgentPod/issues/268)、[#269](https://github.com/Grant-Huang/AgentPod/issues/269)、[#270](https://github.com/Grant-Huang/AgentPod/issues/270)）

## 1. P0 保留双态导航，独立资产中心与专注桌面入口 · [#260](https://github.com/Grant-Huang/AgentPod/issues/260)

总计划 [#259](https://github.com/Grant-Huang/AgentPod/issues/259) · [设计 v1.1](https://github.com/Grant-Huang/AgentPod/blob/docs/agentpod-upgrade-v1-1/docs/FRONTEND_UPGRADE.md) §1、3.1–3.2、4、5 · 前置 无，可先启动

### 实现范围

优先检查 src/App.tsx、ChatHistorySidebar、UnifiedSettingsModal、settingsTabs、DesktopWorkspace。基于最新 main 复核已有实现，仅补齐缺口。

1. 抽出入口决策函数，输入清单状态、上次运行 ID、置顶、草稿，返回加载、失败、运行、唯一建议之一。请求号隔离迟到响应。
2. 会话右上角进入全页中心，迁移业务连接、技能和工作流，兼容旧链接。保留输入、附件、滚动、侧栏偏好。
3. 空清单禁用所有自动新建设计分支及重复加号。已有桌面恢复上次、置顶、首项。收起设计工具，保留 DesktopFloatingChat 拖动、展开、最小化。

### 实现后验收

- [ ] 模拟延迟、异常、空列表、归档与快速切换，断言设计会话新增为零，失败只提示重试。
- [ ] 带附件草稿进入中心并从旧链接返回，检查文本、附件和焦点。
- [ ] 分别在手机和桌面宽度打开已有桌面，移动浮窗、追问、切回会话，验证无画布挤压、筛选丢失或源码改动。

### 交付与回退

按 AGENTS.md 执行 npm run lint、npm test、npm run build。服务端变更补启动检查。新增针对性回归测试并同步功能地图。回帖列出提交、测试命令与结果、逐项证据、未测项及恢复旧路径的步骤。界面附截图或录屏，接口附脱敏请求与响应。假源与真实部署分开标注，阻塞项不得勾选。

## 2. P0 验证工具接入并控制调用失败与重试 · [#261](https://github.com/Grant-Huang/AgentPod/issues/261)

总计划 [#259](https://github.com/Grant-Huang/AgentPod/issues/259) · [设计 v1.1](https://github.com/Grant-Huang/AgentPod/blob/docs/agentpod-upgrade-v1-1/docs/FRONTEND_UPGRADE.md) §3.7、6.2 · 前置 无，可先启动

### 实现范围

优先检查 server/world/connectionTest.ts、queryGuard.ts、policy.ts、WorldSettingsPanel。基于最新 main 复核已有实现，仅补齐缺口。

1. 先记录现有协议与重试基线。接入模板绑定凭据引用和允许范围。分开返回连通、工具验证、能力可用三种状态。
2. 用最小只读样例校验字段、分页、单位和空集。调用链共享总时限、行数及重试预算。只读临时故障最多重试两次，鉴权失败立即停止。
3. 隔离连续失败工具，恢复探测后重验。按逻辑请求记录脱敏追踪号、版本、首次及最终结果、耗时，禁止写入探测。

### 实现后验收

- [ ] 假源返回 401、429 后成功、持续超时、空数组和字段变更，核对调用次数、状态、错误提示与脱敏。
- [ ] 禁用工具后尝试旧会话调用，验证服务端拒绝、无越权替代，其他工具可用。
- [ ] 用同一批样例比较首轮接入率、首次与最终成功率、分析完成率、P95 及样本量。拒绝和空集单列，提交基线及建议门槛。

### 交付与回退

按 AGENTS.md 执行 npm run lint、npm test、npm run build。服务端变更补启动检查。新增针对性回归测试并同步功能地图。回帖列出提交、测试命令与结果、逐项证据、未测项及恢复旧路径的步骤。界面附截图或录屏，接口附脱敏请求与响应。假源与真实部署分开标注，阻塞项不得勾选。

## 3. P0 汇合站点时间与班次规则，补齐跨端回归 · [#262](https://github.com/Grant-Huang/AgentPod/issues/262)

总计划 [#259](https://github.com/Grant-Huang/AgentPod/issues/259) · [设计 v1.1](https://github.com/Grant-Huang/AgentPod/blob/docs/agentpod-upgrade-v1-1/docs/FRONTEND_UPGRADE.md) §3.8、6 · 前置 无，可先启动

### 实现范围

优先检查 src/shared/worldEvidence.ts、server/world、会话和桌面时间展示。基于最新 main 复核已有实现，仅补齐缺口。

1. 先对照 [#244](https://github.com/Grant-Huang/AgentPod/issues/244)、[#245](https://github.com/Grant-Huang/AgentPod/issues/245)、[#246](https://github.com/Grant-Huang/AgentPod/issues/246) 的最新进度，复用已交付逻辑，未完成处列明依赖，避免另起时间解析器。
2. 一次分析固定服务端当前时刻，按来源站点日历解析生产日、班次及滚动窗口。区分业务截止、采集和接收时间。
3. 前台恢复和换班时重算动态范围，保留报告原始时间。无可靠站点信息时禁用班次判断并提示维护者。

### 实现后验收

- [ ] 固定站点 01:00，夜班 22:00–06:00，切换浏览器时区，验证会话与桌面同属前日晚班，无时区选择。
- [ ] 冻结时钟从 05:59 走到 06:01，恢复标签后窗口切换一次，报告不漂移。
- [ ] 跨厂窗口不同、回放源、缺失配置和延迟数据分别核对标识与拒绝行为。附三项旧单覆盖矩阵。

### 交付与回退

按 AGENTS.md 执行 npm run lint、npm test、npm run build。服务端变更补启动检查。新增针对性回归测试并同步功能地图。回帖列出提交、测试命令与结果、逐项证据、未测项及恢复旧路径的步骤。界面附截图或录屏，接口附脱敏请求与响应。假源与真实部署分开标注，阻塞项不得勾选。

## 4. P0 发布可做的分析列表并带入会话 · [#263](https://github.com/Grant-Huang/AgentPod/issues/263)

总计划 [#259](https://github.com/Grant-Huang/AgentPod/issues/259) · [设计 v1.1](https://github.com/Grant-Huang/AgentPod/blob/docs/agentpod-upgrade-v1-1/docs/FRONTEND_UPGRADE.md) §3.1–3.4 · 前置 [#260](https://github.com/Grant-Huang/AgentPod/issues/260)、[#261](https://github.com/Grant-Huang/AgentPod/issues/261)、[#262](https://github.com/Grant-Huang/AgentPod/issues/262)

### 实现范围

优先检查 src/shared/types.ts、World registry、资产中心、会话发送入口。基于最新 main 复核已有实现，仅补齐缺口。

1. 定义版本化分析条目，包含问题、输入、产出、查询或工作流入口、依赖资产、证据和刷新策略。Skill 提供方法，不能单凭安装判为可用。
2. 用已有班次产能场景接通首条真实分析。按授权和验证结果计算可用、部分可用、待验证、不可用，变更时重新校验。
3. 首页按业务域搜索，默认展示可用项。点击分析带入问题与范围，不覆盖草稿或自动发送。明确排除的资产不能从历史补入。

### 实现后验收

- [ ] 仅安装 Skill 且缺数据时不得宣称可用。补充并验证数据后条目出现且无重复。
- [ ] 使用限定范围运行班次分析，核对输出、来源、时间和明细。停用工具后重试必须拦截。
- [ ] 测试空中心、仅文档、部分可用及不使用企业资产，检查普通聊天正常且无未授权请求。

### 交付与回退

按 AGENTS.md 执行 npm run lint、npm test、npm run build。服务端变更补启动检查。新增针对性回归测试并同步功能地图。回帖列出提交、测试命令与结果、逐项证据、未测项及恢复旧路径的步骤。界面附截图或录屏，接口附脱敏请求与响应。假源与真实部署分开标注，阻塞项不得勾选。

## 5. P1 从洞察组件积累可恢复的桌面草稿 · [#264](https://github.com/Grant-Huang/AgentPod/issues/264)

总计划 [#259](https://github.com/Grant-Huang/AgentPod/issues/259) · [设计 v1.1](https://github.com/Grant-Huang/AgentPod/blob/docs/agentpod-upgrade-v1-1/docs/FRONTEND_UPGRADE.md) §4、5.1、6.1 · 前置 [#260](https://github.com/Grant-Huang/AgentPod/issues/260)、[#263](https://github.com/Grant-Huang/AgentPod/issues/263)

### 实现范围

优先检查 A2UISurfaceRenderer、ScenarioCard、desktopTypes、server/desktopRoutes.ts。基于最新 main 复核已有实现，仅补齐缺口。

1. 定义组件稳定 ID、查询引用或快照、窗口、单位和证据。草稿保存目标、基础版本和修订号，引用由服务端重验。
2. 支持单选、多选、会话提取。无桌面时持久化轻量集合，已有桌面增量添加，多桌面选目标。按来源、口径、对象、粒度和窗口去重。
3. 首屏优先继续已有草稿，显示真实数量。撤销最后一项恢复空态。临时文件不伪装成实时查询，失效项占位。

### 实现后验收

- [ ] 跨两次会话选择同图和不同产线图，刷新及重启后核对数量与来源，撤销后恢复原集合。
- [ ] 给已有桌面加入组件，断言运行版内容和版本未变。模拟双击与过期修订，检查无重复或覆盖。
- [ ] 对照固定事故日、当前班次、临时 Excel 和撤权来源，核对时间策略及启用资格。

### 交付与回退

按 AGENTS.md 执行 npm run lint、npm test、npm run build。服务端变更补启动检查。新增针对性回归测试并同步功能地图。回帖列出提交、测试命令与结果、逐项证据、未测项及恢复旧路径的步骤。界面附截图或录屏，接口附脱敏请求与响应。假源与真实部署分开标注，阻塞项不得勾选。

## 6. P1 实现无需模型的快速自动布局与预览 · [#265](https://github.com/Grant-Huang/AgentPod/issues/265)

总计划 [#259](https://github.com/Grant-Huang/AgentPod/issues/259) · [设计 v1.1](https://github.com/Grant-Huang/AgentPod/blob/docs/agentpod-upgrade-v1-1/docs/FRONTEND_UPGRADE.md) §5.1–5.3 · 前置 [#264](https://github.com/Grant-Huang/AgentPod/issues/264)

### 实现范围

优先检查 DesktopWorkspace、DeclarativeLiveDesktop、共享布局纯函数。基于最新 main 复核已有实现，仅补齐缺口。

1. 按组件 ID、最小尺寸、分组、优先级、固定位置及断点计算网格。先固定、后填空，默认增量，全量重排需显式触发。
2. 当前画布显示未应用标志，提供调整顺序、缩放、固定、撤销重做和取消。仅改布局字段，提供键盘操作。
3. 旧 HTML 作为整体保留，不直接拆沙箱 DOM。冲突返回原因，失败保持原草稿。

### 实现后验收

- [ ] 对 1、5、30 张组件和 12/8/4 列执行不变量测试，验证无重叠、越界、重复、丢失，固定位置保持。
- [ ] 断开模型，禁用查询网络，验证仍可预览。检查取消恢复，窄屏阅读顺序与旧桌面回退。
- [ ] 记录参考设备和浏览器，30 张已载入组件重复 50 次测点击至可见 P95，目标 300ms，报告超标原因。

### 交付与回退

按 AGENTS.md 执行 npm run lint、npm test、npm run build。服务端变更补启动检查。新增针对性回归测试并同步功能地图。回帖列出提交、测试命令与结果、逐项证据、未测项及恢复旧路径的步骤。界面附截图或录屏，接口附脱敏请求与响应。假源与真实部署分开标注，阻塞项不得勾选。

## 7. P1 浮动会话调整布局，隔离预览并确认启用 · [#266](https://github.com/Grant-Huang/AgentPod/issues/266)

总计划 [#259](https://github.com/Grant-Huang/AgentPod/issues/259) · [设计 v1.1](https://github.com/Grant-Huang/AgentPod/blob/docs/agentpod-upgrade-v1-1/docs/FRONTEND_UPGRADE.md) §5、6.2 · 前置 [#264](https://github.com/Grant-Huang/AgentPod/issues/264)、[#265](https://github.com/Grant-Huang/AgentPod/issues/265)

### 实现范围

优先检查 DesktopFloatingChat、DesktopDesignSessionView、DesktopSolidifyModal、desktopDesigner、desktopRoutes。基于最新 main 复核已有实现，仅补齐缺口。

1. 区分追问、布局命令和业务定义变更。浮窗标明运行或草稿目标。AI 仅提交白名单布局操作，含糊时澄清，不建独立设计器。
2. 口径或来源变化进入原有隔离设计流程，展示 Manifest、数据与权限差异。对照 [#255](https://github.com/Grant-Huang/AgentPod/issues/255)、[#258](https://github.com/Grant-Huang/AgentPod/issues/258) 保留缺口拦截和有效结果放行。
3. 启用时重验来源与基础版本，幂等提交、原子切换单一激活版，失败保留原版和草稿。

### 实现后验收

- [ ] 交替输入“为什么下降”和“放大趋势图”，检查追问零变更、布局可撤销、筛选不变。
- [ ] 注入无效字段、越界操作、来源撤销和版本冲突，均不得覆盖原版。有效样例可启用并重开。
- [ ] 双击启用仅新增一个版本。对照查询、权限、单位及同窗口数据，纯布局前后一致。附 [#254](https://github.com/Grant-Huang/AgentPod/issues/254) 的部署复测衔接。

### 交付与回退

按 AGENTS.md 执行 npm run lint、npm test、npm run build。服务端变更补启动检查。新增针对性回归测试并同步功能地图。回帖列出提交、测试命令与结果、逐项证据、未测项及恢复旧路径的步骤。界面附截图或录屏，接口附脱敏请求与响应。假源与真实部署分开标注，阻塞项不得勾选。

## 8. P2 从文档和专家访谈沉淀可审核的知识与规则 · [#267](https://github.com/Grant-Huang/AgentPod/issues/267)

总计划 [#259](https://github.com/Grant-Huang/AgentPod/issues/259) · [设计 v1.1](https://github.com/Grant-Huang/AgentPod/blob/docs/agentpod-upgrade-v1-1/docs/FRONTEND_UPGRADE.md) §3.2–3.3、3.6 · 前置 [#263](https://github.com/Grant-Huang/AgentPod/issues/263)

### 实现范围

优先检查 资产目录、知识采集队列、会话与浮窗、规范版本存储。基于最新 main 复核已有实现，仅补齐缺口。

1. 保存来源片段、条款、版本、生效区间、适用对象、审批状态。事件按发生时间匹配，实时按当前版本重验。
2. 普通会话和浮窗支持选段纠错，中心发起专题访谈、续访和批量标注，共用任务 ID。说明用途，用户确认后仅提交必要片段。
3. 单用户先做本人核对。候选规则需明确单位、阈值和边界，审核后确定性执行。冲突暂停判定，撤回后更新相关分析。

### 实现后验收

- [ ] 用两个生效版本及冲突条款核对历史与当前判断。覆盖阈值相等、超限、单位不一致。
- [ ] 会话纠错默认不进入知识库。提交后从中心续访、核对反例、确认、撤回，核查引用及依赖失效。
- [ ] 仅有 SOP 无现场数据时可起草清单，不能给出合规结论。

### 交付与回退

按 AGENTS.md 执行 npm run lint、npm test、npm run build。服务端变更补启动检查。新增针对性回归测试并同步功能地图。回帖列出提交、测试命令与结果、逐项证据、未测项及恢复旧路径的步骤。界面附截图或录屏，接口附脱敏请求与响应。假源与真实部署分开标注，阻塞项不得勾选。

## 9. P2 从文档与实际工作提取可复用工作流 · [#268](https://github.com/Grant-Huang/AgentPod/issues/268)

总计划 [#259](https://github.com/Grant-Huang/AgentPod/issues/259) · [设计 v1.1](https://github.com/Grant-Huang/AgentPod/blob/docs/agentpod-upgrade-v1-1/docs/FRONTEND_UPGRADE.md) §3.5–3.6 · 前置 [#263](https://github.com/Grant-Huang/AgentPod/issues/263)、[#267](https://github.com/Grant-Huang/AgentPod/issues/267)

### 实现范围

优先检查 src/shared/types.ts、server/dagEngine.ts、工作流资源库。基于最新 main 复核已有实现，仅补齐缺口。

1. 从 SOP、用户选中的成功任务及确认过的专家条件生成候选，保留步骤来源和人工节点，剔除密钥、工单常量和临时结果。
2. 定义参数类型、输入输出、步骤引用、父模板与固定依赖版本。先查相似流程，允许直接运行、引用和派生。
3. 校验循环、预算、失败分支与权限。受支持节点试跑通过后审核发布。不可自动执行的步骤保留人工确认，桌面刷新不触发写入。

### 实现后验收

- [ ] 让交班简报和延期分析共享当班核查步骤，替换工单复跑，检查查询参数和输出隔离。
- [ ] 发布派生版后旧模板仍固定原依赖。依赖停用后提示阻断，无隐式升级。
- [ ] 缺参数、循环、超预算、人工步骤和写入请求逐项验证安全退出，附脱敏运行轨迹。

### 交付与回退

按 AGENTS.md 执行 npm run lint、npm test、npm run build。服务端变更补启动检查。新增针对性回归测试并同步功能地图。回帖列出提交、测试命令与结果、逐项证据、未测项及恢复旧路径的步骤。界面附截图或录屏，接口附脱敏请求与响应。假源与真实部署分开标注，阻塞项不得勾选。

## 10. P2 依据历史积累生成唯一桌面建议 · [#269](https://github.com/Grant-Huang/AgentPod/issues/269)

总计划 [#259](https://github.com/Grant-Huang/AgentPod/issues/259) · [设计 v1.1](https://github.com/Grant-Huang/AgentPod/blob/docs/agentpod-upgrade-v1-1/docs/FRONTEND_UPGRADE.md) §4.1–4.2 · 前置 [#264](https://github.com/Grant-Huang/AgentPod/issues/264)、[#266](https://github.com/Grant-Huang/AgentPod/issues/266)

### 实现范围

优先检查 桌面入口决策、会话摘要、组件候选提取。基于最新 main 复核已有实现，仅补齐缺口。

1. 优先使用显式选择和草稿，其次收藏和跨会话重复主题。首屏仅读允许的现有摘要，接受整理后按需取证。
2. 按历史充足、主题未定、仅有资产、无资产或关闭个性化决定唯一按钮。无依据不声称了解用户。
3. 合并重复指标，候选可核对来源与取消，验证时效及权限后进入统一预览。自然语言建桌面也复用该路径。

### 实现后验收

- [ ] 用五类历史夹具逐一断言唯一按钮与去向。未同意整理时无全量扫描、无自动设计会话。
- [ ] 删除、排除、撤权记录不得进入推荐或理由。含现有草稿时优先继续布局。
- [ ] 从建议取消、失败重试、只选一项、会话直接要求创建分别验证无重复提问与提前启用。

### 交付与回退

按 AGENTS.md 执行 npm run lint、npm test、npm run build。服务端变更补启动检查。新增针对性回归测试并同步功能地图。回帖列出提交、测试命令与结果、逐项证据、未测项及恢复旧路径的步骤。界面附截图或录屏，接口附脱敏请求与响应。假源与真实部署分开标注，阻塞项不得勾选。

## 11. P3 主动发现、订阅和异常去重 · [#270](https://github.com/Grant-Huang/AgentPod/issues/270)

总计划 [#259](https://github.com/Grant-Huang/AgentPod/issues/259) · [设计 v1.1](https://github.com/Grant-Huang/AgentPod/blob/docs/agentpod-upgrade-v1-1/docs/FRONTEND_UPGRADE.md) §3.1、3.7、8 · 前置 [#261](https://github.com/Grant-Huang/AgentPod/issues/261)、[#262](https://github.com/Grant-Huang/AgentPod/issues/262)、[#263](https://github.com/Grant-Huang/AgentPod/issues/263)、[#267](https://github.com/Grant-Huang/AgentPod/issues/267)、[#268](https://github.com/Grant-Huang/AgentPod/issues/268)

### 实现范围

优先检查 会话首页、只读检查任务、订阅与反馈记录。基于最新 main 复核已有实现，仅补齐缺口。

1. 明确授权后保存监测对象、规则版本、频率、预算和停用状态。普通对话不依赖检查任务完成。
2. 先用只读查询和确定性规则筛选，按范围、规则及窗口去重。发现附时间、基准、证据，原因推测单列。
3. 站内呈现一条相关发现，点击带上下文继续追问。允许关闭、反馈和恢复；来源失效、预算耗尽时暂停。

### 实现后验收

- [ ] 同一异常重放两次仅提示一次，恢复后再次异常可新建。无证据仅展示建议。
- [ ] 停用订阅、撤权、来源超时、过期数据和预算耗尽不产生新发现，不阻塞输入。
- [ ] 点击发现核对证据、来源、时间与会话一致，检查调度未触发写操作或外发。

### 交付与回退

按 AGENTS.md 执行 npm run lint、npm test、npm run build。服务端变更补启动检查。新增针对性回归测试并同步功能地图。回帖列出提交、测试命令与结果、逐项证据、未测项及恢复旧路径的步骤。界面附截图或录屏，接口附脱敏请求与响应。假源与真实部署分开标注，阻塞项不得勾选。

## 12. 验收 全链路部署验证、兼容性和分批上线 · [#271](https://github.com/Grant-Huang/AgentPod/issues/271)

总计划 [#259](https://github.com/Grant-Huang/AgentPod/issues/259) · [设计 v1.1](https://github.com/Grant-Huang/AgentPod/blob/docs/agentpod-upgrade-v1-1/docs/FRONTEND_UPGRADE.md) §8 · 前置 [#260](https://github.com/Grant-Huang/AgentPod/issues/260)、[#261](https://github.com/Grant-Huang/AgentPod/issues/261)、[#262](https://github.com/Grant-Huang/AgentPod/issues/262)、[#263](https://github.com/Grant-Huang/AgentPod/issues/263)、[#264](https://github.com/Grant-Huang/AgentPod/issues/264)、[#265](https://github.com/Grant-Huang/AgentPod/issues/265)、[#266](https://github.com/Grant-Huang/AgentPod/issues/266)、[#267](https://github.com/Grant-Huang/AgentPod/issues/267)、[#268](https://github.com/Grant-Huang/AgentPod/issues/268)、[#269](https://github.com/Grant-Huang/AgentPod/issues/269)、[#270](https://github.com/Grant-Huang/AgentPod/issues/270)

### 实现范围

优先检查 docs/DEPLOYMENT_TEST_CHECKLIST.md、docs/FEATURE_MAP.md、现有部署验收单。基于最新 main 复核已有实现，仅补齐缺口。

1. 分阶段合并后持续回归，最终基于同一候选提交在授权隔离环境验收，关联 [#207](https://github.com/Grant-Huang/AgentPod/issues/207)、[#254](https://github.com/Grant-Huang/AgentPod/issues/254)、[#255](https://github.com/Grant-Huang/AgentPod/issues/255)、[#258](https://github.com/Grant-Huang/AgentPod/issues/258)。记录服务端、MOM-MCP、浏览器与模型版本。
2. 备份旧配置、草稿和已启用桌面，按入口、组件、知识、订阅分批开启。演练关停和恢复，保留报告证据。
3. 回填功能地图、每项验收结果和总单。真实系统不可用时明确阻塞及替代测试边界。

### 实现后验收

- [ ] 新用户从空会话进入中心，真实只读分析→收集组件→自动布局→浮窗调整→启用→重开刷新→追问，逐步核对同窗口数据与证据。
- [ ] 存量用户覆盖旧链接、自由 HTML、归档、切换来源、冻结报告、夜班、窄屏及键盘。回退后核对原配置、桌面和历史。
- [ ] 运行全量检查，汇总工具指标和排版 P95。越权、伪成功、旧值泄露、重复提交或运行版损坏任一出现均阻断上线。

### 交付与回退

按 AGENTS.md 执行 npm run lint、npm test、npm run build。服务端变更补启动检查。新增针对性回归测试并同步功能地图。回帖列出提交、测试命令与结果、逐项证据、未测项及恢复旧路径的步骤。界面附截图或录屏，接口附脱敏请求与响应。假源与真实部署分开标注，阻塞项不得勾选。
