/**
 * World Protocol 一致性检查：对任意"世界服务"（stdio MCP 子进程）逐条验证它是否遵守 docs/WORLD_PROTOCOL.md。
 * 给两类人用：
 *  - 世界服务的实现方（如 MOM-MCP）：自测实现是否合规；
 *  - AgentPod：接入新服务前先跑一遍，不合规的不接。
 * 检查只读，不调用任何写入类工具。
 */
import { WorldError } from './errors.ts';
import { McpWorldClient } from './protocolClient.ts';
import type { McpToolCaller } from './mcpCommon.ts';
import { ACCESS_RANK, type CardOperation, type QueryParameter, type WorldCapabilities } from './types.ts';
import { cardWarnings, DEFAULT_QUERY_MAX_LENGTH } from './validate.ts';
import { EVIDENCE_CONTRACT } from './evidence.ts';
import { WORLD_EVIDENCE_TOOLS, WORLD_PROTOCOL_TOOLS, WORLD_WRITE_TOOLS } from './wire.ts';

export type CheckStatus = 'pass' | 'fail' | 'warn' | 'skip';
export interface CheckResult {
  id: string;
  title: string;
  status: CheckStatus;
  detail?: string;
}
export interface ConformanceReport {
  ok: boolean; // 没有 fail 即为 ok（warn 不算失败）
  checks: CheckResult[];
  /** 连通、工具验证、能力可用分开记录；旧客户端可以忽略 */
  stages?: {
    connectivity: 'pass' | 'fail';
    toolVerification: 'pass' | 'fail' | 'skip';
    capabilityAvailability: 'available' | 'unavailable';
  };
}

const MAX_PAGES = 1000;

/**
 * 给一个参数造一个"类型合法"的占位值（用于探测服务端的参数校验）。
 * 只用于被服务端拒绝或查无此物的探测，不代表任何真实业务值。
 */
function placeholder(p: QueryParameter): string | number | boolean | string[] {
  if (p.type === 'array') return ['__probe__'];
  if (p.enum?.length) return p.enum[0];
  if (p.type === 'integer' || p.type === 'number') return Math.min(Math.max(1, p.minValue ?? 1), p.maxValue ?? Infinity);
  if (p.type === 'boolean') return true;
  return '__probe__'.slice(0, p.maxLength ?? DEFAULT_QUERY_MAX_LENGTH);
}
const requiredArgs = (op: CardOperation): Record<string, string | number | boolean | string[]> =>
  Object.fromEntries((op.parameters ?? []).filter((p) => p.required).map((p) => [p.name, placeholder(p)]));

/**
 * 直接从 describe 的原始回包里读证据包声明：客户端还不使用这项能力，解码后的卡片里没有它。
 * 没有声明或契约名不认识时返回 null，按“不支持”处理。
 */
async function declaredEvidence(caller: McpToolCaller): Promise<Record<string, unknown> | null> {
  const raw = (await caller.callTool(WORLD_PROTOCOL_TOOLS.describe, {})) as { capabilities?: { evidence?: unknown } } | null;
  const e = raw?.capabilities?.evidence;
  return typeof e === 'object' && e !== null && (e as Record<string, unknown>).contract === EVIDENCE_CONTRACT
    ? (e as Record<string, unknown>)
    : null;
}

/** 协议允许的"拒绝"类错误码：这些都算服务端正确地拒绝了请求。 */
const isRefusal = (e: unknown, ...codes: string[]): boolean => e instanceof WorldError && codes.includes(e.code);

export async function runConformance(caller: McpToolCaller): Promise<ConformanceReport> {
  const client = new McpWorldClient(caller);
  const checks: CheckResult[] = [];
  const add = (id: string, title: string, status: CheckStatus, detail?: string) =>
    checks.push({ id, title, status, ...(detail ? { detail } : {}) });
  /** 跑一项检查：函数返回字符串表示 warn 说明，抛异常表示 fail */
  const check = async (id: string, title: string, fn: () => Promise<string | void>) => {
    try {
      const warn = await fn();
      add(id, title, warn ? 'warn' : 'pass', warn || undefined);
    } catch (e) {
      add(id, title, 'fail', e instanceof Error ? e.message : String(e));
    }
  };

  // C01 握手：describe 合法
  let caps: WorldCapabilities | null = null;
  /** v1.1 卡片本身不合格时：基础能力仍照常检查，卡片问题留给 C10 单独报告 */
  let cardError: string | null = null;
  await check('C01', 'world.describe 返回合法的能力声明与受支持的协议版本', async () => {
    try {
      caps = await client.capabilities();
    } catch (e) {
      if (!(e instanceof WorldError) || e.code !== 'INVALID_SOURCE_RESPONSE') throw e;
      // 可能是基础能力坏了，也可能只是卡片坏了：忽略卡片再试一次
      caps = await client.capabilities({ ignoreCard: true }); // 仍失败就是基础能力的问题，向外抛 → C01 失败
      cardError = e.message;
    }
  });
  if (!caps) {
    return { ok: false, checks: [...checks, { id: 'C02+', title: '后续检查', status: 'skip', detail: '握手失败，无法继续' }] };
  }
  const c: WorldCapabilities = caps;
  const evented = ACCESS_RANK[c.accessMode] >= ACCESS_RANK.evented;

  // C02 对每个声明的对象类型 observe：合法、类型一致、limit 生效
  await check('C02', 'world.observe 对每个声明的对象类型返回合法结果，类型一致，limit 生效', async () => {
    if (c.objectTypes.length === 0) return '未声明 object_types，无法逐类型检查';
    for (const type of c.objectTypes) {
      const r = await client.observe({ selection: { type }, limit: 1 });
      if (r.objects.length > 1) throw new Error(`类型 ${type}：limit=1 却返回 ${r.objects.length} 个对象`);
      for (const o of r.objects) {
        if (o.ref.type !== type) throw new Error(`类型 ${type}：返回了其他类型的对象 ${o.ref.type}`);
      }
    }
  });

  // C03 未声明的对象类型必须被拒绝
  await check('C03', '未声明的对象类型被拒绝（UNSUPPORTED_CAPABILITY 或 INVALID_ARGUMENT）', async () => {
    try {
      await client.observe({ selection: { type: '__no_such_type__' } });
    } catch (e) {
      if (isRefusal(e, 'UNSUPPORTED_CAPABILITY', 'INVALID_ARGUMENT')) return;
      throw e;
    }
    throw new Error('未声明的对象类型竟然读取成功');
  });

  if (evented) {
    // C04 observe 给出可续读游标；C05 翻页读完；C06 重放一致
    let start: string | null = null;
    await check('C04', 'evented 世界的 observe 返回非空 cursor', async () => {
      const type = c.objectTypes[0] ?? '';
      start = (await client.observe({ selection: { type } })).cursor;
      if (!start) throw new Error('cursor 为 null：evented 世界必须给出可续读游标');
    });

    const readAll = async (from: string) => {
      const ids: string[] = [];
      let cursor = from;
      for (let i = 0; i < MAX_PAGES; i++) {
        const p = await client.subscribe!({ cursor, limit: 2 });
        if (!p.nextCursor) throw new Error('next_cursor 为空');
        for (const e of p.events) ids.push(e.id);
        if (p.events.length === 0) return { ids, last: p.nextCursor, cursorOnEmpty: p.nextCursor, from: cursor };
        cursor = p.nextCursor;
      }
      throw new Error(`翻了 ${MAX_PAGES} 页仍有事件，疑似游标不前进`);
    };

    if (start) {
      const s0: string = start;
      let first: string[] = [];
      await check('C05', 'world.subscribe 分页读完：事件 id 唯一，每页（含空页）都返回 next_cursor', async () => {
        const r = await readAll(s0);
        first = r.ids;
        if (new Set(r.ids).size !== r.ids.length) throw new Error('出现重复的事件 id（同一次续读内不应重复）');
        if (r.ids.length === 0) return '从快照游标起没有事件，无法验证翻页；请在有后续事件的状态下复测';
      });
      await check('C06', '重放：从同一游标再读一遍，已读到的事件 id 与顺序不变', async () => {
        const again = await readAll(s0);
        const n = Math.min(first.length, again.ids.length);
        for (let i = 0; i < n; i++) if (first[i] !== again.ids[i]) throw new Error(`第 ${i + 1} 个事件 id 不一致`);
        if (again.ids.length < first.length) throw new Error('重放读到的事件比第一次少（事件被丢弃或游标不稳定）');
        if (again.ids.length > first.length) return '重放读到更多事件（世界在两次读取之间有新事件，属正常）';
      });
    } else {
      add('C05', 'world.subscribe 分页读完', 'skip', '没有可用游标');
      add('C06', '重放一致', 'skip', '没有可用游标');
    }

    await check('C07', '无效游标被拒绝（CURSOR_EXPIRED 或 INVALID_ARGUMENT），不得当作成功', async () => {
      try {
        await client.subscribe!({ cursor: '__not_a_cursor__' });
      } catch (e) {
        if (isRefusal(e, 'CURSOR_EXPIRED', 'INVALID_ARGUMENT')) return;
        throw e;
      }
      throw new Error('无效游标竟然读取成功');
    });
  } else {
    await check('C08', '非 evented 世界的 world.subscribe 返回 UNSUPPORTED_CAPABILITY', async () => {
      try {
        await client.subscribe!({ cursor: 'x' });
      } catch (e) {
        if (isRefusal(e, 'UNSUPPORTED_CAPABILITY')) return;
        throw e;
      }
      throw new Error('只读世界竟然接受了订阅');
    });
  }

  // C09 非 writable 世界不得暴露写类协议工具
  if (!caller.listTools) {
    add('C09', '非 writable 世界不暴露 world.propose / execute / confirm', 'skip', '传输不支持 tools/list');
  } else if (c.accessMode === 'writable') {
    add('C09', '非 writable 世界不暴露 world.propose / execute / confirm', 'skip', '世界声明为 writable');
  } else {
    await check('C09', '非 writable 世界不暴露 world.propose / execute / confirm', async () => {
      const names = await caller.listTools!();
      const leaked = names.filter((n) => WORLD_WRITE_TOOLS.includes(n));
      if (leaked.length) throw new Error(`未声明 writable 却暴露了：${leaked.join(', ')}`);
    });
  }

  // ───── v1.1 能力卡片（只对声明了 card_version "1.1" 的世界生效；基础卡片的世界不受影响）─────
  const card = c.card;
  if (cardError !== null) {
    add('C10', '卡片通过结构校验', 'fail', cardError);
  } else if (!card) {
    add('C10', '卡片通过结构校验', 'skip', '未声明 card_version "1.1"，按基础卡片处理');
  } else {
    // 结构校验已在 describe 解码时做过（失败会走上面的 cardError），这里只报告软问题
    await check('C10', '卡片通过结构校验', async () => {
      const w = cardWarnings(card);
      if (w.length) return w.join('；');
    });
  }

  if (card) {
    // C11 旧字段与操作清单一致：启用的读取操作所涉对象类型 == object_types
    await check('C11', 'object_types 与卡片里可用的 observe 操作所涉对象类型一致', async () => {
      if (c.objectTypes.length === 0) return 'object_types 为空（不限定），无法核对一致性';
      const fromOps = new Set(card.operations.filter((o) => o.kind === 'observe' && o.status !== 'not_connected').map((o) => o.objectType as string));
      const declared = new Set(c.objectTypes);
      const onlyOps = [...fromOps].filter((t) => !declared.has(t));
      const onlyDeclared = [...declared].filter((t) => !fromOps.has(t));
      if (onlyOps.length) throw new Error(`操作清单里有、object_types 里没有：${onlyOps.join(', ')}`);
      if (onlyDeclared.length) throw new Error(`object_types 里有、却没有可用的 observe 操作：${onlyDeclared.join(', ')}`);
    });

    // C12 not_connected 的 observe 操作：服务端自己也必须拒绝（客户端预拦截只是第二道）
    const notConnected = card.operations.filter((o) => o.kind === 'observe' && o.status === 'not_connected');
    if (notConnected.length === 0) {
      add('C12', '对 not_connected 的操作发起读取，服务端返回 UNSUPPORTED_CAPABILITY', 'skip', '卡片里没有 not_connected 的 observe 操作');
    } else {
      await check('C12', '对 not_connected 的操作发起读取，服务端返回 UNSUPPORTED_CAPABILITY', async () => {
        for (const o of notConnected) {
          try {
            await client.observe({ selection: { type: o.objectType as string, ...(o.mode === 'get' ? { id: '__probe__' } : {}) }, limit: 1 });
          } catch (e) {
            if (isRefusal(e, 'UNSUPPORTED_CAPABILITY')) continue;
            throw new Error(`操作 ${o.id}：期望 UNSUPPORTED_CAPABILITY，实际 ${e instanceof WorldError ? e.code : String(e)}`);
          }
          throw new Error(`操作 ${o.id} 声明 not_connected，服务端却读取成功`);
        }
      });
    }

    // C13 世界没变时 card_revision 稳定（否则客户端会反复提示"卡片变了"）
    await check('C13', '连续两次 describe，card_revision 不变', async () => {
      const again = (await client.capabilities()).card;
      if (!again) throw new Error('第二次 describe 没有返回卡片');
      if (again.cardRevision !== card.cardRevision) throw new Error(`card_revision 变了：${card.cardRevision} → ${again.cardRevision}`);
    });

    // C14 标识符要落在真实字段上：标识符声明的字段应出现在对应对象类型的某项操作的 fields 里
    await check('C14', '标识符声明的字段出现在对应对象类型的操作字段说明里', async () => {
      const missing: string[] = [];
      for (const i of card.identifiers) {
        for (const t of i.objectTypes) {
          const ops = card.operations.filter((o) => o.kind === 'observe' && o.objectType === t && o.fields);
          if (ops.length && !ops.some((o) => o.fields!.some((f) => f.name === i.field))) missing.push(`${i.kind}@${t}`);
        }
      }
      if (missing.length) throw new Error(`字段说明里找不到标识符字段：${missing.join(', ')}`);
    });
  }

  // ───── v1.2 命名查询（只对声明了 card_version "1.2" 的世界生效；只发会被拒绝的探测或无副作用的只读调用）─────
  if (card?.cardVersion === '1.2') {
    const queries = card.operations.filter((o) => o.kind === 'query');
    const enabled = queries.filter((o) => o.status === 'enabled');
    const queryClient = client as McpWorldClient;
    /** 发一次 world.query，返回它抛出的错误码（成功返回 'OK'） */
    const attempt = async (operation: string, args: Record<string, string | number | boolean | string[]>): Promise<string> => {
      try {
        await queryClient.query({ operation, arguments: args });
        return 'OK';
      } catch (e) {
        return e instanceof WorldError ? e.code : `异常：${e instanceof Error ? e.message : String(e)}`;
      }
    };

    // C15 query 操作通过结构校验：参数、tool、from 引用、不成环。不合格的操作在解码时被剔除，这里把它们报告出来
    if (queries.length === 0 && !(card.ignoredOperations ?? []).some((o) => o.kind === 'query')) {
      add('C15', 'query 操作通过结构校验', 'skip', '卡片里没有 query 操作');
    } else {
      await check('C15', 'query 操作通过结构校验', async () => {
        const dropped = (card.ignoredOperations ?? []).filter((o) => o.kind === 'query');
        if (dropped.length) throw new Error(dropped.map((o) => `${o.id}：${o.reason ?? '不合格'}`).join('；'));
      });
    }

    // C16 world.query 的拒绝语义：未知操作 → INVALID_ARGUMENT；not_connected → UNSUPPORTED_CAPABILITY
    await check('C16', 'world.query 对未知操作返回 INVALID_ARGUMENT，对 not_connected 的操作返回 UNSUPPORTED_CAPABILITY', async () => {
      const unknown = await attempt('__no_such_operation__', {});
      if (unknown !== 'INVALID_ARGUMENT') throw new Error(`未知操作：期望 INVALID_ARGUMENT，实际 ${unknown}`);
      for (const o of queries.filter((q) => q.status === 'not_connected')) {
        const r = await attempt(o.id, requiredArgs(o));
        if (r !== 'UNSUPPORTED_CAPABILITY') throw new Error(`操作 ${o.id} 声明 not_connected：期望 UNSUPPORTED_CAPABILITY，实际 ${r}`);
      }
    });

    // C17 参数校验：缺必填、多余参数、超长、枚举外取值，服务端都要拒绝。探测值都不会读到真实数据
    if (enabled.length === 0) {
      add('C17', '服务端校验 query 参数（缺必填、多余、超长、枚举外）', 'skip', '没有 enabled 的 query 操作');
    } else {
      await check('C17', '服务端校验 query 参数（缺必填、多余、超长、枚举外）', async () => {
        const problems: string[] = [];
        let probes = 0;
        const expectRefused = async (op: CardOperation, what: string, args: Record<string, string | number | boolean | string[]>) => {
          probes += 1;
          const r = await attempt(op.id, args);
          if (r !== 'INVALID_ARGUMENT') problems.push(`${op.id}：${what}，期望 INVALID_ARGUMENT，实际 ${r}`);
        };
        for (const op of enabled) {
          const base = requiredArgs(op);
          const params = op.parameters ?? [];
          if (params.some((p) => p.required)) await expectRefused(op, '缺必填参数', {});
          await expectRefused(op, '带了未声明的参数', { ...base, __undeclared__: 'x' });
          const str = params.find((p) => p.type === 'string' && !p.enum);
          if (str) await expectRefused(op, `参数 ${str.name} 超长`, { ...base, [str.name]: 'x'.repeat((str.maxLength ?? DEFAULT_QUERY_MAX_LENGTH) + 1) });
          // 卡片声明了数值边界：来源必须真的拒绝越界值（否则卡片在说谎，客户端预拦截也就失去依据）
          const hi = params.find((p) => (p.type === 'integer' || p.type === 'number') && p.maxValue !== undefined && !p.enum);
          if (hi) await expectRefused(op, `参数 ${hi.name} 超出上限`, { ...base, [hi.name]: (hi.maxValue as number) + 1 });
          const lo = params.find((p) => (p.type === 'integer' || p.type === 'number') && p.minValue !== undefined && !p.enum);
          if (lo) await expectRefused(op, `参数 ${lo.name} 低于下限`, { ...base, [lo.name]: (lo.minValue as number) - 1 });
          const en = params.find((p) => p.type === 'string' && p.enum);
          if (en) await expectRefused(op, `参数 ${en.name} 取值在枚举之外`, { ...base, [en.name]: '__not_in_enum__' });
        }
        if (problems.length) throw new Error(problems.slice(0, 5).join('；') + (problems.length > 5 ? `；……共 ${problems.length} 项` : ''));
        if (probes === 0) throw new Error('没有可探测的参数');
      });
    }

    // C18 快照类结果带 as_of、data 是对象。只调用没有必填参数的操作（不去猜业务值）；其余的跳过
    const callable = enabled.filter((o) => !(o.parameters ?? []).some((p) => p.required));
    if (callable.length === 0) {
      add('C18', '快照类 query 结果带 as_of，data 是对象', 'skip', '没有无必填参数的 enabled 操作，无法安全地发起真实调用（见 docs/WORLD_CARD_V1_2.md §8 第 8 项）');
    } else {
      await check('C18', '快照类 query 结果带 as_of，data 是对象', async () => {
        for (const o of callable) {
          let r;
          try {
            r = await queryClient.query({ operation: o.id, arguments: {} });
          } catch (e) {
            // 查无此物是合法结果，只是验证不了：不算失败
            if (isRefusal(e, 'NOT_VISIBLE')) continue;
            throw new Error(`操作 ${o.id}：${e instanceof Error ? e.message : String(e)}`);
          }
          const mode = o.freshness?.mode;
          if ((mode === 'snapshot' || mode === 'periodic') && !r.asOf) throw new Error(`操作 ${o.id} 是 ${mode} 类，结果却没有 as_of`);
        }
      });
    }

    const evidence = await declaredEvidence(caller).catch(() => null);

    // C19 工具清单：只能是四个协议工具、声明后的两个证据包工具，加各 query 操作声明的 tool；声明的 tool 必须存在且带 readOnlyHint: true
    if (!caller.listToolInfos) {
      add('C19', '工具清单只含协议工具和声明过的 query 工具，且都带 readOnlyHint', 'skip', '传输不支持带注解的 tools/list');
    } else {
      await check('C19', '工具清单只含协议工具和声明过的 query 工具，且都带 readOnlyHint', async () => {
        const tools = await caller.listToolInfos!();
        const declared = new Set(queries.flatMap((o) => (o.tool ? [o.tool] : [])));
        const protocol = new Set<string>([WORLD_PROTOCOL_TOOLS.describe, WORLD_PROTOCOL_TOOLS.observe, WORLD_PROTOCOL_TOOLS.subscribe, WORLD_PROTOCOL_TOOLS.query, ...(evidence ? Object.values(WORLD_EVIDENCE_TOOLS) : [])]);
        const problems: string[] = [];
        const extra = tools.filter((t) => !protocol.has(t.name) && !declared.has(t.name));
        if (extra.length) problems.push(`出现未声明的工具：${extra.map((t) => t.name).join(', ')}`);
        for (const name of declared) {
          const t = tools.find((x) => x.name === name);
          if (!t) problems.push(`声明的工具 ${name} 不在工具清单里`);
          else if (t.readOnlyHint !== true) problems.push(`工具 ${name} 没有 readOnlyHint: true`);
        }
        if (queries.length && !tools.some((t) => t.name === WORLD_PROTOCOL_TOOLS.query)) problems.push('声明了 query 操作，却没有 world.query');
        if (problems.length) throw new Error(problems.join('；'));
      });
    }

    // C20、C23 只对声明了证据包的世界检查。C21、C22、C24 需要真实业务参数，这里造不出来，由世界服务自己的测试负责
    if (evidence) {
      await check('C20', '声明证据包的世界带来源实例标识，两个工具齐全且只读，列出的操作都已开放', async () => {
        const problems: string[] = [];
        if (!c.card?.source.instance) problems.push('卡片缺少 source.instance');
        for (const field of ['ttl_seconds', 'max_items', 'max_page_rows']) {
          if (!Number.isInteger(evidence[field]) || (evidence[field] as number) < 1) problems.push(`evidence.${field} 不是正整数`);
        }
        const enabled = new Set(queries.filter((o) => o.status === 'enabled').map((o) => o.id));
        const listed: unknown[] = Array.isArray(evidence.operations) ? evidence.operations : [];
        if (!Array.isArray(evidence.operations)) problems.push('evidence.operations 不是数组');
        for (const id of listed) if (typeof id !== 'string' || !enabled.has(id)) problems.push(`证据包列出了未开放的操作 ${String(id)}`);
        const tools = caller.listToolInfos ? await caller.listToolInfos() : null;
        for (const name of tools ? Object.values(WORLD_EVIDENCE_TOOLS) : []) {
          const t = tools!.find((x) => x.name === name);
          if (!t) problems.push(`缺少工具 ${name}`);
          else if (t.readOnlyHint !== true) problems.push(`工具 ${name} 没有 readOnlyHint: true`);
        }
        if (problems.length) throw new Error(problems.join('；'));
      });
      await check('C23', '未知的证据编号返回 EVIDENCE_EXPIRED', async () => {
        const r = (await caller.callTool(WORLD_EVIDENCE_TOOLS.read, { pack_id: '__probe__', evidence_id: 'E1' })) as { ok?: unknown; code?: unknown } | null;
        if (r?.ok !== false || r.code !== 'EVIDENCE_EXPIRED') throw new Error('没有按约定返回 EVIDENCE_EXPIRED');
      });
    }
  }

  return { ok: checks.every((x) => x.status !== 'fail'), checks };
}

/** 文本报告（命令行输出用）。 */
export function formatReport(r: ConformanceReport): string {
  const mark = { pass: '✓', fail: '✗', warn: '!', skip: '-' } as const;
  const lines = r.checks.map((c) => `${mark[c.status]} ${c.id} ${c.title}${c.detail ? `\n    ${c.detail}` : ''}`);
  const n = (s: CheckStatus) => r.checks.filter((c) => c.status === s).length;
  lines.push('', `${r.ok ? '通过' : '未通过'}：${n('pass')} 项通过，${n('fail')} 项失败，${n('warn')} 项提醒，${n('skip')} 项跳过`);
  return lines.join('\n');
}
