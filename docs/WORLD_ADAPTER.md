# World Adapter：外部系统接入层（设计草案）

| 项目 | 内容 |
|---|---|
| 状态 | 草案 v0.1；接口骨架已落在 `server/world/`，尚未接入 Agent 工具与 HTTP |
| 范围 | 让 AgentPod 以统一方式**读取**任意外部系统（MES、ERP、工单、监控、仿真平台……），并为将来的**受控写入**预留契约 |
| 非目标 | 不在 AgentPod 内实现业务系统本身；不做案例/审批账本；不做仿真运行控制 |

## 1. 一句话原则

**AgentPod 只认"世界"这一个抽象：一个能被观察、可能能被订阅、更高档才可能被写入的外部系统。它是仿真的还是真实的，AgentPod 不区分、不关心。**

由此推出的设计约束：

- 契约里**没有** `simulated` / `production` 之类的字段，也不会按这个差别分支。来源如果想标注自己的性质，写进对象的 `state` 或 `source`，AgentPod 原样透传、不解释。
- 区别对待只依据**能力**（`accessMode`）：一个世界能做什么，由它声明的接入程度决定，而不是由它"是什么"决定。
- 要为"真实系统"加更严的保护（例如写入必须人工批准），靠的是 `writable` 档本身的规则（第 6 节），对所有可写世界一视同仁。

## 2. 架构

```mermaid
flowchart LR
  subgraph AgentPod
    T[Agent 工具 / DAG 节点 / HTTP]
    R[WorldRegistry\n能力拦截 · 游标绑定 · 结构校验 · 错误规整]
    T --> R
  end
  R --> B1[McpWorldBackend\n映射表 + McpToolCaller]
  R --> B2[其他后端\n如 HTTP / 数据库，后续]
  B1 -->|MCP stdio / HTTP| S1[MOM-MCP]
  B1 -->|MCP| S2[其他 MCP 服务]
```

分工：

| 组件 | 职责 | 文件 |
|---|---|---|
| 类型与契约 | 统一的请求、响应、能力、错误 | `server/world/types.ts`、`errors.ts` |
| `WorldBackend` | 每种接入方式实现一个，只负责"说话"：翻译请求与结果 | `backend.ts` |
| `McpWorldBackend` | 通用 MCP 后端，靠**映射表**接任意 MCP 系统，不写死某个系统 | `mcpBackend.ts` |
| `WorldRegistry` | 所有访问的唯一入口，统一做第 3 节的强制检查 | `registry.ts` |
| 结构校验 | 来源返回不符合契约一律拒收 | `validate.ts` |

## 3. Registry 的强制检查（后端不必重复）

每次调用按顺序检查，任何一步失败都不会触达后端：

1. **世界已注册**：未注册与无权一律 `ACCESS_DENIED`，不泄露"存在但无权"。
2. **参数合法**：`selection.type` 必填；`limit` 为 1～1000 的整数。
3. **能力分档**：`read_only` 世界调用 Subscribe → `UNSUPPORTED_CAPABILITY`；对象类型不在声明列表内 → `UNSUPPORTED_CAPABILITY`。
4. **游标归属**：对外游标是 `base64url({世界ID, 后端游标})`，用在别的世界上 → `ACCESS_DENIED`（先验游标，再碰后端）。
5. **来源返回校验**：形状不符 → `INVALID_SOURCE_RESPONSE`，不猜、不补默认值。
6. **异常规整**：其余异常统一为 `WORLD_UNAVAILABLE`，**不透传**来源原始文案（可能含凭据、参数），原异常只留在 `cause` 供服务端日志。

**来源失效时显式报错，不回退到旧数据、别的世界或任何模拟数据。**

## 4. 世界与能力

一个世界 = `worldId`（稳定标识）+ `label`（给人看的名字）+ 一个后端实例。

能力声明 `WorldCapabilities`：

| 字段 | 含义 |
|---|---|
| `accessMode` | 接入程度，见下表 |
| `objectTypes` | 可观测的对象类型；空数组表示后端不限定 |
| `eventKinds` | 可订阅的事件种类；`read_only` 时为空 |
| `snapshotConsistency` | `consistent`：快照与游标同一边界；`per_source`：各来源各自水位，断点后需重新 Observe |
| `actions` | 可用动作（类型、目标类型、参数 JSON Schema、完成条件白话描述）；非 `writable` 时为空 |

接入程度（能力上限，逐档向上包含）：

| 档位 | 能做 | 不能做 |
|---|---|---|
| `read_only` | Observe：按需读快照 | Subscribe；任何写入 |
| `evented` | Observe + Subscribe：按游标续读事件 | 任何写入 |
| `writable` | 以上 + Propose → 人工批准 → Execute → Confirm | 不设自动执行，见第 6 节 |

规则：`accessMode` 只由后端 / 站点配置声明，**模型与前端不能自行声明或提升**。能力只用于发现，每次调用 Registry 仍会重新校验；Registry 对能力声明缓存 60 秒。

## 5. 读契约

所有时间为 RFC 3339 UTC；游标、版本对客户端是**不透明字符串**。

### 5.1 Observe

请求：`selection {type, id?}`，可选 `limit`。
响应：`objects[]`、`asOf`、`cursor`（不支持续读时为 `null`）、`consistency`。

对象 `WorldObject`：`ref {type, id}`、`state`（来源字段原样透传，不做语义改写）、`observedAt`、可选 `objectVersion`（仅来源能给出可重新校验的版本时才有）、可选 `source`（人读来源名，仅展示）。

### 5.2 Subscribe（`evented` 及以上）

请求：`cursor`、可选 `limit`（默认 100）。短轮询，首版无长连接。
响应：`events[]`、`nextCursor`。

事件：`id`（世界内稳定）、`kind`、可选 `subject`、`occurredAt`、`payload`。

消费规则：

- **空页也返回 `nextCursor`**，消费者应用完事件后保存它。
- 事件可能重复交付：消费者**按 `id` 去重**，同一事件只应用一次。
- 游标过期（`CURSOR_EXPIRED`）→ 重新 Observe 取新游标。
- `per_source` 世界断点后，对应来源需重新 Observe，不能只靠续读。

## 6. 写契约（第二阶段，现仅预留类型）

只在 `writable` 世界开放，路径只有一条：

```
Agent 提出方案(Propose) → 人在授权入口批准 → 可信服务 Execute → Confirm 回查
```

约束：

1. **Agent 只能 Propose，不能 Execute。** 批准凭据 `approvalRef` 由人在授权入口产生；模型工具面里没有 Execute。
2. **提案不可变**：带 `actionDigest`（规范化动作数据的 SHA-256）与有效期。内容或前置条件任何变化都生成新提案，重新批准。
3. **幂等**：`Execute` 带 `idempotencyKey`，同键同载荷返回原执行，同键异载荷 `IDEMPOTENCY_CONFLICT`。
4. **状态**：`accepted → applied → confirmed`；`rejected`（确定无副作用）、`failed`（有明确失败证据）、`unknown`（无法判定，保留关联键待查证）。**超时与失联进入 `unknown`，不当作失败重发。**
5. **Confirm 以来源的权威证据为准**，不以"调用返回成功"为准。
6. 影响运行状态的高风险操作，AgentPod 只生成带证据与回滚方案的变更请求，由授权人在原系统执行；是否放开另行评审。

## 7. 错误码

| 码 | 含义 | 处理 |
|---|---|---|
| `INVALID_ARGUMENT` | 参数不合法 | 修正请求 |
| `ACCESS_DENIED` | 世界未注册 / 无权 / 游标不属于该世界 | 使用已授权的世界与游标 |
| `UNSUPPORTED_CAPABILITY` | 世界未声明该能力 | 换能力或换世界 |
| `CURSOR_EXPIRED` | 游标过期 | 重新 Observe |
| `WORLD_UNAVAILABLE` | 来源不可用 | 检查来源；不回退 |
| `INVALID_SOURCE_RESPONSE` | 来源返回不符合契约 | 修映射或来源 |
| `APPROVAL_INVALID` / `PRECONDITION_FAILED` / `IDEMPOTENCY_CONFLICT` | 写入阶段预留 | 第二阶段定义 |

## 8. MCP 接入

### 8.1 通用 MCP 后端

`McpWorldBackend(caller, config)`：

- `caller: McpToolCaller` 抽象一次工具调用（`callTool(name, args) → 结构化结果`），传输方式（stdio 子进程 / HTTP）在它背后，便于测试与替换。
- `config` 是**映射表**：Observe / Subscribe 各自对应对方的哪个工具（`tool`）、请求如何转参数（`toArgs`）、结果如何转回统一结构（`fromResult`）。对方本来就按本契约返回时，三项都可省略。
- 能力声明可直接写在配置里，也可映射到对方某个工具读取。
- 配置了 `subscribe` 才支持订阅；没配则该世界天然是 `read_only`。

示例（配置形状，非真实系统）：

```ts
new McpWorldBackend(caller, {
  capabilities: { accessMode: 'read_only', objectTypes: ['work_order'], eventKinds: [],
                  snapshotConsistency: 'per_source', actions: [] },
  observe: {
    tool: 'list_orders',
    toArgs: (r) => ({ max: r.limit ?? 50 }),
    fromResult: (raw) => toObserveResult(raw), // 把对方字段转成统一结构
  },
});
```

### 8.2 MOM-MCP 作为可选后端

MOM-MCP 只是众多 MCP 世界之一：

- 通过上述映射表接入，**不依赖其仓库、源码或其文档中的约定**；AgentPod 只依赖它在 MCP 上暴露的工具。
- 它是否可选由部署配置决定：不配置就不存在，AgentPod 其余功能不受影响。
- 受信的控制类工具（推进时间、注入故障等）**不进映射表**，因此永远不会出现在 Agent 工具面里。
- 具体映射（哪个工具对应 Observe / Subscribe，结果如何转换）待读取其实际工具清单后另写，**当前草案未包含**，避免凭印象编造。

## 9. 与 AgentPod 现有机制的衔接（待办）

| 项 | 方案 |
|---|---|
| Agent 工具 | 新增只读工具 `world_list`、`world_observe`、`world_poll`，经现有工具中心注册（可开关、可改描述），并走防重治理（`server/governance.ts`） |
| 执行层 | L1 Direct 保持不加载业务工具；世界工具只在 Native / Agent 层可用 |
| 配置 | 世界清单与映射放配置文件，凭据只经环境变量注入，不进仓库、不进日志、不进接口回包 |
| MCP stdio 传输 | 实现 `McpToolCaller`：子进程 + JSON-RPC（`initialize` → `notifications/initialized` → `tools/call`），带请求超时，stderr 不转发 |
| 事件消费 | 提供按 `event_id` 去重、先持久化再前移游标的消费辅助 |
| 前端 | 世界列表与只读观测面板，来源不可用时明确显示状态，不影响其他页面 |

## 10. 验收用例

| 编号 | 条件 | 当前 |
|---|---|---|
| WA-01 | 未注册世界、跨世界游标被拒，且后端调用数为零 | 已有测试 |
| WA-02 | `read_only` 世界订阅被拒，后端调用数为零 | 已有测试 |
| WA-03 | 对象类型不在声明列表内被拒 | 已有测试 |
| WA-04 | 来源返回坏结构 → `INVALID_SOURCE_RESPONSE` | 已有测试 |
| WA-05 | 来源故障 → `WORLD_UNAVAILABLE`，文案不含来源原始内容，不影响其他世界 | 已有测试 |
| WA-06 | 映射表的工具名、参数、结果转换生效 | 已有测试 |
| WA-07 | 事件重复交付只应用一次；空页推进游标；游标过期后可重新 Observe 恢复 | 待实现 |
| WA-08 | Agent 工具面无任何写入或控制类工具 | 待实现 |
| WA-09 | 真实 MCP 子进程端到端：Observe、Subscribe、进程退出后显式报错 | 待实现 |
| WA-10 | 写入全链：未批准不可执行、同键幂等、超时进入 `unknown` 并可回查 | 第二阶段 |

测试：`npx tsx --test tests/world.test.ts`。

## 11. 设计取舍说明

- **去掉"仿真/真实"标注**：与你的要求一致。代价是 AgentPod 本身无法提醒用户"当前看到的是模拟数据"；如果将来需要，应由来源通过 `state` / `source` 自行标注，而不是由 AgentPod 引入分支逻辑。
- **只读先行**：写入涉及授权身份、幂等与回查，等有明确的第一个写场景再定稿；现在只预留类型，避免过早固化。
- **能力分档借鉴自既有实践**，但本文自成一体，不引用也不依赖其他项目的文档或代码。
- **映射表而非适配器类**：新接一个 MCP 系统只写配置与两个转换函数；只有协议完全不同（非 MCP）时才需要新写 `WorldBackend`。
