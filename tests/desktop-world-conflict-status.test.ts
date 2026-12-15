/**
 * 同一业务域有多个世界时，设置页总览与桌面设计会话看到的是同一个口径（issue #116）：
 * 设计会话的世界清单直接来自总览，所以两处不会一边 ok、一边冲突；冲突说明里要点出域和冲突的世界。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { listDesktopWorldOptions } from '../server/desktopDesigner.ts';
import { McpStdioCaller, McpWorldClient, WorldRegistry } from '../server/world/index.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const start = (env: Record<string, string>) => McpStdioCaller.spawn(process.execPath, [FAKE], { env: { CARD: 'on', ...env } });

async function registry(a: Record<string, string>, b: Record<string, string>): Promise<WorldRegistry> {
  const reg = new WorldRegistry();
  reg.register({ worldId: 'mom', label: 'MOM 快照', backend: new McpWorldClient(await start(a)) });
  reg.register({ worldId: 'mom-analysis', label: 'MOM 分析', backend: new McpWorldClient(await start(b)) });
  return reg;
}

describe('同一业务域多个世界：总览与设计会话口径一致', () => {
  it('两个世界声明同一业务域：总览标 conflict，设计会话同样视为不可用，说明里点出域与冲突的世界', async () => {
    const reg = await registry({ DOMAIN: 'mes' }, { DOMAIN: 'mes' });
    try {
      const overview = await reg.overview();
      assert.deepEqual(overview.map((w) => w.status), ['conflict', 'conflict']);

      const options = await listDesktopWorldOptions(reg);
      assert.deepEqual(options.map((o) => o.worldId), overview.map((w) => w.worldId), '设计会话的世界清单与总览一一对应');
      for (const option of options) {
        assert.equal(option.unavailable, true, '总览判冲突的，设计会话也不可用');
        assert.deepEqual(option.operations, []);
        // 说明里要有业务域和冲突的世界，让人知道该下线谁，而不是只有「业务域冲突」四个字
        assert.match(option.reason ?? '', /业务域「mes」/);
        assert.match(option.reason ?? '', /mom/);
        assert.match(option.reason ?? '', /mom-analysis/);
        assert.match(option.reason ?? '', /下线多余的世界/);
      }
    } finally {
      await reg.close();
    }
  });

  it('业务域不同：两边都可用，口径同样一致', async () => {
    const reg = await registry({ DOMAIN: 'mes' }, { DOMAIN: 'erp' });
    try {
      const overview = await reg.overview();
      assert.deepEqual(overview.map((w) => w.status), ['ok', 'ok']);
      const options = await listDesktopWorldOptions(reg);
      assert.ok(options.every((o) => !o.unavailable), JSON.stringify(options.map((o) => [o.worldId, o.unavailable])));
    } finally {
      await reg.close();
    }
  });
});
