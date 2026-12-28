# AgentPod 与 MOM-MCP 线上部署步骤

适用环境：macOS 部署机，launchd 常驻，Cloudflare 隧道发布（依据两个仓库现有的部署文档）。

`<尖括号>` 内的值由部署方填写。不要把令牌、密码或连接串写进本文档、聊天或工单。部署后的验收见[部署验收清单](DEPLOYMENT_TEST_CHECKLIST.md)。

## 0. 版本要求

- **两边配套：** 从 [MOM-MCP#581](https://github.com/Grant-Huang/MOM-MCP/pull/581)（`b0ff5c5`）起，MOM-MCP 使用带时区的真实时刻，必须搭配包含 [AgentPod#428](https://github.com/Grant-Huang/AgentPod/pull/428)（`cbe5b31`）的 AgentPod。只更新一边时，设备、质量、精益等读取不可用。
- **CI：** 部署前确认两个仓库主分支最新提交的 CI 已通过。`deploy.sh` 拉取的是运行当时的最新主分支。

**2026-12-26 的只读核对记录**（部署前须重新确认）：线上 MOM-MCP 已使用真实时刻，39 项操作与 `df0d4a1` 相同。仿真数据截止到温哥华时间 12 月 25 日 14:00。线上 AgentPod 的版本未确认。

## 1. 确认线上版本（只读）

在部署机的两个仓库目录分别执行，记下结果：

```bash
cd <AgentPod目录> && git fetch origin main && git log -1 --oneline
```

```bash
git merge-base --is-ancestor cbe5b31 HEAD && echo "AgentPod 已是新接口" || echo "AgentPod 需要升级"
```

```bash
cd <MOM-MCP目录> && git fetch origin master && git log -1 --oneline && git status --short
```

再看 MOM-MCP 启动项实际运行哪个程序文件：

```bash
launchctl print gui/$(id -u)/<MOM-MCP的launchd标签> | grep -A20 arguments
```

记下三项：程序路径（`target/release` 还是 `target/debug`）、`--binding` 指向的 `mes.json`、监听端口。

目录里的提交号不等于正在运行的版本：拉取代码后没有重启，进程仍是旧的。

## 2. 备份

| 备份对象 | 用途 |
| --- | --- |
| MOM-MCP 当前程序文件 | 回滚 |
| MOM-MCP 启动项 plist、`mes.json` | 回滚 |
| `runs.sqlite`、`settings.sqlite` | 防止误操作。更新代码不改动它们 |
| AgentPod 目录下的 `.agentpod_*` 文件和目录 | 桌面、会话、世界清单和策略 |

```bash
mkdir -p <备份目录> && chmod 700 <备份目录>
```

```bash
cp -p <MOM-MCP程序路径> <备份目录>/mom-mcp.prev
```

```bash
cp -p <MOM-MCP的plist路径> <mes.json路径> <备份目录>/
```

运行中的 SQLite 不要直接用 `cp` 复制，使用在线备份。`settings.sqlite` 同样执行一次：

```bash
python3 -c "import sqlite3,sys; s=sqlite3.connect(sys.argv[1]); d=sqlite3.connect(sys.argv[2]); s.backup(d); print(d.execute('pragma integrity_check').fetchone()[0])" <数据目录>/runs.sqlite <备份目录>/runs.sqlite
```

应输出 `ok`。然后备份 AgentPod 的状态文件：

```bash
cd <AgentPod目录> && tar czf <备份目录>/agentpod-state.tgz .agentpod_*
```

如果用环境变量把这些文件放在了别处（如 `AGENTPOD_WORLDS_FILE`、`AGENTPOD_DESKTOPS_FILE`），一并备份。**这个压缩包可能含令牌，只留在部署机。**

## 3. 更新 MOM-MCP

```bash
cd <MOM-MCP目录> && git switch master && git merge --ff-only origin/master && git log -1 --oneline
```

```bash
cargo build --locked --release --bin mom-mcp
```

只读仿真数据时不需要 `--features odbc`。如果启动项用的是 `target/debug`，去掉 `--release`，保证构建的就是实际运行的文件。

先在备用端口试运行，不影响线上：

```bash
target/release/mom-mcp world-adapter --binding <mes.json路径> --http-listen 127.0.0.1:4185 --http-token-file <令牌文件> --http-host mom-mcp.inkpath.cc
```

如果 4185 已是线上端口，换一个空闲端口。另开一个终端，在 AgentPod 目录执行一致性检查：

```bash
MOM_MCP_TOKEN=$(cat <令牌文件>) npx tsx server/world/conformance-cli.ts --url http://127.0.0.1:4185/mcp --token-env MOM_MCP_TOKEN
```

**通过标准：0 项失败。** 本地演练的结果是 16 项通过、1 项提醒（C05）、1 项跳过（C12），这两项不影响部署。

按 Ctrl+C 停掉试运行，再重启正式服务：

```bash
launchctl kickstart -k gui/$(id -u)/<MOM-MCP的launchd标签>
```

## 4. 更新仿真数据（可选）

只更新代码时，现有数据可以继续使用。需要更新到最近 7 天时：

```bash
python3 -B scripts/run_recent_week.py prepare --binary target/release/mom-mcp --output <持久目录>/recent-week-<日期> --days 7
```

- 约需 20 到 50 分钟，在新目录里生成，不影响线上。
- 完成后按第 3 步在备用端口验证新的 `mes.json`，再把启动项的 `--binding` 改为新路径并重新加载。改了 plist 时，`kickstart` 不会读取新内容，要先 `bootout` 再 `bootstrap`：

```bash
launchctl bootout gui/$(id -u)/<MOM-MCP的launchd标签>
```

```bash
launchctl bootstrap gui/$(id -u) <MOM-MCP的plist路径>
```

- 换新数据后，绑定旧运行的桌面需要重新读取或重新生成，所以**应在第 6 步之前完成**。
- `extend --minutes N` 可以在原数据上继续推进，但班次计划和到货只按原来的天数生成，不适合补很多天。

## 5. 更新 AgentPod

先确认世界清单 `.agentpod_worlds.json` 中只有一个启用的 `mes` 来源，地址为 `https://mom-mcp.inkpath.cc/mcp`，令牌通过 `tokenEnv` 读取。

对外访问前必须已配置登录，见 [AUTH](AUTH.md)。每次部署都要复测 T-NET-01（公网未登录时不能访问会话），部署清单中它的最近一次记录是“失败”。

把现有的 `deploy.sh` 与仓库最新的 `deploy.sh.example` 对比，再检查并部署：

```bash
cd <AgentPod目录> && ./deploy.sh --check
```

注意 `--check` 也会拉取最新代码并还原 `src/shared/types.ts`，只是不安装、不构建、不重启。

```bash
./deploy.sh
```

脚本会依次拉取、安装依赖、测试、构建、重启，并做一次真实对话。构建或测试失败时不会重启服务。

## 6. 验证

**公网边界**（在部署机以外执行）：

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://mom-mcp.inkpath.cc/mcp
```

| 检查 | 预期 |
| --- | --- |
| 不带令牌访问 `/mcp` | 401 |
| 访问 `https://mom-mcp.inkpath.cc/` 等其他路径 | 404 |
| 带令牌对公网地址跑一致性检查 | 0 项失败 |
| 未登录访问 AgentPod 的 `/api/sessions` | 401 |

**功能：**

1. 在“资产与能力 → 接入管理”点“刷新世界连接”，`mes` 显示已连接。
2. 在对话中问“现在各台设备是什么状态”。回答应带日期和时刻，并说明是仿真数据。真实模型会不会主动说明，之前没有测过，请记录结果。
3. **重新生成已有桌面**（首次跨过第 0 节的版本，或换了仿真数据时）**：** 逐个打开旧桌面，点“重新设计”，预览有数据后再固化。
4. 打开设备桌面，时间显示如 `2026-12-25 14:00 -08:00`，顶栏标明“仿真数据”。

完整验收按[部署验收清单](DEPLOYMENT_TEST_CHECKLIST.md)执行，至少重跑 T-WLD-02、T-WLD-01、T-MOM-01、T-UI-07 和 T-NET-01。没做的写“未测”。

## 7. 回滚

**MOM-MCP：** 还原程序文件后重启。第 4 步改过启动项时，同时还原 plist，并用 `bootout` 和 `bootstrap` 重新加载。

```bash
cp -p <备份目录>/mom-mcp.prev <MOM-MCP程序路径>
```

```bash
launchctl kickstart -k gui/$(id -u)/<MOM-MCP的launchd标签>
```

**AgentPod：** `deploy.sh` 总是拉取最新主分支，不能用来回滚，需手动执行：

```bash
cd <AgentPod目录> && git checkout -- src/shared/types.ts && git switch --detach <第1步记下的提交>
```

```bash
bun install --frozen-lockfile && git apply deploy-local.patch && bun run build
```

```bash
launchctl kickstart -k gui/$(id -u)/<AgentPod的launchd标签>
```

- **不要只把 AgentPod 退到 `cbe5b31` 之前。** 旧版读不了新接口。
- 已重新生成的桌面不会随代码回退。需要旧桌面时，停止服务后从第 2 步的备份恢复，恢复前先备份当前文件。
- 下次运行 `deploy.sh` 前，先执行 `git checkout -- src/shared/types.ts && git switch main`。

## 8. 接入客户的 PostgreSQL 或 SQL Server

只用仿真数据时跳过。接入时需要：

1. 部署机安装 unixODBC 和对应的数据库驱动，用 `cargo build --locked --release --features odbc --bin mom-mcp` 构建。**macOS 上没有验证过**，测试都在 Linux 上完成。
2. 只读账号，仅有所需表或视图的 `SELECT` 权限。连接串只放在环境变量中。
3. 编写映射，运行 `mom-mcp database-check --binding <绑定文件>`，人工确认后再启用。

步骤见 [MOM-MCP 的“数据库来源”一节](https://github.com/Grant-Huang/MOM-MCP/blob/master/docs/WORLD_PROTOCOL.md#数据库来源)。

## 本文档的验证范围

- **已在 Linux 容器演练：** 以 HTTP 方式启动 MOM-MCP，401、404 和 403 边界，一致性检查，SQLite 在线备份。
- **已对线上只读核对：** 见第 0 节的记录。
- **没有演练：** `launchctl` 命令、`deploy.sh`、隧道配置和回滚。这些依据仓库文档和脚本写成，需要在部署机上确认。
