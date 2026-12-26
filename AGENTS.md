# AgentPod 工程协作与变更约定（AGENTS.md）

> 本文档面向接手本仓库的工程师与 AI 编码代理，明确**必读入口、运行时硬约束、架构红线**与每次改动的**完成定义（Definition of Done）**。

---

## 1. 第一时间必读顺序

1. [`README.md`](README.md)：全局特性、目录结构、持久化文件、API 速览与常用命令。
2. [`docs/DESIGN_CHARTER.md`](docs/DESIGN_CHARTER.md)：**设计宪章**，一页总纲：已落实的设计原则、各自的理由与细则出处；改动要违反其中一条时，先改宪章再改代码。
3. [`docs/DESKTOP_ARCHITECTURE_PRINCIPLES.md`](docs/DESKTOP_ARCHITECTURE_PRINCIPLES.md)：G-UI 制造工作桌面的 5 条设计原则、推荐模式、反模式、设计态 vs 运行态隔离与三端 Token 约束。
4. [`docs/DIRECT_FIRST_ARCHITECTURE.md`](docs/DIRECT_FIRST_ARCHITECTURE.md)：Direct / Native / Pi 三级执行、任务状态与预算限制。
5. [`docs/WORLD_PROTOCOL.md`](docs/WORLD_PROTOCOL.md) & [`docs/AUTH.md`](docs/AUTH.md)：外部世界 MCP 契约与单用户登录门安全规则。
6. [`docs/FEATURE_MAP.md`](docs/FEATURE_MAP.md)：功能 → 代码 → 测试 → 验证等级一览；改功能前先查它，改完同步更新。
7. **部署 / 验收 Agent** 另须阅读 [`docs/DEPLOYMENT_STEPS.md`](docs/DEPLOYMENT_STEPS.md)（线上部署步骤）、[`docs/DEPLOYMENT_TEST_CHECKLIST.md`](docs/DEPLOYMENT_TEST_CHECKLIST.md)（开发环境验证不了的待测项）与 [`docs/MOM_MCP_GAP.md`](docs/MOM_MCP_GAP.md)（MOM-MCP 对接缺口）。

---

## 2. 运行时与语言硬约束

- **Node 22 原生 Strip-Types 兼容（`npm start` 直接执行 `node server.ts`）**：
  - 服务端代码（`server.ts`、`server/`、`src/shared/`）**严禁使用** TypeScript 构造器参数属性（如 `constructor(private readonly x: T)`）、`enum` 复杂特性或 `namespace`；请改用显式类字段。`tsconfig.json` 已开启 `erasableSyntaxOnly`，`npm run lint` 会拦下这些写法。
  - 仅作类型使用的导入**必须**加 `type` 修饰符（`import type { ... }` 或 `import { type Foo, bar }`）。
- **前后端共享边界（`src/shared/`）**：
  - `src/shared/*.ts` 会同时被 Vite 前端打包与 Node 服务端加载，**绝不能出现 `process.env` 或 Node 内置模块引用**。
- **Vite 8 开发中间件配置（`server.ts`）**：
  - 使用 `middlewareMode: true` 时禁止传 `ws: false`（会导致 `/@vite/client` 回落连接 `24678` 端口抛未捕获异常）；应绑定当前 `httpServer`（`ws: { server: httpServer }`）。
- **严格未用代码检查（`tsconfig.json`）**：
  - 已开启 `noUnusedLocals` 与 `noUnusedParameters`，禁止残留未使用的导入、局部变量或死参数（占位参数以下划线 `_` 开头）。

---

## 3. 架构红线与演进卫生

- **安全边界不外包给 Prompt**：鉴权、能力交集裁剪、Dry-run 拦截、路径约束（`confine.ts`）、沙箱隔离与只读 SQL 校验必须由确定性服务端代码执行，AI 提示词仅作辅助。
- **设计阶段不做向前兼容**（期限：首个客户部署之前）：持久化文件和接口格式变了，就删旧数据重来，**不写迁移代码**，也不为旧版本保留并行分支，避免代码臃肿。只有两类互操作容错可以保留，因为对方不受我们控制：一是对外部服务和模型输出的容错（例如同时接受两种服务端、模型给出的两种参数写法）；二是协议版本协商（例如世界卡片 1.1 / 1.2）。
- **兼容逻辑集中于加载边界**（进入部署阶段后适用；设计阶段见上一条）：新旧数据格式兼容（例如持久化 JSON 字段升级）应统一收口在存储加载函数内做一次归一化迁移，**禁止**在 UI 或主业务分支里长期堆叠两套并行的 `if (legacy)` 逻辑。
- **只留激活方案，及时删旧**：功能重构或替代旧交互后（如单激活桌面替代旧多版本回退栈、实验配置区替代旧弹窗），同一轮任务中即删除废除的组件、路由、导出函数与过时测试，不留“以防万一”的僵尸代码。
- **不提交运行时状态**：所有 `.agentpod_*.json` / `.sheetflow_*.json` 本地状态文件必须列入 `.gitignore`。

---

- **World 职责**：AgentPod 只做 World Client / Registry、只读诊断和本地业务试算。厂商映射与 DES 编排归 MOM-MCP 等外部 World Adapter。传递公开范围、执行方式和证据限制，禁止从局部推断全厂。实时换源清状态，历史试算固定出处。操作开关属于单用户全局策略，员工授权仍在规划中。
- **World 接入**：基础卡片缺域仅供诊断，禁止自动填 `other`。新增、改绑和启用走 `bindWorld`，保留部署锁、冲突确认和失败回滚。模型与桌面都要保留来源时间基、绑定时间基和时钟，透传 `time_context`（业务截止 / 采集 / 站点投影），盖本机接收时间；禁止用本机 tzdb 重算站点时刻，禁止推算 UTC。用回环 HTTP 和 stdio 假服务验证后，单列真实 MOM-MCP 联调情况。

## 4. 每次改动的完成定义（Definition of Done）

凡新增/删除/重命名文件、修改 REST API、变更内置工具（`SkillToolId`）或调整架构行为，提交前必须完成：

1. **同步文档**：更新 [`README.md`](README.md)（目录、API、持久化文件）及对应的 `docs/*.md`，确保无旧组件名或失效路径残留。
   改了什么要同步哪份文档，见下面第 5 节的对照表。
2. **清理废代码**：用 `grep` 确认被替代的旧符号在全库再无引用，清理无用导入、导出与测试桩。
3. **跑通全量校验**：
   - `npm run lint`（`tsc --noEmit`，含未用符号检查）
   - `npm test`（含 `tests/doc-sync.test.ts` 文档与 `.gitignore` 自动校验）。**部署与验收的测试门槛只认这条**：它用 Node 自带测试运行器（`tsx --test`），CI 也跑这条；Bun 只负责装依赖。不要用 `bun test` 判断通过与否：它在同一进程里跑所有文件、`fetch` 的错误形状也和 Node 不同，会得到大量与产品无关的失败（实测同一份代码 `npm test` 全过、`bun test` 约 32 例失败）
   - `npm run build`（生产前端打包检查）
   - 若修改了 `server.ts` / `server/`：运行 `npm run check:start`，它用 `node server.ts` 真实启动并请求 `/api/health`。CI 在 Node 22 和 24 上都会跑。

---

## 5. 改动与文档的对应关系

`tests/doc-sync.test.ts` 机械校验链接、路径、内置工具、`.gitignore`，并双向核对环境变量表、README“核心 API 速览”、README 项目目录、内置工作流和对照变量：代码里新增、改名或删除时，文档没跟上就会失败。接口要逐条写方法和路径，不用通配符。

它**查不到**语义：两份文档对同一件事说法相反、“未实现”已经实现、默认值或行为描述过期，都要自己找。改行为前后，用功能名、旧值和“未实现 / 没有 / 目前”等词在 `README.md` 和 `docs/` 里搜一遍，**所有**旧说法一起改，不要只在一处补新段落；搜过哪些词写进 PR。

下表是仍需人工同步的内容。

| 改动 | 要同步的位置 |
| :--- | :--- |
| 思考参数（`server/thinking.ts`、`server/model-capabilities.json`） | `docs/DESIGN_ARCHITECTURE.md` §3.2 / §3.2.1；`README.md` 的“Thinking 强度可配置”一条 |
| 服务商或模型预设（`server/gateway.ts` 的 `PROVIDER_CATALOG`） | `README.md` 与 `docs/DESIGN_ARCHITECTURE.md` 中提到的本地 Qwen 描述（文档不逐个列出其他预设）；`tests/gateway.test.ts` 里对预设的断言 |
| 环境变量（新增、改名、改默认值） | `README.md` 的“密钥与环境变量配置”表（必改，`doc-sync` 双向检查；默认值要人工核对）；`.env.example` 只收录常用项，按需补 |
| 任务、终止、排队、路由行为（`server/exec/`、`src/app/useSendMessage.ts`、`src/app/useTaskTracking.ts`、`src/app/useComposer.ts`、`src/app/useSendQueue.ts`） | `docs/DIRECT_FIRST_ARCHITECTURE.md` 的“终止与并行”“API”等对应小节 |
| REST API | `README.md` 的“核心 API 速览”；执行相关的还有 `docs/DIRECT_FIRST_ARCHITECTURE.md` 的 API 表 |

写文档时：

- 文档里写“已验证”的，必须是实际跑过的。只按官方文档或假服务验证过的，如实写明，不要写成“已验证”。
- 没有用真实密钥调用过的服务商参数，在文档或 PR 描述里注明未实测。
- 模型名按用户给的写，不要自行“更正”；拿不准时在 PR 里标出来，让用户去控制台核对。

测试里的一个陷阱：`tests/thinking.test.ts` 用某个模型当作“未收录模型，不下发任何思考参数”的例子。每当给这个模型所属的服务商新增规则，这条测试就会失败，需要把例子换成仍未收录的模型，不要为了让测试通过去删断言。

## Issue 验收交接

完成每项任务后在原 Issue 新增成果评论，总控 #259 和计划内开发任务按七字段模板逐项填写。其他任务可按 README 的 Issue 交接检查使用缺陷修复、部署验收或调查诊断格式。取消任务须给关闭原因与替代任务或决策链接，不计完成。标题用「## 交接｜#实际编号｜已验收｜负责人｜YYYY-MM-DD」。验收未通过先写阻塞记录，暂不以完成状态关单。关闭后确认 Issue handoff 已在总控回填永久链接，自动化不可用时手工回填并报告。详见 README 的 Issue 交接检查。
