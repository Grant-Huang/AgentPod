# MOM-MCP 对接缺口记录（Gap）

> **时点快照，不是长期事实。** 基线：MOM-MCP 仓库 `master` 提交 `4876663`（2026-12-13）；G1 在 `df1e164`（同日）复核过。
> MOM-MCP 仍在设计和开发中，依赖本文结论之前请先重新核对最新提交。
> 本文只记录 AgentPod 与 MOM-MCP 对接上「已经确认的差距」。真实环境里还没验证的部分在
> [`docs/DEPLOYMENT_TEST_CHECKLIST.md`](DEPLOYMENT_TEST_CHECKLIST.md)，不重复。

## 1. 自上次核对以来 MOM-MCP 的变化

| 变化 | 来源 | 对 AgentPod 的意义 |
| :-- | :-- | :-- |
| `source.label` 改成给人看的名称（`OpenMES` / `Odoo` / `Carbon`），不再是系统标识 | MOM-MCP #287 | 设置页能直接显示可读来源名 |
| 快照里可带 `source_instance`、`source_version`（各限 128 字符），卡片据此填 `source.instance` / `source.version` | #287 | 来源版本变化检测有了数据来源，**前提是部署方给快照填了这两个字段** |
| 新增联合启动脚本：一条命令同时拉起工作台与带令牌的 MCP 监听；`/MCP` 与 `/mcp` 都可用，无令牌或令牌错返回 401 | #288 | 部署方式明确，AgentPod 只需要填地址和令牌 |
| `/MCP` 默认发布 World Protocol 工具（`world.describe` / `observe` / `subscribe` / `query`），不再需要显式旗标 | MOM-MCP#289 | 默认部署即可被 AgentPod 使用，缺口 G1 关闭 |
| 设计文档把分工写成与我们商定的一致：来源绑定、快照刷新与过期撤权、令牌签发、服务运行都归 MOM-MCP 部署方；AgentPod 不启动、不回收服务，不维护来源，来源不可用时不替代 | 其设计文档 | 与 AgentPod 的「不回退」「只收窄不拓宽」一致 |

## 2. 本次实测结果（AgentPod 真实代码对 MOM-MCP 真实二进制）

被测对象：MOM-MCP 的 `analysis_snapshot` 示例，加载其自带的脱敏演示快照，用 AgentPod 的一致性检查 CLI 与真实 HTTP 调用器。

| 场景 | 结果 |
| :-- | :-- |
| stdio，带 `--world-card-v1-2` | 11 项通过，0 失败，2 项提醒（C02、C11：没有 `object_types`），2 项跳过（C12 无 `not_connected` 操作；C18 无零必填参数的启用操作） |
| stdio，**不带** `--world-card-v1-2`（基线 `4876663` 时的默认形态） | **C01 失败，0 项通过**（"MCP 协议错误"）。**此行已过时**：MOM-MCP#289 之后默认就带 World Protocol，见 G1 |
| HTTP `/mcp`，带令牌 | 与 stdio 带参数一致：11 / 0 / 2 / 2 |
| HTTP `/MCP`（大写） | 同上 |
| HTTP 不带令牌 / 令牌错 | 均为"MCP 服务拒绝了访问凭据"，不泄露细节 |

卡片内容：`cardVersion` / `cardRevision` / `domain` / `source` / `identifiers` / `operations`。
`source` 为 `{system: "openmes", label: "OpenMES", version: "unknown", mappingVersion: "analysis-snapshot-v1"}`，无 `instance`（演示快照没填）。
`identifiers` 是空数组。操作只有两个，都是 `query` 类、已启用、成熟度为原型：`mes.work_order.find`、`mes.work_order.read_delay`。

**没有验证的**：真实 Odoo / OpenMES / Carbon 来源；带真实 `source_instance` / `source_version` 的快照；生产站点绑定；TLS 与反向代理；令牌轮换与撤销；联合启动脚本本身（我读了脚本，没有执行）；MOM-MCP 工作台。

## 3. MOM-MCP 一侧的缺口

| ID | 缺口 | 影响 | 建议 |
| :-- | :-- | :-- | :-- |
| G1 | ~~`--world-card-v1-2` 是显式开启的试用选项，默认形态没有它~~ **已解决**：MOM-MCP#289（`default-world-card-v12`）起 `/MCP` 默认发布 World Protocol | 原先按默认方式部署，AgentPod 在 C01 就连不上 | 已用 MOM-MCP `master` `df1e164` 的真实二进制、**不带该旗标**启动复核：一致性检查通过，经 AgentPod 工具面 `world_query` 两步查询走通（`tests/world-http-real.test.ts`）。旗标本身是否还保留，不影响 AgentPod |
| G2 | `source.version` 为 `unknown`、`source.instance` 缺失，除非快照里填了对应字段；启动脚本没有对应参数 | AgentPod 无法显示"哪个工厂的哪个实例、什么版本"，也检测不到来源升级 | 确认真实快照的生成流程会填这两项；演示数据不能代表真实情况 |
| G3 | `identifiers` 为空，且是有意的：跨系统编号规则还没会签 | 无法在 OpenMES 与 Odoo 之间用统一编号对账 | 等对方会签；AgentPod 不应在客户端猜测编号规则 |
| G4 | 只有 2 个原型成熟度的工单操作，没有 `object_types`，没有设备、库存、质量 | 能力卡片展示和缺口分析的可用面很窄 | 排期时按 AgentPod 缺口账本里出现最多的问题排优先级，不凭空选对象 |
| G5 | C18 因"没有无必填参数的启用操作"被跳过 | AgentPod 没法真的调用一次来验证端到端 | 需要双方先约定"安全示例参数"字段；这是协议扩展，先在 AgentPod 侧提案，不算 MOM-MCP 的缺陷 |
| G6 | 数据是授权的静态快照 | AgentPod 桌面里的"实时"只是快照意义上的实时；刷新、过期、撤权全在部署方 | 在部署文档里写明，避免使用者误以为连的是实时产线 |

## 4. AgentPod 一侧的缺口

| ID | 缺口 | 说明 |
| :-- | :-- | :-- |
| A1 | **HTTP 连接失败的原因被隐藏** | **已解决**（F-WLD-12）。起因：端口选了 4190（Fetch 规范的"被禁端口"），Node 的 `fetch` 直接拒绝，AgentPod 只显示通用文案，只有直接调 `fetch` 才看到 `bad port`。现在被禁端口、拒绝连接、域名解析失败、证书错误、重定向会给出固定的原因提示，设置页的连接测试也会带上，不含地址、端口与令牌。域名解析与证书两类只用模拟错误验证过，真实网络下的表现未验证 |
| A2 | 员工身份与按员工授权未做 | MOM-MCP 的设计要求"不可把一个员工的快照或工具缓存复用给另一个员工"，并要从登录会话取员工与工厂身份。AgentPod 现在是单用户登录门，没有按员工隔离的连接与缓存 |
| A3 | "连接 MOM-MCP"的启用与验证入口只有只读设置页加连接测试 | 按商定的分工这是对的（不新建连接），但 MOM-MCP 设计里写的"启用/验证入口"具体长什么样没有对齐 |

## 5. 部署时的两个具体注意点

1. `--mcp-port` **不要选 Fetch 规范的被禁端口**（例如 4190）。选了会连接失败（AgentPod 现在会明确提示端口被禁用）。MOM-MCP 默认的 4181 是可用的。
2. 令牌文件内容必须是 **64 位十六进制**，否则 MOM-MCP 拒绝启动监听。生成方式：

```bash
python3 -c 'import secrets;print(secrets.token_hex(32))'
```

AgentPod 侧配置（令牌只通过环境变量，不写进配置文件）：

```json
{"worlds":[{"id":"mom_mes","label":"MOM-MCP 工单快照","type":"mcp-world","url":"https://<实际域名>/mcp","tokenEnv":"MOM_MCP_TOKEN"}]}
```

## 6. 复核方式

下次核对时，从 MOM-MCP 仓库取最新 `master`，对比基线提交之后的变化，重点看：世界协议文档、联合启动脚本、`--world-card-v1-2` 的默认状态、快照字段。然后用 AgentPod 的一致性检查重跑：

```bash
npx tsx server/world/conformance-cli.ts --url https://<实际域名>/mcp --token-env MOM_MCP_TOKEN
```

退出码 0 全部通过，1 有失败，2 用法错误或无法连接。
