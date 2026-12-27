# #451 第二轮验收证据说明（taste/operations-files-p2-3 @ 5d0dc02）

本分支只为 #451 验收存证，不用于合并。旧证据分支（d55e74b）保持不动。

## 文件清单

| 路径 | 内容 |
|---|---|
| `issue-451-originals.zip` | 26 份生成原件（24 份首轮中的 22 份交付 + MD-on-r3 + 4 份补跑交付），原样未改名内容 |
| `SHA256SUMS` | 上列 26 份原件的 SHA-256 |
| `supplement/call-records.json` | 29 条逐样本脱敏记录：任务 ID、路由意图、模型与 reasoning_effort、画像注入轴、brief 是否提供、退回原因、警告、token、耗时；6 条含响应侧 `create_artifact` 完整入参 |
| `supplement/per-sample-metrics.json` | 逐份指标（交付/退回/警告/brief 选 用/事实判定） |
| `supplement/model-call-8093.jsonl` `-8094.jsonl` | 两个实例全部 `model.call` 轨迹（observability 输出，含 writingRevision/axes/level/skip） |
| `supplement/rejected-drafts/` | HTML-on-r1 补跑的 4 份被退回稿件（数字全部正确，见退回稿清单.json）+ 本地复现脚本 |
| `supplement/screenshots/` | 设置页双实例模型档位、写作校准提交态、画像停用态、HTML 桌面 1366/窄屏 390 四视图、Office Quick Look 首页、超时现场、代表性会话页 |

## 脱敏口径

- 记录不含任何密钥材料（Authorization 只留前缀的记录也已在发布版中移除）。
- 不含系统提示词全文：画像注入只记录「区块标题存在 + 六轴指令特征命中 + 系统区字符数」。
- 工具入参与退回稿是模型输出，与产物内容一致，未脱敏。
- 实例仅监听 127.0.0.1，无外部地址；任务文本为验收指定的合成数据。

## 实例与采样口径

- 实例 ON=:8093（画像启用 rev 96ffee8d）、OFF=:8094（同画像校准后停用 rev 8b47c17a），同提交独立工作区，端口/状态文件互不共享，未接外部数据源。
- 模型：Direct=本地 qwen4-35b-a3b；Native/升级档=智谱 glm-5.3-flash，经本机抓包代理（:8293/:8294）访问，思考档 low（升级档 high 未触发）。
- 每题从界面新建会话发送固定任务文本；轮次交替先开/先关；顺序执行；期间另一会话（agentpod-7a）按用户裁决停手。
