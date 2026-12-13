@AGENTS.md

## Claude Code 补充约定

工程约束与完成定义（DoD）见上面导入的 `AGENTS.md`，这里不重复。
`tests/doc-sync.test.ts` 只能机械校验链接、路径、内置工具清单和 `.gitignore`；
下面这些内容它**查不到**，改代码时需要自己同步。

### 改了什么，同步哪份文档

| 改动 | 要同步的位置 |
| :--- | :--- |
| 思考参数（`server/thinking.ts`、`server/model-capabilities.json`） | `docs/DESIGN_ARCHITECTURE.md` §3.2 / §3.2.1；`README.md` 的“Thinking 强度可配置”一条 |
| 服务商或模型预设（`server/gateway.ts` 的 `PROVIDER_CATALOG`） | `README.md` 与 `docs/DESIGN_ARCHITECTURE.md` 中列出的模型名；`tests/gateway.test.ts` 里对预设的断言 |
| 环境变量（新增、改名、改默认值） | `.env.example` 与 `README.md` 的“密钥与环境变量配置”表，两处同时改 |
| 任务、终止、排队、路由行为（`server/exec/`、`src/App.tsx` 的发送区） | `docs/DIRECT_FIRST_ARCHITECTURE.md` 的“终止与并行”“API”等对应小节 |
| REST API | `README.md` 的“核心 API 速览”；执行相关的还有 `docs/DIRECT_FIRST_ARCHITECTURE.md` 的 API 表 |

### 写文档时

- 文档里写“已验证”的，必须是实际跑过的。只按官方文档或假服务验证过的，如实写明，不要写成“已验证”。
- 没有用真实密钥调用过的服务商参数，在文档或 PR 描述里注明未实测。
- 模型名按用户给的写，不要自行“更正”；拿不准时在 PR 里标出来，让用户去控制台核对。

### 测试里的一个陷阱

`tests/thinking.test.ts` 用某个模型当作“未收录模型，不下发任何思考参数”的例子。
每当给这个模型所属的服务商新增规则，这条测试就会失败，需要把例子换成仍未收录的模型，
不要为了让测试通过去删断言。
