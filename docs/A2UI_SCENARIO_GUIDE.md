# A2UI `scenario` 组件：班次产能与人员配置试算（issue #104）

> 本文档面向 AgentPod 智能体、G-UI 桌面设计器与前端工程师。
> **实施进度**：本文档随计算内核一起提交。已落地：确定性计算内核、数据契约、验收用例（`tests/scenario-shift-capacity.test.ts`）。
> **尚未落地**（后续独立 PR，落地前不要在界面或提示词里宣称可用）：`scenario` 组件的会话报告渲染、桌面沙箱渲染、`emit_report_ui` 接入与服务端校验。

## 1. 它是什么，不是什么

`scenario` 是独立于 `metric_grid / chart / table / insight / composite` 的结构组件。首版只注册一个计算器 `shift_capacity`：
**单产品、串行工序、固定班次配置**下的**班次稳态产能估算**和**人员配置试算**。

- 试算**只读**：调整人数、设备数、加班分钟不会修改人员排班、设备日历或 MES。
- 校验和计算由运行时确定性代码执行（`src/shared/scenarioShiftCapacityCore.js`），Agent 只负责选用模型、准备快照和解释结果。
- 这是**稳态**估算：空线开工、工序间堵塞、批量转运、开线在制品等瞬态过程不在模型内，需要另外的有限班次模型。结果的 `evidence.assumptions` 会写明这一点。
- 不做：多产品排程、自动优化、离散事件仿真、实际派工。

## 2. 代码与同源保证

| 文件 | 作用 |
| :-- | :-- |
| `src/shared/scenarioShiftCapacityCore.js` | 自包含工厂函数 `createShiftCapacityEngine()`：计算、方案推导、对比、陈旧判断、重算闸门 |
| `src/shared/scenarioShiftCapacity.ts` | 类型与单例入口，不含计算逻辑 |
| `tests/scenario-shift-capacity.test.ts` | issue 的固定验收用例与边界用例 |

内核和 `a2uiStatsCore.js` 一样**必须保持自包含**（不得引用模块级变量或外部导入），这样会话报告、服务端和桌面沙箱 iframe 可以用同一份代码（沙箱里通过 `createShiftCapacityEngine.toString()` 注入）。
测试里用 `vm` 隔离上下文验证了：沙箱做法下的结果与宿主**逐位一致**。相同快照 + 相同参数 + 相同模型版本 → 相同结果。

## 3. 输入：基线事实快照 `ShiftCapacitySnapshot`

| 字段 | 说明 |
| :-- | :-- |
| `snapshotId` / `site` / `line` / `asOf` | 快照标识、站点、产线、数据截至时刻 |
| `product` | `id`、`routingVersion`（工艺版本）、`unit`（计量单位） |
| `shift` | `start` / `end`：**带时区偏移的 ISO 时刻**（如 `2026-12-14T08:00:00+08:00`），`timezone`：站点时区。没有偏移的时刻会被拒绝 |
| `demand` | `quantity`、`unit`（必须与产品计量单位一致）、`planVersion` |
| `calendarVersion`、`sources[]` | 日历版本与来源清单，原样进入证据 |
| `devices[]` | 设备及日历 `calendar.available`（缺省 = 整个班次）与 `calendar.deductions`（休息、计划停机、换型、故障） |
| `personnel.roster[]` | 人员名册：`id`、`skills`（可上哪些工序；**缺省 = 无资格记录**）、`calendar` |
| `personnel.defaultCalendar` | 没有名册、只有人数时用的默认人员日历 |
| `personnel.qualificationSource` | 人员资格依据，原样进入证据 |
| `processes[]` | 串行工序，见下表 |

扣减类型 `kind`：`outage` / `planned_downtime` / `breakdown` 算**停机**（若有具体的设备使用时段与之重叠 → 不可行）；`break` / `changeover` 只是扣减。
日历时间可写**距班次开始的分钟数**（数字）或带偏移的 ISO 时刻。

工序 `ShiftCapacityProcess`：

| 字段 | 说明 |
| :-- | :-- |
| `id`、`name`、`kind` | `kind` 为 `machine`（设备节拍）或 `labor`（人工工时） |
| `cycleTime` | machine：单台设备节拍，带单位（`min/件`、`分钟/件`、`sec/件`、`秒/件` 等）。`value` 缺失 = 缺数据 |
| `deviceIds`、`parallelDevices` | 适用设备；工艺是否允许多台并行（缺省允许） |
| `devicesPerPerson` | 每人同时照看的设备数；> 1 时须带 `evidence`（核验依据），否则人员可行性标「无法核验」 |
| `laborTime` | labor：人工标准工时，带单位（`人分钟/件`、`person-min/件`、`人秒/件` 等） |
| `parallelPeople` | 工艺是否允许多人并行（缺省允许） |
| `standardTimeSource` | 标准工时来源，进入证据 |

## 4. 参数草案 `ShiftCapacityParams`

| 字段 | 说明 |
| :-- | :-- |
| `processes[id].headcount` | 各工序分配人数，**非负整数**（必填） |
| `processes[id].enabledDevices` | 启用设备数，0 到适用设备总数的整数（缺省 = 全部） |
| `processes[id].overtimeMinutes` | 情景允许的加班分钟，非负数。**假定加班时段设备与人员可用，未按日历核验**，结果里会注明 |
| `demandQuantity` | 情景需求目标（缺省用快照需求量） |
| `assignments[]` | 可选：具体到人的指派（`personId`、`processId`、可选时间窗）。给了才做逐人的资格、在班、同时段占用核验 |
| `deviceUse[]` | 可选：具体到设备的使用时段。给了才做「使用停机设备」核验 |

覆盖值用 `deriveScenario(baseline, overrides)` 推导，返回方案参数和 `overrides[{ path, original, value }]`，**原值始终保留**。

## 5. 计算规则

1. **有效分钟**：每个资源在班次窗口内 = 可用时段 − 扣减时段。重叠的扣减区间合并后只扣一次。
2. **人员分配**：没有具体指派时，按「每道工序要几个人」对名册做**二分图最大匹配**（资格明确包含该工序，或资格记录缺失者可入选），按 id 排序，结果确定。
3. **设备工序（machine）**：取有效分钟最多的 `enabledDevices` 台（`parallelDevices` 为否则只计 1 台）；人数 × `devicesPerPerson` 决定有多少台有人看管，没人看管的不计产能；每台设备的有效分钟取「设备有效分钟」与「看管人有效分钟」的较小值；产能 = ∑有效分钟 ÷ 节拍。
4. **人工工序（labor）**：产能 = ∑ 各人有效分钟 ÷ 人工工时（`parallelPeople` 为否则只计 1 人）。
5. **取整口径**：每道工序向下取整到整件；整线产能 = 各工序最小值，**保留并列瓶颈**；需求差额 = 需求量 − 整线产能（正为缺口，负为富余）。
6. **缺关键数据不当 0**：缺节拍或工时 → 该工序 `capacity: null`、`missing` 列出缺什么，整线 `cannot_compute`。人数为 0 则是真实的 0 产能，不算缺数据。

## 6. 结果 `ShiftCapacityResult`

`status`：

| 值 | 含义 |
| :-- | :-- |
| `infeasible` | 不可行：设备停机时段被使用、人员无资格 / 不在班 / 同时段重复占用、人数不够、使用非适用设备。`constraints` 指出工序、时段与原因 |
| `feasible_short` | 可行但未达需求 |
| `feasible_meets` | 可行且满足需求 |
| `cannot_compute` | 输入有误（`inputErrors` 逐条指出路径与原因）或缺关键数据；不输出任何产能数字 |

`verification`：`verified` 或 `unverifiable`。缺资格记录、缺人员名册、「每人照看多台」缺依据时为 `unverifiable`：**仍给出带假设的产能估算**，但人员可行性标为无法核验。

另含：`resultId`（`模型版本#输入指纹`）、`modelVersion`、`lineCapacity`、`gap` / `shortfall` / `surplus`、`bottlenecks`、每工序的 `terms`（各资源有效分钟与有效产出分钟）和 `evidence`（快照 ID、站点、班次范围、数据截至、计划与日历版本、标准工时来源、资格依据、原始参数、假设）。

## 7. 陈旧结果与连续重算

- `isStale(result, snapshot, params)`：当前草案与结果的输入指纹不一致就是过期，界面据此提示「结果已过期」。
- `createResultGate()`：`begin()` 发起一次重算得到令牌，`accept(token)` 只在它仍是**最近一次**时返回 true。**迟到的旧回包必须丢弃**，不得覆盖更新的草案结果。
- 「恢复基线」就是用基线参数重新计算，结果指纹与首次一致。

## 8. 验收用例（已落成测试）

需求 130 件；每人、每台设备 420 个有效分钟；前道两台并行设备、6 分钟/件、1 人可同时照看 2 台（有核验依据）；装配 4 人分钟/件；包装 3 人分钟/件；4 位合格人员。

| | 基线 | 调整方案 |
| :-- | :-- | :-- |
| 人数（前道 / 装配 / 包装） | 1 / 1 / 2 | 1 / 2 / 1 |
| 工序产能（件/班） | 140 / 105 / 280 | 140 / 210 / 140 |
| 整线产能 | 105 | 140 |
| 相对需求 | 缺 25 | 余 10 |
| 瓶颈 | 装配 | 前道、包装并列 |

## 9. 尚未验证

- 计算内核只在本仓库的自动测试里验证过，**没有用真实工厂数据、真实 MOM-MCP 快照或真实模型准备的快照跑过**。
- 快照从哪里来（Agent 从 World 只读工具和 SQL 组装，还是由 MOM-MCP 直接提供）尚未定，本文档的字段是计算内核需要的最小事实集合。
