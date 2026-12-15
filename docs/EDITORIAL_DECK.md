# Editorial Deck 编辑风 PPTX

「Editorial Deck 编辑风 PPTX 与 Word 排版」是 AgentPod 的内置产物技能。直接要求「把这份纪要转成一份演示文稿」即可使用。完成后的 `.pptx` 从会话的产物卡片下载。正文、表格、形状和原生流程均可在 PowerPoint 编辑，解释和演讲提示可放入讲者备注。

排版参考用户提供的 Editorial Deck v1.2 技能。AgentPod 使用 `pptxgenjs` 直接生成文件，运行服务无需 Python、LibreOffice 或图像转换程序。

## 模型工具输入

调用 `create_artifact`，指定 `format: "pptx"`。Brand Deck 优先用 `deck` 参数直接传下列结构对象。带图片等高级字段的 Editorial Deck 可通过 `slidesJson` 传对象或序列化字符串，旧页面数组仍然可用。误填到 `content` 的幻灯片 JSON 会按同一合同解析和校验。无效结构、指定页数不符和不支持的版式字段会返回工具错误。省略结构时，只有未要求品牌或固定页数的请求可从 Markdown 大纲生成。

```json
{
  "theme": "epichust",
  "slides": [
    {
      "layout": "cover",
      "title": "月度制造运营复盘",
      "highlight": ["运营复盘"],
      "subtitle": "交付、质量与下一步行动",
      "tags": ["制造运营", "月度复盘"]
    },
    {
      "layout": "viewpoint",
      "title": "本班次产出比计划少 20 件",
      "highlight": ["少 20 件"],
      "statement": "先确认补产时间，再更新交期",
      "bullets": ["批准计划 100 件，实际产出 80 件。"],
      "notes": "开场说明统计窗口，并在这一页停留约 30 秒。"
    },
    {
      "layout": "compare_visual",
      "title": "从人工汇总转为直接读取",
      "items": [{"label": "当前方式"}, {"label": "目标方式"}],
      "visuals": [
        {"label": "人工流程", "steps": ["导出", "汇总", "审核"]},
        {"label": "目标看板", "detail": "替换为工单查询截图", "placeholder": "picture"}
      ]
    }
  ]
}
```

主题 `classic` 为默认墨绿琥珀。另可选择 `epichust`（藏青绿）、`navy`（科技蓝）、`violet`（紫金）、`carbon`（碳灰橙）、`teal`（智造青金）。

| 目的 | 版式 | 主要字段 |
|---|---|---|
| 封面与章节 | `cover`、`section` | `title`、`subtitle`、`tags` |
| 观点与证据 | `viewpoint` | `statement`、`tags`、`bullets` |
| 数据、步骤与时间 | `data_columns`、`number_grid`、`stats`、`flow`、`formula`、`timeline` | `items`，每项可写 `label`、`value`、`detail` |
| 文字与图像对照 | `compare`、`compare_visual` | 两项 `items` 作为栏头，图像版另用两个 `visuals` |
| 图文、双图与三联图 | `image_hero`、`image_two_up`、`image_triptych` | `visuals`，主视觉页还可填 `statement`、`bullets` |
| 分组和转变 | `group_cards`、`transform_columns` | `items` 支持 `group`、`tag`，转变句放 `value` |
| 表格 | `table` | `table.headers`、`table.rows`，长表自动续页 |
| 品牌封面、多区正文和封底 | `brand_cover`、`brand_composite`、`brand_closing` | `eyebrow`、`zoneRows`、`items`，见下文 |

`highlight` 是标题中要点睛的短语数组。每页最多用两个。确有引文或来源时可用 `quote`，过渡内容放入 `notes`。

图位的 `detail` 可用于说明待替换素材。设置 `placeholder: "picture"` 后，导出的是可用 PowerPoint「更改图片」替换的图片对象。已有 PNG 时用 `visuals[].imageData` 传入 PNG 数据 URI，文档级 `logo` 也使用这种格式。需要保留静态矢量图时，把 SVG 原文放在 `visuals[].svg`，同时提供同尺寸比例的 PNG 兜底。含脚本、外部资源、样式块或未知元素的 SVG 只使用提供的 PNG。服务只接收素材数据，图片入口不会打开文件路径或下载 URL。简单流程也可直接给 `visuals[].steps`，由 PowerPoint 形状绘制。附件提到的外部绘图技能和网页版本需要在各自的工作流中使用。

## Brand Deck 品牌商业风

使用 `brand_cover` 开场、`brand_composite` 编排一页内的多组证据、`brand_closing` 收束。明确指定艾普工华品牌时在文档级填写 `"brand": "epichust"`，默认采用该主题。部署侧可设置 `AGENTPOD_EPICHUST_ASSET_DIR`，目录内放置透明 PNG `logo.png`、`cover-slogan.png` 和 `closing-slogan.png`。未配置目录时仍可使用品牌配色与版式。单独选择同名 `theme` 只使用配色。文档级 `logo`、`coverSlogan`、`closingSlogan` 可传入自有 PNG 数据 URI，`footer` 指定页脚。素材不需要通过对话重复发送。

- 封面使用 `eyebrow`（页眉短标签）、`title`、`highlight`、`subtitle`、`tags` 和 `statement`。封底支持前三个标题字段、`subtitle` 与最多三个 `items`（`label`、`detail`、`tag`）。
- 正文使用 `eyebrow`、`title`、`highlight`、`subtitle`、`zoneRows` 及可选的底部结论 `quote`。每页支持 1–5 行，每行 1–3 区。行与区块各自通过 `weight` 在同级按比例分配高度或宽度，默认 1，范围 0.5–6。区块可设 `tone: "highlight"` 切换点睛色。文字、卡片及流程连线由 PowerPoint 原生对象组成。

| 区块 `kind` | 字段与上限 |
|---|---|
| `cards` | 最多 6 个 `items`，每项支持 `label`、`value`、`detail`、`tag`。默认一列，可用 `columns` 设置列数。 |
| `flow` | 最多 5 个节点，每项用 `label` 和可选的 `value`、`detail`。节点随区块宽度自动换行并保持连线顺序。空间紧张时，渲染器给流程安排独立行。 |
| `stats` | 最多 6 项，每项用 `value` 和 `label`，默认一行。 |
| `banner` | 用 `title` 和可选 `detail`，适合架构层名或总结。 |
| `logo_wall` | 最多 10 项，默认两列。每项用 `label` 表示分组，`images` 接收最多 5 张 PNG 数据 URI，`detail` 可用于缺图时显示文字。 |

从单个 PDF 复刻指定页时，在对话里用「原稿第 1、5、20、24 页」明确页码与顺序。服务会读取这些页的正文、符合规则的单行指标和重复网格图片。识别出的值、单位与标签原样进入同页指标卡。普通卡片重复了同一标签和数值时，保留原稿指标及额外说明。卡片中的句子再次引用同一指标时，也会去掉重述的数字并保留语境。匹配的客户 Logo 以可独立替换的 PNG 放入对应组。对带原稿证据的固定页数 EpicHust 请求，默认对话工具直接要求 `deck.cover`、固定数量的 `deck.body`、`deck.closing`，渲染器依次分配品牌版式。

测试所用 PDF 有私用区数字字形。部署机安装 Poppler 的 `pdftotext` 后，服务可读取这些数值及空间列。原有 PDF 文本导入和图片提取可独立使用。图像启发式识别带重复栏目标题的密集网格。

Word 使用 `create_artifact(format="docx")` 与 `sectionsJson`。
