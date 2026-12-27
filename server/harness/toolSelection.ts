/** 按工作流、技能和用户措辞决定本轮给模型哪些工具。 */
import type { IntentKind, SkillDefinition, SkillToolId } from '../../src/shared/types.ts';
import { MEMORY_TOOL_HINT_RE, SOUL_TOOL_HINT_RE } from '../cognitionIntent.ts';
import { wantsWebSources } from '../exec/documentPlan.ts';
import { getEnabledToolIds } from '../skills.ts';
import { WORLD_TOOL_NAMES, hasConfiguredWorlds } from '../world/index.ts';
import { asksAboutWorld, WORLD_PROMPT_RE } from '../world/planAnswer.ts';

export function selectToolsForWorkflow(
  workflow: IntentKind,
  matchedSkills: SkillDefinition[],
  hasWorkbook: boolean,
  prompt: string,
  enterpriseAssets: 'auto' | 'none' = 'auto',
  hasFiles = hasWorkbook,
): SkillToolId[] {
  const toolSet = new Set<SkillToolId>();

  for (const s of matchedSkills) {
    for (const t of s.tools) {
      toolSet.add(t);
    }
  }

  if (workflow === 'excel_sql_analysis' && hasWorkbook) {
    toolSet.add('run_sql');
    toolSet.add('emit_report_ui');
  } else if (workflow === 'news_search') {
    toolSet.add('web_search');
  } else if (workflow === 'artifact_creation') {
    toolSet.add('create_artifact');
    // 不走分章写作的联网交付（短文、演示文稿等）也要能搜索
    if (wantsWebSources(prompt)) toolSet.add('web_search');
    if (hasWorkbook) toolSet.add('run_sql');
  } else if (workflow === 'session_summary') {
    toolSet.add('create_artifact');
  } else if (workflow === 'custom_skill') {
    toolSet.add('install_skill');
    toolSet.add('import_skills_sh');
    toolSet.add('update_skill');
    toolSet.add('create_dag');
    toolSet.add('update_dag');
    toolSet.add('create_artifact');
    toolSet.add('web_search');
    if (hasWorkbook) toolSet.add('run_sql');
  } else if (workflow === 'general_qa') {
    if (/(新闻|最新|今天|搜索|联网|查|news)/i.test(prompt)) toolSet.add('web_search');
    if (/(生成|创建|制作|导出|写|md|html|ppt|word|docx)/i.test(prompt)) toolSet.add('create_artifact');
  }

  // 外部系统（世界）：只有配置了世界清单才暴露；通用问答与自定义技能工作流默认带上，其余工作流按关键词触发
  if (enterpriseAssets !== 'none' && hasConfiguredWorlds()) {
    // 与路由同一条现场词规则：一句话里既问新闻又问工厂时，联网与世界工具都要给，否则工厂那半句会被答成“没有接入”
    const mentionsWorld = asksAboutWorld(prompt, hasFiles);
    if (workflow === 'general_qa' || workflow === 'custom_skill' || mentionsWorld) {
      for (const t of WORLD_TOOL_NAMES) toolSet.add(t);
      toolSet.add('record_gap');
      // 看板成功后主循环立即结束，提问里的另一半就没有结果，所以两种情况不给看板：
      // 提问里真有新闻、联网或行业动态的部分（news_search 的分类词很宽，只问工厂也可能归进来，照常给看板）；
      // 要的是文件，且没有直接点名外部系统（只提到工序、班次等现场词）
      const asksNews = /(新闻|资讯|头条|热点|热搜|时事|news)/i.test(prompt);
      // “联网”“动态”等词较弱：点名要看板或图时仍以看板为准
      const asksOutside = /(联网|网上|行业|动态|消息|发布)/.test(prompt) &&
        !/(看板|图表|可视化|仪表盘|大屏|dashboard|[柱条折饼线势点托特]\S{0,2}图|画.{0,6}图|帕累托|甘特)/i.test(prompt);
      const asksWeb = workflow === 'news_search' && (asksNews || asksOutside);
      const asksFile = (workflow === 'artifact_creation' || workflow === 'session_summary') && !WORLD_PROMPT_RE.test(prompt);
      if (!asksWeb && !asksFile) toolSet.add('emit_report_ui');
    }
  }

  if (/(skills\.sh|导入.*skill|导入.*技能)/i.test(prompt)) {
    toolSet.add('import_skills_sh');
  }
  if (/(安装.*skill|安装.*技能|新增.*技能|创建.*技能)/i.test(prompt)) {
    toolSet.add('install_skill');
  }
  if (/(调整.*技能|修改.*技能|优化.*skill|微调.*技能)/i.test(prompt)) {
    toolSet.add('update_skill');
  }
  if (/(创建|新建|设计).{0,14}(dag|状态机|工作流)/i.test(prompt)) {
    toolSet.add('create_dag');
  }
  if (/(修改|调整|更新|优化|查看).{0,14}(dag|状态机|工作流)/i.test(prompt)) {
    toolSet.add('update_dag');
  }
  // 认知元工具：识别规则与路由层共用（cognitionIntent.ts），避免两层各写一套而漂移。
  // save_memory 直接写入长期记忆（只有写前去重与冲突标记，没有人工审批），所以仍按措辞门控，
  // 不常驻：小模型在无关对话里乱存记忆会污染记忆库。
  if (MEMORY_TOOL_HINT_RE.test(prompt)) {
    toolSet.add('save_memory');
  }
  // propose_soul_update 也按措辞门控：常驻时它往往是普通问答里唯一的工具，
  // 实测模型会拿它凑数，提交没人要求的提案。漏掉的说法补到 SOUL_TOOL_HINT_RE。
  if (SOUL_TOOL_HINT_RE.test(prompt)) {
    toolSet.add('propose_soul_update');
  }

  if (!hasWorkbook) {
    toolSet.delete('run_sql');
  }

  if (enterpriseAssets === 'none') {
    for (const name of WORLD_TOOL_NAMES) toolSet.delete(name);
    toolSet.delete('record_gap');
  }
  const globallyEnabled = getEnabledToolIds();
  return Array.from(toolSet).filter((t) => globallyEnabled.has(t));
}
