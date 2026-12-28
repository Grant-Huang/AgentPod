# 制造运营工作桌面（Operations Desktop）完整技术设计文档

| 项目 | 内容 |
|---|---|
| 对应需求规格 | `docs/OPERATIONS_DESKTOP_SPEC.md`（草案 v0.2） |
| 文档范围 | Phase 1 完整工程设计 + Phase 2 写通道/审批预留接口契约 |
| 关键模块 | `src/shared/desktopTypes.ts` · `src/components/DeclarativeDesktopView.tsx` · `src/shared/desktopSpec.ts` · `server/desktops.ts` · `server/desktopRoutes.ts` · `server/desktopDesigner.ts` · `src/components/DesktopWorkspace.tsx` · `src/components/DesktopFloatingChat.tsx` · `src/components/DesktopDesignSessionView.tsx` · `src/components/DesktopSolidifyModal.tsx` · `src/components/DesktopArchiveModal.tsx` · `src/components/DesktopRemoveModal.tsx` · `src/components/ChatHistorySidebar.tsx` |

> **演进说明**：设计原则、模式/反模式及三端 Token 权限约束见 [`docs/DESKTOP_ARCHITECTURE_PRINCIPLES.md`](DESKTOP_ARCHITECTURE_PRINCIPLES.md)。当前版本生命周期已由早期的“单桌面内部 `3 + ★` 多版本回退”简化升级为**“无状态多轮设计会话（`desktop_design`）+ 单激活运行版本 + 个人历史桌面归档库（`归档/捞回/彻底删除`）”**，以下部分章节保留早期设计背景。

---

## 1. 总体架构

制造运营工作桌面将 AgentPod 从「单线程对话窗口」扩展为「**左侧统一导航切换（会话 / 工作桌面）+ 右侧多标签确定性业务应用工作区**」的双模工作台。

```mermaid
flowchart LR
    subgraph Client["前端 React 19 (src/)"]
        SB["ChatHistorySidebar<br/>会话 | 工作桌面 切换<br/>桌面清单 + 归档库 + 专属会话"]
        Tabs["DesktopWorkspace & DesignView<br/>多标签工作区(运行桌面 + 设计会话)<br/>(来源/as_of/刷新/重设计/专属会话)"]
        IFrame["Sandboxed IFrame<br/>sandbox='allow-scripts'<br/>window.AgentPodDesktop SDK"]
        Chat["桌面专属会话抽屉<br/>业务分析 & 排障问答<br/>(不改写桌面源码)"]
    end

    subgraph Server["服务端 Express (server/)"]
        DR["desktopRoutes.ts<br/>/api/desktops/*<br/>(AuthGate 守卫之内)"]
        DS["desktops.ts<br/>桌面存储: 单激活版 + 个人归档库<br/>(.agentpod_desktops.json)"]
        DD["desktopDesigner.ts<br/>G-UI 设计/预览/重设计引擎<br/>读 World 卡片 + Taste + L1 Glossary"]
        Proxy["受控调用门禁<br/>Manifest 白名单 + 开发/运行态隔离<br/>+ ReferenceLedger"]
        WR["WorldRegistry<br/>server/world/registry.ts<br/>MCP World / 仿真 MES & QMS"]
    end

    SB --> Tabs
    Tabs --> IFrame
    Tabs --> Chat
    IFrame <-->|"postMessage (非同源隔离)"| Tabs
    Tabs -->|"REST / SSE"| DR
    Chat -->|"设计/重设计/分析"| DR
    DR --> DS
    DR --> DD
    DR --> Proxy
    Proxy -->|"observe / query (Phase 1)"| WR
    DD -->|"world_describe + Cognition + Glossary"| WR
```

---

## 2. 数据模型与版本状态机（`src/shared/desktopTypes.ts`）

### 2.1 Manifest 能力绑定契约

每个已固化版本，以及设计会话里尚未固化的原型，都携带一份结构化 `DesktopManifest`，作为前端审查和服务端白名单拦截的**唯一权威契约**：

```ts
export type DesktopOperationMode = 'observe_list' | 'observe_get' | 'query' | 'subscribe' | 'write';

export interface DesktopOperationBinding {
  /** 绑定标识，前端 SDK 按 opKey 或 (worldId, operationId) 调用 */
  id: string;
  worldId: string;
  /** observe 时可对应 card op id 或 `observe:${objectType}:${mode}`；query/write 时为卡片 op.id */
  operationId: string;
  label: string;
  mode: DesktopOperationMode;
  objectType?: string;
  /** 明确区分只读与写入，用于固化审查卡与开发态拦截 */
  access: 'read' | 'write';
}

export interface DesktopManifest {
  /** 关联的主要世界 ID 列表（用于写后回切自动刷新判断） */
  worldIds: string[];
  /** 允许调用的操作白名单（服务端强校验） */
  operations: DesktopOperationBinding[];
  /** 桌面间联动：本桌面声明扮演的业务意图，如 work_order_report / quality_trace */
  intents: string[];
  /** 桌面间联动：本桌面可接收的标量入口参数，如 ['work_order_no', 'equipment_id'] */
  acceptsParams: string[];
  /** 可选关联的 DAG 或 Skill ID */
  linkedDagId?: string;
  linkedSkillId?: string;
  /** 刷新策略（手动 / 定时秒数，0 表示仅手动） */
  refreshIntervalSec?: number;
}
```

### 2.2 单激活版本 + 个人历史桌面归档库

```ts
export interface DesktopVersion {
  id: string;
  versionNumber: number;       // 递增版本号
  status: 'draft' | 'solidified';
  starred: boolean;
  title: string;
  summary: string;             // 本次设计/重设计变更摘要
  prompt: string;              // 触发该版本的用户指令
  html: string;                // 自包含交互式 HTML5 源码（不含宿主凭证）
  manifest: DesktopManifest;
  createdAt: string;
  solidifiedAt?: string;
}

export interface OperationsDesktop {
  id: string;
  name: string;
  description: string;
  category: 'lean' | 'quality' | 'oee' | 'six_sigma' | 'mes_form' | 'custom';
  pinned?: boolean;
  builtInSample?: boolean;
  /** 是否已归档进入个人历史桌面库（日常工作区清单不可见，可随时捞回） */
  archived?: boolean;
  archivedAt?: string;
  archiveReason?: 'manual' | 'replaced';
  replacedByDesktopId?: string;
  /** 当前运行态激活的已固化版本 ID */
  activeVersionId: string | null;
  /** 当前仅保留唯一激活固化版本（多轮尝试留在设计会话中） */
  versions: DesktopVersion[];
  createdAt: string;
  updatedAt: string;
}
```

#### 归档与替换生命周期（替代原 `3 + ★` 栈）
1. **设计期多轮试错留在设计会话（`mode: 'desktop_design'`）**：每一轮产出 `DesktopDesignRound` 无状态原型卡片，可基于任意已完成轮次分叉重生成，不污染运行态桌面。
2. **工作桌面单激活态**：每次确认固化（唯一入口 `POST /api/desktops/solidify-round`）使目标桌面仅保留当前唯一激活版；
3. **旧版本 / 移除桌面二选一**：替换已有桌面或从日常清单移除桌面时，用户显式选择**「归档」**（以独立只读快照形式进入个人历史桌面库，仅自己可见，可随时恢复到活跃清单）或**「彻底删除」**（立即清理释放）。
4. **保存事务**：同一次固化涉及的名称、激活版和归档副本一起落盘。成功替换文件后才发布内存状态；失败后可以重试。读取或解析失败返回 503 并保留原件，文件修复后可直接重新读取。

---

## 3. 安全隔离与受控 `postMessage` 桥接协议

### 3.1 Iframe 沙箱与宿主代理边界
- 固化桌面与预览态均渲染于 `<iframe sandbox="allow-scripts" srcDoc={wrappedHtml} />`。
- **绝不授予 `allow-same-origin`**：生成的 JS 位于独立 `null` origin 中，无法读取主站 `localStorage`、无法触发同源 Cookie 请求、无法访问宿主页 DOM。
- 宿主机向 `srcDoc` 头部注入轻量的 **`AgentPodDesktop` 运行时胶水与零外部依赖图表渲染内核**（`src/components/DeclarativeDesktopView.tsx`），提供统一的异步调用、联动与 26 类 A2UI 图表/5 类组件渲染 API。

### 3.2 `AgentPodDesktop` Bridge & Widget SDK（页面内可用）

```ts
window.AgentPodDesktop = {
  /** 调用 Manifest 白名单内的 World/MCP 操作 */
  invoke(bindingOrOpId: string, params?: Record<string, unknown>): Promise<{
    ok: boolean;
    dryRun?: boolean;
    payloadPreview?: unknown;
    as_of?: string;
    source?: string;
    maturity?: string;
    data?: unknown;
    objects?: unknown[];
    error?: string;
    code?: string;
  }>;

  /** 请求宿主机带参跳转到另一桌面 Tab（必须在点击等交互下使用） */
  navigate(req: {
    targetDesktopId?: string;
    intent?: string;
    params?: Record<string, string | number | boolean>;
  }): Promise<{ ok: boolean; error?: string }>;

  /** 获取当前桌面收到的联动入参（如从看板跳转传入的 work_order_no） */
  getInitialParams(): Record<string, string | number | boolean>;

  /** 监听宿主机推送事件（params_changed / refresh / world_mutated） */
  onEvent(cb: (event: { type: string; payload?: any }) => void): () => void;

  /** 上报运行态信息（as_of 观测时间、错误信息用于固化前健康检查） */
  reportStatus(status: { asOf?: string; source?: string }): void;

  /** 内置图表与组件内核版本（来自 desktopWidgetRuntime.ts） */
  widgetsVersion: '1.1';

  /**
   * 零 CDN 渲染全部 26 类 A2UI 图表（pareto / waterfall / spc_control / yamazumi / vsm / andon / sankey 等）。
   * 按 target 的实际像素宽度绘制，宽度变化时自动重画；spec.height 是绘图区像素高度，默认 200，
   * 按行排布的图型（横向条形、甘特、时间轴等）高度由行数决定，忽略 height。
   */
  renderChart(target: string | HTMLElement, spec: Record<string, unknown>): boolean;

  /** 零 CDN 渲染 5 类 A2UI 组件（metric_grid / chart / table / insight / composite）与只读的班次产能试算 scenario（1.1 起） */
  renderWidget(target: string | HTMLElement, component: Record<string, unknown>): boolean;
};
```

### 3.3 服务端三重门禁与限频（`POST /api/desktops/:id/invoke`）
1. **身份门禁**：挂载于 `app.use('/api', auth.guard)` 之后，只有已认证用户可调用。
2. **模式与白名单门禁**：
   - **运行态（`mode: 'runtime'`）**：取 `desktop.activeVersionId` 对应版本的 `manifest.operations`，拒绝任何不在清单中的 `worldId / operationId`。
   - **开发态（`mode: 'preview'`）**：只存在于设计会话的原型预览，走独立接口 `POST /api/desktops/preview-invoke`（不是本接口）。该接口的请求体带原型 Manifest，服务端先重新校验并规整，再按它的 `operations` 做白名单；本接口的 `mode` 由服务端固定为 `runtime`，不信任请求体里的值。**凡 `access === 'write'` 的操作在服务端强制返回 `{ ok: true, dryRun: true, payloadPreview: ... }`，绝不调用真实写后端**。
3. **WorldRegistry 策略与参数门禁**：
   - Phase 1 只放行 `observe / query / subscribe`，全部经 `getWorldRegistry()` 执行（受 `WorldPolicy` 收窄、`WorldCard` 参数校验、每桌面运行会话级 `ReferenceLedger` 约束）；
   - `observe_get` 在预览和运行态都要求非空字符串 `object_id` 或 `id`，缺失或无效返回 400 / `INVALID_ARGUMENT`。`observe_list` 始终按列表策略执行。
   - 当前版本运行态收到 `write` 请求一律返回 HTTP 403，错误码 `WRITE_NOT_ENABLED`，说明文字是固定短语（写入会修改外部系统数据，必须先有人工批准、幂等执行和读回确认的流程，这条通道还没有开放；这不是页面故障）。外壳（`DesktopCanvas`）收到这个错误码时，在画布上方显示一条可关闭的说明，不依赖页面自己展示错误。开放写通道后再改。
4. **限频**（`server/desktopThrottle.ts`，进程内存，重启清零）：
   - 单个页面：相同调用至少间隔 5 秒，每个绑定每分钟最多 60 次。
   - 所有页面合计：相同读取在 5 秒内共用一次结果（包括正在进行的读取），`received_at` 保持真正收到数据的时间；同一世界的同一操作每分钟最多 120 次外部调用。共用发生在权限和参数校验之后，换源后不共用。
   - 超限返回 HTTP 429、`RATE_LIMITED` 和 `retry_after_sec`。必需区块收到它时保留已显示的内容，并在到时后只补读被限的读取，不显示成读取失败。对话里的世界工具不受这组限制。

---

## 4. G-UI 设计、重设计与固化流水线（`server/desktopDesigner.ts`）

### 4.0 对话先行的设计流程（规格 → 一次性生成 → 版本）

生成整页桌面是重任务。设计会话因此是**对话先行**的：先在对话里把需求落实成一份规格（见 4.0.1），规格可生成时由系统在对话里追加一张「可生成」卡片，用户点卡片才触发整页生成。

- **输入框只有一个「发送」按钮**，与主聊天一致：`Enter` 发送、`Shift+Enter` 换行，输入法组合输入中的 `Enter` 不触发发送。设计会话里任何输入都只是"说话"，没有任何输入会直接触发重任务。
- **确认卡**展示试读成功的来源、接口、参数、实际读取条件、字段以及待补条件。关键问题支持多选。存在缺口时可选择仅保留已核验区块，没有通过的区块时可请求最小范围建议。下一轮按规格、修订号与可见能力核验上轮反馈，反馈只用于规划纠错，复核后再点「确认数据范围并生成」。文字输入不直接触发生成。
- **卡片会过期**：用户在卡片之后又说了话、规格有了新版本，旧卡片按钮置灰并注明"规格已更新，请使用后面最新的卡片"。生成中也置灰（"上一版还在生成，完成后再点"），同一时刻只允许一个生成，避免并行烧钱与结果错位。
- **生成不阻塞讨论**：生成期间可继续在同一输入框发言（规格阶段对话走独立的 `design-turn`，不占用"生成中"状态，也不会被「停止生成」中止）；生成结果标注它依据的规格版本，之后规格再变化不会让旧结果"变成"新规格。
- **版本号**：新桌面的候选从 v1 起，重新设计已有桌面则接着目标桌面最大版本号往后排（基线 v3，候选就是 v4、v5…）；失败的一轮不占号。固化时把所选候选的编号作为桌面版本号提交，服务端取 `max(最新版本+1, 请求编号)`（替换）或 `max(1, 请求编号)`（新建）；被丢弃的候选编号就空着，如实反映"那一版没有成为桌面版本"。
- **左对话、右桌面**（`DesktopDesignSessionView.tsx` + `DesktopDesignPreviewPanel.tsx`）：桌面本来就是独立显示的，不挤在对话流里。对话流里每个版本只留一张小卡片（`DesktopDesignRoundCard.tsx`：依据的需求、构建过程、摘要与能力校验警告、「在右侧预览」「基于此版继续改」）；右侧面板在**有了第一个版本后才出现**，含版本切换条（v1、v2…，生成中的版本显示「vN 生成中」占位）、实时沙箱预览、Manifest 权限、HTML 源码与固化入口。预览哪一版由 `resolvePreviewRoundId` 决定：点选过且仍可预览就用它，否则跟随最新可预览版本；新的一版生成完成会自动切过去。
- **运行桌面两档显示**：进入「工作桌面」直接打开桌面，左侧栏保持原来的开合与宽度，桌面只占右栏。标签栏最右侧图标进入完整全屏（隐藏侧栏与标签栏，保留运行工具栏），图标随之变为浮在右上角的收起图标；点它或按 `Esc` 退出。切换全屏不重挂载 iframe；回到会话或切到设计标签会自动退出。下一条说的是设计会话里的预览全屏，两者互不影响。
- **预览可全屏，有数据连接就是实时的**：预览就是真实的沙箱画布（`DesktopCanvas`），绑定了世界的读操作直接读真数据，写操作只出 Dry-run，服务端刷新频率下限照常生效——全屏只是放大，不放宽任何限制。全屏用页面内覆盖层（不用浏览器全屏接口），同一个根元素只切换样式，iframe 不会被重新挂载，页面里已读到的数据和状态保留；切换版本不会掉出全屏。退出：面板里的「退出全屏」，或焦点不在页面内时按 `Esc`（焦点在沙箱 iframe 内时按键事件到不了宿主，所以退出按钮始终可见）。
- **窄屏**：工作区宽度不足 900px 放不下两栏（左栏 440px + 预览）时，改为顶部「对话 | 预览」分段切换，同一时刻只显示一边；对话页上有新版本完成时，「预览」上亮一个提示点。
- **会话持久化**：`ChatSession.desktopDesignTurns`（对话）、`desktopDesignSpec` / `desktopDesignSpecRevision`（当前规格与版本）随会话保存，刷新或切标签后不丢；页面刷新时仍在生成中的一轮标为"页面刷新中断，请重新生成"。

**过程信息只显示系统真正知道的事，不做假进度条**：各步骤的细节写具体（逐个世界及其操作数、注入了多少记忆/术语/文档、基准是什么、最终绑定了哪些操作与哪些写操作、校验提醒）；模型生成整页代码这一步没有百分比，界面显示"已用时间"，并在本机同一模型至少有 2 条历史记录时给出"整轮通常需要 X 到 Y"（取最近 10 条的 25%～75% 分位，`estimateRoundDuration`），样本不足就不显示，不编数字。不对时用户点卡片里的「停止生成」、继续在对话里改需求再试。

### 4.0.1 设计规格（Spec）与"是否可生成"的服务端门禁

生成整页桌面是重任务。让模型在一句提示词里自己猜，满意度和准确率都不稳，所以设计会话改为先在对话里**落实一份结构化规格**，再一次性生成。规格类型与判定在 `src/shared/desktopSpec.ts`，服务端规整与门禁在 `server/desktopDesigner.ts`。

**规格字段**：`goal`（谁看、做什么决策）、`sections`、`metrics`、`bindings`（已由服务端核对确实存在的世界操作）、`dataGaps`、`scopeNotes`、`questions`、`assumptions`。

**区分必需缺口和规划疑点**：

| 类型 | 含义 | 对生成的影响 |
|---|---|---|
| 信息缺口（`questions`） | 用户能补的信息，如"看哪条产线"；`decisive=true` 的关键问题不答就无法可靠生成 | **阻止生成**，`blockers` 逐条写明还差什么 |
| 数据缺口（`dataGaps`） | 目标缺乏可用数据或必要字段 | 阻止生成，明确缩小范围或补足数据后重新检查 |
| 范围说明（`scopeNotes`） | 规划模型报告的历史移除项、待核实字段等，服务端核验和独立字段复核均通过 | 显示疑点和保留的区块，用户点击「已知晓，仅按核验范围生成」后只生成已核验内容 |

规划模型的 `dataGaps` 只提供待核实的说明。服务端仍将丢弃的绑定、不合法区块、试读不通过的操作及区块作为阻断项。第二轮只根据保留的目标、指标、区块及同轮试读字段独立复核，避免历史说明影响判断。字段复核缺失、截断或报告缺口都不返回确认凭证。说明不进入生成计划，不得由模型据此填充示例。

**复核范围（#254）**　服务端按本轮目标、页面分区、指标、必需区块生成固定顺序的清单。复核模型必须逐项返回一个判定。缺字段或类型不符、分母、完整性、时间范围、粒度和语义证据不足均阻断。举例来说，统计设备故障率必须有分母，而展示原始故障明细不需要自行追加故障率。缺项、额外判定、未知代码、截断、空的旧式缺口数组都不能取得确认凭证。

仅当上述项目全部通过，额外维度、范围外指标、更宽时间窗口及展示偏好才可用预定义说明提示用户。说明按本轮去重，绑定同一试读结果和规格，不能靠修改说明或设置确认标记绕过缺口。阻塞时不将可选意见转为下一轮必做项。更新后请重新核验旧确认卡。模型对业务含义的判断仍需真实样本复测。

规格状态只有 `ready` 和 `blocked`。目标、区块或指标、数据绑定均需明确。任何关键问题、数据缺口、不可用读取均阻止生成。零和 false 是有效值。空集合、全空值和仅有协议元数据的结果不能作为业务证据。

**边界（安全边界不外包给 Prompt）**：
- 模型只负责"提议"规格内容和要问用户的问题；能不能生成由服务端判定，客户端回传的规格（包括它声称的"就绪"）每次都被 `normalizeSpec` 重新规整。
- 绑定必须真实存在于已连接且可用的世界；被丢弃的绑定**不静默消失**，转成一条数据缺口告诉用户。
- 问题最多 3 个、关键问题优先、每题候选最多 4 个；`decisive` 只有严格等于 `true` 才算。
- `POST /api/desktops/design-turn` 由设计 Agent 规划、只读试查、复核字段。规格优先使用 8192 输出预算，截断时放宽到 16384；解析失败或输出不含有效规格时重试一次，并告诉模型错在格式，窗口放得下时同样放宽到 16384；字段复核的结论不合格式时重问一次，仍不合格照样不放行，每轮至多一次额外规划调用（不叠加放宽）。全程使用桌面设计模型（`settings.desktop`，未指定时跟随复杂任务模型）的 high 或 max 思考，缺少能力映射时提示配置。重试仍未整理出规格时回复区分三种原因：被长度上限截断、不是有效的规格 JSON、未包含有效规格 JSON，并保留原规格与修订号。模型不接收试读业务值。写入及订阅不做试查，也不计入成功读取。只返回字段摘要和通过复核的范围凭证 `readiness.scope`。
- **纠错反馈（#293）**：客户端可带回上轮 `readiness.planningFeedback`。服务端只在规格、修订号和可见能力都对得上时采用这份摘要。反馈有效时不再重复试读，避免把不同水位的两份结果同时交给规划器。反馈缺失、过期或服务重启后，若当前规格已有绑定或区块，服务端才按该规格补读一次，把接口、区块 ID、路径、类型、已读字段、卡片声明字段、失败原因和可保留范围写入规划上下文。字段摘要最多 64 项，每项最多 80 字，反馈总长超过 8,000 字节时逐级减到 24 项；卡片声明了但试读没读到的字段单独列出；区块失败原因和阻止原因各最多 640 字，保证附带的可用列名完整。接口试读成功与区块可用分开记录。反馈只供规划，生成确认仍由服务端重新试读、校验。请求里的 `feedback` 或 `readiness` 不参与放行。字段出现在试读摘要中不能证明交期、分母或全量覆盖，复核缺口不会因为同名字段存在而被清空。明确缩减且连续无变化时，回复列出未解决项和可选缩减方案，规格保持不变，直到用户确认后再改目标、区块、指标和绑定。响应里的 `diagnostics` 只含结构摘要：指令是否送达、候选是否变化（含 `empty` 形态）、解析回退、截断、规范化丢失、规划备注、确定性区块失败、复核新增缺口、是否发生同预算回退重试（`fallbackRetried`），以及候选与回读规格的形状差异。不包含会话全文或业务样本。
- 用户确认后将 `readiness.scope` 放进 `spec.reviewId`。有 `scopeNotes` 时，确认动作还须携带 `spec.acceptedScopeNotes=true`，原说明包含在范围签名中，修改或移除会使签名失效。确认信息随 `POST /api/desktops/design-preview` 和 `POST /api/desktops/solidify-round` 发送。生成开流前及固化前均重读，核对规范化规格、来源会话和字段摘要。服务重启、换源或范围变更后需重新确认。缺少规格的生成请求返回 400，未就绪返回 409。Manifest 必须匹配确认的操作。宿主逐项核对预览桥接的实际读取结果，无数据时关闭固化入口。成功原型下的续问可以发起下一轮讨论。

- **必需业务区块（#255，宪章第 16 条）**：规格带 `blocks[]`，每块声明 `id`、`label`、`worldId`+`operationId`、`type`（`list` / `number` / `string` / `boolean`）、回包字段路径 `path`（命名查询以 `data.` 开头，Observe 以 `objects` 开头；`list` 的 `path` 指向数组，`columns` 是相对每行的子路径）、可选 `derived`（`count` / `sum` / `avg` / `min` / `max` / `ratio`，带输入字段、分母、单位、时间范围、粒度；缺值行排除并计数，分母为 0 阻止；同时写了 `columns` 时统计值与明细表都显示、都核验）、可选 `chart`（见下条）和用户确认的 `allowEmpty`。实参取自对应绑定，由服务端写入。读取绑定没有对应区块时（例如只供页面筛选用），服务端写一条范围提示，用户确认后才能生成；实际给其他绑定带入必填参数的上游查询不提示。范围核对（`reviewDesktopScope`）用真实回包逐块校验，读错路径、空明细、全空值、仅元数据、类型错误、列缺失都指出区块与路径并阻止确认。列名读错时原因里附上该明细的可用列名，路径停在明细上一层时附上可用明细路径（都不带数值），供下一轮规划直接改用。信封字段（如 `operation`、`source`）只在回包顶层或 `data` 下一层算元数据，更深处的同名明细数组按业务数据核验。生成时 `manifest.blocks` 一律由已确认的规格写入，模型输出里的同名字段忽略；页面只放 `<div data-ap-block="区块ID"></div>`，读取、映射、计算与渲染由宿主运行时完成，页面不得自己读这些区块。预览里宿主用服务端回包按映射自己算一遍，与页面运行时的自报比对结构签名和可见文本，再由 `POST /api/desktops/verify-preview` 让服务端重读真实数据复核并签发证据（绑定页面内容哈希、区块映射与计算规则、接口范围、范围凭证、各区块结构签名，有效期 30 分钟）。固化时服务端重新核验并校验证据。证据里只有结构事实，仿真水位正常推进不会使其失效。已固化桌面在运行态自然转空时显示“当前无记录（业务空状态）”，读取失败显示失败原因，二者不混淆。
- **嵌套明细与方差分量**：`list` 区块可写 `expand`，把每行里的嵌套数组（如 `maintenance.preventive_backlog`）逐项展开成一行，父行字段照常可取；都没有子项时按空明细处理。`number` 区块可写 `derived.agg: sd_ratio`，按 `parts`、`whole` 列出的方差分量计算标准差之比，缺任何一个分量都不给数；`sum_ratio` 用同样的写法直接求和相除，不开方（如返工成功率）。
- **来源代码的说明文字**：`columns` 的一列可写 `values`，把来源代码换成说明文字（如 `no_dispatchable_order` 显示为“没有可派工单”），表格和帕累托图共用；没列出的代码照原样显示。帕累托图可写 `detail`，有值时与 `label` 合成一类，如“待机 · 没有可派工单”。
- **可核验的图表**：`list` 区块可声明 `chart`，与 `derived`、`columns` 并存时依次显示统计值、图、明细，任何一部分不合格都阻止固化。字段都是相对每行的子路径。

  | `kind` | 用途 | 必填字段 | 可选字段 |
  | :--- | :--- | :--- | :--- |
  | `timeline` | 各对象的状态随时间变化 | `label`、`state`、`start`、`end`（为 null 表示持续中） | `alert`、`unit` |
  | `andon` | 各对象的当前状态 | `label`、`state` | `order`（同一对象有多条记录时取最新）、`alert` |
  | `pareto` | 按类别找主因 | `label` | `value`（省略则按行数）、`unit` |
  | `trend` | 数值随时间变化 | `label`（须为时间）、`series[]` | `unit` |
  | `vsm` | 按流经顺序看加工、等待和在制 | `label`（每行一道工序）、`process`、`wait` | `move`（运入本工序的搬运时间）、`wip`、`count`（经过数量）、`order`（顺序，省略则按来源顺序）、`takt`（从回包根开始的路径，如 `data.takt_minutes`）、`unit` |

  几何和统计由 `src/shared/desktopBlockCore.js` 计算，沙箱运行时只负责画，宿主比对合计、图例和名称等可见文字；图形的坐标不在比对范围内。绘制与内置图表共用同一套卡片外壳、字号和色板（`desktopWidgetRuntime.ts` 的 `mountCard`），宽度变化时重画，可见文字不变，复核仍然有效。红色只用于 `alert` 声明的异常，其余状态只用冷色和中性色。`alert` 列出视为异常的状态原值，未声明时颜色只区分状态。列表区块由宿主按来源游标自动读完后续页（`server/queryPages.ts`：最多 20 页、约 1000 行、15 秒，各页须同一水位；来源声明了 `at_<字段>` 参数时回传首页同名字段作锚点），试读、预览与运行同一套；水位变化、续页失败或触顶时停在已读部分。来源仍有未读取的记录时，图下注明只统计本次返回的行数；需要靠 `order` 取最新状态的安灯墙则拒绝显示。趋势图缺值处断开，纵轴包含 0。回包自报读取窗口时（`data.from`、`data.to`），时间轴只画出并统计窗口内的部分，并在图下注明。仍在持续的状态画到这次读取的“现在”：依次取 `data.snapshot_time`、业务截止，实时来源再取采集时刻；都没有就画到图上最晚时刻，不用本机时间。时刻按来源钟点显示并保留偏移，仿真与实时来源画法相同。

  明细表和统计值同样写明：表格下方固定显示条数和是否还有更多，统计值注明只统计已读取的部分。来源给了 `total` 才写总数。页面脚本自己读取的列表，提示固定在画布上方（`src/shared/desktopCoverage.ts`）。

  价值流图画供应商与客户框、信息流、在制三角、工序框和时间阶梯，窄屏自动换行，阶梯宽度不代表时长。来源没给的写“未提供”，0 照实显示；任一工序缺加工或等待时间时不算占比。声明了 `move` 且来源有数时，搬运单列并计入合计；来源全部为空时图下注明不含搬运。工序没读全、顺序重复或缺失、时间为负时拒绝显示。各工序经过的数量不同时，图下注明合计不等于实际周期。它与页面脚本用的内置 `vsm` 组件（[`A2UI_CHARTS_GUIDE.md`](A2UI_CHARTS_GUIDE.md) §2.4）不同：后者由页面自己给数，不能作为必需业务区块。

  设计对话先明确使用者和要做的决定，再按“异常 → 原因或趋势 → 明细”安排区块。

  **排布**：分行与宽度不交给模型估算。`layoutBlocks`（`src/shared/desktopBlocks.ts`）按区块类型算出骨架写进生成提示：单个指标每行最多 4 个，趋势图和时间轴占 8 份、帕累托占 4 份，安灯墙、价值流图和明细表占整行，每行合计 12 份，不改变已确认的顺序。样式类 `ap-page`（四周留白）、`ap-head`（一行页头）、`ap-row`、`ap-stat`、`ap-w4`、`ap-w6`、`ap-w8` 由沙箱运行时提供，同行等高，放不下自动换行。用户对位置或大小有要求时以要求为准；修改既有桌面而没提布局时保留原排布。骨架是提示而非门禁，模型没有照做时不拦截固化。确认卡列出每张图用到的字段和异常状态，未声明时写明“未声明异常状态”。

#### 4.0.2 按已接入能力给建议，且每条都先验证

建议不靠提示词承诺。`src/shared/desktopSuggestions.ts` 的每个主题自带一份规格配方（读哪些产出契约、取哪些字段、画什么图；契约由来源卡片的 `produces` 声明，不写具体系统的操作编号），`server/desktopSuggestions.ts` 用当前连接的真实数据走与生成、固化相同的 `reviewDesktopScope`，按结果分四类：

- **可以分析**：全部区块试读通过。点开后走 `POST /api/desktops/suggestions/start`，不调用模型，直接得到同一份规格并再试读一次，之后可继续在对话里修改。
- **先问你几项**：班次、批次等必填信息用小表单收集，每项都有示例。来源里有候选值就用真实值试读并列出可选值；班次达成的候选来自 `shift_plans@2`（MOM-MCP `mes.production.list_shift_plans`），示例取最近开始的一个班次。来源没有这项读取时，标明示例只说明格式，填完再试读。
- **如果你能提供 X，我还能 Y**：先用示例值真实调用，确实算出结果才展示。用户填的值直接作为来源参数，不经模型转述，并写进规格假设。一组信息要一起填。
- **现在还做不了**：已接入但没读到可用数据的，写试读给出的原因；没接入的，写缺哪项读取。

同一份清单用在三处，界面共用 `src/components/DesktopSuggestionPicker.tsx`：设计会话首屏列全部；没有工作桌面时，桌面首页先列 6 条，已试读的排在需要补信息的前面；资产中心「可做的分析」列全部，可按文字和业务域筛选。从首页或资产中心选中一条，会新建设计会话并直接提交。预设配方之外的分析由 AI 提议补充，见 4.0.3。

清单由 `GET /api/desktops/suggestions` 返回，缓存 5 分钟；有未通过的主题时 30 秒后重查，来源或操作开关变化时立即重查。设计模型拿到同一份清单，只能承诺其中的内容；没有候选项的提问必须带回答示例，界面显示为“例如：…”，模型漏给时提示写明编号、数值或日期。

配方不写死时间窗口，由来源取最近一段，固化后的桌面随业务水位滚动。MOM-MCP 支持省略 `from`、`to`；要求必填的来源会让设备、停机、能耗几条列入“现在还做不了”。

有两条的候选不是单个编号，而是服务端从来源的整行记录整理出来的：

- 「不良跟着哪台机床」只列至少两台设备有首检记录的工作中心（来自 `equipment_overview@2`）。每件都会经过检验台和装配工位，跨工作中心排名会把同一件不良重复计算。默认取来源最近一段，用户可以给更早的起始时刻（要写明日期、钟点和时区偏移，示例取自来源当前窗口的起点）。
- 「尺寸做得稳吗（Cpk）」：规格改版前后的数据不能合算，所以候选是“特性 + 规格版本”（来自 `quality_measurements@2` 的 `specs`），选中后由服务端重新读来源并换成特性和起止时刻，不解析用户文字。来源的结束时刻不含当刻，换算时加 1 分钟，且不越过下一版的起点；最新一版不写结束时刻，照常滚动。最多试算 12 段，只列算得出的，其余写明没有列入。它与「过程是否受控」读同一个接口，分成两条是为了不把不良率控制图锁在某一版规格的时间里。选了旧版规格时，起止时刻固定不动，这是唯一写死时段的情况。

「量具测得准吗（MSA）」由宿主按来源的方差分量计算：%GRR = √(量具方差 ÷ 总方差) × 100，可区分类别数 = 1.41 × √(零件方差 ÷ 量具方差) 并向下取整（算法见 [Minitab 说明](https://support.minitab.com/en-us/minitab/help-and-how-to/quality-and-process-improvement/measurement-system-analysis/supporting-topics/gage-r-r-and-wheeler-s-emp-studies/using-the-number-of-distinct-categories-in-a-gage-r-r-study/)）。页面只给数值和算法，合格界限按用户自己的质量规范判断。

另外三条的口径：

- 「返工吃掉多少时间」的返工成功率 = 返工后通过次数 ÷（通过 + 未通过次数），取自 `quality_overview@2` 的返工记录，待复检的不计入；没有返工时标明分母为 0，不显示 0%。MOM-MCP 的这项读取默认只看最近七天，同一页的数量漏斗默认从头统计，运行超过七天后两者时段不同。
- 「停机损失在哪台设备」把损失按状态和待机原因汇总，用来分清是设备问题还是没有工单可做。只写“待机”的是来源没有记录原因；没有状态记录的分钟单独成列，不计入原因图。
- 「缺陷长什么样」按划伤、毛刺等现象排行，与「不良集中在哪」的尺寸排行分开：一次首检可以记多种现象，合格件也可能有外观缺陷，两边次数不能相加。来源没有登记现象时，这一条列入“现在还做不了”。

试读通过只证明当时读得到、字段对得上、算得出，不证明业务口径适合用户的管理规则；来源数据之后变空时，固化与运行时的核验仍会拦下。

**价值流图（VSM）需要什么**（来源契约 `lean_value_stream@2`）：

| 内容 | 由谁提供 | 现状 |
| :--- | :--- | :--- |
| 工单在各阶段的加工、等待时间，等待最长的工作中心 | 来源读取 | 已有 |
| 各工作中心按流经顺序的加工、等待和在制工单数 | 来源读取 `steps` | 已有（MOM-MCP #553 起），由宿主画成价值流图；在制数需 MOM-MCP #560，此前默认窗口下恒为 0 |
| 客户节拍 | 用户给同一时段的需求量和净可用时间 | 已有，例如 400 件、900 分钟 |
| 增值占比 | 用户说明哪些阶段算增值 | 已有，例如 `processing` |
| 工序间搬运时间 | 来源读取 `steps` 的 `handling_minutes_per_order` | 需 MOM-MCP #567；场景没有登记搬运时，图下注明不含搬运 |
| 产品族 | 来源读取 `product_families`，用户可选一族单独画图 | 需 MOM-MCP #566；场景没有登记产品时不作为建议展示 |
| 内外部换型 | 来源读取 `changeover_internal_minutes`、`changeover_external_minutes` | 需 MOM-MCP #562；有换型没登记时不作为建议展示 |
| 供应商与客户两端的频次、信息流 | 现场观察或台账 | 来源目前没有，图上写“未提供”，缺口见 MOM-MCP #552 |

**界面与状态**：对话里的「可生成」卡片、单一提交按钮、版本号、右侧独立的桌面预览面板（版本切换、全屏）均已上线（见 4.0）。规格就是设计计划，一次生成只调用一次模型。

#### 4.0.3 AI 提议预设主题之外的分析

资产中心「可以做成工作桌面」里点「让 AI 再想几项」，由桌面设计模型根据接口说明提出最多 6 项（`server/desktopProposals.ts`）。只在用户点击时调用模型，进入页面不触发。模型看到的是能力卡片和已有主题名称，不含业务数据。卡片压成紧凑文本，按窗口由详到略选用：先给全部字段和说明，放不下再缩短说明、减少字段。必填参数模型不能填、上游也给不出的操作不列给模型。

能不能展示由代码决定，不靠提示词：

- 只把可读操作给模型；候选里出现写入、订阅类接口或拼接多个来源的，直接不通过。
- 模型只能填卡片声明了枚举的和布尔型的参数。填了编号、日期、时间窗口、数量或阈值的，整条不列并写明原因；不能去掉条件却保留按条件写的名称。同一接口写了两组条件、条件只写在区块上、`arguments` 以外出现不认识的字段（如 `params`、`filters`、`time_range`，只写文字或数字的说明、展示类字段除外）、`arguments` 不是对象、对不上已确认接口（含超出数量上限被截掉的），同样不列。翻页参数（`cursor`、`offset`、`limit`）不是业务条件，填了就忽略。
- 名称、目标和区块名里有时间范围或百分比的不列；列标题和折线名同样检查，但卡片的字段含义里也这么写的（如“本月累计”）放行。这份词表只是辅助，认不全，产线和编号更认不出。
- 确认卡的试读结果和回复里由服务端写明每个接口的实际读取条件，例如“未限定 line、from，按来源默认范围读取”；由上游接口自动带入的参数写明来自哪个接口、每次读取重新取值，上游变化时不要求重新确认。它在每次试读时按当前参数重写（`server/desktopDataCheck.ts`），不写进规格，所以用户补条件后不会过时。普通设计会话的确认卡同样显示。
- 自动带入由服务端执行，试读、预览、固化后的页面和刷新共用 `server/upstreamArgs.ts`：只补没填的必填参数，上游恰好给出一个不同的值才带入；没有值、有多个值时报明原因，不替用户猜。值取自列表、而来源表明后面还有记录时同样不带入，用户自己限定只取 1 条的除外，此时取参数只看首页，上游自己的列表区块照常续页；来源只给了更大的 `total` 时不拦，它可能是别的合计。后续页因临时原因没读到时提示稍后重试，碰到来源总量上限的按限频返回，由页面自动重试，几个上游都碰到时按等得最久的给重试时间；来源明确拒绝续页的提示回到设计会话核对；翻页期间来源换了水位的，提示稍后重试，并说明一直如此时要改用能确定唯一记录的条件。一次读取里同一上游只读一次，几个参数总是来自同一份结果。实际使用的参数写进读取记录，但不参与去重，同一读取只留最新一条。上游接口必须在本桌面的白名单里，用已确认规格里的参数读取；这些参数由服务端写进 Manifest 的 `confirmedArguments`，模型和页面写的不算数。读上游同样计入来源总量限制，5 秒内的相同读取共用结果。没有区块的上游接口随下游一起算作已在预览里读过。旧版本固化的桌面没有保存上游参数，上游有必填参数的要重新固化。
- 模型写的接口用途（`reason`）不采用，它会显示在“试读成功”下面。
- 模型写的统计时间范围、粒度和异常状态不采用；单位只取卡片字段声明的，没有声明或几个字段不一致就不写。
- 模型写的“区块可以为空”不采纳，这项只能由用户确认。
- 逐条走与预设主题、生成、固化相同的 `reviewDesktopScope`。通过的标明“AI 提议”；没通过的列出名称和原因。
- 与预设主题同名的不重复列。换了说法的重复只靠提示词避免，仍可能出现。

结果缓存在服务端内存里，规格不发给前端。来源、开关、字段或参数有变化，或服务重启后，旧提议不再展示，需要重新生成。点开时按编号取出规格重新试读，不再调用模型；规格的假设里写明由 AI 提出、口径需使用者核对。试读通过只证明读得到、算得出，不证明分析有用或口径正确。

### 4.1 设计/重设计上下文组装
当用户在 `desktop_design` 设计态会话新建或点选某桌面「重设计」时，服务端在无状态接口 `/api/desktops/design-preview` 聚合以下上下文送给所选模型（默认 `escalation`）：
1. **真实 World 能力快照**：从 `getWorldRegistry()` 读取能力卡片。授权操作的定义包含枚举、数值上下限、文本长度、引用来源、字段单位和空值含义。设计器以卡片定义生成控件，服务端在查询时继续校验参数。
   - 没有可用世界时提示连接 MCP 服务，不创建静态示例。
2. **记忆与 Taste 约束**：注入 `cognition.ts` 中已确认的工厂 `Memory`、核心 `Soul` 原则及 `html_ui` / `charts` 维度 `TasteRule`（高对比浅色工作台、零失效外链、零占位死按钮、图表量纲对齐）。
3. **L1 制造知识库摘要**：注入当前关联的术语词典（`glossary.ts` 已确认词条）及设计会话中挂载的 SOP/文档关键片段（`docParser.ts`）。
4. **基线增量上下文**：若传入 `baseVersion`（设计会话的某历史轮次）或绑定 `existingDesktop`（重设计会话），注入其当前 `html`、`manifest` 及用户修改意见，要求增量演进而非丢失原有有效绑定。

### 4.2 结构化输出与健康验证
模型返回严格 JSON（带容错解析与自动剥离代码块）：
- `name` / `description` / `category` / `summary`
- `manifest`（经过服务端 `verifyAndNormalizeManifest` 与真实 WorldRegistry 能力核验，自动标记每个操作真实的 `read | write` 属性与存在性警告。模型多写一层世界 ID 前缀时，仅当去掉该前缀后的操作 ID 精确匹配同一世界的卡片时才归一，页面用的绑定 ID 原样保留）
- `html`（完整单文件 HTML5，内置轻量样式 + SVG/Canvas 或内置微图表脚本，无外部 CDN 依赖，全部数据通过 `window.AgentPodDesktop.invoke(...)` 获取）

---

## 5. 桌面专属会话与跨页面布局设计

### 5.1 会话隔离（`ChatSession.scope`）
在 `src/shared/types.ts` 的 `ChatSession` 上扩展两个可选字段：
```ts
scope?: 'general' | 'desktop';
desktopId?: string;
```
- **通用会话模式（左栏 `sessions`）**：只显示 `scope !== 'desktop'` 的会话，保持现有体验零变化。
- **工作桌面模式（左栏 `desktop`）**：左栏上半区列出桌面清单，下半区列出**当前选中（或已打开）桌面的专属历史会话**（`scope === 'desktop' && desktopId === activeDesktopId`），完全符合「工作桌面相关的留在桌面里」。

### 5.2 运行态桌面专属会话 vs 设计态会话（职责严格隔离）
- **运行态桌面专属会话（右侧抽屉，`scope === 'desktop'`）**：带着当前桌面的名称、分类、版本状态与绑定操作上下文，走 `/api/chat/stream`（Direct-first 三级执行 + World 只读工具）做精益/6-Sigma 诊断与日常提问；**不直接改写桌面源码**。
- **G-UI 设计/重设计会话（`mode === 'desktop_design'`，`DesktopDesignSessionView`）**：在运行桌面的「更多 → 重新设计」打开设计会话标签页，通过 `/api/desktops/design-preview`（开启 `stream: true` 返回 SSE）进行多轮无状态原型试跑（写操作 `/api/desktops/preview-invoke` 强制 Dry-run）。**创建时没有任何要选或要填的配置**：首屏（`DesktopDesignIntro.tsx`）只有输入框、按已接入能力列出的可分析问题和「帮我挑一个」入口，外加一行只读的「已连接」说明；规则见 §4.0.2。业务分类、桌面名称由模型生成（新建桌面时在固化确认弹窗里可改名；重设计保持原名）；能力发现覆盖全部已连接世界，生成仅使用已确认范围，范围由「资产与能力 → 接入管理」里的操作开关（只能关）与桌面 Manifest 白名单在服务端收窄，不在设计会话里逐次勾选；设计模型取全局设置的「桌面设计模型」（未指定时跟随复杂任务模型），缺密钥属于全局问题，不在此处提示。对话先行（见 §4.0）：先用 `POST /api/desktops/design-turn` 在对话里落实规格，点「可生成」卡片后才调用 `design-preview`。每个版本卡片借助 `src/components/ExecutionTraceAccordion.tsx` 像普通会话一样实时展示「读取 World 能力 → 装配记忆/术语/文档 → 按已确认的规格生成 → HTML/Manifest 校验」主要构建步骤（见 §4.0）与耗时/Token，并在构建中或完成后均可随时折叠/展开回看；满意后在右侧预览面板里点「确认固化上线」，走 `DesktopSolidifyModal` 权限审查固化，并由用户选择归档或删除被替换的旧桌面。

#### 生成时的字段契约

设计器先根据当前 World 能力卡片规范化规格绑定。生成提示只为规格已选且当前可用的操作展开全部 `fields[]`，其余操作保留标识、状态、参数摘要与字段总数。字段的 `name` 保留点号路径，连同类型、单位和空值含义传给模型。对于有明示数组祖先的路径，`arrayAncestors` 标记应在哪些层逐元素读取。

命名查询的业务字段从 `res.data` 读取，Observe 的业务字段从 `objects[].state` 读取。未声明子路径的容器标为数据缺口。显示数值和百分比前检查有限数值，缺失保持为 `null`。生成器不会调用业务查询来猜测字段。无需必填参数的只读查询仍可能返回大范围数据，运行结果也不能充当稳定的字段契约。

### 5.3 跨桌面 Tab 联动与刷新

只读看板通过 `AgentPodDesktop.createReadRefresh({ button, notice, reads, render })` 处理首次读取、页内按钮和宿主刷新。每项读取的 `params` 保留必需值，`filters` 中空白或未填写的可选条件（如 `equipment_id`）会省略。SDK 等本轮读取全部成功后才调用 `render`。读取失败时保留上次成功的 KPI、表格和图表，独立提示栏显示错误或 `retry_after_sec`，并恢复刷新按钮。确认换源或权限失效时，宿主仍丢弃旧页面和读取记录。内置直连引导桌面也用单独的读取提示保留上次结果。

- 右侧顶部多标签栏支持同时承载运行态桌面 Tab 与设计会话 Tab（`getDesktopTabKey` 区分 `desktopId` 与 `design:<sessionId>`）。
- 源桌面调用 `AgentPodDesktop.navigate(...)` 后：
  1. 宿主机校验 `params` 只含标量键值；
  2. 匹配目标桌面（`targetDesktopId` 优先，其次按 `intent` 与 `acceptsParams` 匹配；多个候选弹窗选择）；
  3. 激活或新建目标 Tab，向目标 `iframe` 发送 `{ type: 'agentpod:params_changed', params }`（避免重载整个 iframe）；
  4. 在 Phase 2 写操作或触发 `world_mutated` 时，标记相关 `worldId` 关联的其它打开 Tab，切回时自动向对应 `iframe` 发送 `{ type: 'agentpod:refresh' }`。

---

## 6. 后端接口清单（`server/desktopRoutes.ts`）

| 方法与路径 | 说明 |
|---|---|
| `GET /api/desktops` | 列出所有活跃工作桌面摘要及个人历史库数量（`{ desktops, archivedCount }`）。绑定的世界当前不可用（业务域冲突、服务不可用、已不在配置中）的桌面，摘要里带 `affectedWorlds: [{ worldId, label, reason }]`，界面据此在桌面顶部提示；`reason` 是固定说明，不含连接信息。这个字段只在列表接口里按当时的世界状态计算，不写进存储，也不改变任何调用行为（拦截仍由 WorldRegistry 在调用时执行）。读世界总览最多等 3 秒，超时或失败就不标注，不影响列表本身 |
| `GET /api/desktops/archived` | 列出个人历史桌面归档库条目 |
| `GET /api/desktops/worlds` | 返回世界摘要与授权操作的参数约束。每项操作显示最多 12 个输出字段，超出时附 `fieldCount` |
| `GET /api/desktops/worlds/:worldId/operations/:operationId` | 读取单项操作的完整定义。管理员关闭返回 403，未接入或无可用定义返回 404 |
| `GET /api/desktops/suggestions` | 设计会话首屏、工作桌面首页和资产中心共用的分析建议；每条已用真实数据试读（见 4.0.2） |
| `POST /api/desktops/suggestions/propose` | 让模型补充预设主题之外的分析：`{ endpoint }`，逐条试读后返回 `proposals`（通过的与未通过的原因）和用量 |
| `POST /api/desktops/suggestions/start` | 点开建议：`{ id, inputs, unlocks, specRevision }`，返回已核验规格与 `readiness`，不调用模型 |
| `POST /api/desktops/design-turn` | **规格阶段的一轮对话**：只更新规格并回复，不生成页面；响应含服务端判定的 `readiness`、`specRevision` 与脱敏 `diagnostics`（见 4.0.1）；最后一条必须是用户发言，否则 400。可带回上轮 `planningFeedback`，摘要对不上时忽略。客户端自报的 `readiness` 不能放行 |
| `POST /api/desktops/design-preview` | **设计会话主入口**：无状态生成一轮桌面原型（不直接落盘，支持客户端 Abort 中断；`stream: true` 时通过 SSE 推送 `trace` 构建步骤、由规格转成的 `plan` 与最终 `done` 结果，每 15 秒另发一次注释心跳）；请求体只认 `spec`（**必填**，见 4.0.1；缺失 400、未就绪 409）、`prompt`（可缺省，以规格目标代替）、`endpoint`、`docIds`、`targetDesktopId`、`baseVersion`，旧版的 `name` / `category` / `worldIds` 已不再读取；**绑定 ID 由服务端先定**：规格里每个绑定的标准 ID 由 `worldId` + `operationId` 确定性派生（操作 ID 规整成字母数字下划线，只有两个世界出现同名操作时才加世界前缀；实现见 `canonicalBindingIds`），写进提示词要求 Manifest 与页面的 `invoke` 原样使用。模型输出后服务端**只校验不改写**：没照做就在响应的 `warnings` 里报告（页面里写死了模型起的名字，改 Manifest 会让页面调用对不上白名单）。这能压低跨次生成的漂移，但**不能保证**模型一定照做；规格之外模型自己加的操作仍由模型起名。外部集成调用运行态时，仍应以固化后桌面激活版本的 `manifest` 为准，不要拿某次预览的 ID。**操作名与世界卡片对账**（issue #139）：模型写的 `operationId` 若不是卡片里的完整 ID、但恰好一个操作以「.<该名字>」结尾（如裸名 `read_work_order_flow` 对应 `mes.analysis.read_work_order_flow`），规格阶段与 Manifest 阶段都会改成完整 ID（Manifest 里的绑定 `id` 不变，页面调用不受影响）；对应多个操作时规格被阻止并要求用户选择；对不上时在 `warnings` 里报最近似的操作，但不自动采用 |
| `POST /api/desktops/preview-invoke` | **设计原型预览调用**：强制服务端重校验 Manifest 并锁死 `mode: 'preview'`（写操作必走 Dry-run） |
| `POST /api/desktops/verify-preview` | **预览核验**（#255）：请求体 `spec`（带 `reviewId`）、`manifest`、`html`、`blockChecks`（宿主前端对各必需区块的核验结果）。服务端重读真实数据逐块复核，通过返回 `previewEvidence` 与 `expiresAt`；读错字段 / 空明细等返回 409 `SPEC_NOT_READY`（带逐块原因），页面缺占位 409 `BLOCK_PLACEHOLDER_MISSING`，映射被改 409 `BLOCKS_CHANGED`，前端核验未通过或结构不符 409 `PREVIEW_BLOCK_UNVERIFIED` |
| `POST /api/desktops/solidify-round` | **必须带 `previewEvidence`**（缺失、伪造、过期、页面内容 / 映射 / 范围变化、数据已失效，一律 409 `PREVIEW_EVIDENCE_REQUIRED` 或 `SPEC_NOT_READY`，不新建、不替换，旧版本与激活版本不变）。 将设计会话某一版原型正式固化上线（新建桌面或替换已有目标桌面，旧桌面可选 `archive \| delete`；**固化前先做页面脚本语法检查**：任何一个内联经典脚本解析不了，返回 400（`code: 'PAGE_SCRIPT_SYNTAX'`，`problems[]` 带脚本块序号、页面行号和引擎报错），不新建也不替换，旧版本原样保留；可带 `versionNumber`，成为桌面版本号，见 §4.0）。**绑定 ID 原样保存，不改写**：服务端只校验并补全每项操作的读写属性，`manifest.operations[].id` 与页面里的调用保持传入的值（`operationId` 是卡片完整 ID 的唯一后缀时会改成完整 ID，见上）；要核对固化结果，以 `GET /api/desktops/:id` 里激活版本的 `manifest` 为准 |
| `GET /api/desktops/:id` | 获取单个桌面完整详情。响应是 `{ desktop, summary }`：`desktop.versions[]` 里每个版本都带 `html` 与 `manifest`，**当前激活版本 = `versions` 中 `id === desktop.activeVersionId` 的那一项**；响应里没有 `activeVersion` 字段，也不带草稿或权限 Diff（Diff 只在 `solidify-round` 的响应里给）。集成方读绑定 ID 要按这条路径取，取不到字段不代表绑定丢失 |
| `POST /api/desktops/:id/archive` | 将桌面归档至个人历史桌面库 |
| `POST /api/desktops/:id/restore` | 从个人历史桌面库捞回恢复至活跃清单 |
| `PATCH /api/desktops/:id` | 重命名、置顶、修改描述或分类 |
| `DELETE /api/desktops/:id` | 彻底删除桌面（含从历史库永久清除） |
| `POST /api/desktops/:id/invoke` | 固化/预览桌面运行期桥接调用（校验身份 + Manifest 白名单 + 开发/运行态 + WorldRegistry） |

---

工作桌面列表与详情请求返回 `X-Trace-ID`。同一次桌面加载的浏览器、画布、运行态桥接及世界调用共用这个编号。找不到或打不开桌面、画布加载超时、脚本异常、运行调用失败时，界面显示编号。按编号从服务端 JSON 行查找 `desktop.load`、`desktop.canvas.*`、`desktop.invoke` 和 `desktop.world.*`，各阶段分别记录耗时与结果。

`POST /api/desktops/telemetry` 接收宿主上报的固定事件类型和耗时，使用现有 API 登录保护。上报的是浏览器观察，服务端响应和世界调用由服务端自行记录。日志不收集页面源码、参数值、业务回包或脚本报错原文。

## 7. Phase 1 工程现状与验收覆盖

1. **共享类型与纯函数逻辑**（`src/shared/desktopTypes.ts`）：已完成 Manifest、DesignRound、TabKey、Bridge 协议类型与权限 Diff 计算、联动目标匹配、参数校验逻辑。
2. **服务端存储与门禁引擎**（`server/desktops.ts`, `server/desktopRoutes.ts`, `server/desktopDesigner.ts`, `server.ts`）：
   - 已实现 `.agentpod_desktops.json` 原子落盘（单激活版 + 个人归档库）；
   - 已实现 `invokeDesktopOperation` / `invokeManifestOperation` 三重门禁与每桌面运行态 `ReferenceLedger`；
   - 已实现 G-UI 无状态设计/重设计流水线与 Manifest Diff 校验。
3. **前端工作区与沙箱桥接**（`src/components/DesktopWorkspace.tsx`, `src/components/DesktopFloatingChat.tsx`, `src/components/DeclarativeLiveDesktop.tsx`, `src/components/DesktopDesignSessionView.tsx`, `src/components/DesktopDesignRoundCard.tsx`, `src/components/DesktopDesignPreviewPanel.tsx`, `src/components/DesktopDesignIntro.tsx`, `src/components/DesktopSolidifyModal.tsx`, `src/components/DesktopArchiveModal.tsx`, `src/components/DesktopRemoveModal.tsx`）：
   - 已实现多类型多标签页栏、来源/`as_of` 工具栏、开发态 Dry-run 参数预览横幅、固化审查弹窗、个人历史归档库、设计会话分叉预览（右侧预览面板含全屏）与浮动可收起/可拖拽移动的桌面专属分析会话框（收起至右下角图标，点击其他桌面区域自动折叠正文仅保留输入框）。
4. **左栏与主应用集成**（`src/components/ChatHistorySidebar.tsx`, `src/App.tsx`, `src/shared/types.ts`）：
   - 已上线左栏顶部「会话 | 工作桌面」切换。进入工作桌面时先读取清单：失败只提示重试；有桌面时按上次运行、置顶、清单首项恢复；没有正式桌面时只给一个建议，不自动新建设计会话。归档仍留在历史库。支持桌面清单与桌面专属历史会话；
   - 设计会话（`mode: 'desktop_design'`）支持持久化、分叉继续设计与固化上线。
5. **自动化测试覆盖**（`tests/desktops.test.ts`）：
   - 已覆盖单激活版本固化与替换归档/删除、个人历史库恢复、Manifest 白名单越权拦截、开发态与原型预览写操作 Dry-run 锁死、权限 Diff 计算、跨桌面联动匹配及端到端假 World 服务集成验证。

### #293 设计轮输入核对

本地兼容端点以 /v1 结尾时，在同一服务用 /apply-template 和 /tokenize 计量规划消息（含系统指令和当前规格修订）。这两个请求不执行生成，不跟随重定向，不发送密钥。模板缺内容、接口不可用或超时时，按 UTF-8 字节及消息框定估算，可能提前阻断。windowing.counting 分别为 tokenizer 或 bytes。只记录计数，不记录请求原文。

上下文窗口取自设计所用模型的“上下文窗口”设置；本地与自定义服务没填时读 `GET /models`（`server/modelContext.ts`）：vLLM 给 `max_model_len`，llama.cpp 给 `meta.n_ctx`（每个 slot 的实际窗口）；按 id、alias、路径片段依次匹配，同层窗口不一致就当作读不到。都读不到时按 32768 计算，超限提示会引导去填写。以默认窗口为例，预留 512，正常输出 8192 时输入最多 24064，截断放宽至 16384 时最多 15872。只移除旧轮次，最后一句不截断。若必需资料仍超限，保留规格并停止。核对诊断时区分计量请求与实际生成，真实模型仍需按 #306 验证模板一致性、实际 usage 和首问可用性。

页面生成（`POST /api/desktops/design-preview`）首次输出上限为 16384，思考内容也占这个额度。被截断后重试一次：已知窗口放得下时放宽到 32768，窗口未知或放不下仍用 16384，所以云端模型不填窗口时可能两次都截断。判断时优先用首次调用返回的实际输入 Token，没有返回才按字节估算。模型以 400 拒绝放宽后的额度时，退回 16384 再试。执行记录逐次写明输出、上限和思考 Token，服务商没有返回思考用量时写“未返回”；发生截断或生成失败时，服务端日志也记录这些数字，不含模型正文。
