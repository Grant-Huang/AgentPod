# 制造运营工作桌面（Operations Desktop）完整技术设计文档

| 项目 | 内容 |
|---|---|
| 对应需求规格 | `docs/OPERATIONS_DESKTOP_SPEC.md`（草案 v0.2） |
| 文档范围 | Phase 1 完整工程设计 + Phase 2 写通道/审批预留接口契约 |
| 关键模块 | `src/shared/desktopTypes.ts` · `server/desktops.ts` · `server/desktopRoutes.ts` · `server/desktopDesigner.ts` · `src/components/DesktopWorkspace.tsx` · `src/components/DesktopSolidifyModal.tsx` · `src/components/ChatHistorySidebar.tsx` |

---

## 1. 总体架构

制造运营工作桌面将 AgentPod 从「单线程对话窗口」扩展为「**左侧统一导航切换（会话 / 工作桌面）+ 右侧多标签确定性业务应用工作区**」的双模工作台。

```mermaid
flowchart LR
    subgraph Client["前端 React 19 (src/)"]
        SB["ChatHistorySidebar<br/>会话 | 工作桌面 切换<br/>桌面清单 + 桌面专属历史会话"]
        Tabs["DesktopWorkspace<br/>顶部多标签栏 + 头部微工具栏<br/>(来源/as_of/刷新/版本3+★/重设计/会话)"]
        IFrame["Sandboxed IFrame<br/>sandbox='allow-scripts'<br/>window.AgentPodDesktop SDK"]
        Chat["桌面内会话面板<br/>复用通用对话/G-UI 重设计<br/>共享 Memory/Soul/Taste & L1 知识"]
    end

    subgraph Server["服务端 Express (server/)"]
        DR["desktopRoutes.ts<br/>/api/desktops/*<br/>(AuthGate 守卫之内)"]
        DS["desktops.ts<br/>桌面元数据 & 3+★ 版本存储<br/>(.agentpod_desktops.json)"]
        DD["desktopDesigner.ts<br/>G-UI 设计/重设计引擎<br/>读 World 卡片 + Taste + L1 Glossary"]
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

每个版本（含未固化的预览草稿）都携带一份结构化 `DesktopManifest`，作为前端审查和服务端白名单拦截的**唯一权威契约**：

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

### 2.2 不可变版本快照与 `3 + ★` 保留策略

```ts
export interface DesktopVersion {
  id: string;
  versionNumber: number;       // 严格递增 v1, v2, v3...
  status: 'draft' | 'solidified';
  starred: boolean;            // 加星锁存：永不自动清理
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
  /** 当前运行态激活的已固化版本 ID */
  activeVersionId: string | null;
  /** 正在设计/重设计但尚未固化的草稿版本（与运行态严格隔离） */
  draftVersion: DesktopVersion | null;
  /** 历史已固化版本列表（按 3 + ★ 规则裁剪） */
  versions: DesktopVersion[];
  createdAt: string;
  updatedAt: string;
}
```

#### `3 + ★` 自动裁剪规则（`pruneDesktopVersions`）
每次新固化一个版本后，按如下确定性规则保留历史版本：
1. **必留项**：`activeVersionId` 指向的当前激活版本 + 所有 `starred === true` 的加星锁存版本；
2. **滚动配额（最近 3 个普通版本）**：在剩余 `starred === false` 的已固化版本中，按 `versionNumber` 降序保留前 **3** 个（若当前激活版本本身就是普通版本，它占这 3 个名额之一，保证非加星普通版本总量 ≤ 3）；
3. **其余最旧的未加星版本自动清理**。回退操作只移动 `activeVersionId` 指针，不删除任何高版本，也不计入新版本。

---

## 3. 安全隔离与受控 `postMessage` 桥接协议

### 3.1 Iframe 沙箱与宿主代理边界
- 固化桌面与预览态均渲染于 `<iframe sandbox="allow-scripts" srcDoc={wrappedHtml} />`。
- **绝不授予 `allow-same-origin`**：生成的 JS 位于独立 `null` origin 中，无法读取主站 `localStorage`、无法触发同源 Cookie 请求、无法访问宿主页 DOM。
- 宿主机向 `srcDoc` 头部注入轻量的 **`AgentPodDesktop` 运行时胶水脚本**（约 60 行纯 Vanilla JS），提供统一的异步调用与联动 API。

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

### 3.3 服务端三重门禁（`POST /api/desktops/:id/invoke`）
1. **身份门禁**：挂载于 `app.use('/api', auth.guard)` 之后，只有已认证用户可调用。
2. **模式与白名单门禁**：
   - **运行态（`mode: 'runtime'`）**：取 `desktop.activeVersionId` 对应版本的 `manifest.operations`，拒绝任何不在清单中的 `worldId / operationId`。
   - **开发态（`mode: 'preview'`）**：取 `desktop.draftVersion.manifest.operations`；**凡 `access === 'write'` 的操作在服务端强制返回 `{ ok: true, dryRun: true, payloadPreview: ... }`，绝不调用真实写后端**。
3. **WorldRegistry 策略与参数门禁**：
   - Phase 1 只放行 `observe / query / subscribe`，全部经 `getWorldRegistry()` 执行（受 `WorldPolicy` 收窄、`WorldCard` 参数校验、每桌面运行会话级 `ReferenceLedger` 约束）；
   - Phase 1 中若运行态收到 `write` 请求，明确返回 `UNSUPPORTED_CAPABILITY`（「写操作通道将在 Phase 2 开放，当前处于开发态 Dry-run 或需走审批流」）。

---

## 4. G-UI 设计、重设计与固化流水线（`server/desktopDesigner.ts`）

### 4.1 设计/重设计上下文组装
当用户在工作桌面模式新建桌面或点击「重新设计」时，服务端聚合以下上下文送给强推理/轻量模型：
1. **真实 World 能力快照**：从 `getWorldRegistry()` 读取所有可用世界摘要与 `world_describe` 字段级明细（确保生成的 `AgentPodDesktop.invoke(...)` 操作 ID、参数名和返回字段名 100% 源自真实能力卡片，严禁臆造字段）。
   - 若工作区暂未配置 `.agentpod_worlds.json` 或没有已连接世界，模型需诚实告知用户并仅生成**明确标示「演示示例数据」的纯静态交互原型**（Manifest 为空或仅作结构示意），绝不伪造实时系统连线。
2. **记忆与 Taste 约束**：注入 `cognition.ts` 中已确认的工厂 `Memory`、核心 `Soul` 原则及 `html_ui` / `charts` 维度 `TasteRule`（高对比浅色工作台、零失效外链、零占位死按钮、图表量纲对齐）。
3. **L1 制造知识库摘要**：注入当前关联的术语词典（`glossary.ts` 已确认词条）及桌面会话中加载的 SOP/文档关键片段（`docParser.ts`）。
4. **重设计增量上下文**：若是重设计，注入当前激活版本的 `html`、当前 `manifest` 及用户修改意见，要求增量演进而非丢失原有有效绑定。

### 4.2 结构化输出与健康验证
模型返回严格 JSON（带容错解析与自动剥离代码块）：
- `name` / `description` / `category` / `summary`
- `manifest`（经过服务端 `sanitizeAndVerifyManifest` 与真实 WorldRegistry 能力核验，自动标记每个操作真实的 `read | write` 属性与存在性警告）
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

### 5.2 桌面内嵌会话的双重职责
右侧工作区支持展开/收起「桌面内会话面板」：
- **分析模式**：带着当前桌面的绑定世界、最近一次观测到的 `as_of` / 摘要上下文与 L1 词典，直接用现有 `/api/chat/stream`（Direct-first 三级执行 + World 工具）问答、做精益/6-Sigma 诊断；
- **重设计模式**（或直接输入“修改页面/加筛选/加图表”并点「G-UI 重设计」）：调用 `POST /api/desktops/:id/redesign` 生成新的 `draftVersion`，即时在主画布进入**开发态预览**，用户可试跑检查后点「确认固化」覆盖激活（同时保留 `3 + ★` 历史以便秒级回退）。

### 5.3 跨桌面 Tab 联动与刷新
- 右侧顶部多标签栏维护 `openDesktopTabs: Array<{ desktopId: string; params?: Record<string, string|number|boolean>; sourceDesktopId?: string; dirtyWorldIds?: string[] }>`。
- 源桌面调用 `AgentPodDesktop.navigate(...)` 后：
  1. 宿主机校验 `params` 只含标量键值；
  2. 匹配目标桌面（`targetDesktopId` 优先，其次按 `intent` 与 `acceptsParams` 匹配；多个候选弹窗选择）；
  3. 激活或新建目标 Tab，向目标 `iframe` 发送 `{ type: 'agentpod:params_changed', params }`（避免重载整个 iframe）；
  4. 在 Phase 2 写操作或模拟触发 `world_mutated` 时，标记相关 `worldId` 关联的其它打开 Tab，切回时自动向对应 `iframe` 发送 `{ type: 'agentpod:refresh' }`。

---

## 6. 后端接口清单（`server/desktopRoutes.ts`）

| 方法与路径 | 说明 |
|---|---|
| `GET /api/desktops` | 列出所有工作桌面（含当前激活版本信息、是否有未固化草稿、关联世界可用状态） |
| `GET /api/desktops/worlds` | 返回给桌面设计器与创建向导看的可用 World 能力摘要（只含标签、状态与操作元数据，不含连接凭据） |
| `GET /api/desktops/:id` | 获取单个桌面详情（激活版 HTML/Manifest、草稿版本、`3+★` 历史版本列表） |
| `POST /api/desktops/design` | 新建或由自然语言指令调用 G-UI 设计生成新桌面（直接生成 `draftVersion`；可选直接一键固化只读看板） |
| `POST /api/desktops/:id/redesign` | 基于当前桌面版本与用户修改指令生成新的 `draftVersion`（进入开发态预览） |
| `PUT /api/desktops/:id/draft` | 更新草稿元数据或手工微调草稿代码（仅作用于 `draftVersion`） |
| `POST /api/desktops/:id/solidify` | 确认固化当前 `draftVersion` 为正式 `vN` 并设为激活版本，按 `3 + ★` 规则裁剪旧版本 |
| `DELETE /api/desktops/:id/draft` | 放弃未固化的重设计草稿，回到当前激活运行态 |
| `POST /api/desktops/:id/versions/:versionId/rollback` | 0 秒回退激活指针到指定历史版本（不删除高版本） |
| `PATCH /api/desktops/:id/versions/:versionId/star` | 切换历史版本「加星（★）锁存」状态 |
| `PATCH /api/desktops/:id` | 重命名、置顶、修改关联 DAG/Skill 或联动声明 |
| `DELETE /api/desktops/:id` | 删除桌面 |
| `POST /api/desktops/:id/invoke` | 固化/预览桌面运行期桥接调用（校验身份 + Manifest 白名单 + 开发/运行态 + WorldRegistry） |

---

## 7. Phase 1 工程拆解与验收标准

1. **共享类型与版本状态机**（`src/shared/desktopTypes.ts`）：完成 Manifest、Version、Bridge 协议类型与纯函数版 `3 + ★` 版本裁剪、权限 Diff 计算、联动目标匹配、参数校验逻辑。
2. **服务端存储与门禁引擎**（`server/desktops.ts`, `server/desktopRoutes.ts`, `server/desktopDesigner.ts`, `server.ts`）：
   - 实现 `.agentpod_desktops.json` 原子落盘（含启动内置示例模板或空白即用支持，及默认预置 1 个可直接体验的「制造运营总览」示例桌面仅在无外部世界时作引导，或按真实 World 实时连接）；
   - 实现 `invokeDesktopOperation` 三重门禁与每桌面运行态 `ReferenceLedger`；
   - 实现 G-UI 设计/重设计流水线与权限审查 Diff 生成。
3. **前端工作区与沙箱桥接**（`src/components/DesktopWorkspace.tsx`, `src/components/DesktopCanvas.tsx`, `src/components/DesktopSolidifyModal.tsx`, `src/components/DesktopCreateModal.tsx`）：
   - 实现多标签页栏、来源/`as_of` 工具栏、开发态 Dry-run 参数预览横幅、固化审查弹窗、`3 + ★` 版本抽屉/下拉菜单、桌面内嵌分析与重设计会话面板。
4. **左栏与主应用集成**（`src/components/ChatHistorySidebar.tsx`, `src/App.tsx`, `src/shared/types.ts`）：
   - 点亮左栏顶部「工作桌面」模式，展示桌面列表与桌面专属历史会话；
   - 右侧在「工作桌面模式」与「通用会话模式」间无缝切换，彼此状态独立持久化。
5. **测试验证**：
   - 单元测试覆盖 `3 + ★` 版本保留与回退、Manifest 白名单越权拦截、开发态写操作 Dry-run 锁死、权限 Diff 计算与跨桌面联动匹配；
   - HTTP 集成测试覆盖 `/api/desktops/*` 全生命周期与真实 `WorldRegistry`（内存模拟/MCP 协议测试桩）调用链；
   - 全量 `tsc --noEmit`、`npm run build` 及既有测试回归通过。
