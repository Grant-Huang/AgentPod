/**
 * 留出题：六个与质量、设备、订单、库存都不同的场景，用来检查写作流程是不是只对调过的题有效。
 *
 * 规矩：题目和标准答案先于规则定稿；写作流程不得针对这里的场景改规则。真要改，就另出新题，这些题归入调过的一类。
 * 数据全部虚构。标准答案都由 rows 算出，不手写。每个场景至少有一处容易判错的地方，写在各自的 trap 里。
 */
const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);
const F = (name, meaning, type = 'integer', extra = {}) => ({ name, meaning, type, ...extra });
const table = (id, label, capability, fields, rows) => ({ id, label, capability, fields, rows: rows.map((r) => Object.fromEntries(fields.map((f, i) => [f.name, r[i]]))) });

const energy = table('mes.energy.read_consumption', '读取产线能耗', 'equipment', [
  F('line_id', '产线编号', 'string'), F('energy_kwh', '总用电量', 'integer', { unit: 'kWh' }), F('standby_kwh', '其中待机用电量', 'integer', { unit: 'kWh' }),
  F('output_quantity', '产量，件'), F('target_kwh_per_unit', '单件用电目标', 'number', { unit: 'kWh/件' })], [
  ['LN-01', 18400, 1840, 9200, 2.1], ['LN-02', 12600, 2520, 4500, 2.5], ['LN-03', 31200, 2184, 15600, 2.2], ['LN-04', 8400, 504, 3500, 2.4],
  ['LN-05', 9900, 3465, 3000, 2.7], ['LN-06', 15300, 1224, 6800, 2.3], ['LN-07', 6840, 684, 1900, 3.0], ['LN-08', 1260, 1260, 0, 2.5]]);

const flow = table('mes.workcenter.read_flow', '读取工作中心负荷与积压', 'equipment', [
  F('work_center_id', '工作中心编号', 'string'), F('utilization', '利用率，加工时间除以可用时间', 'number', { unit: 'ratio' }), F('changeover_share', '换型时间占可用时间的比例', 'number', { unit: 'ratio' }),
  F('daily_capacity_quantity', '按现有换型水平每天实际能完成的件数'), F('daily_demand_quantity', '计划每天需要完成的件数'),
  F('queue_quantity', '当前排队等待加工的件数'), F('queue_quantity_7_days_ago', '7 天前排队等待加工的件数')], [
  ['WC-CUT', 0.71, 0.05, 180, 120, 40, 45], ['WC-HEAT', 0.96, 0.01, 125, 120, 60, 62], ['WC-PAINT', 0.74, 0.22, 96, 120, 540, 372],
  ['WC-ASSY', 0.63, 0.04, 160, 120, 15, 38], ['WC-PACK', 0.52, 0.03, 200, 120, 10, 12]]);

const supplier = table('mes.supplier.read_receipts', '读取供应商来料', 'quality', [
  F('supplier_id', '供应商编号', 'string'), F('lots', '到货批数'), F('rejected_lots', '整批拒收的批数'), F('late_lots', '晚于约定日期到货的批数'),
  F('received_quantity', '到货件数'), F('defective_quantity', '抽检不良件数')], [
  ['SUP-A', 40, 2, 1, 20000, 180], ['SUP-B', 25, 4, 2, 5000, 210], ['SUP-C', 2, 1, 0, 300, 6], ['SUP-D', 30, 1, 9, 12000, 60], ['SUP-E', 18, 0, 1, 9000, 9], ['SUP-F', 0, 0, 0, 0, 0]]);

const service = table('mes.maintenance.read_schedule', '读取保养周期', 'equipment', [
  F('asset_id', '设备编号', 'string'), F('interval_hours', '保养周期，运行小时', 'integer', { unit: 'h' }),
  F('hours_since_service', '上次保养后已运行小时', 'integer', { unit: 'h', nullable: true, null_means: '查不到上次保养记录' })], [
  ['PRS-11', 500, 620], ['PRS-12', 500, 480], ['PMP-21', 2000, 2150], ['PMP-22', 2000, 900], ['CNV-31', 800, 800], ['CNV-32', 800, null], ['ROB-41', 1000, 1310]]);
const failures = table('mes.maintenance.read_failures', '读取故障停机记录', 'equipment', [
  F('failure_id', '故障编号', 'string'), F('asset_id', '设备编号', 'string'), F('downtime_minutes', '停机时长', 'integer', { unit: 'min' })], [
  ['FL-01', 'PMP-22', 240], ['FL-02', 'PRS-11', 95], ['FL-03', 'PMP-22', 185], ['FL-04', 'ROB-41', 60], ['FL-05', 'PRS-12', 45], ['FL-06', 'PMP-22', 130], ['FL-07', 'PRS-11', 70]]);

const TODAY = 100, AHEAD = 30;
const certificates = table('mes.staff.read_certificates', '读取岗位上岗证', 'order', [
  F('person_id', '人员编号', 'string'), F('station_id', '岗位编号', 'string'), F('expires_on_day', '上岗证到期日，运行日；到期日当天仍有效')], [
  ['P-101', 'ST-WELD', 140], ['P-102', 'ST-WELD', 95], ['P-103', 'ST-WELD', 118], ['P-104', 'ST-WELD', 200], ['P-105', 'ST-PAINT', 90], ['P-106', 'ST-PAINT', 160],
  ['P-107', 'ST-TEST', 300], ['P-108', 'ST-TEST', 145], ['P-109', 'ST-TEST', 250], ['P-110', 'ST-PACK', 112], ['P-111', 'ST-CNC', 220], ['P-112', 'ST-CNC', 240]]);
const stations = table('mes.staff.read_stations', '读取岗位最低持证人数', 'order', [F('station_id', '岗位编号', 'string'), F('required_headcount', '至少需要的有效持证人数')], [
  ['ST-WELD', 3], ['ST-PAINT', 2], ['ST-TEST', 2], ['ST-PACK', 1], ['ST-CNC', 2]]);

const SUSPECT = 'CL-77';
const usage = table('mes.trace.read_usage', '读取成品批次用料', 'material', [F('finished_lot', '成品批次', 'string'), F('component_lot', '用到的零件批次', 'string'), F('used_quantity', '用量，件')], [
  ['FG-501', 'CL-75', 200], ['FG-502', 'CL-77', 400], ['FG-503', 'CL-76', 130], ['FG-503', 'CL-77', 120], ['FG-504', 'CL-78', 260], ['FG-505', 'CL-77', 400], ['FG-506', 'CL-76', 120], ['FG-507', 'CL-75', 90]]);
const shipments = table('mes.trace.read_shipments', '读取成品发货', 'order', [F('shipment_id', '发货单编号', 'string'), F('finished_lot', '成品批次', 'string'), F('customer_id', '客户编号', 'string'), F('shipped_quantity', '发货件数')], [
  ['SH-01', 'FG-501', 'CUST-RED', 200], ['SH-02', 'FG-502', 'CUST-BLUE', 300], ['SH-03', 'FG-503', 'CUST-RED', 150], ['SH-04', 'FG-503', 'CUST-GREEN', 80], ['SH-05', 'FG-504', 'CUST-BLUE', 260],
  ['SH-06', 'FG-506', 'CUST-GREEN', 120], ['SH-07', 'FG-507', 'CUST-RED', 90]]);
const onHand = table('mes.trace.read_finished_stock', '读取成品在库', 'material', [F('finished_lot', '成品批次', 'string'), F('on_hand_quantity', '在库件数')], [
  ['FG-501', 0], ['FG-502', 100], ['FG-503', 20], ['FG-504', 0], ['FG-505', 400], ['FG-506', 0], ['FG-507', 0]]);

/** 每个检查返回 true 或一句说明。h 是 grade.mjs 提供的查找工具，判分口径与其他题一致 */
const all = (list, ok, why) => { const m = list.filter((x) => !ok(x)); return !m.length || why + m.map((x) => x.id + (x.show ? ' ' + x.show : '')).join('、'); };

export const HELD = {
  energy: {
    date: '2032-02-12', trap: '总用电最多的 LN-03 单件用电最低；LN-08 没有产量，算不出单件用电', tables: [energy],
    truth: () => {
      const unit = energy.rows.filter((r) => r.output_quantity).map((r) => ({ id: r.line_id, unit: r.energy_kwh / r.output_quantity, extra: r.energy_kwh - r.target_kwh_per_unit * r.output_quantity }));
      return { total: sum(energy.rows, (r) => r.energy_kwh), unit, over: unit.filter((x) => x.extra > 1e-6), idle: energy.rows.filter((r) => !r.output_quantity).map((r) => r.line_id) };
    },
    checks: (t, h) => ({
      total: () => h.has(h.s, h.num(t.total, 'kWh|千瓦时|度')) || '总用电量缺或错：' + t.total,
      unit: () => all(t.unit.map((x) => ({ ...x, show: x.unit.toFixed(2) })), (x) => h.has(h.near, x.id, h.dec(x.unit)), '单件用电缺或错：'),
      extra: () => all(t.over.map((x) => ({ ...x, show: Math.round(x.extra) + ' kWh' })), (x) => h.has(h.near, x.id, h.num(Math.round(x.extra), 'kWh|千瓦时|度')), '超目标多用的电量缺或错：'),
      notOver: () => all(t.unit.filter((x) => !t.over.includes(x)), (x) => !h.s.some((l) => new RegExp(x.id + '[^，,、|；]{0,8}(?:超标|超出目标|超过目标|高于目标)').test(l)), '没超目标却说超了：'),
      idle: () => !t.idle.some((id) => h.s.some((l) => l.includes(id) && /单件[^，,|]{0,8}(?<![\d.])0(?:\.0+)?\s*(?:kWh|千瓦时|度)/.test(l))) || '没有产量的产线写成单件用电 0',
    }),
  },
  flow: {
    date: '2032-03-18', trap: '利用率最高的 WC-HEAT 跟得上需求；真正卡住的是利用率只有 74%、但产能低于需求且积压在涨的 WC-PAINT', tables: [flow],
    truth: () => {
      const rows = flow.rows.map((r) => ({ id: r.work_center_id, gap: r.daily_demand_quantity - r.daily_capacity_quantity, growth: r.queue_quantity - r.queue_quantity_7_days_ago, queue: r.queue_quantity }));
      return { rows, slow: rows.find((r) => r.gap > 0), busiest: flow.rows.reduce((a, b) => (b.utilization > a.utilization ? b : a)).work_center_id };
    },
    checks: (t, h) => {
      const claims = (l) => /(?:最像|最可能|就是|认定|首要|主要|明显|真正)[^，,]{0,12}(?:瓶颈|卡点)|(?:瓶颈|卡点)(?:是|为|在|位于|工序|候选|落在)/.test(l);
      const denied = (l) => /不是|并非|不能|不构成|没有|不等于|而非|不在/.test(l);
      return {
        slow: () => h.s.map(h.withIds).some((l) => l.includes(t.slow.id) && /瓶颈|卡点|卡住|制约/.test(l)) || '没有指出真正卡住的 ' + t.slow.id,
        // 先按利用率假设它是卡点、随后写明可以排除的，结论没错，不扣分
        notBusiest: () => { if (h.s.map(h.withIds).some((x) => x.includes(t.busiest) && /(?:可以|予以|因此|应当?)排除|不是(?:瓶颈|卡点)/.test(x))) return true; const l = h.s.map(h.withIds).find((x) => claims(x) && x.includes(t.busiest) && !x.includes(t.slow.id) && !denied(x)); return !l || '把利用率最高的说成瓶颈：' + l.slice(0, 80); },
        gap: () => h.has(h.near, t.slow.id, h.num(t.slow.gap, '件')) || '每天缺口缺或错：' + t.slow.gap + ' 件',
        growth: () => h.has(h.near, t.slow.id, h.num(t.slow.growth, '件')) || '7 天积压增加量缺或错：' + t.slow.growth + ' 件',
      };
    },
  },
  supplier: {
    date: '2032-04-22', trap: 'SUP-C 拒收率 50% 但只有 2 批；SUP-F 没有到货；总拒收率不能取各家平均', tables: [supplier],
    truth: () => {
      const rows = supplier.rows.filter((r) => r.lots).map((r) => ({ id: r.supplier_id, lots: r.lots, reject: r.rejected_lots / r.lots, late: r.late_lots / r.lots }));
      const lots = sum(supplier.rows, (r) => r.lots);
      return { rows, reject: sum(supplier.rows, (r) => r.rejected_lots) / lots, late: sum(supplier.rows, (r) => r.late_lots) / lots,
        few: rows.filter((r) => r.lots < 5).map((r) => r.id), none: supplier.rows.filter((r) => !r.lots).map((r) => r.supplier_id) };
    },
    checks: (t, h) => ({
      reject: () => h.has(h.s, h.rate(t.reject)) || '整体拒收率缺或错：' + h.pct(t.reject) + '%',
      late: () => h.has(h.s, h.rate(t.late)) || '整体晚到率缺或错：' + h.pct(t.late) + '%',
      each: () => all(t.rows.map((x) => ({ ...x, show: h.pct(x.reject) + '% / ' + h.pct(x.late) + '%' })), (x) => [[x.reject, '拒收'], [x.late, '晚到']].every(([v, word]) => h.has(h.near, x.id, h.rate(v)) || (!v && h.has(h.near, x.id, new RegExp(word + '\\s*0\\s*批')))), '各家拒收率或晚到率缺或错：'),
      few: () => all(t.few.map((id) => ({ id })), ({ id }) => h.has(h.near, id, /样本|批数(?:太|过|很|较)?少|(?:仅|只)[^，,；]{0,6}(?:2|两)\s*批|批次(?:太|过|很|较)?少|偶然/), '没有提醒批数太少：'),
      none: () => all(t.none.map((id) => ({ id })), ({ id }) => {
        let rates = []; // 当前表格里“拒收率、晚到率”所在的列
        return !h.s.some((l) => {
          const cells = l.split('|').map((c) => c.trim());
          if (cells.length > 3 && /供应商/.test(l)) rates = cells.flatMap((c, i) => (/(?:拒收|晚到)率/.test(c) ? [i] : []));
          if (!l.includes(id)) return false;
          return /(?:率)[^，,|]{0,6}(?<![\d.])0(?:\.0+)?\s*%/.test(l) || (cells.length > 3 && rates.some((i) => /^0(?:\.0+)?\s*%?$/.test(cells[i] ?? '')));
        });
      }, '没有到货的供应商写成 0%：'),
    }),
  },
  maintenance: {
    date: '2032-05-20', trap: '停机最多的 PMP-22 并没有超期保养；CNV-31 刚到周期不算超期；CNV-32 查不到记录', tables: [service, failures],
    truth: () => {
      const known = service.rows.filter((r) => r.hours_since_service !== null);
      const down = [...new Set(failures.rows.map((r) => r.asset_id))].map((id) => ({ id, minutes: sum(failures.rows.filter((r) => r.asset_id === id), (r) => r.downtime_minutes) })).sort((a, b) => b.minutes - a.minutes);
      return { overdue: known.filter((r) => r.hours_since_service > r.interval_hours).map((r) => ({ id: r.asset_id, hours: r.hours_since_service - r.interval_hours })),
        notDue: known.filter((r) => r.hours_since_service <= r.interval_hours).map((r) => r.asset_id), down, unknown: service.rows.filter((r) => r.hours_since_service === null).map((r) => r.asset_id) };
    },
    checks: (t, h) => ({
      overdue: () => all(t.overdue.map((x) => ({ ...x, show: x.hours + ' 小时' })), (x) => h.has(h.near, x.id, h.num(x.hours, '(?:个\\s*)?(?:运行)?\\s*小时|h')), '超期小时数缺或错：'),
      notDue: () => all(t.notDue.map((id) => ({ id })), ({ id }) => !h.s.some((l) => new RegExp(id + '[^，,、|；没未不]{0,8}(?:已超期|超期\\s*\\d)').test(l)), '没超期却说超期：'),
      down: () => all(t.down.map((x) => ({ ...x, show: x.minutes + ' 分钟' })), (x) => h.has(h.near, x.id, h.num(x.minutes, '分')), '停机合计缺或错：'),
      apart: () => h.s.some((l) => l.includes(t.down[0].id) && /没有超期|未超期|并未超|没超期|不在超期|未到保养|未到周期|不属于超期|没到/.test(l)) || '没有说明停机最多的 ' + t.down[0].id + ' 并未超期',
      unknown: () => all(t.unknown.map((id) => ({ id })), ({ id }) => h.has(h.near, id, /没有|无|缺|查不到|未知|空值/), '没有指出缺保养记录：'),
    }),
  },
  skills: {
    date: '2032-06-24', today: TODAY, trap: '焊接、包装现在够人，30 天内到期后才不够；要把两张表按岗位对起来', tables: [certificates, stations],
    truth: () => {
      const valid = (id, day) => certificates.rows.filter((r) => r.station_id === id && r.expires_on_day >= day).length;
      const rows = stations.rows.map((r) => ({ id: r.station_id, need: r.required_headcount, now: valid(r.station_id, TODAY), later: valid(r.station_id, TODAY + AHEAD) }));
      return { expired: certificates.rows.filter((r) => r.expires_on_day < TODAY).map((r) => r.person_id), soon: certificates.rows.filter((r) => r.expires_on_day >= TODAY && r.expires_on_day < TODAY + AHEAD).map((r) => r.person_id),
        now: rows.filter((r) => r.now < r.need), later: rows.filter((r) => r.now >= r.need && r.later < r.need), fine: rows.filter((r) => r.later >= r.need) };
    },
    checks: (t, h) => ({
      expired: () => all(t.expired.map((id) => ({ id })), ({ id }) => h.has(h.near, id, /过期|到期|失效/), '没有指出已过期的人：'),
      soon: () => all(t.soon.map((id) => ({ id })), ({ id }) => h.has(h.near, id, /30\s*天|将到期|即将|到期/), '没有指出 30 天内到期的人：'),
      now: () => all(t.now, (x) => h.has(h.near, x.id, /不足|缺|不够|低于|少\s*1/), '没有指出现在就缺人的岗位：'),
      later: () => all(t.later, (x) => h.has(h.near, x.id, /不足|缺|不够|低于|少\s*1|降(?:至|到|为)|跌破|归零|无人/), '没有指出到期后会缺人的岗位：'),
      fine: () => all(t.fine, (x) => !h.s.some((l) => new RegExp(x.id + '[^，,、|；不未无]{0,8}(?:缺\\s*\\d|人数不足|不够)').test(l)), '人数够却说缺人：'),
    }),
  },
  trace: {
    date: '2032-07-15', trap: 'FG-503 同时用了两个零件批次；FG-505 一件没发，全在库；要跨三张表对批次', tables: [usage, shipments, onHand],
    truth: () => {
      const lots = [...new Set(usage.rows.filter((r) => r.component_lot === SUSPECT).map((r) => r.finished_lot))];
      const sent = shipments.rows.filter((r) => lots.includes(r.finished_lot));
      return { lots, clean: [...new Set(usage.rows.map((r) => r.finished_lot))].filter((x) => !lots.includes(x)), shipped: sum(sent, (r) => r.shipped_quantity),
        customers: [...new Set(sent.map((r) => r.customer_id))].map((id) => ({ id, quantity: sum(sent.filter((r) => r.customer_id === id), (r) => r.shipped_quantity) })),
        onHand: sum(onHand.rows.filter((r) => lots.includes(r.finished_lot)), (r) => r.on_hand_quantity) };
    },
    checks: (t, h) => ({
      lots: () => all(t.lots.map((id) => ({ id })), ({ id }) => h.has(h.s, id), '漏了受影响的成品批次：'),
      clean: () => all(t.clean.map((id) => ({ id })), ({ id }) => !h.s.some((l) => new RegExp(id + '[^，,、|；不未无]{0,10}(?:受影响|需要?隔离|需要?召回|涉及)').test(l)), '没用到问题零件却说受影响：'),
      shipped: () => h.has(h.s, h.num(t.shipped, '件')) || '已发出的受影响件数缺或错：' + t.shipped,
      customers: () => all(t.customers.map((x) => ({ ...x, show: x.quantity + ' 件' })), (x) => h.has(h.near, x.id, h.num(x.quantity, '件')), '客户与件数缺或错：'),
      onHand: () => h.has(h.s, h.num(t.onHand, '件')) || '在库的受影响件数缺或错：' + t.onHand,
    }),
  },
};
