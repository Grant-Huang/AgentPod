# A2UI `scenario` 组件：班次产能与人员配置试算（issue #104）

> 本文档面向 AgentPod 智能体、G-UI 桌面设计器与前端工程师。
> **实施进度**：
> - 已落地：确定性计算内核、数据契约、验收用例（`tests/scenario-shift-capacity.test.ts`）；`emit_report_ui` 的 `scenario` 组件与**会话报告渲染**（`src/components/ScenarioCard.tsx`，`tests/scenario-card.test.ts`）。
> - 输入契约（#112 收口）：快照是事实，不由模型书写——会话里模型只传 `snapshotId`，快照与基线由服务端从世界读取结果取出；人员默认用人数池；缺省按名义节拍并明说。见 [SCENARIO_SNAPSHOT_CONTRACT.md](SCENARIO_SNAPSHOT_CONTRACT.md)。内核版本 `shift_capacity@1.1.0`。
> - 桌面沙箱渲染（#104 第三步）：`window.AgentPodDesktop.renderWidget` 支持 `scenario`（`widgetsVersion` 1.1），与会话报告共用同一份内核和展示构造器；基线只取快照的 `currentAllocation`，页面不得传基线。见 [SCENARIO_SNAPSHOT_CONTRACT.md](SCENARIO_SNAPSHOT_CONTRACT.md) §4。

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
| `personnel.pools[]` | **默认推荐**：人数池（班组汇总），`id`、`name?`、`headcount`（非负整数，合计 ≤ 500）、`skills`（可上的工序；**缺省 = 无资格记录**）、`calendar`。没有姓名；内部展开成匿名成员 `班组#序号`，和名册共用同一套资格匹配 / 缺人 / 无法核验逻辑。同一班组成员视为可互换，班组内个人排班差异未建模（结果的假设里会写明） |
| `personnel.roster[]` | 个人名册（可选，要逐人核验「在班、同时段占用」才需要）：`id`、`skills`（可上哪些工序；**缺省 = 无资格记录**）、`calendar`。涉及个人信息，非必要不给 |
| `currentAllocation` | 当前实际分配（`ShiftCapacityParams`）：试算的**事实基线**，来自世界。会话里基线只取它，缺了就不出试算组件 |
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
| `efficiency`、`efficiencySource` | 可选的效率系数（良率、速度损失等折减），必须在 (0, 1]，产能 = ⌊∑有效分钟 × 系数 ÷ 单件分钟⌋；带来源说明，缺来源时备注「未注明来源」。**缺省按名义节拍计算**，结果的假设里明说「不含良率、速度损失与计划外停线，实际产出通常低于该估算」并列出未给系数的工序 未给系数的工序 id 记在结果 `evidence.nominalRateProcessIds`，卡片据此在结果上方常显一行名义节拍提示。 |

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

## 9. 通过 `emit_report_ui` 发射 `scenario` 组件

`emit_report_ui` 的组件项新增 `kind: 'scenario'`：

| 字段 | 说明 |
| :-- | :-- |
| `scenarioType` | 已注册的计算器，目前只有 `shift_capacity`。未注册的类型整项被丢弃，不猜 |
| `snapshotId` | **必填**。本次分析里某次 `world_query` 返回的 `snapshot_id`（世界声明 `produces: shift_capacity_snapshot@1` 的操作）。快照和事实基线由服务端按它取回 |
| `scenarioJson` | 可选：**只写要试的改动**，如 `{"processes":{"asm":{"headcount":2}},"demandQuantity":150}`。允许的字段只有各工序的 `headcount` / `enabledDevices` / `overtimeMinutes` 和 `demandQuantity`；工序必须在快照里；服务端在事实基线上推出方案（保留每处覆盖的原值）。缺省时只展示基线 |
| `title` / `subtitle` | 标题与副标题 |

- **模型不能写快照或基线**：`snapshot` / `snapshotJson` / `baseline` / `baselineJson` 出现就整项拒绝，哪怕数字和世界返回的一模一样。快照是事实，不是模型的产物（原因与完整规则见 [SCENARIO_SNAPSHOT_CONTRACT.md](SCENARIO_SNAPSHOT_CONTRACT.md)）。
- **被拒绝要让模型知道**：编造的 `snapshotId`、快照没有当前实际分配、改动越界等，原因（固定短句，不回显模型给的内容）放在 `emit_report_ui` 工具结果的 `rejected` 里。
- **组件只携带输入，不携带结果**：结果由渲染端用同一个确定性内核现算，所以不会出现存了旧结果的组件，会话报告与（后续的）桌面沙箱也天然一致。组件带 `provenance`（来源、`as_of`、快照引用），界面显示出来。
- **服务端只做形状和引用检查**（`parseScenarioComponent`）。单位、范围、日历、可行性等业务校验由内核执行，**错误会在组件里逐条列出**，不会被服务端静默吞掉。
- 只通过 `emit_report_ui` 发射。内联 `chart` 代码块路径不支持 `scenario`。

## 10. 会话报告里的体验与验证记录

界面（`ScenarioCard`）：

- 参数草案（人数、启用设备数、加班分钟、需求目标）与结果分离。**改参数只改草案**，结果区仍显示上一次计算并打上「已过期」，点「重算」后一次切到同一个结果版本。
- 「恢复基线」回到基线参数并重算，结果指纹与首次一致。
- 重算经「最新者胜」闸门提交，连续触发时迟到的旧结果被丢弃。
- 结果区复用现有的指标卡、图表（基线 vs 方案的工序产能）、表格（工序与人员配置明细）和提示卡；另有约束列表（不可行 / 无法核验）。
- 选中工序查看证据：标准工时及来源、人数与产能的前后变化、各资源有效分钟、取整过程。切换选中只改变查看范围，不改变整线结果版本。
- 输入有误时只列错误、不显示任何产能数字。
- 全程只读，没有任何写业务系统的调用。

验证记录（诚实标注）：

| 层次 | 做了什么 | 结果 |
| :-- | :-- | :-- |
| 自动测试 | `tests/scenario-card.test.ts`：服务端归一化（只认引用、被拒原因收集、嵌套 composite）、SSR 渲染（基线 105 / 缺 25 / 余 10 / 不可行 / 输入有误 / 数据来源行 / 效率公式） | 通过 |
| 自动测试 | `tests/scenario-snapshot-contract.test.ts`：快照账本、卡片 `produces`、引用解析与字段白名单、**世界 → 摘要 → 组件的完整主循环**（脚本化假模型 + 假世界子进程） | 通过 |
| 自动测试 | `tests/scenario-pools-efficiency.test.ts`：人数池（与名册同一套逻辑、无姓名、缺人 / 资格 / 无法核验 / 输入有误）、效率系数与名义节拍声明、结果版本 | 通过 |
| 变异检查 | 逐个去掉护栏：引用解析、账本传递、摘要泄漏、放开内联快照、账本放行坏快照、基线必填、效率系数、人数池展开、`produces` 格式校验 | 9 个变异全部被测试抓住 |
| 真实 Chromium | 用夹具数据挂载真实的会话报告渲染器，脚本点击：改参数 → 已过期 → 重算 → 恢复基线 → 选中工序 → 连续点重算 → 不可行 → 清空人数 → 窄屏（390px）→ 控制台无报错 | 25 项通过（**这次检查发生在输入契约收口之前**：数据来源行与效率公式是之后加的，见下一行） |
| 未做 | 收口之后的真实 Chromium 复查；真实模型走「先查快照、再只传引用」；真实 MOM-MCP 的快照；桌面沙箱 | 见第 11 节 |

真实 Chromium 检查只用夹具数据。柱状图有入场动画，截图要等动画结束才是最终值（我用柱高换算回数值核对过：方案 140 / 210 / 140，基线 140 / 105 / 280）。

## 11. 尚未验证

- 内核和会话报告界面只在本仓库的自动测试与夹具数据下验证过，**没有用真实工厂数据、真实 MOM-MCP 快照跑过，也没有让真实模型发射过 `scenario` 组件**。模型是否会按工具声明正确组装快照，要部署环境验证。
- 桌面沙箱渲染已实现并在真实 Chromium（含压缩后的构建产物）里点过一遍；**没有**用真实桌面设计流程、真实模型生成的页面验证过，也无法核验页面是否改过快照（见契约 §4 已知限制）。
- 快照来源已定为「世界的命名查询原样返回」（见 [SCENARIO_SNAPSHOT_CONTRACT.md](SCENARIO_SNAPSHOT_CONTRACT.md)），**不再由模型组装**。但真实 MOM-MCP **还没有**声明 `produces` 的操作，所以会话通道目前只在假世界上验证；真实世界能否提供这些事实见 issue #111。
- 真实模型是否会遵循新的提示规则（先 `world_query` 取 `snapshot_id`、再只传 `snapshotId` 和改动）没有验证过。
- 效率系数的取值与来源（OEE、良率从哪里取）还没有对应的世界操作；目前只能由世界在快照里给出。
