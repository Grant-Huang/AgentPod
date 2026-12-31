# R20 证据包（d89493a 隔离轮，公开脱敏版）

- 24 样本：交付件 21 件可打开 + 3 件未交付（DOCX-on-r3/off-r3 sectionsJson 畸形×2 后 content 路径被事实拦截；PPTX-off-r3 PPTX 校验三连失败——均如实单列，品味拦截生效）
- 每样本：injection-summary.json（注入布尔+声明形式）、docx-feedback-summary.json（逐次退回业务字段与错误摘要）、截图、会话文本（[conv]/[local] 脱敏）
- 事实扫描 21/21 全净（off-r3 四格式无待生产/未开工 ✓；DOCX-on-r2 387字含周三与完整要素=8aecb9c 修复生效）
- optional-brief 对照（d89493a 实模）：3/3 声明 optional、3/3 首试 brief 成功交付
- 公开版不含：系统消息原文、原始日志、会话标识、本机路径（受控原件本地保留）
