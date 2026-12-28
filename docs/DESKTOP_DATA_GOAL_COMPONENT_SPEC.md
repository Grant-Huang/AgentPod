# 工作桌面「数据源 × 设计目标 × 可用组件」拉通契约与需求规划

> **状态：P0～P3 已落地（共享纯函数、统一字体与字号阶梯、容器断点、设计态视口切换与拖拽分栏、全局蓝图折叠条、三向对齐确认卡、无损组件种子手递、Taste 规则接入、声明式布局清单合流与 SPC/直方图/散点/柱折组合 4 类可核验图型及宿主 React 渲染器均已实现；旧 HTML 路径清理与真实模型端到端复测待后续执行）。**
> 本文承接 [声明式桌面设计草案](DESKTOP_LAYOUT_SPEC.md) 与 [设计原则](DESKTOP_ARCHITECTURE_PRINCIPLES.md)，解决**数据源、设计目标、可用组件**三者之间的断裂问题，并提供可直接落地的 TypeScript 类型草案、纯函数契约、交互规划与分期验收标准。

---

## 1. 背景与当前断点

当前代码已经具备以下基础能力：
- **能力卡片与建议配方**：`src/shared/desktopSuggestions.ts` 已通过 `produces` 契约将「业务目标 → 读取 → 必需区块 → 图表」串成预设配方，并由 `server/desktopSuggestions.ts` 用真实回包试读分类。
- **AI 补充提议**：`server/desktopProposals.ts` 能基于能力卡片提出预设外的候选分析并逐条试读。
- **规格门禁**：`src/shared/desktopSpec.ts` 的 `DesktopDesignSpec` 与 `evaluateSpecReadiness` 已确定性地拦截未就绪规格。
- **会话动态绑定**：`server/componentBinding.ts` 已支持把会话内生成的 A2UI 组件通过加密票据绑定回原始只读查询。

但三者之间仍有 **4 处结构性断点**：

| 断点 | 现状（代码核对） | 后果 |
| :--- | :--- | :--- |
| **组件目录割裂** | 主对话/A2UI 支持 26 类图与 5 类结构组件；但 `src/shared/desktopBlocks.ts` 的 `DesktopBlockChartKind` 仅支持 `timeline`、`andon`、`pareto`、`trend`、`vsm` 5 种图 | SPC、直方图、散点、箱线、甘特、热力、仪表盘等无法进入数据源→组件核验链 |
| **缺字段语义角色层** | `src/shared/desktopTypes.ts` 的 `DesktopWorldOperation` 中 `fields[]` 仅有 `name / type / unit / meaning / nullable / nullMeans / identifierKind` | 离开预设配方后，模型只能凭说明文字猜“能画什么图、配什么筛选”，不稳定 |
| **目标只有一句自由文本** | `DesktopDesignSpec.goal` 为纯字符串，无角色/决策/时间范围/子问题槽位 | 无法确定性地决定首屏组件优先级、默认宽度和交互动作 |
| **会话→设计有损 handoff** | `src/components/ComponentDraft.tsx` 点「以选中指标发起设计」时，仅把 `{ title, kind, source, unit }` 转成文本写入输入框 | 丢掉了已验证的 `worldId`、`operationId`、实参和字段路径，设计器需要从头再猜 |

此外，在布局与视觉层同时存在 4 套并行排版（沙箱 `.ap-row`、组件组装 `4/8/12`、首页 `@3xl:grid-cols-2`、A2UI `5/6/7/12`）与双端字体割裂（沙箱受 `DESKTOP_IFRAME_CSP` 限制无法加载 Google Fonts）。本规范同时把**推荐宽度与字体阶梯令牌**作为组件契约的一部分收口。

---

## 2. 需求规划

### 2.1 目标用户与核心场景（对齐 [用户分级规划](USER_TIERS.md)）

| 角色 | 核心决策习惯 | 本方案解决的痛点 |
| :--- | :--- | :--- |
| **普通制造业务用户**（班长 / 车间主任） | **5 秒扫读**：现在有无异常？卡在哪？我要点哪里去处理或追问？ | 打开看板即按“异常 → 原因/趋势 → 明细”呈现；从会话收藏的好组件能稳稳落入首页 |
| **高级制造业务用户**（质量 / 工艺 / IE） | **归因排障**：波动何时发生？Top 主因是什么？数据是否完整、同一规格版本？ | 一眼看出当前接口“能画什么、缺哪个字段才能解锁 SPC/Cpk”；一键把会话分析升格成设计稿 |
| **FDE / 桌面设计者** | **组装与核验**：口径对不对、字段齐不齐、不同屏幕宽度下会不会挤爆？ | 确认卡里直接看到「目标子问题 ↔ 数据源实测状态 ↔ 映射组件与列宽」三向账本，支持目标视口预览 |

### 2.2 功能需求清单

- **FR-1 字段语义画像**：服务端与共享纯函数根据能力卡片元信息（`type`、`unit`、`enum`、`minValue/maxValue`、`fromOperation`、`identifierKind`、`meaning`）与试读样本结构，确定性地为每个字段推导语义角色与筛选能力。
- **FR-2 组件资格矩阵**：用纯函数判定某个数据源（单操作或已确认绑定）对目录内每个组件的可用性（可用 / 需补参 / 缺字段不可用），并输出必需槽位映射、推荐 12 列宽度与不可用原因。
- **FR-3 结构化设计目标**：在保留 `DesktopDesignSpec.goal` 文本的同时，支持轻量意图槽位（角色、决策类型、范围/时间基、按优先级排列的子问题清单）。
- **FR-4 三向对齐账本**：在设计态确认卡（`src/components/DesktopDesignOfferCard.tsx`）集中展示「子问题 ↔ 数据源与实测状态 ↔ 组件与宽度 ↔ 缺口处置」，每个缺口只提供确定性操作：**补参数 / 缩减该块 / 登记数据缺口**。
- **FR-5 会话→设计无损手递**：从普通会话或桌面专属会话的组件选择器发起设计时，携带结构化种子（操作引用、字段路径、组件类型、建议标题），设计会话自动填入初始草稿并由服务端重新试读校验。
- **FR-6 布局与视觉契约绑定**：每个组件在资格矩阵中绑定统一的 12 列推荐宽度、最小像素宽与退化规则；字号阶梯与中文字体栈统一，设计预览按容器宽度响应并支持目标视口切换。
- **FR-7 全局设计步骤与蓝图收口**：在进入页面生成之前，由一个统一的**全局步骤（Blueprint Step）**按顺序收口目标、内容规划与主题分组、布局策略（预设 vs 受限微调）、显示风格、文字大小/密度与 Taste 规范快照，形成唯一可审核的 `DesktopDesignBlueprint`。
- **FR-8 复用现有 Taste 体系**：直接引用 `server/cognition.ts` 中的 `TasteRule` 与 `selectHeaderTasteRules`，把命中的规则与反模式（`antiPatterns`）写入蓝图快照并在规划、文案与确定性校验中共同生效，不另造第二套审美配置。

### 2.3 非目标与红线（守住 [设计宪章](DESIGN_CHARTER.md)）

- **不绑定具体外部系统名**（宪章第 11 条）：所有语义角色与资格判定仅依赖通用卡片字段、契约 `produces` 和通用业务词，不为特定 MOM/MES 写专用分支。
- **不以模型自述替代服务端核验**（宪章第 1、9、16 条）：前端传递的种子引用、模型推荐的组件类型和布局，在预览与固化前均须经过服务端重读与结构校验。
- **不静默补 0 或降级伪造数据**：缺字段或分母为 0 时直接标为 `blocked` 或 `unavailable` 并写明原因，不生成占位假图。
- **不在第一期引入写操作组件**：写操作仍遵循只读原则，跳转仅限跨桌面 `navigate`。
- **不开放模型自由写 HTML 的无边界布局**：布局策略提前收敛在“预设骨架 + 12 列受限微调”内，不把完全自由画布或自由写 CSS/HTML 作为生产路径。
- **不新增并行渲染引擎**：本契约直接对接 [声明式桌面设计草案](DESKTOP_LAYOUT_SPEC.md)，目标收敛到单一宿主 React 渲染器。

### 2.4 全局设计步骤与布局策略决策（前置定调）

#### 为什么需要一个“全局步骤”
如果目标、数据规划、显示风格、内容主题、字号、Taste 分散在各轮对话或模型提示词里各自发挥，同一批数据可能在不同轮次产出截然不同的排版、字号和配色，用户很难预期最终效果。因此，在设计会话与声明式生成之间设立**单一的全局编排步骤**（产出 `DesktopDesignBlueprint`），固定 7 个有序环节：

| 顺序 | 环节 | 关键输入 / 决策 | 谁主导 | 门禁检查 |
| :---: | :--- | :--- | :--- | :--- |
| **1** | **目标与场景** | 角色（班长/计划/QE/主任）、决策类型、时间与对象范围、子问题优先级 | 用户 + 设计 Agent 提议 | `goal.summary` 与至少 1 个子问题明确 |
| **2** | **内容规划与组件关联** | 试读数据源、字段角色画像、组件资格判定、按**内容主题**分组（如“当班风险”“设备状态”“损失归因”“工单明细”） | 确定性纯函数 + 服务端试读 | 必需子问题均有 `ready` 或已确认 `partial` 对齐行 |
| **3** | **布局策略选择** | 在 **`preset`（预设骨架）** / **`guided_flex`（骨架 + 受限微调）** / **`custom_grid`（高级 12 列自排）** 中前置选定（见下表） | 全局步骤默认 + 用户可切 | 列宽合法、无重叠、不破最小宽度 |
| **4** | **显示风格与内容主题** | 显示风格 preset（浅色工作台/紧凑运营/远距大屏/简洁汇报）、强调色系（红色仍只留给异常）、主题区块顺序 | 全局步骤默认值（用户可改） | 语义色未被装饰性覆盖 |
| **5** | **文字大小与密度** | `compact` / `standard` / `large` 字号档位 + `comfortable` / `dense` 密度档位，映射统一 6 档字号阶梯 | 随目标角色自动推荐，用户可覆盖 | 最小字号不低于可读下限（11px/大屏 13px） |
| **6** | **Taste 规范快照** | 从 `server/cognition.ts` 读取已启用的 `TasteRule`（`charts` / `html_ui` / `writing`，后续可扩展 `desktop` 维度）及 `antiPatterns` | 宿主自动注入（用户可预览/勾选本次禁用项） | 无相互冲突的规则；反模式进入检查清单 |
| **7** | **蓝图总览与生成** | 汇总上述 1～6 形成 `DesktopDesignBlueprint`，一次性校验并生成声明式布局清单 + 预览 | 服务端确定性核验 | 所有阻塞项清零才可预览/固化 |

> **心智体验**：普通/高级用户无需手动填 7 张表单——系统会先按「角色 + 决策类型」给出一套**完整且合理的默认蓝图**（一句话就能看出：用什么骨架、分哪几个主题、什么字号、生效了哪几条 Taste 规则）；想改哪个环节再点开微调，避免“设计门槛过高”。

#### 提前定调：布局是预设还是自由发挥？

| 方案 | 做法 | 优点 | 风险 | 结论 |
| :--- | :--- | :--- | :--- | :--- |
| **A. 纯预设模板**（`preset`） | 由决策类型直接锁定固定骨架（如 `operations_triage`: KPI → 8+4 → 明细表） | 最稳、5 秒扫读一致性强、零折行错位 | 面对非标准需求或个人偏好时偏僵硬 | **作为默认值** |
| **B. 预设骨架 + 受限微调**（`guided_flex`） | 先套用预设骨架保底，再允许在 12 列网格与安全边界内调整同层顺序、在合法档位（`3/4/6/8/12`）内缩放、固定卡片、增删非必需项 | 兼顾一致性与个性化，所有结果均可确定性验证、可 diff、可回退 | 需要定义清楚哪些调整允许、哪些禁止 | **⭐ 主推默认开放模式** |
| **C. 高级 12 列自排**（`custom_grid`） | 仅面向高级用户/FDE，在 12 列安全栅格内自由增删行与排布组件（仍受组件 `minWidthPx` 与 `verifiableInHost` 约束） | 满足复杂定制驾驶舱 | 易出现视觉失衡，需靠视口预览兜底 | **进阶可选（仍受栅格护栏约束）** |
| **D. 模型完全自由发挥**（自由 HTML/CSS/绝对坐标） | 允许模型或用户任意写页面代码与自由位置 | 表面表达力最高 | 已在历史议题中反复出现脚本报错、挤压错位、字体失控、漏标时间口径，且与 [声明式桌面设计草案](DESKTOP_LAYOUT_SPEC.md) 冲突 | **明确不采用** |

**预设骨架目录（首批 5 套，均由 `GoalDecisionKind` 自动推荐）**：
1. `operations_triage`（当班异常优先）：1 行 3–4 个核心 KPI → `w8` 状态时间轴/趋势 + `w4` 帕累托主因 → `w12` 异常工单明细
2. `kpi_command`（管理总览/达成追踪）：1 行突出主 KPI 组 → `w6 + w6` 对比双图（达成 vs 波动）→ `w12` 结论卡 + 摘要表
3. `loss_attribution`（损失与不良归因）：KPI 汇总 → `w4` 帕累托 + `w8` 趋势/分解 → `w12` 分类明细（带表内微条）
4. `process_diagnosis`（流程/瓶颈/SPC 诊断）：关键节拍/能力 KPI → `w12` VSM 或 `w8` SPC/控制图 + `w4` 分布/直方图 → `w12` 工序明细
5. `evidence_workbench`（明细核查台）：顶部筛选控件 → 简版计数 KPI → `w12` 高密度明细表（支持行点击下钻）

---

## 3. 类型草案（前后端共享，兼容 Node 22 strip-types）

> 约定：拟放在 `src/shared/` 的新模块（如 desktopEligibility.ts，尚未创建）**不得引用 `process.env` 或 Node 内置模块**；所有仅类型导入须加 `type` 修饰符；不使用 `constructor` 参数属性或 `namespace`。

### 3.1 数据源层：字段语义角色与筛选控件

```ts
import type { DesktopBlockChartKind, DesktopBlockDerived, DesktopBlockType } from './desktopBlocks.ts';
import type { DesktopWorldOperation } from './desktopTypes.ts';

/** 字段的通用语义角色（与具体外部系统解耦） */
export type FieldRole =
  | 'entity_id'     // 对象标识（设备、工单、批次、工位等），可作分组或下钻键
  | 'timestamp'     // 单点时刻（RFC 3339 或带时间基的数值时钟）
  | 'interval_start'// 时段起点
  | 'interval_end'  // 时段终点（允许 null 表示持续中）
  | 'status_enum'   // 有限状态码（优先来自 enum，否则低基数文本）
  | 'category'      // 分类维度（原因、工序、班次、缺陷现象等）
  | 'measure'       // 可比较的数值度量（带可选 unit）
  | 'ratio'         // 比例/百分比（原值或百分数口径须由 unit 确认）
  | 'spec_limit'    // 规格或控制界限（目标值、LSL/USL、UCL/LCL）
  | 'sequence'      // 有序流程/节点序号（VSM、漏斗等）
  | 'nested_array'  // 可通过 expand 展开的子明细数组
  | 'text_label';   // 一般说明文字

/** 单字段画像：保留来源卡片原始声明 + 确定性推导角色 */
export interface FieldProfile {
  /** 相对回包根或明细行的路径，沿用卡片 fields[].name 写法 */
  path: string;
  /** 所属数组容器路径（若在明细数组内） */
  containerPath?: string;
  rawType: string;
  unit?: string;
  meaning: string;
  nullable?: boolean;
  nullMeans?: string;
  identifierKind?: string;
  /** 推导出的候选角色，按置信度从高到低排列；空数组表示未能安全归类 */
  roles: FieldRole[];
  /** 角色判定依据：明确区分“卡片显式声明”与“命名/样本启发式（待人确认）” */
  evidence: 'card_declared' | 'trial_verified' | 'heuristic';
  /** 是否可用作跨桌面跳转参数 */
  navigable?: boolean;
  /** 是否适合作为时间轴/安灯的“最新记录排序键” */
  orderable?: boolean;
  /** 仅当卡片明确声明枚举值时存在 */
  enumValues?: Array<string | number | boolean>;
  /** 试读核对的非空状态（无试读时为 undefined，不猜测） */
  sampleStatus?: 'present' | 'all_null' | 'missing' | 'untested';
}

/** 从操作参数推导出的确定性筛选控件 */
export interface DerivedControlSlot {
  paramName: string;
  label: string;
  inputKind: 'select' | 'number' | 'text' | 'boolean' | 'instant' | 'upstream_ref';
  required: boolean;
  options?: Array<string | number | boolean>;
  minValue?: number;
  maxValue?: number;
  maxLength?: number;
  /** 参数值来自哪个前置操作及字段（对齐卡片 fromOperation/fromField） */
  upstream?: { operationId: string; field: string };
}

/** 一个已启用只读操作的统一数据画像 */
export interface DataSourceProfile {
  worldId: string;
  operationId: string;
  label: string;
  produces?: string;
  kind: Extract<DesktopWorldOperation['kind'], 'query' | 'observe'>;
  mode?: 'get' | 'list';
  /** 顶层回包根路径（query 通常为 data.xxx，observe 为 objects） */
  listPaths: string[];
  scalarFields: FieldProfile[];
  /** 按明细数组路径分组的字段画像 */
  listFields: Record<string, FieldProfile[]>;
  controls: DerivedControlSlot[];
  /** 是否已通过真实试读（未试读时不能用于固化） */
  trialVerified: boolean;
  /** 是否存在未读全/分页限制（影响安灯最新态、VSM、合计口径） */
  partialCoverage?: boolean;
}
```

### 3.2 组件层：统一目录、宽度契约与资格判定

```ts
/** 12 列网格的统一标准宽度（替代现行 5/7 与 4/8 并存） */
export type GridSpan = 3 | 4 | 6 | 8 | 12;

/** 面向数据源映射的统一组件类型 */
export type MappedComponentKind =
  | 'kpi_stat'      // 单个 KPI 指标卡（ap-stat，同行最多 4 个）
  | 'metric_grid'   // 指标卡组（可附 sparkline 与目标差值）
  | 'table'         // 明细表（支持表内微条、码表翻译与行点击跳转）
  | 'insight'       // 结论卡（建议只允许占位符代入真实值，不手写数字）
  | 'scenario'      // 班次产能试算卡（仅 shift_capacity_snapshot@2）
  | DesktopBlockChartKind // 现有可核验 5 图：timeline / andon / pareto / trend / vsm
  | 'bar'           // 扩展候选项（实施时随核验内核一并纳入）
  | 'combo'
  | 'spc_control'
  | 'histogram'
  | 'scatter'
  | 'gauge';

/** 统一的组件尺寸与退化规范（设计预览与运行态共用） */
export interface ComponentLayoutSpec {
  defaultSpan: GridSpan;
  minWidthPx: number;
  comfortableWidthPx: [number, number];
  defaultHeightPx: number;
  /** 窄容器（<900px / <720px）的退化策略 */
  narrowBehavior: 'full_width' | 'pair_half' | 'horizontal_scroll' | 'two_col_grid';
}

/** 某个组件的一个必需或可选字段槽位 */
export interface ComponentSlotRule {
  slot:
    | 'label'
    | 'value'
    | 'series'
    | 'state'
    | 'start'
    | 'end'
    | 'order'
    | 'process'
    | 'wait'
    | 'move'
    | 'wip'
    | 'count'
    | 'takt'
    | 'limit'
    | 'columns'
    | 'detail';
  label: string;
  required: boolean;
  acceptRoles: FieldRole[];
  multiple?: boolean;
}

/** 组件资格判定结果：明确区分“立即可用 / 补条件解锁 / 不可用” */
export type EligibilityStatus = 'eligible' | 'needs_input' | 'ineligible';

export interface ComponentEligibility {
  kind: MappedComponentKind;
  title: string;
  status: EligibilityStatus;
  layout: ComponentLayoutSpec;
  /** 自动匹配的槽位绑定（确定性结果，不依赖模型猜） */
  matchedSlots: Record<string, string[]>;
  /** 缺哪项必填槽位或前置条件 */
  missingSlots: Array<{ slot: string; label: string; acceptRoles: FieldRole[] }>;
  /** 需要用户补充的查询参数或人工确认（如规格版本、异常状态值） */
  requiredInputs: DerivedControlSlot[];
  /** 明确的不适用原因（面向用户与设计 Agent 的固定短语） */
  reasons: string[];
  /** 是否已纳入当前宿主确定性核验内核（desktopBlockCore.js） */
  verifiableInHost: boolean;
  /** 若为可派生统计指标，给出合法的聚合候选 */
  suggestedDerived?: DesktopBlockDerived[];
}
```

### 3.3 设计目标层：半结构化意图（兼容现有 `DesktopDesignSpec.goal`）

```ts
export type GoalAudience =
  | 'shift_lead'    // 班长/现场（5 秒扫异常，重状态与当前工单）
  | 'planner'       // 计划员（交期、排产积压与延误）
  | 'quality_eng'   // 质量工程师（缺陷帕累托、SPC、Cpk、MSA）
  | 'process_eng'   // 工艺/IE 工程师（VSM、节拍、瓶颈、返工）
  | 'plant_mgr'     // 车间主任/管理层（核心 KPI + 趋势 + 异常汇总）
  | 'general';

export type GoalDecisionKind =
  | 'exception_triage'  // 异常发现与优先处置
  | 'schedule_tracking' // 交期与达成追踪
  | 'loss_attribution'  // 停机/不良/损失归因
  | 'process_stability' // 过程受控与能力评估
  | 'flow_diagnosis'    // 流程瓶颈与在制诊断
  | 'capacity_whatif'   // 班次产能/排产试算
  | 'custom';

/** 按决策动线分层（决定首页自上而下的排序与权重） */
export type DecisionStage =
  | 'summary'  // 第 1 层：核心 KPI / 当前是否正常
  | 'signal'   // 第 2 层：异常状态 / 主趋势
  | 'cause'    // 第 2 层右：原因排行 / 帕累托
  | 'detail'   // 第 3 层：证据明细 / 可筛选表格
  | 'action';  // 第 4 层：跨桌面跳转或问问这个

export interface GoalQuestionItem {
  id: string;
  /** 用户角度的短问题，例如“停机损失主要集中在哪台设备？” */
  question: string;
  stage: DecisionStage;
  /** 优先顺序（越小越靠前） */
  priority: number;
  required: boolean;
  /** 关联到哪几个对齐项（AlignmentRow.id） */
  alignmentIds: string[];
}

export interface DesktopGoalIntent {
  /** 兼容现有字段的人类可读一句话目标 */
  summary: string;
  audience: GoalAudience;
  decision: GoalDecisionKind;
  /** 关注范围：如“当前班次 / 近 7 天 / 指定工作中心”，不硬编码日期 */
  scopeHint: string;
  /** 期望的联动动作（目标桌面 intent 名或“只看/可追问”） */
  targetIntents: string[];
  questions: GoalQuestionItem[];
}
```

### 3.4 三向对齐账本与缺口处置

```ts
export type AlignmentStatus =
  | 'ready'       // 目标清晰 + 数据已试读通过 + 组件核验支持
  | 'needs_input' // 数据源存在，但需用户填参数或确认异常状态/规格版本
  | 'partial'     // 能展示，但存在覆盖限制（如分页未读全、缺少目标值）
  | 'blocked';    // 缺数据、路径错误、类型不符或无可核验组件

/** 用户对非 ready 项的确定性处置动作（不经自由文本猜测） */
export type AlignmentResolution =
  | { action: 'provide_input'; paramNames: string[] }
  | { action: 'confirm_alert_states'; field: string }
  | { action: 'accept_partial'; note: string }
  | { action: 'remove_item' }
  | { action: 'log_gap'; reason: string };

/** 一条完整的“目标问题 ↔ 数据源字段 ↔ 映射组件”三元组 */
export interface AlignmentRow {
  id: string;
  questionId: string;
  question: string;
  stage: DecisionStage;
  status: AlignmentStatus;
  /** 数据源与实测状态 */
  source?: {
    worldId: string;
    operationId: string;
    path: string;
    blockType: DesktopBlockType;
    trialState: 'ok' | 'empty' | 'missing_path' | 'type_error' | 'all_null' | 'zero_denominator' | 'untested';
    partialCoverage?: boolean;
  };
  /** 映射后的组件与推荐排版 */
  component?: {
    kind: MappedComponentKind;
    title: string;
    span: GridSpan;
    slots: Record<string, string | string[]>;
    /** 标记字段关联关系，如表格行点击跳转到目标意图 */
    navigateOnRowClick?: { intent: string; paramFieldMap: Record<string, string> };
    /** 关联的区块 ID（与 DesktopRequiredBlock.id 对齐） */
    blockId?: string;
  };
  /** 面向用户的状态说明与固定短语原因 */
  notes: string[];
  /** 允许用户点击的处置选项 */
  resolutions: AlignmentResolution[];
}

/** 挂入设计会话规格的对齐视图（可由服务端确定性重算） */
export interface DesktopAlignmentLedger {
  goal: DesktopGoalIntent;
  rows: AlignmentRow[];
  /** 按 12 列自动排好的分行骨架 */
  suggestedRows: Array<{ cells: Array<{ alignmentId: string; span: GridSpan }> }>;
  /** 汇总门禁：只有所有 required 且未被移除的行均为 ready/partial(已确认) 才允许生成 */
  canGenerate: boolean;
  blockingReasons: string[];
}
```

### 3.5 会话组件 → 设计会话无损手递

```ts
/** 从会话「成果 · 组件」发起设计时传递的结构化种子（仅作起点，服务端必须重验） */
export interface VerifiedComponentSeed {
  sourceSessionId: string;
  sourceMessageId: string;
  suggestedTitle: string;
  componentKind: 'metric_grid' | 'chart' | 'table' | 'insight' | 'scenario';
  /** 若该组件已有动态只读绑定，带出操作引用；快照组件留空 */
  sourceRef?: {
    worldId: string;
    operationId: string;
    arguments?: Record<string, string | number | boolean | string[]>;
    fields: string[];
    unit?: string;
  };
  /** 若无动态绑定，仅保留口径元信息，禁止带入历史数值 */
  metadataOnly?: {
    sourceLabel?: string;
    unit?: string;
    windowLabel?: string;
    grainLabel?: string;
  };
}
```

### 3.6 统一排版与字体令牌约定

与组件推荐宽度配合，全站（主站 React、首页、声明式桌面、示意图）统一收敛到一套令牌：

- **统一字体栈**：优先使用中文无衬线系统栈 `"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Noto Sans CJK SC", "Segoe UI", sans-serif`（数字统一 `tabular-nums` + 右对齐）；消除目前 `index.css` 缺中文回退、`src/shared/diagramLayout.ts` 独立字体栈及沙箱 CSP 拦截 Web 字体的割裂。
- **统一 6 档字号阶梯**（默认 `standard`）：`11px`（元信息/脚注）/ `12px`（图表轴/图例/紧凑表格）/ `13px`（正文/常规表格/洞察）/ `14px`（卡片标题）/ `18px`（页面主标题）/ `24px`（核心 KPI 主值，焦点卡可用 `28px`）。
- **统一间距与断点**：卡片间距统一 `12px`；内边距 `12px 14px`；断点一律基于**画布容器宽度**（`ResizeObserver` / `@container`）：`≥1100px` 12 列、`720–1099px` 8 列或双列、`<720px` 单列；大屏建议内容区 `max-width: 1680px` 居中。

### 3.7 全局设计蓝图与风格 / 主题 / 字号 / Taste 类型草案

> 复用 `src/shared/types.ts` 中已有的 `TasteDimension`（当前为 `'writing' | 'charts' | 'html_ui' | 'slides'`，规划后续可扩展 `'desktop'`）与 `TasteRule`，避免重复建设。

```ts
import type { TasteDimension, TasteRule } from './types.ts';

/** 布局自由度模式：前置选定，明确不含模型自由 HTML */
export type LayoutStrategyMode =
  | 'preset'      // 严格按推荐骨架排布（最稳，零配置默认）
  | 'guided_flex' // 以骨架为基础，允许同层调序、合法档位缩放与固定（主推）
  | 'custom_grid';// 高级用户/FDE 在 12 列安全边界内自行排布

/** 首批 5 套精选预设骨架 ID */
export type LayoutPresetId =
  | 'operations_triage'
  | 'kpi_command'
  | 'loss_attribution'
  | 'process_diagnosis'
  | 'evidence_workbench';

/** 显示风格预设（严格守住“红色仅用于异常”的语义色铁律） */
export type DisplayStylePreset =
  | 'clean_workbench' // 编辑级高对比浅色工作台（办公/默认）
  | 'compact_ops'     // 紧凑运营屏（高信息密度、去多余留白）
  | 'wallboard_large' // 车间远距大屏（高对比、大字号、低噪点）
  | 'executive_brief';// 简洁汇报（更多留白、突出结论卡与主 KPI）

/** 强调色板（仅影响非异常主系列与选中态，不改变 positive/warning/danger 语义色） */
export type AccentPaletteId = 'cobalt' | 'teal' | 'indigo' | 'slate';

/** 文字大小档位（按目标角色自动推荐，统一驱动 6 档字号阶梯） */
export type TypographyScalePreset = 'compact' | 'standard' | 'large';

/** 排版密度档位（统一驱动卡片间距、内边距与表格行高） */
export type DensityMode = 'comfortable' | 'dense';

/** 内容主题分组：把组件按业务语义归组，并声明与主题关联的组件 ID */
export interface ContentThemeGroup {
  id: string;
  /** 面向用户的短标题，如“当班风险”“设备状态”“损失归因”“工单明细” */
  title: string;
  /** 可选的一句话阅读引导（不超过 30 字，不写方法论或接口名） */
  note?: string;
  /** 对应决策层级 */
  stage: DecisionStage;
  /** 绑定到本主题下的对齐行 ID（AlignmentRow.id），有序 */
  alignmentIds: string[];
  /** 是否允许在运行态折叠（例如非核心明细区） */
  collapsible?: boolean;
}

/** 生效的 Taste 规范快照（固化时记录，避免日后全局 Taste 修改导致旧桌面突变） */
export interface TasteBlueprintSnapshot {
  /** 从 server/cognition.ts 的 selectHeaderTasteRules 选出的规则 ID */
  appliedRuleIds: string[];
  /** 按维度归档的精简规则文本，供规划与文案校验使用 */
  rules: Array<{
    id: string;
    dimension: TasteDimension | 'desktop';
    rule: string;
    antiPatterns: string[];
    source: TasteRule['source'];
    weight: number;
  }>;
  /** 用户在本次设计中显式跳过的规则 ID（必须留痕，built_in 关键安全规则不可跳过） */
  skippedRuleIds: string[];
}

/** 全局设计蓝图：统管 7 个环节的唯一审核与生成输入 */
export interface DesktopDesignBlueprint {
  version: 1;
  /** Step 1：目标与场景 */
  goal: DesktopGoalIntent;
  /** Step 2：数据源、组件资格与三向对齐账本（含主题分组） */
  alignment: DesktopAlignmentLedger;
  themes: ContentThemeGroup[];
  /** Step 3：布局策略与预设骨架（提前定调） */
  layout: {
    mode: LayoutStrategyMode;
    presetId: LayoutPresetId;
    /** 仅 guided_flex / custom_grid 可用的微调约束 */
    allowReorderWithinStage: boolean;
    allowSpanResize: boolean;
    allowedSpans: GridSpan[];
    maxWidthPx?: number;
  };
  /** Step 4：显示风格 */
  style: {
    preset: DisplayStylePreset;
    accent: AccentPaletteId;
    /** 是否在表格默认开启表内微条、KPI 默认开启 sparkline（数据支持时） */
    inlineDataBars: boolean;
    showSparklines: boolean;
  };
  /** Step 5：文字大小与密度 */
  typography: {
    scale: TypographyScalePreset;
    density: DensityMode;
    /** 强制等宽对齐数字，默认 true */
    tabularNums: true;
  };
  /** Step 6：Taste 规范与反模式护栏快照 */
  taste: TasteBlueprintSnapshot;
  /** 哪些环节采用了系统默认、哪些经用户明确修改（便于 UI 标注与审计） */
  overriddenSteps: Array<'goal' | 'content' | 'layout' | 'style' | 'typography' | 'taste'>;
}
```

---

## 4. 确定性纯函数与服务端接口契约

| 纯函数（拟置于 src/shared/） | 输入 | 输出 | 职责边界 |
| :--- | :--- | :--- | :--- |
| inferFieldProfiles(op, trialSummary?) | `DesktopWorldOperation` + 可选试读字段摘要 | `FieldProfile[]` | 只按卡片显式字段与通用规则打标，标记 `evidence` 等级 |
| buildDataSourceProfile(worldId, op, trial?) | 世界 ID、操作卡片、试读结果 | `DataSourceProfile` | 抽取顶层/列表路径、参数控件、覆盖限制 |
| evaluateComponentEligibility(profile, catalog) | `DataSourceProfile` + 组件槽位目录 | `ComponentEligibility[]` | 判定可用/待解锁/不可用，给出自动槽位与推荐 `GridSpan` |
| buildAlignmentLedger(goal, profiles, eligibilities) | 目标意图 + 数据画像 + 资格结果 | `DesktopAlignmentLedger` | 生成「问题 ↔ 数据 ↔ 组件」三元组、缺口处置选项与门禁结论 |
| recommendRowLayout(rows) | `AlignmentRow[]` | 分行骨架 | 按 `summary → signal/cause(8+4) → detail(12)` 排布，避免半行留白 |
| seedSpecFromComponents(seeds) | `VerifiedComponentSeed[]` | 初始 `DesktopDesignSpec` 草稿 | 填入候选绑定与标题，强制标记 `trialState: 'untested'` 等服务端重验 |

**与现有接口的衔接（第一期不破坏现有路由）**：
- `GET /api/desktops/worlds` 与 `GET /api/desktops/worlds/:worldId/operations/:operationId`：可附加只读派生字段 `profile` / `eligibleComponents`（由纯函数计算，不增加新持久化文件）。
- `POST /api/desktops/design-turn`：输入可选携带 `componentSeeds?: VerifiedComponentSeed[]`；返回 `readiness` 可选携带 `alignment?: DesktopAlignmentLedger`。
- `POST /api/desktops/suggestions/start`：返回的规格直接附带对齐账本，无需模型转述。
- `server/desktopProposals.ts`：向模型提供的 `proposalPrompts` 中直接附上每个操作对应的 `eligibleComponents`（只列 `eligible` / `needs_input`），显著降低模型瞎猜图型与字段的概率。

---

## 5. 交互与页面设计规划

### 5.1 设计态确认卡（`src/components/DesktopDesignOfferCard.tsx`）
从“文字段落 + 分散列表”升级为**紧凑的三向对齐表**：
- 顶部一行：角色标签 · 决策类型 · 范围说明（可点击微调）。
- 中间表格：4 列 — **要回答的问题** / **数据源与实测状态** / **组件与建议宽度** / **操作**。
- 状态清晰克制：红色仅用于 `blocked`（缺失/报错），琥珀色用于 `needs_input` 或 `partial`，绿色仅用于 `ready`；其余保持中性灰蓝。
- 缺口行内嵌操作按钮：**补参数**（展开 `DerivedControlSlot` 小表单）/ **移除此块** / **记入缺口**。
- 底部：「确认并生成」按钮仅在 `canGenerate === true` 时可用；若有 `partial` 须显式勾选知晓范围。

### 5.2 设计态预览视口控制（`src/components/DesktopDesignSessionView.tsx`）
解决目前 1280px 屏下左栏 `440px` 导致预览区仅 `572px` 的失真问题：
- 左对话栏与右预览栏之间增加**可拖拽分隔条**（允许对话栏收窄至 `340px`）。
- 预览栏顶部增加**目标视口切换**：`笔记本 1012px` / `办公屏 1172px` / `宽屏 1600px` / `自适应`，宽于当前窗口时自动等比缩放，确保设计者看到的就是运行态真实排版。

### 5.3 会话组件无损升级（`src/components/ComponentDraft.tsx`）
- 选中 1 个或多个组件点「以选中指标发起设计」时，不再拼接纯文本 JSON，而是将 `VerifiedComponentSeed[]` 传入新建设计会话。
- 设计会话首屏提示“已带入 N 个候选指标（待重新试读核验）”，用户补一句话说明目标后即可直接生成对齐账本。

### 5.4 “图文并茂”的微视觉对齐目标
- KPI 卡统一支持 **数值 + 目标基线/差值 + 迷你 Sparkline**。
- 表格统一支持 **表内微条形图**（将 React 端现有能力对齐到声明式渲染器）与 **码表中文翻译**（`values`）。
- 结论卡（`insight`）固定采用 **语义图标 + 加粗短结论 + 数据依据占位符**，控制 3 行以内。
- 流程/示意图明确区分“实测数据图（如 VSM）”与“模型归纳示意图（`FigureCard`）”。

---

## 6. 分期实施与验收标准

| 阶段 | 交付内容 | 独立验收标准（可测试） |
| :--- | :--- | :--- |
| **P0 共享语义与资格内核** | 新增字段画像、组件资格矩阵与 `DesktopDesignBlueprint` 默认推导纯函数 + 单元测试（含 5 类核验图、常见扩展图、5 套布局骨架与缺字段/分页未读全场景） | 100% 纯函数单测覆盖；`tests/doc-sync.test.ts` 与 `tsc --noEmit` 通过；不含任何具体外部系统名 |
| **P1 统一布局与字体令牌** | 收敛 `src/index.css`、`src/shared/a2uiTheme.ts`、`src/shared/diagramLayout.ts` 中文字体栈与 3 档字号比例（`compact`/`standard`/`large`）；`src/components/LayoutPreview.tsx` 改用容器宽度断点；设计态加视口切换与拖拽分隔条 | 1280 / 1440 / 1920 三档视口无错位换行；主站与预览字形/字号阶梯一致 |
| **P2 全局蓝图步骤与无损手递** | 在设计会话接入单页可折叠的全局步骤摘要（目标/主题/布局模式/风格/字号/Taste 快照）；升级 `DesktopDesignOfferCard` 三向表；升级 `ComponentDraft` 传递 `VerifiedComponentSeed[]`；`server/cognition.ts` 的 `TasteRule` 接入蓝图快照与反模式检查 | 选会话动态组件发起设计后能保留绑定与字段并重验；切换预设骨架/字号/风格即时影响预览且不越过安全边界；`canGenerate` 服务端独立复核 |
| **P3 与声明式清单合流** | 对齐 [声明式桌面设计草案](DESKTOP_LAYOUT_SPEC.md)：由 `DesktopDesignBlueprint` 直接派生声明式布局清单与 `DesktopManifest`，逐步扩充 `verifiableInHost` 至 SPC / 直方图 / 散点 / 柱折组合 | 无需模型写 HTML；单一宿主 React 组件渲染；红线测试全部通过 |

---

## 7. 风险、未决问题与验证状态

1. **启发式角色误判风险**：仅凭字段名猜角色（如把 ID 当数值度量）可能出错。**缓解**：`FieldProfile.evidence` 显式区分 `card_declared` / `trial_verified` / `heuristic`；启发式结果默认仅供推荐与确认，关键限制（如 `spec_limit`、异常状态 `alert`）必须由用户或卡片显式确认。
2. **扩充核验图型的工作量**：把 `spc_control`、`histogram`、`scatter`、`gauge`、`combo` 纳入 `src/shared/desktopBlockCore.js` 需逐个补齐统计一致性测试与边界处理（样本不足、规格改版、缺值）。建议先在 P0 只在资格矩阵里标记 `verifiableInHost: false`，待 P3 分批转正。
3. **结论卡静态数字漂移**：与 [声明式桌面设计草案](DESKTOP_LAYOUT_SPEC.md) 第 10 节一致，建议后续结论卡仅允许用占位符代入实时字段值，不允许模型写死数字。
4. **验证状态**：**P0～P3 已实现并有单元测试覆盖**（`src/shared/desktopEligibility.ts`、`src/shared/desktopBlueprint.ts`、`src/shared/desktopLayoutManifest.ts`、`src/shared/desktopBlockCore.js`、`src/shared/desktopBlocks.ts`、`src/components/DeclarativeDesktopView.tsx`、`src/shared/a2uiTheme.ts`、`src/shared/diagramLayout.ts`、`src/index.css`、`src/components/LayoutPreview.tsx`、`src/components/DesktopDesignSessionView.tsx`、`src/components/DesktopDesignPreviewPanel.tsx`、`src/components/DeclarativeDesktopView.tsx`、`src/components/DesktopBlueprintBar.tsx`、`src/components/DesktopDesignOfferCard.tsx`、`src/components/ComponentDraft.tsx`、`server/cognition.ts`、`server/desktopRoutes.ts`、`tests/desktop-blueprint.test.ts`）；旧 HTML 桌面渲染路径移除（原 S4）与真实数据源/模型端到端验收尚未执行。
