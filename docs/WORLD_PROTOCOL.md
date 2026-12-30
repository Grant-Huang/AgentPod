# World Protocol v1（世界协议）

| 项目 | 内容 |
|---|---|
| 版本 | 1（草案，随 AgentPod `docs/WORLD_ADAPTER.md` 草案 v0.4 一起提出） |
| 性质 | **规范性文档**：AgentPod（客户端）与"世界服务"（服务端，如 MOM-MCP）之间的契约 |
| 承载 | MCP（Model Context Protocol）工具调用，传输可用 stdio 或 Streamable HTTP（见 `WORLD_ADAPTER.md` §8.2、§8.2a）；回包取 `structuredContent` |
| 读者 | 世界服务的实现方；AgentPod 自己的客户端实现 |

## 1. 为什么要有这份协议

AgentPod 要接很多外部系统，每个系统的对象、字段、状态、事件、鉴权都不一样。让 AgentPod 去认识每一家，客户端会无限膨胀。

所以分工是：

- **世界服务**（如 MOM-MCP）负责屏蔽异构：它内部怎么连 Odoo / OpenMES / Carbon / 仿真器、怎么翻译字段和状态、怎么选运行、怎么鉴权，全是它自己的事。
- **AgentPod** 只说本协议：描述（describe）、观测（observe）、订阅（subscribe）。它不认识任何具体系统，不含任何系统专属的工具名、字段映射或 ID。
- AgentPod 也**不区分**对方是仿真还是真实系统，协议里没有这类字段。服务端想标注性质，可以写进对象的 `state` 或 `source`，AgentPod 原样透传、不解释。

一句话：**系统的差异在服务端被抹平成同一种形状，AgentPod 面对的永远是同一个协议。**

## 2. 基本模型

- **一个连接 = 一个世界。** 服务端进程启动时（命令行参数、环境变量、配置）就决定它代表哪个世界/哪个运行/哪个站点。协议里没有 `world_id`、`run_id` 这类选择参数，客户端也无从越界读取别的世界。
- **只读先行。** v1 只规定读（describe / observe / subscribe）。写（propose / execute / confirm）的工具名已保留，细节待第二阶段，见 §8。
- **游标与版本不透明**：客户端只存、只传，不解析、不构造。
- **事件至少一次交付**：同一事件可能重复出现，客户端按事件 `id` 去重。

## 3. 线上格式

- 所有工具名带 `world.` 前缀，所有参数与回包字段用 **snake_case**。
- 成功回包：`{"ok": true, "protocol_version": 1, ...}`。
- 失败回包：`{"ok": false, "code": "<错误码>", "message": "<可选，人读>"}`。
- **`message` 不会被客户端转发给模型或用户**（可能含内部细节），客户端只使用 `code`。需要排查时请写服务端日志。
- 协议级失败（MCP 的 `isError`）表示通道或服务本身出错，客户端按 `WORLD_UNAVAILABLE` 处理。
- 时刻用带时区偏移的 RFC 3339（`Z` 或 `±hh:mm`），查询参数和返回值相同；时间窗左闭右开。仿真来源有冻结起点时由**来源**换算成时刻；没有起点、只有自己的时钟（如虚拟分钟）时用 `clock` 字段，**不要伪造时间**。
- `state`、`payload`、`parameters_schema` 是来源的业务内容：客户端**原样透传，不改键名**，服务端可自由决定其内部结构。其余字段必须严格按本文。

## 4. 工具

Observe、Subscribe、Query 成功回包可在顶层声明 `time_base`，如 `rfc3339`（时刻都带时区偏移）、`UTC` 或 `run_virtual_minute`。Query 也可在 `data.time_base` 声明，两处去除首尾空白后必须一致。值限 1–64 个字符，拒绝控制字符、空白、非字符串和冲突声明（`INVALID_SOURCE_RESPONSE`）。Observe 的 `clock` 和 Subscribe 的 `events[].clock` 必须是有限数值，零有效。空页仍保留时间基。模型工具和桌面桥接统一输出顶层 `time_base`，保留 Query 原始数据。未声明则省略，不从 `as_of`、`observed_at` 或事件时钟猜测时间基。

同一成功回包还可选带 `time_context`（对象），用于分列业务截止与真实采集等口径（#244）：

| 字段 | 含义 |
|---|---|
| `kind` | 数据性质：`run` 仿真运行、`live_source` 实时来源、`snapshot` 历史快照。仿真与实时的时刻写法相同，**只能靠它区分**；桌面外壳固定显示，对话须说明是仿真 |
| `business_as_of` | 业务截止。只有结合完整业务水位时可据此判断新鲜度 |
| `captured_at` | 来源采集墙钟（适配器读到数据的真实时刻） |
| `committed_minute` | 仿真运行已提交的虚拟分钟，只作运行进度；业务数据里的截面时刻见 `data.snapshot_time` |
| `target_minute` | 可选调度目标分钟。运行桌面仅对同次 `run_commit` 显示目标、已提交与积压（目标减已提交，下限 0）。历史分页、旧来源和未知目标不显示进度，业务截止仍取来源已提交时间。 |
| `timeline_version` | 不透明时间线版本。变化后使已知旧游标和引用失效 |
| `watermark`、`latest_commit` | 类型化水位和旧页可选的最新提交位置。下界或局部水位不代表完整覆盖 |
| `anchor` | MOM-MCP 给出的 IANA 区域、规则及班历版本和起点。站点投影使用带偏移的 `business_as_of` 原值 |
| `source_observed_at` | 历史产物中原始观测时刻，与本次读取的 `captured_at` 保持独立 |
| `legacy_as_of` | 来源声明的历史 `as_of` 口径 |
| `coverage` | 结构化请求范围（`from`、`requested_from`、`requested_to`）与实际覆盖（`covered_to`），均为带偏移的时刻；另有交付位置、`endpoint_policy` 和不透明 `consistency_token`。也接受旧来源的文字说明 |
| `site_time` | 来源权威站点投影：`site_local` / `offset` / `time_zone` / `rule_version`（客户端原样展示，不用本机 tzdb 重算，#245） |

业务截止和锚点的 `null` 表示缺证据，此时保留已提交分钟。跨时区偏移的班次保留来源端点，内部时点缺少适用偏移时显示 UTC。旧服务可只给 `as_of`：客户端标为「来源时间，口径未声明」，不得用墙钟年龄判断仿真业务过期。AgentPod 另在工具与桌面桥接结果上盖 `received_at`（本机接收时间）。

对运行结果做精确对账时，要分别核对共同时间线与同一提交令牌，以及实际覆盖和端点口径。业务截止时间或已提交分钟相同，仍可能对应不同提交。缺少这些证据时说明读取截面或覆盖范围的限制。

模型工具在读结果上附带 `relative_window`：站点「今天」只从来源投影的日期前缀截取，缺少锚点时只保留已提交分钟。当前班次和上一班只在维护者配置了站点固定偏移和班次后解析；没有配置、但来源的班次清单（`produces: shift_plans@…`）自带班次状态时，由 `registered_shifts` 给出，该回包的 `relative_window` 不再写这两项不可用，其他查询的回包写明去哪个操作读取；夜班跨午夜归开班日。缺配置，或仿真、快照没有站点时刻时，班次标为不可用，不用浏览器时区或服务端墙钟补算。「最近 24 小时」给出截至业务截止的 `from`、`to`；实时来源没有业务截止时取采集时刻，仿真和快照不这样代替；仿真运行另给 `covered_minutes`，不足 1440 表示数据不满一天。同一次分析读到第二个世界后，工具结果再附带服务端 `reconcile`；桌面在已读到两个及以上世界时显示同一口径的对账结论，并可导出读取证据，时间列不改写成浏览器本地时间。会话顶栏和桌面顶栏读取 `GET /api/world/shift-window`，与工具结果使用同一套班次规则。

### 4.1 `world.describe`

参数：无。

```json
{
  "ok": true, "protocol_version": 1,
  "capabilities": {
    "access_mode": "evented",
    "object_types": ["work_order", "equipment"],
    "event_kinds": ["equipment_stopped", "equipment_alarm"],
    "snapshot_consistency": "per_source",
    "actions": [],
    "binding": {
      "id": "plant-a",
      "access": "read_only",
      "time_basis": { "mode": "run_virtual_minute" }
    }
  }
}
```

| 字段 | 含义 |
|---|---|
| `access_mode` | `read_only`（只能 observe）、`evented`（另可 subscribe）、`writable`（另可写，v1 未规定写细节） |
| `object_types` | 可观测的对象类型。**客户端据此拦截**：声明了就只允许读这些类型 |
| `event_kinds` | 可订阅的事件种类；`read_only` 时为空数组 |
| `snapshot_consistency` | `consistent`：快照与游标取自同一边界；`per_source`：各来源各自水位，断点后需重新 observe |
| `actions` | 可用动作（`action_type`、`target_types`、`parameters_schema`、`confirmation`）；非 `writable` 时为空数组 |
| `binding` | 可选。公开绑定别名、访问档与时间基：`time_basis.mode` 为 `run_virtual_minute` / `per_request` / `snapshot`（后者可带钉死的 `as_of`）。旧服务可缺；出现则须可识别 |

`access_mode` 是能力上限，由服务端按部署配置决定，客户端和模型不能声明或提升。

### 4.2 `world.observe`

参数：`selection: {type, id?}`（只给 `type` 表示列出该类型；再给 `id` 表示读单个）、可选 `limit`（正整数）。

```json
{
  "ok": true, "protocol_version": 1,
  "objects": [
    { "ref": {"type": "work_order", "id": "WO-1"},
      "state": { "status": "released" },
      "observed_at": "2026-12-11T00:00:00Z",
      "object_version": "v7", "source": "odoo" }
  ],
  "as_of": "2026-12-11T00:00:00Z",
  "cursor": "opaque-string-or-null",
  "consistency": "per_source",
  "time_base": "rfc3339"
}
```

- `object_version`、`source`、`clock` 可省略。`object_version` 只有来源能给出可重新校验的版本时才提供。
- `cursor`：`evented` 及以上的世界必须给出非空游标，表示"从这个快照之后"的事件起点；不支持订阅时为 `null`。
- 请求了某类型，返回的对象 `ref.type` 必须就是该类型；`limit` 必须生效。
- 对象不存在与对象不可见**不得区分**（单个读取时都返回空 `objects`），不泄露存在性。
- 未声明的对象类型 → `UNSUPPORTED_CAPABILITY`（或 `INVALID_ARGUMENT`）。

**快照与游标的先后**：若无法在同一边界取得快照与游标，应**先取游标、再读数据**。期间若有新事件，会让客户端重复收到已体现在快照里的事件（靠 `id` 去重即可）；反过来会漏事件。此时 `consistency` 声明为 `per_source`。

### 4.3 `world.subscribe`（仅 `evented` 及以上）

参数：`cursor`（来自 observe 或上一次 subscribe）、可选 `limit`（默认 100，上限 1000）。

```json
{
  "ok": true, "protocol_version": 1,
  "time_base": "rfc3339",
  "events": [
    { "id": "ev-1", "kind": "equipment_stopped",
      "subject": {"type": "equipment", "id": "CNC-1"},
      "occurred_at": "2026-12-24T15:00:00-08:00",
      "payload": { "reason": "tool_break" } }
  ],
  "next_cursor": "opaque"
}
```

- `id`：世界内稳定且唯一，同一事件任何时候读到的 `id` 都相同。服务端若来源没有事件 ID，需自行构造稳定 ID。
- `occurred_at`、`clock`、`subject` 可省略。
- **空页也必须返回 `next_cursor`**（可与入参相同），不得回退。
- 事件按发布顺序升序；`next_cursor` 之后只含更新的事件。
- 游标过期或无法识别 → `CURSOR_EXPIRED`（客户端重新 observe 取新游标）；格式明显非法也可返回 `INVALID_ARGUMENT`。**不得**把无效游标当成功。
- 非 `evented` 世界调用 → `UNSUPPORTED_CAPABILITY`。

### 4.4 证据包（草案，AgentPod 在分章写作里使用）

一次取齐多项读取、检查后按编号读取的两个工具 `world.prepare_evidence` 和 `world.read_evidence`，见 [EVIDENCE_PACK.md](EVIDENCE_PACK.md)。没有在卡片里声明的世界不受影响。

## 5. 错误码

| 码 | 含义 | 客户端处理 |
|---|---|---|
| `INVALID_ARGUMENT` | 参数不合法；可带 `field` 写明是哪个参数 | 修正请求。AgentPod 在发出前就检查必填参数，一次列全缺的几个；明细里能取到这些值的查询会一并指出。`field` 与卡片声明的参数对得上时，连同卡片里的说明一起告诉模型 |
| `ACCESS_DENIED` | 无权访问 | 不重试 |
| `UNSUPPORTED_CAPABILITY` | 世界未声明该能力 | 换能力或换世界 |
| `CURSOR_EXPIRED` | 游标过期/无法识别 | 重新 observe |
| `WORLD_UNAVAILABLE` | 底层系统不可用 | 不回退到任何旧数据或别的世界；稍后重试 |
| `INVALID_SOURCE_RESPONSE` | 底层系统返回内容无法解释 | 报告 |
| `NOT_VISIBLE` | （v1.2，仅 `world.query`）目标不存在，或调用方无权看到它，服务端刻意不区分 | 如实告诉用户"查不到"；**不是**"数据有缺口"的证据，见 [WORLD_CARD_V1_2.md](WORLD_CARD_V1_2.md) §4.5 |
| `APPROVAL_INVALID`、`PRECONDITION_FAILED`、`IDEMPOTENCY_CONFLICT` | 写入阶段保留 | 第二阶段定义 |

**底层系统失效时必须显式报错**（`WORLD_UNAVAILABLE`），不得返回缓存、模拟数据或其他运行的数据冒充。

## 6. 版本与兼容

- 每个成功回包都带 `protocol_version`。客户端只接受自己支持的版本，否则拒收（`INVALID_SOURCE_RESPONSE`）。
- 同一主版本内只允许**向后兼容的扩展**：回包新增可选字段；客户端忽略未知字段。删除字段、改变含义、新增必填字段都要升主版本。
- v1 客户端支持的版本集合：`[1]`。

## 7. 一致性检查

AgentPod 提供一致性检查工具，实现方可自测：

```bash
npx tsx server/world/conformance-cli.ts [--env K=V]... -- <command> [args...]
```

退出码：0 通过（可含提醒）、1 有失败、2 无法启动。检查项（只读，不调用任何写类工具）：

| 编号 | 检查 |
|---|---|
| C01 | `world.describe` 返回合法能力声明与受支持的版本 |
| C02 | 每个声明的对象类型 observe 合法、类型一致、`limit` 生效 |
| C03 | 未声明的对象类型被拒绝 |
| C04 | `evented` 世界的 observe 返回非空 `cursor` |
| C05 | subscribe 分页读完：事件 `id` 唯一，每页（含空页）都有 `next_cursor` |
| C06 | 重放：从同一游标重读，已读到的事件 `id` 与顺序不变 |
| C07 | 无效游标被拒绝 |
| C08 | 非 `evented` 世界订阅被拒（`UNSUPPORTED_CAPABILITY`） |
| C09 | 非 `writable` 世界不暴露 `world.propose` / `world.execute` / `world.confirm` |

C05 在"快照之后没有新事件"时会给**提醒**而非通过——请在有后续事件的状态下复测翻页。

## 8. 第二阶段：写入（仅保留名字与原则）

保留工具 `world.propose`、`world.execute`、`world.confirm`。原则（细节待定稿）：

1. 模型只能 propose；execute 必须带人在授权入口产生的批准凭据，模型工具面里没有 execute。
2. 提案不可变并带摘要，内容变化即新提案；execute 带幂等键。
3. 状态 `accepted → applied → confirmed`，另有 `rejected` / `failed` / `unknown`；超时和失联进入 `unknown`，不当失败重发；confirm 以来源的权威证据为准。
4. 非 `writable` 世界**不得**暴露这三个工具。

## 9. 给 MOM-MCP 的实现指引

MOM-MCP 已有只读世界通道（`--world-read-only`）与业务读工具。要成为协议服务端，思路是在**服务端内部**把现有能力翻译成上面三个工具，而不是让 AgentPod 去认识它的 `get_run` / `call_tool` / `read_events`：

| 协议 | 服务端内部可用的现有能力 |
|---|---|
| `world.describe` | 固定声明或按部署（站点/来源）生成；`access_mode` 由启动参数决定 |
| `world.observe` | 用现有业务读工具（如 `list_work_orders`、`get_work_order`）取数，**在服务端**把各来源（Odoo / OpenMES / Carbon / 仿真）的字段与状态映射成统一对象；先取事件游标再取数据 |
| `world.subscribe` | 用现有 `read_events`，由服务端构造稳定事件 `id`（如"运行 + 位置"），把虚拟分钟放进 `clock` |
| 世界选择 | 由启动参数（如绑定的运行/站点）决定，AgentPod 不再配置 `runId` |

已知需要服务端先解决的点：现有 `read_events` 的 `after` 参数上限为 10000，长运行会读不到；协议层应由服务端用自己的续读方式解决，对客户端保持不透明游标。

**实现状态**：MOM-MCP 已实现本协议并合并（[Grant-Huang/MOM-MCP#271](https://github.com/Grant-Huang/MOM-MCP/pull/271)）。`mes` 业务域的标准入口是 MOM-MCP 的统一子命令 `mes-world`，写法见 [`WORLD_ADAPTER.md`](WORLD_ADAPTER.md) §8.3a。运行在服务端启动时绑定并校验，协议里没有运行编号；事件游标的 10000 上限已在服务端内部绕开。

### MOM 查询兼容边界

- 查询返回 `INVALID_CURSOR` 时，桌面返回 HTTP 409。丢弃已拼接分页，重新读取首页。订阅仍使用 `CURSOR_EXPIRED`。
- `array` 参数仅支持一维字符串列表，最多 64 项，每项最长 64 个 UTF-16 码元，不支持 enum、from 或嵌套。阶段名称的业务有效性由来源判断。
- 声明 `nullable: true` 的字段，省略键与返回 `null` 同义，允许在后续窗口消失；`null_means` 只是给人看的说明，不参与判断。其余已观察字段继续检查结构变化。

### 普通问答中的大结果

`capQueryData` 在 20,000 字符限制下也会缩短嵌套序列，保留前缀并标记截断。进入 Native 模型请求时还可能抽取首尾样本（`context_partial`），样本数量仅相对本次可见结果。不可由此推断完整分布。原始引用登记不受请求副本影响。

Native 普通问答先在已授权的查询响应上识别 `points` 或 `chart.points`。每点需有有限数值 value 和共同坐标字段（subgroup、minute、time、timestamp、date、index 或 x）。源端截断、换源、缺值、点数超出 5–5000 或超出本轮 12 份及累计 4 MB 保护额度时走原流程。可用序列在通用裁剪前登记，按来源与参数隔离，同范围新读替换旧图。本轮结束释放内存，图形作为普通回答部件随任务保存。系列摘要不进入跨轮查询复用。其他数组仍可能标截断。

world_list 在普通问答中可附带从前八个世界可见操作中检索的至多三张匹配查询卡。缺少完整卡片时按原流程发现能力。scope_hint 只提示已声明且未填的字符串筛选字段，不猜值，不放宽查询权限。

### 普通问答查询值核验

普通问答遇到来源声明的混合规格、口径冲突或不可比样本时，工具会在裁剪前提取限制并提示模型说明原因，不得以估算代替受限指标。仅在范围明确时按已声明条件分组复查。结论限于观测窗口与序列。

Native 普通问答按本轮读取可选的服务端 `AGENTPOD_QUERY_DICTIONARY_FILE`（JSON 数组，最大 512000 字节）。只配置经来源确认的名称和编码，放在仓库和公开目录之外，仅服务用户可读。示意格式如下。

```json
[{"world":"warehouse","system":"inventory","instance":"east","revision":"r123","operation":"stock.find","parameter":"zone","label":"东区","code":"E"}]
```

world、system、instance、revision 必须与当前世界 ID、来源系统、来源实例、完整 card_revision 相等。换源或修订后重新核对。operation 和 parameter 必须与卡片中的命名查询和字符串参数一致。枚举原值优先，归一化后多义则拒绝，不改写引用参数。配置文件错误时拒绝适用查询，不回显路径。映射不授予权限，实际读取仍按 Registry 校验。

普通问答先按用户指定的时间范围查询。未指定日期且允许默认窗口时提示省略可选 from、to。完整空结果的 from 或 to 晚于同次返回的 business_as_of 时，按带偏移时刻比较，停止自动编码纠正且不作为缺口依据。empty_hint 提示按同源 relative_window 核对相对时间。用户指定的绝对范围不得平移，服务端不自动改写时间参数。缺业务截止时不以采集或接收时间代替。

空结果需有明确空列表、零总数或无窗口数据标记与零记录数。仅当卡片声明 options 或 options.参数名，且回包 options 下对应参数有唯一 label/code 映射时，允许保留其余参数并对一个字段纠正一次。本轮最多两次，余额不足 4096、取消、来源截断或变化时不自动重查。没有对应关系时提示核实，禁止猜测、删除条件或凭相邻字段推断。同条件空读不重复。已核验查询的空结果只能为指定同一操作提供可用性证据，参数错误、权限错误及未验证过滤值不作缺口依据。审计计数在 tool_result.queryAudit，不含原始查询参数。
