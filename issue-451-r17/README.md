# R17 证据包（d445f5b 隔离轮，脱敏）

- 24 样本交付件+截图+会话文本（会话标识已替换为 [conv]）+meta（无本机路径）
- 每样本独立证据目录：proxy-capture.jsonl（逐次模型请求 body：系统提示注入、工具声明与参数全文）+ server-trace.jsonl（服务端权威链：route.result/model.call/artifact.arguments/create，含 traceId 与 artifactPath）
- 注入验证结论：ON 组 12/12 注入【写作偏好】编译文本，OFF 组 0/12，分组隔离 24/24 正确
- 交付：23/24 可打开指定格式（DOCX-off-r1 两次 sectionsJson 畸形退回后无产物，代理捕获含完整退回反馈与前后参数）
- 内容完整合格：22/24（DOCX-on-r2 为表格式极简纪要：缺背景→决定顺序、漏周三时限——事实无虚构，单列）
- optional-brief 对照（d445f5b 实模）：3/3 brief 声明、3/3 首试即成功、短结构交付
- 唯一格式异常：无（R16 的 PPTX-off-r1 名实不符缺陷在 d445f5b 已修复：本轮 off-r1 交付真 PPTX 80606B）
