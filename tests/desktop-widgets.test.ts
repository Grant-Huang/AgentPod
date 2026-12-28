import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { selectToolsForWorkflow } from '../server/harness/toolSelection.ts';
import { resetWorldRegistryForTests } from '../server/world/config.ts';

describe('World 外部世界对话自动解锁 emit_report_ui', () => {
  const origCwd = process.cwd();
  afterEach(() => {
    resetWorldRegistryForTests();
    process.chdir(origCwd);
  });

  it('已配置 .agentpod_worlds.json 且路由到一般问答时自动暴露 emit_report_ui', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldui-'));
    try {
      process.chdir(dir);
      resetWorldRegistryForTests();
      fs.writeFileSync(
        path.join(dir, '.agentpod_worlds.json'),
        JSON.stringify({
          worlds: [
            {
              id: 'sim_mes',
              label: '仿真 MES',
              type: 'mcp-world',
              command: process.execPath,
              args: [path.resolve(origCwd, 'tests/fixtures/fake-world-server.mjs')],
            },
          ],
        }),
      );
      const tools = selectToolsForWorkflow('general_qa', [], false, '看看 L1 产线今天工单进度并出个图');
      assert.ok(tools.includes('world_observe'));
      assert.ok(tools.includes('world_query'));
      assert.ok(tools.includes('emit_report_ui'), 'World 对话应暴露 emit_report_ui');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
