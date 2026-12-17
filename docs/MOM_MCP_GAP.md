# MOM-MCP 对接缺口记录（Gap）

> **时点快照，不是长期事实。** 基线：MOM-MCP 仓库 `master` 提交 `4876663`（2026-12-13）；G1 在 `df1e164`（同日）复核过。
> 第四次核对（#119）：部署 agent 用 MOM-MCP `1742bb2`（含 #353 的 `ca493f0`）在**测试场景**里验证了 G7 至 G12 的大部分，数据由其自行登记，不是真实工厂；我核对了该提交号确含 `ca493f0`，但没有复跑，原始输出只在 #119 的评论里。
> 第三次核对：MOM-MCP 仓库 `master` 提交 `25b5edf`（2026-12-15），含 #353；上面 G7 至 G12 的状态按此更新，我只在代码里确认了操作名、契约名和测试断言，没有自己复跑。
> 第二次核对（试算快照，issue #111）：MOM-MCP 仓库 `master` 提交 `27343a4`（2026-12-15），并采纳部署 agent 在真实 MOM-MCP 上的只读核对结果（见 [#111](https://github.com/Grant-Huang/AgentPod/issues/111)）。
> MOM-MCP 仍在设计和开发中，依赖本文结论之前请先重新核对最新提交。
> 本文只记录 AgentPod 与 MOM-MCP 对接上「已经确认的差距」。真实环境里还没验证的部分在
> [`docs/DEPLOYMENT_TEST_CHECKLIST.md`](DEPLOYMENT_TEST_CHECKLIST.md)，不重复。

## 1. 自上次核对以来 MOM-MCP 的变化

| 变化 | 来源 | 对 AgentPod 的意义 |
| :-- | :-- | :-- |
| `source.label` 改成给人看的名称（`OpenMES` / `Odoo` / `Carbon`），不再是系统标识 | MOM-MCP #287 | 设置页能直接显示可读来源名 |
| 快照里可带 `source_instance`、`source_version`（各限 128 字符），卡片据此填 `source.instance` / `source.version` | #287 | 来源版本变化检测有了数据来源，**前提是部署方给快照填了这两个字段** |
| 新增联合启动脚本：一条命令同时拉起工作台与带令牌的 MCP 监听；`/MCP` 与 `/mcp` 都可用，无令牌或令牌错返回 401 | #288 | 部署方式明确，AgentPod 只需要填地址和令牌 |
| `/MCP` 默认发布 World Protocol 工具（`world.describe` / `observe` / `subscribe` / `query`），不再需要显式旗标 | MOM-MCP#289 | 默认部署即可被 AgentPod 使用，缺口 G1 关闭 |
| 设计文档把分工写成与我们商定的一致：来源绑定、快照刷新与过期撤权、令牌签发、服务运行都归 MOM-MCP 部署方；AgentPod 不启动、不回收服务，不维护来源，来源不可用时不替代 | 其设计文档 | 与 AgentPod 的「不回退」「只收窄不拓宽」一致 |
| 受信部署方加 `--world-analysis-reads` 后，多出三个只读分析操作：`mes.work_order.read_plan`（工单计划）、`mes.production.read_cycle_standard`（标准节拍）、`mes.equipment.read_calendar`（班次与设备日历） | MOM-MCP 的 world 分析读取实现与协议测试 | 试算需要的班次、标准工时、需求有了读取通道；**通道通了不等于数据有**，见 §3 的 G7 至 G12 |
| 新增 `mes.production.read_shift_capacity_snapshot`：按产线、班次、当地日期返回服务端合成的班次产能快照，卡片声明 `produces: "shift_capacity_snapshot@1"`；班次与人员登记走场景的 `analysis_plan.shift_capacity`；操作只在显式启用分析读取、有站点与运行绑定、且已登记班次的连接上出现 | MOM-MCP#353 | AgentPod 的会话与桌面试算终于有了快照来源；**是否能出数取决于部署方有没有登记**，缺的字段如实缺失 |

## 2. 本次实测结果（AgentPod 真实代码对 MOM-MCP 真实二进制）

被测对象：MOM-MCP 的 `analysis_snapshot` 示例，加载其自带的脱敏演示快照，用 AgentPod 的一致性检查 CLI 与真实 HTTP 调用器。

| 场景 | 结果 |
| :-- | :-- |
| stdio，带 `--world-card-v1-2` | 11 项通过，0 失败，2 项提醒（C02、C11：没有 `object_types`），2 项跳过（C12 无 `not_connected` 操作；C18 无零必填参数的启用操作） |
| stdio，**不带** `--world-card-v1-2`（基线 `4876663` 时的默认形态） | **C01 失败，0 项通过**（"MCP 协议错误"）。**此行已过时**：MOM-MCP#289 之后默认就带 World Protocol，见 G1 |
| HTTP `/mcp`，带令牌 | 与 stdio 带参数一致：11 / 0 / 2 / 2 |
| HTTP `/MCP`（大写） | 同上 |
| HTTP 不带令牌 / 令牌错 | 均为"MCP 服务拒绝了访问凭据"，不泄露细节 |

卡片内容：`cardVersion` / `cardRevision` / `domain` / `source` / `identifiers` / `operations`。
`source` 为 `{system: "openmes", label: "OpenMES", version: "unknown", mappingVersion: "analysis-snapshot-v1"}`，无 `instance`（演示快照没填）。
`identifiers` 是空数组。操作只有两个，都是 `query` 类、已启用、成熟度为原型：`mes.work_order.find`、`mes.work_order.read_delay`。

**没有验证的**：真实 Odoo / OpenMES / Carbon 来源；带真实 `source_instance` / `source_version` 的快照；生产站点绑定；TLS 与反向代理；令牌轮换与撤销；联合启动脚本本身（我读了脚本，没有执行）；MOM-MCP 工作台。

## 3. MOM-MCP 一侧的缺口

> G7 至 G12 已作为一个总 issue 提交给 MOM-MCP：[MOM-MCP#351](https://github.com/Grant-Huang/MOM-MCP/issues/351)（2026-12-15），当天由 [MOM-MCP#353](https://github.com/Grant-Huang/MOM-MCP/pull/353) 实现并合并。**这只说明通道与出口有了，不说明真实数据已登记、也不说明端到端试算通过**：MOM-MCP 的验证是本地真实进程 + AgentPod 一致性检查与试算内核（完整样本 240 件，缺数据样本「无法计算」），部署域名和实际工厂登记要另行重测，见部署 agent 的待办 issue。

| ID | 缺口 | 影响 | 建议 |
| :-- | :-- | :-- | :-- |
| G1 | ~~`--world-card-v1-2` 是显式开启的试用选项，默认形态没有它~~ **已解决**：MOM-MCP#289（`default-world-card-v12`）起 `/MCP` 默认发布 World Protocol | 原先按默认方式部署，AgentPod 在 C01 就连不上 | 已用 MOM-MCP `master` `df1e164` 的真实二进制、**不带该旗标**启动复核：一致性检查通过，经 AgentPod 工具面 `world_query` 两步查询走通（`tests/world-http-real.test.ts`）。旗标本身是否还保留，不影响 AgentPod |
| G2 | `source.version` 为 `unknown`、`source.instance` 缺失，除非快照里填了对应字段；启动脚本没有对应参数 | AgentPod 无法显示"哪个工厂的哪个实例、什么版本"，也检测不到来源升级 | 确认真实快照的生成流程会填这两项；演示数据不能代表真实情况 |
| G3 | `identifiers` 为空，且是有意的：跨系统编号规则还没会签 | 无法在 OpenMES 与 Odoo 之间用统一编号对账 | 等对方会签；AgentPod 不应在客户端猜测编号规则 |
| G4 | 只有 2 个原型成熟度的工单操作，没有 `object_types`，没有设备、库存、质量 | 能力卡片展示和缺口分析的可用面很窄 | 排期时按 AgentPod 缺口账本里出现最多的问题排优先级，不凭空选对象 |
| G5 | C18 因"没有无必填参数的启用操作"被跳过 | AgentPod 没法真的调用一次来验证端到端 | 需要双方先约定"安全示例参数"字段；这是协议扩展，先在 AgentPod 侧提案，不算 MOM-MCP 的缺陷 |
| G6 | 数据是授权的静态快照 | AgentPod 桌面里的"实时"只是快照意义上的实时；刷新、过期、撤权全在部署方 | 在部署文档里写明，避免使用者误以为连的是实时产线 |
| G7 | ~~**没有声明 `produces: shift_capacity_snapshot@1` 的操作**。现有三个分析读取是分散的原始读取，没有一个返回「完整快照」~~ **MOM-MCP 已实现**（MOM-MCP#353，2026-12-15 合并）：`mes.production.read_shift_capacity_snapshot`，能力卡片声明 `produces`。**部署 agent 在 [#119](https://github.com/Grant-Huang/AgentPod/issues/119#issuecomment-7747300708) 报告：用 MOM-MCP `1742bb2`（含 `ca493f0`）在测试场景里验证通过**——能力卡片带 `produces`，未登记班次的世界没有此操作，快照字段齐全，读取前后水位一致，越界产线被拒；会话里真实 9B 模型读快照并触发 `scenario` 组件。**测试场景的数据由部署 agent 自己登记，真实工厂的登记数据仍未验证** | 班次产能试算（#104）没有可引用的快照来源；会话通道和桌面通道都卡在这里 | **已定：快照走 MOM-MCP**——由 MOM-MCP 在服务端把班次、计划、标准工时、人员登记合成一份快照并声明 `produces`（契约见 [`docs/SCENARIO_SNAPSHOT_CONTRACT.md`](SCENARIO_SNAPSHOT_CONTRACT.md)）。AgentPod 不让模型拼，也不为每个世界各写一份组装代码 |
| G8 | ~~**人员数据完全取不到**：运行库、设置库、场景文件里没有任何人员名册、资格、日历、班组人数~~ **MOM-MCP 已实现登记入口**：`analysis_plan.shift_capacity` 里的 `personnel_pools`（去标识班组）。**测试场景已验证**（#119）：快照带匿名班组 `TEAM-A`、人数 2、无姓名字段；缺班组的班次省略 `pools`。真实工厂的班组登记未验证 | 内核的人员可行性无法核验；没有人数就没有试算 | 增加人员登记通道（分析计划或独立配置）。**默认形态是去标识的班组人数池**（人数 + 资格 + 日历），不要姓名；个人级不是目标。登记后由快照操作带出 |
| G9 | ~~标准工时通道通了、数据为空：`read_cycle_standard` 校验通过，但标准节拍、数量、单位、来源引用都是 null（分析计划的 standards 没登记）~~ **MOM-MCP 已实现**：标准节拍复用分析计划的登记，人工工时在班次登记的工序里。**测试场景已验证**（#119）：快照带机加工节拍 90 秒 / 件和装配人工工时 2 人分钟 / 件；缺工时的班次省略字段而不是补零。真实工厂的标准登记未验证 | 没有节拍就没有产能；试算只能标「无法计算」 | 登记节拍与来源引用（`standard_source_ref` 正好满足内核对「来源」的要求）。另需**人工工时**（人分钟 / 件），现有字段只覆盖设备节拍 |
| G10 | ~~计划与主数据缺字段：`read_plan` 的交期为空、没有计划版本号；产品与计量单位在主数据里为空，只知道工单号、数量和数量单位；设备计划停机窗口为空~~ **MOM-MCP 已实现**：计划版本、需求、产品、工艺版本在班次登记里；产品单位从主数据读取；计划停机与工单交期复用分析计划。**测试场景已验证**（#119）：快照带需求版本 `DEMAND-1`、带偏移的交期、产品 `FRAME` 与单位 `each`、工艺版本。**计划停机窗口仍未验证到数据，但原因已查清，不是 AgentPod 的问题**。① #119 的归因（窗口没对齐班次）被 [#144 的复测](https://github.com/Grant-Huang/AgentPod/issues/144)推翻：登记的计划停机（运行分钟 1506–1518）按站点时间锚（clock 0 = 2026-01-15 08:00 America/Vancouver）本来就落在 2026-01-16 的 A 班（分钟 1320–1800）之内。② MOM-MCP 的答复（[MOM-MCP#393](https://github.com/Grant-Huang/MOM-MCP/issues/393)，文档提交 `709b244`）：这是**登记约定，不是换算缺口**。班次产能登记的 `local_date` 必须落在运行推进视界内（本场景是 2026-01-16 或 17）；登记成 2030-01-02 会被确定性地换算成分钟 2,085,000，**不报错、只得到错位或空的窗口**，登记校验缺失属于“文档加小增强”，已在 MOM-MCP 的 `WORLD_PROTOCOL.md` 明文记录。③ `planned_stop_windows` 的 `null` 和 `[]` 是两回事（我对照 `709b244` 的源码核对过：`scenario.rs` 的 `Read::Calendar` 取 `plan.stops(&device)`，再交给 `production_settings.rs` 的 `analysis_calendar`）：`null` 表示没有分析计划，或没有按该设备登记停机；`[]` 表示有登记，但与查询日期没有交集。所以 #119 补测的 `null` 与 #144 复测的 `[]` 不是同一种情况。MOM-MCP 说停机窗口按 `equipment_id` 过滤，且来源必须是 `analysis_plan.planned_stops` 里按设备的登记；部署 agent 复测返回 `[]`，需要**核对登记的设备号与查询的 `equipment_id` 是否一致、登记是否落在 `analysis_plan` 里**（待复测）。部署 agent 的观察来自其报告，我没有独立复跑；MOM-MCP 一侧的机制说明我只对照了源码，没有运行；真实工厂数据也未验证 | 需求版本、产品单位对不上；计划停机只能当没有 | 登记交期与计划版本口径；产品 id 与计量单位入主数据；登记计划停机窗口。登记后无需 AgentPod 改动 |
| G11 | ~~班次窗口是「距班次开始的分钟数」且**按工作中心各自定义**，时区在另一个字段；设备故障在事件流里，但**从班次起点回放的初始游标没有暴露**（游标 "0" 被拒）~~ **MOM-MCP 已实现**：服务端按世界时区换成带偏移的班次时刻，故障与计划扣减配对后裁入班次，并提供班次起点的事件游标。**测试场景部分已验证**（#119）：班次起止带偏移、时区 `America/Vancouver`。**故障与计划扣减的配对、班次起点游标仍未验证到数据，但两个“取不到”的原因 MOM-MCP 都已说明**（[MOM-MCP#393](https://github.com/Grant-Huang/MOM-MCP/issues/393)，文档提交 `709b244`；#144 复测里的部署 agent 观察来自其报告，我没有独立复跑）。① **班次产能快照返回 `NOT_VISIBLE` 的完整条件**：运行存在、未关闭、有设置快照；连接的生产站点等于运行冻结的站点；场景定义含 `production_flow` 和 `analysis_plan`，且其中有与查询（产线、班次、`local_date`）精确匹配的班次产能登记；冻结拓扑里该班次的工作中心映射到登记的产线。**不要求已开工工单或生产实绩**，所以部署 agent 当时“需要生产记录”的推测不成立。最可能的卡点是场景定义里的 `analysis_plan` 缺少精确匹配的班次产能登记，或根本没有 `analysis_plan`；补数据不需要 BOM 或物料批。产品单位没登记时得到的是 `WORLD_UNAVAILABLE`，与 `NOT_VISIBLE` 可以区分。（运行与站点两步、登记匹配和拓扑映射两步，我在 `scenario.rs` 与 `shift_capacity.rs` 里都看到了对应判断，没有运行。）② **班次起点游标**：字段名 `shiftEventCursor`。快照通过上面全部条件、且班次开始时刻不晚于当前已提交时钟时才带这个字段；班次还没开始则没有。游标不独立于可见性：快照不可见就没有回包，也就没有游标。**答复的文字与代码曾有一处对不上**：答复（`709b244`）写的是“班次窗内最后一个已提交事件的游标（窗内无事件为 `"0"`）”，而 `shift_capacity.rs` 的实现是取**严格早于班次开始时刻**的最后一个事件的游标（之前没有事件为 `"0"`），即拿它订阅可以从班次起点开始回放。MOM-MCP 随后在 `5f1cff4` 把文档改成了与代码一致的说法，**以代码和修正后的文档为准**；我只读了源码和文档，没有运行验证。③ MOM-MCP 另开了 [MOM-MCP#394](https://github.com/Grant-Huang/MOM-MCP/issues/394)：聚合窗口查询可选地区分“窗口无活动”与“越权或不存在”，单条记录查询仍统一 `NOT_VISIBLE`。对应的 #399 已合并：两个查询可传 `"report_empty_window": true`，只有查询通过全部可见性校验、且窗口完整落在已提交运行历史内，才会返回 `NO_DATA_IN_WINDOW`，所以**带这个参数仍返回 `NOT_VISIBLE`，就说明是可见性条件没满足，而不是窗口无活动**（我读了 `WORLD_PROTOCOL.md` 里的说明，没读 #399 的代码，也没有运行）。④ **待复测**：按上面的条件给测试场景补 `analysis_plan`（班次产能条目、`planned_stops`、产品单位登记），再读快照，才能观察配对和游标 | 内核要的是带偏移的 ISO 时刻；故障时段无法按班次回看 | 快照操作在服务端按世界返回的时区把分钟数换算成带偏移的 ISO，并把班次内的故障 / 停机折成扣减时段。暴露按班次起点取事件的方式 |
| G12 | ~~「每人可同时照看的设备数」没有任何来源~~ **MOM-MCP 已实现登记入口**：工序的 `devices_per_person`。**测试场景已验证**（#119）：快照带 `devicesPerPerson` 2 和依据 `ATTEND-1`。真实工厂的登记未验证 | 内核要求大于 1 时必须带核验依据，否则人员可行性标「无法核验」 | 与 G8 一并登记，并带依据 |

## 4. AgentPod 一侧的缺口

| ID | 缺口 | 说明 |
| :-- | :-- | :-- |
| A1 | **HTTP 连接失败的原因被隐藏** | **已解决**（F-WLD-12）。起因：端口选了 4190（Fetch 规范的"被禁端口"），Node 的 `fetch` 直接拒绝，AgentPod 只显示通用文案，只有直接调 `fetch` 才看到 `bad port`。现在被禁端口、拒绝连接、域名解析失败、证书错误、重定向会给出固定的原因提示，设置页的连接测试也会带上，不含地址、端口与令牌。域名解析与证书两类只用模拟错误验证过，真实网络下的表现未验证 |
| A2 | 员工身份与按员工授权未做 | MOM-MCP 的设计要求"不可把一个员工的快照或工具缓存复用给另一个员工"，并要从登录会话取员工与工厂身份。AgentPod 现在是单用户登录门，没有按员工隔离的连接与缓存 |
| A3 | "连接 MOM-MCP"的启用与验证入口只有只读设置页加连接测试 | 按商定的分工这是对的（不新建连接），但 MOM-MCP 设计里写的"启用/验证入口"具体长什么样没有对齐 |
| A4 | **时区以世界返回的为准** | 世界返回的时区是事实（当前模拟场景是 `America/Vancouver`，不是北京时区）。AgentPod 不覆盖、不替用户改时区，也不做时区选择界面；快照里的时刻必须带偏移，没有偏移内核直接拒绝。这条是 2026-12-15 确定的，取代 #111 里「按北京时区」的临时说法 |
| A5 | **缺数据时只明说缺口，不做用户上传补缺**（2026-12-15 已定） | 试算在 G8 至 G12 补齐前，界面和回答如实说缺什么：会话里没有 `snapshot_id` 或没有当前实际分配时，提示词要求如实告诉用户并可 `record_gap`；快照缺节拍、缺人员时，卡片标「无法计算」或「无法核验」并列出原因，不出现任何估算数字。「用户上传表格补缺」暂不做；以后若要做，来源行必须标「用户上传」，不能与「来源系统给出」混在一起，需要重新评估。补数据的途径是 MOM-MCP 一侧登记（G8 至 G10、G12） |

## 5. 部署时的两个具体注意点

1. `--mcp-port` **不要选 Fetch 规范的被禁端口**（例如 4190）。选了会连接失败（AgentPod 现在会明确提示端口被禁用）。MOM-MCP 默认的 4181 是可用的。
2. 令牌文件内容必须是 **64 位十六进制**，否则 MOM-MCP 拒绝启动监听。生成方式：

```bash
python3 -c 'import secrets;print(secrets.token_hex(32))'
```

AgentPod 侧配置（令牌只通过环境变量，不写进配置文件）：

```json
{"worlds":[{"id":"mom_mes","label":"MOM-MCP 工单快照","type":"mcp-world","url":"https://<实际域名>/mcp","tokenEnv":"MOM_MCP_TOKEN"}]}
```

## 6. 复核方式

下次核对时，从 MOM-MCP 仓库取最新 `master`，对比基线提交之后的变化，重点看：世界协议文档、联合启动脚本、`--world-card-v1-2` 的默认状态、快照字段，以及是否出现声明 `produces` 的快照操作（G7）和人员 / 标准工时登记（G8、G9）。然后用 AgentPod 的一致性检查重跑：

```bash
npx tsx server/world/conformance-cli.ts --url https://<实际域名>/mcp --token-env MOM_MCP_TOKEN
```

退出码 0 全部通过，1 有失败，2 用法错误或无法连接。
