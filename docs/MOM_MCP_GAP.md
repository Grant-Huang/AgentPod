# MOM-MCP 对接缺口记录（Gap）

> 第六次核对（2026-12-25）：对真实 `mes-world`（来源版本 `86777b7f3596`，模拟工厂数据）逐个读了全部 36 个查询接口，新增 G13 至 G15，见 §3.1。只看回包，没有读它的源码。
> 第五次核对：MOM-MCP 仓库 `master` 提交 `6329d80`（2026-12-17）。新增统一入口 `mes-world`（#402、#403）和五桌面的 18 项只读读取（#406），写法见 [`WORLD_ADAPTER.md`](WORLD_ADAPTER.md) §8.3a。我读了它的源码和文档，没有运行；当时记下的两处缺口已在 MOM-MCP 一侧关闭：班次产能已接入 `mes-world`（[#408](https://github.com/Grant-Huang/MOM-MCP/issues/408)），`mes-world` 的 HTTP 入口已可用（[#409](https://github.com/Grant-Huang/MOM-MCP/issues/409)）；这两项的现状以 [`WORLD_ADAPTER.md`](WORLD_ADAPTER.md) §8.3a 为准（核对到 MOM-MCP `ad46c98`）。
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
| 快照里可带 `source_instance`、`source_version`（各限 128 字符），卡片据此填 `source.instance` / `source.version` | #287 | 来源版本变化检测有了数据来源，**前提是部署方给快照填了这两个字段** **此行已过时**：这条只对已退役的授权快照入口（`analysis_snapshot` 示例）成立。现在唯一的 mes 来源是 `mes-world`，它的卡片来源段只有系统名、版本（取自它自己的构建版本）和映射版本，没有实例字段（我读它的源码得出，没有实测），见 [`WORLD_ADAPTER.md`](WORLD_ADAPTER.md) §8.3a。 |
| 新增联合启动脚本：一条命令同时拉起工作台与带令牌的 MCP 监听；`/MCP` 与 `/mcp` 都可用，无令牌或令牌错返回 401 | #288 | 部署方式明确，AgentPod 只需要填地址和令牌 **此行已过时**：联合启动脚本对应已退役的授权快照入口；`mes-world` 的 HTTP 入口怎么发布，见 MOM-MCP 的部署指南和 [`WORLD_ADAPTER.md`](WORLD_ADAPTER.md) §8.3a。 |
| `/MCP` 默认发布 World Protocol 工具（`world.describe` / `observe` / `subscribe` / `query`），不再需要显式旗标 | MOM-MCP#289 | 默认部署即可被 AgentPod 使用，缺口 G1 关闭 |
| 设计文档把分工写成与我们商定的一致：来源绑定、快照刷新与过期撤权、令牌签发、服务运行都归 MOM-MCP 部署方；AgentPod 不启动、不回收服务，不维护来源，来源不可用时不替代 | 其设计文档 | 与 AgentPod 的「不回退」「只收窄不拓宽」一致 |
| 受信部署方在 `mes-world` 上打开对应的桌面读取开关后，多出三个只读分析操作（原先的 `--world-analysis-reads` 已被 MOM-MCP 删除；开关与这三个操作的逐项对应我没有核对）：`mes.work_order.read_plan`（工单计划）、`mes.production.read_cycle_standard`（标准节拍）、`mes.equipment.read_calendar`（班次与设备日历） | MOM-MCP 的 world 分析读取实现与协议测试 | 试算需要的班次、标准工时、需求有了读取通道；**通道通了不等于数据有**，见 §3 的 G7 至 G12 |
| 新增 `mes.production.read_shift_capacity_snapshot`：按产线、班次、当地日期返回服务端合成的班次产能快照，卡片声明 `produces: "shift_capacity_snapshot@1"`；班次与人员登记走场景的 `analysis_plan.shift_capacity`；操作只在显式启用分析读取、有站点与运行绑定、且已登记班次的连接上出现 | MOM-MCP#353 | AgentPod 的会话与桌面试算终于有了快照来源；**是否能出数取决于部署方有没有登记**，缺的字段如实缺失 |

## 2. 本次实测结果（AgentPod 真实代码对 MOM-MCP 真实二进制）

> **时点说明**：本节是基线时点对 `analysis_snapshot` 示例（授权快照入口）的实测。该入口已不再是 mes 域的来源，下面的结果只作历史对照，不代表现在唯一的来源 `mes-world`；`mes-world` 的现状见 [`WORLD_ADAPTER.md`](WORLD_ADAPTER.md) §8.3a。

被测对象：MOM-MCP 的 `analysis_snapshot` 示例，加载其自带的脱敏演示快照，用 AgentPod 的一致性检查 CLI 与真实 HTTP 调用器。

| 场景 | 结果 |
| :-- | :-- |
| stdio，带 `--world-card-v1-2` | 11 项通过，0 失败，2 项提醒（C02、C11：没有 `object_types`），2 项跳过（C12 无 `not_connected` 操作；C18 无零必填参数的启用操作） |
| stdio，**不带** `--world-card-v1-2`（基线 `4876663` 时的默认形态） | **C01 失败，0 项通过**（"MCP 协议错误"）。**此行已过时**：MOM-MCP#289 之后默认就带 World Protocol，见 G1 |
| HTTP `/mcp`，带令牌 | 与 stdio 带参数一致：11 / 0 / 2 / 2 |
| HTTP `/MCP`（大写） | 同上 |
| HTTP 不带令牌 / 令牌错 | 来源回 401。AgentPod 提示「MCP 服务拒绝了访问凭据（HTTP 401）」，不泄露细节（401 与 403 是两句不同的固定说明，见 `docs/WORLD_ADAPTER.md` §9.1） |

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
| G10 | ~~计划与主数据缺字段：`read_plan` 的交期为空、没有计划版本号；产品与计量单位在主数据里为空，只知道工单号、数量和数量单位；设备计划停机窗口为空~~ **MOM-MCP 已实现**：计划版本、需求、产品、工艺版本在班次登记里；产品单位从主数据读取；计划停机与工单交期复用分析计划。**测试场景已验证**（#119）：快照带需求版本 `DEMAND-1`、带偏移的交期、产品 `FRAME` 与单位 `each`、工艺版本。[#119 的补测](https://github.com/Grant-Huang/AgentPod/issues/119#issuecomment-7747700243)里登记了窗口，但 `read_calendar` 返回 `planned_stop_windows: null`，当时没能验证到。**计划停机窗口后来已在测试场景上验证**（[#144 的复测](https://github.com/Grant-Huang/AgentPod/issues/144#issuecomment-7793757432)，部署 agent 报告，我没有独立复跑）：按对的时间锚重新登记 v7（锚 2030-01-01T06:00Z，`shift_capacity.local_date` 为 2030-01-02，VMC-01 的 `planned_stops` 为运行分钟 `[2000, 2018)`，运行推进到水位 2100）后，`read_calendar(2030-01-02)` 的 `planned_stop_windows` 含 `[2000, 2018)`，`shift_windows` 正常展开（A 班 1920–2400、B 班 2400–2880），快照里出现 `planned_downtime` 扣减，当地 2030-01-02 07:20–07:38（-08:00）。这与我按锚验算的结果一致，MOM-MCP 文档里把它标成 08:40–08:58 是标注错误（分钟数不受影响）。**早先为什么读不到**（[MOM-MCP#401](https://github.com/Grant-Huang/MOM-MCP/issues/401) 的答复，MOM-MCP 称在部署机读取了运行库的冻结设置，我没有独立核对）：**时间锚每个运行可以不同**，来自启动时的 `--production-start`。早期运行是 2026-01-15T16:00Z，后续运行包括 v6 用的是默认值 2030-01-01T06:00Z。早期运行的问题是 `local_date`（2030-01-02）与锚相差约 4 年，这是登记约定（[MOM-MCP#393](https://github.com/Grant-Huang/MOM-MCP/issues/393)：选错日期不会报错，只得到错位或空的窗口）；v6 的问题是锚本身错配，查 2026-01-16 时 `shift_windows` 与 `planned_stop_windows` **同时**为 `[]`，这是锚错配的识别特征。此前本文写的「窗口没有对齐班次」「与文档示例不符」都不成立。**要点**：`planned_stops` 的分钟是运行绝对分钟；部署侧每次先读运行的冻结锚（设置快照的 `start_seconds`，或首次 `world.subscribe` 的回包时间），再换算登记和查询日期，见 `WORLD_PROTOCOL.md`「时间锚核对」。**未验证**：真实工厂的登记数据 | 需求版本、产品单位对不上；计划停机只能当没有 | 登记交期与计划版本口径；产品 id 与计量单位入主数据；登记计划停机窗口。登记后无需 AgentPod 改动 |
| G11 | ~~班次窗口是「距班次开始的分钟数」且**按工作中心各自定义**，时区在另一个字段；设备故障在事件流里，但**从班次起点回放的初始游标没有暴露**（游标 "0" 被拒）~~ **MOM-MCP 已实现**：服务端按世界时区换成带偏移的班次时刻，故障与计划扣减配对后裁入班次，并提供班次起点的事件游标。**测试场景部分已验证**（#119）：班次起止带偏移、时区 `America/Vancouver`。**班次起点游标、故障与计划扣减同时出现，已在测试场景上验证；故障恢复后的完整配对分支未验证**（部署 agent 报告，我没有独立复跑）。#119 补测时快照不带游标、扣减为空，当时的两个解释都需要修正。MOM-MCP 在 [MOM-MCP#393](https://github.com/Grant-Huang/MOM-MCP/issues/393) 和 `WORLD_PROTOCOL.md`（「班次产能快照的可见性条件」「班次起点事件游标的下发条件」）里答复：① **快照可见性**按序要求运行存在且未关闭、有冻结设置，连接站点与冻结站点一致，场景版本的 `analysis_plan.shift_capacity` 里精确匹配 `line`、`shift`、`local_date`，且锚点班次的工位在 `production_flow` 里映射到登记的产线；任一不满足统一返回 `NOT_VISIBLE`。登记产品缺计量单位时返回 `WORLD_UNAVAILABLE`，可以与 `NOT_VISIBLE` 区分。**不要求已开工工单、生产实绩、BOM 或物料批**，所以部署 agent 之前的推测不成立。 ② **游标**在 `data.shiftEventCursor`，快照可见且班次起点不晚于当前已提交时刻时下发，尚未开班则省略；游标不独立于可见性。本文此前写的「游标要越过班次起点后才下发的解释已被否定」是错的，现已撤回：当时没有游标是因为快照不可见，不是游标逻辑。 ③ **游标取值**以「严格早于班次起点的最后一个已提交事件」为准，没有则为 `"0"`；[MOM-MCP#393](https://github.com/Grant-Huang/MOM-MCP/issues/393) 里「班次窗内最后一个」是 MOM-MCP 的笔误（[MOM-MCP#401](https://github.com/Grant-Huang/MOM-MCP/issues/401)）。我核对了 `shift_capacity.rs` 第 356–362 行：代码倒序扫描，取第一个 `local_time(event.minute) < start` 的事件的游标。**部署实测**（[#144 的游标回放复测](https://github.com/Grant-Huang/AgentPod/issues/144#issuecomment-7793937369)）：v7 水位 2100，事件流共 180 条，班次起点是运行分钟 1920；序号 151（分钟 1909）是起点前最后一个事件，快照的 `shiftEventCursor` 为 `"151"`，从 151 续读的第一个事件是序号 152（分钟 1925），取值与续读都与文档一致。若取的是「窗内最后一个」，游标应接近 180，这是我按事件总数推断的，不是实测。早先 v6 拿到的 `"0"` 是因为 v6 的锚是 2030-01-01T06:00Z，班次按 `local_date` 2026-01-16 换算后起点比所有事件都早，不存在「严格早于起点」的事件；字段存在且为 `"0"` 说明班次已开始，不是「班次尚未开始」（那时字段会被省略）。 ④ **故障与计划扣减**（[#144 的复测](https://github.com/Grant-Huang/AgentPod/issues/144#issuecomment-7793757432)）：v7 同一班次日历里并列出现 `breakdown`（当地 06:00–09:00，报警未修，截至已提交时刻）和 `planned_downtime`（07:20–07:38），后者完整落在前者之内。这只走到了「未恢复故障截至已提交时刻」这条分支。MOM-MCP 把两者分别输出、不合并区间（`add_deduction`）；AgentPod 的内核对扣减按区间取并集，`tests/scenario-shift-capacity.test.ts` 有测试固定「计划停机落在故障段内只扣一次」（用测试夹具，没用真实快照）。 **未验证**：(1) 故障报警后被修复的完整配对分支（这次故障一直未恢复）；(2) v3/v4/v5 `NOT_VISIBLE` 的原因：部署 agent 归因于「已提交水位需落在班次窗内」，但那几次同时改了日期、计划停机和产品单位注册，不是受控对照，文档写明日期没有推进水位限制，MOM-MCP 没有回答，归因未证实；(3) 真实工厂数据。我在 `shift_capacity.rs` 的 `snapshot` 里没有找到“水位须落在班次窗内”的可见性判断（只有输出里的 `window_committed = end <= as_of` 标志），但没读 `scenario.rs` 调用它之前的完整路径，不能据此否定。**诊断办法**：`WORLD_PROTOCOL.md` 的 `report_empty_window: true`（#399）只在查询通过全部可见性校验后才可能返回 `NO_DATA_IN_WINDOW`，所以带这个参数仍是 `NOT_VISIBLE`，就说明可见性条件没满足；返回 `NO_DATA_IN_WINDOW` 则说明已可见、只是窗口无已提交活动 | 内核要的是带偏移的 ISO 时刻；故障时段无法按班次回看 | 快照操作在服务端按世界返回的时区把分钟数换算成带偏移的 ISO，并把班次内的故障 / 停机折成扣减时段。暴露按班次起点取事件的方式 |
| G12 | ~~「每人可同时照看的设备数」没有任何来源~~ **MOM-MCP 已实现登记入口**：工序的 `devices_per_person`。**测试场景已验证**（#119）：快照带 `devicesPerPerson` 2 和依据 `ATTEND-1`。真实工厂的登记未验证 | 内核要求大于 1 时必须带核验依据，否则人员可行性标「无法核验」 | 与 G8 一并登记，并带依据 |

### 3.1 数据可信问题（2026-12-25 实测，尚未提交给 MOM-MCP）

以下可直接作为 issue 正文。提交前请先在 MOM-MCP 查重，并用最新版本复现一次。

**G13　班次达成接口把已完工的工单报成“超期未完”**

- 复现：`mes.production.read_shift_attainment`，`line=LINE-A`、`shift=WA-VMC-A`、`local_date=2026-12-24`（班次为第 9540–10020 分钟），逐页读完 197 张工单；再与 `mes.planning.read_orders`（`view=all`，285 张）按工单号比对。
- 现象：前者 `delivery.overdue_open` 为 175，而 `mes.planning.read_overview` 的 `backlog.overdue_open` 为 1。175 张里有 166 张的 `qualified_minute` 早于班次开始，计划接口判为按时完成 103 张、迟交完成 63 张；其余 9 张没有合格时间，计划接口的结果是 `not_qualified`。
- 单张例子：`ARRIVAL-1034` 交期第 3264 分钟、合格第 2950 分钟，班次接口报 `overdue_open`，计划接口报 `on_time`。
- 另一个班次（12-22 的 `WA-VMC-B`）同样出现：181 张里有 129 张早在班次开始前就已合格。
- 推测（未读源码）：判定时只认班次窗口内的完工，窗口之前完工的被当成未完。
- 期望：截至班次结束已合格的工单不计入 `overdue_open`；若这是有意的口径，请改字段名并在卡片里写明。
- 影响：AgentPod 的班次达成分析会照原样显示这个数，修复前不要用它判断欠交。

**G14　未录实盘的盘点单返回实盘 0 和整库差异**

- 复现：`mes.warehouse.read_inventory_cycle_count`，不带参数。
- 现象：7 张盘点单（`RAW-COUNT-1` 至 `RAW-COUNT-7`）全部是 `counted` 0、`order_status` 为 `frozen`、`corrections` 为空，`physical_variance` 等于负的账面数（例如 -3410）。`mes.warehouse.read_inventory_operations` 的 `cycle_counts` 也一样。
- 推测（未读源码）：盘点单已冻结、还没录实盘，空值被写成了 0。也可能是模拟场景真的登记了 0，需要 MOM-MCP 确认。
- 期望：没有录实盘时 `counted` 和 `physical_variance` 为 `null`，并给出可区分“未盘”和“盘得 0”的状态。
- 影响：AgentPod 的“账实差在哪里”会显示约 3,400 件的假差异。AgentPod 不自行把 0 猜成未盘。

**G15　规格换版后，当前版本算不出过程能力**

- 复现：`mes.quality.read_spc`，`characteristic=diameter`、`from_minute=2982`（规格版本 2 的起点）。
- 现象：`capability.status` 为 `measurement_system_untrusted`，另有 `within_sigma_unavailable`、`variable_subgroup`。唯一的量具研究在第 211 分钟，不在这个时段里；规格版本 1 的时段（211–2951）能正常算出。
- 期望：量具研究按有效期关联，不要求落在取数窗口里；子组样本数不一时说明还差什么。
- 影响：AgentPod 只能列出旧规格版本的 Cpk，并注明新版本算不出。

## 4. AgentPod 一侧的缺口

| ID | 缺口 | 说明 |
| :-- | :-- | :-- |
| A1 | **HTTP 连接失败的原因被隐藏** | **已解决**（F-WLD-12）。起因：端口选了 4190（Fetch 规范的"被禁端口"），Node 的 `fetch` 直接拒绝，AgentPod 只显示通用文案，只有直接调 `fetch` 才看到 `bad port`。现在被禁端口、拒绝连接、域名解析失败、证书错误、重定向会给出固定的原因提示，设置页的连接测试也会带上，不含地址、端口与令牌。域名解析与证书两类只用模拟错误验证过，真实网络下的表现未验证 |
| A2 | 员工身份与按员工授权未做 | MOM-MCP 的设计要求"不可把一个员工的快照或工具缓存复用给另一个员工"，并要从登录会话取员工与工厂身份。AgentPod 现在是单用户登录门，没有按员工隔离的连接与缓存 |
| A3 | "连接 MOM-MCP"的启用与验证入口只有只读设置页加连接测试 | 按商定的分工这是对的（不新建连接），但 MOM-MCP 设计里写的"启用/验证入口"具体长什么样没有对齐 |
| A4 | **时区以世界返回的为准** | 世界返回的时区是事实（当前模拟场景是 `America/Vancouver`，不是北京时区）。AgentPod 不覆盖、不替用户改时区，也不做时区选择界面；快照里的时刻必须带偏移，没有偏移内核直接拒绝。这条是 2026-12-15 确定的，取代 #111 里「按北京时区」的临时说法 |
| A5 | **缺数据时只明说缺口，不做用户上传补缺**（2026-12-15 已定） | 试算在 G8 至 G12 补齐前，界面和回答如实说缺什么：会话里没有 `snapshot_id` 或没有当前实际分配时，提示词要求如实告诉用户并可 `record_gap`；快照缺节拍、缺人员时，卡片标「无法计算」或「无法核验」并列出原因，不出现任何估算数字。「用户上传表格补缺」暂不做；以后若要做，来源行必须标「用户上传」，不能与「来源系统给出」混在一起，需要重新评估。**2026-12-24 补充**：报告和分析可以引用用户提供的内容，标「用户提供，未核对」（标注尚未实现）；试算和桌面必需区块仍不使用。要与业务数据合并计算的客户表格，由维护者作为“客户文件”导入 MOM-MCP（绑定键 `customer_files`，只支持 CSV），以单独的查询发布并标明导出时间；不参与试算，也不填补桌面必需区块。补数据的途径是 MOM-MCP 一侧登记（G8 至 G10、G12） |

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
