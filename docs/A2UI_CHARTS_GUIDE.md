# A2UI 制造运营与精益分析图表使用指南（Agent & 开发者参考）

> 本文档面向 **AgentPod 智能体（System Prompt / `excel-sql-analytics` / `emit_report_ui` / World 外部世界问答 / G-UI 桌面设计器）** 与前端开发工程师，完整定义全部 **26 类 A2UI 可视化图表** 与 **5 类制造运营分析预设（Preset）** 的适用场景、平铺数据契约（`xKey` / `labelKey` / `series` / `thresholds` / `meta`）、统计口径与常见避坑规则。主对话、A/B 对比会话与工作桌面浮动会话（[`src/components/DesktopFloatingChat.tsx`](../src/components/DesktopFloatingChat.tsx)）统一由 [`src/components/A2UISurfaceRenderer.tsx`](../src/components/A2UISurfaceRenderer.tsx) 与 [`src/shared/a2uiCharts.ts`](../src/shared/a2uiCharts.ts)（底层共用 [`src/shared/a2uiStatsCore.js`](../src/shared/a2uiStatsCore.js)）渲染；G-UI 沙箱画布通过 [`src/shared/desktopWidgetRuntime.ts`](../src/shared/desktopWidgetRuntime.ts) 暴露的 `window.AgentPodDesktop.renderChart` / `renderWidget` 与会话报告共享同一套确定性统计引擎。

**先判断是否需要图。** 单值查询用文字写清指标、数值、单位和范围。明确要求图表、逐条明细或两者时按要求查询并交付，汇总行不能替代原始记录。不同量纲优先用共享时间轴的分图，确需叠加时标清两轴单位。下表的自动转轴是渲染保护，不能替代口径判断。Native 收尾只在明确要求且映射足够清楚时补简单图，详见 [Taste 第一阶段](TASTE_SYSTEM_DESIGN.md)。

[制造运营读图对照](TASTE_OPERATIONS_CASES.md) 提供可运行的 A2UI 与 SVG 示例。

**横条顺序与范围**　普通 `horizontal_bar` 保留数据顺序。按工序看时传工序顺序，按停机时长排名时先按分钟排序。超过 12 项的长图滚动查看，顶部提示项数和正值最大项。会话横条占比按样本内正值总和计算，不截取前 12 项或前 120 行。工具输入超过 5000 行时说明分析范围。需要分析全量排名时，先按类别聚合，再交给组件。帕累托图仍按损失排序。

**工具参数**　`emit_report_ui` 中，图表和组合面板可用 `subtitle` 写单位、时间或范围，洞察可用 `tone: "warning"` 提示风险，附表可用 `notice` 写覆盖限制。带限制的表格常显。

**顶层层级**　制造运营概览优先用主图直接回答现场问题，如用安灯定位异常、用趋势线比较计划与实际。用现场名称和单位，不重复整张表。工具或正文 a2ui 数组只选一个 `primary`，直接证据用 `support`，普通附表才用 `detail`。用户点名的明细、异常和影响结论的限制直接展示。见 [分组示例和保护条件](TASTE_SYSTEM_DESIGN.md)。

---

## 1. 全量 26 类图表索引与快速选型表

| 分类 | `chartType`（支持别名） | 典型制造 / 精益场景 | `xKey` | `labelKey`（可选） | `series` | 关键 `thresholds` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 通用(10) | `horizontal_bar` (`hbar`) | 分类横向比较，保留输入顺序 | 维度名 | — | `[指标]` | — |
| 通用 | `bar` (`column`) | 同量纲分组对比（量纲差≥8倍自动转双轴） | 维度名 | — | `[系列1..N]` | — |
| 通用 | `stacked_bar` (`stacked`) | 构成层级堆叠 | 维度名 | — | `[构成项1..N]` | — |
| 通用 | `combo` (`dual_axis`) | 产量(柱) + 良率/单耗(折线) 双轴 | 时间/产线 | — | `[左轴柱, 右轴线]` | — |
| 通用 | `line` | 日/周/班次连续指标趋势 | 时间 | — | `[指标1..N]` | — |
| 通用 | `area` | 累计产量、产能爬坡面积 | 时间 | — | `[指标1..N]` | — |
| 通用 | `pie` (`donut`) | 结构占比（**≤7 项**，多于7项用 `treemap`） | 分类名 | — | `[数值]` | — |
| 通用 | `scatter` (`bubble`) | 双数值变量相关性 | 数值X | 对象名 | `[数值Y]` | — |
| 通用 | `radar` | 班组/供应商多维评分（3~6维） | 维度名 | — | `[对象1..N]` | — |
| 通用 | `funnel` | 投料→成型→检验→入库阶段转化 | 阶段名 | — | `[数量]` | — |
| **制造一档(5)** | `pareto` (`80_20`) | 停机原因、不良缺陷 80/20 抓重点 | 原因/缺陷 | — | `[频次/耗时/损失]` | — |
| 制造一档 | `waterfall` (`oee_waterfall`) | OEE 理论→损失→有效产出、成本桥 | 阶段名 | — | `[正负增量]` | — |
| 制造一档 | `spc_control` (`spc` / `xbar`) | 关键尺寸/CPK 过程受控与 Nelson 规则2（连续7点同侧偏移） | 批次/序号 | — | `[样本观测值]` | `target`, `ucl`, `lcl`（控制限） |
| 制造一档 | `heatmap` (`matrix`) | 机台×班次异常频次/良率热力矩阵 | 列维度(或行) | 行维度(长表模式) | `[指标]`(长表) 或 `[多列]`(宽表) | — |
| 制造一档 | `gauge` (`bullet` / `dial`) | 单指标达成仪表盘 / 多产线目标子弹对比 | 指标/产线 | — | `[实际值, 可选行目标]` | `target`, `min`, `max`, `unit` |
| **精益一档(5)** | `yamazumi` (`line_balance` / `takt`) | 装配线工位平衡（LOB% 与瓶颈工位） | 工位名 | — | `[作业要素1..N]` | `target`(Takt), `unit` |
| 精益一档 | `histogram` (`hist` / `cpk`) | 周期/公差正态分布与 Cp/Cpk 能力 | 样本ID(或分箱标签) | — | `[观测值]`(或`[频数]`) | `lsl`, `usl`, `target`（规格限） |
| 精益一档 | `dumbbell` (`before_after` / `kaizen`) | SMED 换模改善前 vs 改善后幅度对比 | 产线/项目 | — | `[改善前, 改善后]` | `target`(单系列兜底), `unit` |
| 精益一档 | `boxplot` (`whisker`) | 各机台/班组节拍波动与离群点 | 分组名 | — | `[明细值]` 或 `[min,q1,median,q3,max]` | `unit` |
| 精益一档 | `quadrant` (`2x2`) | 改善优先级/库存周转-金额四象限诊断 | 数值X | 对象名 | `[数值Y]` | `xTarget`, `yTarget` |
| **二档扩展(6)** | `gantt` (`schedule` / `aps`) | 工单排程计划、设备状态时间轴 | 工单/机台 | 产线/状态 | `[start, end 或 duration]` | `target`(参考时刻), `unit` |
| 二档扩展 | `treemap` (`hierarchy`) | WIP 库存、停机成本、不良金额层级面积占比 | 叶节点名 | 父级分组 | `[面积值]` | `unit` |
| 二档扩展 | `tornado` (`sensitivity`) | 多因子敏感性区间 / 正反双向偏差排序 | 影响因子 | — | `[低位/负, 高位/正]`(或单偏差) | `target`(基准线), `unit` |
| 二档扩展 | `vsm` (`value_stream`) | 工序增值(VA)/非增值(NVA)/WIP 价值流 | 工序(按流程顺序) | 负责人/部门 | `[va, nva, 可选wip]` | `unit` |
| 二档扩展 | `andon` (`status_grid`) | 车间产线/机台安灯实时健康墙 | 机台/工位 | 状态文本(如运行/停机) | `[主指标, 可选副指标]` | `target`, `unit` |
| 二档扩展 | `sankey` (`material_flow`) | 投料→良品/返工/报废、能源分配流向 | 源节点(`source`) | 目标节点(`target`) | `[流量]` | `unit` |

---

## 2. 二档扩展图型的数据契约与示例

> 提示：在 SQL 查询后调用 `emit_report_ui` 或在 Markdown 中输出 ```` ```chart ```` 代码块时，所有字段保持**平铺 JSON 行数组**（`data` 或 `dataJson`），不要嵌套多层子树。

### 2.1 排程 / 设备状态甘特图 (`gantt`)
- **支持的 `series` 格式**：
  1. **数值偏移**：`series: [{ dataKey: "start", name: "开始(分)" }, { dataKey: "end", name: "结束(分)" }]`
  2. **时刻/日期起止字符串**：`start: "08:00", end: "10:30"` 或 `"2026-12-13 08:00"`
  3. **起点 + 时长**：`series[1].dataKey` 或 `name` 含 `duration / 耗时 / 时长 / 分钟 / 小时` 时自动视为持续时长。
- **语义着色**：`labelKey` 包含 `停机/故障/异常` 自动染红，`换型/调试/预警` 染琥珀，`运行/正常/完成` 染绿；其他文本按分组自动配蓝/青等区分色。

```json
{
  "chartType": "gantt",
  "title": "注塑车间今日工单排程与换型甘特图",
  "xKey": "order_no",
  "labelKey": "status",
  "series": [
    { "dataKey": "start_time", "name": "计划开工" },
    { "dataKey": "end_time", "name": "计划完工" }
  ],
  "data": [
    { "order_no": "WO-101 壳体A", "status": "正常运行", "start_time": "08:00", "end_time": "11:30" },
    { "order_no": "WO-102 换模", "status": "换型调试", "start_time": "11:30", "end_time": "12:15" },
    { "order_no": "WO-103 支架B", "status": "设备停机", "start_time": "12:15", "end_time": "14:00" }
  ]
}
```

### 2.2 层级矩形树图 (`treemap`)
- 当**分类超过 7 项**或具备**父级维度（车间→机台、大类→子缺陷）**时，优先替代 `pie`。
- 传入 `labelKey` 且存在多个分组时，自动聚合成两级矩形树。

```json
{
  "chartType": "treemap",
  "title": "在制品 WIP 资金占用分布",
  "xKey": "part_name",
  "labelKey": "workshop",
  "series": [{ "dataKey": "wip_amount", "name": "库存金额" }],
  "thresholds": { "unit": "万元" },
  "data": [
    { "workshop": "冲压车间", "part_name": "门板内板", "wip_amount": 48.5 },
    { "workshop": "冲压车间", "part_name": "侧围外板", "wip_amount": 32.0 },
    { "workshop": "机加车间", "part_name": "主轴箱体", "wip_amount": 64.2 }
  ]
}
```

### 2.3 敏感性 / 正反偏差龙卷风图 (`tornado`)
- 自动按**总波动幅度 `swing` 从上到下降序排列**，形成标准漏斗轮廓。
- `series` 传 `[低位, 高位]` 围绕 `thresholds.target`（未传时若有正负值则以 `0` 为轴，全正则自动取均值）左右展开；若只传 1 个带正负号偏差系列，则负值向左、正值向右。

### 2.4 精益价值流图 (`vsm`)
- **顺序要求**：`data` 行顺序即工序流向顺序（SQL 请按工序号 `ORDER BY step_seq`）。
- `series` 按 `[VA(增值时间), NVA(等待/搬运/换型时间), 可选 WIP(工序后在制品数)]` 顺序传入。
- 自动计算并展示：**总前置时间 LT**、**总增值 VA**、**总非增值 NVA**、**流程周期效率 `PCE = VA / LT`** 以及**最长等待瓶颈工序**。

### 2.5 产线 / 机台安灯状态墙 (`andon`)
- `labelKey` 传入状态文本（如 `运行` / `换型预警` / `故障停机` / `计划待机`）时自动映射绿 / 黄 / 红 / 灰卡片；若无文本列，传 `thresholds.target` 后按 `>= target`、`>= 85% target`、`< 85% target` 自动分级。

### 2.6 物料 / 良率 / 能耗流向桑基图 (`sankey`)
- 直接用标准三列边表即可：`xKey = 源节点`，`labelKey = 目标节点`，`series[0] = 流量值`。
- 含 `废品 / 报废 / 损耗 / 返工` 的目标节点自动标红提醒；自动拓扑分层并支持悬停查看占总投入百分比。

```json
{
  "chartType": "sankey",
  "title": "电芯模组产线物料与良率流向",
  "xKey": "source",
  "labelKey": "target",
  "series": [{ "dataKey": "qty", "name": "数量" }],
  "thresholds": { "unit": "件" },
  "data": [
    { "source": "来料投入", "target": "焊接良品", "qty": 950 },
    { "source": "来料投入", "target": "焊接报废", "qty": 50 },
    { "source": "焊接良品", "target": "终检入库", "qty": 920 },
    { "source": "焊接良品", "target": "返工返修", "qty": 30 }
  ]
}
```

---

## 3. 五类制造运营分析预设（Manufacturing Presets）

复用既有渲染器与底层引擎，支持通过 `preset` 字段或直接将预设名写入 `chartType` 触发；若传入未知 `preset`，渲染器会在图表顶部显示显式警告横幅并按底层 `chartType` 降级绘制。

| 预设 `preset` | 底层图型 | 核心语义与算子规则 | 缺数与异常边界行为 |
| :--- | :--- | :--- | :--- |
| `energy_flow` | `sankey` | 展示总输入、已分配与**未平衡量**（`总输入 - 已分配`）及其占总输入百分比；可按 `meta.totalInput` 指定口径基准 | 未提供证据/显式损耗时**绝不把差额标为“损耗”**，统一记作「未平衡量」；存在混合单位、缺表计(`missing_meter`)或估算(`estimated`)时顶部告警 |
| `production_attainment` | `combo` | 按时桶对比计划与实际、偏差与达成率%；输出累计计划线与累计实际线 | 累计实际在 `latestObservedBucket` / `meta.asOf` **自动截断不向未来补 0**；区分 `null`（未采集）与确认 `0`；`plan = 0` 时达成率标为「不可用」；跨班次/计划修订触发口径提示 |
| `resource_load` | `stacked_bar` | 多设备/车间负荷堆叠柱 + **同 Y 轴同单位**可用产能参考线；计算利用率%与超载量 | 缺失 `capacity` 时保留负荷柱并**隐藏/禁用利用率%计算**；区分 `capacity = 0` 与计划停机时段 |
| `state_timeline` | `gantt` | 按设备/工位**单轨展示**多段连续状态与各状态运行时长占比 | 严格按 `[windowStart, windowEnd]` 裁剪，未闭合区间按 `meta.asOf` 封口；空白时间段显式插入灰色「未知」段；确定性重叠优先级：故障停机 > 计划停机 > 换型 > 运行 |
| `correlation_matrix` | `heatmap` | 从原始多变量观测行实时计算两两 **Pearson 相关系数 `r ∈ [-1, +1]`** 与有效配对样本数 `n`；**固定 `[-1, 0, +1]` 蓝/白/红对称色阶** | 零方差(`σ = 0`)或有效样本 `n < 3` 时单元格显式标「不可用」；默认附上「相关性不等于因果关系」提示 |

### 3.1 五类预设最小可运行示例

#### (1) `energy_flow` 能源流向分析
```json
{
  "preset": "energy_flow",
  "title": "总装车间今日电力能源流向",
  "xKey": "source",
  "labelKey": "target",
  "series": [{ "dataKey": "kwh", "name": "电量" }],
  "meta": { "energyType": "电力", "energyBasis": "kWh", "totalInput": 100, "asOf": "2026-12-14 14:00" },
  "data": [
    { "source": "总进线电表", "target": "冲压分表", "kwh": 50 },
    { "source": "总进线电表", "target": "焊装分表", "kwh": 30 }
  ]
}
```

#### (2) `production_attainment` 生产计划与实际达成
```json
{
  "preset": "production_attainment",
  "title": "L1 产线周计划与累计达成",
  "xKey": "bucket",
  "series": [
    { "dataKey": "plan", "name": "计划产量" },
    { "dataKey": "actual", "name": "实际产量" }
  ],
  "meta": { "timezone": "Asia/Shanghai", "asOf": "2026-12-14 12:00", "unit": "件" },
  "data": [
    { "bucket": "周一", "plan": 100, "actual": 80 },
    { "bucket": "周二", "plan": 100, "actual": 105 },
    { "bucket": "周三", "plan": 100, "actual": null }
  ]
}
```

#### (3) `resource_load` 资源/设备负荷与同轴产能
```json
{
  "preset": "resource_load",
  "title": "机加区设备工时负荷与可用产能",
  "xKey": "machine",
  "series": [
    { "dataKey": "run_hours", "name": "加工负荷" },
    { "dataKey": "setup_hours", "name": "换型占用" },
    { "dataKey": "capacity", "name": "可用产能" }
  ],
  "meta": { "capacityKey": "capacity", "unit": "h" },
  "data": [
    { "machine": "CNC-01", "run_hours": 5.5, "setup_hours": 1.5, "capacity": 6 },
    { "machine": "CNC-02", "run_hours": 4.0, "setup_hours": 1.0, "capacity": null }
  ]
}
```

#### (4) `state_timeline` 单设备单轨状态时间轴
```json
{
  "preset": "state_timeline",
  "title": "注塑机早班状态时间轴",
  "xKey": "equipment",
  "labelKey": "state",
  "series": [
    { "dataKey": "start", "name": "开始" },
    { "dataKey": "end", "name": "结束" }
  ],
  "meta": { "windowStart": "08:00", "windowEnd": "12:00", "asOf": "11:30" },
  "data": [
    { "equipment": "IMM-01", "state": "运行", "start": "08:00", "end": "09:30" },
    { "equipment": "IMM-01", "state": "故障停机", "start": "10:00", "end": "11:00" }
  ]
}
```

#### (5) `correlation_matrix` 多变量相关性矩阵
```json
{
  "preset": "correlation_matrix",
  "title": "工艺参数 Pearson 相关性矩阵",
  "series": [
    { "dataKey": "temp", "name": "模温" },
    { "dataKey": "pressure", "name": "保压" },
    { "dataKey": "defect_rate", "name": "不良率" }
  ],
  "meta": { "correlationMethod": "pearson", "missingStrategy": "pairwise" },
  "data": [
    { "temp": 180, "pressure": 60, "defect_rate": 1.2 },
    { "temp": 185, "pressure": 65, "defect_rate": 1.8 },
    { "temp": 190, "pressure": 70, "defect_rate": 2.4 },
    { "temp": 195, "pressure": 75, "defect_rate": 3.0 }
  ]
}
```

### 3.2 D8 分析场景与现场能力依赖（对照 `docs/MOM_MCP_GAP.md`）

上述 5 类预设在前端与 G-UI 沙箱的统计口径已全部就绪，但真实生产落地受站点接入的数据域范围约束（当前基线进度与已知缺口参见 [`docs/MOM_MCP_GAP.md`](MOM_MCP_GAP.md)）：
- **`production_attainment`**：需 MES/MOM 暴露工单计划量、实际完工量与可信观测时间戳 `as_of`（缺计划量时仅呈现实际与差距缺口，不可用达成率）。
- **`resource_load`**：需工单工序派工负荷与设备班次日历/可用工时 `capacity`；缺失日历接口时传 `capacity: null`，仅画负荷构成。
- **`state_timeline`**：需设备状态事件流或区间日志及窗口截止时间 `as_of`；若 MOM 站点仅提供工单汇总未提供设备事件流，需用 `record_gap` 记录缺口。
- **`energy_flow`**：需分表电/气/水抄表与主进线总表，以及统一的折标煤/热量换算口径；缺失分表时通过未平衡量诚实揭示计量覆盖盲区。
- **`correlation_matrix`**：需同批/同时桶对齐的多指标明细表（如工艺参数与质量检验记录）；单批静态快照无法对齐时提示样本不足（`n < 3`）。

---

## 4. 统一统计口径、样本分析与图表展示分离规范

1. **会话报告与 G-UI 桌面统计同源**：两端的均值、样本标准差（`n - 1`）、SPC 7 点连串判异（Nelson 规则 2：严格同侧连串）、直方图 Sturges 分箱与 `Cp`/`Cpk`、以及 5 类制造预设均由 [`src/shared/a2uiStatsCore.js`](../src/shared/a2uiStatsCore.js) 唯一实现，保证同一份数据在主对话、A/B 对照卡片与 G-UI 桌面沙箱里指标零偏差。
2. **缺失值与规格限/控制限严格隔离**：
   - `null`、`""` 与非数值从样本统计中剔除并计入 `excludedCount`，**绝不静默强转为 `0`**；样本不足（`validCount < 2`）或零方差（`σ = 0`）会显式返回状态标签而不编造 `Cp/Cpk` 或控制限。
   - **直方图规格限**请使用 `thresholds.lsl` / `usl`（支持单边规格只传其中之一，仅输出 `Cpk`）；`thresholds.lcl` / `ucl` 仅供 `spc_control` 控制图使用。直方图只传了 `lcl`/`ucl` 时，按没有规格限处理：不算 `Cp` / `Cpk`，`limitSource` 为 `none`。
3. **全量分析与展示抽样解耦**：
   - 服务端 `normalizeA2UIComponents` 与前端内联 JSON 解析器先保留最高 **5000 行**有效观测样本，在全量样本上执行 `buildChartAnalysisSnapshot` 计算并冻结 `analysis` 与 `meta`（`totalCount` / `validCount` / `excludedCount` / `displayedCount` / `methodVersion`）。
   - 对 `spc_control` 超过 200 点的展示序列，使用 `downsampleSpcDataForDisplay` 进行保异常下采样（强制保留首尾点、所有 `outOfControl` 点、Nelson 7 点规则首尾点及窗口极值点），既控制渲染开销，又确保**展示抽样不稀释异常告警与权威统计结论**。
4. **`scatter` / `quadrant` 的 X 轴要求**：`xKey` 必须为数值列（前端与服务端均自动做数值解析），若要显示点名称请放在 `labelKey`。
5. **`gantt` / `state_timeline` 时间列保护**：服务端与前端解析器会自动识别 `HH:mm` 与 `YYYY-MM-DD HH:mm` 字符串并保留原值用于时间轴计算，不会被强制清零。
6. **12 列 Bento 与联动准则**：
   - `vsm`、`sankey`、`gantt`、`heatmap`（含 `energy_flow` / `state_timeline` / `correlation_matrix`）宽度需求较高，优先使用 `"layout": "full"`；
   - `pareto`、`waterfall`、`spc_control`、`yamazumi`、`histogram`、`dumbbell`、`boxplot`、`quadrant`、`treemap`、`tornado`、`andon`（含 `production_attainment` / `resource_load`）可按需使用 `"full"` 或 `"half"`（6+6）/ `"wide"+"narrow"`（7+5）；
   - `insight` 必须设为 `"layout": "full"` 跨整行；多图共享核心维度时开启 `"linked": true`。
7. **图示组件 `figure`**：同时要讲数据和机制（流程、阶段、排查步骤）时，在 `composite` 的 `childrenJson` 里放 `{"kind":"figure","figure":{…}}`，`figure` 与 ` ```diagram ` 代码块是同一份 JSON，由 `src/shared/figureLayout.ts` 排版。
   - 必须和图表、表格、指标或洞察搭配；只有图示的看板会被退回，并提示改写 ` ```diagram `。
   - 固定占整行，标注“示意图：由模型归纳，不是测量数据”，不参与联动筛选。
   - 文字超长时截断；内容无效时换成一张说明原因的提示卡，不影响其他组件。
   - 不进入工作桌面：收集组合面板时会去掉其中的图示。
8. **容错**：组件键名末尾多出的冒号或空格（如 `"title : "`）会自动去掉；图型、横轴、系列和数值都相同的图，若其中一张没有标题，只保留有标题的那张。
9. **写坏时退回**：键名里混进引号、括号、逗号等 JSON 标点，或 `childrenJson` 不是合法 JSON（直接写成数组也接受）时，或服务商直接拒绝这次调用时，整个看板不显示，也不让模型用同一个工具重试，而是请它在正文里写 ` ```composite ` 看板；没写时只附查询明细。图表自带数据或横轴对得上查询列时仍能画对，不退回。规则在 `server/boardCheck.ts`。
10. **按列写的数据**：约定仍是逐行数组；模型写成 `{labels, values}` 或 `{labels, series:[{name, values}]}`，或把内容整个包在 `chart` 字段里时，由 `src/shared/chartRows.ts` 转换，长度对不上就不猜。正文组合看板里仍画不出来的图表，换成一张提示卡。
11. **工具参数**：`emit_report_ui` 只声明常用字段。图表和表格的数据都写在 `dataJson`，省略时用最近一次查询的结果；阈值和口径写在 `optionsJson`（`{"thresholds":{…},"meta":{…}}`）；试算字段只在能查询外部系统时声明。正文代码块的写法不变。
12. **桌面沙箱的坐标与版面**（`src/shared/desktopWidgetRuntime.ts`，会话报告不受影响；必需区块的图由 `src/shared/desktopBlockRuntime.ts` 绘制，共用同一卡片外壳）：
   - 纵轴刻度取整；柱、堆叠、折线、面积图始终包含 0，柱长与数值成正比，负值从零线向下画，堆叠图正负分开累加。
   - `combo` 的柱用左轴，折线共用右轴并画出右轴刻度；右轴按折线的数据范围取整，不一定从 0 开始。
   - 单位只在标题行右侧写一次，卡片不显示图型名；横轴标签放不下时按宽度抽稀。

