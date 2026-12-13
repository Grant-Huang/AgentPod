# 制造运营工作桌面（Operations Desktop）完整技术设计文档

| 项目 | 内容 |
|---|---|
| 对应需求规格 | `docs/OPERATIONS_DESKTOP_SPEC.md`（草案 v0.2） |
| 文档范围 | Phase 1 完整工程设计 + Phase 2 写通道/审批预留接口契约 |
| 关键模块 | `src/shared/desktopTypes.ts` · `server/desktops.ts` · `server/desktopRoutes.ts` · `server/desktopDesigner.ts` · `src/components/DesktopWorkspace.tsx` · `src/components/DesktopDesignSessionView.tsx` · `src/components/DesktopSolidifyModal.tsx` · `src/components/DesktopArchiveModal.tsx` · `src/components/DesktopRemoveModal.tsx` · `src/components/ChatHistorySidebar.tsx` |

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

每个版本（含设计会话里尚未固化的候选原型）都携带一份结构化 `DesktopManifest`，作为前端审查和服务端白名单拦截的**唯一权威契约**：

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
  /** 刷新策略（手动 / 定时秒数，0 表示仅手动）。服务端把它当作相同调用的最短间隔：取 max(5, 该值)，上限 300 秒 */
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
2. **工作桌面单激活态**：每次确认固化（`POST /api/desktops/solidify-round` 或 `POST /api/desktops/:id/solidify`）使目标桌面仅保留当前唯一激活版；
3. **旧版本 / 移除桌面二选一**：替换已有桌面或从日常清单移除桌面时，用户显式选择**「归档」**（以独立只读快照形式进入个人历史桌面库，仅自己可见，可随时恢复到活跃清单）或**「彻底删除」**（立即清理释放）。

---

## 3. 安全隔离与受控 `postMessage` 桥接协议

### 3.1 Iframe 沙箱与宿主代理边界
- 固化桌面与预览态均渲染于 `<iframe sandbox="allow-scripts" srcDoc={wrappedHtml} />`。
- **绝不授予 `allow-same-origin`**：生成的 JS 位于独立 `null` origin 中，无法读取主站 `localStorage`、无法触发同源 Cookie 请求、无法访问宿主页 DOM。
- 宿主机在 `srcDoc` **文档最前面**（不是按字符串找 `<head>` 插入，那样可被注释里的 `<head>` 或前置脚本绕过）依次注入内容安全策略 `<meta>` 与轻量的 **`AgentPodDesktop` 运行时胶水脚本**（约 60 行纯 Vanilla JS），提供统一的异步调用与联动 API。
- **外发封堵（`DESKTOP_IFRAME_CSP` + `DESKTOP_HOST_FRAME_SRC_POLICY`，均在 `src/shared/desktopTypes.ts`）**：`sandbox="allow-scripts"` 只防读主站，不限制网络。未加策略时，页面脚本可用图片信标、`fetch`、`sendBeacon`、WebSocket 等通道把通过桥接读到的世界数据送到任意外部地址（实测 10/10 送达）。现在由两层共同封住：
  1. 页面内策略：`default-src 'none'`，只允许内联脚本/样式与 `data:`/`blob:` 的图片、字体、媒体，`connect-src`、`frame-src`、`form-action`、`base-uri`、`object-src` 全为 `'none'`。数据只能经 `postMessage` 回到宿主。
  2. 宿主响应头 `Content-Security-Policy: frame-src about: data: blob:`（`server.ts` 对所有响应设置）：页面内策略封不住"页面把自己导航到外部地址"，这一项只能由宿主页限制内嵌框架可加载的地址。
  3. 桥接脚本在最开头把 `RTCPeerConnection` 置空：WebRTC 的 STUN 请求不受内容安全策略约束（实测仍可送达）。
- **验证与残余风险**：用真实包装函数和真实响应头，在 Chromium 里对 12 种通道（含 WebRTC 与绕过尝试页面）实测外泄 0/12；去掉响应头则只剩自导航一项泄露。这是**在该浏览器版本上的实测结果，不是通用保证**：不同浏览器对策略与 WebRTC 的实现可能不同；时序类侧信道不在防护范围；`ArtifactCard` 的产物预览同为 `srcDoc` + `sandbox`，但没有桥接、读不到世界数据，本次未加页面内策略。

### 3.2 `AgentPodDesktop` Bridge SDK（页面内可用）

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
};
```

### 3.3 服务端四重门禁（`POST /api/desktops/:id/invoke`）
1. **身份门禁**：挂载于 `app.use('/api', auth.guard)` 之后，只有已认证用户可调用。
2. **模式与白名单门禁**：
   - **运行态（`mode: 'runtime'`）**：取 `desktop.activeVersionId` 对应版本的 `manifest.operations`，拒绝任何不在清单中的 `worldId / operationId`。**版本与模式都由服务端决定**：`/:id/invoke` 忽略请求体里的 `mode`（伪造 `preview` 也按运行态处理，写操作不会走 Dry-run），且只读激活版本。
   - **开发态（`mode: 'preview'`，只存在于设计会话的候选原型）**：由 `POST /api/desktops/preview-invoke` 以请求里的候选 Manifest（服务端重校验）为准，**不读取任何已保存桌面的数据**；**凡 `access === 'write'` 的操作在服务端强制返回 `{ ok: true, dryRun: true, payloadPreview: ... }`，绝不调用真实写后端**。
3. **刷新频率门禁（`server/desktopThrottle.ts`，对应反模式 7）**：只作用于真正会打到外部世界的读调用，按页面实例（`runSessionId`）隔离，`/:id/invoke` 与 `/preview-invoke` 都生效。
   - 相同调用（同一绑定 + 同一组参数）两次之间至少间隔 `max(5, manifest.refreshIntervalSec)` 秒，上限 300 秒（防止模型写出 3600 把看板锁死）；
   - 同一页面实例、同一绑定每分钟最多 60 次，防止“每次换个参数”绕过上一条；
   - 超限返回 HTTP 429 `{ ok: false, code: 'RATE_LIMITED', retry_after_sec }` 并带标准 `Retry-After` 头；被拒绝的调用不计入，不会因反复重试延长封锁；白名单拒绝、写操作拒绝和 Dry-run 都在它之前返回，不消耗额度。
   - 宿主画布（`DesktopCanvas`）遇到等待不超过 6 秒的 `RATE_LIMITED` 时静默等待并重试一次，所以连点两次“刷新”页面不会报错；更长的等待（页面在高频轮询）原样交给页面自己退避。设计器提示词也告诉模型不要写小于 5 秒的轮询。
   - 这些数字（5 秒、300 秒、每分钟 60 次）是第一版经验值，不是依据某个标准得出的；限制是进程内存状态，重启即清零，多进程部署时各进程各自计数。
4. **WorldRegistry 策略与参数门禁**：
   - Phase 1 只放行 `observe / query / subscribe`，全部经 `getWorldRegistry()` 执行（受 `WorldPolicy` 收窄、`WorldCard` 参数校验、每桌面运行会话级 `ReferenceLedger` 约束）；
   - Phase 1 中若运行态收到 `write` 请求，明确返回 `UNSUPPORTED_CAPABILITY`（「写操作通道将在 Phase 2 开放，当前处于开发态 Dry-run 或需走审批流」）。

> **旧数据说明**：早期版本的桌面里有“桌面内草稿 `draftVersion`”，现已由设计会话取代并删除（`/design`、`/:id/redesign`、`/:id/draft`、`/:id/solidify` 均已移除）。存量 `.agentpod_desktops.json` 在 `DesktopStore` 加载时一次性归一化：丢弃 `draftVersion` 字段，并丢弃从未固化过的桌面（没有激活版本、无法运行，启动时在日志里提示数量）。

---

## 4. G-UI 设计、重设计与固化流水线（`server/desktopDesigner.ts`）

### 4.1 设计/重设计上下文组装
当用户在 `desktop_design` 设计态会话新建或点选某桌面「重设计」时，服务端在无状态接口 `/api/desktops/design-preview` 聚合以下上下文送给所选模型（默认 `escalation`）：
1. **真实 World 能力快照**：从 `getWorldRegistry()` 读取所有可用世界摘要与 `world_describe` 字段级明细（确保生成的 `AgentPodDesktop.invoke(...)` 操作 ID、参数名和返回字段名 100% 源自真实能力卡片，严禁臆造字段）。
   - 若工作区暂未配置 `.agentpod_worlds.json` 或没有已连接世界，模型需诚实告知用户并仅生成**明确标示「演示示例数据」的纯静态交互原型**（Manifest 为空或仅作结构示意），绝不伪造实时系统连线。
2. **记忆与 Taste 约束**：注入 `cognition.ts` 中已确认的工厂 `Memory`、核心 `Soul` 原则及 `html_ui` / `charts` 维度 `TasteRule`（高对比浅色工作台、零失效外链、零占位死按钮、图表量纲对齐）。
3. **L1 制造知识库摘要**：注入当前关联的术语词典（`glossary.ts` 已确认词条）及设计会话中挂载的 SOP/文档关键片段（`docParser.ts`）。
4. **基线增量上下文**：若传入 `baseVersion`（设计会话的某历史轮次）或绑定 `existingDesktop`（重设计会话），注入其当前 `html`、`manifest` 及用户修改意见，要求增量演进而非丢失原有有效绑定。

### 4.2 结构化输出与健康验证
模型返回严格 JSON（带容错解析与自动剥离代码块）：
- `name` / `description` / `category` / `summary`
- `manifest`（经过服务端 `verifyAndNormalizeManifest` 与真实 WorldRegistry 能力核验，自动标记每个操作真实的 `read | write` 属性与存在性警告）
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
- **G-UI 设计/重设计会话（`mode === 'desktop_design'`，`DesktopDesignSessionView`）**：点击工具栏「重设计」或「新建工作桌面」后打开设计会话标签页，通过 `/api/desktops/design-preview` 进行多轮无状态原型试跑（写操作 `/api/desktops/preview-invoke` 强制 Dry-run），满意后走 `DesktopSolidifyModal` 权限审查固化，并由用户选择归档或删除被替换的旧桌面。

### 5.3 跨桌面 Tab 联动与刷新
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
| `GET /api/desktops` | 列出所有活跃工作桌面摘要及个人历史库数量（`{ desktops, archivedCount }`） |
| `GET /api/desktops/archived` | 列出个人历史桌面归档库条目 |
| `GET /api/desktops/worlds` | 返回给设计器看的可用 World 能力摘要（只含标签、状态与操作元数据，不含连接凭据） |
| `POST /api/desktops/starter` | 一键生成引导示例桌面（优先直连真实 World，无 World 时生成示例联动双桌面） |
| `POST /api/desktops/design-preview` | **设计会话主入口**：无状态生成一轮桌面原型（不直接落盘，支持客户端 Abort 中断） |
| `POST /api/desktops/preview-invoke` | **设计原型预览调用**：强制服务端重校验 Manifest 并锁死 `mode: 'preview'`（写操作必走 Dry-run） |
| `POST /api/desktops/solidify-round` | 将设计会话某一轮原型正式固化上线（新建桌面或替换已有目标桌面，旧桌面可选 `archive \| delete`） |
| `GET /api/desktops/:id` | 获取单个桌面完整详情（激活版 HTML/Manifest；候选版本只存在于设计会话里，不在桌面上） |
| `POST /api/desktops/:id/archive` | 将桌面归档至个人历史桌面库 |
| `POST /api/desktops/:id/restore` | 从个人历史桌面库捞回恢复至活跃清单 |
| `PATCH /api/desktops/:id` | 重命名、置顶、修改描述或分类 |
| `DELETE /api/desktops/:id` | 彻底删除桌面（含从历史库永久清除） |
| `POST /api/desktops/:id/invoke` | 已固化桌面运行期桥接调用（校验身份 + 激活版本 Manifest 白名单 + WorldRegistry；固定运行态，不读请求体 `mode`） |

---

## 7. Phase 1 工程现状与验收覆盖

1. **共享类型与纯函数逻辑**（`src/shared/desktopTypes.ts`）：已完成 Manifest、DesignRound、TabKey、Bridge 协议类型与权限 Diff 计算、联动目标匹配、参数校验逻辑。
2. **服务端存储与门禁引擎**（`server/desktops.ts`, `server/desktopRoutes.ts`, `server/desktopDesigner.ts`, `server.ts`）：
   - 已实现 `.agentpod_desktops.json` 原子落盘（单激活版 + 个人归档库 + 引导示例）；
   - 已实现 `invokeDesktopOperation` / `invokeManifestOperation` 四重门禁与每桌面运行态 `ReferenceLedger`；
   - 已实现 G-UI 无状态设计/重设计流水线与 Manifest Diff 校验。
3. **前端工作区与沙箱桥接**（`src/components/DesktopWorkspace.tsx`, `src/components/DesktopCanvas.tsx`, `src/components/DesktopDesignSessionView.tsx`, `src/components/DesktopDesignRoundCard.tsx`, `src/components/DesktopDesignSetup.tsx`, `src/components/DesktopSolidifyModal.tsx`, `src/components/DesktopArchiveModal.tsx`, `src/components/DesktopRemoveModal.tsx`）：
   - 已实现多类型多标签页栏、来源/`as_of` 工具栏、设计会话内的 Dry-run 参数预览横幅、固化审查弹窗、个人历史归档库、设计会话分叉预览与桌面专属分析会话抽屉。
4. **左栏与主应用集成**（`src/components/ChatHistorySidebar.tsx`, `src/App.tsx`, `src/shared/types.ts`）：
   - 已上线左栏顶部「会话 | 工作桌面」切换，支持桌面清单、归档库入口与桌面专属历史会话；
   - 设计会话（`mode: 'desktop_design'`）支持持久化、分叉继续设计与固化上线。
5. **自动化测试覆盖**（`tests/desktops.test.ts`）：
   - 已覆盖单激活版本固化与替换归档/删除、个人历史库恢复、Manifest 白名单越权拦截、开发态与原型预览写操作 Dry-run 锁死、权限 Diff 计算、跨桌面联动匹配及端到端假 World 服务集成验证。
