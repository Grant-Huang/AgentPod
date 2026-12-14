# 登录（单用户）

给 AgentPod 加一道「门」：对外访问时，`/api` 下的所有接口都必须先登录。**只有一组凭据，不做注册、角色和权限管理。**

> 这是一道很薄的门，而且门后权限很大：登录后可以改模型密钥、安装技能、在沙箱里执行代码。
> 所以密码请用 `npm run auth:hash` 生成的长随机串，并且把它当作管理员密码对待。

## 默认关门

| 配置 | 监听地址 | 结果 |
|---|---|---|
| 没配登录 | 本机（默认 `127.0.0.1`） | 不要求登录——本机开发体验不变，启动时提示「登录未启用」 |
| 没配登录 | 非本机（如 `0.0.0.0`） | **拒绝启动**，退出码 1 |
| 配了登录 | 任意 | 所有 `/api/*` 需要登录（`/api/health` 与 `/api/auth/*` 除外） |

监听地址默认从 `0.0.0.0` 改成了 `127.0.0.1`。如果你在容器或别的机器上访问本服务，需要显式设置 `AGENTPOD_HOST` 并配置登录。

部署监控使用公开的 `GET /api/health?tiers=1`。它只在健康状态之外提供两档默认是否为 `local` 的布尔值。模型 ID、服务商明细和网关配置仍通过需要登录的 `GET /api/gateway/providers` 查看。

## 快速开始

```bash
npm run auth:hash                 # 随机生成强密码（只显示一次），并打印两行环境变量
npm run auth:hash -- --user zhang # 指定用户名（默认 admin）
printf '%s' '你的密码' | npm run auth:hash -- --stdin   # 自己指定密码（至少 10 个字符，不进 shell 历史）
```

把输出的两行粘进 `.env`：

```
AGENTPOD_USER=admin
AGENTPOD_PASSWORD_HASH='scrypt$16384$8$1$...'
```

明文密码不会写进任何文件，只保存 scrypt 哈希。

## 环境变量

| 变量 | 说明 |
|---|---|
| `AGENTPOD_USER`、`AGENTPOD_PASSWORD_HASH` | 凭据，必须同时设置；只设一项会报错并拒绝启动 |
| `AGENTPOD_HOST` | 监听地址，默认 `127.0.0.1` |
| `AGENTPOD_SESSION_SECRET` | 可选，会话签名密钥（≥32 字符）。不设则自动生成并保存到 `.agentpod_auth.json`（权限 600，已 gitignore） |
| `AGENTPOD_TRUST_PROXY` | 位于反向代理 / 隧道之后时设置（Express `trust proxy` 的取值，如 `loopback`），让 `req.ip` 与 `req.secure` 取自 `X-Forwarded-*` |
| `AGENTPOD_COOKIE_SECURE` | 设为 `1` 强制给 cookie 加 `Secure` |

## 行为

- **有效期 7 天，滑动续期**：每次使用且距上次签发超过 1 小时，重新签发 cookie。
- **cookie**：`HttpOnly`、`SameSite=Lax`、`Path=/`；请求本身是 HTTPS（或设置了 `AGENTPOD_COOKIE_SECURE=1`）时加 `Secure`。
- **改密码或改用户名，所有旧登录立刻失效**（签名密钥绑定了密码哈希）。想让所有人下线，换 `AGENTPOD_SESSION_SECRET` 或删掉 `.agentpod_auth.json` 也行。
- **登录限速**：同一来源连续输错 5 次，锁定 15 分钟（返回 429 和 `Retry-After`）；每次失败还会固定延迟 300 毫秒。
- **不泄露用户名是否存在**：用户名错和密码错返回同样的提示，且都会完整校验一次密码。
- **前端**：未登录只显示登录页，不加载 App；使用中会话过期，会弹出登录遮罩，**页面内容（包括没发送的草稿）保留**，重新登录后遮罩消失；个人空间 →「登录与同步」里有当前用户和「退出登录」。

## 已知限制

- **退出登录只清除浏览器里的 cookie**。会话是无状态的签名令牌，服务端没有会话表，所以一个被复制走的 cookie 在过期前仍然有效。要让它失效，请改密码或换会话密钥。
- **登录不保护同一浏览器里的本地数据**。会话历史、记忆等保存在浏览器本地存储里，共用电脑时请自行注意。
- 没有多用户、没有双因素、没有注册和找回密码。
- 限速按 `req.ip` 计数。没设置 `AGENTPOD_TRUST_PROXY` 时，经隧道访问的所有请求看起来都来自同一个本机地址，等于全局限速（别人连错 5 次会把你也锁在外面 15 分钟）。

## 交给部署的人：发布到 Cloudflare Tunnel 的要点

**通过 Tunnel 暴露回环端口前，必须启用 AgentPod 登录。** 隧道在本机转发时，服务仍可正常绑定 `127.0.0.1`，因此单靠绑定地址无法保证公网请求需要登录。 [部署验收 #103](https://github.com/Grant-Huang/AgentPod/issues/103)

1. 在受信任的部署终端运行 `npm run auth:hash`，把生成的密码保存在部署方的密码管理器。把 `AGENTPOD_USER` 和 `AGENTPOD_PASSWORD_HASH` 写入现有 AgentPod 服务的受保护环境。写入 dotenv 文件时用单引号包住完整的 scrypt 哈希，保留其中的美元符号。
2. 同时设 `AGENTPOD_COOKIE_SECURE=1`。如果 `cloudflared` 在同机从回环连接，设 `AGENTPOD_TRUST_PROXY=loopback`。如果代理在其他地址，按实际受信任的代理地址设定信任范围。
3. 用原有进程管理器重启 AgentPod 服务，核对启动日志中出现「登录已启用」。再从外部按 [T-NET-01 和 T-NET-04](DEPLOYMENT_TEST_CHECKLIST.md#5-网络与部署需要-cloudflare-tunnel-与公网域名) 检查匿名请求、Cookie 和两个出口的限速隔离。

以下依据 Cloudflare 官方文档：`cloudflared` 是主动向外连接的，源站不需要对外开放入站端口，把域名映射到本地服务（如 `http://localhost:3000`）即可（[Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/)）。

1. **`cloudflared` 与 AgentPod 在同一台机器上**：`AGENTPOD_HOST` 保持默认 `127.0.0.1` 即可，端口不暴露给局域网。
2. **`cloudflared` 在 Docker 里或在别的机器上**：容器里的 `localhost` 指向容器自己。此时需要设置 `AGENTPOD_HOST` 为可达地址（如 `0.0.0.0`）——**这种情况必须配置登录，否则服务拒绝启动**。
3. **必须设置**：`AGENTPOD_COOKIE_SECURE=1`（对外一律是 HTTPS）和 `AGENTPOD_TRUST_PROXY`（如 `loopback`，按实际代理地址调整）。**Cloudflare 传递哪些头、`req.ip` 最终取到什么，我没有验证过**，请部署后实测：从外部登录失败 5 次，确认限速只锁住自己的来源，而不是所有人。
4. **流式响应超时（未验证，需要实测）**：对话是 SSE 流式，且服务端目前**没有心跳**。Cloudflare 代理有读取超时（文档给出 125 秒，超时返回 524，见[连接限制](https://developers.cloudflare.com/fundamentals/reference/connection-limits/)；该页的不同版本写的是 120 或 125 秒）。我没有查清「正在持续输出的 SSE 流」是否也受它限制。如果长时间思考中途没有数据，可能被切断，需要实测；必要时给 SSE 加定时的注释行心跳。
5. **可以叠加 Cloudflare Access**（Zero Trust）作为外层，这样 AgentPod 自带登录是第二道门。若 AgentPod 将来要认 Access 身份，应校验 `Cf-Access-Jwt-Assertion` 里的令牌（见[校验 JWT](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)）。
6. 静态页面（前端代码）是公开的，不含密钥；受保护的是 `/api`。

## 测试

```bash
npx tsx --test tests/auth.test.ts
```

覆盖密码哈希、启动规则、令牌（篡改 / 过期 / 滑动续期 / 改密码失效）、登录限速，以及用真实 `server.ts` 子进程验证所有 `/api` 路由都被守住、非本机地址且没配登录时拒绝启动。
