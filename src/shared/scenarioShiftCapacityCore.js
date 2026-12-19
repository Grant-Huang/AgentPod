/**
 * A2UI `scenario` 组件 · `shift_capacity`（班次稳态产能与人员配置试算）的确定性计算内核。
 * ES Module，零外部依赖。
 *
 * 设计约束（与 a2uiStatsCore.js 同一套做法）：
 *  - `createShiftCapacityEngine()` 必须 100% 自包含（不得引用模块级变量或外部导入），
 *    这样它既能被会话报告 / 服务端直接调用，也能经 `.toString()` 原样注入受控 G-UI iframe 沙箱，
 *    保证两端用同一份计算、同一个模型版本，结果逐位一致。
 *  - 纯函数、无副作用、无网络、无时钟：相同快照 + 相同参数 + 相同模型版本 → 相同结果。
 *    试算只读，不会写人员排班、设备日历或 MES。
 *
 * 模型边界（必须随结果一并展示，见 result.evidence.assumptions）：
 *  这是「固定班次 + 串行工序」的**稳态**产能估算。空线开工、工序间堵塞、批量转运、
 *  开线在制品等瞬态过程不在模型内，需要另外的有限班次模型。
 *
 * 取整口径（统一定义）：每道工序的产能 = floor(有效产出量)，整线产能 = 各工序产能的最小值，
 * 需求差额 = 需求量 − 整线产能（正数为缺口，负数为富余）。
 */

export function createShiftCapacityEngine() {
  var MODEL_VERSION = 'shift_capacity@1.1.0';
  var EPS = 1e-9;
  /** 人数池展开后的人员总数上限：防止一份快照把引擎拖慢 */
  var MAX_POOL_PEOPLE = 500;
  /** 这些扣减类型算「停机」：计划内要用却落在这些时段里，属于不可行；休息 / 换型只是扣减，不算冲突 */
  var DOWNTIME_KINDS = ['outage', 'planned_downtime', 'breakdown'];

  // ───────────────────────── 通用小工具 ─────────────────────────

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }
  function isNonNegInt(v) {
    return isNum(v) && v >= 0 && Math.floor(v) === v;
  }
  function round6(v) {
    return Math.round(v * 1e6) / 1e6;
  }

  /** 稳定序列化（键排序），用于摘要；不依赖 JSON.stringify 的键顺序 */
  function stableStringify(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v);
    if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
    var keys = Object.keys(v).sort();
    var parts = [];
    for (var i = 0; i < keys.length; i++) {
      if (v[keys[i]] === undefined) continue;
      parts.push(JSON.stringify(keys[i]) + ':' + stableStringify(v[keys[i]]));
    }
    return '{' + parts.join(',') + '}';
  }

  /** cyrb53：53 位非加密摘要，仅用于「输入是否变化」的指纹，不用于安全 */
  function digest(str) {
    var h1 = 0xdeadbeef;
    var h2 = 0x41c6ce57;
    for (var i = 0; i < str.length; i++) {
      var ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    var n = 4294967296 * (2097151 & h2) + (h1 >>> 0);
    return n.toString(16);
  }

  // ───────────────────────── 时间与区间 ─────────────────────────

  var ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

  /** 带时区偏移的 ISO 字符串 → 毫秒；没有偏移的字符串不接受（站点时区必须显式） */
  function parseIso(s) {
    if (typeof s !== 'string' || !ISO_WITH_OFFSET.test(s.trim())) return NaN;
    return Date.parse(s.trim());
  }

  /** 数字 = 距班次开始的分钟数；字符串 = 带偏移的 ISO 时刻 */
  function toMin(v, shiftStartMs) {
    if (isNum(v)) return v;
    var ms = parseIso(v);
    return isNaN(ms) ? NaN : (ms - shiftStartMs) / 60000;
  }

  function normalizeIntervals(list) {
    var xs = [];
    for (var i = 0; i < list.length; i++) if (list[i][1] > list[i][0]) xs.push([list[i][0], list[i][1]]);
    xs.sort(function (a, b) {
      return a[0] - b[0] || a[1] - b[1];
    });
    var out = [];
    for (var j = 0; j < xs.length; j++) {
      var last = out[out.length - 1];
      if (last && xs[j][0] <= last[1]) last[1] = Math.max(last[1], xs[j][1]);
      else out.push([xs[j][0], xs[j][1]]);
    }
    return out;
  }
  function clipIntervals(list, lo, hi) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var s = Math.max(list[i][0], lo);
      var e = Math.min(list[i][1], hi);
      if (e > s) out.push([s, e]);
    }
    return out;
  }
  function lengthOf(list) {
    var n = 0;
    for (var i = 0; i < list.length; i++) n += list[i][1] - list[i][0];
    return n;
  }
  /** a 减去 b（二者都已归一化）。重叠的扣减在 b 里已合并，所以每段时间只会扣一次 */
  function subtractIntervals(a, b) {
    var out = [];
    for (var i = 0; i < a.length; i++) {
      var cur = a[i][0];
      var end = a[i][1];
      for (var j = 0; j < b.length; j++) {
        if (b[j][1] <= cur || b[j][0] >= end) continue;
        if (b[j][0] > cur) out.push([cur, b[j][0]]);
        cur = Math.max(cur, b[j][1]);
      }
      if (cur < end) out.push([cur, end]);
    }
    return out;
  }
  function intersectIntervals(a, b) {
    var out = [];
    for (var i = 0; i < a.length; i++) {
      for (var j = 0; j < b.length; j++) {
        var s = Math.max(a[i][0], b[j][0]);
        var e = Math.min(a[i][1], b[j][1]);
        if (e > s) out.push([s, e]);
      }
    }
    return normalizeIntervals(out);
  }

  /** 优先原样保留来源端点。跨偏移的内部时刻仅表示绝对 UTC 时刻。 */
  function fmtWindow(win, shiftStartMs, shift) {
    function offsetOf(iso) {
      var match = typeof iso === 'string' ? iso.trim().match(/(Z|[+-]\d{2}:?\d{2})$/i) : null;
      if (!match) return null;
      var value = match[1].toUpperCase();
      if (value === '+00:00' || value === '+0000') return 'Z';
      return /^[+-]\d{4}$/.test(value) ? value.slice(0, 3) + ':' + value.slice(3) : value;
    }
    var endMs = Date.parse(shift.end);
    var startOffset = offsetOf(shift.start);
    var endOffset = offsetOf(shift.end);
    function f(m) {
      var ms = shiftStartMs + m * 60000;
      if (ms === shiftStartMs && startOffset) return shift.start;
      if (ms === endMs && endOffset) return shift.end;
      var offset = startOffset === endOffset ? startOffset : null;
      if (!offset || offset === 'Z') return new Date(ms).toISOString();
      var sign = offset.charAt(0) === '-' ? -1 : 1;
      var hm = offset.slice(1).split(':');
      var minutes = sign * (Number(hm[0]) * 60 + Number(hm[1] || 0));
      if (!isFinite(minutes)) return new Date(ms).toISOString();
      var local = new Date(ms + minutes * 60000);
      var y = local.getUTCFullYear();
      var mo = String(local.getUTCMonth() + 1).padStart(2, '0');
      var d = String(local.getUTCDate()).padStart(2, '0');
      var h = String(local.getUTCHours()).padStart(2, '0');
      var mi = String(local.getUTCMinutes()).padStart(2, '0');
      var s = String(local.getUTCSeconds()).padStart(2, '0');
      return y + '-' + mo + '-' + d + 'T' + h + ':' + mi + ':' + s + offset;
    }
    return { start: f(win[0]), end: f(win[1]) };
  }

  // ───────────────────────── 单位 ─────────────────────────

  var CYCLE_UNITS = {
    'min/unit': 1, 'min/件': 1, '分钟/件': 1, '分/件': 1, 'min/pcs': 1,
    'sec/unit': 1 / 60, 'sec/件': 1 / 60, 's/件': 1 / 60, '秒/件': 1 / 60, 'sec/pcs': 1 / 60,
  };
  var LABOR_UNITS = {
    'person-min/unit': 1, '人分钟/件': 1, '人·分钟/件': 1, '人分/件': 1, 'person-min/pcs': 1,
    'person-sec/unit': 1 / 60, '人秒/件': 1 / 60, 'person-sec/pcs': 1 / 60,
  };
  /** 读「带单位的数值」→ { minutes } | { missing:true } | { error } */
  function readQuantity(q, table) {
    if (q === undefined || q === null || q.value === undefined || q.value === null) return { missing: true };
    if (!isNum(q.value) || q.value <= 0) return { error: '数值必须是大于 0 的有限数字' };
    var unit = typeof q.unit === 'string' ? q.unit.trim().toLowerCase() : '';
    if (!unit) return { error: '缺少单位' };
    var k = table[unit];
    if (k === undefined) return { error: '单位「' + q.unit + '」不受支持' };
    return { minutes: q.value * k };
  }

  // ───────────────────────── 资源日历 ─────────────────────────

  /**
   * 资源在班次窗口内的有效区间 = 可用时段 − 扣减时段（重叠扣减只扣一次）。
   * 没有声明可用时段，就按整个班次窗口可用。
   */
  function resourceTimeline(cal, windowMin, shiftStartMs, errors, path) {
    var avail = [[0, windowMin]];
    var deductions = [];
    var downtime = [];
    function readList(list, sink, label) {
      if (list === undefined || list === null) return;
      if (!Array.isArray(list)) {
        errors.push({ path: path + '.' + label, message: '必须是数组' });
        return;
      }
      for (var i = 0; i < list.length; i++) {
        var s = toMin(list[i] && list[i].start, shiftStartMs);
        var e = toMin(list[i] && list[i].end, shiftStartMs);
        if (isNaN(s) || isNaN(e) || e <= s) {
          errors.push({ path: path + '.' + label + '[' + i + ']', message: '时间窗无效：起止必须是班次分钟偏移或带时区偏移的 ISO 时刻，且止晚于起' });
          continue;
        }
        sink.push({ win: [s, e], kind: list[i].kind || '', reason: list[i].reason || '' });
      }
    }
    var availList = [];
    var dedList = [];
    if (cal) {
      readList(cal.available, availList, 'available');
      readList(cal.deductions, dedList, 'deductions');
      if (Array.isArray(cal.available)) avail = clipIntervals(normalizeIntervals(availList.map(function (x) { return x.win; })), 0, windowMin);
    }
    for (var i = 0; i < dedList.length; i++) {
      deductions.push(dedList[i].win);
      if (DOWNTIME_KINDS.indexOf(dedList[i].kind) >= 0) downtime.push(dedList[i]);
    }
    var ded = clipIntervals(normalizeIntervals(deductions), 0, windowMin);
    var valid = subtractIntervals(normalizeIntervals(avail), ded);
    return {
      intervals: valid,
      validMinutes: lengthOf(valid),
      deductedMinutes: lengthOf(intersectIntervals(normalizeIntervals(avail), ded)),
      downtime: downtime,
    };
  }

  // ───────────────────────── 人员匹配 ─────────────────────────

  /**
   * 按「每道工序要几个人」给工序分配具体人员：二分图最大匹配（增广路），
   * 候选 = 资格明确包含该工序，或资格数据缺失（此时只能标「无法核验」）的人。
   * 全部按 id 排序，结果确定。返回 { assigned: {pid: [personIds]}, short: {pid: 缺口数} }
   */
  function matchPeople(slotsByProcess, processOrder, roster, skillOf) {
    var persons = roster.slice().sort(function (a, b) {
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    var owner = {}; // personId -> processId
    var assigned = {};
    var slots = [];
    for (var i = 0; i < processOrder.length; i++) {
      var pid = processOrder[i];
      assigned[pid] = [];
      for (var k = 0; k < (slotsByProcess[pid] || 0); k++) slots.push({ pid: pid, id: pid + '#' + k });
    }
    function candidates(pid) {
      var out = [];
      for (var p = 0; p < persons.length; p++) {
        var sk = skillOf(persons[p], pid);
        if (sk !== 'no') out.push(persons[p].id);
      }
      return out;
    }
    var slotOwner = {}; // personId -> slot id
    function tryAssign(slot, seen) {
      var cands = candidates(slot.pid);
      for (var c = 0; c < cands.length; c++) {
        var pr = cands[c];
        if (seen[pr]) continue;
        seen[pr] = true;
        if (slotOwner[pr] === undefined) {
          slotOwner[pr] = slot.id;
          return true;
        }
        var other = null;
        for (var s = 0; s < slots.length; s++) if (slots[s].id === slotOwner[pr]) other = slots[s];
        if (other && tryAssign(other, seen)) {
          slotOwner[pr] = slot.id;
          return true;
        }
      }
      return false;
    }
    var short = {};
    for (var s2 = 0; s2 < slots.length; s2++) {
      if (!tryAssign(slots[s2], {})) short[slots[s2].pid] = (short[slots[s2].pid] || 0) + 1;
    }
    Object.keys(slotOwner).forEach(function (personId) {
      var slotId = slotOwner[personId];
      owner[personId] = slotId.slice(0, slotId.lastIndexOf('#'));
    });
    persons.forEach(function (p) {
      if (owner[p.id] !== undefined) assigned[owner[p.id]].push(p.id);
    });
    return { assigned: assigned, short: short };
  }

  // ───────────────────────── 主计算 ─────────────────────────

  /**
   * 计算一份班次稳态产能结果。
   * @param snapshot 基线事实快照（见 docs/A2UI_SCENARIO_GUIDE.md 的字段表）
   * @param params   参数草案：{ processes:{[id]:{headcount,enabledDevices?,overtimeMinutes?}}, demandQuantity?, assignments?, deviceUse? }
   */
  function computeShiftCapacity(snapshot, params) {
    var errors = [];
    var constraints = [];
    var assumptions = [
      '稳态估算：固定班次、串行工序；空线开工、工序间堵塞、批量转运与开线在制品等瞬态过程不在模型内。',
      '取整口径：各工序产能向下取整到整件，整线产能取各工序最小值。',
    ];
    var snap = snapshot || {};
    var prm = params || {};

    function err(path, message) {
      errors.push({ path: path, message: message });
    }

    // —— 班次窗口 ——
    var shift = snap.shift || {};
    var shiftStartMs = parseIso(shift.start);
    var shiftEndMs = parseIso(shift.end);
    if (isNaN(shiftStartMs) || isNaN(shiftEndMs) || shiftEndMs <= shiftStartMs) {
      err('shift', '班次起止必须是带时区偏移的 ISO 时刻（如 2026-12-14T08:00:00+08:00），且结束晚于开始');
      shiftStartMs = 0;
      shiftEndMs = 0;
    }
    var windowMin = (shiftEndMs - shiftStartMs) / 60000;
    if (!shift.timezone) err('shift.timezone', '缺少站点时区');

    // —— 需求 ——
    var demand = snap.demand || {};
    var demandQty = prm.demandQuantity !== undefined ? prm.demandQuantity : demand.quantity;
    if (!isNum(demandQty) || demandQty < 0) err('demand.quantity', '需求量必须是非负有限数字');
    var unit = (snap.product && snap.product.unit) || demand.unit;
    if (!unit) err('demand.unit', '需求量缺少单位');
    if (demand.unit && snap.product && snap.product.unit && demand.unit !== snap.product.unit) {
      err('demand.unit', '需求单位「' + demand.unit + '」与产品计量单位「' + snap.product.unit + '」不一致');
    }

    // —— 资源（设备）——
    var devices = {};
    var deviceList = Array.isArray(snap.devices) ? snap.devices : [];
    deviceList.forEach(function (d, i) {
      if (!d || !d.id) return err('devices[' + i + '].id', '缺少设备 id');
      devices[d.id] = { id: d.id, name: d.name || d.id, tl: resourceTimeline(d.calendar, windowMin, shiftStartMs, errors, 'devices[' + i + '].calendar') };
    });

    // —— 资源（人员）——
    var personnel = snap.personnel || {};
    var rosterRaw = Array.isArray(personnel.roster) ? personnel.roster : null;
    var roster = [];
    var people = {};
    if (rosterRaw) {
      rosterRaw.forEach(function (p, i) {
        if (!p || !p.id) return err('personnel.roster[' + i + '].id', '缺少人员 id');
        var rec = { id: p.id, name: p.name || p.id, skills: Array.isArray(p.skills) ? p.skills.slice() : null, tl: resourceTimeline(p.calendar, windowMin, shiftStartMs, errors, 'personnel.roster[' + i + '].calendar') };
        people[p.id] = rec;
        roster.push(rec);
      });
    }
    // 人数池（班组汇总）：只有「班组、人数、资格集合」，没有姓名。展开成匿名名册条目（id 形如 班组#序号），
    // 这样资格匹配、缺人、无法核验等逻辑和个人名册完全共用一套，不另写第二条路径。
    var poolsRaw = Array.isArray(personnel.pools) ? personnel.pools : null;
    if (poolsRaw) {
      if (rosterRaw === null) rosterRaw = [];
      var poolPeople = 0;
      poolsRaw.forEach(function (pl, i) {
        var path = 'personnel.pools[' + i + ']';
        if (!pl || !pl.id) return err(path + '.id', '缺少班组（人数池）id');
        if (!isNonNegInt(pl.headcount)) return err(path + '.headcount', '班组人数必须是非负整数');
        poolPeople += pl.headcount;
        if (poolPeople > MAX_POOL_PEOPLE) return err(path + '.headcount', '人数池合计超过 ' + MAX_POOL_PEOPLE + ' 人，请按产线或班次拆分快照');
        var poolSkills = Array.isArray(pl.skills) ? pl.skills.slice() : null; // null = 没有资格记录
        var poolTl = resourceTimeline(pl.calendar, windowMin, shiftStartMs, errors, path + '.calendar');
        for (var k = 1; k <= pl.headcount; k++) {
          var memberId = pl.id + '#' + k;
          if (people[memberId]) return err(path + '.id', '班组 id 与其他人员重复：' + pl.id);
          var member = { id: memberId, name: (pl.name || pl.id) + '#' + k, skills: poolSkills, tl: poolTl };
          people[memberId] = member;
          roster.push(member);
        }
      });
      assumptions.push('人员按班组汇总（人数池）建模：没有个人姓名；同一班组的成员视为可互换，班组内个人的排班差异未建模。');
    }
    var defaultTl = resourceTimeline(personnel.defaultCalendar, windowMin, shiftStartMs, errors, 'personnel.defaultCalendar');
    function skillOf(person, pid) {
      if (person.skills === null) return 'unknown'; // 没有资格记录：不能说有，也不能说没有
      return person.skills.indexOf(pid) >= 0 ? 'yes' : 'no';
    }

    // —— 工序 ——
    var processes = Array.isArray(snap.processes) ? snap.processes : [];
    if (!processes.length) err('processes', '至少需要一道工序');
    var order = [];
    var prcById = {};
    processes.forEach(function (p, i) {
      var path = 'processes[' + i + ']';
      if (!p || !p.id) return err(path + '.id', '缺少工序 id');
      if (prcById[p.id]) return err(path + '.id', '工序 id 重复：' + p.id);
      if (p.kind !== 'machine' && p.kind !== 'labor') return err(path + '.kind', 'kind 只能是 machine 或 labor');
      var rec = { id: p.id, name: p.name || p.id, kind: p.kind, raw: p, path: path, missing: [], notes: [] };
      // 效率系数（良率、速度损失等折减）：可选，必须在 (0, 1]；缺省按名义节拍计算，并在假设里明说
      if (p.efficiency !== undefined) {
        if (!(isNum(p.efficiency) && p.efficiency > 0 && p.efficiency <= 1)) err(path + '.efficiency', '效率系数必须在 (0, 1] 之间');
        else rec.efficiency = p.efficiency;
      }
      rec.efficiencySource = typeof p.efficiencySource === 'string' && p.efficiencySource ? p.efficiencySource : null;
      if (p.kind === 'machine') {
        var c = readQuantity(p.cycleTime, CYCLE_UNITS);
        if (c.error) err(path + '.cycleTime', c.error);
        else if (c.missing) rec.missing.push('cycleTime');
        else rec.cycleMin = c.minutes;
        rec.deviceIds = Array.isArray(p.deviceIds) ? p.deviceIds : [];
        if (!rec.deviceIds.length) err(path + '.deviceIds', '设备工序至少需要一台适用设备');
        rec.deviceIds.forEach(function (id) {
          if (!devices[id]) err(path + '.deviceIds', '设备「' + id + '」没有日历记录');
        });
        rec.parallelDevices = p.parallelDevices !== false;
        var dpp = p.devicesPerPerson;
        rec.devicesPerPerson = dpp && isNum(dpp.value) ? dpp.value : 1;
        if (dpp && dpp.value !== undefined && !(isNonNegInt(dpp.value) && dpp.value >= 1)) err(path + '.devicesPerPerson.value', '每人照看设备数必须是正整数');
        rec.attendVerified = !dpp || dpp.value === undefined || dpp.value <= 1 || Boolean(dpp.evidence);
      } else {
        var l = readQuantity(p.laborTime, LABOR_UNITS);
        if (l.error) err(path + '.laborTime', l.error);
        else if (l.missing) rec.missing.push('laborTime');
        else rec.laborMin = l.minutes;
        rec.parallelPeople = p.parallelPeople !== false;
      }
      prcById[p.id] = rec;
      order.push(p.id);
    });

    var nominalOnly = order.filter(function (pid) { return prcById[pid].efficiency === undefined; });
    if (nominalOnly.length) {
      assumptions.push('按名义节拍 / 标准工时计算，不含良率、速度损失与计划外停线（未提供效率系数的工序：' + nominalOnly.map(function (pid) { return prcById[pid].name; }).join('、') + '）；实际产出通常低于该估算。');
    }

    // —— 参数 ——
    var prcParams = prm.processes || {};
    var headcount = {};
    var enabledDevices = {};
    var overtime = {};
    order.forEach(function (pid) {
      var pp = prcParams[pid] || {};
      var path = 'params.processes.' + pid;
      if (!isNonNegInt(pp.headcount)) err(path + '.headcount', '分配人数必须是非负整数');
      headcount[pid] = isNonNegInt(pp.headcount) ? pp.headcount : 0;
      if (prcById[pid].kind === 'machine') {
        var all = prcById[pid].deviceIds.length;
        if (pp.enabledDevices !== undefined && !(isNonNegInt(pp.enabledDevices) && pp.enabledDevices <= all)) err(path + '.enabledDevices', '启用设备数必须是 0 到 ' + all + ' 的整数');
        enabledDevices[pid] = isNonNegInt(pp.enabledDevices) && pp.enabledDevices <= all ? pp.enabledDevices : all;
      }
      if (pp.overtimeMinutes !== undefined && !(isNum(pp.overtimeMinutes) && pp.overtimeMinutes >= 0)) err(path + '.overtimeMinutes', '加班分钟必须是非负数字');
      overtime[pid] = isNum(pp.overtimeMinutes) && pp.overtimeMinutes >= 0 ? pp.overtimeMinutes : 0;
    });

    // 输入有误就不算：不把缺失或坏值当 0 硬算
    if (errors.length) return finalizeInvalid(errors);

    // ───── 人员分配：显式指派优先，否则按人数匹配 ─────
    var assignedBy = {};
    var explicit = Array.isArray(prm.assignments) && prm.assignments.length > 0;
    var verification = 'verified';
    var unverifiable = [];
    function markUnverifiable(code, pid, message) {
      verification = 'unverifiable';
      unverifiable.push({ code: code, severity: 'unverifiable', processId: pid, message: message });
    }

    var workWindow = [0, windowMin];
    if (explicit) {
      order.forEach(function (pid) {
        assignedBy[pid] = [];
      });
      var byPerson = {};
      prm.assignments.forEach(function (a, i) {
        var path = 'params.assignments[' + i + ']';
        if (!a || !prcById[a.processId]) return err(path + '.processId', '指向不存在的工序');
        if (!rosterRaw || !people[a.personId]) return err(path + '.personId', '指派的人员不在人员名册里');
        var s = a.start === undefined ? 0 : toMin(a.start, shiftStartMs);
        var e = a.end === undefined ? windowMin : toMin(a.end, shiftStartMs);
        if (isNaN(s) || isNaN(e) || e <= s) return err(path, '指派时间窗无效');
        (byPerson[a.personId] = byPerson[a.personId] || []).push({ pid: a.processId, win: [s, e] });
        if (assignedBy[a.processId].indexOf(a.personId) < 0) assignedBy[a.processId].push(a.personId);
      });
      if (errors.length) return finalizeInvalid(errors);
      Object.keys(byPerson).forEach(function (personId) {
        var list = byPerson[personId];
        var person = people[personId];
        list.forEach(function (u) {
          var sk = skillOf(person, u.pid);
          if (sk === 'no') constraints.push({ code: 'qualification', severity: 'infeasible', processId: u.pid, message: '人员「' + person.name + '」没有「' + prcById[u.pid].name + '」的资格' });
          if (sk === 'unknown') markUnverifiable('qualification_unverifiable', u.pid, '人员「' + person.name + '」缺少资格记录，无法核验是否可上「' + prcById[u.pid].name + '」');
          var outside = subtractIntervals([u.win], person.tl.intervals);
          if (outside.length) constraints.push({ code: 'person_unavailable', severity: 'infeasible', processId: u.pid, window: fmtWindow(outside[0], shiftStartMs, shift), message: '人员「' + person.name + '」在指派时段内不可用（休息、缺勤或不在班）' });
        });
        for (var a = 0; a < list.length; a++) {
          for (var b = a + 1; b < list.length; b++) {
            var ov = intersectIntervals([list[a].win], [list[b].win]);
            if (ov.length) constraints.push({ code: 'person_double_booked', severity: 'infeasible', processId: list[a].pid, window: fmtWindow(ov[0], shiftStartMs, shift), message: '人员「' + person.name + '」在同一时段同时被安排到「' + prcById[list[a].pid].name + '」和「' + prcById[list[b].pid].name + '」' });
          }
        }
      });
      order.forEach(function (pid) {
        headcount[pid] = assignedBy[pid].length;
      });
    } else if (rosterRaw) {
      var slots = {};
      order.forEach(function (pid) {
        slots[pid] = headcount[pid];
      });
      var m = matchPeople(slots, order, roster, skillOf);
      order.forEach(function (pid) {
        assignedBy[pid] = m.assigned[pid];
        if (m.short[pid]) {
          var total = 0;
          Object.keys(headcount).forEach(function (k) { total += headcount[k]; });
          constraints.push({ code: 'staffing_shortage', severity: 'infeasible', processId: pid, message: '「' + prcById[pid].name + '」需要 ' + headcount[pid] + ' 人，满足资格且未被占用的人只能凑出 ' + m.assigned[pid].length + ' 人（各工序合计需要 ' + total + ' 人，名册 ' + roster.length + ' 人）' });
        }
        m.assigned[pid].forEach(function (personId) {
          if (skillOf(people[personId], pid) === 'unknown') markUnverifiable('qualification_unverifiable', pid, '人员「' + people[personId].name + '」缺少资格记录，只按人数估算「' + prcById[pid].name + '」');
        });
      });
    } else {
      order.forEach(function (pid) {
        assignedBy[pid] = null; // 没有名册：只有人数
        if (headcount[pid] > 0) markUnverifiable('roster_missing', pid, '没有人员名册和资格数据，「' + prcById[pid].name + '」只能按人数和默认日历估算，人员可行性无法核验');
      });
      assumptions.push('未提供人员名册：人员有效分钟按默认人员日历计算，资格、可用人数与同时段占用均未核验。');
    }

    // ───── 设备停机冲突（仅当调用方给出了具体的设备使用时段）─────
    if (Array.isArray(prm.deviceUse)) {
      prm.deviceUse.forEach(function (u, i) {
        var path = 'params.deviceUse[' + i + ']';
        var prc = u && prcById[u.processId];
        var dev = u && devices[u.deviceId];
        if (!prc || prc.kind !== 'machine' || !dev) return err(path, '指向不存在的设备工序或设备');
        var s = u.start === undefined ? 0 : toMin(u.start, shiftStartMs);
        var e = u.end === undefined ? windowMin : toMin(u.end, shiftStartMs);
        if (isNaN(s) || isNaN(e) || e <= s) return err(path, '设备使用时间窗无效');
        if (prc.deviceIds.indexOf(u.deviceId) < 0) {
          constraints.push({ code: 'device_ineligible', severity: 'infeasible', processId: prc.id, message: '设备「' + dev.name + '」不是「' + prc.name + '」的适用设备' });
        }
        dev.tl.downtime.forEach(function (d) {
          var ov = intersectIntervals([[s, e]], [d.win]);
          if (ov.length) constraints.push({ code: 'device_downtime', severity: 'infeasible', processId: prc.id, window: fmtWindow(ov[0], shiftStartMs, shift), message: '设备「' + dev.name + '」在该时段停机（' + (d.reason || d.kind) + '），不能安排生产' });
        });
      });
      if (errors.length) return finalizeInvalid(errors);
    }

    // ───── 各工序产能 ─────
    function personMinutes(personId) {
      return people[personId] ? people[personId].tl.validMinutes : defaultTl.validMinutes;
    }
    var results = [];
    order.forEach(function (pid) {
      var prc = prcById[pid];
      var h = headcount[pid];
      var ot = overtime[pid];
      var f = prc.efficiency === undefined ? 1 : prc.efficiency;
      var row = { id: pid, name: prc.name, kind: prc.kind, headcount: h, capacity: null, missing: prc.missing.slice(), notes: [], terms: [], overtimeMinutes: ot, efficiency: f };
      if (f < 1) row.notes.push('按效率系数 ' + f + ' 折减（' + (prc.efficiencySource || '未注明来源') + '）。');
      if (ot > 0) row.notes.push('含加班 ' + ot + ' 分钟：假定该时段设备与人员可用，未按日历核验。');
      var pool = assignedBy[pid];
      var personIds = pool ? pool.slice() : [];
      // 人员有效分钟：有名单按名单，只有人数就按默认日历
      var mins = pool ? personIds.map(function (id) { return personMinutes(id) + ot; }) : Array.apply(null, Array(h)).map(function () { return defaultTl.validMinutes + ot; });
      mins.sort(function (a, b) { return b - a; });

      if (prc.kind === 'labor') {
        if (prc.missing.length) {
          row.notes.push('缺少人工工时，无法计算该工序产能（不按 0 处理）。');
        } else {
          var use = prc.parallelPeople ? mins : mins.slice(0, 1);
          if (!prc.parallelPeople && mins.length > 1) row.notes.push('该工序不允许多人并行，只计 1 人的产能。');
          var total = 0;
          use.forEach(function (x) { total += x; });
          row.terms = use.map(function (x, i) { return { resource: personIds[i] || '人员' + (i + 1), validMinutes: round6(x) }; });
          row.laborMinPerUnit = prc.laborMin;
          row.effectiveMinutes = round6(total);
          row.rawUnits = round6((total * f) / prc.laborMin);
          row.capacity = Math.floor((total * f) / prc.laborMin + EPS);
        }
      } else {
        if (prc.missing.length) {
          row.notes.push('缺少设备节拍，无法计算该工序产能（不按 0 处理）。');
        } else {
          var chosen = prc.deviceIds
            .map(function (id) { return devices[id]; })
            .sort(function (a, b) { return b.tl.validMinutes - a.tl.validMinutes || (a.id < b.id ? -1 : 1); })
            .slice(0, enabledDevices[pid]);
          if (!prc.parallelDevices && chosen.length > 1) {
            row.notes.push('该工序的设备不能并行，只计最好的 1 台。');
            chosen = chosen.slice(0, 1);
          }
          var per = prc.devicesPerPerson;
          if (!prc.attendVerified) markUnverifiable('attend_unverified', pid, '「' + prc.name + '」的「每人照看 ' + per + ' 台」缺少核验依据');
          var covered = Math.min(chosen.length, h * per);
          if (covered < chosen.length) row.notes.push('人数只够照看 ' + covered + ' 台，其余 ' + (chosen.length - covered) + ' 台启用的设备没有人看管，不计产能。');
          var sum = 0;
          for (var j = 0; j < covered; j++) {
            var attendant = mins[Math.floor(j / per)];
            var eff = Math.min(chosen[j].tl.validMinutes + ot, attendant);
            sum += eff;
            row.terms.push({ resource: chosen[j].id, validMinutes: round6(chosen[j].tl.validMinutes + ot), effectiveMinutes: round6(eff) });
          }
          row.cycleMinPerUnit = prc.cycleMin;
          row.devicesPerPerson = per;
          row.enabledDevices = chosen.length;
          row.effectiveMinutes = round6(sum);
          row.rawUnits = round6((sum * f) / prc.cycleMin);
          row.capacity = Math.floor((sum * f) / prc.cycleMin + EPS);
        }
      }
      results.push(row);
    });

    // ───── 整线 ─────
    var incomplete = results.some(function (r) { return r.capacity === null; });
    var lineCapacity = null;
    var bottlenecks = [];
    if (!incomplete) {
      lineCapacity = Math.min.apply(null, results.map(function (r) { return r.capacity; }));
      bottlenecks = results.filter(function (r) { return r.capacity === lineCapacity; }).map(function (r) { return r.id; });
    }
    var infeasible = constraints.filter(function (c) { return c.severity === 'infeasible'; });
    var status;
    if (incomplete) status = 'cannot_compute';
    else if (infeasible.length) status = 'infeasible';
    else status = lineCapacity >= demandQty ? 'feasible_meets' : 'feasible_short';
    var gap = lineCapacity === null ? null : demandQty - lineCapacity;

    var allConstraints = constraints.concat(unverifiable);
    var inputDigest = digest(stableStringify({ s: snap, p: prm, v: MODEL_VERSION }));
    return {
      modelVersion: MODEL_VERSION,
      resultId: MODEL_VERSION + '#' + inputDigest,
      inputDigest: inputDigest,
      status: status,
      verification: verification,
      demand: { quantity: demandQty, unit: unit, planVersion: demand.planVersion || null },
      lineCapacity: lineCapacity,
      gap: gap,
      shortfall: gap === null ? null : Math.max(gap, 0),
      surplus: gap === null ? null : Math.max(-gap, 0),
      bottlenecks: bottlenecks,
      processes: results,
      constraints: allConstraints,
      inputErrors: [],
      evidence: {
        snapshotId: snap.snapshotId || null,
        site: snap.site || null,
        line: snap.line || null,
        product: snap.product || null,
        shift: { start: shift.start, end: shift.end, timezone: shift.timezone, windowMinutes: windowMin },
        asOf: snap.asOf || null,
        planVersion: demand.planVersion || null,
        calendarVersion: snap.calendarVersion || null,
        standardTimeSources: processes.map(function (p) { return { processId: p.id, source: p.standardTimeSource || null }; }),
        qualificationBasis: personnel.qualificationSource || null,
        sources: Array.isArray(snap.sources) ? snap.sources : [],
        parameters: prm,
        assumptions: assumptions,
        // 按名义节拍计算（未提供效率系数）的工序 id：卡片据此在结果旁常显一行提示，不靠匹配假设文字
        nominalRateProcessIds: nominalOnly.slice(),
      },
    };
  }

  /** 输入不合法时的结果：明确标「无法计算」并列出每一处错误，不输出任何产能数字 */
  function finalizeInvalid(errors) {
    return {
      modelVersion: MODEL_VERSION,
      resultId: null,
      inputDigest: null,
      status: 'cannot_compute',
      verification: 'unverifiable',
      demand: null,
      lineCapacity: null,
      gap: null,
      shortfall: null,
      surplus: null,
      bottlenecks: [],
      processes: [],
      constraints: [],
      inputErrors: errors,
      evidence: null,
    };
  }

  // ───────────────────────── 方案、对比、陈旧结果 ─────────────────────────

  /**
   * 在基线参数上应用覆盖值，得到方案参数，并保留每处覆盖的原值。
   * overrides: { processes:{[id]:{headcount?,enabledDevices?,overtimeMinutes?}}, demandQuantity? }
   */
  function deriveScenario(baseline, overrides) {
    var params = JSON.parse(stableStringify(baseline || {}));
    var applied = [];
    var ov = overrides || {};
    Object.keys(ov.processes || {}).forEach(function (pid) {
      params.processes = params.processes || {};
      params.processes[pid] = params.processes[pid] || {};
      Object.keys(ov.processes[pid]).forEach(function (field) {
        var original = baseline && baseline.processes && baseline.processes[pid] ? baseline.processes[pid][field] : undefined;
        var value = ov.processes[pid][field];
        if (original !== value) applied.push({ path: 'processes.' + pid + '.' + field, original: original === undefined ? null : original, value: value });
        params.processes[pid][field] = value;
      });
    });
    if (ov.demandQuantity !== undefined) {
      var d0 = baseline ? baseline.demandQuantity : undefined;
      if (d0 !== ov.demandQuantity) applied.push({ path: 'demandQuantity', original: d0 === undefined ? null : d0, value: ov.demandQuantity });
      params.demandQuantity = ov.demandQuantity;
    }
    return { params: params, overrides: applied };
  }

  /** 方案相对基线的差异（整线与每道工序） */
  function compareResults(base, scenario) {
    var d = function (a, b) { return a === null || b === null ? null : b - a; };
    var rows = [];
    (scenario.processes || []).forEach(function (sp) {
      var bp = (base.processes || []).filter(function (x) { return x.id === sp.id; })[0];
      rows.push({ id: sp.id, name: sp.name, baseCapacity: bp ? bp.capacity : null, scenarioCapacity: sp.capacity, delta: bp ? d(bp.capacity, sp.capacity) : null, baseHeadcount: bp ? bp.headcount : null, scenarioHeadcount: sp.headcount });
    });
    return { lineCapacityDelta: d(base.lineCapacity, scenario.lineCapacity), gapDelta: d(base.gap, scenario.gap), processes: rows };
  }

  /** 当前草案和某个结果是不是同一份输入。不一样就是「结果已过期」 */
  function isStale(result, snapshot, params) {
    if (!result || !result.inputDigest) return true;
    return digest(stableStringify({ s: snapshot || {}, p: params || {}, v: MODEL_VERSION })) !== result.inputDigest;
  }

  /**
   * 重算的「最新者胜」闸门：连续触发重算时，只有最近一次发起的回包会被接受，
   * 迟到的旧回包返回 false，调用方丢弃，不得覆盖更新的草案结果。
   */
  function createResultGate() {
    var latest = 0;
    return {
      begin: function () { latest += 1; return latest; },
      accept: function (token) { return token === latest; },
      latest: function () { return latest; },
    };
  }

  return {
    MODEL_VERSION: MODEL_VERSION,
    computeShiftCapacity: computeShiftCapacity,
    deriveScenario: deriveScenario,
    compareResults: compareResults,
    isStale: isStale,
    createResultGate: createResultGate,
    stableStringify: stableStringify,
    digest: digest,
  };
}
