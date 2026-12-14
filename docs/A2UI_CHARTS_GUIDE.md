# A2UI 制造运营与精益分析图表使用指南（Agent & 开发者参考）

> 本文档面向 **AgentPod 智能体（System Prompt / `excel-sql-analytics` / `emit_report_ui` / World 外部世界问答 / G-UI 桌面设计器）** 与前端开发工程师，完整定义全部 **26 类 A2UI 可视化图表** 的适用场景、平铺数据契约（`xKey` / `labelKey` / `series` / `thresholds`）、SQL 映射模式与常见避坑规则。主对话、A/B 对比会话与工作桌面浮动会话（`src/components/DesktopFloatingChat.tsx`）统一由 [`src/components/A2UISurfaceRenderer.tsx`](../src/components/A2UISurfaceRenderer.tsx) 与 [`src/shared/a2uiCharts.ts`](../src/shared/a2uiCharts.ts) 渲染；G-UI 沙箱画布通过 [`src/shared/desktopWidgetRuntime.ts`](../src/shared/desktopWidgetRuntime.ts) 暴露的 `window.AgentPodDesktop.renderChart` / `renderWidget` 复用同套 5 类组件与 26 类图谱契约。

---

## 1. 全量 26 类图表索引与快速选型表

| 分类 | `chartType`（支持别名） | 典型制造 / 精益场景 | `xKey` | `labelKey`（可选） | `series` | 关键 `thresholds` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 通用(10) | `horizontal_bar` (`hbar`) | 产线/人员/缺陷 Top N 横向排行 | 维度名 | — | `[指标]` | — |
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
| 制造一档 | `spc_control` (`spc` / `xbar`) | 关键尺寸/CPK 过程受控与 7 点偏移预警 | 批次/序号 | — | `[样本观测值]` | `target`, `ucl`, `lcl` |
| 制造一档 | `heatmap` (`matrix`) | 机台×班次异常频次/良率热力矩阵 | 列维度(或行) | 行维度(长表模式) | `[指标]`(长表) 或 `[多列]`(宽表) | — |
| 制造一档 | `gauge` (`bullet` / `dial`) | 单指标达成仪表盘 / 多产线目标子弹对比 | 指标/产线 | — | `[实际值, 可选行目标]` | `target`, `min`, `max`, `unit` |
| **精益一档(5)** | `yamazumi` (`line_balance` / `takt`) | 装配线工位平衡（LOB% 与瓶颈工位） | 工位名 | — | `[作业要素1..N]` | `target`(Takt), `unit` |
| 精益一档 | `histogram` (`hist` / `cpk`) | 周期/公差正态分布与 Cp/Cpk 能力 | 样本ID(或分箱标签) | — | `[观测值]`(或`[频数]`) | `lcl`, `ucl`, `target` |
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

## 3. Agent 编排与行数采样规则

1. **原始明细样本采样上限**：`spc_control`、`histogram`、`boxplot`、`quadrant` 在服务端 `normalizeA2UIComponents` 中保留最多 **200 行**样本以保证统计分箱与四分位精确；其余聚合类图表保留 30 行。
2. **`scatter` / `quadrant` 的 X 轴要求**：`xKey` 必须为数值列（前端与服务端均自动做数值解析），若要显示点名称请放在 `labelKey`。
3. **`gantt` 时间列保护**：服务端与前端解析器会自动识别 `HH:mm` 与 `YYYY-MM-DD HH:mm` 字符串并保留原值用于时间轴计算，不会被强制清零。
4. **12 列 Bento 与联动准则**：
   - `vsm`、`sankey`、`gantt`、`heatmap` 宽度需求较高，优先使用 `"layout": "full"`；
   - `pareto`、`waterfall`、`spc_control`、`yamazumi`、`histogram`、`dumbbell`、`boxplot`、`quadrant`、`treemap`、`tornado`、`andon` 可按需使用 `"full"` 或 `"half"`（6+6）/ `"wide"+"narrow"`（7+5）；
   - `insight` 必须设为 `"layout": "full"` 跨整行；多图共享核心维度时开启 `"linked": true`。
