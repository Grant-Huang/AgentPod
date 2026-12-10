# Direct-first / Agent-on-demand 执行架构（第一阶段实现说明）

所有用户消息先进入 **Direct**，由它决定：直接回答（Complete）、交给 **Native Agent**、或升级到 **Pi Agent**。
Conversation 持续在线，Execution 以 Task 形式异步运行，结果回流到原会话。

```
用户消息 → handleUserMessage (server/exec/orchestrator.ts)
   ├─ assessRisk            写操作风险（确认≠授权）
   ├─ fastRoute             确定性规则，0 次模型调用
   │     ├─ complete → Direct 单次模型调用直接回答，结束（不创建 Task）
   │     ├─ native   → 模板确认语(0 调用) + 后台 Native Task
   │     └─ pi       → 确认语 + 后台 Pi Task（Pi 未接入时降级为 Native，并如实告知）
   └─ 未命中 → Direct 单次调用「判断+回答」：能答则答；否则只输出 `@@ROUTE native|pi | 确认语`
```

## 代码结构（`server/exec/`）

| 文件 | 职责 |
| :-- | :-- |
| `router.ts` | `fastRoute` 规则路由、Direct 协议解析（`@@ROUTE`）、确认语模板 |
| `direct.ts` | L1 Direct：单次调用、不加载工具、轻量上下文（最近 4 轮压缩历史 + Soul/Taste 稳定头） |
| `runners.ts` | `NativeRunner`（复用现有 `runHarnessSession`）与 `PiRunner` 接口/占位实现 |
| `tasks.ts` | `TaskManager`：Task/Run ID、并发与排队、预算、取消/重试/审批、幂等、审计、持久化与重启恢复、SSE 回放 |
| `conversations.ts` | Conversation 状态（`receiving/responding/waiting/continuing`），与 Execution 状态独立 |
| `guard.ts` | 写操作风险判定与 Action 校验（企业权限/审批系统的接入点） |
| `routelog.ts` | 路由日志与统计（`/api/routing/stats`） |
| `abort.ts` | 协作式中止（取消/超时/预算/升级），harness 与 DAG 在每轮/每节点/每次工具调用前检查 |

## 状态模型

- Conversation：`receiving → responding → waiting（有后台任务）/ continuing`。
- Execution：`not_required / queued / running / awaiting_approval / completed / failed / cancelled`。
- 两者独立：Direct 回复后会话即回到可输入状态，任务仍可在后台运行；用户可继续提问、取消或重试。

## API

| 接口 | 说明 |
| :-- | :-- |
| `POST /api/chat/stream` | 新增可选字段 `conversationId`、`messageId`（幂等）、`detach`。`detach:true`：Direct 确认后结束 SSE，任务后台继续；缺省：SSE 保持到任务结束（A/B 对比沿用） |
| `GET /api/tasks[?conversationId=&active=1]` / `GET /api/tasks/:id` | 任务列表/详情（含 Run、审计、预算、输出部件） |
| `GET /api/tasks/:id/stream?after=<seq>` | 订阅任务事件；先回放再实时；断线用最后的 `id` 重连 |
| `POST /api/tasks/:id/cancel` · `/retry` · `/approval {approved}` | 取消 / 重试 / 审批 |
| `GET /api/conversations/:id` | 会话状态与进行中的任务 |
| `GET /api/routing/stats` · `/api/routing/log` | 路由统计与明细 |

环境变量：`AGENTPOD_DIRECT_FIRST=0` 回退到原单体 harness；`AGENTPOD_NATIVE_MAX_TOKENS` / `AGENTPOD_NATIVE_TIMEOUT_MS` / `AGENTPOD_PI_MAX_TOKENS` / `AGENTPOD_PI_TIMEOUT_MS` 调整预算。

## 执行预算

Native 默认：最大步数取 `settings.maxSteps`(≤8)、Token 80k、超时 3 分钟；Pi：50 步、500k Token、30 分钟。
超时/Token 超限经 `AbortSignal` 协作式中止并标记 `failed`；取消立即进入 `cancelled`，迟到事件被丢弃。

## Native → Pi 升级

Native 观察 harness 事件，出现「步数预算耗尽仍需强模型兜底」且 Pi 可用时，中止当前 Run，携带交接摘要开启新的 Pi Run
（同一 Task、新 Run ID，审计记录 `upgrade`）。最多升级一次。

## Pi Agent 接入（第二阶段，`server/exec/piRunner.ts`）

接入官方 Pi SDK [`@earendil-works/pi-coding-agent`](https://pi.dev/docs/latest/sdk)（可选依赖，需 Node ≥ 22.19）。`PiRunner` 实现 `AgentRunner`，其余模块无需改动。

- **复用 Pi 的 Agent Loop**：`createAgentSession()` + `session.prompt()`，订阅 `message_update / tool_execution_* / message_end` 映射为 AgentPod 的 `text_delta / step / step_done`，与 Direct、Native 共用同一套渲染与 Token 计量。
- **模型**：Pi 任务使用 `settings.escalation` 档。Gemini → Pi 内置 `google` provider；Groq/NVIDIA/OpenRouter/本地/自定义 → 注入 OpenAI 兼容 provider（`models.json` 写入每任务独立的临时目录，凭据只用 `setRuntimeApiKey` 放内存）。
- **最小权限**：每任务独立临时工作目录；工具集 `read/grep/find/ls/edit/write`，**默认不开 bash**（`AGENTPOD_PI_ENABLE_BASH=1` 才开，应只在容器/沙箱内运行时开启）；自定义 `ResourceLoader` 不加载任何 extension/skill/上下文文件；内存会话不写 session 文件；不暴露 AgentPod 业务工具与密钥。
- **预算与中断**：`ctx.signal` → `session.abort()`；Pi 工具步数超过 `budget.maxSteps` 即中止并标记 `failed`；Token 由 TaskManager 统一计量。
- **降级**：SDK 未安装或 `AGENTPOD_PI_ENABLED=0` 时 `isAvailable()=false`，路由到 Pi 的请求自动降级为 Native 并告知。
- **Sandbox 接入点**：`SandboxProvider` 接口（默认 `TempDirSandbox`，无隔离）。接入 Compute Fabric / OpenSandbox 时替换该实现，即可让 bash/Python 在隔离环境里执行。

## 已知限制（如实说明）

- 网关 `invokeGatewayModel` 目前是**非流式**：Direct 的 `text_delta` 在拿到完整回复后分块推送，首字延迟尚未真正降低；
  规则路由省掉了路由模型调用，但要实现真流式需要改造网关。
- 写操作识别是关键词规则，可被改写绕过；Direct 模型判 native 时同样只按提示词关键词判风险。生产环境应接入组织的权限/审批服务（`guard.ts`）。
- 审批目前是单用户语义（无身份/RBAC）；审计只记录 `user/system/direct/native/pi`。
- **Pi 不是安全边界**：Pi 工具以宿主进程的系统权限运行（见 Pi 的 security 文档）。当前仅靠「临时工作目录 + 受限工具集 + 默认无 bash」降低风险，不能防止 `read` 等工具读取工作目录外的宿主文件；生产应在容器/VM 中运行，或接入真实 Sandbox。
- Pi 路径已用真实 SDK + 假 OpenAI 兼容 SSE 服务验证（工具调用、预算、失败上报）；**未用真实 Gemini/外部模型验证**，Gemini 默认模型 ID 是否在 Pi 内置目录中未确认，找不到会如实报错。
- Pi 产出的文件在任务结束后随临时目录清理，当前只在回答中列出文件名，尚未回收为 Artifact。
- Native 现有工具均为只读/生成类，尚无真实写类业务工具；审批门是为后续写类工具预置的。
- MCP 业务查询、日程/会议工具、真实 Python/Dev Sandbox（可参考 OpenSandbox）为后续工作；当前 Native 复用既有 SQL/搜索/文档/产物/DAG 工具。
- 任务事件内存中保留最近约 400 条（落盘同），超过后断线重连只能回放保留部分；Native 失败重试会在原消息后追加内容。
- 页面刷新后，前端不会自动重新订阅进行中的任务（任务仍在后台运行，可通过 `/api/tasks` 查询）。
- Generative UI：`AgentOutputPart`（text/data/ui/action/task）已在 `TaskRecord.outputs` 中统一收集，现有 A2UI 渲染器仍按原事件渲染；Direct 暂未直接产出 UI Schema。
