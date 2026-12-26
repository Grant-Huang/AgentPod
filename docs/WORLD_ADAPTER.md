# World Client / World Registry：外部系统接入

| 项目 | 内容 |
|---|---|
| 状态 | **第一阶段（含 v1.1/v1.2 只读能力卡片、GapLedger、HTTP 接口与设置页 UI）已实现**；**AgentPod 只说 World Protocol（见 [WORLD_PROTOCOL.md](WORLD_PROTOCOL.md)），系统异构性由世界服务（如 MOM-MCP）屏蔽**；参见 [WORLD_CARD_V1_1.md](WORLD_CARD_V1_1.md)、[WORLD_CARD_V1_2.md](WORLD_CARD_V1_2.md) 与 [WORLD_GAP_LEDGER.md](WORLD_GAP_LEDGER.md) |
| 范围 | 让 AgentPod 以统一方式**读取**任意外部系统（MES、ERP、工单、监控、仿真平台……），并为将来的**受控写入**预留契约 |
| 非目标 | 不在 AgentPod 内实现业务系统本身；不做案例/审批账本；不做仿真运行控制 |

## 1. 一句话原则

**AgentPod 只认"世界"这一个抽象：一个能被观察、可能能被订阅、更高档才可能被写入的外部系统。它是仿真的还是真实的，AgentPod 不区分、不关心。**

由此推出的设计约束：

- 契约里**没有** `simulated` / `production` 之类的字段，也不会按这个差别分支。来源如果想标注自己的性质，写进对象的 `state` 或 `source`，AgentPod 原样透传、不解释。
- 区别对待只依据**能力**（`accessMode`）：一个世界能做什么，由它声明的接入程度决定，而不是由它"是什么"决定。
- 要为"真实系统"加更严的保护（例如写入必须人工批准），靠的是 `writable` 档本身的规则（第 6 节），对所有可写世界一视同仁。

### 1.1 与世界服务的分工（v0.4 起）

AgentPod 与外部系统之间隔着一层**世界服务**（如 MOM-MCP），两边用 [World Protocol](WORLD_PROTOCOL.md) 通信：

- **世界服务**消化一切异构：连哪个系统、选哪个运行、字段与状态如何统一、事件 ID 如何构造、鉴权如何做。
- **AgentPod 不认识任何具体系统**：客户端里没有系统专属的工具名、字段映射或 ID；换一个后端系统，AgentPod 不改一行代码。
- 服务端是否合规，用一致性检查工具验证（见协议文档 §7），不合规的不接入。

## 2. 架构

```mermaid
flowchart LR
  subgraph AgentPod
    T[Agent 工具 / 桌面 / HTTP]
    R[WorldRegistry\n能力拦截 · 游标绑定 · 结构校验 · 错误规整]
    T --> R
    R --> C[McpWorldClient\nWorld Protocol 客户端]
  end
  C -->|stdio 或 HTTP| S1[World Adapter / MOM-MCP\n内部屏蔽 Odoo / OpenMES / 仿真等异构]
  C -->|McpStdioCaller| S2[其他世界服务]
```

分工：

| 组件 | 职责 | 文件 |
|---|---|---|
| 类型与契约 | 统一的请求、响应、能力、错误 | `server/world/types.ts`、`errors.ts` |
| `WorldBackend` | Registry 使用的协议后端接口，生产由 World Client 实现 | `backend.ts` |
| `McpWorldClient` | **标准路径**：World Protocol 客户端，不含任何具体系统的知识 | `protocolClient.ts`、`wire.ts` |
| `McpToolCaller` | stdio / HTTP 共用的 MCP 传输接口 | `mcpCommon.ts` |
| 一致性检查 | 验证一个世界服务是否合规 | `conformance.ts`、`conformance-cli.ts` |
| `WorldRegistry` | 所有访问的唯一入口，统一做第 3 节的强制检查 | `registry.ts` |
| 结构校验 | 来源返回不符合契约一律拒收 | `validate.ts` |
| `McpStdioCaller` | MCP stdio 传输（子进程 + JSON-RPC 行协议） | `stdioCaller.ts` |
| `McpHttpCaller` | MCP Streamable HTTP 传输（连远端服务，令牌走环境变量） | `httpCaller.ts` |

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
响应：`objects[]`、`asOf`、`cursor`（不支持续读时为 `null`）、`consistency`、可选 `clock`。

对象 `WorldObject`：`ref {type, id}`、`state`（来源字段原样透传，不做语义改写）、`observedAt`、可选 `objectVersion`（仅来源能给出可重新校验的版本时才有）、可选 `source`（人读来源名，仅展示）。

### 5.2 Subscribe（`evented` 及以上）

请求：`cursor`、可选 `limit`（默认 100）。短轮询，首版无长连接。
响应：`events[]`、`nextCursor`。

事件：`id`（世界内稳定）、`kind`、可选 `subject`、可选 `occurredAt`（来源报告的 UTC 时间）、可选 `clock`（来源自带的时钟读数，单位由来源定）、`payload`。来源只有自己的时钟（如虚拟分钟）时只填 `clock`，**不伪造 UTC 时间**。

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

### 8.0 标准路径：World Protocol 客户端

`McpWorldClient(caller)`：把 `world.describe` / `world.observe` / `world.subscribe` / `world.query` 四个协议工具接成一个 `WorldBackend`。线上 snake_case 与内部 camelCase 的转换、版本校验、错误码映射都在 `wire.ts`：

- `state` / `payload` / `parameters_schema` 原样透传，不改键名；
- 服务端回包的 `message` **不转发**，只用错误码；
- 回包版本不受支持、缺字段、用了驼峰字段，一律 `INVALID_SOURCE_RESPONSE`。

配置 `type: "mcp-world"` 即用此路径，**不需要 `runId`**：选哪个世界/运行由服务端的启动参数决定。

### 8.1 通用 MCP 仅供诊断

普通 MCP 可只读枚举工具、资源和提示，生成评估报告，不能注册为正式业务来源。新厂商的字段、状态、授权和运行绑定由外部 World Adapter / World Service（例如 MOM-MCP）实现。AgentPod 只登记 `mcp-world`，通过一致性检查验证。AgentPod 可以对已取得的快照做本地班次产能试算。DES 推进、重置、运行选择和实验编排均留在 MOM-MCP。

### 8.2 stdio 传输（`McpStdioCaller`）

把一个 MCP 服务作为子进程启动，每行一条 JSON-RPC：`initialize` → `notifications/initialized` → `tools/call`，业务结果取 `structuredContent`。

- **环境隔离**：子进程只拿到 `PATH`、`HOME` 和调用方显式传入的变量，**不继承** AgentPod 自身环境（里面有各模型厂商的 API Key）。
- **stderr 丢弃**，错误文案不含调用参数与对方原始 message。
- 每次请求有超时（默认 15 秒）；子进程退出或超时后，等待中的请求全部失败为 `WORLD_UNAVAILABLE`，此后的请求**立即失败**。传输层同一次尝试内不重试、不回退。Registry 对只读调用另有共享预算：鉴权失败立即停止，限流或短暂不可用最多再试两次。
- `isError` 或缺少 `structuredContent` 分别映射为 `WORLD_UNAVAILABLE` / `INVALID_SOURCE_RESPONSE`。
- 对方业务失败（`structuredContent.ok === false`）不在传输层判断，由各后端按对方错误码映射。

### 8.2a Streamable HTTP 传输（`McpHttpCaller`）

连接一个部署在别处的 MCP 服务（如 MOM-MCP 的 `/MCP` 端点）。**凭据留在服务端，AgentPod 只持有一枚访问令牌**，不再把对方当本机子进程。流程与 stdio 相同（`initialize` → `notifications/initialized` → `tools/call`，结果取 `structuredContent`，解析逻辑两种传输共用，见 `mcpCommon.ts`）。

- **两种服务端都支持**：无会话直接回 JSON（MOM-MCP 的 `/MCP` 就是这种）；以及回 `Mcp-Session-Id`、响应为 `text/event-stream` 的有会话服务（握手后每个请求带会话标识，关闭时发 `DELETE`）。SSE 取到对应回复就停止读取，不等对方关流。
- **请求头**：`Authorization: Bearer <令牌>`；`Accept` 同时声明 `application/json, text/event-stream`（少一种有的服务端会回 406）；握手后带 `MCP-Protocol-Version`。**不发送 `Origin`**：机器对机器的服务端会拒绝带 `Origin` 的请求。
- **协议版本**：提出 `2025-11-25`，接受 `2025-11-25` 和 `2025-06-18`；对方回其他版本则握手失败。
- **令牌不外泄**（令牌是唯一凭据）：只放 `Authorization` 头；不进 URL、日志或任何错误文案；令牌只允许可见 ASCII（防请求头注入）；**不跟随重定向**，令牌不会被转发到别的地址。
- **地址规则**（配置校验与连接共用 `checkWorldUrl`）：非本机地址必须 `https`，本机回环可用 `http`；`url` 里不允许用户名密码、查询串、片段，防止把密钥写进地址。
- **有界**：单次请求超时（默认 15 秒）、单个响应上限（默认 4 MiB）。超时、断网、非 2xx 统一为 `WORLD_UNAVAILABLE`（文案只有固定说明或状态码，不带对方地址和原始错误）；**连接失败会按底层原因归成固定短语**（`describeConnectFailure`：被 Fetch 规范禁用的端口、拒绝连接、域名解析失败、网络不可达、连接被中断、连接超时、证书校验失败、重定向被拒绝，认不出的写“原因未知”），短语是写死的、不拼入任何原始信息，设置页的连接测试也会带上它；通道失败后上层丢弃连接，**下一次尝试才重新握手**。传输层同一次尝试内不重试、不回退；Registry 的只读预算可以在总时限内再发起有限次尝试。
- 对方业务结果（如 `NOT_VISIBLE`）是 `structuredContent` 里的内容，不在传输层判断。

### 8.3 接入 MOM-MCP

MOM-MCP 只是众多 MCP 世界之一，通过 MCP 协议接入，**不依赖其仓库、源码或其文档约定**；不配置就不存在，AgentPod 其余功能不受影响。

MOM-MCP 自己实现了 World Protocol（[MOM-MCP#271](https://github.com/Grant-Huang/MOM-MCP/pull/271)，已合并）。`mes` 业务域的标准入口是它的统一子命令 `mes-world`（见 §8.3a）。它在服务端内部屏蔽 Odoo、OpenMES、仿真等异构，AgentPod 侧用的就是 §8.0 的标准协议客户端，配置里没有任何 MOM 专属字段。AgentPod 里没有任何 MOM-MCP 专用的翻译代码。

对它的了解只有协议本身加下面这些**服务端当前能力**（来自其协议文档，非 AgentPod 缺陷）：

- 能读到哪些对象与查询，以世界卡片为准，不在本文里列清单：`mes-world` 的清单见 §8.3a。
- 运行在服务端启动时绑定，换运行要重启对应进程（改配置的 `args` 并重启 AgentPod）。
- 事件游标对客户端不透明；服务端已在内部绕开其网关 `read_events` 的 `after ≤ 10000` 限制，越界或无效游标统一返回 `CURSOR_EXPIRED`。
- 裸 `stdio --world-protocol` 开发入口的事件只带虚拟分钟，`occurredAt` 缺省、`clock` 有值。绑定运行的 `mes-world`、`world-adapter` 由来源按冻结起点换算，事件带 `occurredAt`。
- 未验证：与生产站点绑定的运行（`--production-site`）组合使用的路径。

### 8.3a 统一入口 `mes-world`：`mes` 业务域的标准接法

**这一节写的是 MOM-MCP 当前提供的东西，来自它的仓库文档和源码（`master` 提交 `ad46c98`，2026-12-17），我没有在本机运行过它。** 它仍在开发，依赖前请重新核对其最新提交（[MOM-MCP#402](https://github.com/Grant-Huang/MOM-MCP/issues/402)、[#403](https://github.com/Grant-Huang/MOM-MCP/pull/403)、[#406](https://github.com/Grant-Huang/MOM-MCP/issues/406)、[#408](https://github.com/Grant-Huang/MOM-MCP/issues/408)、[#409](https://github.com/Grant-Huang/MOM-MCP/issues/409)）。

**它是什么**：MOM-MCP 的一个子命令 `mom-mcp mes-world`，对外只露**一个** `mes` 业务域世界、一条连接，只读部署方在启动参数里绑定的**一个运行**（一个站点、一个运行）。绑哪个由部署方决定，不是客户端选。这个子命令以前还能选「授权快照」作来源，已在 [MOM-MCP#408](https://github.com/Grant-Huang/MOM-MCP/issues/408) 去掉：它现在没有 `--snapshot`，只有绑定运行（我在其 `src/main.rs` 的 `MesWorld` 参数里核对过）。这和 AgentPod 的规则（同一业务域同一时刻只有一个来源，见 §9.1 与[设计宪章](DESIGN_CHARTER.md)第 7 条）一致：AgentPod 不去拼合来源，也不看对面是仿真还是真实系统。

**启动参数与时间基**：

| 项 | 内容 |
|---|---|
| 数据与运行 | `mes-world --db <运行库> --world-run <运行标识>` |
| 站点 | `--production-site <站点> --production-settings-db <站点设置库>`（可选 `--production-start`）；站点须与运行创建时冻结的设置一致 |
| 时间基 | 回包 `time_base` 为 `rfc3339`：查询参数和返回的时刻都带站点时区偏移，仿真与实时来源写法相同（[MOM-MCP#581](https://github.com/Grant-Huang/MOM-MCP/pull/581)，与本仓配套部署）。绑定的 `time_basis.mode` 仍为 `run_virtual_minute`，`time_context.kind` 为 `run`，用来标明这是仿真 |
| 传输 | 默认 stdio；加 `--http-listen` 等参数后提供 Streamable HTTP（见下） |

**AgentPod 里的配置**（本机子进程；路径与运行标识按部署填）：

```json
{
  "worlds": [
    {
      "id": "mes",
      "label": "制造执行",
      "type": "mcp-world",
      "domain": "mes",
      "command": "/path/to/mom-mcp",
      "args": [
        "mes-world",
        "--db", "/srv/mom-mcp/runs.sqlite3",
        "--world-run", "<运行标识>",
        "--production-site", "<站点>",
        "--production-settings-db", "/srv/mom-mcp/site-settings.sqlite3"
      ]
    }
  ]
}
```

远程（Streamable HTTP）用 `url` 和 `tokenEnv` 代替 `command` / `args`，二者只能选一种（§9.1）：

```json
{
  "worlds": [
    {
      "id": "mes",
      "label": "制造执行",
      "type": "mcp-world",
      "domain": "mes",
      "url": "https://<部署域名>/mcp",
      "tokenEnv": "MOM_MCP_TOKEN"
    }
  ]
}
```

- 配置里没有任何 MOM 专属字段；`domain` 可省略，业务域以卡片为准。
- 想开放更多桌面读取（设备、质量、仓库、计划、精益）时，由**受信的部署方**在 `args` 里加对应开关：`--world-equipment-analysis`、`--world-quality-analysis`、`--world-warehouse-analysis`、`--world-planning-analysis`、`--world-lean-analysis`。这些开关在 MOM-MCP 一侧要求同时给了 `--db`。
- 运行在启动时绑定，要换运行就改 `args` 并重启对应进程；要换整个数据来源，是**切换外部来源**，属于运维动作，部署后被 `AGENTPOD_WORLD_LOCK` 锁住（§9.2a）。
- Odoo 的 ERP 读取不在 `mes-world` 里，是 MOM-MCP 的另一个子命令 `odoo-world-stdio`（`--url`、`--database`、`--company-id`，可用 `--world-domain mes|erp` 声明身份）。同一个外部系统以两个身份接入见 §9.1「同一个外部系统可以用两个身份接入」一条；我只核对了这个子命令存在，没有核对它的操作清单。

**远程入口（Streamable HTTP）**：

- **服务端**：在同一条 `mes-world` 命令上加 `--http-listen 127.0.0.1:<端口> --http-token-file <私有令牌文件>`；`--http-host <部署域名>` 可额外放行代理转发的 Host。端点只监听回环，由部署方的 TLS 代理只发布 `/mcp` 和 `/MCP`。
- **令牌**：专用的 64 位十六进制令牌，逐请求校验 Bearer；缺失与错误回同一个 401。带 `Origin` 的请求回 403，AgentPod 本来就不发 `Origin`（§8.2a）。AgentPod 一侧令牌值放 `tokenEnv` 指向的环境变量。
- **无状态**：不发 `Mcp-Session-Id`；AgentPod 的 HTTP 调用器两种服务端都支持（§8.2a）。
- **请求体上限 8192 字节**，超限回 413。AgentPod 会把非 2xx 一律当作来源不可用（§8.2a 的统一处理）；413 具体显示成什么是我从这条推出来的，没有验证。
- 与 stdio 共用同样的运行绑定、v1.2 卡片、命名查询和时间基。
- 一致性检查：`MOM_MCP_TOKEN=… npx tsx server/world/conformance-cli.ts --url <地址> --token-env MOM_MCP_TOKEN`（§9.1）。

**操作与未接入**：卡片列出 28 项操作（基础 10 项加 18 项桌面读取）。桌面开关没开，或缺少冻结场景前提（例如班次产能要先登记 `analysis_plan.shift_capacity`）的操作，在卡片里保留并标 `not_connected`（原因 `source_lacks_capability`），直接调用返回 `UNSUPPORTED_CAPABILITY`。模型和桌面设计器都能看到这个状态，所以会如实说「这类数据没接入」，不会去猜。引用（工单查找给出的 `reference`）只在产生它的绑定运行里有效：按数据库路径和运行编号确定，重启后仍绑定同一数据库和运行就还能用；跨运行引用返回 `INVALID_ARGUMENT`。

**当前状态与没验证到的部分**：

- **班次产能**：MOM-MCP 已把它接进 `mes-world`（[#408](https://github.com/Grant-Huang/MOM-MCP/issues/408)）：有已登记的班次产能计划时 `mes.production.read_shift_capacity_snapshot` 才启用，没登记就是 `not_connected`。依赖它的班次产能试算卡原则上可以走 `mes-world` 了，**我没有在 `mes-world` 上验证过**。
- **公网入口**：公网地址 `https://mom-mcp.inkpath.cc/mcp` 由哪个入口在服务取决于部署，本仓库不核对，设置页也不预填它。部署侧回报（[#183](https://github.com/Grant-Huang/AgentPod/issues/183)）该域名现在是 `mes-world` 的 HTTP 形态，绑定的是复测运行。

## 9. 与 AgentPod 的衔接

### 9.1 配置：`.agentpod_worlds.json`

放在服务工作目录，已加入 `.gitignore`（凭据不进仓库）。**没有这个文件 = 没有任何世界**：world 工具不会出现在模型工具面里，AgentPod 其余功能完全不受影响。配置有误时服务照常启动，只在日志里警告，并按"没有世界"处理。

```json
{
  "worlds": [
    {
      "id": "mes",
      "label": "制造运营",
      "type": "mcp-world",
      "domain": "mes",
      "command": "/path/to/world-server",
      "args": ["stdio", "--world"],
      "env": { "SOME_VAR": "literal" },
      "envFromHost": ["SOME_SECRET"]
    }
  ]
}
```

远端服务用 `url` 代替 `command` / `args` / `env` / `envFromHost`，**二者只能选一种**：

```json
{
  "worlds": [
    {
      "id": "mes",
      "label": "制造运营",
      "type": "mcp-world",
      "domain": "mes",
      "url": "https://mom-mcp.inkpath.cc/mcp",
      "tokenEnv": "MOM_MCP_TOKEN"
    }
  ]
}
```

- **`tokenEnv` 优先读取环境变量，其次读取受保护的令牌文件**；配置文件里写 `token` 会被拒绝（配置文件可能被备份或误提交）。两处均未设置时该世界当次调用报 `WORLD_UNAVAILABLE`，不会发出任何请求。
- **同名 `tokenEnv` 共享同一个令牌值**：令牌按变量名取（先环境变量，再设置页写入的运行时令牌文件）。两个世界指向不同的令牌后端时，**必须用不同的变量名**，否则切换目标后必然 401。
- **令牌首尾空白会被自动去掉**（从 `.env` 或文档复制时常带尾随换行或空格；环境变量、运行时令牌文件、设置页发现都经同一处裁剪）。夹在中间的空白、非 ASCII 和控制字符仍然拒绝，因为令牌会进请求头；拒绝时的说明按原因区分（空值 / 含空白 / 含非 ASCII），**不回显令牌内容**。
- **来源拒绝时 401 与 403 是两句不同的说明**，处置不同：
  - `HTTP 401`：来源不认令牌值。核对 `tokenEnv` 指向的值与目标来源一致。
  - `HTTP 403`：**不是令牌值的问题**（令牌错时来源回 401）。AgentPod 作为服务到服务的客户端不发 `Origin` 头，所以 403 多半是来源端或中间代理的访问防护，例如来源的 Host 白名单不含你配置的域名，或网关 / WAF 的拦截规则。来源回包里的具体原因按 §3 的「异常规整」约定不透传，所以说明里只列方向，要看具体原因请查来源端日志。
- 配置是服务端本机文件。设置页可以：展示和测试连接、在「接入外部世界」里探测一个入口、确认后写入它对应的那一个世界、**断开 / 重新连接 / 切换**已配置的世界（见 §9.2a）；不能在页面里改写或删除已有条目。响应里也不出现 `url`、令牌或环境变量名。
- 对一个远端服务跑一致性检查：`MOM_MCP_TOKEN=… npx tsx server/world/conformance-cli.ts --url https://mom-mcp.inkpath.cc/mcp --token-env MOM_MCP_TOKEN`（令牌只从环境变量读，不接受命令行传入）。
- 接 MOM-MCP 的本机进程时 `args` 从 `"mes-world"` 开始，写法见 §8.3a：运行在服务端启动参数里绑定，AgentPod 配置里没有 `runId`。
- `env` 放字面值（不要放密钥）；密钥用 `envFromHost` 按名字从 AgentPod 自身环境传给子进程，其余环境变量一律不传。
- 服务端说 World Protocol，选哪个世界/运行由服务端自己的启动参数决定，AgentPod 配置里**没有 runId**。
- `type` 目前只有 `"mcp-world"`。
- 接入新服务前先跑一致性检查（协议文档 §7）。
- **`domain`（详细卡片可省略）：声明这条连接属于哪个业务域**，取值 `mes` / `erp` / `scm` / `crm` / `qms` / `wms` / `plm` / `other`（目录在 `src/shared/worldDomains.ts`）。作用：
  - 基础卡片必须由管理员声明域。缺域只允许诊断，模型、桌面和直接业务调用均拒绝。补齐后刷新，已有同域来源时先确认切换。
  - 有详细卡片的世界以卡片的 `domain.id` 为准；配置与卡片不一致时，**这个世界被拒绝使用**（设置页显示两边各说了什么），不会静默选一个。
  - `other` 表示不属于上面任何一类，不参加重复检查。
  - 不根据地址、系统名或世界 ID 推断业务域，也不默认填 `other`。
- **同一个外部系统可以用两个身份接入**：重复检查按业务域，不按外部系统。例如 Odoo 既是 ERP 又承担 MES，就配两条连接，一条 `"domain": "erp"`、一条 `"domain": "mes"`，两条都正常；若两条都写 `mes` 则全部拒绝。注意这是 AgentPod 一侧的规则；同一个外部系统能否同时发布两种身份的数据，由 MOM-MCP 一侧决定，AgentPod 没有验证过。

**多个世界并存时怎么判定**（同一业务域、同一运行、同一外部系统）

AgentPod 只按**业务域**判断两个世界能否并存，不看外部系统，也不看运行 ID：

| 情况 | AgentPod 的判定 | 怎么处理 |
| :-- | :-- | :-- |
| 两个已连接的世界声明同一业务域（卡片的 `domain.id` 或配置的 `domain`） | 两个世界**一律拒绝使用**：设置页总览标“业务域冲突”，设计会话里同样不可用，说明里点名业务域和冲突的世界；业务调用返回 `ACCESS_DENIED`，不碰后端 | 同一业务域同一时刻只绑定一个外部来源。多配的来源在设置页断开作备用，需要时切换（见下）；不存在“只读对照源”这种例外 |
| 同域两个来源都已连接，其中一个**离线** | 离线的仍占着业务域，另一个**不会自动顶上**，照样拒绝；说明里点名哪个离线 | 等它恢复，或在设置页断开离线的那个（或切换）。离线来源的业务域取自配置的 `domain`，没写就用上次读到的卡片（记在策略文件 `domains`）；从没连上过又没写 `domain` 的无从判断，建议都写上 |
| 业务域不同 | 正常并存，互不影响 | 同一个外部系统、甚至同一个 MOM-MCP 运行，只要业务域不同都可以 |
| 两个世界绑定了**同一个运行 ID** | **AgentPod 不检查**。AgentPod 配置里没有 `runId`，运行由 MOM-MCP 的启动参数绑定，AgentPod 看不到它。是否冲突只取决于这两个世界声明的业务域 | 同一运行被两个世界以不同入口（例如快照与分析场景）接入时，如果两者声明了同一业务域就会冲突；部署时先决定谁是权威来源 |
| 基础卡片、没写 `domain` | 仅可诊断，业务调用返回 `ACCESS_DENIED` | 补齐 `domain` 后刷新或重新探测接入 |
| 配置的 `domain` 与卡片的 `domain.id` 不一致 | 该世界被拒绝使用，说明里写明两边各说了什么 | 改正配置或确认接的是不是想要的系统 |

- **设置页和设计会话口径一致**：设计会话的世界清单直接取自设置页同一个总览结果（`server/desktopDesigner.ts` 的 `listDesktopWorldOptions` 调用 `reg.overview()`），不会出现“设置页显示正常、设计会话却被禁用”的两套口径。`tests/desktop-world-conflict-status.test.ts` 固定了这个行为。
- **已固化桌面受影响时的表现**：世界因业务域冲突（或服务不可用、已不在配置中）被拒绝后，**已经固化的桌面**里绑定了该世界的数据面板，运行态调用仍返回 HTTP 403（`ACCESS_DENIED`）——拦截行为不变。但桌面列表接口 `GET /api/desktops` 的摘要会带 `affectedWorlds`（世界名与固定说明），桌面顶部显示提示条（F-DSK-21，issue #121）。读世界总览最多等 3 秒，超时或失败就不标注，不影响桌面列表。替换来源前，设置页会列出绑定旧来源的桌面。
- **配置文件自动探测与网页端统一接入 / 探测**：
  - 支持环境变量 `AGENTPOD_WORLDS_FILE` 指定路径；未设置时按当前目录、`config/`、上级目录、应用根目录、`/data`、`/srv/agentpod` 顺序自动探测 `.agentpod_worlds.json`，设置页「外部世界」顶部直接展示当前定位到的文件路径与来源。
  - 设置页顶部提供统一的「接入 / 探测外部系统」入口（不预填任何具体系统的地址或令牌变量名；令牌可直接粘贴，或填写存放它的环境变量名；调用 `POST /api/world/probe`，同时保留 `POST /api/world/mcp/discover`）：
    - 若目标地址识别为 **MOM-MCP / World Protocol**，系统通过 `world.describe` 读取这个入口的世界卡片（一个入口对应一个世界，没有“多世界目录”约定），核对业务域后写入定位到的 `.agentpod_worlds.json`（只保存 HTTPS / 本机回环 URL 与按需填写或生成的 `tokenEnv`，无令牌服务不强写占位 `tokenEnv`；可选令牌存放在同目录 `.agentpod_world_tokens.json`，权限 `0600`）并热刷新（`POST /api/world/connect`，请求体是单个 `world` 对象）。
    - 若目标地址为**通用第三方 MCP（方案 A）**，服务端仅执行只读自省（`tools/list`、`resources/list`、`prompts/list`），结合确定性读写风险分类由 Agent 生成能力范围、推断业务域与协议差距评估报告（支持一键复制 Markdown 报告），不触发业务调用也不写入世界配置。
- **改完配置或适配器升级后可热刷新（无需重启 AgentPod 服务）**：设置页顶部「刷新状态」（`POST /api/world/refresh`）会重新定位并读取 `.agentpod_worlds.json`、安全关闭旧连接并重建注册表；每张世界卡片上的「刷新」（`POST /api/world/:worldId/refresh`）会清空该世界能力缓存并重新读取最新能力清单。首次未调用刷新时，`getWorldRegistry` 仍按 60 秒 TTL 缓存能力卡片。
**同一业务域只绑定一个外部来源：多个连接、切换与部署锁**

- **原则**：每个业务域（`mes`、`erp` 等）同一时刻只绑定**一个**外部来源，对话和桌面走同一个出口；没有“只读对照源”这种例外。
- **能配多少个**：清单里可以同时配多个连接（含同一业务域的多个备选来源）。真正算“绑定”的只有已连接的世界；**断开的世界不探测、不占名额**，配置与令牌保留。所以“能连多少”和“实际对接了多少业务域”是两回事，调用范围只由已连接的世界决定。
- **一个外部系统挂多个业务域**：分别配连接并各自声明业务域（例如 Odoo 的 `erp` 与 `mes` 各一条），见上文；同一业务域内仍然只能有一个已连接。
- **MOM-MCP 的位置**：AgentPod 只看到 MOM-MCP 对外露出的世界，MOM-MCP 背后接哪个系统、一个业务域是否拆成几个入口，是 MOM-MCP 一侧的事。如果同一业务域被拆成两个入口（例如工单快照与班次产能分析各一个），在 AgentPod 里只能二选一绑定；要两样能力同时用，需要 MOM-MCP 把它们合并到同一个入口。

**切换**（开发阶段在设置页做；部署后被锁）

- 断开：立刻生效，世界从模型视野里消失，同业务域的另一个世界马上恢复可用。
- 连接：同业务域已有别的已连接来源时，服务端返回 409，界面确认“是否切换”；确认后切换来源。换来源后，来源系统或实例变了会让旧游标作废（`CURSOR_EXPIRED`），设置页提示“来源变化”等你确认。仅重连或重启、来源身份没变时，旧游标可继续读，但要用回包的 `timeline_version` 核对，不符或缺失仍按作废处理；已固化桌面里绑定了旧世界操作的面板，按上文“已固化桌面受影响时的表现”处理（运行态仍返回 403，桌面列表带“受影响的世界”提示）。这一整套换来源时的表现没有在真实部署上验证过。
- 测试多个外部系统的办法：① 用独立的测试实例，`AGENTPOD_WORLDS_FILE` 指向它自己的世界清单（桌面文件、端口也各自独立），不碰生产配置；② 同一实例里把备选来源都配上，用上面的断开 / 连接逐个切换。**不要在生产清单里直接再加一个同业务域的已连接世界**，那会让两个都被拒绝，包括正在用的那个。

**部署锁 `AGENTPOD_WORLD_LOCK=1`**

- 开发阶段这些入口对管理员开放；部署阶段由部署方在环境变量里设 `AGENTPOD_WORLD_LOCK=1` 收起来。**服务端**对下面几个入口直接返回 HTTP 403（`locked: true` 加固定短语，不含地址或令牌），不碰后端，也不改策略文件：
  - 连接 / 停用 / 切换：`PUT /api/world/:worldId/connection`
  - 新增世界与写令牌：`POST /api/world/connect`
  - 统一探测及发现入口（新增世界的前一步）：`POST /api/world/probe`、`POST /api/world/mcp/discover`
- 不受影响（它们只收窄、不改变对接对象）：操作开关、确认来源变化、连接测试、刷新、总览。
- `GET /api/world/overview` 与刷新响应均带 `bindingLocked`；设置页据此隐藏停用 / 启用 / 切换 / 接入按钮并显示一条说明。**判定在服务端，前端只是同步显示**。
- 只认 `1`；`0`、`true`、空值都不算锁定。变量每次请求时读取，改完重启服务即生效。

**验证到什么程度**

- **自动测试**（`tests/world-routes.test.ts`、`tests/world-tools.test.ts`、`tests/world-domain-declare.test.ts`、`tests/world-connection.test.ts`、`tests/world-discovery.test.ts`）：同域冲突、断开后同域另一个恢复、离线不自动顶上、部署锁拦截上述入口且不改策略文件、锁不影响收窄类入口、只认 `1`、统一探测识别与策略路径跟随 `AGENTPOD_WORLDS_FILE`。
- **真实 MOM-MCP 进程**（`tests/world-domain-real.test.ts`，需设置 `MOM_MCP_HTTP_BIN` 与 `MOM_MCP_HTTP_SNAPSHOT`，否则跳过）：两个真实进程的卡片都声明 `mes`，同时连接时双双被拒绝；只连一个时正常读到数据。两个世界是同一个二进制、同一份快照，不是部署里的两个不同来源。
- **没有验证到**：设置页在锁定状态下的界面表现（没有在浏览器里核对）；部署环境里锁是否生效（部署验收清单 T-WLD-01）。

### 9.1a 部署者：创建和维护世界清单

`.agentpod_worlds.json` 是**部署机上的本地运行文件**：已加入 `.gitignore`，不入库；`deploy.sh.example` 只管拉取、测试、构建和重启，**不会创建也不会覆盖它**。没有这个文件就没有任何世界，AgentPod 其余功能不受影响。

站点班次由维护者另写 `.agentpod_site_calendar.json`（或 `AGENTPOD_SITE_CALENDAR_FILE`）。每个站点写 `siteId`、绑定的 `worldIds`、固定偏移 `offset`（如 `-08:00`）、生产日起点 `productionDayStart` 和班次起止。缺文件、无匹配、多重匹配或配置无效时，会话和桌面停止班次判断并提示维护者，原因分开写明。班次产能在这些情况下仍可读取已授权快照，但不推断当前班次，同一轮不重复探索同一配置缺口。一线用户不用选择时区。真实 MOM 班历联调见部署清单，假源通过不能代替。

**1. 文件放哪**

- 设置环境变量 `AGENTPOD_WORLDS_FILE` 指向它；没设就按顺序探测：服务工作目录、工作目录下的 `config/`、上一级目录、应用根目录、`/data`、`/srv/agentpod`。
- 「资产与能力 → 接入管理 → 外部世界与业务域管理」顶部会显示实际定位到的路径和来源（环境变量 / 自动探测 / 默认路径），不确定时先看那里。

**2. 怎么创建**（两种，选一种）

- **手写（推荐生产使用，可复现）**：照 §9.1 的格式写。最小的远端 MOM-MCP 例子（地址写你自己的部署域名，令牌**只**用 `tokenEnv` 指向环境变量）：

  ```json
  {
    "worlds": [
      {
        "id": "mes",
        "label": "制造运营",
        "type": "mcp-world",
        "url": "https://<部署域名>/mcp",
        "tokenEnv": "MOM_MCP_TOKEN",
        "domain": "mes"
      }
    ]
  }
  ```

  然后给 AgentPod 的服务进程设置 `MOM_MCP_TOKEN`，与登录相关的变量用同样的办法（见 `deploy.sh.example` 开头的一次性前置），设置后重启服务。`domain` 对有详细卡片的世界可省略（以卡片为准），基础卡片的世界要写，才能参加“每个业务域只绑定一个来源”的检查。
- **设置页「接入外部世界」**：填入口链接，探测它提供的那一个世界，确认后写入清单（只写 HTTPS 或本机回环地址与 `tokenEnv`，不接受 `command`）；可选的令牌存在同目录的 `.agentpod_world_tokens.json`（权限 `0600`，环境变量优先）。**部署锁开启后这条路被关掉**（见 §9.1 的“部署锁”）。

**3. 创建后核对**

1. 设置页点「刷新世界连接」（不用重启）。
2. 每个世界的状态应是“已连接”，业务域显示正确；同一业务域只能有一个已连接的世界，多出来的在设置页断开，或从清单里去掉。
3. 对远端服务跑一次一致性检查：`MOM_MCP_TOKEN=… npx tsx server/world/conformance-cli.ts --url https://<部署域名>/mcp --token-env MOM_MCP_TOKEN`（令牌只从环境变量读）。

**4. 部署阶段收起切换**：在服务进程环境里设 `AGENTPOD_WORLD_LOCK=1` 并重启。之后设置页不能再连接、断开、切换或新增世界，要改对接对象只能在服务器上编辑这个文件，再点「刷新世界连接」。

### 9.2 连接生命周期

- **懒连接**：服务启动时不拉起任何子进程，第一次用到才启动。`mcp-world` 的能力来自 `world.describe`，所以 `world_list` 会拉起该服务；起不来的世界在清单里标记不可用。
- 并发的首次调用共用同一次启动。
- 通道失效（子进程退出 / 超时）：**当次尝试**返回 `WORLD_UNAVAILABLE`，旧连接被丢弃；**下一次尝试**才重新拉起。传输层同一次尝试内不自动重试。Registry 对只读 `observe` / `query` / `subscribe` 使用共享预算：总时限 30 秒、行数上限 1000、鉴权失败不重试、限流和短暂不可用最多再试两次。连续三次来源故障后暂停该工具，暂停期间返回 `WORLD_UNAVAILABLE`；30 秒后自动放行一次试探（不重试），成功即恢复，失败重新计时。连接测试通过、刷新或重连该世界可立即解除。业务错误（如游标过期）不影响连接，也不重试。
- **坏世界不拖慢其他世界**：各世界并行握手。首次探测要等全部世界有结果；某个世界握手失败后，读其他世界时直接沿用这个失败结果，每 10 秒最多在后台重试一次。离线期间它仍占着自己的业务域，同域冲突检查不受影响（§9.1）。直接读这个世界、`world_list` 和设置页总览仍会当场重连。

### 9.2a 断开、连接与切换（同业务域的多个系统）

一个业务域（MES/ERP/CRM 等）同一时间只允许一个权威来源。现场常常配置了同类的多个系统（新旧 ERP、两个工厂的 MES），这时用**断开 / 切换**而不是改配置文件：

- **断开**（`PUT /api/world/:worldId/connection`，body `{"connected": false}`）：该世界不再被探测，不进 `world_list`，`world_observe` 等调用与“不存在”同一种报错（`ACCESS_DENIED`），其业务域声明立刻撤销，同域的另一个世界马上恢复为权威来源；子进程类后端会被关闭，重新连接时再按懒连接拉起。已经发出去的调用由后端自己收尾。断开后，全部世界都断开等于没有配置世界：模型工具面不再出现 world 工具。
- **新增、改绑、重新启用**：`POST /api/world/connect` 和 `PUT /api/world/:worldId/connection`（`connected: true`）使用实际候选地址和凭据握手，检查业务域、`world.describe`、`world.observe`、事件档的 `world.subscribe` 和有查询操作时的 `world.query`。同 ID 改绑或独占域替换返回 409，包含 `needsReplace`、`domain`、`conflictWorlds`、`confirmation`。设置页列出旧来源和绑定桌面，用户同意后原请求附上 `confirmation` 重发，PUT 还需 `replace: true`。候选或文件发生变化须重新确认。单服务进程内先在隔离注册表试切换，再逐文件原子替换，写入失败回滚；不提供跨进程事务或断电恢复。部署锁仍返回 403。
- **只存在策略文件里**：停用/断开记录与操作禁用写在 `.agentpod_world_policy.json`（可通过 `AGENTPOD_WORLD_POLICY_FILE` 指定，否则跟随 `AGENTPOD_WORLDS_FILE` 或探测目录）；`.agentpod_worlds.json` 和令牌文件不动，所以随时可以连回去，重启后状态保持。旧的策略文件没有这个字段，按“全部连接”读取。同一文件还记班次达成的单产线确认（`singleLine`，见 [场景设计](SHIFT_ATTAINMENT_SCENARIO.md) §6）：它不放开任何操作，只决定来源无法按产线归属时合格量能否当作本线；记录带确认时的来源指纹，来源系统、实例、版本、映射版本或卡片 revision 变了就不再生效。落盘失败时内存状态回滚并报错，不会界面与文件不一致。
- **策略文件损坏时一律停用**：无从得知关过哪些操作、断开过哪些世界，所以全部世界按已断开处理，不握手、不读取；断开、连接、切换和操作开关都拒绝写入，原文件保持不动。设置页显示原因。修复文件或从备份恢复后点「刷新状态」即可。确认不需要旧策略时，移走该文件再刷新，等于重新开始（全部连接、没有禁用）。
- **展示**：设置页只保留「业务系统与域」和「数据缺口」2 个子页签；主视图按业务域归组展示当前在线权威来源与同域已停用的备用来源（一键切换或启用），单世界的能力开关与模型可见内容调试视图收进卡片展开抽屉，不再平铺 5 个顶层子页签。固化的桌面里若绑定了被停用世界，确认面板会列出受影响桌面。
- **范围**：只做“切换”（同域只留一个在线）。“同时使用多个同类系统”（比如按工厂分流）和“从清单里移除世界”都没有做。

### 9.3 模型工具

经现有工具注册表登记（可在「设置 → 路由与执行 → 权限」开关、改描述），全部只读：

| 工具 | 作用 | 关键约束 |
|---|---|---|
| `world_list` | 列出世界及接入程度 | 无参数；起不来的世界标记不可用 |
| `world_describe` | 读取世界能力卡片明细 | 返回字段口径、操作状态、来源标签（见 `WORLD_CARD_V1_1.md`） |
| `world_observe` | 读对象状态快照 | 返回 `cursor`；`limit` 默认 20、上限 50 |
| `world_poll` | 按游标读事件 | 返回 `next_cursor`；`limit` 默认 20、上限 100 |
| `world_query` | 调用命名分析查询 | 参数通过 `arguments_json` 传入；支持引用链与结果裁剪（见 `WORLD_CARD_V1_2.md`） |
| `record_gap` | 记录外部世界数据缺口 | 需本轮真实调用证据；仅写本机账本（见 `WORLD_GAP_LEDGER.md`） |

- **暴露条件**：配置了至少一个世界，且工作流为通用问答或自定义技能，或提问里出现工单 / 设备 / 产线 / 事件 / MES / MOM 等词。
- **结果体积**：单次返回超过 2 万字符会截断并标记 `truncated`。`world_poll` 截断时 **`next_cursor` 保持原值**，让模型缩小 `limit` 重读，避免丢事件。
- **错误**：一律 `{ok:false, code, error}`，不抛异常；提示词要求模型不得编造对象 ID 与游标，来源不可用时如实告知。
- 在 harness 里以 `tool_call` / `tool_result` 事件展示，和其他工具一致。

### 9.3a 实时与历史

实时桌面按 worldId 和操作访问当前授权来源，读取结果带公开指纹、范围、时间基和分页限制。连接、权限或版本变化后，桌面在后续读取检测到变化时丢弃旧页面状态和引用，提示后重新取数。缺少实例时无法证明跨连接连续性。事件游标规则见 [来源变化](WORLD_CARD_V1_1.md)。普通会话工具记录保留当次公开指纹、观测时点、范围与证据摘要前缀，未提供实例或时点时标注无法核实。摘要仅用于区分返回内容，不构成授权。切换不会静默改写[历史试算证据](SCENARIO_SNAPSHOT_CONTRACT.md)，原始证据无法核实时应明示。这里只处理客户端状态，外部服务仍须独立隔离运行和游标。

### 9.4 现状与待办

| 项 | 方案 / 状态 |
|---|---|
| HTTP 接口与前端 UI | **已实现**：`/api/world/*`（`server/world/routes.ts`）、`/api/gaps/*`（`server/world/gapRoutes.ts`）以及「资产与能力 → 接入管理」下的「外部世界与业务域管理」「数据缺口」面板（`WorldSettingsPanel.tsx`、`GapLedgerPanel.tsx`）；并在制造工作桌面（`server/desktops.ts`）支持直连调用。 |
| DAG 节点使用世界工具 | **已实现**：研究员节点可声明 `world_query`，由代码按分章写作的方式取数和检查（[证据包 §7.4](EVIDENCE_PACK.md)）；模型在节点里不能直接调用其他世界工具 |
| 事件消费辅助 | 按 `event_id` 去重、先持久化再前移游标；供非对话场景（后台监听、告警）使用 |
| MOM-MCP 扩展对象类型 | 设备、库存、质量等对象类型由 MOM-MCP 服务端增补；AgentPod 侧无需改代码，跑一致性检查即可 |
| 写契约与用户级授权 | 当前仅单用户和全局开关，员工授权尚未实现，见 [职责矩阵](AUTH.md)（参见 [DESKTOP_ARCHITECTURE_PRINCIPLES.md](DESKTOP_ARCHITECTURE_PRINCIPLES.md)） |

## 10. 验收用例

| 编号 | 条件 | 当前 |
|---|---|---|
| WA-01 | 未注册世界、跨世界游标被拒，且后端调用数为零 | 已有测试 |
| WA-02 | `read_only` 世界订阅被拒，后端调用数为零 | 已有测试 |
| WA-03 | 对象类型不在声明列表内被拒 | 已有测试 |
| WA-04 | 来源返回坏结构 → `INVALID_SOURCE_RESPONSE` | 已有测试 |
| WA-05 | 来源故障 → `WORLD_UNAVAILABLE`，文案不含来源原始内容，不影响其他世界 | 已有测试 |
| WA-06 | 普通 MCP 只读诊断，缺少必需工具时拒绝接入 | 回环 HTTP 测试 |
| WA-07 | 事件重复交付只应用一次；空页推进游标；游标过期后可重新 Observe 恢复 | 待实现 |
| WA-08 | Agent 工具面无任何写入或控制类工具；未配置世界时不暴露 | 已有测试（`tests/world-tools.test.ts`）+ 后端只调只读工具（WA-09b） |
| WA-11 | 线上格式：snake↔camel 转换、业务内容（state/payload）键名不改、`message` 不转发、版本/字段不合规拒收 | 已有测试（`tests/world-protocol.test.ts`） |
| WA-12 | 一致性检查：放行合规服务（evented / 只读），并抓得住 8 种不合规实现 | 已有测试 |
| WA-13 | 真实 MOM-MCP（主线，已含 #271）通过一致性检查 | **通过（C05 警告）**：C01–C04、C06、C07、C09 通过；C05 为警告，因被测运行在快照游标之后没有新事件，无法验证翻页（翻页由 MOM-MCP 侧 `tests/world_protocol.rs` 覆盖；经 AgentPod Registry 的连续订阅见 WA-09c）。可选真机测试 `tests/world-protocol-real.test.ts`，设置 `MOM_MCP_BIN` 才运行 |
| WA-08a | 配置解析、懒连接（不预启动、并发只启一次、故障后下次重拉）、list→observe→poll 全链路 | 已有测试 |
| WA-09 | stdio 子进程端到端：Observe → Subscribe 续读、分页、空页游标不回退 | 已有测试（假世界服务，`tests/world-protocol.test.ts`、`tests/world-tools.test.ts`） |
| WA-09a | 子进程退出 / 请求超时 → `WORLD_UNAVAILABLE` 且之后立即失败；不继承环境变量；错误文案不含 stderr | 已有测试 |
| WA-09b | 协议客户端只调用 `world.describe` / `world.observe` / `world.subscribe` 三个只读工具；服务端工具面不含写入类工具（一致性检查 C09） | 已有测试 |
| WA-09c | 真实 MOM-MCP 二进制端到端（建运行、推进、一致性检查、读工单、**经 Registry 原样连续订阅**：≥3 个有事件的页且空页可续读、跨世界游标 `ACCESS_DENIED`、越界游标、未知运行拒绝启动） | 已验证：对 MOM-MCP `46e592c`（本地 `cargo build` 构建）通过；`tests/world-protocol-real.test.ts`，设置 `MOM_MCP_BIN` 才运行。Registry 层的来源纪元换绑拒绝（`CURSOR_EXPIRED`）只有假服务端测试（`tests/world-card.test.ts`、`tests/world-narrow.test.ts`）覆盖，真实二进制上见 WA-09d |
| WA-09d | 真实 `world-adapter --binding` 标准绑定：缺令牌 / 错令牌 / 非法来源、直查与桥接逐项一致、设备列表无需 `run_id`、分页、五轮续订、重连后同一时间线可续读、换源后旧游标拒绝 | 隔离环境已验证：对 MOM-MCP `6244f6a` 本地构建与仓库自带五域样本，8 项通过；`tests/world-adapter-real.test.ts`，设置 `MOM_MCP_ADAPTER_BIN` 与 `MOM_MCP_ADAPTER_FIXTURE` 才运行。样本没有非零过账；HTTPS 与现场未验 |
| WA-09e | 数据库来源：客户系统只能提供数据库访问时，由 MOM-MCP 按映射只读客户库，AgentPod 配置和代码不变。设备桌面读取两套表结构不同的仿客户库，显示的设备与状态相同；协议一致性无失败项；续页沿用首页截面；窗口产量带完整性说明 | 隔离环境已验证：对 [MOM-MCP#583](https://github.com/Grant-Huang/MOM-MCP/pull/583) 的本地构建，分别以 SQLite、PostgreSQL 16 和 SQL Server 2022 存放仿客户库，各 2 项通过；`tests/database-source-real.test.ts`，设置 `MOM_MCP_ADAPTER_BIN` 与 `MOM_MCP_DATABASE_FIXTURE` 才运行。数据是模拟的，未接真实客户库。这类来源目前只有工单、设备和产量，其他分析主题不可用 |
| WA-14 | HTTP 传输：握手与请求头、JSON / SSE 两种响应、有会话服务（带会话标识、关闭发 `DELETE`）、协议版本协商；一致性检查原样跑在 HTTP 上；连接失败给出安全的原因提示 | 已有测试（`tests/world-http.test.ts`，对真实 HTTP 服务器转发到假世界服务；`tests/world-http-errors.test.ts`，原因分类与不泄漏）。域名解析与证书两类原因只用模拟错误验证，未在真实网络验证 |
| WA-14a | 令牌不外泄：错误文案不含令牌与地址；不跟随重定向；非法令牌字符拒绝；`url` 规则；配置里不许写 `token` | 已有测试，含突变检查 |
| WA-14b | 真实 MOM-MCP `/MCP` 端点：握手、发现工具、两步读取、`NOT_VISIBLE`、错误令牌、`/MCP` 与 `/mcp` | 已验证；`tests/world-http-real.test.ts`（设置 `MOM_MCP_HTTP_BIN` 才运行）。**该端点目前没有 `world.*`，一致性检查在 C01 失败是当前预期** |
| WA-10 | 写入全链：未批准不可执行、同键幂等、超时进入 `unknown` 并可回查 | 第二阶段 |

必填字符串参数只有空白时，AgentPod 在本地返回 `INVALID_ARGUMENT`，不发给来源。

测试：`npx tsx --test tests/world*.test.ts`；真机：`MOM_MCP_BIN=/path/to/mom-mcp npx tsx --test tests/world-protocol-real.test.ts`；HTTP 真机见 WA-14b。

### MOM-MCP 联调记录

在独立目录以 MOM-MCP `ad46c98`、种子 43 预热 120 分钟。使用同一恢复运行的两个入口验证，`mes-world` 返回 4 张工单，缺业务域的基础协议连接只能诊断。卡片中的 `SITE-A` 与绑定执行方式正常显示，运行限制不展示内部运行号。Observe 与 Subscribe 解码均保留 `run_virtual_minute`，观测时钟为 120，首条事件时钟为 45。真实 stdio、回环 Streamable HTTP 及业务域检查共 8 项通过。Chromium 用本地测试来源验证 A → B 切换后刷新重建桌面、重新读取并提示来源变化。

## 11. 设计取舍说明

- **去掉"仿真/真实"标注**：与你的要求一致。代价是 AgentPod 本身无法提醒用户"当前看到的是模拟数据"；如果将来需要，应由来源通过 `state` / `source` 自行标注，而不是由 AgentPod 引入分支逻辑。
- **只读先行**：写入涉及授权身份、幂等与回查，等有明确的第一个写场景再定稿；现在只预留类型，避免过早固化。
- **能力分档借鉴自既有实践**，但本文自成一体，不引用也不依赖其他项目的文档或代码。
