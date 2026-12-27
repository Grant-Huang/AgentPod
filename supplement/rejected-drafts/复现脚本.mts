import { checkArtifactFacts } from '/Users/admin/agentpod-451-p2/server/exec/artifactFacts.ts';
import fs from 'node:fs';
const content = fs.readFileSync('/tmp/draft1.html', 'utf8');
const svgs = JSON.parse(fs.readFileSync('/tmp/draft1-meta.json', 'utf8')).svgs ?? [];
const prompt = '制作停机损失简报。A 线换型 25 分钟、待料 15 分钟、设备故障 60 分钟。B 线未上报。用图形突出最大损失。面向制造运营现场负责人，生成可下载的 HTML 文件。只依据已给事实，建议与事实分开。';
const full = content + svgs.map(s => s.content).join('\n');
try {
  const w = checkArtifactFacts({ prompt, docs: [] }, full, true);
  console.log('通过，warnings:', JSON.stringify(w));
} catch (e) {
  console.log('THROWN:', (e as Error).message);
}
