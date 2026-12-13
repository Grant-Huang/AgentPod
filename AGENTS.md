# AgentPod 工程协作与变更约定（AGENTS.md）

> 本文档面向接手本仓库的工程师与 AI 编码代理，明确**必读入口、运行时硬约束、架构红线**与每次改动的**完成定义（Definition of Done）**。

---

## 1. 第一时间必读顺序

1. [`README.md`](README.md)：全局特性、目录结构、持久化文件、API 速览与常用命令。
2. [`docs/DESKTOP_ARCHITECTURE_PRINCIPLES.md`](docs/DESKTOP_ARCHITECTURE_PRINCIPLES.md)：G-UI 制造工作桌面的 5 条设计原则、推荐模式、反模式、设计态 vs 运行态隔离与三端 Token 约束。
3. [`docs/DIRECT_FIRST_ARCHITECTURE.md`](docs/DIRECT_FIRST_ARCHITECTURE.md)：Direct / Native / Pi 三级执行、任务状态与预算限制。
4. [`docs/WORLD_PROTOCOL.md`](docs/WORLD_PROTOCOL.md) & [`docs/AUTH.md`](docs/AUTH.md)：外部世界 MCP 契约与单用户登录门安全规则。

---

## 2. 运行时与语言硬约束

- **Node 22 原生 Strip-Types 兼容（`npm start` 直接执行 `node server.ts`）**：
  - 服务端代码（`server.ts`、`server/`、`src/shared/`）**严禁使用** TypeScript 构造器参数属性（如 `constructor(private readonly x: T)`）、`enum` 复杂特性或 `namespace`；请改用显式类字段。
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
- **兼容逻辑集中于加载边界**：新旧数据格式兼容（例如持久化 JSON 字段升级）应统一收口在存储加载函数内做一次归一化迁移，**禁止**在 UI 或主业务分支里长期堆叠两套并行的 `if (legacy)` 逻辑。
- **只留激活方案，及时删旧**：功能重构或替代旧交互后（如单激活桌面替代旧多版本回退栈、实验配置区替代旧弹窗），同一轮任务中即删除废除的组件、路由、导出函数与过时测试，不留“以防万一”的僵尸代码。
- **不提交运行时状态**：所有 `.agentpod_*.json` / `.sheetflow_*.json` 本地状态文件必须列入 `.gitignore`。

---

## 4. 每次改动的完成定义（Definition of Done）

凡新增/删除/重命名文件、修改 REST API、变更内置工具（`SkillToolId`）或调整架构行为，提交前必须完成：

1. **同步文档**：更新 [`README.md`](README.md)（目录、API、持久化文件）及对应的 `docs/*.md`，确保无旧组件名或失效路径残留。
   改了什么要同步哪份文档（思考参数、模型预设、环境变量、任务与终止行为、REST API），见 [`CLAUDE.md`](CLAUDE.md) 的对照表。
   （这里用普通链接而非 `@` 导入：`CLAUDE.md` 已经导入本文件，再反向导入会形成循环。）
2. **清理废代码**：用 `grep` 确认被替代的旧符号在全库再无引用，清理无用导入、导出与测试桩。
3. **跑通全量校验**：
   - `npm run lint`（`tsc --noEmit`，含未用符号检查）
   - `npm test`（含 `tests/doc-sync.test.ts` 文档与 `.gitignore` 自动校验）
   - `npm run build`（生产前端打包检查）
   - 若修改了 `server.ts` / `server/`：确认 `PORT=3123 DISABLE_HMR=true timeout 4s node server.ts` 可无语法错误启动。
