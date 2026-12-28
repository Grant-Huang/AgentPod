import { checkArtifactFacts } from '/Users/admin/agentpod-451-p2-r5/server/exec/artifactFacts.ts';
const prompt = '写交付月报。计划交付 200 单，按期 180 单，其余延期。客户按期率要求至少 95%。说明达标情况与建议。面向制造运营现场负责人，生成可下载的 MD 文件。只依据已给事实，建议与事实分开。';
const variants = {
  原稿: '建议：先复核 20 单延期单的延期原因并按根因分类（建议，非既定事实），优先解决占比最高的类别，同时将按期率 95% 目标拆解到下一交付周期跟踪。',
  变体A_数字后置目标: '同时将按期率 95% 目标拆解到下一交付周期跟踪。',
  变体B_无目标词: '同时将按期率 95% 拆解到下一交付周期跟踪。',
};
for (const [name, action] of Object.entries(variants)) {
  const content = `# 交付月报\n\n按期率 90%（180/200），低于客户要求 95%，未达标。\n\n## 建议\n\n${action}`;
  try {
    const w = checkArtifactFacts({ prompt, docs: [] }, content, false);
    console.log(`${name} → 通过, warnings:`, JSON.stringify(w).slice(0, 80));
  } catch (e) {
    console.log(`${name} → 拒:`, (e as Error).message.slice(0, 90));
  }
}
