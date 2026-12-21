/**
 * 任务结束时把工作目录里的产出文件回收为 Artifact（目录随后会被清理）。
 * 不跟随符号链接；跳过隐藏目录、node_modules、__pycache__；限制数量与大小。
 */
import fs from 'fs';
import path from 'path';
import type { GeneratedArtifact } from '../../src/shared/types.ts';
import { registerFileArtifact } from '../artifacts.ts';

export interface CollectLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
}
const DEFAULT_LIMITS: CollectLimits = { maxFiles: 20, maxFileBytes: 5 * 1024 * 1024, maxTotalBytes: 20 * 1024 * 1024 };
const SKIP_DIRS = new Set(['node_modules', '__pycache__', '.git', '.cache', 'venv', '.venv', 'inputs']);

export function collectWorkspaceArtifacts(
  root: string,
  limits: CollectLimits = DEFAULT_LIMITS
): { artifacts: GeneratedArtifact[]; skipped: string[] } {
  const artifacts: GeneratedArtifact[] = [];
  const skipped: string[] = [];
  let total = 0;

  const walk = (rel: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue; // 不跟随链接，避免把宿主文件当产物带出
      const r = path.join(rel, ent.name);
      if (ent.isDirectory()) {
        if (ent.name.startsWith('.') || SKIP_DIRS.has(ent.name)) continue;
        walk(r);
      } else if (ent.isFile()) {
        if (ent.name.startsWith('.')) continue;
        const full = path.join(root, r);
        const size = fs.statSync(full).size;
        if (artifacts.length >= limits.maxFiles || size > limits.maxFileBytes || total + size > limits.maxTotalBytes) {
          skipped.push(r);
          continue;
        }
        total += size;
        artifacts.push(registerFileArtifact({ fileName: r.split(path.sep).join('/'), buffer: fs.readFileSync(full) }));
      }
    }
  };
  walk('');
  return { artifacts, skipped };
}
