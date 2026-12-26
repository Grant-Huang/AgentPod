# AgentPod｜Taste 与六维写作偏好对接约定

**评审草案 v0.1 · 供 Taste 系统设计者使用**

请在 Taste 设计中预留 **写作画像的读写、写作材料的按需解析、写作设置页的挂载位置**。六维题库和校准算法由写作模块维护。本文约定的是双方交换的数据和行为，具体存储、API 路径和执行框架由 Taste 设计者选定。文中的接口为拟议契约，尚未按此契约改造代码。

## 1. 先确定模块边界

| 事项 | 写作画像模块负责 | Taste 核心负责 |
|---|---|---|
| 设置页 | 校准、回看样稿、修改、重新校准 | 在「系统设置 → 记忆与偏好 → 输出品味 → 写作」挂载组件，提供加载、保存和启停能力 |
| 画像 | 维护题库，按语义选项计算六维向量，生成跨场景摘要 | 确定用户与工作区作用域，保存当前版本，管理启停、删除及并发更新 |
| 风格指令 | 编译精简、标准、完整三档 Style Guide，区分正向建议和应避免的写法 | 合并当前任务要求、场景规范与用户规则，解决冲突，控制提示预算 |
| 样稿 | 保留六段所选原文和版本，按维度提供候选锚点 | 判断任务是否需要样稿，选择数量、注入位置并记录实际使用情况 |
| 规则与反馈 | 提供稳定的维度标识和含义 | 管理手动规则、禁用项、A/B 证据、候选确认及质检 |
| 执行 | 不依赖具体模型、路由和工作流 | 向写作引擎提供最终材料，统一处理 Direct、分章写作及 DAG 等路径 |

**建议在写作页分两区。** 上方展示通用写作偏好及六项标签，下方放补充写作规范和待确认候选。校准画像只展示一次。未校准时展示「开始校准」，其他输出维度不挂载该组件。

**数据归属。** 画像表达默认倾向，例如「结论先行」。规则表达可检查的要求，例如「金额以万元为单位」。建议为画像保留独立类型或扩展字段，避免拆成六条规则参与去重、权重排序与条数淘汰。禁忌词和禁用句式归 Taste 管理，画像页可以展示和编辑同一份数据。画像中的 `avoid` 只表达风格建议，不自动升级为硬性禁令。

## 2. 六维语义与稳定标识

沿用当前校准模块的字段名。左右位置可以随机，分值始终绑定语义选项。

| 标识 | 维度 | −1 | +1 |
|---|---|---|---|
| `opening` | 论证顺序 | 结论先行 | 逻辑递进 |
| `density` | 信息密度 | 事实数据 | 分析推理 |
| `voice` | 语域与姿态 | 客观审慎 | 观点鲜明 |
| `support` | 证据与抽象度 | 原理机制 | 实践应用 |
| `rhetoric` | 修辞与节奏 | 简洁直述 | 形象表达 |
| `layout` | 结构与排版 | 连贯论述 | 结构化呈现 |

- 分值范围为 `[-1, 1]`。首版每题二选一，只产生两个端点。保留 0 表示中性，未作答不填 0。每轴仅一次观测，初始置信度为 `low`。用户明确选择的方向提交后生效，置信度反映跨任务稳定性。
- `density` 表达篇幅如何分配给事实与推理。详略单独存为 `detail`，允许按任务决定、速查要点或完整论证。
- 回放需要保存选中的语义 ID、原文快照和版本。若需还原当时的 A/B 位置，另存 `displaySide`。不能根据显示字母反推偏好。

## 3. 三个接口

以下为 TypeScript 语义示意。读写由 Taste 提供，解析由写作模块提供并由 Taste 调用。作用域从已授权的上下文取得，不接受客户端任意指定用户。

| 接口 | 调用方向 | 约定 |
|---|---|---|
| `getWritingStyleProfile()` | 设置页或运行时 → Taste | 返回当前记录，含停用状态。未校准返回 `null`，读取失败单独报错。 |
| `saveWritingStyleProfile(result, expectedRevision)` | 校准页 → Taste | 首次保存传 `null`，修改传读取时的版本。校验后一次写入并启用，返回新记录。 |
| `resolveWritingStyle(result, context)` | Taste → 写作模块 | 返回仅适用于本次任务的风格材料。无持久化、模型调用或最终提示拼接。 |

### 3.1 数据契约

```ts
type Axis = 'opening' | 'density' | 'voice' | 'support' | 'rhetoric' | 'layout'
type Level = 'compact' | 'standard' | 'full'
type Direction = { score: number; confidence: 'low' | 'medium' | 'high' }

interface WritingStyleProfile {
  source: 'explicit_calibration' | 'manual_edit'
  dimensions: Record<Axis, Direction>
  detail: 'auto' | 'brief' | 'expanded'
  summary: string
}

interface WritingStyleAnchor {
  id: string
  axis: Axis
  label: string
  text: string
  displaySide?: 'A' | 'B'
}

interface Guide {
  instructions: string[]
  avoid: string[]
}

interface WritingCalibrationResult {
  schemaVersion: 1
  questionnaireVersion: string
  profile: WritingStyleProfile
  styleGuide: Record<Level, Guide>
  anchors: WritingStyleAnchor[]
}

interface StoredWritingStyle {
  revision: string
  enabled: boolean
  updatedAt: string
  result: WritingCalibrationResult
}

interface WritingContext {
  taskKind: string
  level: Level
  axes: Axis[]       // 本次允许使用的维度，空数组表示全部排除
  maxAnchors: number // 上限，0 表示不提供样稿
}

interface WritingStyleMaterial extends Guide {
  anchors: WritingStyleAnchor[]
}

declare function getWritingStyleProfile(): Promise<StoredWritingStyle | null>
declare function saveWritingStyleProfile(
  result: WritingCalibrationResult, expectedRevision: string | null
): Promise<StoredWritingStyle>
declare function resolveWritingStyle(
  result: WritingCalibrationResult, context: WritingContext
): WritingStyleMaterial
```

### 3.2 生命周期与失败处理

1. **提交**　校准组件保存草稿，用户提交后才更新正式画像。校验六轴完整、分值合法、每轴恰有一个匹配的样稿。建议由可信端按题库版本与语义选项重建指令及样稿，避免直接采信客户端传入的提示文本。
2. **更新**　重新校准替换当前画像，保留手动规范、禁用项和用户未修改的详略设置。取消、校验失败、写入失败均保留旧版。并发版本冲突提示重新加载，禁止静默覆盖。
3. **启停与删除**　复用 Taste 的通用管理操作。停用保留回看能力，下次生成排除画像、指令和锚点。删除仅清除该画像及关联材料，其他规则保持原状。启停也更新版本，避免旧页面误启用。
4. **故障**　区分未校准、停用、读取失败和不支持的版本。读取失败时保护原数据，禁止用默认值覆盖。解析失败可跳过风格材料继续任务，保留有效硬约束并记录原因。
5. **版本**　`schemaVersion` 表示对接格式，`questionnaireVersion` 表示题库快照，`revision` 表示本次保存版本。三者独立。题库升级不应改变已选样稿的回放内容。

## 4. 一次实际调用如何分工

假设用户偏好结论先行、事实数据、客观审慎、实践应用、简洁直述和结构化呈现。本次要求「先介绍研究背景，再给结论」，另有手动规则「所有金额以万元列示」。

Taste 保留任务指定的顺序和金额规则，将 `opening` 从允许维度中移除。若只需事实表达和排版建议，可传入以下上下文。

```json
{
  "taskKind": "management_report",
  "level": "standard",
  "axes": ["density", "layout"],
  "maxAnchors": 0
}
```

写作模块返回的材料示例

```json
{
  "instructions": ["优先呈现已核实的数据及比较基准。", "用小标题组织独立要点。"],
  "avoid": ["用笼统判断替代已有事实。", "把多个独立要点挤在同一段落。"],
  "anchors": []
}
```

Taste 将材料与任务要求、金额规则一次性组装。即使存有完整版指令，也不能通过整段摘要或样稿把已排除的「结论先行」重新带入。建议编译器按维度重建本次指令，避免对自然语言做字符串删改。

### 注入与质检建议

- 事实、安全、权限及强制业务规则始终有效。对可覆盖的风格项，建议按当前任务明确要求、适用的场景规则、手动通用偏好、六维画像的顺序处理。冲突只影响本次任务，不回写画像。
- 短答可使用精简指令。写作任务按需使用标准或完整指令。检索、工具参数与事实核验默认不附样稿。审校分别报告硬性违规与风格偏离。
- 六段样稿全部可回放。运行时建议先比较 0 段与按需选择 1–2 段的效果。先保留任务事实和硬性规则，预算紧张时先移除样稿，再缩短指令。示例明确标为虚构，只允许模仿对应写法。
- 本地 Qwen2.5-1.5B 单题对照中，全量样稿增加 700–716 个输入 token，未观察到稳定改善。该结果仅支持保留数量开关，尚不能确定最优数量。
- 建议记录画像版本、实际采用的维度、指令档位、锚点 ID、预算与跳过原因。默认不在运行日志复制样稿全文或业务正文。

## 5. 日常 A/B 反馈与主动校准分流

主动校准的六次选择共同产生一份画像，提交一次即生效，不再触发六次日常反馈提炼。日常 A/B 胜负可能来自事实准确性、完整性或业务判断。只有可归因于表达的反馈才进入风格学习。

建议由 Taste 统一维护「反馈 → 归因 → 跨任务累积 → 去重 → 用户确认」流程。单次胜负不直接覆盖画像，也不自动启用新写作规则。已有相同候选只累计证据，已停用或拒绝的项目不自动恢复。用户确认时区分更新某个偏好维度与新增一条场景规范。

可试行至少 3 个独立任务、同向比例至少 80% 后再提出建议。该阈值属于可调产品策略，不写入接口契约。当前工作区已有提炼接口，尚未发现普通对比页自动调用它。预留反馈入口不代表要新增逐次模型调用。

## 6. 现有实现与合并边界

以下依据写作校准工作区草稿。请在合并时对照目标分支核实，不假设另一条开发线已采用同样实现。

| 当前落点 | 建议处理 |
|---|---|
| `src/shared/writingCalibration.ts`、`src/components/WritingCalibrationPanel.tsx`、`tests/writing-calibration.test.ts` | 由写作模块维护题库、编译、组件和测试。组件中的直接请求逐步替换为 Taste 提供的读写能力。 |
| `src/components/CognitionSettingsPanel.tsx`、`src/shared/types.ts`、`server/appRoutes.ts` | Taste 维护宿主页、共享类型和 API。双方先确认契约，再由一方落地公共改动。 |
| `server/cognition.ts` | 草稿把校准挂在固定 ID 为 `taste-writing-calibration` 的特殊规则上，来源为 `ab_calibration`。建议由 Taste 提供兼容读取，映射到独立画像，保留原启停状态。 |
| `server/harness.ts`、`server/exec/chapterWriter.ts`、`server/dagEngine.ts` | 由 Taste 与执行引擎维护者统一接入。切换后移除旧路径重复拼接，避免同一轮注入两份指令或样稿。 |

若目标环境已有旧画像，迁移时保留用户选择、样稿快照和详略，将旧画像里的禁用项映射到统一规则层并保留来源。新旧格式并存时只选一个权威来源。迁移必须可重复执行，验证成功前不删除旧数据。普通手写和内置规则不参与画像转换。

## 7. 联调验收清单

- [ ] 未校准时可打开写作入口，现有规范照常生效。切换其他维度不出现写作校准。
- [ ] 六轴共 64 种语义组合均可保存。交换显示位置后，相同语义得到相同向量和锚点。
- [ ] 提交后刷新可回放六段原文。重新校准取消、写入失败或版本冲突不改变旧画像。
- [ ] 当前任务覆盖某一维时，其余偏好仍可用。被覆盖维度不会通过摘要或样稿重新进入提示。
- [ ] 关闭样稿只保留指令。停用画像后指令与样稿均消失，手动规范继续生效。
- [ ] 日常 A/B 单次胜负不修改画像。重复提炼不生成重复候选，不唤醒停用规则。
- [ ] 旧画像兼容读取后不重复展示、不重复注入。迁移重试不复制禁用项。
- [ ] 可通过运行记录核对真正使用的画像版本、维度和锚点，不以设置页的启用状态替代实际注入验证。

## 8. 请 Taste 设计者回复的四项决定

1. **存储与作用域**　画像挂在什么对象下？用户级与工作区级偏好如何继承？由谁维护兼容读取？
2. **读写与生命周期**　上述读写接口如何映射到现有服务？启停、删除、版本冲突与禁用项编辑复用哪些能力？
3. **运行时接入**　哪一处负责调用解析器、排除冲突维度、分配预算和记录实际注入？各执行路径由谁切换？
4. **反馈治理**　写作候选如何确认、拒绝和去重？是否接受主动校准与日常反馈分流？

双方先确认这四项即可并行开发。题库文案、学习阈值和模型实验可以独立迭代。
