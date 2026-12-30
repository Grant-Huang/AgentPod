/**
 * discussion-v1 数据集跨批回归检查（#505）。
 *
 * 确定性检查四项：
 *   1. manifest 哈希与用例计数与实际文件一致；
 *   2. 同文异组：同一 input.material（归一化后）出现在不同 groupKey；
 *   3. 同组跨 split：同一 groupKey 关联组分布在多个 split（泄漏风险）；
 *   4. forbidden 反向扫描：forbidden 条目字面出现在材料中（标注可疑）。
 *
 * 例外依据（不做字面匹配）：routing 用例的 required 是意图标签；
 * rubric/scenario 用例的 required 是评分维度与预期行为标签；
 * structured 中的推理结论（如跨章推断批准金额）与状态标签同为语义判定点。
 * 字面成员检查仅适用于「列出本材料明确的…」类提取用例，按族人工复核，
 * 不纳入本自动检查（避免把合法标签误报成错配，见 #505 讨论）。
 *
 * 运行：node scripts/check-discussion-v1.cjs（仓库根目录）
 * 退出码：发现 0 项 → 0；任何发现 → 1。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const norm = s => String(s || '').replace(/\s+/g, '');

function main() {
  const batchesDir = path.join(process.cwd(), 'datasets', 'discussion-v1', 'batches');
  if (!fs.existsSync(batchesDir)) {
    console.error('找不到 datasets/discussion-v1/batches，请在仓库根目录运行。');
    process.exit(2);
  }
  const findings = [];
  let totalCases = 0;
  let batchCount = 0;
  const all = [];
  for (const batch of fs.readdirSync(batchesDir)) {
    batchCount++;
    const bd = path.join(batchesDir, batch);
    if (!fs.statSync(bd).isDirectory()) continue;
    const manifest = JSON.parse(fs.readFileSync(path.join(bd, 'manifest.json'), 'utf8'));
    for (const f of manifest.files || []) {
      const fp = path.join(bd, f.file);
      if (!fs.existsSync(fp)) { findings.push(`manifest 引用的文件缺失：${batch}/${f.file}`); continue; }
      const sha = crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');
      if (sha !== f.sha256) findings.push(`sha256 不匹配：${batch}/${f.file}（清单与文件不一致，先改文件再更新清单）`);
      const lines = fs.readFileSync(fp, 'utf8').split('\n').filter(Boolean);
      if (lines.length !== f.count) findings.push(`用例计数不符：${batch}/${f.file} 清单 ${f.count}，实际 ${lines.length}`);
      for (const line of lines) { totalCases++; all.push(JSON.parse(line)); }
    }
  }
  // 同文异组
  const byMaterial = new Map();
  for (const c of all) {
    if (!c.input?.material) continue;
    const k = norm(c.input.material);
    if (!byMaterial.has(k)) byMaterial.set(k, new Map());
    const g = byMaterial.get(k);
    g.set(c.groupKey, (g.get(c.groupKey) || 0) + 1);
  }
  for (const [, groups] of byMaterial) {
    if (groups.size > 1) findings.push(`同文异组：同一材料出现在 groupKey=[${[...groups.keys()].join(', ')}]（先核对是否同一材料的不同合法任务，再决定修订）`);
  }
  // 同组跨 split
  const byGroup = new Map();
  for (const c of all) {
    if (!byGroup.has(c.groupKey)) byGroup.set(c.groupKey, new Set());
    byGroup.get(c.groupKey).add(c.split);
  }
  for (const [group, splits] of byGroup) {
    if (splits.size > 1) findings.push(`同组跨 split：groupKey=${group} 分布在 ${[...splits].join('+')}（评估泄漏风险）`);
  }
  // forbidden 反向扫描
  for (const c of all) {
    const mat = norm(c.input?.material);
    for (const f of c.forbidden || []) {
      const fn = norm(f);
      if (fn && mat.includes(fn)) findings.push(`forbidden 字面出现在材料中：${c.id}「${f}」（核对标注意图）`);
    }
  }
  console.log(`discussion-v1 跨批回归检查：批次 ${batchCount}，用例 ${totalCases}。`);
  if (findings.length) {
    console.log(`发现 ${findings.length} 项：`);
    for (const f of findings) console.log('  -', f);
    process.exit(1);
  }
  console.log('四项确定性检查全部通过。');
}

main();
