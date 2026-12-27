# 世界能力卡片 v1.2（草案）：命名查询 `query`

> 状态：**草案 v0.5。步骤 A、B、C、D 都已实现（解码校验、`world.query` 的线上编解码、一致性检查 C15–C19、Registry 的调用路径、给模型的 `world_query` 工具）。** 在 [v1.1](WORLD_CARD_V1_1.md) 之上**增加一类操作 `query`**，并新增一个标准工具 `world.query`。
> 起因：MOM-MCP 已合并外部只读 `/MCP` 端点（[MOM-MCP#282](https://github.com/Grant-Huang/MOM-MCP/pull/282)），它开放的是两个**具体的、带参数的读取工具**，不是 `world.observe` 能表达的「按对象类型取数」。
> 方向由用户确认：**以普通 MCP 工具为底座，能力卡片做可选扩展**；MOM-MCP 是屏蔽来源异构的适配器，AgentPod 只说这一份标准。

## 1. 要解决什么问题

v1.1 的 `observe` 只能表达「按对象类型 + 编号或列表 + 游标」取数。MOM-MCP `/MCP` 的真实读取是**命名的两步查询**：

1. `find_work_order`：入参完整工单号，返回一个**不透明的引用** `reference`；
2. `read_work_order_delay`：入参那个引用，返回迟交证据（交期、完工、停工时序，以及 `evidence.late_seconds`、`evidence.root_cause` 等）。

这类读取的特点是：参数有业务含义、结果是**派生的证据**而不是对象列表、数据来自某一时刻的快照、越权与不存在刻意不区分。它们也是 MOM-MCP 已有的十个只读分析读取（物料缺口、设备效率、库存窗口等）的共同形状。用 `observe` 硬套会丢掉参数语义，用「AgentPod 直接把远端工具给模型」又会绕开卡片、收窄和缺口记录。

> 以下关于 MOM-MCP 的描述，来自它主线上的 `README.md`、`docs/acceptance/REMOTE_MCP.md`、`docs/ANALYSIS_WORKBENCH_DESIGN.md` 和 `scripts/check-remote-mcp.mjs`，我读过但没有逐项核对每个返回字段。字段名以 MOM-MCP 实际输出为准，本文示例中的字段都标明了是否来自它的验收脚本。

## 2. 设计原则

| 原则 | 含义 |
|---|---|
| 工具式做底座 | 每个 `query` 操作**同时**是一个普通的 MCP 只读工具（带 `readOnlyHint`）。不懂卡片的 MCP 客户端照样能 `tools/list`、`tools/call` |
| 卡片做可选扩展 | 懂卡片的客户端（AgentPod）通过 `world.describe` 额外得到工具列表表达不了的信息：状态、新鲜度、成熟度、范围、字段口径、参数之间的依赖 |
| 不靠提示保证安全 | `readOnlyHint` 只是服务端自述。AgentPod 只调用卡片里声明、且通过自己校验的操作，写入能力不存在于它的工具面 |
| AgentPod 只能收窄 | 与 v1.1 一致：模型看到的 = 世界提供的 ∩ AgentPod 开启的 ∩（将来）用户有权的 |
| 异构由适配器屏蔽 | 不同来源（Odoo、OpenMES、Carbon）的差异收敛到卡片字段和操作标识上，AgentPod 不认识具体系统；第三方 MCP 由 MOM-MCP 一类适配器包装后再接入，AgentPod 不直连 |
| 来源故障不回退 | 沿用现行规则 |

## 3. 兼容方式

- 仍是 `protocol_version: 1`，只做**加法**：卡片新增 `card_version: "1.2"`，`kind` 新增 `query`，工具新增 `world.query`。`observe`、`subscribe` 的线上格式不变。
- 服务端不提供 `world.query`、卡片里没有 `query` 操作：客户端按 v1.1 处理，行为不变。
- **v1.1 的校验要先放宽（步骤 A，已实现）。** v1.1 §5 原来规定「`kind` 只能取已知值，否则按 `INVALID_SOURCE_RESPONSE` 拒收**整张卡片**」，实现里是 `OP_KINDS = ['observe','subscribe','write']`（`server/world/validate.ts`）。这条规则对「将来新增类型」不友好：一旦一张**被接受的** v1.1 卡片里出现了不认识的类型，整张卡片都会被拒。现在改为：**未知 `kind` 的操作忽略并记警告，其余照常使用**（见 v1.1 §5 第 3 条）。
  - **更正（v0.1 的说法不准确）：** v0.1 写的是「v1.2 的卡片会让现有客户端把连带的 observe 操作也一起拒收」。这不对。实现里 `decodeCard` 遇到 `card_version` 不是 `1.1` 的卡片，会直接当作没有卡片（退化为基础卡片），不会拒收。所以现有客户端面对 v1.2 卡片时是**降级**，不是拒收。
  - 放宽仍然必要：v1.2 的客户端会同时接受 `"1.1"` 和 `"1.2"` 两种 `card_version`，也要能容忍将来再出现的新类型；不放宽，一个新类型就能让整张卡片失效。
  - 备选是把 query 放进新的顶层字段 `queries[]`，旧客户端本来就会忽略未知顶层字段，但这会让两类操作分在两处，我不推荐。

## 4. 新增内容

### 4.1 `query` 操作

`operations[]` 里 `kind: "query"` 的一项，除 v1.1 的通用字段（`id`、`label`、`capability`、`status`、`reason`、`maturity`、`scope`、`freshness`）外，新增：

| 字段 | 含义 |
|---|---|
| `tool` | 可选但建议有。这项操作对应的**普通 MCP 工具名**，用来保证「双入口」（见 §4.4） |
| `parameters[]` | 参数清单，见下表。**没有声明的参数一律不接受** |
| `fields[]` | 沿用 v1.1 §4.6，说明返回的 `data` 里的字段。`name` 允许用点号表示嵌套路径，如 `evidence.late_seconds`。**时刻字段用带偏移的 RFC 3339，`unit` 写 `RFC3339`；做不到时（如只有运行的虚拟分钟），来源方要在 `meaning` 或 `unit` 里写明**：AgentPod 在对话里查看操作详情时会把这段话带给模型；桌面设计器带每项操作的**前 12 个字段**，并要求页面展示时原样写出时间基；会话的提示词和 `world_query` 说明里也有同样的要求（回包 `data` 里带 `time_base` 时同样适用），回包由 AgentPod 原样交给模型，不改写。所以时间基要写在靠前的字段上（如整体的 `evidence`）。没写，客户端就无从得知，只能当墙钟理解。另外，**读取结果 `data` 顶层的字符串 `time_base`**（如 `rfc3339`）连同 `time_context.kind`（仿真 / 实时 / 历史快照）会由桌面外壳固定显示在顶部副顶栏，不依赖页面，也不依赖模型是否遵守提示词；只认这一个位置，嵌在更深一层的不算 |
| `produces` | 可选。这项查询返回的是哪一种**数据契约**，格式 `名字@整数版本`（小写字母开头，如 `shift_capacity_snapshot@2`）。客户端只对自己认识的契约做特殊处理，**不认识的值照常当普通查询**，不报错；格式不合法则只丢这一项并记警告。目前唯一被识别的是 `shift_capacity_snapshot@2`：返回值整份进服务端快照账本、模型只拿摘要和引用（见 [SCENARIO_SNAPSHOT_CONTRACT.md](SCENARIO_SNAPSHOT_CONTRACT.md)） |
| `guidance` | 可选，≤ 300 字符的纯文本使用提醒（如「停工记录是核查线索，不等于迟交原因」）。**它会进入模型上下文，见 §6 的风险** |

`parameters[]` 每项：

| 字段 | 含义 |
|---|---|
| `name` | 参数名 |
| `type` | `string`、`integer`、`number`、`boolean` 之一（日期窗口等类型见 §8 第 7 项，第一版不含） |
| `required` | 是否必填，默认 `false` |
| `enum` | 可选，取值白名单 |
| `max_length` | `string` 的最大长度，**必须声明**，缺省按 64 处理 |
| `min_value` / `max_value` | 可选。`integer` / `number` 的下限与上限（含边界）。没写就不做边界检查。来源有上限（如 `limit` 最多 100）就应当写出来，AgentPod 才能在发出前拦下，并告诉调用方“参数 limit 超出上限 100” |
| `description` | 人读说明 |
| `from` | 可选。`{ "operation": "<操作 id>", "field": "<字段路径>" }`：这个参数的值**必须取自那个操作返回的结果**，见 §4.3 |

**故意不用完整的 JSON Schema。** 参数描述用受限的清单：没有 `$ref`、没有正则 `pattern`（避免被构造的输入拖垮）、没有嵌套对象，AgentPod 能在发出前逐项校验，也能原样翻译成普通工具的 `inputSchema`。

### 4.2 `world.query` 标准工具

```json
// 请求（world.query 的参数）
{ "operation": "mes.work_order.find", "arguments": { "order_number": "WO-123" } }

// 成功
{ "ok": true, "protocol_version": 1, "operation": "mes.work_order.find",
  "data": { "reference": "…" }, "as_of": "2026-12-12T03:35:00Z", "truncated": false }

// 失败（沿用统一的错误信封）
{ "ok": false, "protocol_version": 1, "code": "NOT_VISIBLE", "message": "…" }
```

- `data` 是业务内容，**键名原样透传**（与 `state`、`payload` 同一规则），必须是 JSON 对象。
- `as_of`：数据的观测时间。`freshness.mode` 为 `snapshot` 或 `periodic` 的操作**必填**；`live` 可省。AgentPod 会把它带给模型，**快照不能说成实时**。
- `truncated`：服务端因大小限制截断了结果时为 `true`。第一版不做分页，服务端必须自己约束结果大小（§8 第 6 项）。
- 服务端回包里的 `message` 不转发给模型，只用 `code`（与 v1 一致）。

**为什么用 `world.query` 而不是让 AgentPod 直接调那个普通工具：**
1. 所有调用走同一条路径：收窄、参数校验、错误码、`as_of` 都以**操作 id** 为单位统一处理；
2. AgentPod 不需要把「任意工具名」转发给远端，调用面始终是四个固定工具；
3. 普通工具各家返回形状不同（MOM-MCP 的 `NOT_VISIBLE` 是放在成功结果里的），统一信封让缺口记录和错误处理不用逐家适配。

普通工具仍然存在，是留给**不懂卡片的客户端**用的「后门」，AgentPod 自己不调它。这一点列为待定事项（§8 第 1 项）。

### 4.3 引用型参数 `from`

两步查询里，第二步的参数必须是第一步返回的引用。让模型自己「写」一个引用是危险的：它可能编造，也可能把工单号当引用传。所以：

- 卡片用 `from` 声明依赖，例如 `read_delay` 的 `reference` 取自 `find` 的 `reference`；
- AgentPod 在**本会话**里记录每个 `query` 操作返回过的引用值；调用带 `from` 的参数时，值**不在记录里就拒绝**（`INVALID_ARGUMENT`，不发给服务端）；
- 服务端仍是最终裁决：越权或不存在返回 `NOT_VISIBLE`；
- 提示词规则：不准编造引用，也不要把工单号当引用。

这条规则可能过严的地方见 §8 第 4 项。

### 4.4 双入口一致性

- 声明了 `tool` 的 `query` 操作，服务端**必须**在 `tools/list` 里提供这个工具，且带 `readOnlyHint: true`；
- 工具列表只能是 `world.describe`、`world.observe`、`world.subscribe`、`world.query`，加上各 `query` 操作声明的 `tool`；**出现其他工具一律视为不合规**（现行 C09 只检查「非 writable 世界不暴露 `world.propose` / `world.execute` / `world.confirm`」，这里改成白名单，范围更宽）；
- 同样的参数，经 `world.query` 与经普通工具得到的 `data` 应当等价。这一条需要安全的样例参数才能自动验证，见 §8 第 8 项。

### 4.5 新错误码 `NOT_VISIBLE`

含义：**目标不存在，或调用方无权看到它，服务端刻意不区分。** 这是 MOM-MCP 的设计（越界和不存在同样呈现为不可见）。与已有错误码的区别：

| 错误码 | 谁产生 | 含义 |
|---|---|---|
| `ACCESS_DENIED` | AgentPod 自己 | 世界未注册、被收窄关闭、域冲突。**不会发给服务端** |
| `NOT_VISIBLE` | 服务端 | 看不见（不存在或无权），不区分 |
| `INVALID_ARGUMENT` | 任一方 | 参数不合法 |

**对缺口记录的要求：`NOT_VISIBLE` 不是「数据有缺口」的证据。** 用户输错工单号、或查别人的工单，都会得到它。缺口记录的证据收集（`GapEvidenceCollector`）要把它标为「不构成证据」，工具说明里也要写明。

## 5. 客户端（AgentPod）的行为

**校验（失败按 `INVALID_SOURCE_RESPONSE` 拒收对应的操作，不连累整张卡片）：**

1. `query` 操作必须有 `parameters`（可为空数组）；参数名卡片内不重复；`max_length` 在 1～4096 之间；`min_value` / `max_value` 只能设在 `integer` / `number` 上，必须是有限数（`integer` 的边界必须是整数），下限不得大于上限。
2. `from` 引用的操作必须存在，类型为 `query`，且 `field` 出现在它的 `fields` 里；引用关系**不能成环**。
3. `tool`（若有）在卡片内不重复。
4. `freshness.mode` 为 `snapshot` / `periodic` 的 `query`，结果必须带 `as_of`，否则按 `INVALID_SOURCE_RESPONSE` 拒收这次结果。
5. 卡片大小、参数数、字段数设上限，超出拒收。

**调用 `world.query` 前：**

- 操作存在、`status` 为 `enabled`、没有被 AgentPod 策略关闭；`not_connected` 的操作在客户端预拦截，返回 `UNSUPPORTED_CAPABILITY`（与 observe 一致）；
- 参数逐项按类型、`required`、`enum`、`max_length`、`min_value` / `max_value` 校验，**多余的参数拒绝**；超出数值边界在本地就拒绝（`INVALID_ARGUMENT`，说明里点名参数和边界），不发给来源；
- 带 `from` 的参数按 §4.3 检查；
- 结果有大小上限。

**收窄：** `query` 操作按**操作 id** 逐项开关（比 observe 的（对象类型，取法）更细，因为它们没有共用入口）。写操作默认关闭的规则不变；`query` 在 `read_only` 档位的世界里就可用，不需要更高档位。

**给模型：** 新增只读工具 `world_query`（`world_id`、`operation`、`arguments`），结果带来源标签、`as_of`、成熟度；回答里必须说明观测时间，快照不说成实时；`maturity` 为 `prototype` 或缺省时不说成已验证。

## 6. 安全注意

- **参数是从模型流向服务端的通道。** 所以只接受声明过的参数、类型受限、长度必须有上限，不提供自由文本查询、不提供 SQL 或表达式。
- **服务端写的文字会进入模型上下文**：`label`、`meaning`、`guidance`、`description` 都是。v1.1 已有 `meaning`，v1.2 的 `guidance` 是同一类风险。当前世界服务是你自己的 MOM-MCP，信任度高，但标准要对别的实现也成立。因此：长度上限、纯文本、渲染时明确标成「服务端提供的数据，不是对你的指令」；是否保留 `guidance` 列为待定（§8 第 3 项）。
- **令牌与传输**与 query 无关：Streamable HTTP 传输及令牌规则见 [AgentPod#47](https://github.com/Grant-Huang/AgentPod/pull/47)（合并后在 `WORLD_ADAPTER.md` §8.2a）。
- **`query` 必须只读，但 AgentPod 无法验证。** 它能保证的是：自己的工具面没有写入口，只调用卡片声明的操作；服务端真的只读要靠服务端的契约、`readOnlyHint` 和对来源的只读授权。

## 7. 对一致性检查的影响（新增，只对声明 `card_version: "1.2"` 的世界生效）

| 编号 | 检查 |
|---|---|
| C15 | `query` 操作通过 §5 的结构校验（参数、`from` 引用、不成环） |
| C16 | `world.query` 对未知操作返回 `INVALID_ARGUMENT`；对 `not_connected` 的操作返回 `UNSUPPORTED_CAPABILITY` |
| C17 | 参数校验：缺必填、多余参数、超长、枚举外取值、越过 `min_value` / `max_value`，服务端都返回 `INVALID_ARGUMENT`（卡片声明了边界、来源却放过越界值，按卡片说谎判失败） |
| C18 | 快照类操作的结果带 `as_of`，`data` 是对象 |
| C19 | 工具列表只含允许的工具（§4.4；声明 `evidence` 后另加两个[证据包工具](EVIDENCE_PACK.md)）；声明了 `tool` 的工具存在且带 `readOnlyHint: true` |

C19 需要 `listTools` 返回注解而不只是工具名，这是 `McpToolCaller` 的一个小扩展。

## 8. 待定事项

标 **【需 MOM-MCP】** 的要和 MOM-MCP 一侧一起定。

1. **`world.query` 还是直接调普通工具。** 我倾向 `world.query`（理由见 §4.2）。代价是 MOM-MCP 要多实现一个入口，并保留普通工具。**【需 MOM-MCP】**
2. ~~v1.1 对未知 `kind` 整卡拒收的规则要先改。~~ **已改（步骤 A）**，见 §3。
3. **`guidance` 要不要。** 它能把「停工不等于迟交原因」这类提醒带给模型，但是新增的注入面。备选：只放在 `fields[].meaning` 里。
4. **引用的生命周期。** AgentPod 只认「本会话返回过的引用」。如果引用能跨会话复用，或服务重启后要继续用，这条规则会误拒。第一版接受这个限制，服务端应让引用只在授权范围内有效。**【需 MOM-MCP】**
5. **`as_of` 的字段位置。** 我假设放在信封顶层。MOM-MCP 的快照里确实有 `observed_at`，文档也要求回答列出观察时间，但它**目前工具结果里这个时间叫什么、放哪里，我没有核对**。**【需 MOM-MCP】**
6. **结果过大怎么办。** 第一版不做分页，只有 `truncated`。MOM-MCP 的分析读取有「带分母的派生指标」，通常不大。需要时再加游标。
7. **日期窗口等参数类型。** 分析读取普遍带窗口参数。第一版只有四种基础类型，窗口先用两个 `string` 或 `integer` 参数表达；是否加 `timestamp`、`duration` 类型，等第一个真实分析读取接进来再定。**【需 MOM-MCP】**
8. **双入口等价性怎么自动验证。** 需要服务端提供安全的样例参数（不泄露真实数据）。可以考虑一个可选的 `conformance_sample` 字段，也可以只在 MOM-MCP 自己的测试里验证。**【需 MOM-MCP】**
9. **员工身份与租户。** 与 v1.1 §8 第 12 项相同，仍未解决。MOM-MCP 文档要求「一个员工的快照和工具缓存不得复用给另一个员工」，现在是一个令牌对应一个授权范围，单用户阶段没问题，多员工要等登录与角色。
10. **调用频率限制。** 模型可以反复调用 `world_query`，对远端服务是压力。AgentPod 侧是否设每世界的速率上限，建议设，数值待定。

## 9. 不做什么

- 不提供自由文本查询、SQL、表达式。
- 不改 `observe`、`subscribe` 的线上格式。
- 不做字段级访问控制，不做按员工的授权（登录之后再做）。
- 不让 AgentPod 直接连没有适配器的第三方 MCP。

## 10. 实现范围（AgentPod 侧）

每步一个独立的 PR，都先用假的世界服务验证，不依赖 MOM-MCP 改动：

| 步骤 | 内容 |
|---|---|
| A | **先改 v1.1 的校验**：未知 `kind` 的操作忽略并警告，不拒收整卡 **（已实现）**。`McpToolCaller.listTools` 返回注解这一项挪到步骤 B，因为只有 `query` 的校验用得到 |
| B | `query` 的类型、解码与校验（§5）；假世界服务支持 `world.query`；一致性检查 C15–C19 **（已实现，实现时的取舍见下）** |
| C | Registry 的 query 调用路径：按操作 id 收窄、参数校验、引用记录、`NOT_VISIBLE`、结果上限 **（已实现，取舍见下）** |
| D | 模型工具 `world_query` 与提示词规则；缺口记录里 `NOT_VISIBLE` 不构成证据；设置页的操作开关覆盖 `query` **（已实现，取舍见下）** |

### 步骤 B 实现时的取舍（与草案正文的差异或补充）

- **`query` 只在 `card_version: "1.2"` 的卡片里才认识。** 1.1 的卡片里出现 `query` 时，和其他未知类型一样被忽略并警告。客户端同时接受 `"1.1"` 与 `"1.2"`；其他版本（含将来的 1.3）仍按基础卡片处理。
- **`query` 自身的结构不合格，只丢这一项。** 范围是 §5 第 1～3 条：参数（名字、类型、`max_length`、`min_value` / `max_value`、`enum`、`from`）、`tool`（不合法、占用 `world.` 前缀、与别的操作重复）、`from` 引用（目标不存在、字段不在 `fields` 里、成环）。被丢的操作进入 `ignoredOperations`，带 AgentPod 自己写的固定短句原因（不是服务端文字）。丢掉一项可能让引用它的操作失效，所以反复检查直到稳定。**通用字段**（`status`、`freshness`、重复的 `id` 等）不合格，仍然拒收整张卡片。
- **参数的几条具体限制**（草案没写数字）：每项操作最多 32 个参数；`enum` 最多 100 个值，取值类型必须和参数类型一致，`string` 的枚举值不能超过 `max_length`；`max_length` 只能设在 `string` 上；`min_value` / `max_value` 只能设在 `integer` / `number` 上，且 `enum` 的数值必须落在边界内；引用型参数（带 `from`）必须是 `string`。
- **`guidance` 没有实现。** 解码时被忽略。它进入模型上下文，是新增的注入面，§8 第 3 项仍待你决定。
- **C15 的含义**：解码时被丢掉的 `query` 操作在这里报告成失败（卡片里一项 `query` 都没有时跳过）。
- **C17 只发会被拒绝的探测**（缺必填、多余参数、超长、枚举外、越界），每项探测都带类型合法的占位值，不会读到真实数据；它不依赖任何业务取值。
- **C18 只调用没有必填参数的操作**，不去猜业务值；没有这样的操作时跳过。服务端返回 `NOT_VISIBLE` 不算失败（查无此物是合法结果，只是验证不了）。引用型和必填参数的操作因此没有被真实调用过，这是 §8 第 8 项（样例参数）要解决的。
- **`listTools` 注解**：保持 `listTools()` 返回工具名不变，新增 `listToolInfos()` 返回 `{ name, readOnlyHint? }`。`readOnlyHint` 只有对方明确给了布尔值才有这个字段，它只是服务端的声明，C19 只用来核对"服务端自己说的"，不当作安全保证。
- **新错误码 `NOT_VISIBLE`** 已加入错误码集合（客户端能解码）。缺口记录里"它不构成证据"的规则在步骤 D 实现。
- **（步骤 B 时的临时边界，步骤 D 已撤销）** 当时没有 `world_query` 工具，所以 `visibleOperations` 过滤掉 `query`，设置页的开关锁住。
- **还没有 HTTP 或 Registry 层的调用路径。** `McpWorldClient.query()` 只做传输和回包校验（操作是否存在、参数是否合法、是否被策略关闭、引用是否来自本会话，都是步骤 C 在发出前检查）。

### 切分原则：逐项降级 vs 拒收整卡（为什么这样切）

上面「步骤 B」只记录了**行为**。这里补**依据**，给以后新增校验规则的人一个可对照的判断。下面每条标了依据来自哪里：「代码」是读 `server/world/validate.ts`、`registry.ts` 核对过的；「推演」是设计上的推理，没有在多源部署里实测过。

**1. 错误只影响单个操作 → 降级丢项（卡片其余部分照常使用）。**
- 范围：`query` 的参数（名字、类型、`max_length`、`enum`、`from`）、数值边界（`min_value` / `max_value` 设在非数值上、非有限数、整数参数的小数边界、下限大于上限、`enum` 越界）、`tool`（不合法、占用 `world.` 前缀、重复）、`from` 引用（目标不存在、字段不在 `fields` 里、成环）。**（代码：`queryProblem`、`dropInvalidQueries`）**
- 理由：这类错误的影响范围就是这一项查询，丢掉它不会让别的操作的含义变化。**（推演）** 多源聚合时，来源越多，坏元数据出现的期望次数越高；如果一个坏定义就拒收整张卡，聚合视图整块失效的概率会随来源数上升，逐项降级能让它部分可用。
- 两个要知道的细节（代码）：
  - `tool` 重名涉及两项操作，实现丢的是**后出现的那一项**，所以丢哪一项取决于卡片里的排列顺序。
  - 丢掉一项可能让引用它的操作失效，所以 `dropInvalidQueries` 循环到不再有变化为止（不动点）；级联丢掉的操作同样带固定短句原因进入 `ignoredOperations`。

**2. 通用字段错误 → 拒收整张卡。**
- 范围：`status`、`freshness`、`maturity`、`reason`、重复的操作 `id`、操作清单本身、标识符清单等（代码：`decodeCard` 里这些检查直接 `bad(...)`）。
- 理由一（代码）：**操作靠 `id` 标识。** 丢弃时用 `id` 匹配（`ignoredOperations` 也按 `id` 记录），Registry 调用时也按 `id` 找操作（`registry.ts` 的 `find(... o.id === req.operation)`）。重复 `id` 时无法指明丢哪一项，所以只能整卡拒绝。注意这个检查排在「未知 `kind` 忽略」之前，所以未知类型的操作重复 `id` 也会拒收整卡。
- 理由一的补充（代码）：**策略开关也按操作 `id` 记**（`server/world/policy.ts` 的 `disabledOps` 是“世界 → 被关闭的操作 `id` 集合”）。重复 `id` 会让一个开关同时管两项操作，管理员关一项另一项也被关，所以也不能只丢其中一项。
- 理由二（代码）：**这些字段被多条共享路径读取。** `status` / `freshness` 被 Registry 的调用前检查与结果检查（`registry.ts`）、模型可见的操作清单（`tools.ts`）、桌面选择可读操作（`desktops.ts`）、设置页展示（`worldOpsView.ts`）共同使用。某一项坏了而继续使用，等于让每条路径各自决定怎么对待坏值。
- 例外：未知 `kind` 的操作不检查 `status` 等字段（它们属于该类型自己的约定，客户端不认识），而是整项忽略（v1.1 §5 第 3 条）。

**3. 校验在解码时一次完成，之后不再校验。**
- 做法（代码）：`decodeCard` 在 `parseCapabilities` 里完成全部检查和「反复检查直到稳定」，结果随能力一起放进 Registry 的缓存（`capCache`，60 秒有效期），过期后是**整体替换**，不是原地修改；同一世界的并发刷新合并成一次请求（`pendingCapabilities`）。所以同一时刻所有读者拿到的是同一份 `ignoredOperations`。
- 如果改成读取时惰性校验，并发读者可能各自看到不同的丢弃集合。**（推演）**
- 要如实说明：**代码里没有对卡片对象做 `Object.freeze`**，「不可变」靠约定（解码后没有地方写它），不是强制的。如果以后有人在解码之后修改卡片，这条保证就失效了。要不要加冻结，可以另议，这里不改行为。
- issue 里提到 MOM-MCP 一侧「DES 快照发布后不可变、并发读无锁」是同一种模式，这是对方仓库的说法，本仓库没有核实。

**新增校验规则时怎么放：**
1. 这条错误只影响一项操作吗？是 → 降级丢项，原因用固定短句；
2. 它涉及 `id`、`status`、`freshness` 这类多处共享的字段吗？是 → 拒收整卡；
3. 无论放哪一类，都必须在解码时判定，不要拖到读取时。

关联 [#142](https://github.com/Grant-Huang/AgentPod/issues/142)（整型参数缺上限表达）：它如果新增数值边界校验，按第 1 条归位（逐项降级）。

### 步骤 C 实现时的取舍

- **入口**：`WorldRegistry.query(worldId, { operation, arguments }, { refs })`。检查顺序都在碰后端**之前**：世界已注册 → 请求形状 → 卡片里有这项 `query` 操作 → 已接入 → 没被策略关闭 → 参数合法（含引用核对）。被拒绝的调用后端调用数为零，有测试逐条证明。
- **错误码**：没有 1.2 卡片或卡片里一项 `query` 都没有 → `UNSUPPORTED_CAPABILITY`；卡片里没有这个操作 id（包括拿 `observe` 操作的 id 来调）→ `INVALID_ARGUMENT`；`not_connected` → `UNSUPPORTED_CAPABILITY`；被策略关闭 → `ACCESS_DENIED`；未注册的世界 → `ACCESS_DENIED`。
- **收窄按操作 id 逐项**：`query` 没有共用入口，所以关掉一项只影响这一项，同一世界里别的 `query` 照常。（observe 仍是按（对象类型，取法）。）
- **引用记录 `ReferenceLedger` 是会话级的，由调用方每个对话/运行创建一份**，不落盘、不跨会话。Registry 本身不持有它，因为 Registry 是进程里唯一的一份，而「会话」是上层的概念。key 带注册表签发的读取会话标识。换源、权限变化、能力修订变化、刷新和重启均使旧引用失效。每个（世界，来源，操作，字段）最多记 1000 个，超出丢最早的。
- **只登记被别的操作用 `from` 引用的字段**，其余返回值不进记录。登记时沿点号路径取值，途中遇到数组逐个展开，终点只收字符串（或字符串数组），长度超过 4096 的不收。
- **参数校验的报错不回显模型传来的值，也不回显未声明的键名**，只列出这项操作接受的参数名（来自卡片）。
- **参数名不允许是 `__proto__`、`constructor`、`prototype`**（卡片校验时拒绝这一项操作），因为客户端把参数装进普通对象。
- **结果检查**：结构由 `parseQueryResult` 校验；`snapshot` / `periodic` 类操作缺 `as_of` → `INVALID_SOURCE_RESPONSE`；`data` 序列化后超过 262 144 字符 → `INVALID_SOURCE_RESPONSE`，**不静默截断**（面向模型的截断见步骤 D）。
- **`NOT_VISIBLE` 原样透传**为 `WorldError`（只有错误码，不带服务端文案）。「它不构成缺口记录的证据」见步骤 D。
- **业务域冲突**与 `observe` 同一语义：要等两个世界的能力都被取过之后才拒绝；真实流程里模型总是先 `world_list`。这是已有的行为，没有改。
- **`LazyWorldBackend` 透传 `query`**。（步骤 C 时还没有入口调用 `Registry.query`，现在由步骤 D 的 `world_query` 调用。）

### 步骤 D 实现时的取舍

- **工具 `world_query`**：入参 `world_id`、`operation`、`arguments_json`。参数用 **JSON 字符串**传（仓库里别的复杂入参也是这样，如 `emit_report_ui` 的 `dataJson`），因为没有固定属性的 OBJECT 在部分模型提供方那里会被拒收声明；同时兼容模型直接给 `arguments` 对象。`arguments_json` 解析失败、不是对象、超过 8000 字符：统一返回 `INVALID_ARGUMENT` 和固定文案，**不回显输入**。
- **引用记录每次分析一份**（`runHarnessSession` 里创建），不是每个对话一份。因此**上一轮分析拿到的引用，下一轮不能直接用**，要重新走第一步。这比「每个对话一份」保守，代价是多一次查询；换来的是引用记录不用持久化，也不会把旧数据的引用带进新的分析。
- **模型视图不再过滤 `query`**，只去掉被管理员关闭的。每项 `query` 带参数清单；引用型参数标 `from_operation` / `from_field`。**不给 `tool`**（来源侧工具名）：模型只能通过 `world_query` 调，不能绕过 AgentPod 的检查直接调来源的普通工具。
- **结果**：带来源标签、`as_of`、`freshness`；`snapshot` / `periodic` 带「不是实时数据」的提醒；`maturity` 不是 `verified`（含没写）带「未经验证」的提醒；这三条同时写进了提示词。
- **给模型的结果裁剪**（Registry 对服务端的结果仍是超限即拒，不截断）：超过 20 000 字符时，反复砍掉最大数组字段的后一半，直到放得下；放不下（比如一个巨大的字符串字段）就不给 `data`，只标 `truncated` 并让模型换更具体的参数。**已知取舍**：引用记录是按服务端的完整结果登记的，被砍掉的那部分里的引用，模型虽然没看到，也能用。这些值都真实出自来源，不是编造，所以我认为可以接受；要更严就得按模型实际看到的内容登记，需要把裁剪和登记合并。
- **`NOT_VISIBLE` 不是缺口证据**：`GapLedger` 记可用性缺口时，只有 `NOT_VISIBLE` 的世界会被拒绝，原因里明说；同一轮里还有真正的失败（比如 `WORLD_UNAVAILABLE`）则那一次才是证据。`record_gap` 的工具说明、`world_query` 的工具说明、提示词都写了这一条。**这条只改了 `NOT_VISIBLE`**：模型自己传错参数得到的 `INVALID_ARGUMENT`，仍然被当成「读取失败」的证据，这是 `observe` 以来的既有行为，我没有改。
- **设置页**：`query` 操作的开关解锁，能关能开，关闭按操作 id 落到服务端策略；「未接入」的仍然不能开。
- **对照实验**：`world_query` 在放行名单里（只读）。
- **仍然没有**：对真实 MOM-MCP 的验证（它的 `describe` 还没有 1.2 卡片，更没有 `world.query`）；真实模型会不会按规则先 `world_describe`、正确传 `arguments_json`、遇到 `NOT_VISIBLE` 不乱试；§8 第 10 项的调用频率限制。

## 修订记录

- **v0.8**：删除原 §9「与 MOM-MCP `/MCP` 现状（#282）的对照」：它描述的是 `world.describe` / `world.query` 还不存在的时点，已过期；§9、§10 顺延编号。
- **v0.7**：补「切分原则」一节（逐项降级 vs 拒收整卡的依据），只写文档，不改任何校验行为。
- **v0.6**：新增可选字段 `produces`（§4.1），用于「返回试算快照」的查询；不认识的值不影响其他行为。
- **v0.5**：步骤 D 实现（见上面「步骤 D 实现时的取舍」）。
- **v0.4**：步骤 C 实现（见上面「步骤 C 实现时的取舍」）。
- **v0.3**：步骤 B 实现（见上面「步骤 B 实现时的取舍」）。

- **v0.2**：步骤 A 实现。更正 §3：v0.1 说「v1.2 卡片会让现有客户端拒收 observe 操作」不准确，实际是降级为基础卡片；放宽校验仍然必要，理由见 §3。`listTools` 注解挪到步骤 B。
- **v0.1**：初稿。依据 MOM-MCP#282 合并后的 `/MCP` 端点，以及用户确认的方向（工具式做底座、卡片做可选扩展、MOM-MCP 作为屏蔽异构的适配器）。

### 可选产物 approved_process_route@1

独立 SVG 工艺图只发现当前用户可见、启用且 `maturity=verified` 的命名查询。适配器声明 `produces=approved_process_route@1`，以必填字符串 `route_id`、`revision` 精确查询。来源负责核对审批、生效范围、当前有效性和关系完整性。找不到唯一有效版本时应返回不可用。不要把工序清单、设备排列、仿真顺序或最近一次执行记录映射成此契约。

下例为合成的查询结果 `data`。外层沿用 world.query 的权限、时间和截断标记。

```json
{
  "route_id": "RT-72", "revision": "V5",
  "status": "approved", "effective": true, "complete": true, "start": "a",
  "nodes": [{"id":"a","title":"装配"},{"id":"b","title":"气密检验"},{"id":"c","title":"包装"}],
  "edges": [
    {"from":"a","to":"b","label":"送检","kind":"main"},
    {"from":"b","to":"a","label":"不合格返修","kind":"feedback"},
    {"from":"b","to":"c","label":"合格放行","kind":"main"}
  ]
}
```

`start` 是入口工序 ID。每条关系显式提供方向、条件文字和图示线型。所有工序须从入口可达，允许返修回路。沿用关系图的尺寸、节点 ID、连线和文字校验，拒绝截断、重复或需自动改写的关系。超出单图上限时不裁切路径。系统能核对图与来源的一致性，无法发现来源把错误路线标为已批准或漏报仍不影响可达性的分支。

### 线束仿真路线

仅显式要求仿真且绑定时间基为 `run_virtual_minute` 时，消费 `simulated_process_route@2`（prototype）。MOM-MCP 的运行卡对外发布第 2 版时间契约，场景自身为 `wire-harness` 版本 `1`。数据须标记 `status=simulated`，不携带 effective。正式查询要求已验证的批准契约并排除虚拟运行。两者共享工序图校验和布局，无跨类型重试。图名与文件名标明仿真，副标题注明仅供演示。
