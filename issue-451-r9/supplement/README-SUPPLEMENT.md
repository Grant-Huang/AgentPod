# #451 第九轮证据补交（supplement）｜fd31aa9

回应复核意见逐项补齐。原始三项（ZIP、运行表、报告）保持不变，本目录为增补。

## 补交清单

| 文件 | 内容 |
|---|---|
| call-records-r9.json | 24 题逐次调用记录：每请求消息角色序列、create_artifact 种类（brief/sectionsJson/content）与参数全文、usage tokens。脱敏：无鉴权、无 system prompt 全文；ON 臂已剔除采样前冒烟格 |
| retractions-r9.json | 九次退回：被拒原参全文 + 校验器错误文案 + 形态分类（pure-sectionsJson ×5 / 混传 brief+sectionsJson ×3 / pure-content ×1），全部当格自愈 |
| calibration-r9.json | 双臂画像快照（8093 启用 3ba7e294 / 8094 停用 ae80a022，六轴一致，maxAnchors=0） |
| arm-separation.json | 臂分离请求级实证：R9 启用臂 18/18 请求含【写作偏好】注入、停用臂 0/21；R10 同构（19/19 vs 0/20） |
| warnings-cards.json | 警告卡片（ok:true 工具结果 warnings[]）逐格映射：R9 DOCX-on-r1/off-r1 各 1 条读者授权警告；R10 DOCX-on-r2、HTML-on-r1 |
| download-mapping-r9.json | 24 格 下载映射（genMs/页面标题/文件时间戳） |
| chunk-test-v4.mjs + chunk-test-result.txt | 采集代理 v4 分块与多工具无损对照：真实中文 args 构造 SSE，**1044 处逐字节两段切分 + 74 处三段切分，全部与整流基准一致（含多字节字符内部断点与双工具 index 流）** |
| 双档截图 | supplement/screenshots/（24 份逐格对话截图 + 24 份 meta，含警告卡片与下载卡片；ZIP 内如已含则以本目录为准） |

## 逐项回应复核意见

1. **逐次脱敏请求响应、声明和画像** → call-records-r9.json + calibration-r9.json。声明模式：MD/HTML/PPTX compact（强制 brief）、DOCX optional，与调用记录 kinds 列一致。
2. **九次退回原参、错误反馈、修订与全部成功参数** → retractions-r9.json（被拒原参全文）+ call-records-r9.json 各样本 finalArgsFull（最终成功参数全文）。九次 = sectionsJson 畸形 ×3 + 阶段断言 ×3（「进入放行判定环节」×2、「处于放行评审阶段」×1）+ brief 引导 ×3。
3. **警告卡片和下载映射** → warnings-cards.json + download-mapping-r9.json + 24 份截图。
4. **采集修复版本** → v4（raw Buffer 按 \n 单字节切行、逐完整行解码，\n 在 UTF-8 多字节序列中不出现，故跨块安全）；对照结果见 chunk-test。
5. **构建差异** → fd31aa9 门槛：lint ✓、`npm test` 2526 项 / 2500 通过 / 0 失败 / 26 跳过（较 6711a56 的 2523/2497 净增 3 测试，对应 sectionsJson 新文案与放行授权拦截两条规则的用例）；补丁后双树构建 ✓。
6. **第二组「先开后关」的原因** → `saveWritingStyleProfile`（server/cognition.ts）保存画像时**硬编码 enabled:true**，校准必然先落入启用态；停用是第二个动作（action=disable，换发 revision）。故 8094 状态史必为先开后关，为保存接口的确定性行为，非配置失误。**停用期间零注入**有双重实证：代码 writingStyle.ts:37（`if (!profile.enabled) return skip('disabled')` 为注入函数首个判断）+ 请求级 0/21（arm-separation.json）。行为等价于自始停用。
7. **首次成功按首个工具结果复算** → 24 格中 19 格首个 create_artifact 即成功（18 格有捕获记录 + PPTX-off-r2 捕获缺失按交付与截图推定）；5 格（DOCX-on-r2、on-r3、off-r1、off-r2、off-r3）有在格退回，全部自愈。
8. **区分混传与可选成功** → 被拒 9 次中 **3 次为混传形态**（brief 与 sectionsJson 同参，见 retractions-r9.json argShape 字段）；DOCX optional 声明下 6 格最终全部以完整正文成功（5 格经退回转 full、1 格直接 full），**无一次 brief 被接受为 DOCX 交付**。
9. **无法恢复逐题标缺** → **PPTX-off-r2 的 create_artifact 响应行未被 v4 代理捕获**（请求行在档；交付、原件、截图齐全，run log DONE）。已在 call-records-r9.json 该样本标注 captureMissing。全轮捕获率 32/33。

## 更正与补正

- 本轮新增拦截器端到端证据链：DOCX-off-r1 的「进入放行判定环节」、DOCX-off-r2 的「处于放行评审阶段」、DOCX-on-r3 的「进入放行判定环节」均被阻断并自愈（retractions-r9.json errors 字段原文）。
- **读者授权检查为两级**：警告级（非阻断，触发面宽——R9 DOCX-on-r1/off-r1 均触发）与阻断级（throw，仅当责任人栏 owner 与 input「面向…」短语构成精确子串）。原报告「零漏报」据此更正为「无阻断级漏报；警告级命中后交付仍含僭越，属规则强度不足」。

## 脱敏口径

无凭据、无系统提示词全文、无真实业务原文（任务为固定合成文本）、无原始日志；请求体仅保留消息角色序列与工具参数。
