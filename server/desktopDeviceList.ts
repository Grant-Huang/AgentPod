import { EQUIPMENT_INTERVALS, EQUIPMENT_LIST, EQUIPMENT_OVERVIEW, equipmentRunScope, readEquipmentSnapshot } from './desktopEquipment.ts';
import type { GatewaySettings, SessionContextConfig, StreamEvent } from '../src/shared/types.ts';
import { getWorldRegistry, hasConfiguredWorlds, ReferenceLedger, runWorldTool, type WorldToolName } from './world/index.ts';

type Input = {
  prompt: string;
  contextConfig?: SessionContextConfig;
  emit: (event: StreamEvent) => void;
  settings: GatewaySettings;
  enterpriseAssets?: 'auto' | 'none';
  workbookId?: string;
  docIds?: string[];
};

function field(row: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === 'string' && value.trim()) return value;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '未提供';
}

// Only an unfiltered device list. Never reinterpret a filtered query as an all-device read.
export async function desktopDeviceList(input: Input): Promise<boolean> {
  const { prompt, contextConfig, emit, settings } = input;
  const ids = contextConfig?.desktopWorldIds;
  if (!Array.isArray(ids) || input.workbookId || input.docIds?.length ||
      !/设备.{0,8}(列表|清单|表格|明细)/.test(prompt) ||
      /解释|为何|为什么|如何|怎么|不要查|不要读|不要生成|不需要|示例数据|模拟数据示例|技能|工作流|导出|下载|历史|文件|报表|趋势|排序|筛选|统计|停机|故障|删除|修改|更新|仅显示|只看|只列|按产线|运行中|[A-Za-z0-9一二三四五六七八九十]号?线/.test(prompt)) return false;

  emit({ type: 'route', intent: 'general_qa', tier: 'lightweight', provider: settings.lightweight.provider,
    modelId: '只读查询', reason: '桌面设备列表 · 直接读取绑定来源，不调用模型' });
  let step = 0;
  function finish(delta: string) {
    emit({ type: 'text_delta', delta });
    emit({ type: 'done', totalSteps: step, sqlExecutions: 0, escalated: false,
      activeProvider: settings.lightweight.provider, activeModel: '只读查询' });
    return true;
  }
  if (input.enterpriseAssets === 'none') return finish('本轮未启用企业数据，请检查会话的数据访问设置。');
  if (!hasConfiguredWorlds() || !ids.length) {
    return finish('当前桌面没有已连接的数据源。请联系管理员接入并绑定只读设备服务（MCP），再重试。');
  }
  if (ids.length !== 1 || typeof ids[0] !== 'string') return finish('请在桌面中明确唯一的设备来源后重试，避免混用不同来源。');
  const world_id = ids[0];
  const registry = getWorldRegistry();
  const refs = new ReferenceLedger();
  async function read(tool: WorldToolName, args: Record<string, unknown>, purpose: string) {
    const traceId = 'device_' + (++step);
    emit({ type: 'tool_call', step, tool, traceId, purpose });
    const start = Date.now();
    const result = registry !== getWorldRegistry() ? { ok: false, code: 'SOURCE_CHANGED' } : await runWorldTool(tool, { world_id, ...args }, { refs });
    const ok = result.ok === true;
    emit({ type: 'tool_result', step, tool, traceId, ok, durationMs: Date.now() - start,
      detail: ok ? purpose + '成功' : undefined, error: ok ? undefined : String(result.code || '读取失败') });
    return result;
  }
  function failed(code: unknown) {
    return finish(code === 'ACCESS_DENIED' || code === 'NOT_VISIBLE'
      ? '当前来源不可见或无读取权限。请核对绑定和只读权限后重试。'
      : '设备服务暂时不可用，无法确认设备数量。请检查 MCP 连接后重试。');
  }
  const card = await read('world_describe', {}, '核对设备读取能力');
  if (!card.ok) return failed(card.code);
  const ops = Array.isArray(card.operations) ? card.operations.filter(o => o.status === 'enabled') : [];
  const observe = ops.find(o => o.kind === 'observe' && o.mode === 'list' && ['device','equipment'].includes(o.object_type));
  // 按契约从来源卡片找到操作，再经 world_describe 核对它对本会话可用。
  // 大卡片会被截断，截断时按编号单独复查；不调用猜测出来的操作。
  async function enabled(contract: string) {
    const id = (await registry.capabilities(world_id)).card?.operations
      .find(o => o.kind === 'query' && o.produces === contract)?.id;
    if (!id) return false;
    const known = ops.find(o => o.kind === 'query' && o.id === id);
    if (known) return known;
    if (!card.truncated) return false;
    const detail = await read('world_describe', { operation_id: id }, '核对设备查询权限');
    if (!detail.ok) throw new Error('describe');
    return Array.isArray(detail.operations) && detail.operations.find(o =>
      o.id === id && o.kind === 'query' && o.status === 'enabled');
  }
  async function resolvePair() {
    const first = await enabled(EQUIPMENT_OVERVIEW);
    const second = first && await enabled(EQUIPMENT_INTERVALS);
    if (!second) return;
    const run = (op: { parameters?: Array<{ name: string; required?: boolean; enum?: unknown[] }> }) =>
      op.parameters?.find(p => p.name === 'run_id');
    const from = first.parameters?.find((p: { name: string; required?: boolean }) => p.name === 'from_minute')?.required ? 0 : undefined;
    return { overview: first.id, intervals: second.id, from, scope: equipmentRunScope(run(first), run(second)) };
  }
  // 总览加状态区间能给出当前状态，优先使用；读不完整时退回清单，状态如实留空
  let query: { id: string } | false;
  let pair: Awaited<ReturnType<typeof resolvePair>>;
  try {
    query = await enabled(EQUIPMENT_LIST);
    pair = await resolvePair();
  } catch {
    return finish('无法核对设备查询权限，请检查来源后重试。');
  }
  const fallback = query || observe;
  let stateGap = ''; // 状态没读出来的原因，随清单一起告诉用户
  if (pair?.scope) {
    const { overview, intervals, from, scope } = pair;
    const snapshot = await readEquipmentSnapshot((contract, args, purpose) =>
      read('world_query', { operation: contract === EQUIPMENT_OVERVIEW ? overview : intervals,
        arguments_json: JSON.stringify(args) }, purpose), scope, from);
    if (!('error' in snapshot))
      return render(snapshot.rows, true, snapshot.source || world_id, '运行第 ' + snapshot.minute + ' 分钟', false, snapshot.unverified);
    if (!fallback) return finish(snapshot.error);
    stateGap = '当前状态未能读取：' + snapshot.error;
  } else if (!fallback) {
    return finish(pair
      ? '无法确认唯一可信的运行标识 run_id，请管理员核对绑定与两项查询的来源契约。'
      : '绑定来源未提供完整的设备清单或总览与状态区间查询，请核对只读权限。');
  }
  const result = query
    ? await read('world_query', { operation: query.id, arguments_json: '{}' }, '读取设备清单')
    : await read('world_observe', { object_type: observe.object_type, limit: 50 }, '读取设备列表');
  if (!result.ok) return failed(result.code);
  const records = query ? (result.data as Record<string, unknown> | undefined)?.equipment : result.objects;
  if (!Array.isArray(records) || records.some(r => !r || typeof r !== 'object' || (!query && !r.state)))
    return finish('设备服务未返回可识别的清单，请检查接口字段。');
  const observed = records[0]?.observed_at;
  const time = result.as_of || (observed && records.every(r => r.observed_at === observed) ? observed : undefined);
  return render(records, !!query, String(result.source || world_id), time, !!result.truncated, !!result.maturity);

  function render(records: Record<string, unknown>[], direct: boolean, source: string, time: unknown, truncated: boolean, unverified: boolean) {
    if (!records.length) return finish(truncated ? '设备清单被截断，无法确认数量。' : '本次查询返回 0 条设备记录，请核对来源和范围。');
    const rows = records.map(r => {
      const state = direct ? r : r.state as Record<string, unknown>;
      return {
        设备编号: field(direct ? state : r, direct ? ['equipment_id', 'id'] : ['id']),
        设备名称: field(state, ['equipment_name', 'device_name', 'name', 'label']),
        当前状态: field(state, ['current_status', 'status', 'current_state', 'state']),
        所属产线: field(state, ['production_line_name', 'line_name', 'production_line', 'line', 'line_id']),
      };
    });
    const columns = ['设备名称', '当前状态', '所属产线'];
    if (rows.some(r => r.设备名称 === '未提供')) columns.unshift('设备编号');
    emit({ type: 'a2ui_surface', surface: { surfaceId: 'devices_' + Date.now(), components: [
      { id: 'devices', kind: 'table', title: '设备列表', columns, rows },
    ] } });
    return finish('来源：' + source + '。本次读取 ' + rows.length + ' 条' +
      (truncated ? '（结果已截断）' : '') + '。' + (time ? '数据时间：' + time + '。' : '来源未提供数据时间。') +
      (unverified ? '该来源尚未通过验证。' : '') + stateGap + '缺失字段标为“未提供”。可选择「加入工作桌面」保存到草稿。');
  }
}
