# 证据包协议 `evidence_pack@1`（草案）

> 状态：**草案 v0.5。MOM-MCP 已实现生成、检查、映射和口径核对状态，支持设备状态区间、计划工单和库存收发存三项，以及由维护者导入的客户文件，由部署方开启；AgentPod 已实现一致性检查和证据清单，并在 Native 分章写作里使用证据包（第 7 节）；分析原因、给建议和写在对话里的短报告，开启“取数与分析分段”后也使用（第 7.2 节，默认关闭）；简单查询、数据故事流程和 Pi 不使用。** 本文是 AgentPod 与世界服务（如 MOM-MCP）之间的契约，线上格式以本文为准。
> 位置：在 [World Protocol v1](WORLD_PROTOCOL.md) 和[能力卡片 v1.2](WORLD_CARD_V1_2.md) 上做加法，不改现有的 describe、observe、subscribe、query。

## 1. 要解决什么问题

现在模型一边查业务系统一边写分析，查到的原始结果直接进对话。这样有三个问题：写之前没有人检查数据够不够用；审核时没有固定对象可对照；同一份数据每一轮都要重读。

证据包把取数和分析分开。世界服务一次取齐数据，清洗、对齐、检查后放在自己的内存里；AgentPod 先看摘要和检查结果，再按编号读取需要的部分。

## 2. 谁负责什么

| 事项 | 世界服务 | AgentPod |
|---|---|---|
| 取数清单 | 按清单读取，不自行增减 | 决定读哪些操作、哪些是必需项 |
| 清洗与对齐 | 执行并记录，数值只由代码改动 | 不改数值，只显示记录 |
| 检查 | 判断单条证据能不能用 | 判断全部材料够不够回答问题 |
| 保存 | 证据包只放内存，到期失效 | 保存证据清单，不保存原始业务数据 |
| 本地材料 | 不接收 | 附件、网页、知识库和用户说的内容留在本地 |

AgentPod 发给世界服务的只有操作编号和参数。**用户的问题、分析目的和“哪些是必需项”都不发送**，避免把会话内容带出去。

## 3. 声明能力

世界服务在 v1.2 卡片顶层增加可选字段。没有这个字段，就表示不支持，AgentPod 按 §8 处理。

```json
{ "evidence": { "contract": "evidence_pack@1", "ttl_seconds": 3600, "max_items": 12, "max_page_rows": 500,
    "operations": ["mes.equipment.read_state_intervals"] } }
```

- `contract` 不认识时，AgentPod 当作不支持，不拒收整张卡片。
- `operations` 列出可以放进证据包的操作，必须都是卡片里已开放的 `query` 操作。没有列出的操作返回 `UNSUPPORTED_CAPABILITY`，仍可用 `world.query` 读取。世界服务逐项核对过分页、覆盖和缺值规则后才加入清单。
- 声明后，工具列表必须多出 `world.prepare_evidence` 和 `world.read_evidence`；没有声明就不得出现。[卡片 v1.2 §4.4](WORLD_CARD_V1_2.md) 的工具白名单随之放宽这两个名字。
- 两个工具都不改业务数据，`read_only` 档位即可使用。`prepare_evidence` 会在服务端留下临时内存状态，因此有数量和时限约束（§6）。
- 声明本协议的世界，卡片的来源信息必须带实例标识 `source.instance`，否则无法判断数据来自哪个工厂。

## 4. 生成：`world.prepare_evidence`

```json
{ "items": [
  { "key": "stops", "operation": "mes.equipment.read_state_intervals", "arguments": { "from_minute": 0, "to_minute": 480 } }
] }
```

- `key` 由调用方起名，包内唯一，1–40 个字母、数字、下划线或连字符。
- `operation` 必须在 `evidence.operations` 里，参数规则与 `world.query` 完全相同，授权判断也相同。
- 带 `from` 的引用型参数，由 AgentPod 先用 `world.query` 取得引用，再填进来。
- 操作支持分页时，由服务端按原筛选条件读到末页，或读到自己的上限为止。因此清单里不能带分页参数（`limit`、`cursor`），带了返回 `INVALID_ARGUMENT`。

以下数值为虚构：

```json
{ "ok": true, "protocol_version": 1,
  "pack_id": "opaque", "created_at": "2026-12-25T03:00:00Z", "expires_at": "2026-12-25T04:00:00Z",
  "source": { "system": "mes", "instance": "plant-a", "card_revision": "r12" },
  "items": [
    { "key": "stops", "evidence_id": "E1", "operation": "mes.equipment.read_state_intervals",
      "usable": "limited",
      "as_of": "2026-12-25T02:58:00Z", "time_base": "run_virtual_minute", "time_context": {},
      "collections": [ { "path": "items", "count": 42 } ],
      "cleaning": [ { "rule": "drop_total_rows", "path": "items", "removed": 1 } ],
      "mapping": { "version": "0.2", "unmapped": [ { "field": "items.state", "values": ["40"] } ] },
      "alignment": [ { "field": "items.state", "status": "unconfirmed" } ],
      "checks": [ { "code": "UNMAPPED_VALUES", "path": "items.state", "count": 3, "total": 42 } ],
      "digest": "sha256:…" },
    { "key": "orders", "usable": "no", "code": "UNSUPPORTED_CAPABILITY" } ] }
```

- **一项失败不影响其他项。** 失败项只有 `key`、`usable: "no"` 和错误码。整个来源不可用时，才整体返回 `WORLD_UNAVAILABLE`。
- `evidence_id` 在包内唯一。报告引用时同时记 `pack_id` 和 `evidence_id`。
- `time_context`、`as_of`、`time_base` 的含义与 `world.query` 相同，原样透传。
- 证据包生成后不再改变。补取数据时另生成一包。
- `cleaning`、`mapping`、`alignment`、`checks` 没有内容时给空数组；不适用或尚未支持时省略该字段。省略不等于通过。

### 4.1 清洗记录

> 目前只有 `drop_total_rows` 已实现，用于 MOM-MCP 的“客户文件”：导入客户导出的表格时去掉合计行。其他来源的 `cleaning` 为空数组，其余短码尚未使用。客户文件由维护者在 MOM-MCP 一侧导入，AgentPod 不会自动把附件传过去；写法见 [MOM-MCP 的 WORLD_PROTOCOL.md](https://github.com/Grant-Huang/MOM-MCP/blob/master/docs/WORLD_PROTOCOL.md)“客户文件”一节。

`rule` 是固定短码，预留 `select_fields`、`filter_rows`、`drop_duplicates`、`drop_total_rows`、`convert_unit`、`aggregate`。删行要给 `removed`，换算要给 `from_unit` 和 `to_unit`。没有记录的改动视为实现错误。

### 4.2 对齐状态

`alignment` 说的是“这个字段是不是客户说的那个指标”，由人核对：

| `status` | 含义 |
|---|---|
| `confirmed` | FDE 已核对一致 |
| `mismatch` | 核对过，与客户口径不一致 |
| `stale` | 核对后来源、映射或卡片变了，需要重新核对 |
| `unconfirmed` | 没有核对过 |

前三种状态都带 `record_id`、`version`、`metric`（客户对指标的叫法）和 `definition`（客户的定义），报告说明口径时可以直接引用。核对人只留在世界服务的记录里，不返回。

核对可以在 AgentPod 的“资产与能力 → 知识采集 → 指标口径核对”里做（`server/metricChecks.ts`），导出后由世界服务的维护者导入。导入时世界服务用现场卡片重新核对绑定、映射版本和字段说明，不符的拒绝。AgentPod 本机的核对记录不参与写报告时的判断，以世界服务返回的状态为准。

```json
{ "field": "items.state", "status": "confirmed", "record_id": "stop-time", "version": 2,
  "metric": "停机时长", "definition": "只算故障和维修，不含换型" }
```

同一字段可以对应多个指标，每条核对记录各占一项。世界服务为每个操作指定需要核对的字段，没有记录时返回 `unconfirmed`。

### 4.3 检查结果

| `code` | 含义 | 对 `usable` 的影响 |
|---|---|---|
| `EMPTY_CONFIRMED` | 覆盖完整，确实没有记录 | 不影响，可以说“没有” |
| `EMPTY_UNPROVEN` | 没有记录，但不能证明覆盖完整 | `no` |
| `TRUNCATED` | 到达读取上限，没有取全 | 至少 `limited` |
| `PARTIAL_COVERAGE` | 只覆盖了请求范围的一部分，`count` 是没有证据的行数 | 至少 `limited`；全部没有证据时为 `no` |
| `MISSING_VALUES` | 某字段有空值，带 `count` 和 `total` | 至少 `limited` |
| `UNMAPPED_VALUES` | 状态、原因等取值没有统一映射 | 至少 `limited` |
| `SNAPSHOT_CHANGED` | 分页期间来源数据变了，各页不是同一时刻 | `no` |
| `TIME_BASIS_UNKNOWN` | 时间口径不明 | 至少 `limited` |

不认识的 `code` 按 `limited` 处理，并如实显示。`usable` 只说明这条证据本身：`yes` 可直接用，`limited` 可用但必须写明限制，`no` 不可用。

### 4.4 内容指纹

`digest` 对清洗后的业务数据计算，不含采集时间和本机接收时间。同一来源、同样的操作和参数、同样的规则，数据没变时指纹必须相同。AgentPod 只比较是否相等，不自行重算。数据量很小时，指纹可能被逐个试出原值，所以它与报告一样按内部资料保管，不对外发送。

## 5. 读取：`world.read_evidence`

```json
{ "pack_id": "opaque", "evidence_id": "E1", "path": "items", "offset": 0, "limit": 200 }
```

```json
{ "ok": true, "protocol_version": 1, "evidence_id": "E1", "digest": "sha256:…",
  "path": "items", "rows": [], "total": 42, "next_offset": null }
```

- 数据保持原操作的字段名和路径，含义以卡片的 `fields[]` 为准，不另造一套列名。
- 给 `path`：返回该列表的一页。`path` 必须出现在摘要的 `collections` 里。`next_offset` 为 `null` 表示末页。
- 不给 `path`：返回 `data`，其中各列表省略，只留汇总值。
- 单次回包不超过 262144 个字符，超出时服务端减少本页行数并给出 `next_offset`，不得静默丢行。

审核时按编号读回数字，用的也是这个工具。

## 6. 时限、权限与上限

- **到期**：以 `expires_at` 为准，读取不延长时限。建议 60 分钟，未经真实报告验证。
- **只放内存**：不写磁盘、不写日志。服务重启后全部失效。
- **每次读取都重查**：令牌的授权范围、来源绑定、操作开放状态、卡片版本，任何一项变化都使证据包失效。
- **不能共用**：证据包属于生成它的授权范围，其他令牌读不到，也不提供列出全部证据包的工具。
- **上限**：服务端必须限制单包大小、同一授权的包数和总内存。超过时拒绝新包，不得提前清掉未到期的包。

| 新错误码 | 含义 | AgentPod 的处理 |
|---|---|---|
| `EVIDENCE_EXPIRED` | 不存在、已到期、已重启或权限已变，不作区分 | 重新取数，用指纹说明数据是否变了 |
| `EVIDENCE_LIMIT` | 超过包数、大小或内存上限 | 缩小清单，或稍后再试 |

其余沿用 [World Protocol §5](WORLD_PROTOCOL.md)。

## 7. AgentPod 的总检查

收到摘要后、开始分析前，由代码判断：

| 情况 | 处理 |
|---|---|
| 必需项失败或 `usable` 为 `no` | 补取一轮；仍不行就停下问人，并记入缺口 |
| 关键指标的口径不是 `confirmed` | 停下问人，由人决定是否按“口径未核对”继续 |
| 非必需项失败，或证据为 `limited` | 继续，在报告里写明限制 |
| 两条证据要合并计算，但关键字段未映射、时间不同步或单位不同 | 不合并，分别列出 |

- 补取最多一轮，避免反复查询业务系统。
- 每个世界各出一包。跨世界比较仍由 AgentPod 按共同业务时间核对，规则见[宪章第 14 条](DESIGN_CHARTER.md)。
- 只问当前状态的简单问题不走证据包，仍用 `world.query` 一步作答。

**已实现的做法**（`server/exec/dataMaterials.ts`、`server/exec/evidencePack.ts`、`server/exec/heldMaterials.ts`）：

- **列清单**：模型照常发出 `world_query`，操作在 `evidence.operations` 里时只登记、不读取，也不把数据给模型看；规划完再一次取齐。别的操作要引用其返回值的，仍当场读取。
- **必需项**：由模型在规划结束时标出；没有说清楚时全部按必需处理。这个判断靠模型，可能标错。
- **补取**：来源暂时读不到（`WORLD_UNAVAILABLE`）、快照变了或证据刚失效的，原样再取；其他失败把原因交给模型换条件。
- **读回**：每个列表最多读回 500 行，写作看到多少还受篇幅限制，没读全的写进检查提示。
- **停下问人**：不写作、不出文件，列出问题。用户回复“按现有数据继续写”后接着写，问题写进交付说明。只放行已经告诉过用户的问题，重新取数后出现新问题会再问；服务重启后也会再问一次。一份材料都没有时直接报错，不能继续。
- **口径**：同一字段对应多个指标时，核对过其中一个就算核对过，代码不判断报告用的是哪个指标。
- **记入缺口**：必需项最终仍缺时自动记入缺口账本；条件写错、无权限或查无此物的不记。
- **不合并计算**：未映射和时间口径不明的，在素材里写明不能合并；是否遵守靠模型和审核，代码不拦截。
- **回查**：成稿后按编号读回一次，确认内容没变；素材里找不到出处的数字，再到完整数据里找（每个列表最多 5000 行）。证据已失效时照常交付，并写明没能回查。只换格式或局部修改时不回查。

### 7.1 证据清单

AgentPod 随报告长期保存一张清单，每条只记：

| 内容 | 业务数据 | 本地材料 |
|---|---|---|
| 编号 | `pack_id` 与 `evidence_id` | 附件、条款或网页编号 |
| 来源 | 世界、实例、操作、参数 | 文件名、网址或“用户提供，未核对” |
| 时间与范围 | 业务截止、采集、接收、覆盖范围 | 上传或读取时间 |
| 检查 | 检查结果、映射版本、对齐状态 | 疑似合计行、空值等提示 |
| 指纹 | 服务端给的 `digest` | 本地计算 |

**已实现的部分**（`server/exec/evidenceManifest.ts`，格式见 `src/shared/evidenceManifest.ts`）：Native 分章写作在写作前生成清单，成稿后补上报告里的引用编号，随回复存在会话里，界面在回复下方展开查看。来自证据包的业务数据记 `pack_id`、`evidence_id`、服务端指纹、口径核对状态和回查结果；其余业务数据按第 8 节标 `prepared_by: "client"`（清单里的字段名是 `preparedBy`），指纹由 AgentPod 对返回的数据计算。用户的写作要求单独记一项“用户提供，未核对”。开启分段的分析同样有清单（第 7.2 节）；其他问答、数据故事流程和 Pi 执行的任务还没有。

清单不含业务数据的原始行，但含查询条件、来源名称和空值所在的字段名，按内部资料保管。证据包到期后，仍能查到报告当时用了什么；重新取数后，能判断数据是否变过。指纹不能还原数据，来源不保留历史时无法完整重现。

### 7.2 取数与分析分段

分章写作之外，Native 的分析也可以先取数、后分析（`server/exec/analysisSplit.ts`、`server/harness/analysis.ts`）。由设置里的“取数与分析分段”（`GatewaySettings.splitAnalysis`）开启，**默认关闭**，等对照实验证明值得再改默认值。

- **什么时候分**：提问要求分析原因、给建议或在对话里写短报告，并且有已载入的表格、桌面绑定的业务系统，或提问涉及现场业务。问现状、要图表看板、试算、要文件、要联网、命中自定义技能、附件超过 1.4 万字时，都走原流程。判断靠关键词，可能漏判或误判。
- **取数**：与分章写作用同一套代码，补取和停下问人的规则也相同。取数规划能看到最近几轮对话，只用来理解“它”“这个”指什么。桌面画布最近读到的数据也列为一份材料，标明“节选，未经检查”。
- **分析**：全新的一次模型调用，不提供工具，也看不到取数规划和工具返回，只看材料、取数时的问题、最近几轮对话和会话规则。
- **核对**：由代码核对数字出处，并按编号回查证据包；有找不到出处的数字时返工一次，仍有就在回答末尾列出。没有第二个模型审核结论是否成立。
- **取不到时**：没有相关数据可读，或取数规划调用失败，交回原流程；必需数据取不到且没有别的材料时，说明原因并结束，不写分析。
- **路由**：开启后，要读数据的分析不再由没有取数工具的 Direct 回答。

### 7.3 已确认的业务知识 `confirmed_knowledge@1`

世界服务可以发布由人确认过的指标口径、名称对应、规则和经验。它是一项普通的 `query` 操作，标 `produces: "confirmed_knowledge@1"`，不接受参数，不进证据包：

```json
{ "items": [ { "id": "k-1", "kind": "metric", "title": "良品率", "content": "返工件不算良品", "scope": "全厂", "confirmed_at": "2026-12-25T00:00:00Z" } ] }
```

- `kind` 是 `metric`、`mapping`、`rule` 或 `experience`。内容只有文字，不含业务数值、人名和会话原话。
- 使用证据包的两处（分章写作、第 7.2 节的分段分析）读到该来源的业务数据后，由代码读取并附在素材里，不靠模型想起来去查；单独读到知识不算取到材料。
- 它与第 4 节的 `alignment` 不同：`alignment` 按字段核对，会影响要不要停下问人；这里只给写作参考，不影响判断，也不改数值。
- 知识从 AgentPod 的“知识候选”导出，由世界服务的维护者导入。AgentPod 不直接写入来源。

## 8. 世界服务不支持时

AgentPod 用现有的 `world.query` 逐项读取，在内存里整理成同样结构的摘要，并标明 `prepared_by: "client"`。此时没有逐条的映射依据和对齐状态，只能照抄来源卡片声明的映射版本，并做空值、截断和覆盖检查，口径一律视为 `unconfirmed`。这类世界没有登记口径的地方，因此只在清单里标“口径未核对”，不为此停下问人。

## 9. 一致性检查

C19、C20、C23 已在 `server/world/conformance.ts` 实现，只对声明了证据包的世界运行。C21、C22、C24 需要真实业务参数，由世界服务自己的测试负责。

| 编号 | 检查 |
|---|---|
| C20 | 声明与工具列表一致；来源带实例标识 |
| C21 | 一项失败不影响其他项；失败项只有固定字段 |
| C22 | 按页读完的行数等于 `total`，各页 `digest` 相同 |
| C23 | 未知编号返回 `EVIDENCE_EXPIRED`，不透露是否存在过 |
| C24 | 数据不变时，两次生成的 `digest` 相同 |

到期、重启和换权限后的失效需要控制服务端才能验证，由世界服务自己的测试负责。

## 10. 实现顺序

1. MOM-MCP：补来源实例标识，用一个已有读取操作跑通生成、读取和失效。**（已实现）**
2. MOM-MCP：检查结果、映射版本和口径核对记录。**（已实现；清洗目前只用于客户文件，见 4.1）**
3. AgentPod：分章写作先保存证据清单。**（已实现，见 7.1）**
4. AgentPod：提交清单、总检查、补取一轮、按编号回查。**（已在 Native 分章写作实现，见第 7 节）**
5. AgentPod：分析也先取数、后分析。**（已实现，默认关闭，见 7.2）**
