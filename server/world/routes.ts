/**
 * 设置页用的世界接口（挂在 /api/world，已在登录守卫之内）。
 *
 * 设计约束（docs/WORLD_CARD_V1_1.md §5、§8）：
 *  - 连接只读：没有任何新增、修改、删除世界或命令的接口；世界清单只能改配置文件。
 *  - 只能收窄：唯一的写入口是"关闭 / 重新打开世界已提供的某项操作"和"确认来源变化"。
 *  - 不返回连接信息：命令、参数、环境变量都不出现在任何响应里。
 */
import express from 'express';
import { getWorldRegistry, worldConfigError } from './config.ts';
import { ConnectionTestBusy, testWorldConnection } from './connectionTest.ts';
import { WorldError } from './errors.ts';
import { runWorldTool } from './tools.ts';

const errBody = (e: unknown) => ({ error: e instanceof WorldError ? e.message : '请求失败' });

export function worldRouter(): express.Router {
  const r = express.Router();
  r.use(express.json({ limit: '16kb' }));

  /** 总览：状态 + 卡片 + 操作（含是否被关闭）+ 未确认的来源变化。 */
  r.get('/overview', async (_req, res) => {
    try {
      res.json({ worlds: await getWorldRegistry().overview(), configError: worldConfigError() });
    } catch {
      res.status(500).json({ error: '读取世界总览失败' });
    }
  });

  /** 模型实际看到的内容：就是 world_list / world_describe 两个工具的原样输出。 */
  r.get('/model-view', async (_req, res) => {
    try {
      const list: any = await runWorldTool('world_list', {});
      const worlds: Record<string, unknown> = {};
      for (const w of list.worlds ?? []) {
        if (!w.unavailable) worlds[w.world_id] = await runWorldTool('world_describe', { world_id: w.world_id });
      }
      res.json({ list, worlds });
    } catch {
      res.status(500).json({ error: '读取模型视图失败' });
    }
  });

  /** 关闭 / 重新打开某项操作：只能针对世界当前提供的操作。 */
  r.put('/:worldId/operations/:opId', async (req, res) => {
    const enabled = req.body?.enabled;
    if (typeof enabled !== 'boolean') return void res.status(400).json({ error: 'enabled 须为布尔值' });
    try {
      await getWorldRegistry().setOperationEnabled(req.params.worldId, req.params.opId, enabled);
      res.json({ ok: true });
    } catch (e) {
      const code = e instanceof WorldError ? e.code : '';
      // 世界不存在与无权同一种报错（ACCESS_DENIED），这里统一当作 404
      res.status(code === 'ACCESS_DENIED' ? 404 : code === 'INVALID_ARGUMENT' ? 404 : 400).json(errBody(e));
    }
  });

  /** 确认「我知道来源变了」：当前来源成为新基线。 */
  r.post('/:worldId/acknowledge-source', async (req, res) => {
    try {
      await getWorldRegistry().acknowledgeSource(req.params.worldId);
      res.json({ ok: true });
    } catch (e) {
      res.status(e instanceof WorldError && e.code === 'ACCESS_DENIED' ? 404 : 400).json(errBody(e));
    }
  });

  /** 测试连接：跑一遍一致性检查（只读）。 */
  r.post('/:worldId/test', async (req, res) => {
    try {
      const report = await testWorldConnection(req.params.worldId);
      if (!report) return void res.status(404).json({ error: '没有这个世界' });
      res.json({ report });
    } catch (e) {
      if (e instanceof ConnectionTestBusy) return void res.status(409).json({ error: e.message });
      res.status(500).json({ error: '测试失败' });
    }
  });

  return r;
}
