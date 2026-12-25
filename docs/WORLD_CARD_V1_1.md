# 世界能力卡片 v1.1（草案）

> 状态：**草案 v0.5。** v0.2 依据 MOM-MCP 在 PR #277～#279 里的最新设计做了调整（见文末「修订记录」）。实现分五步进行，进度见 §10。
> 本文是 [WORLD_PROTOCOL.md](WORLD_PROTOCOL.md)（v1）的**向后兼容扩展**，只扩展 `world.describe` 的回包。
> `world.observe`、`world.subscribe` 的线上格式不变。
> 后续：命名查询（`query`）见 [v1.2 草案](WORLD_CARD_V1_2.md)。

## 1. 要解决什么问题

现行 `world.describe` 只告诉 AgentPod：接入档位、有哪些对象类型和事件种类、有哪些动作。这对「能不能调」够用，对下面四件事不够：

1. **模型怎么组合**：模型要知道每类数据出自哪个系统、有哪些字段、字段代表什么，才能跨世界对账，而不是凭名字猜。例如「车间完工 100 件」和「ERP 已过账 80 件」是两个来源的两件事，靠工单号才能对上。
2. **界面怎么展示**：「资产与能力 → 接入管理 → 外部世界与业务域管理」要显示「MES/MOM → OpenMES」和每项操作的状态，让实施人员核对。
3. **缺口怎么分析**：要区分「来源没有这项能力」和「有但当前读不到」，缺口分析才有可靠的供给侧。
4. **来源变了怎么发现**：同一业务域从一个系统切到另一个，AgentPod 要能发现，并让旧游标和旧分析标明出处。

## 2. 约定与分工

这些是已经和用户确认的前提，本文不再讨论：

| 约定 | 含义 |
|---|---|
| 世界 =（工厂，业务域） | 一个连接对应一个业务域。协议里仍然没有 `world_id`、`run_id`，也没有「工厂」字段 |
| 一个 AgentPod 只连一个工厂 | 工厂身份由部署承载，不进协议 |
| 每个业务域只有一个权威来源 | 域绑定哪个系统、启用哪些操作，是 **MOM-MCP 部署配置**的事 |
| 清单放在 `describe` 里 | 不新增动态 `tools/list`，三个工具名不变 |
| AgentPod 只能收窄 | 模型最终看到的 = 世界提供的 ∩ AgentPod 开启的 ∩ 当前用户有权的。AgentPod 不能拓宽，也不能改道 |
| 来源故障不回退 | 沿用现行规则：显式报 `WORLD_UNAVAILABLE`，不转去别的来源或模拟数据 |

分工的三层：

| 层 | 谁负责 |
|---|---|
| 一个操作内部调几个原生接口、字段怎么统一 | MOM-MCP |
| 业务域绑定哪个系统、启用哪些操作 | MOM-MCP 的部署配置 |
| 跨域或跨世界的分析（如完工量对账过账量） | AgentPod 里的模型或 DAG |

第三层 MOM-MCP 不做，所以卡片必须给出**来源标签**、**标识符**和**字段口径**，让模型有依据地组合。

## 3. 兼容方式

- `protocol_version` **仍为 1**。v1.1 只在 `capabilities` 里新增可选字段，符合 WORLD_PROTOCOL.md §6「回包新增可选字段，客户端忽略未知字段」。
- 新字段全部可选。服务端不返回它们时，客户端按「**基础卡片**」处理：用现有的 `object_types` 和 `event_kinds` 推出最简的操作列表（状态一律视为 `enabled`，没有字段和标识符信息），界面标注「该世界未提供详细卡片」。
- 用 `card_version` 表示卡片格式，值为 `"1.1"`。没有这个字段就是基础卡片。
- 线上格式沿用 snake_case；`state`、`payload`、`parameters_schema` 仍是业务内容，原样透传。

## 4. 新增字段

### 4.1 回包示意

下例**仅为说明格式的虚构示例**，不是 MOM-MCP 当前的实际输出。

```json
{
  "ok": true, "protocol_version": 1,
  "capabilities": {
    "access_mode": "read_only",
    "object_types": ["work_order"],
    "event_kinds": [],
    "snapshot_consistency": "per_source",
    "actions": [],

    "card_version": "1.1",
    "card_revision": "r-7f3a9c",
    "domain": { "id": "mes", "label": "MES/MOM" },
    "source": { "system": "openmes", "label": "OpenMES", "instance": "plant-a", "version": "faccc52", "mapping_version": "0.1" },

    "identifiers": [
      { "kind": "work_order_no", "label": "工单号", "object_types": ["work_order"], "field": "order_no" }
    ],

    "operations": [
      {
        "id": "mes.work_order.read_status",
        "label": "读工单",
        "capability": "work_order",
        "kind": "observe",
        "object_type": "work_order",
        "mode": "get",
        "status": "enabled",
        "maturity": "verified",
        "fields": [
          { "name": "order_no", "type": "string", "meaning": "工单号", "identifier_kind": "work_order_no" },
          { "name": "status", "type": "string", "meaning": "来源系统原始状态，未改写" },
          { "name": "planned_qty", "type": "integer", "unit": "件", "meaning": "计划数量", "nullable": true },
          { "name": "completed_qty", "type": "integer", "unit": "件", "meaning": "车间报工累计完成数量，不代表财务已过账", "nullable": true }
        ],
        "scope": {
          "limits": [
            { "dimension": "site", "value": "WA", "enforcement": "binding" },
            { "dimension": "line", "enforcement": "unverified" }
          ],
          "note": "只能读已绑定站点内的工单"
        },
        "freshness": { "mode": "live" }
      },
      {
        "id": "mes.downtime.read",
        "label": "读停机记录",
        "capability": "equipment",
        "kind": "observe",
        "object_type": "downtime",
        "mode": "list",
        "status": "not_connected",
        "reason": "source_lacks_capability"
      }
    ]
  }
}
```

### 4.2 字段说明

**卡片级**

| 字段 | 含义 |
|---|---|
| `card_version` | 卡片格式版本，当前 `"1.1"`。缺失则为基础卡片 |
| `card_revision` | 卡片内容的不透明版本串。内容有任何变化它就变。客户端只比较是否相等，用来发现「卡片变了」 |
| `domain` | 本世界的业务域：`id`（稳定的机器标识，如 `mes`、`erp`）和 `label`（人读名称） |
| `source` | 本世界当前的权威来源，见下 |
| `identifiers` | 本世界里可用于跨世界对账的标识符，见 §4.3 |
| `operations` | 操作清单，见 §4.4 |

**`source`**

| 字段 | 含义 |
|---|---|
| `system` | 来源系统的稳定标识（如 `openmes`、`odoo`、`carbon`） |
| `label` | 人读名称，界面和模型回答里使用 |
| `instance` | 可选。来源实例的人读别名，用于区分同一系统的多个实例（比如两套 Odoo）。参与「来源是否变了」的判断 |
| `version` | 来源系统的版本或固定修订，**只用于相等比较和展示**，不解析 |
| `mapping_version` | MOM-MCP 把该来源映射成统一操作的映射版本，同样只比较相等 |

> 协议里**不出现**「仿真」或「真实」这类字段，沿用 WORLD_ADAPTER.md 的原则。`source.label` 和 `state` 里来源想怎么标注是它的事，AgentPod 只透传。

### 4.3 标识符 `identifiers`

用来让模型在两个世界之间对上同一件事。

| 字段 | 含义 |
|---|---|
| `kind` | 标识符的**业务类型**，跨世界共用的词汇，如 `work_order_no`、`lot_no`、`posting_receipt_no` |
| `label` | 人读名称 |
| `object_types` | 这个标识符出现在哪些对象类型上 |
| `field` | 它在对象 `state` 里的字段名 |

规则：

- **只有 `kind` 相同、值精确相等，才能认为是同一个业务实体。** 模型不得按名称相似、数字相近来推断关联。
- `kind` 的词汇表不由协议规定，由 MOM-MCP 一侧维护，两个世界用同一个 `kind` 才有可比性。第一版建议先收敛到少数几个（工单号、批次号、物料编号、设备编号、过账回执号），见 §8 的待定项。
- 同一个 `kind` 在两个来源里值的格式不同（比如前缀不同）是常见的。是否由 MOM-MCP 统一格式，也在待定项里。

### 4.4 操作 `operations`

一项操作是**可以独立开关、独立验收的最小业务动作**。AgentPod 的「启用与授权」页按它逐项开关。

| 字段 | 含义 |
|---|---|
| `id` | 稳定的操作标识，建议格式 `<域>.<对象>.<动作>`，如 `mes.work_order.read_status`（与 MOM-MCP 的命名一致）。**切换来源时必须保持不变**，这样模型和已保存的分析不受影响。客户端只要求它非空、不超过 120 字符、只含字母数字和 `_ . -`；不符合建议格式只记警告，不拒收 |
| `label` | 人读名称 |
| `capability` | 所属能力（第二层分组），如 `work_order`、`equipment`。只用于分组展示 |
| `kind` | `observe`（对应 `world.observe`）、`subscribe`（对应 `world.subscribe`）、`write`（第二阶段，v1.1 只保留名字） |
| `object_type` | `kind` 为 `observe` 时作用的对象类型 |
| `mode` | `observe` 的取法：`get`（按 `id` 取单个）、`list`（取一类） |
| `event_kinds` | `kind` 为 `subscribe` 时可订阅的事件种类 |
| `status` | 状态，见 §4.5 |
| `reason` | 非 `enabled` 时的原因代码，见 §4.5 |
| `maturity` | 可选。`verified`（已通过来源侧验收）、`prototype`（原型，数据可能来自快照）。**缺省视为 `unknown`**，界面据此提示，模型回答里也不应把原型数据说成已验证 |
| `fields` | 该操作返回的 `state` 字段说明，见 §4.6 |
| `scope` | 可见范围，见 §4.7 |
| `freshness` | 数据新鲜度，见 §4.8 |

**操作与现有调用的对应关系**（这是 AgentPod 能收窄的前提）：

- `observe` + `object_type` + `mode`：恰好对应一次 `world.observe`。`mode: "get"` 对应带 `selection.id`，`mode: "list"` 对应不带 `id`。
- 因此 AgentPod 收窄某项操作时，可以在**不改 observe 线上格式**的前提下拦截对应调用，被关掉的调用不会到达服务端。
- 同一个对象类型的 `get` 和 `list` 是两项操作，可以分别开关。
- **多项操作可以共用同一个（`object_type`，`mode`）**，比如 MOM-MCP 的原型里，按字段子集拆出 `read_status` 和 `read_progress` 两项。这时 AgentPod 的拦截粒度就是（`object_type`，`mode`）：只有对应的操作**全部**关闭，这个调用才被拦截。要真正按字段限制，只能由服务端不返回（见 §8）。
- `fields` **只是说明**，AgentPod 无法在客户端按字段过滤。需要字段级限制时，必须由服务端不返回，见 §8。

### 4.5 状态与原因

| `status` | 含义 | 模型能调吗 |
|---|---|---|
| `enabled` | 工厂已启用，来源具备，当前可用 | 可以 |
| `not_connected` | **来源没有这项能力**，或 MOM-MCP 尚未适配、映射被暂停。这是缺口分析的供给侧依据 | 不可以。客户端预先拦截，返回 `UNSUPPORTED_CAPABILITY`，不发给服务端 |
| `source_unavailable` | 能力存在，但来源描述时刻读不到 | 客户端**不预先拦截**，照常发给服务端，由服务端实时判断；服务端仍不可用则返回 `WORLD_UNAVAILABLE`，**不转去别的来源** |

`reason` 的第一版取值（待定，见 §8）：

| 代码 | 配合的状态 |
|---|---|
| `source_lacks_capability` | `not_connected` |
| `not_adapted` | `not_connected`：来源有，MOM-MCP 还没适配 |
| `mapping_suspended` | `not_connected`：映射被暂停或缺失。MOM-MCP 的设计写明「暂停或映射缺失时操作不可用，运行时不自动切换来源」 |
| `source_down` | `source_unavailable`：来源不可达 |
| `source_auth` | `source_unavailable`：身份被来源拒绝 |

**哪些操作会出现在清单里**：

- 工厂已启用的操作：出现，状态为 `enabled`、`source_unavailable` 或 `not_connected`。
- 厂商发布了、但这个工厂**没有启用**的操作：**不出现**。这样不会向客户端暴露厂商的整套能力目录，也符合「客户端只看到工厂已启用的工具」。

> 这一点有取舍：不出现，就意味着缺口分析看不到「工厂没打算启用的」能力。我倾向保持不出现，缺口只统计「工厂想用却没有」的。见 §8 待定项 3。

状态是描述时刻的快照。`source_unavailable` 可能随时变化，所以**每次调用仍由服务端重新校验**，卡片只用于发现。

### 4.6 字段说明 `fields`

| 字段 | 含义 |
|---|---|
| `name` | `state` 里的键名 |
| `type` | `string`、`integer`、`number`、`boolean`、`timestamp`、`object` 之一 |
| `unit` | 计量单位，可选 |
| `meaning` | 字段的**业务含义**，一句话，必须能区分同名异义，如「车间报工累计完成数量，不代表财务已过账」 |
| `nullable` | `true` 表示可能为 `null` |
| `null_means` | 可选。`null` 的含义（可空字段省略键与 `null` 同义）。约定：**`null` 表示缺少证据，不表示零** |
| `identifier_kind` | 可选。这个字段是 §4.3 里哪种标识符 |

规则：

- 同样叫「数量」的字段，只要业务含义不同（车间完工、财务过账、盘点实点），`meaning` 就必须写清，不得只写「数量」。
- **缺证据与零必须区分。** MOM-MCP 的分析读取文档已经这样做：分母缺证据时结果为 `null`，不是 0。卡片里用 `nullable` 和 `null_means` 把它声明出来，模型回答时才不会把缺数据说成「没有」。

### 4.7 范围 `scope`

用来让模型知道**自己看到的是不是全貌**。

| 字段 | 含义 |
|---|---|
| `limits[]` | 每项一个限制 |
| `limits[].dimension` | `site`、`line`、`company`、`record`、`time_window` 等 |
| `limits[].value` | 限制的取值，可选（比如不便透露时省略） |
| `limits[].enforcement` | **谁在执行这个限制**：`source`（来源系统自己按身份限制）、`binding`（MOM-MCP 按可信绑定限制）、`unverified`（没有验证过是否被执行） |
| `note` | 来源侧自由文本，客户端不转发 |

客户端透传范围维度与执行方式。只展示来源已公开的站点、产线、公司、工厂、车间、部门、设备、仓库、记录、班次及时间窗的安全短值。运行号、路径、认证信息、未知维度取值不展示，不从部署配置或业务数据补齐。例：`site=SITE-A`（binding）、`run`（binding，值未公开）、`line`（unverified）不能证明全厂覆盖。缺少范围或时间窗时明确标注；分页上限与已截断分开说明，观测时刻不代表统计时间窗。

为什么要有 `enforcement`：MOM-MCP 的盘点文档（`docs/EXTERNAL_ANALYSIS_COVERAGE.md`）记录了一个实测：OpenMES 的 `/oee`、`/downtimes` 在同租户内，只分配到一条产线的令牌**仍能读到另一条产线的记录**。接口身份验证和产线范围是两种不同的检查。所以「声明了产线范围」和「范围确实被执行」不能画等号。`unverified` 就是对这种情况的诚实标注：模型看到它，就不应声称「这是全厂数据」或「只有这条产线」。

### 4.8 新鲜度 `freshness`

| 字段 | 含义 |
|---|---|
| `mode` | `live`（每次调用实时读来源）、`snapshot`（读的是某时刻的快照）、`periodic`（周期同步） |
| `max_age_seconds` | 可选。数据最长可能滞后多久 |

`observe` 回包里的 `as_of` 仍是每次调用的实际观测时间，模型回答时以它为准。`freshness` 只是事先的声明。

## 5. 客户端（AgentPod）要做的校验与行为

这些是 AgentPod 侧的规则，实现时会写进 `server/world/validate.ts` 和 `registry.ts`。

**校验（失败按 `INVALID_SOURCE_RESPONSE` 拒收整张卡片，第 3 条的未知 `kind` 除外）：**

1. `operations[].id` 在卡片内不重复。
2. `observe` 操作必须有 `object_type` 和 `mode`；`subscribe` 操作必须有 `event_kinds`。
3. `status` 只能取已知值。`kind` 是字符串但不认识（比如将来新增的类型）的操作**被忽略并记警告，其余操作照常使用**；`kind` 缺失或不是字符串仍拒收整卡。被忽略的操作仍要有合法的 `id`（卡片内不重复）和 `label`、`capability`，也计入操作数上限；它自己类型的 `status` 等约定客户端不认识，不检查。被忽略的操作不能被开关、也不会被调用，只作为警告展示（一致性检查 C10 为 `warn`，不是失败）。
4. `identifiers[].kind` 在卡片内不重复。
5. `fields[].identifier_kind` 和 `identifiers[].kind` 要能对上。
6. 卡片大小有上限（操作数、字段数、总字符数）。超出时拒收，不静默截断。

**与旧字段保持一致：**

- `object_types` 应等于所有 `enabled` 的 `observe` 操作的对象类型集合。不一致时，**以更窄的为准**（取交集），并记日志。这保证「只能收窄」。
- `event_kinds`、`actions` 同理。

**每个业务域只有一个权威世界（AgentPod 侧强制）**

- 在首次业务读取前探测已配置的权威世界。两个已连接的世界声明相同 `domain.id` 时，两个世界都返回 `ACCESS_DENIED`。同一业务域同一时刻只绑定一个外部来源；换来源时先断开旧连接；来源离线不等于断开，另一个不会自动顶上。
- 业务域取卡片的 `domain.id`。基础卡片须由部署方在 [接入配置](WORLD_ADAPTER.md) 声明 `domain`。缺域仅供诊断，配置与卡片冲突时拒绝使用。
- 检查按业务域而不是按外部系统：同一个外部系统可以用两个身份（不同业务域）接入。
- 这只防止配置错误，**不是**让 AgentPod 去选来源。选哪个系统仍是 MOM-MCP 部署配置的事（见 §8 第 1 项）。

**收窄：**

- AgentPod 的开关只能把 `enabled` 操作关掉，不能把 `not_connected` 或 `source_unavailable` 的打开，更不能新增。
- 被关掉的操作，对应的 `observe` 调用在客户端被拦截，返回 `ACCESS_DENIED`，**不会发给服务端**。开关保存在 `.agentpod_world_policy.json`（已 gitignore），文件里只有「关掉了哪些操作」，没有任何能打开世界未提供操作的字段；文件损坏时全部世界停用，直到修复。
- 写操作默认关闭。卡片更新后新增的写操作也默认关闭；新增的读操作默认跟随世界。

**来源变化：**

- AgentPod 保存已确认的系统、实例、版本、映射版本和卡片修订。任一变化，界面给出提示。
- 其中 `source.system` 或 `source.instance` 变化（比如 OpenMES 换成 Carbon，或换了另一套 Odoo）时：已发出的游标一律作废（游标里带来源标识，不符返回 `CURSOR_EXPIRED`），已保存的分析需标明出自哪个来源和版本。
- 实例明确且系统与实例不变时，仅修订号或版本变化不作废事件游标。缺少实例时，重新握手或重启后必须重新观测。查询引用在换源、刷新、撤权或注册表重建后失效。

**给模型的卡片（`world_describe` 工具）：**

- 只给模型必要的部分：来源标签、操作的 `id`、`label`、`status`、字段名和 `meaning`、标识符、经筛选的 `scope.limits`（含 source、binding、unverified）。不给 `reason` 的内部细节，也不给来源版本和映射版本。
- 被 AgentPod 策略关掉的操作，模型看不到；`not_connected` 的操作保留，让模型知道「这类数据没接入」。
- 默认只给紧凑的操作清单（不含字段明细），指定 `capability` 或 `operation_id` 才展开字段。
- 卡片太大时按能力分组分页给，不整张塞进上下文。
- 模型回答里引用数据时，要带来源标签（例如「生产进度（OpenMES）」）。

## 6. 对一致性检查的影响

在 C01–C09 之外，新增只对「声明了 `card_version: "1.1"`」的世界生效的检查：

| 编号 | 检查 |
|---|---|
| C10 | 卡片通过 §5 的结构校验。结构不合格的卡片只让 C10 失败，不连累 C02 起的基础检查；软问题（如操作标识不以域开头）报为提醒 |
| C11 | `object_types` 与卡片里可用（非 `not_connected`）的 observe 操作所涉对象类型一致 |
| C12 | 对 `not_connected` 的 observe 操作发起读取，服务端自己也返回 `UNSUPPORTED_CAPABILITY`（客户端预拦截只是第二道防线）。卡片里没有这类操作则跳过 |
| C13 | 同一个世界连续两次 `describe`，在世界没变的前提下 `card_revision` 相同 |
| C14 | 标识符声明的字段，出现在对应对象类型的某项 observe 操作的 `fields` 里（该对象类型有字段说明时才检查） |

没声明 `card_version` 的世界不受影响，继续只跑 C01–C09。

## 7. 与 MOM-MCP 现状的对照

依据：我读过的 MOM-MCP 文档，包括 `docs/EXTERNAL_ADAPTER_DESIGN.md`、`docs/acceptance/ADAPTER_CAPABILITIES.md`、`docs/EXTERNAL_ANALYSIS_COVERAGE.md`、`docs/EXTERNAL_ANALYSIS_LIVE_READS.md`，以及 PR #277、#278 的说明。下表只写我在这些文档里**看到的**；没找到的写「未找到」，不代表它不存在。

| 卡片内容 | MOM-MCP 现状 | 差距 |
|---|---|---|
| `source` 来源标签与版本 | 文档里有固定的来源版本（如 OpenMES `faccc52…`、Odoo `19.0-20261112`） | 需要放进 `describe` |
| `mapping_version` | 有：工单观测映射版本，Odoo 与 Carbon 社区 REST 为 `0.2`，OpenMES 与 Carbon 原生 MCP 为 `0.1` | 需要放进 `describe` |
| `domain`（业务域绑定） | PR #277 的设计文档（`docs/ANALYSIS_WORKBENCH_DESIGN.md`，草稿未合并）已有「业务域 → 能力 → 操作」的模型和操作标识（如 `mes.work_order.read_status`），原型里可为 MES/MOM 和 ERP 各选一个来源。**主线上还没有**，世界协议目前的 `describe` 也没有 | 需要把它放进 `describe`，并明确由谁维护（见 §8 第 1 项） |
| 来源不可用时不切换 | 有：`EXTERNAL_ADAPTER_DESIGN.md` 写明「指定但不可用 → 返回结构化不可用错误……禁止切换到其他数据源或模拟模式」 | 已一致 |
| `operations` 与 `status` | 文档里有分析读取的原型清单，正式接入的来源签收为 0/3 | 需要定义操作清单；`not_connected` 在现状里会很常见 |
| `maturity` | 文档区分「已验证」和「原型」，并写明正式工具目录和权限不在原型里 | 需要显式字段 |
| `scope.enforcement` | 文档有实测：OpenMES 的 `/oee`、`/downtimes` 可跨已分配产线读取，需要可信产线绑定来限制 | 需要显式字段 |
| `fields` 含义 | 分析读取文档对「缺证据为 `null`」有明确口径 | 需要放进卡片 |
| `identifiers` | 未找到跨来源的标识符词汇表 | 需要 MOM-MCP 一侧定词汇表 |
| `card_revision` | 未找到；PR #277 的原型提到「历史调用保留原映射修订」，并把软件版本和映射版本分开记录，方向相近，但那是静态原型，文档写明发布和回滚属于后续阶段 | 需要新增 |
| `source.instance` | PR #277 的调用观测记录「来源实例别名」 | 需要放进 `describe` |

PR #277 的「映射变更影响预览」和本文 §5「来源变化」要解决的是同一类问题，建议两边设计时互相参照。

## 8. 待定事项

标 **【需 MOM-MCP】** 的要和 MOM-MCP 一侧一起定，其余 AgentPod 自己定。

1. **【已决定】业务域绑定由谁维护。** MOM-MCP 的设计文档写的是：「若工厂用 AgentPod 管理接入，AgentPod 维护该厂业务域唯一来源、操作启用和员工授权」，同时又说来源地址、站点和凭据引用由 MOM-MCP 部署方维护。用户已确认折中方案：**选哪个系统（域 → 来源）留在 MOM-MCP 的部署配置**，AgentPod 因为不认识具体系统，没法替它选；AgentPod 负责**操作启用**（只能收窄）、**域唯一性检查**和**员工授权**（员工授权要等登录与角色，见第 12 项）。如果以后要由 AgentPod 来选来源，AgentPod 就得认识候选系统，这会破坏「AgentPod 不认识任何具体系统」的前提，需要先改这个前提。需要 MOM-MCP 一侧知悉：它的设计文档里「AgentPod 维护域唯一来源」那句，按此决定应改为「AgentPod 检查域唯一，不维护来源」。
2. **【需 MOM-MCP】`identifiers.kind` 词汇表和值的格式。** 谁维护、第一版有哪几个、两个来源值格式不同时是否由 MOM-MCP 统一。
3. **【需 MOM-MCP】工厂没启用的操作是否出现在清单里。** 本文倾向不出现。如果缺口分析需要「厂商有但工厂没启用」，那应该是 MOM-MCP 配置侧的另一份清单，不进 `describe`。
4. **【需 MOM-MCP】字段级访问范围。** 本文第一版**不做**。需要时由服务端不返回，卡片 `fields` 只列实际返回的字段。
5. **`reason` 的取值集合。** 第一版四个是否够用。
6. **`card_revision` 的生成方式。** 服务端自己决定，只要求「内容变则变，不变则不变」。
7. **`describe` 的调用时机。** 现在是连接时调一次。卡片带 `source_unavailable` 这类会变的状态，AgentPod 是否在界面打开时、每次会话开始时重新取。我倾向：界面打开和会话开始时取，调用前不取（调用本身会校验）。
8. **`maturity` 是否进协议，还是 MOM-MCP 自己的内部状态。** 我倾向进协议，因为它直接影响模型回答的措辞。
9. **写操作的卡片表达。** `kind: "write"` 在 v1.1 只保留名字。批准流程和确认条件放到第二阶段，与登录一起设计，因为批准需要知道是谁批的。
10. **多个来源同时存在时的 `source`。** v1.1 假设一个世界只有一个权威来源。如果将来一个域需要组合多个来源，要另行设计，不在本文范围。
11. **分析类读取放在哪里。** MOM-MCP 已有十个只读分析读取（物料缺口、设备效率、库存窗口、质量批次等），它们是**带参数的查询**（窗口、范围），返回带分母的派生指标，不是对象状态，用 `world.observe` 表达很别扭。MOM-MCP 也写明它们是独立的只读 MCP 进程，不属于世界协议，两者分别展示。本文**不处理**它们。倾向是将来在协议里新增一种 `query` 类操作（v1.2 候选），先等 MOM-MCP 把其中几项走完会签。 **已有方案：见 [v1.2 草案](WORLD_CARD_V1_2.md)（`query` 操作与 `world.query`）。**
12. **员工身份与租户。** MOM-MCP 期望调用方携带员工身份和租户，世界协议目前没有这类参数，一个连接绑定一个启动身份。单用户阶段不受影响；多员工要等登录与角色之后一起设计。
13. **按字段子集拆分的操作。** 见 §4.4：共用同一（`object_type`，`mode`）时只能整体开关，字段级限制只能由服务端做。

## 9. 不做什么

- 不在 AgentPod 里认识任何具体系统，不做系统专属字段映射。
- 不让 AgentPod 改道或补位：同域的另一个来源能提供某项能力，AgentPod 也不会去用。
- 不在卡片里携带凭据、连接地址、内部路径。
- 不改 `observe` 和 `subscribe` 的线上格式。
- 不做字段级访问控制、不做按用户的授权（登录之后再做）。
- 不实现任何代码。本文通过后，实现范围见 §10。

## 10. 实现范围与进度（AgentPod 侧）

分三步，每步一个独立的 PR，都先用假的世界服务验证，不依赖 MOM-MCP：

| 步骤 | 内容 | 状态 |
|---|---|---|
| 1 | 卡片类型、解码与校验；基础卡片兜底；按卡片预拦截；每个业务域只有一个世界的检查；假世界服务支持 v1.1 卡片；一致性检查 C10–C14 | 已完成（本 PR） |
| 2 | 按操作收窄（策略文件 `.agentpod_world_policy.json`，只能关、不能开）；来源变化检测与确认；游标带来源标识 | 已完成（[#38](https://github.com/Grant-Huang/AgentPod/pull/38)） |
| 3 | 给模型的 `world_describe` 工具和提示词规则（带来源标签、不猜关联）；`world_observe` 标明来源与成熟度 | 已完成（[#40](https://github.com/Grant-Huang/AgentPod/pull/40)，#39 误合进了 #38 的分支，由 #40 补合到 main） |
| 4 | 设置里的「外部世界」页（连接只读）和 `/api/world/*` 接口：连接状态与测试、能力与启用开关、来源变化确认、模型视图 | 已完成（本 PR） |
| 5 | 缺口记录：`record_gap` 工具（要有证据）、本机账本、`/api/gaps` 接口、设置页「缺口」子页；详见 [WORLD_GAP_LEDGER.md](WORLD_GAP_LEDGER.md) | 已完成（本 PR） |

### 步骤 4 的范围与取舍

- **三个子页**：连接 / 能力与启用 / 模型视图。「能力与启用」把同一个操作的状态、字段口径和开关放在一处，核对时不用来回切换。
- **连接只读**：接口里**没有**新增、修改、删除世界的入口，任何响应都**不含**命令、参数、环境变量或路径。「测试连接」会另起一个独立进程跑一致性检查，同一世界同时只允许一个测试。
- **开关只能关**：只能关闭世界已经提供的操作；`not_connected` 的操作开关不可用；`write` 类操作在批准流程做出来之前也不可开。
- **员工授权没有做**：现在是单用户，授权维度等登录与角色一起设计。
- **没有登记 HTTP 之外的写入面**：所有 `/api/world/*` 都在登录门之后（`tests/auth.test.ts` 已覆盖未登录返回 401）。

之后不在本轮的：员工授权。

## 修订记录

- **v0.5**：§5 第 3 条：未知 `kind` 的操作忽略并警告，不再拒收整卡（为 [v1.2](WORLD_CARD_V1_2.md) 以及将来新增操作类型做前向兼容）。

- **v0.4**：§10 加入步骤 5（缺口记录）。

- **v0.3**：用户确认 §8 第 1 项折中方案；§10 加入步骤 4（「外部世界」设置页与 `/api/world/*`）。

- **v0.2**：依据 MOM-MCP PR #277～#279 调整。
  - 新增 `source.instance`；操作标识建议用 `<域>.<对象>.<动作>`。
  - 放宽「同一（对象类型，取法）只能有一项启用操作」：多项操作可共用，拦截粒度是（对象类型，取法）。
  - 新增「每个业务域只有一个世界」的客户端检查；游标带来源标识。
  - `source_unavailable` 改为客户端不预先拦截，`not_connected` 才预先拦截；新增原因 `mapping_suspended`。
  - §8 第 1 项改为需要用户拍板：MOM-MCP 设计里写的「AgentPod 维护域唯一来源」与「AgentPod 不认识具体系统」有张力；新增第 11–13 项（分析类读取、员工身份、字段子集操作）。
- **v0.1**：初稿（已合并为 [#36](https://github.com/Grant-Huang/AgentPod/pull/36)）。
