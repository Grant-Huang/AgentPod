/**
 * A2UI 确定性统计与制造分析共享内核（ES Module，零外部依赖）。
 *
 * 设计约束：
 *  - `createA2UIStatsEngine()` 必须保持 100% 自包含（不得引用任何模块级变量或外部导入），
 *    以便同时被：
 *      1) `src/shared/a2uiCharts.ts`（会话报告 / React 渲染器 / 服务端 harness）直接调用；
 *      2) `src/shared/desktopWidgetRuntime.ts` 通过 `createA2UIStatsEngine.toString()`
 *         原样注入到受控 G-UI iframe 沙箱，保证两套渲染链路统计口径零漂移。
 */

export function createA2UIStatsEngine() {
  var METHOD_VERSION = 'a2ui-stats-v2.0';
  var CHART_COLORS = ['#1D4ED8', '#0F766E', '#D97706', '#4F46E5', '#0284C7', '#7C3AED', '#BE123C', '#475569'];

  var CORE_CHART_TYPES = [
    'bar',
    'horizontal_bar',
    'stacked_bar',
    'combo',
    'line',
    'area',
    'pie',
    'scatter',
    'radar',
    'funnel',
    'pareto',
    'waterfall',
    'spc_control',
    'heatmap',
    'gauge',
    'yamazumi',
    'histogram',
    'dumbbell',
    'boxplot',
    'quadrant',
    'gantt',
    'treemap',
    'tornado',
    'vsm',
    'andon',
    'sankey',
  ];

  var PRESET_DEFS = {
    energy_flow: { defaultChartType: 'sankey', allowed: { sankey: true } },
    production_attainment: { defaultChartType: 'combo', allowed: { combo: true, line: true } },
    resource_load: { defaultChartType: 'stacked_bar', allowed: { stacked_bar: true, combo: true, bar: true } },
    state_timeline: { defaultChartType: 'gantt', allowed: { gantt: true } },
    correlation_matrix: { defaultChartType: 'heatmap', allowed: { heatmap: true } },
  };

  var CHART_TYPE_ALIASES = {
    hbar: 'horizontal_bar',
    horizontal: 'horizontal_bar',
    stacked: 'stacked_bar',
    dual_axis: 'combo',
    bar_line: 'combo',
    column: 'bar',
    donut: 'pie',
    bubble: 'scatter',
    '80_20': 'pareto',
    oee_waterfall: 'waterfall',
    bridge: 'waterfall',
    spc: 'spc_control',
    control: 'spc_control',
    xbar: 'spc_control',
    matrix: 'heatmap',
    bullet: 'gauge',
    dial: 'gauge',
    kpi_gauge: 'gauge',
    line_balance: 'yamazumi',
    takt: 'yamazumi',
    hist: 'histogram',
    distribution: 'histogram',
    cpk: 'histogram',
    before_after: 'dumbbell',
    kaizen: 'dumbbell',
    box: 'boxplot',
    whisker: 'boxplot',
    four_quadrant: 'quadrant',
    '2x2': 'quadrant',
    schedule: 'gantt',
    timeline: 'gantt',
    aps: 'gantt',
    hierarchy: 'treemap',
    rect_tree: 'treemap',
    sensitivity: 'tornado',
    butterfly: 'tornado',
    value_stream: 'vsm',
    lead_time: 'vsm',
    status_grid: 'andon',
    machine_status: 'andon',
    flow: 'sankey',
    material_flow: 'sankey',
    energy_flow: 'sankey',
    production_attainment: 'combo',
    resource_load: 'stacked_bar',
    state_timeline: 'gantt',
    correlation_matrix: 'heatmap',
  };

  function isObj(v) {
    return Boolean(v && typeof v === 'object' && !Array.isArray(v));
  }

  function roundN(v, decimals) {
    var d = decimals === undefined ? 2 : decimals;
    var f = Math.pow(10, d);
    return Math.round((v + Number.EPSILON) * f) / f;
  }

  function toFiniteNumber(v) {
    if (typeof v === 'number') {
      return Number.isFinite(v) ? v : null;
    }
    if (typeof v === 'string') {
      var trimmed = v.trim();
      if (!trimmed) return null;
      var cleaned = trimmed.replace(/[,%￥$\s]/g, '');
      if (!cleaned) return null;
      var n = Number(cleaned);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }

  function isKnownChartType(name) {
    for (var i = 0; i < CORE_CHART_TYPES.length; i++) {
      if (CORE_CHART_TYPES[i] === name) return true;
    }
    return false;
  }

  function normalizeA2UIChartType(raw) {
    if (typeof raw !== 'string') return 'bar';
    var key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (isKnownChartType(key)) return key;
    if (Object.prototype.hasOwnProperty.call(CHART_TYPE_ALIASES, key)) {
      return CHART_TYPE_ALIASES[key];
    }
    return 'bar';
  }

  function normalizePresetKey(raw) {
    if (typeof raw !== 'string') return '';
    return raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  }

  function resolveA2UIChartSpec(raw) {
    var obj = isObj(raw) ? raw : {};
    var rawPreset = typeof obj.preset === 'string' && obj.preset.trim()
      ? obj.preset.trim()
      : (isObj(obj.meta) && typeof obj.meta.preset === 'string' && obj.meta.preset.trim()
          ? obj.meta.preset.trim()
          : '');
    var rawChartKey = normalizePresetKey(obj.chartType);

    if (rawPreset) {
      var pKey = normalizePresetKey(rawPreset);
      if (Object.prototype.hasOwnProperty.call(PRESET_DEFS, pKey)) {
        var def = PRESET_DEFS[pKey];
        var candidate = typeof obj.chartType === 'string' && obj.chartType.trim()
          ? normalizeA2UIChartType(obj.chartType)
          : def.defaultChartType;
        var resolvedType = def.allowed[candidate] ? candidate : def.defaultChartType;
        return {
          chartType: resolvedType,
          preset: pKey,
          presetStatus: 'ok',
        };
      }
      return {
        chartType: normalizeA2UIChartType(obj.chartType),
        preset: rawPreset,
        presetStatus: 'unknown_preset',
        presetWarning: '未知制造分析预设「' + rawPreset + '」，已按基础图表类型渲染；支持预设：energy_flow、production_attainment、resource_load、state_timeline、correlation_matrix',
      };
    }

    if (rawChartKey && Object.prototype.hasOwnProperty.call(PRESET_DEFS, rawChartKey)) {
      var implicitDef = PRESET_DEFS[rawChartKey];
      return {
        chartType: implicitDef.defaultChartType,
        preset: rawChartKey,
        presetStatus: 'ok',
      };
    }

    return {
      chartType: normalizeA2UIChartType(obj.chartType),
      preset: undefined,
      presetStatus: undefined,
    };
  }

  function parseA2UIChartThresholds(raw) {
    if (!isObj(raw)) return undefined;
    var num = function (val) {
      return toFiniteNumber(val);
    };
    var result = {};
    var target = num(raw.target);
    var xTarget = num(raw.xTarget);
    var yTarget = num(raw.yTarget);
    var ucl = num(raw.ucl);
    var lcl = num(raw.lcl);
    var lsl = num(raw.lsl);
    var usl = num(raw.usl);
    var min = num(raw.min);
    var max = num(raw.max);
    var unit = typeof raw.unit === 'string' && raw.unit.trim() ? raw.unit.trim() : undefined;

    if (target !== null) result.target = target;
    if (xTarget !== null) result.xTarget = xTarget;
    if (yTarget !== null) result.yTarget = yTarget;
    if (ucl !== null) result.ucl = ucl;
    if (lcl !== null) result.lcl = lcl;
    if (lsl !== null) result.lsl = lsl;
    if (usl !== null) result.usl = usl;
    if (min !== null) result.min = min;
    if (max !== null) result.max = max;
    if (unit !== undefined) result.unit = unit;

    return Object.keys(result).length > 0 ? result : undefined;
  }

  function parseA2UIChartMeta(raw) {
    if (!isObj(raw)) return undefined;
    var out = {};
    var strKeys = [
      'source', 'unit', 'coverage', 'asOf', 'timezone', 'methodVersion',
      'limitSource', 'preset', 'presetStatus', 'energyType', 'energyBasis',
      'conversionBasis', 'planVersion', 'actualBasis', 'capacityBasis',
      'capacityKey', 'targetKey', 'basisKey', 'correlationMethod',
      'missingStrategy', 'windowStart', 'windowEnd',
    ];
    for (var i = 0; i < strKeys.length; i++) {
      var k = strKeys[i];
      if (typeof raw[k] === 'string' && raw[k].trim()) {
        out[k] = raw[k].trim();
      }
    }
    var numKeys = ['totalRows', 'validRows', 'excludedRows', 'displayedRows', 'totalInput'];
    for (var j = 0; j < numKeys.length; j++) {
      var nk = numKeys[j];
      var nv = toFiniteNumber(raw[nk]);
      if (nv !== null) out[nk] = nv;
    }
    if (typeof raw.truncatedForDisplay === 'boolean') {
      out.truncatedForDisplay = raw.truncatedForDisplay;
    }
    if (isObj(raw.timeRange)) {
      var tr = {};
      if (typeof raw.timeRange.start === 'string' && raw.timeRange.start.trim()) tr.start = raw.timeRange.start.trim();
      if (typeof raw.timeRange.end === 'string' && raw.timeRange.end.trim()) tr.end = raw.timeRange.end.trim();
      if (tr.start || tr.end) out.timeRange = tr;
    }
    if (Array.isArray(raw.enabledRules)) {
      out.enabledRules = raw.enabledRules.map(function (x) { return String(x); }).filter(Boolean);
    }
    if (Array.isArray(raw.notes)) {
      out.notes = raw.notes.map(function (x) { return String(x); }).filter(Boolean);
    }
    if (Array.isArray(raw.plannedDowntimeTrack)) {
      out.plannedDowntimeTrack = raw.plannedDowntimeTrack
        .filter(function (x) { return isObj(x) && x.start && x.end; })
        .map(function (x) {
          return {
            start: String(x.start),
            end: String(x.end),
            label: typeof x.label === 'string' ? x.label : '计划停机',
          };
        });
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  function isGanttTimeString(v) {
    if (typeof v !== 'string') return false;
    var s = v.trim();
    return (
      /^\d{1,2}:\d{2}(?::\d{2})?$/.test(s) ||
      /^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[T\s]\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(s)
    );
  }

  function parseGanttTimeValue(v) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      return { kind: 'number', value: v };
    }
    if (typeof v !== 'string') return null;
    var s = v.trim();
    if (!s) return null;

    var hmMatch = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (hmMatch) {
      var hh = Number(hmMatch[1]);
      var mm = Number(hmMatch[2]);
      var ss = hmMatch[3] ? Number(hmMatch[3]) : 0;
      if (hh >= 0 && hh <= 48 && mm >= 0 && mm < 60 && ss >= 0 && ss < 60) {
        return { kind: 'time_min', value: hh * 60 + mm + ss / 60, hasDate: false };
      }
    }

    if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(s)) {
      var normalized = s.replace(/\//g, '-');
      var hasExplicitTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized);
      var parsedMs = Date.parse(
        normalized.indexOf('T') >= 0
          ? normalized
          : normalized.replace(' ', 'T')
      );
      if (Number.isFinite(parsedMs)) {
        return { kind: 'epoch_min', value: parsedMs / 60000, hasDate: true, hasTz: hasExplicitTz };
      }
    }

    var n = Number(s.replace(/[,%￥$\s]/g, ''));
    return Number.isFinite(n) ? { kind: 'number', value: n } : null;
  }

  function formatGanttAxisLabel(val, mode, useDateFormat) {
    if (mode === 'number') {
      return roundN(val, 1) + '';
    }
    if (useDateFormat) {
      var d = new Date(val * 60000);
      if (Number.isFinite(d.getTime())) {
        var mon = String(d.getMonth() + 1).padStart(2, '0');
        var day = String(d.getDate()).padStart(2, '0');
        var hr = String(d.getHours()).padStart(2, '0');
        var mn = String(d.getMinutes()).padStart(2, '0');
        return mon + '-' + day + ' ' + hr + ':' + mn;
      }
    }
    var mins = Math.round(val);
    var dayOffset = Math.floor(mins / 1440);
    var modMins = ((mins % 1440) + 1440) % 1440;
    var h = String(Math.floor(modMins / 60)).padStart(2, '0');
    var m = String(modMins % 60).padStart(2, '0');
    return dayOffset > 0 ? '+' + dayOffset + 'd ' + h + ':' + m : h + ':' + m;
  }

  function formatDurationLabel(span, mode, unit) {
    if (mode === 'time') {
      if (span >= 60) {
        return roundN(span / 60, 1) + 'h';
      }
      return Math.round(span) + 'm';
    }
    return roundN(span, 1) + (unit || '');
  }

  // ─────────────────────────── 1. Pareto ───────────────────────────
  function buildParetoRows(data, labelKey, valueKey) {
    var rows = [];
    for (var i = 0; i < data.length; i++) {
      var row = data[i];
      var n = toFiniteNumber(row ? row[valueKey] : null);
      var val = n !== null ? Math.max(0, n) : 0;
      rows.push({
        label: String((row && row[labelKey]) !== undefined && row[labelKey] !== null ? row[labelKey] : '-'),
        value: val,
        rawRow: row,
      });
    }
    rows.sort(function (a, b) { return b.value - a.value; });
    var total = 0;
    for (var j = 0; j < rows.length; j++) total += rows[j].value;
    var denom = total > 0 ? total : 1;
    var running = 0;
    return rows.map(function (r) {
      running += r.value;
      return {
        label: r.label,
        value: r.value,
        sharePct: total > 0 ? roundN((r.value / denom) * 100, 1) : 0,
        cumPct: total > 0 ? Math.min(100, roundN((running / denom) * 100, 1)) : 0,
        rawRow: r.rawRow,
      };
    });
  }

  // ─────────────────────────── 2. Waterfall ───────────────────────────
  function buildWaterfallRows(data, labelKey, valueKey) {
    var totalRows = Array.isArray(data) ? data.length : 0;
    if (totalRows === 0) return { rows: [], netTotal: 0 };

    var running = 0;
    var rows = [];
    for (var idx = 0; idx < totalRows; idx++) {
      var row = data[idx] || {};
      var label = String(row[labelKey] !== undefined && row[labelKey] !== null ? row[labelKey] : ('项 ' + (idx + 1)));
      var parsed = toFiniteNumber(row[valueKey]);
      var rawVal = parsed !== null ? parsed : 0;
      var isFirst = idx === 0;
      var isLastExplicitTotal =
        idx === totalRows - 1 &&
        totalRows >= 3 &&
        /(净|总|合计|汇总|期末|oee|yield|net|total|final)/i.test(label) &&
        rawVal >= 0;

      if (isFirst) {
        running = rawVal;
        rows.push({
          label: label,
          base: Math.min(0, rawVal),
          magnitude: Math.abs(rawVal),
          delta: rawVal,
          runningTotal: running,
          kind: 'start',
          rawRow: row,
        });
      } else if (isLastExplicitTotal) {
        rows.push({
          label: label,
          base: Math.min(0, rawVal),
          magnitude: Math.abs(rawVal),
          delta: rawVal,
          runningTotal: rawVal,
          kind: 'total',
          rawRow: row,
        });
        running = rawVal;
      } else {
        var prev = running;
        var next = prev + rawVal;
        running = next;
        rows.push({
          label: label,
          base: Math.min(prev, next),
          magnitude: Math.abs(rawVal),
          delta: rawVal,
          runningTotal: next,
          kind: rawVal >= 0 ? 'positive' : 'negative',
          rawRow: row,
        });
      }
    }

    var lastRow = rows[rows.length - 1];
    if (rows.length >= 2 && lastRow.kind !== 'total') {
      rows.push({
        label: '净结果',
        base: Math.min(0, running),
        magnitude: Math.abs(running),
        delta: running,
        runningTotal: running,
        kind: 'total',
        rawRow: data[data.length - 1] || {},
      });
    }

    return { rows: rows, netTotal: running };
  }

  // ─────────────────────────── 3. SPC Control ───────────────────────────
  function analyzeSpcSeries(data, labelKey, valueKey, thresholds, meta, precomputed) {
    var ENABLED_RULES = ['shewhart_3sigma', 'nelson_rule2_7_same_side'];
    if (precomputed && isObj(precomputed.spc)) {
      var cached = precomputed.spc;
      var cachedPointByIdx = {};
      var cachedPointByLabel = {};
      if (Array.isArray(cached.points)) {
        for (var ci = 0; ci < cached.points.length; ci++) {
          var cp = cached.points[ci];
          if (cp && cp.sourceIndex !== undefined) {
            cachedPointByIdx[cp.sourceIndex] = cp;
          }
          if (cp && cp.label !== undefined) {
            cachedPointByLabel[String(cp.label)] = cp;
          }
        }
      }
      var displayPts = [];
      var clCached = typeof cached.cl === 'number' ? cached.cl : 0;
      var uclCached = typeof cached.ucl === 'number' ? cached.ucl : 0;
      var lclCached = typeof cached.lcl === 'number' ? cached.lcl : 0;
      var canCheckLimits = cached.status !== 'insufficient_data' && cached.status !== 'empty';
      for (var di = 0; di < data.length; di++) {
        var dr = data[di] || {};
        var dVal = toFiniteNumber(dr[valueKey]);
        if (dVal === null) continue;
        var dLabel = String(dr[labelKey] !== undefined && dr[labelKey] !== null ? dr[labelKey] : ('#' + (di + 1)));
        var matched = cachedPointByIdx[di] || cachedPointByLabel[dLabel];
        displayPts.push({
          label: dLabel,
          value: dVal,
          sourceIndex: matched && matched.sourceIndex !== undefined ? matched.sourceIndex : di,
          outOfControl: matched ? Boolean(matched.outOfControl) : (canCheckLimits && (dVal > uclCached || dVal < lclCached)),
          runRule7: matched ? Boolean(matched.runRule7) : false,
          rawRow: dr,
        });
      }
      return {
        cl: clCached,
        ucl: uclCached,
        lcl: lclCached,
        mean: cached.mean !== undefined ? cached.mean : null,
        sigma: typeof cached.sigma === 'number' ? cached.sigma : 0,
        zeroVariance: Boolean(cached.zeroVariance),
        outOfControlCount: typeof cached.outOfControlCount === 'number' ? cached.outOfControlCount : 0,
        runRule7Count: typeof cached.runRule7Count === 'number' ? cached.runRule7Count : 0,
        totalCount: typeof cached.totalCount === 'number' ? cached.totalCount : data.length,
        validCount: typeof cached.validCount === 'number' ? cached.validCount : displayPts.length,
        excludedCount: typeof cached.excludedCount === 'number' ? cached.excludedCount : 0,
        displayedCount: displayPts.length,
        truncatedForDisplay: displayPts.length < (typeof cached.validCount === 'number' ? cached.validCount : displayPts.length),
        limitSource: cached.limitSource || 'explicit_control',
        enabledRules: Array.isArray(cached.enabledRules) ? cached.enabledRules : ENABLED_RULES,
        status: cached.status || 'ok',
        notes: Array.isArray(cached.notes) ? cached.notes : [],
        methodVersion: cached.methodVersion || METHOD_VERSION,
        points: displayPts.length > 0 ? displayPts : (Array.isArray(cached.points) ? cached.points : []),
      };
    }

    var safeData = Array.isArray(data) ? data : [];
    var totalCount = safeData.length;
    var validEntries = [];
    for (var i = 0; i < safeData.length; i++) {
      var row = safeData[i] || {};
      var val = toFiniteNumber(row[valueKey]);
      if (val === null) continue;
      var lbl = String(row[labelKey] !== undefined && row[labelKey] !== null ? row[labelKey] : ('#' + (i + 1)));
      validEntries.push({
        label: lbl,
        value: val,
        sourceIndex: i,
        rawRow: row,
      });
    }

    var validCount = validEntries.length;
    var excludedCount = totalCount - validCount;
    var notes = [];
    if (excludedCount > 0) {
      notes.push('已剔除 ' + excludedCount + ' 条缺失或非数值记录');
    }

    if (validCount === 0) {
      return {
        cl: 0,
        ucl: 0,
        lcl: 0,
        mean: null,
        sigma: 0,
        zeroVariance: false,
        outOfControlCount: 0,
        runRule7Count: 0,
        totalCount: totalCount,
        validCount: 0,
        excludedCount: excludedCount,
        displayedCount: 0,
        truncatedForDisplay: false,
        limitSource: 'none',
        enabledRules: ENABLED_RULES,
        status: 'empty',
        notes: notes.concat(['暂无有效数值样本']),
        methodVersion: METHOD_VERSION,
        points: [],
      };
    }

    var sum = 0;
    for (var s = 0; s < validCount; s++) sum += validEntries[s].value;
    var mean = sum / validCount;

    var sumSq = 0;
    for (var q = 0; q < validCount; q++) {
      var d = validEntries[q].value - mean;
      sumSq += d * d;
    }
    var rawSigma = validCount > 1 ? Math.sqrt(sumSq / (validCount - 1)) : 0;
    var zeroVariance = validCount >= 2 && rawSigma === 0;

    var hasTarget = thresholds && thresholds.target !== undefined;
    var hasUcl = thresholds && thresholds.ucl !== undefined;
    var hasLcl = thresholds && thresholds.lcl !== undefined;
    var hasExplicitControl = Boolean(hasUcl && hasLcl);

    var cl = hasTarget ? thresholds.target : roundN(mean, 3);
    var ucl = hasUcl ? thresholds.ucl : roundN(cl + 3 * rawSigma, 3);
    var lcl = hasLcl ? thresholds.lcl : roundN(cl - 3 * rawSigma, 3);

    var limitSource = hasExplicitControl
      ? 'explicit_control'
      : (hasUcl || hasLcl || hasTarget ? 'explicit_control' : 'auto_3sigma');
    var status = 'ok';
    if (!hasExplicitControl && validCount < 2) {
      status = 'insufficient_data';
      notes.push('样本量不足（n < 2），无法可靠估计样本标准差与 3σ 控制限');
    } else if (zeroVariance) {
      if (!hasExplicitControl) {
        status = 'zero_variance';
        notes.push('样本方差为 0，自动 3σ 控制限退化为 CL');
      } else {
        notes.push('样本方差为 0，已按显式控制限执行判异');
      }
    }

    var checkLimits = !(status === 'insufficient_data' && !hasUcl && !hasLcl);
    var points = validEntries.map(function (entry) {
      var ooc = checkLimits && (entry.value > ucl || entry.value < lcl);
      return {
        label: entry.label,
        value: entry.value,
        sourceIndex: entry.sourceIndex,
        outOfControl: ooc,
        runRule7: false,
        rawRow: entry.rawRow,
      };
    });

    // Nelson Rule 2: 7 or more consecutive points strictly on the same side of CL
    var runSide = 0;
    var runStart = 0;
    for (var p = 0; p < points.length; p++) {
      var pv = points[p].value;
      var side = pv > cl ? 1 : (pv < cl ? -1 : 0);
      if (side !== 0 && side === runSide) {
        if (p - runStart + 1 >= 7) {
          for (var k = runStart; k <= p; k++) {
            points[k].runRule7 = true;
          }
        }
      } else {
        runSide = side;
        runStart = p;
      }
    }

    var outOfControlCount = 0;
    var runRule7Count = 0;
    for (var c = 0; c < points.length; c++) {
      if (points[c].outOfControl) outOfControlCount++;
      if (points[c].runRule7) runRule7Count++;
    }

    return {
      cl: cl,
      ucl: ucl,
      lcl: lcl,
      mean: roundN(mean, 4),
      sigma: roundN(rawSigma, 4),
      zeroVariance: zeroVariance,
      outOfControlCount: outOfControlCount,
      runRule7Count: runRule7Count,
      totalCount: totalCount,
      validCount: validCount,
      excludedCount: excludedCount,
      displayedCount: points.length,
      truncatedForDisplay: false,
      limitSource: limitSource,
      enabledRules: ENABLED_RULES,
      status: status,
      notes: notes,
      methodVersion: METHOD_VERSION,
      points: points,
    };
  }

  function downsampleSpcDataForDisplay(rawData, labelKey, valueKey, spcAnalysis, maxDisplayRows) {
    var limit = maxDisplayRows || 200;
    if (!Array.isArray(rawData) || rawData.length <= limit) return rawData;
    var keepIdx = {};
    keepIdx[0] = true;
    keepIdx[rawData.length - 1] = true;

    var minVal = Infinity;
    var maxVal = -Infinity;
    var minIdx = -1;
    var maxIdx = -1;
    for (var i = 0; i < rawData.length; i++) {
      var v = toFiniteNumber(rawData[i] ? rawData[i][valueKey] : null);
      if (v === null) continue;
      if (v < minVal) { minVal = v; minIdx = i; }
      if (v > maxVal) { maxVal = v; maxIdx = i; }
    }
    if (minIdx >= 0) keepIdx[minIdx] = true;
    if (maxIdx >= 0) keepIdx[maxIdx] = true;

    if (spcAnalysis && Array.isArray(spcAnalysis.points)) {
      for (var p = 0; p < spcAnalysis.points.length; p++) {
        var pt = spcAnalysis.points[p];
        var srcIdx = pt.sourceIndex !== undefined ? pt.sourceIndex : p;
        if (pt.outOfControl) {
          keepIdx[srcIdx] = true;
        } else if (pt.runRule7) {
          var prevR7 = p > 0 && spcAnalysis.points[p - 1].runRule7;
          var nextR7 = p < spcAnalysis.points.length - 1 && spcAnalysis.points[p + 1].runRule7;
          if (!prevR7 || !nextR7) {
            keepIdx[srcIdx] = true;
          }
        }
      }
    }

    var currentKept = Object.keys(keepIdx).length;
    if (currentKept < limit) {
      var step = (rawData.length - 1) / Math.max(1, limit - currentKept);
      for (var s = 0; s < rawData.length && Object.keys(keepIdx).length < limit; s += Math.max(1, Math.floor(step))) {
        keepIdx[s] = true;
      }
    }

    var indices = Object.keys(keepIdx).map(Number).sort(function (a, b) { return a - b; });
    if (indices.length > limit) {
      // Prioritize OOC and Rule7 endpoints first, then evenly trim remaining
      var priority = {};
      priority[0] = true;
      priority[rawData.length - 1] = true;
      if (minIdx >= 0) priority[minIdx] = true;
      if (maxIdx >= 0) priority[maxIdx] = true;
      if (spcAnalysis && Array.isArray(spcAnalysis.points)) {
        for (var q = 0; q < spcAnalysis.points.length; q++) {
          var qpt = spcAnalysis.points[q];
          var qSrc = qpt.sourceIndex !== undefined ? qpt.sourceIndex : q;
          if (qpt.outOfControl || qpt.runRule7) priority[qSrc] = true;
        }
      }
      var prioList = Object.keys(priority).map(Number).sort(function (a, b) { return a - b; });
      if (prioList.length >= limit) {
        var pStep = prioList.length / limit;
        var outP = [];
        for (var k = 0; k < limit; k++) {
          outP.push(rawData[prioList[Math.min(prioList.length - 1, Math.floor(k * pStep))]]);
        }
        return outP;
      }
      indices = indices.slice(0, limit);
    }

    return indices.map(function (idx) { return rawData[idx]; });
  }

  // ─────────────────────────── 4. Heatmap ───────────────────────────
  function buildHeatmapMatrix(data, xKey, labelKey, series) {
    var safeData = Array.isArray(data) ? data : [];
    var safeSeries = Array.isArray(series) ? series : [];
    var isLongMode = Boolean(labelKey) && safeSeries.length <= 1;

    if (isLongMode) {
      var valueKey = safeSeries[0] ? safeSeries[0].dataKey : '';
      var rowLabels = [];
      var rowSeen = {};
      var colLabels = [];
      var colSeen = {};
      var lookup = {};

      for (var i = 0; i < safeData.length; i++) {
        var row = safeData[i] || {};
        var r = String(row[labelKey] !== undefined && row[labelKey] !== null ? row[labelKey] : '-');
        var c = String(row[xKey] !== undefined && row[xKey] !== null ? row[xKey] : '-');
        if (!rowSeen[r]) { rowSeen[r] = true; rowLabels.push(r); }
        if (!colSeen[c]) { colSeen[c] = true; colLabels.push(c); }
        var val = toFiniteNumber(row[valueKey]);
        if (val !== null) {
          var k = r + '|||' + c;
          lookup[k] = (lookup[k] || 0) + val;
        }
      }

      var minVal = Infinity;
      var maxVal = -Infinity;
      var cells = rowLabels.map(function (r) {
        return colLabels.map(function (c) {
          var k = r + '|||' + c;
          var v = Object.prototype.hasOwnProperty.call(lookup, k) ? lookup[k] : null;
          if (v !== null) {
            if (v < minVal) minVal = v;
            if (v > maxVal) maxVal = v;
          }
          return v;
        });
      });

      return {
        rowLabels: rowLabels,
        colLabels: colLabels,
        cells: cells,
        min: Number.isFinite(minVal) ? minVal : 0,
        max: Number.isFinite(maxVal) ? maxVal : 0,
        rowField: labelKey,
        colField: xKey,
        isCorrelation: false,
      };
    }

    var rowLabelsW = safeData.map(function (r) {
      return String((r && r[xKey]) !== undefined && r[xKey] !== null ? r[xKey] : '-');
    });
    var colLabelsW = safeSeries.map(function (s) { return s.name || s.dataKey; });
    var minW = Infinity;
    var maxW = -Infinity;
    var cellsW = safeData.map(function (r) {
      return safeSeries.map(function (s) {
        var v = toFiniteNumber(r ? r[s.dataKey] : null);
        if (v !== null) {
          if (v < minW) minW = v;
          if (v > maxW) maxW = v;
        }
        return v;
      });
    });

    return {
      rowLabels: rowLabelsW,
      colLabels: colLabelsW,
      cells: cellsW,
      min: Number.isFinite(minW) ? minW : 0,
      max: Number.isFinite(maxW) ? maxW : 0,
      rowField: xKey,
      colField: '指标',
      isCorrelation: false,
    };
  }

  // ─────────────────────────── 5. Gauge ───────────────────────────
  function buildGaugeItems(data, xKey, labelKey, series, thresholds) {
    var safeData = Array.isArray(data) ? data : [];
    var dimField = labelKey || xKey;
    var valKey = series[0] ? series[0].dataKey : '';
    var targetKey = series[1] ? series[1].dataKey : undefined;
    var min = thresholds && thresholds.min !== undefined ? thresholds.min : 0;

    return safeData.map(function (row) {
      var label = String(row[dimField] !== undefined && row[dimField] !== null ? row[dimField] : '-');
      var parsed = toFiniteNumber(row[valKey]);
      var val = parsed !== null ? parsed : 0;
      var rowTarget = targetKey ? toFiniteNumber(row[targetKey]) : null;
      var target = rowTarget !== null ? rowTarget : (thresholds ? thresholds.target : undefined);
      var inferredMax =
        thresholds && thresholds.max !== undefined
          ? thresholds.max
          : thresholds && thresholds.unit === '%'
            ? 100
            : Math.max(val, target !== undefined ? target : 0, 100);
      var span = Math.max(inferredMax - min, 1);
      var pct = Math.max(0, Math.min(100, ((val - min) / span) * 100));
      var targetPct =
        target !== undefined ? Math.max(0, Math.min(100, ((target - min) / span) * 100)) : undefined;

      var status = 'good';
      if (target !== undefined && target > 0) {
        var ratio = val / target;
        status = ratio >= 1 ? 'good' : ratio >= 0.85 ? 'warn' : 'critical';
      } else {
        status = pct >= 85 ? 'good' : pct >= 60 ? 'warn' : 'critical';
      }

      return {
        label: label,
        value: val,
        target: target,
        min: min,
        max: inferredMax,
        unit: thresholds ? thresholds.unit : undefined,
        pct: roundN(pct, 1),
        targetPct: targetPct !== undefined ? roundN(targetPct, 1) : undefined,
        status: status,
        rawRow: row,
      };
    });
  }

  // ─────────────────────────── 6. Yamazumi ───────────────────────────
  function buildYamazumiData(data, xKey, series, thresholds) {
    var taktTime = thresholds ? thresholds.target : undefined;
    var stations = [];
    for (var i = 0; i < data.length; i++) {
      var row = data[i] || {};
      var total = 0;
      for (var j = 0; j < series.length; j++) {
        var nv = toFiniteNumber(row[series[j].dataKey]);
        total += nv !== null ? Math.max(0, nv) : 0;
      }
      stations.push({
        label: String(row[xKey] !== undefined && row[xKey] !== null ? row[xKey] : ('工位 ' + (i + 1))),
        total: total,
        overTakt: taktTime !== undefined && total > taktTime,
      });
    }

    if (stations.length === 0) {
      return {
        stations: [],
        bottleneckStation: '-',
        bottleneckValue: 0,
        lineBalanceRate: 0,
        taktTime: taktTime,
        overTaktCount: 0,
      };
    }

    var bottleneck = stations[0];
    var sum = 0;
    var overTaktCount = 0;
    for (var k = 0; k < stations.length; k++) {
      sum += stations[k].total;
      if (stations[k].overTakt) overTaktCount++;
      if (stations[k].total > bottleneck.total) bottleneck = stations[k];
    }
    var lob = bottleneck.total > 0 ? roundN((sum / (stations.length * bottleneck.total)) * 100, 1) : 0;

    return {
      stations: stations,
      bottleneckStation: bottleneck.label,
      bottleneckValue: roundN(bottleneck.total, 2),
      lineBalanceRate: lob,
      taktTime: taktTime,
      overTaktCount: overTaktCount,
    };
  }

  // ─────────────────────────── 7. Histogram & Process Capability ───────────────────────────
  function buildHistogramAnalysis(data, xKey, valueKey, seriesName, thresholds, meta, precomputed) {
    if (precomputed && isObj(precomputed.histogram)) {
      var cached = precomputed.histogram;
      return Object.assign({}, cached, {
        displayedCount: Array.isArray(data) ? data.length : cached.sampleCount,
      });
    }

    var safeData = Array.isArray(data) ? data : [];
    var totalCount = safeData.length;
    var notes = [];

    var hasExplicitSpec = Boolean(thresholds && (thresholds.lsl !== undefined || thresholds.usl !== undefined));

    // 规格限只认 lsl / usl；lcl / ucl 是控制图的控制限，不当作规格限（只传控制限 = 没有规格限）
    var lsl = hasExplicitSpec ? thresholds.lsl : undefined;
    var usl = hasExplicitSpec ? thresholds.usl : undefined;
    var lcl = thresholds ? thresholds.lcl : undefined;
    var ucl = thresholds ? thresholds.ucl : undefined;
    var target = thresholds ? thresholds.target : undefined;
    var limitSource = hasExplicitSpec ? 'explicit_spec' : 'none';

    var firstX = safeData[0] ? String(safeData[0][xKey] || '').trim() : '';
    var isPreBinned =
      safeData.length >= 2 &&
      safeData.length <= 24 &&
      (/^\s*[-+]?\d+(?:\.\d+)?\s*[~\-–到]\s*[-+]?\d+/.test(firstX) ||
        /^[<>≤≥]\s*[-+]?\d+/.test(firstX) ||
        /^[\[(]\s*[-+]?\d+/.test(firstX));

    if (isPreBinned) {
      var binsPre = [];
      var sumCount = 0;
      var excludedPre = 0;
      for (var b = 0; b < safeData.length; b++) {
        var r = safeData[b] || {};
        var lbl = String(r[xKey] !== undefined && r[xKey] !== null ? r[xKey] : ('区间 ' + (b + 1)));
        var cnt = toFiniteNumber(r[valueKey]);
        if (cnt === null || cnt < 0) {
          excludedPre++;
          continue;
        }
        var midMatch = lbl.match(/(-?\d+(?:\.\d+)?)\s*[~\-–到,]\s*(-?\d+(?:\.\d+)?)/);
        var lowerNum = midMatch ? Number(midMatch[1]) : 0;
        var upperNum = midMatch ? Number(midMatch[2]) : 0;
        var mid = midMatch ? (lowerNum + upperNum) / 2 : 0;
        var outOfSpec =
          Boolean(midMatch) &&
          ((lsl !== undefined && mid < lsl) || (usl !== undefined && mid > usl));
        binsPre.push({
          label: lbl,
          lower: lowerNum,
          upper: upperNum,
          midpoint: mid,
          count: cnt,
          outOfSpec: outOfSpec,
        });
        sumCount += cnt;
      }
      if (excludedPre > 0) notes.push('已忽略 ' + excludedPre + ' 条无效频数分箱');
      notes.push('已分箱频数表不含原始离散观测值，过程能力 Cp/Cpk 不可用');

      return {
        isPreBinned: true,
        bins: binsPre,
        sampleCount: sumCount,
        totalCount: totalCount,
        validCount: sumCount,
        excludedCount: excludedPre,
        displayedCount: totalCount,
        mean: undefined,
        sigma: undefined,
        cp: undefined,
        cpk: undefined,
        cpu: undefined,
        cpl: undefined,
        lsl: lsl,
        usl: usl,
        lcl: lcl,
        ucl: ucl,
        target: target,
        limitSource: limitSource,
        capabilityStatus: 'unavailable_pre_binned',
        status: binsPre.length > 0 ? 'ok' : 'empty',
        notes: notes,
        methodVersion: METHOD_VERSION,
        valueLabel: seriesName,
      };
    }

    var values = [];
    for (var i = 0; i < safeData.length; i++) {
      var v = toFiniteNumber(safeData[i] ? safeData[i][valueKey] : null);
      if (v !== null) values.push(v);
    }
    var validCount = values.length;
    var excludedCount = totalCount - validCount;
    if (excludedCount > 0) {
      notes.push('已剔除 ' + excludedCount + ' 条缺失或非数值样本');
    }

    if (validCount === 0) {
      return {
        isPreBinned: false,
        bins: [],
        sampleCount: 0,
        totalCount: totalCount,
        validCount: 0,
        excludedCount: excludedCount,
        displayedCount: totalCount,
        mean: undefined,
        sigma: undefined,
        cp: undefined,
        cpk: undefined,
        cpu: undefined,
        cpl: undefined,
        lsl: lsl,
        usl: usl,
        lcl: lcl,
        ucl: ucl,
        target: target,
        limitSource: limitSource,
        capabilityStatus: 'unavailable_empty',
        status: 'empty',
        notes: notes.concat(['暂无有效数值样本']),
        methodVersion: METHOD_VERSION,
        valueLabel: seriesName,
      };
    }

    var sum = 0;
    var min = values[0];
    var max = values[0];
    for (var j = 0; j < validCount; j++) {
      sum += values[j];
      if (values[j] < min) min = values[j];
      if (values[j] > max) max = values[j];
    }
    var mean = sum / validCount;

    if (validCount < 2) {
      var singleOut = (lsl !== undefined && min < lsl) || (usl !== undefined && min > usl);
      notes.push('样本量不足（n < 2），无法估计标准差与 Cp/Cpk');
      return {
        isPreBinned: false,
        bins: [{
          label: String(roundN(min, 3)),
          lower: min,
          upper: min,
          midpoint: min,
          count: 1,
          outOfSpec: singleOut,
        }],
        sampleCount: 1,
        totalCount: totalCount,
        validCount: 1,
        excludedCount: excludedCount,
        displayedCount: totalCount,
        mean: roundN(mean, 3),
        sigma: undefined,
        cp: undefined,
        cpk: undefined,
        cpu: undefined,
        cpl: undefined,
        lsl: lsl,
        usl: usl,
        lcl: lcl,
        ucl: ucl,
        target: target,
        limitSource: limitSource,
        capabilityStatus: 'unavailable_insufficient_samples',
        status: 'insufficient_data',
        notes: notes,
        methodVersion: METHOD_VERSION,
        valueLabel: seriesName,
      };
    }

    var sumSq = 0;
    for (var q = 0; q < validCount; q++) {
      var diff = values[q] - mean;
      sumSq += diff * diff;
    }
    var sigma = Math.sqrt(sumSq / (validCount - 1));
    var span = max - min;

    var bins = [];
    if (span <= 0) {
      var zeroOut = (lsl !== undefined && min < lsl) || (usl !== undefined && min > usl);
      bins.push({
        label: String(roundN(min, 3)),
        lower: min,
        upper: max,
        midpoint: min,
        count: validCount,
        outOfSpec: zeroOut,
      });
    } else {
      var binCount = Math.max(5, Math.min(14, Math.round(1 + Math.log2(validCount))));
      var step = span / binCount;
      var dec = step < 1 ? 2 : step < 10 ? 1 : 0;
      for (var bi = 0; bi < binCount; bi++) {
        var lo = min + bi * step;
        var hi = bi === binCount - 1 ? max : min + (bi + 1) * step;
        var midB = (lo + hi) / 2;
        bins.push({
          label: lo.toFixed(dec) + '~' + hi.toFixed(dec),
          lower: lo,
          upper: hi,
          midpoint: midB,
          count: 0,
          outOfSpec: (lsl !== undefined && hi < lsl) || (usl !== undefined && lo > usl),
        });
      }
      for (var vi = 0; vi < validCount; vi++) {
        var idx = Math.min(binCount - 1, Math.max(0, Math.floor((values[vi] - min) / step)));
        bins[idx].count++;
      }
    }

    var findNearestLabel = function (val) {
      if (val === undefined || bins.length === 0) return undefined;
      for (var bi = 0; bi < bins.length; bi++) {
        if (val >= bins[bi].lower && val <= bins[bi].upper) return bins[bi].label;
      }
      var best = bins[0];
      var bestDist = Math.abs(best.midpoint - val);
      for (var bj = 1; bj < bins.length; bj++) {
        var dist = Math.abs(bins[bj].midpoint - val);
        if (dist < bestDist) { bestDist = dist; best = bins[bj]; }
      }
      return best.label;
    };

    var cp;
    var cpk;
    var cpu;
    var cpl;
    var capabilityStatus = 'unavailable_missing_spec';
    var status = 'ok';

    if (sigma === 0) {
      status = 'zero_variance';
      capabilityStatus = 'unavailable_zero_variance';
      notes.push('样本标准差为 0，过程能力 Cp/Cpk 不可用');
    } else if (lsl !== undefined && usl !== undefined) {
      if (usl <= lsl) {
        capabilityStatus = 'invalid_spec';
        notes.push('规格上限 USL 必须大于下限 LSL，无法计算 Cp/Cpk');
      } else {
        capabilityStatus = 'two_sided';
        cp = roundN((usl - lsl) / (6 * sigma), 2);
        cpu = roundN((usl - mean) / (3 * sigma), 2);
        cpl = roundN((mean - lsl) / (3 * sigma), 2);
        cpk = Math.min(cpu, cpl);
      }
    } else if (usl !== undefined) {
      capabilityStatus = 'one_sided_upper';
      cpu = roundN((usl - mean) / (3 * sigma), 2);
      cpk = cpu;
      notes.push('仅提供规格上限 USL，已按单侧规格计算 Cpk（= Cpu），双侧 Cp 不适用');
    } else if (lsl !== undefined) {
      capabilityStatus = 'one_sided_lower';
      cpl = roundN((mean - lsl) / (3 * sigma), 2);
      cpk = cpl;
      notes.push('仅提供规格下限 LSL，已按单侧规格计算 Cpk（= Cpl），双侧 Cp 不适用');
    } else {
      notes.push('未提供规格限 LSL/USL，无法计算过程能力 Cp/Cpk');
    }

    return {
      isPreBinned: false,
      bins: bins,
      sampleCount: validCount,
      totalCount: totalCount,
      validCount: validCount,
      excludedCount: excludedCount,
      displayedCount: totalCount,
      mean: roundN(mean, 3),
      sigma: roundN(sigma, 3),
      cp: cp,
      cpk: cpk,
      cpu: cpu,
      cpl: cpl,
      lsl: lsl,
      usl: usl,
      lcl: lcl,
      ucl: ucl,
      target: target,
      limitSource: limitSource,
      capabilityStatus: capabilityStatus,
      status: status,
      notes: notes,
      methodVersion: METHOD_VERSION,
      lslBinLabel: findNearestLabel(lsl),
      uslBinLabel: findNearestLabel(usl),
      targetBinLabel: findNearestLabel(target),
      valueLabel: seriesName,
    };
  }

  // ─────────────────────────── 8. Dumbbell ───────────────────────────
  function buildDumbbellRows(data, xKey, series, thresholds) {
    var safeData = Array.isArray(data) ? data : [];
    var beforeSeries = series[0];
    var afterSeries = series[1];
    if (!beforeSeries) {
      return { rows: [], min: 0, max: 1, beforeName: '改善前', afterName: '改善后', unit: thresholds ? thresholds.unit : undefined };
    }

    var beforeName = beforeSeries.name || beforeSeries.dataKey;
    var afterName = afterSeries ? (afterSeries.name || afterSeries.dataKey) : '目标值';
    var rawRows = [];
    for (var i = 0; i < safeData.length; i++) {
      var r = safeData[i] || {};
      var bVal = toFiniteNumber(r[beforeSeries.dataKey]);
      var aVal = afterSeries ? toFiniteNumber(r[afterSeries.dataKey]) : (thresholds && thresholds.target !== undefined ? thresholds.target : null);
      if (bVal === null && aVal === null) continue;
      rawRows.push({
        label: String(r[xKey] !== undefined && r[xKey] !== null ? r[xKey] : ('项 ' + (i + 1))),
        before: bVal !== null ? bVal : 0,
        after: aVal !== null ? aVal : (bVal !== null ? bVal : 0),
        rawRow: r,
      });
    }

    if (rawRows.length === 0) {
      return { rows: [], min: 0, max: 1, beforeName: beforeName, afterName: afterName, unit: thresholds ? thresholds.unit : undefined };
    }

    var min = Infinity;
    var max = -Infinity;
    for (var j = 0; j < rawRows.length; j++) {
      if (rawRows[j].before < min) min = rawRows[j].before;
      if (rawRows[j].after < min) min = rawRows[j].after;
      if (rawRows[j].before > max) max = rawRows[j].before;
      if (rawRows[j].after > max) max = rawRows[j].after;
    }
    var pad = (max - min) * 0.08 || Math.abs(max) * 0.1 || 1;
    var axisMin = min === 0 ? 0 : Math.floor((min - pad) * 10) / 10;
    var axisMax = Math.ceil((max + pad) * 10) / 10;
    var span = axisMax - axisMin || 1;

    var rows = rawRows.map(function (r) {
      var delta = roundN(r.after - r.before, 2);
      var deltaPct = r.before !== 0 ? roundN((delta / Math.abs(r.before)) * 100, 1) : null;
      return {
        label: r.label,
        before: r.before,
        after: r.after,
        delta: delta,
        deltaPct: deltaPct,
        beforePct: Math.max(0, Math.min(100, ((r.before - axisMin) / span) * 100)),
        afterPct: Math.max(0, Math.min(100, ((r.after - axisMin) / span) * 100)),
        rawRow: r.rawRow,
      };
    });

    return {
      rows: rows,
      min: axisMin,
      max: axisMax,
      beforeName: beforeName,
      afterName: afterName,
      unit: thresholds ? thresholds.unit : undefined,
    };
  }

  // ─────────────────────────── 9. Boxplot ───────────────────────────
  function quantile(sorted, p) {
    if (sorted.length === 0) return 0;
    if (sorted.length === 1) return sorted[0];
    var pos = (sorted.length - 1) * p;
    var base = Math.floor(pos);
    var rest = pos - base;
    if (sorted[base + 1] !== undefined) {
      return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
    }
    return sorted[base];
  }

  function buildBoxplotGroups(data, xKey, series, precomputed) {
    if (precomputed && isObj(precomputed.boxplot)) {
      return precomputed.boxplot;
    }
    var safeData = Array.isArray(data) ? data : [];
    if (safeData.length === 0) {
      return { groups: [], globalMin: 0, globalMax: 1, totalCount: 0, validCount: 0, excludedCount: 0 };
    }

    var sample = safeData[0] || {};
    var lowerKeys = {};
    var sampleKeys = Object.keys(sample);
    for (var sk = 0; sk < sampleKeys.length; sk++) {
      lowerKeys[sampleKeys[sk].toLowerCase()] = sampleKeys[sk];
    }
    var findField = function (names) {
      for (var i = 0; i < names.length; i++) {
        if (lowerKeys[names[i]]) return lowerKeys[names[i]];
      }
      return undefined;
    };

    var minK = findField(['min', '最小值']);
    var q1K = findField(['q1', 'p25', '下四分位']);
    var medK = findField(['median', 'med', 'p50', '中位数']);
    var q3K = findField(['q3', 'p75', '上四分位']);
    var maxK = findField(['max', '最大值']);

    var groups = [];
    var excludedCount = 0;
    var validCount = 0;

    if (minK && q1K && medK && q3K && maxK) {
      for (var i = 0; i < safeData.length; i++) {
        var r = safeData[i] || {};
        var min = toFiniteNumber(r[minK]);
        var q1 = toFiniteNumber(r[q1K]);
        var med = toFiniteNumber(r[medK]);
        var q3 = toFiniteNumber(r[q3K]);
        var max = toFiniteNumber(r[maxK]);
        if (min === null || q1 === null || med === null || q3 === null || max === null) {
          excludedCount++;
          continue;
        }
        validCount++;
        groups.push({
          label: String(r[xKey] !== undefined && r[xKey] !== null ? r[xKey] : ('组 ' + (i + 1))),
          min: min,
          q1: q1,
          median: med,
          q3: q3,
          max: max,
          whiskerLow: min,
          whiskerHigh: max,
          outliers: [],
          count: toFiniteNumber(r.count) || toFiniteNumber(r.n) || 1,
          rawRow: r,
        });
      }
    } else {
      var valKey = series[0] ? series[0].dataKey : '';
      var map = {};
      var mapOrder = [];
      for (var j = 0; j < safeData.length; j++) {
        var row = safeData[j] || {};
        var v = toFiniteNumber(row[valKey]);
        if (v === null) {
          excludedCount++;
          continue;
        }
        validCount++;
        var lbl = String(row[xKey] !== undefined && row[xKey] !== null ? row[xKey] : '-');
        if (!map[lbl]) {
          map[lbl] = { values: [], firstRow: row };
          mapOrder.push(lbl);
        }
        map[lbl].values.push(v);
      }

      for (var mo = 0; mo < mapOrder.length; mo++) {
        var label = mapOrder[mo];
        var entry = map[label];
        var sorted = entry.values.slice().sort(function (a, b) { return a - b; });
        var q1v = quantile(sorted, 0.25);
        var medv = quantile(sorted, 0.5);
        var q3v = quantile(sorted, 0.75);
        var iqr = q3v - q1v;
        var lowFence = q1v - 1.5 * iqr;
        var highFence = q3v + 1.5 * iqr;
        var inside = sorted.filter(function (v) { return v >= lowFence && v <= highFence; });
        var outliers = sorted.filter(function (v) { return v < lowFence || v > highFence; });
        groups.push({
          label: label,
          min: sorted[0],
          q1: roundN(q1v, 2),
          median: roundN(medv, 2),
          q3: roundN(q3v, 2),
          max: sorted[sorted.length - 1],
          whiskerLow: inside.length > 0 ? inside[0] : sorted[0],
          whiskerHigh: inside.length > 0 ? inside[inside.length - 1] : sorted[sorted.length - 1],
          outliers: outliers,
          count: sorted.length,
          rawRow: entry.firstRow,
        });
      }
    }

    if (groups.length === 0) {
      return { groups: [], globalMin: 0, globalMax: 1, totalCount: safeData.length, validCount: validCount, excludedCount: excludedCount };
    }
    var gMin = Infinity;
    var gMax = -Infinity;
    for (var gi = 0; gi < groups.length; gi++) {
      if (groups[gi].min < gMin) gMin = groups[gi].min;
      if (groups[gi].max > gMax) gMax = groups[gi].max;
    }
    var span = gMax - gMin || Math.abs(gMax) * 0.1 || 1;
    return {
      groups: groups,
      globalMin: roundN(gMin - span * 0.05, 2),
      globalMax: roundN(gMax + span * 0.05, 2),
      totalCount: safeData.length,
      validCount: validCount,
      excludedCount: excludedCount,
    };
  }

  // ─────────────────────────── 10. Quadrant ───────────────────────────
  function analyzeQuadrantData(data, xKey, yKey, labelKey, thresholds) {
    var safeData = Array.isArray(data) ? data : [];
    var rawPoints = [];
    var excludedCount = 0;
    for (var i = 0; i < safeData.length; i++) {
      var r = safeData[i] || {};
      var x = toFiniteNumber(r[xKey]);
      var y = toFiniteNumber(r[yKey]);
      if (x === null || y === null) {
        excludedCount++;
        continue;
      }
      var lbl = labelKey && r[labelKey] !== undefined && r[labelKey] !== null
        ? String(r[labelKey])
        : ('#' + (i + 1));
      rawPoints.push({ x: x, y: y, label: lbl, rawRow: r });
    }

    if (rawPoints.length === 0) {
      return {
        xMid: 0,
        yMid: 0,
        points: [],
        counts: { q1: 0, q2: 0, q3: 0, q4: 0 },
        excludedCount: excludedCount,
      };
    }

    var sumX = 0;
    var sumY = 0;
    for (var j = 0; j < rawPoints.length; j++) {
      sumX += rawPoints[j].x;
      sumY += rawPoints[j].y;
    }
    var xMid = thresholds && thresholds.xTarget !== undefined
      ? thresholds.xTarget
      : roundN(sumX / rawPoints.length, 2);
    var yMid = thresholds && thresholds.yTarget !== undefined
      ? thresholds.yTarget
      : roundN(sumY / rawPoints.length, 2);

    var counts = { q1: 0, q2: 0, q3: 0, q4: 0 };
    var points = rawPoints.map(function (pt) {
      var right = pt.x >= xMid;
      var top = pt.y >= yMid;
      var quadrant = right && top ? 'q1' : (!right && top ? 'q2' : (!right && !top ? 'q3' : 'q4'));
      counts[quadrant]++;
      var quadrantName =
        quadrant === 'q1' ? '高X·高Y (右上)'
          : quadrant === 'q2' ? '低X·高Y (左上)'
            : quadrant === 'q3' ? '低X·低Y (左下)'
              : '高X·低Y (右下)';
      return {
        x: pt.x,
        y: pt.y,
        label: pt.label,
        quadrant: quadrant,
        quadrantName: quadrantName,
        rawRow: pt.rawRow,
      };
    });

    return { xMid: xMid, yMid: yMid, points: points, counts: counts, excludedCount: excludedCount };
  }

  // ─────────────────────────── 11. Gantt ───────────────────────────
  function buildGanttBars(data, xKey, labelKey, series, thresholds) {
    var safeData = Array.isArray(data) ? data : [];
    var startSeries = series[0];
    var endOrDurationSeries = series[1];
    if (!startSeries || safeData.length === 0) {
      return { mode: 'number', minVal: 0, maxVal: 1, minDisplay: '0', maxDisplay: '1', bars: [] };
    }

    var endKey = endOrDurationSeries ? endOrDurationSeries.dataKey : '';
    var endName = endOrDurationSeries ? endOrDurationSeries.name : '';
    var isDurationMode = Boolean(
      endOrDurationSeries &&
      /(dur|len|mins|minutes|hours|hrs|时长|耗时|工期|分钟|小时)/i.test(endKey + ' ' + endName)
    );

    var parsedItems = [];
    var detectedTime = false;
    var detectedDate = false;

    for (var idx = 0; idx < safeData.length; idx++) {
      var row = safeData[idx] || {};
      var label = String(row[xKey] !== undefined && row[xKey] !== null ? row[xKey] : ('任务 ' + (idx + 1)));
      var group = labelKey && row[labelKey] !== undefined && row[labelKey] !== null ? String(row[labelKey]) : undefined;
      var sParsed = parseGanttTimeValue(row[startSeries.dataKey]);
      if (!sParsed) continue;
      if (sParsed.kind !== 'number') detectedTime = true;
      if (sParsed.hasDate) detectedDate = true;

      var endVal = sParsed.value;
      if (endOrDurationSeries) {
        var rawEnd = row[endOrDurationSeries.dataKey];
        if (isDurationMode) {
          var durNum = toFiniteNumber(rawEnd);
          var dur = durNum !== null ? Math.max(0, durNum) : 0;
          endVal = sParsed.value + (/hour|hr|小时/i.test(endKey + ' ' + endName) && sParsed.kind !== 'number' ? dur * 60 : dur);
        } else {
          var eParsed = parseGanttTimeValue(rawEnd);
          if (eParsed) {
            if (eParsed.kind !== 'number') detectedTime = true;
            if (eParsed.hasDate) detectedDate = true;
            endVal = eParsed.value >= sParsed.value ? eParsed.value : (sParsed.kind === 'time_min' ? eParsed.value + 1440 : sParsed.value);
          }
        }
      }
      if (endVal < sParsed.value) endVal = sParsed.value;

      parsedItems.push({ label: label, group: group, startVal: sParsed.value, endVal: endVal, rawRow: row });
    }

    if (parsedItems.length === 0) {
      return { mode: 'number', minVal: 0, maxVal: 1, minDisplay: '0', maxDisplay: '1', bars: [] };
    }

    var mode = detectedTime ? 'time' : 'number';
    var minVal = Infinity;
    var maxVal = -Infinity;
    for (var pi = 0; pi < parsedItems.length; pi++) {
      if (parsedItems[pi].startVal < minVal) minVal = parsedItems[pi].startVal;
      if (parsedItems[pi].endVal > maxVal) maxVal = parsedItems[pi].endVal;
    }
    var span = Math.max(maxVal - minVal, mode === 'time' ? 30 : 1);

    var targetPct;
    var targetDisplay;
    if (thresholds && thresholds.target !== undefined) {
      targetPct = Math.max(0, Math.min(100, ((thresholds.target - minVal) / span) * 100));
      targetDisplay = formatGanttAxisLabel(thresholds.target, mode, detectedDate);
    }

    var bars = parsedItems.map(function (item) {
      var startPct = Math.max(0, Math.min(100, ((item.startVal - minVal) / span) * 100));
      var rawWidthPct = ((item.endVal - item.startVal) / span) * 100;
      var widthPct = Math.max(1.5, Math.min(100 - startPct, rawWidthPct));
      return {
        label: item.label,
        group: item.group,
        startVal: item.startVal,
        endVal: item.endVal,
        startPct: roundN(startPct, 2),
        widthPct: roundN(widthPct, 2),
        startDisplay: formatGanttAxisLabel(item.startVal, mode, detectedDate),
        endDisplay: formatGanttAxisLabel(item.endVal, mode, detectedDate),
        durationDisplay: formatDurationLabel(item.endVal - item.startVal, mode, thresholds ? thresholds.unit : undefined),
        rawRow: item.rawRow,
      };
    });

    return {
      mode: mode,
      minVal: minVal,
      maxVal: maxVal,
      minDisplay: formatGanttAxisLabel(minVal, mode, detectedDate),
      maxDisplay: formatGanttAxisLabel(maxVal, mode, detectedDate),
      targetPct: targetPct !== undefined ? roundN(targetPct, 2) : undefined,
      targetDisplay: targetDisplay,
      bars: bars,
    };
  }

  // ─────────────────────────── 12. Treemap ───────────────────────────
  function buildTreemapNodes(data, xKey, labelKey, valueKey) {
    var safeData = Array.isArray(data) ? data : [];
    var items = [];
    for (var i = 0; i < safeData.length; i++) {
      var r = safeData[i] || {};
      var v = toFiniteNumber(r[valueKey]);
      if (v === null || v <= 0) continue;
      items.push({
        name: String(r[xKey] !== undefined && r[xKey] !== null ? r[xKey] : ('项 ' + (i + 1))),
        group: labelKey && r[labelKey] !== undefined && r[labelKey] !== null ? String(r[labelKey]) : undefined,
        value: v,
        rawRow: r,
      });
    }
    items.sort(function (a, b) { return b.value - a.value; });

    if (items.length === 0) {
      return { grouped: false, total: 0, topLabel: '-', topSharePct: 0, nodes: [] };
    }

    var total = 0;
    var groupSet = {};
    for (var j = 0; j < items.length; j++) {
      total += items[j].value;
      if (items[j].group) groupSet[items[j].group] = true;
    }
    var denom = total || 1;
    var topItem = items[0];
    var hasMultipleGroups = Boolean(labelKey) && Object.keys(groupSet).length > 1;

    if (!hasMultipleGroups) {
      return {
        grouped: false,
        total: roundN(total, 2),
        topLabel: topItem.name,
        topSharePct: roundN((topItem.value / denom) * 100, 1),
        nodes: items.map(function (it) {
          return {
            name: it.name,
            value: it.value,
            group: it.group,
            sharePct: roundN((it.value / denom) * 100, 1),
          };
        }),
      };
    }

    var groupMap = {};
    var groupOrder = [];
    for (var k = 0; k < items.length; k++) {
      var item = items[k];
      var grp = item.group || '其他';
      if (!groupMap[grp]) { groupMap[grp] = []; groupOrder.push(grp); }
      groupMap[grp].push({
        name: item.name,
        value: item.value,
        group: grp,
        sharePct: roundN((item.value / denom) * 100, 1),
      });
    }

    var nodes = groupOrder.map(function (grp) {
      var children = groupMap[grp];
      var grpSum = 0;
      for (var c = 0; c < children.length; c++) grpSum += children[c].value;
      return {
        name: grp,
        value: roundN(grpSum, 2),
        sharePct: roundN((grpSum / denom) * 100, 1),
        children: children,
      };
    });
    nodes.sort(function (a, b) { return b.value - a.value; });

    return {
      grouped: true,
      total: roundN(total, 2),
      topLabel: topItem.name,
      topSharePct: roundN((topItem.value / denom) * 100, 1),
      nodes: nodes,
    };
  }

  // ─────────────────────────── 13. Tornado ───────────────────────────
  function buildTornadoRows(data, labelKey, series, thresholds) {
    var safeData = Array.isArray(data) ? data : [];
    var s0 = series[0];
    var s1 = series[1];
    if (!s0 || safeData.length === 0) {
      return { baseline: 0, baselinePct: 50, min: 0, max: 0, lowName: '负向', highName: '正向', unit: thresholds ? thresholds.unit : undefined, rows: [] };
    }

    var rawList = [];
    for (var i = 0; i < safeData.length; i++) {
      var r = safeData[i] || {};
      var label = String(r[labelKey] !== undefined && r[labelKey] !== null ? r[labelKey] : ('因子 ' + (i + 1)));
      var v0 = toFiniteNumber(r[s0.dataKey]);
      if (s1) {
        var v1 = toFiniteNumber(r[s1.dataKey]);
        if (v0 === null && v1 === null) continue;
        var a = v0 !== null ? v0 : 0;
        var b = v1 !== null ? v1 : 0;
        rawList.push({ label: label, low: Math.min(a, b), high: Math.max(a, b), rawRow: r });
      } else {
        if (v0 === null) continue;
        var baseFallback = thresholds && thresholds.target !== undefined ? thresholds.target : 0;
        rawList.push({ label: label, low: Math.min(v0, baseFallback), high: Math.max(v0, baseFallback), rawRow: r });
      }
    }

    if (rawList.length === 0) {
      return { baseline: 0, baselinePct: 50, min: 0, max: 0, lowName: s0.name, highName: s1 ? s1.name : '正向', unit: thresholds ? thresholds.unit : undefined, rows: [] };
    }

    var hasNegative = rawList.some(function (r) { return r.low < 0; });
    var sumLow = 0;
    var sumHigh = 0;
    for (var j = 0; j < rawList.length; j++) { sumLow += rawList[j].low; sumHigh += rawList[j].high; }
    var inferredBase = hasNegative ? 0 : roundN((sumLow + sumHigh) / (2 * rawList.length), 2);
    var baseline = thresholds && thresholds.target !== undefined ? thresholds.target : inferredBase;

    var min = baseline;
    var max = baseline;
    for (var k = 0; k < rawList.length; k++) {
      if (rawList[k].low < min) min = rawList[k].low;
      if (rawList[k].high > max) max = rawList[k].high;
    }
    var pad = (max - min) * 0.08 || 1;
    var axisMin = min - pad;
    var axisMax = max + pad;
    var span = axisMax - axisMin || 1;
    var baselinePct = ((baseline - axisMin) / span) * 100;

    var rows = rawList.map(function (r) {
      var leftBound = Math.min(r.low, baseline);
      var rightBound = Math.max(r.high, baseline);
      var leftPct = ((leftBound - axisMin) / span) * 100;
      var rightPct = ((rightBound - axisMin) / span) * 100;
      return {
        label: r.label,
        low: r.low,
        high: r.high,
        swing: roundN(r.high - r.low, 2),
        leftPct: roundN(Math.max(0, leftPct), 2),
        leftWidthPct: roundN(Math.max(0, baselinePct - leftPct), 2),
        rightWidthPct: roundN(Math.max(0, rightPct - baselinePct), 2),
        rawRow: r.rawRow,
      };
    });
    rows.sort(function (a, b) { return b.swing - a.swing; });

    return {
      baseline: baseline,
      baselinePct: roundN(baselinePct, 2),
      min: axisMin,
      max: axisMax,
      lowName: s1 ? s0.name : '低位 / 负向',
      highName: s1 ? s1.name : s0.name,
      unit: thresholds ? thresholds.unit : undefined,
      rows: rows,
    };
  }

  // ─────────────────────────── 14. VSM ───────────────────────────
  function buildVsmAnalysis(data, xKey, labelKey, series, thresholds) {
    var safeData = Array.isArray(data) ? data : [];
    var vaKey = series[0] ? series[0].dataKey : '';
    var nvaKey = series[1] ? series[1].dataKey : undefined;
    var wipKey = series[2] ? series[2].dataKey : undefined;

    if (!vaKey || safeData.length === 0) {
      return { totalVa: 0, totalNva: 0, totalLeadTime: 0, totalWip: 0, pcePct: 0, bottleneckStep: '-', unit: (thresholds && thresholds.unit) || 'min', steps: [] };
    }

    var steps = safeData.map(function (r, idx) {
      var va = Math.max(0, toFiniteNumber(r[vaKey]) || 0);
      var nva = nvaKey ? Math.max(0, toFiniteNumber(r[nvaKey]) || 0) : 0;
      var wip = wipKey ? Math.max(0, toFiniteNumber(r[wipKey]) || 0) : undefined;
      var leadTime = va + nva;
      return {
        label: String(r[xKey] !== undefined && r[xKey] !== null ? r[xKey] : ('工序 ' + (idx + 1))),
        owner: labelKey && r[labelKey] !== undefined && r[labelKey] !== null ? String(r[labelKey]) : undefined,
        va: roundN(va, 2),
        nva: roundN(nva, 2),
        wip: wip !== undefined ? roundN(wip, 1) : undefined,
        leadTime: roundN(leadTime, 2),
        pcePct: leadTime > 0 ? roundN((va / leadTime) * 100, 1) : 0,
        rawRow: r,
      };
    });

    var totalVa = 0;
    var totalNva = 0;
    var totalWip = 0;
    var bottleneck = steps[0];
    for (var i = 0; i < steps.length; i++) {
      totalVa += steps[i].va;
      totalNva += steps[i].nva;
      totalWip += steps[i].wip || 0;
      if (steps[i].nva > bottleneck.nva) bottleneck = steps[i];
    }
    var totalLeadTime = totalVa + totalNva;

    return {
      totalVa: roundN(totalVa, 2),
      totalNva: roundN(totalNva, 2),
      totalLeadTime: roundN(totalLeadTime, 2),
      totalWip: roundN(totalWip, 1),
      pcePct: totalLeadTime > 0 ? roundN((totalVa / totalLeadTime) * 100, 1) : 0,
      bottleneckStep: bottleneck ? bottleneck.label : '-',
      unit: (thresholds && thresholds.unit) || 'min',
      steps: steps,
    };
  }

  // ─────────────────────────── 15. Andon ───────────────────────────
  function buildAndonTiles(data, xKey, labelKey, series, thresholds) {
    var safeData = Array.isArray(data) ? data : [];
    var primary = series[0];
    var secondary = series[1];
    var counts = { good: 0, warn: 0, critical: 0, idle: 0 };

    var tiles = safeData.map(function (row, idx) {
      var label = String(row[xKey] !== undefined && row[xKey] !== null ? row[xKey] : ('工位 ' + (idx + 1)));
      var val = primary ? (toFiniteNumber(row[primary.dataKey]) || 0) : 0;
      var secVal = secondary ? toFiniteNumber(row[secondary.dataKey]) : null;
      var rawState = labelKey && row[labelKey] !== undefined && row[labelKey] !== null ? String(row[labelKey]).trim() : '';

      var status = 'good';
      var statusText = rawState || '正常';

      if (rawState) {
        if (/(停机|故障|报警|异常|严重|down|fault|error|alarm|stop)/i.test(rawState)) {
          status = 'critical';
        } else if (/(预警|换型|调试|等待|慢|偏低|warn|setup|hold|slow)/i.test(rawState)) {
          status = 'warn';
        } else if (/(待机|离线|计划|停线|休息|idle|off|standby)/i.test(rawState)) {
          status = 'idle';
        } else {
          status = 'good';
        }
      } else if (thresholds && thresholds.target !== undefined && thresholds.target > 0) {
        var ratio = val / thresholds.target;
        if (ratio >= 1) { status = 'good'; statusText = '达标'; }
        else if (ratio >= 0.85) { status = 'warn'; statusText = '预警'; }
        else { status = 'critical'; statusText = '异常'; }
      }

      counts[status]++;
      return {
        label: label,
        status: status,
        statusText: statusText,
        value: val,
        secondaryValue: secVal !== null ? secVal : undefined,
        unit: thresholds ? thresholds.unit : undefined,
        rawRow: row,
      };
    });

    return {
      tiles: tiles,
      counts: counts,
      metricName: primary ? primary.name : '指标',
      secondaryName: secondary ? secondary.name : undefined,
    };
  }

  // ─────────────────────────── 16. Sankey ───────────────────────────
  function buildSankeyGraph(data, sourceKey, targetKey, valueKey) {
    var safeData = Array.isArray(data) ? data : [];
    var tgtField = targetKey || 'target';
    var rawEdges = [];
    for (var i = 0; i < safeData.length; i++) {
      var r = safeData[i] || {};
      var src = String(r[sourceKey] !== undefined && r[sourceKey] !== null ? r[sourceKey] : '').trim();
      var tgt = String(r[tgtField] !== undefined && r[tgtField] !== null ? r[tgtField] : '').trim();
      var val = toFiniteNumber(r[valueKey]);
      if (!src || !tgt || src === tgt || val === null || val <= 0) continue;
      rawEdges.push({ source: src, target: tgt, value: val });
    }

    if (rawEdges.length === 0) {
      return { nodes: [], links: [], totalFlow: 0, layerCount: 0, width: 640, height: 240, nodeWidth: 14 };
    }

    var edgeMap = {};
    var edgeOrder = [];
    var nodeIds = {};
    var nodeIdList = [];
    var addNode = function (id) {
      if (!nodeIds[id]) { nodeIds[id] = true; nodeIdList.push(id); }
    };

    for (var j = 0; j < rawEdges.length; j++) {
      var e = rawEdges[j];
      addNode(e.source);
      addNode(e.target);
      var key = e.source + '->' + e.target;
      if (!edgeMap[key]) {
        edgeMap[key] = { source: e.source, target: e.target, value: e.value };
        edgeOrder.push(key);
      } else {
        edgeMap[key].value += e.value;
      }
    }
    var edges = edgeOrder.map(function (k) { return edgeMap[k]; });

    var inDeg = {};
    var outAdj = {};
    for (var ni = 0; ni < nodeIdList.length; ni++) {
      inDeg[nodeIdList[ni]] = 0;
      outAdj[nodeIdList[ni]] = [];
    }
    for (var ei = 0; ei < edges.length; ei++) {
      inDeg[edges[ei].target] = (inDeg[edges[ei].target] || 0) + 1;
      outAdj[edges[ei].source].push(edges[ei].target);
    }

    var layerOf = {};
    var queue = [];
    for (var qi = 0; qi < nodeIdList.length; qi++) {
      if ((inDeg[nodeIdList[qi]] || 0) === 0) {
        layerOf[nodeIdList[qi]] = 0;
        queue.push(nodeIdList[qi]);
      }
    }
    if (queue.length === 0) {
      layerOf[nodeIdList[0]] = 0;
      queue.push(nodeIdList[0]);
    }

    var visitedSteps = 0;
    var maxSteps = nodeIdList.length * edges.length + 20;
    while (queue.length > 0 && visitedSteps < maxSteps) {
      visitedSteps++;
      var cur = queue.shift();
      var nextLayer = (layerOf[cur] || 0) + 1;
      var nbrs = outAdj[cur] || [];
      for (var nbi = 0; nbi < nbrs.length; nbi++) {
        var nxt = nbrs[nbi];
        if ((layerOf[nxt] === undefined ? -1 : layerOf[nxt]) < nextLayer && nextLayer < nodeIdList.length) {
          layerOf[nxt] = nextLayer;
          queue.push(nxt);
        }
      }
    }
    for (var fi = 0; fi < nodeIdList.length; fi++) {
      if (layerOf[nodeIdList[fi]] === undefined) layerOf[nodeIdList[fi]] = 0;
    }

    var inSum = {};
    var outSum = {};
    for (var si = 0; si < edges.length; si++) {
      outSum[edges[si].source] = (outSum[edges[si].source] || 0) + edges[si].value;
      inSum[edges[si].target] = (inSum[edges[si].target] || 0) + edges[si].value;
    }
    var nodeVal = {};
    var totalFlow = 0;
    for (var vi = 0; vi < nodeIdList.length; vi++) {
      var nid = nodeIdList[vi];
      var nv = Math.max(inSum[nid] || 0, outSum[nid] || 0);
      nodeVal[nid] = nv;
      if (layerOf[nid] === 0) totalFlow += outSum[nid] || nv;
    }
    if (totalFlow <= 0) {
      for (var ti = 0; ti < edges.length; ti++) totalFlow += edges[ti].value;
    }

    var layerCount = 1;
    var layers = {};
    for (var li = 0; li < nodeIdList.length; li++) {
      var id = nodeIdList[li];
      var lyr = layerOf[id] || 0;
      if (lyr + 1 > layerCount) layerCount = lyr + 1;
      if (!layers[lyr]) layers[lyr] = [];
      layers[lyr].push(id);
    }

    var maxNodesInLayer = 1;
    for (var lIdx = 0; lIdx < layerCount; lIdx++) {
      var arr = layers[lIdx] || [];
      arr.sort(function (a, b) { return (nodeVal[b] || 0) - (nodeVal[a] || 0); });
      if (arr.length > maxNodesInLayer) maxNodesInLayer = arr.length;
    }

    var width = 640;
    var nodeWidth = 14;
    var padX = 110;
    var padY = 18;
    var nodeGap = 14;
    var height = Math.max(220, maxNodesInLayer * 38 + padY * 2);
    var usableH = height - padY * 2;
    var layerMaxTotal = 1;
    for (var lm = 0; lm < layerCount; lm++) {
      var lSum = 0;
      var lArr = layers[lm] || [];
      for (var li2 = 0; li2 < lArr.length; li2++) lSum += nodeVal[lArr[li2]] || 0;
      if (lSum > layerMaxTotal) layerMaxTotal = lSum;
    }
    var minGapHeight = Math.max(0, maxNodesInLayer - 1) * nodeGap;
    var pxPerUnit = Math.max(0.2, (usableH - minGapHeight) / layerMaxTotal);

    var nodeColor = function (id, layer) {
      if (/(未平衡|unbalanced)/i.test(id)) return '#D97706';
      if (/(废品|报废|损耗|损失|故障|scrap|loss|waste)/i.test(id)) return '#DC2626';
      if (/(返工|返修|重工|rework|repair)/i.test(id)) return '#D97706';
      if (/(良品|合格|入库|产出|有效|good|pass|ok)/i.test(id)) return '#16A34A';
      return CHART_COLORS[layer % CHART_COLORS.length];
    };

    var nodeMap = {};
    var nodes = [];
    for (var lx = 0; lx < layerCount; lx++) {
      var list = layers[lx] || [];
      var x = layerCount === 1 ? width / 2 - nodeWidth / 2 : padX + (lx / (layerCount - 1)) * (width - padX * 2 - nodeWidth);
      var totalH = 0;
      for (var ai = 0; ai < list.length; ai++) {
        totalH += Math.max(10, (nodeVal[list[ai]] || 0) * pxPerUnit);
      }
      totalH += Math.max(0, list.length - 1) * nodeGap;
      var curY = Math.max(padY, (height - totalH) / 2);

      for (var bi = 0; bi < list.length; bi++) {
        var bId = list[bi];
        var v = nodeVal[bId] || 0;
        var nh = Math.max(10, v * pxPerUnit);
        var nd = {
          id: bId,
          layer: lx,
          x: roundN(x, 1),
          y: roundN(curY, 1),
          height: roundN(nh, 1),
          value: roundN(v, 2),
          color: nodeColor(bId, lx),
        };
        nodeMap[bId] = nd;
        nodes.push(nd);
        curY += nh + nodeGap;
      }
    }

    var srcOffset = {};
    var tgtOffset = {};
    var sortedEdges = edges.slice().sort(function (a, b) {
      var ay = nodeMap[a.source] ? nodeMap[a.source].y : 0;
      var by = nodeMap[b.source] ? nodeMap[b.source].y : 0;
      return ay !== by ? ay - by : b.value - a.value;
    });

    var links = [];
    for (var le = 0; le < sortedEdges.length; le++) {
      var edge = sortedEdges[le];
      var srcN = nodeMap[edge.source];
      var tgtN = nodeMap[edge.target];
      if (!srcN || !tgtN) continue;
      var sOff = srcOffset[edge.source] || 0;
      var tOff = tgtOffset[edge.target] || 0;
      var hSrc = srcN.value > 0 ? (edge.value / srcN.value) * srcN.height : 4;
      var hTgt = tgtN.value > 0 ? (edge.value / tgtN.value) * tgtN.height : 4;
      var sy0 = srcN.y + sOff;
      var sy1 = sy0 + Math.max(2, hSrc);
      var ty0 = tgtN.y + tOff;
      var ty1 = ty0 + Math.max(2, hTgt);
      srcOffset[edge.source] = sOff + Math.max(2, hSrc);
      tgtOffset[edge.target] = tOff + Math.max(2, hTgt);
      links.push({
        source: edge.source,
        target: edge.target,
        value: roundN(edge.value, 2),
        shareOfTotalPct: totalFlow > 0 ? roundN((edge.value / totalFlow) * 100, 1) : 0,
        sx: srcN.x + nodeWidth,
        tx: tgtN.x,
        sy0: roundN(sy0, 1),
        sy1: roundN(sy1, 1),
        ty0: roundN(ty0, 1),
        ty1: roundN(ty1, 1),
        color: /(未平衡|unbalanced)/i.test(edge.target)
          ? '#D97706'
          : (/(废品|报废|损耗|损失|loss)/i.test(edge.target) ? '#DC2626' : srcN.color),
      });
    }

    return {
      nodes: nodes,
      links: links,
      totalFlow: roundN(totalFlow, 2),
      layerCount: layerCount,
      width: width,
      height: height,
      nodeWidth: nodeWidth,
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 5 大制造语义分析预设内核（Issue #102）
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * 预设 1: energy_flow -> Sankey 能耗流向与平衡分析
   */
  function analyzeEnergyFlow(data, xKey, labelKey, series, thresholds, meta) {
    var safeData = Array.isArray(data) ? data : [];
    var safeMeta = isObj(meta) ? meta : {};
    var valKey = series && series[0] ? series[0].dataKey : 'value';
    var tgtKey = labelKey || 'target';
    var basisKey = safeMeta.basisKey || 'basis';
    var unit = safeMeta.unit || (thresholds && thresholds.unit) || '';
    var notes = [];
    var flags = [];

    var rowUnits = {};
    var cleanEdges = [];
    var excludedCount = 0;
    var hasEstimated = safeMeta.energyBasis === 'allocated_estimated';
    var explicitLossTotal = 0;
    var explicitUnbalancedTotal = 0;

    for (var i = 0; i < safeData.length; i++) {
      var r = safeData[i] || {};
      var src = String(r[xKey] !== undefined && r[xKey] !== null ? r[xKey] : '').trim();
      var tgt = String(r[tgtKey] !== undefined && r[tgtKey] !== null ? r[tgtKey] : '').trim();
      var val = toFiniteNumber(r[valKey]);
      if (typeof r.unit === 'string' && r.unit.trim()) rowUnits[r.unit.trim()] = true;
      var basis = typeof r[basisKey] === 'string'
        ? r[basisKey].trim().toLowerCase()
        : (typeof r.metering_basis === 'string' ? r.metering_basis.trim().toLowerCase() : '');
      if (basis === 'allocated_estimated' || basis === 'estimated') hasEstimated = true;
      if (!src || !tgt || val === null || val <= 0) {
        if (val === null) excludedCount++;
        continue;
      }
      var isUnbalancedNode = basis === 'unbalanced' || /(未平衡|unbalanced)/i.test(tgt);
      var isExplicitLoss =
        !isUnbalancedNode &&
        (basis === 'loss' || /(损失|损耗|散失|废热|loss)/i.test(tgt));
      if (isExplicitLoss) explicitLossTotal += val;
      if (isUnbalancedNode) explicitUnbalancedTotal += val;
      cleanEdges.push({
        source: src,
        target: tgt,
        value: val,
        basis: basis || (isExplicitLoss ? 'loss' : (isUnbalancedNode ? 'unbalanced' : (safeMeta.energyBasis || 'direct_measured'))),
        isExplicitLoss: isExplicitLoss,
        isUnbalanced: isUnbalancedNode,
      });
    }

    var distinctUnits = Object.keys(rowUnits);
    var mixedUnits = distinctUnits.length > 1 && !safeMeta.conversionBasis;
    if (mixedUnits) {
      flags.push('mixed_units');
      notes.push('检测到多种能量单位（' + distinctUnits.join(' / ') + '）混用且未声明折算基准，禁止直接加总');
    }
    if (excludedCount > 0) {
      flags.push('missing_meter');
      notes.push('存在 ' + excludedCount + ' 条缺失或无效计量读数');
    }
    if (hasEstimated) {
      flags.push('estimated');
      notes.push('包含分摊或估算口径能耗节点，并非全量直测仪表读数');
    }

    // Compute balance & detect residual (unbalanced = input - allocated; NOT loss unless explicit!)
    var inflowByNode = {};
    var outflowByNode = {};
    var nodeList = [];
    var nodeSeen = {};
    for (var j = 0; j < cleanEdges.length; j++) {
      var ce = cleanEdges[j];
      if (!nodeSeen[ce.source]) { nodeSeen[ce.source] = true; nodeList.push(ce.source); }
      if (!nodeSeen[ce.target]) { nodeSeen[ce.target] = true; nodeList.push(ce.target); }
      outflowByNode[ce.source] = (outflowByNode[ce.source] || 0) + ce.value;
      inflowByNode[ce.target] = (inflowByNode[ce.target] || 0) + ce.value;
    }

    var roots = nodeList.filter(function (n) { return !inflowByNode[n]; });
    var rootOutflow = 0;
    for (var ri = 0; ri < roots.length; ri++) rootOutflow += outflowByNode[roots[ri]] || 0;

    var declaredTotalInput = safeMeta.totalInput !== undefined
      ? safeMeta.totalInput
      : (thresholds && thresholds.target !== undefined ? thresholds.target : undefined);

    var augmentedEdges = cleanEdges.slice();
    var addedResidual = 0;

    // Case A: intermediate junction node receives more inflow than allocated outflow (e.g. 进线->总表=100, 总表->A=50, B=30)
    for (var ni = 0; ni < nodeList.length; ni++) {
      var nid = nodeList[ni];
      var inV = inflowByNode[nid] || 0;
      var outV = outflowByNode[nid] || 0;
      if (inV > 0 && outV > 0 && inV - outV > 1e-6) {
        var diff = roundN(inV - outV, 2);
        var targetLabel = '未平衡量';
        augmentedEdges.push({
          source: nid,
          target: targetLabel,
          value: diff,
          basis: 'unbalanced',
          isExplicitLoss: false,
          isUnbalanced: true,
        });
        addedResidual += diff;
      }
    }

    // Case B: explicit totalInput threshold / meta exceeds root outflow
    if (addedResidual === 0 && declaredTotalInput !== undefined && declaredTotalInput > rootOutflow + 1e-6) {
      var rootSrc = roots[0] || '总输入';
      var diffRoot = roundN(declaredTotalInput - rootOutflow, 2);
      augmentedEdges.push({
        source: rootSrc,
        target: '未平衡量',
        value: diffRoot,
        basis: 'unbalanced',
        isExplicitLoss: false,
        isUnbalanced: true,
      });
      addedResidual += diffRoot;
    }

    var graphData = augmentedEdges.map(function (ed) {
      var rowObj = {};
      rowObj[xKey] = ed.source;
      rowObj[tgtKey] = ed.target;
      rowObj[valKey] = ed.value;
      return rowObj;
    });
    var graph = buildSankeyGraph(graphData, xKey, tgtKey, valKey);

    var totalInput = declaredTotalInput !== undefined ? roundN(declaredTotalInput, 2) : graph.totalFlow;
    var unbalancedResidual = roundN(explicitUnbalancedTotal + addedResidual, 2);
    var allocatedOutput = roundN(Math.max(0, totalInput - unbalancedResidual), 2);
    var unbalancedPct = totalInput > 0 ? roundN((unbalancedResidual / totalInput) * 100, 1) : 0;

    if (unbalancedResidual > 0) {
      notes.push('总输入 ' + totalInput + unit + ' 与已分配去向合计 ' + allocatedOutput + unit + ' 存在未平衡量 ' + unbalancedResidual + unit + '（仅在具备损失依据时才归类为损失）');
    }

    return {
      preset: 'energy_flow',
      methodVersion: METHOD_VERSION,
      unit: unit,
      energyType: safeMeta.energyType,
      energyBasis: safeMeta.energyBasis || (hasEstimated ? 'allocated_estimated' : 'direct_measured'),
      conversionBasis: safeMeta.conversionBasis,
      source: safeMeta.source,
      coverage: safeMeta.coverage,
      totalInput: totalInput,
      allocatedOutput: allocatedOutput,
      explicitLoss: roundN(explicitLossTotal, 2),
      unbalancedResidual: unbalancedResidual,
      unbalancedPct: unbalancedPct,
      mixedUnits: mixedUnits,
      flags: flags,
      notes: notes,
      graph: graph,
      excludedCount: excludedCount,
    };
  }

  var planField = /plan|target|目标|计划|排产/i;
  var actualField = /actual|output|good|产出|实际|良品|完成/i;

  // 普通双线图没有预设的列顺序契约，只接受两个角色都明确的原始列名。
  function productionPair(keys) {
    if (keys.length !== 2) return null;
    var exact = function (pattern) {
      return keys.find(function (k) { return typeof k === 'string' && pattern.exec(k)?.[0] === k; });
    };
    var plan = exact(planField);
    var actual = exact(actualField);
    return plan && actual ? [plan, actual] : null;
  }

  function productionGap(rows, xKey, keys, unit) {
    var pair = productionPair(keys);
    if (!pair || rows.length < 2 || rows.some(function (r) { return r[xKey] == null || !String(r[xKey]).trim(); })) return '';
    var analysis = analyzeProductionAttainment(rows, xKey, pair.map(function (k) { return { dataKey: k, name: k }; }));
    var pts = analysis.points;
    if (new Set(pts.map(function (p) { return p.bucket; })).size !== pts.length) return '';
    var valid = pts.filter(function (p) { return p.variance !== null && p.actual >= 0 && p.plan >= 0; });
    var low = valid.reduce(function (v, p) { return Math.min(v, p.variance); }, 0);
    if (!low) return '';
    var worst = valid.filter(function (p) { return p.variance === low; });
    return (valid.length < pts.length ? '已报数据中，' : '') + worst[0].bucket +
      (worst.length > 1 ? '等 ' + worst.length + ' 个时段并列' : '') + '少于计划 ' + (-low) + (unit || '') + '（最大缺口）';
  }

  /**
   * 预设 2: production_attainment -> 计划与实际产出达成分析
   */
  function analyzeProductionAttainment(data, xKey, series, thresholds, meta) {
    var safeData = Array.isArray(data) ? data : [];
    var safeSeries = Array.isArray(series) ? series : [];
    var safeMeta = isObj(meta) ? meta : {};
    var unit = safeMeta.unit || (thresholds && thresholds.unit) || '';

    var planSeries = null;
    var actualSeries = null;
    for (var si = 0; si < safeSeries.length; si++) {
      var s = safeSeries[si];
      var keyAndName = (s.dataKey + ' ' + s.name).toLowerCase();
      if (!planSeries && planField.test(keyAndName)) {
        planSeries = s;
      } else if (!actualSeries && actualField.test(keyAndName)) {
        actualSeries = s;
      }
    }
    if (!planSeries && safeSeries.length >= 2) planSeries = safeSeries[0];
    if (!actualSeries && safeSeries.length >= 2) {
      actualSeries = safeSeries[0] === planSeries ? safeSeries[1] : safeSeries[0];
    }
    if (!actualSeries && safeSeries.length === 1) actualSeries = safeSeries[0];

    var planKey = safeMeta.targetKey || (planSeries ? planSeries.dataKey : '');
    var actualKey = actualSeries ? actualSeries.dataKey : '';
    var scalarPlan = thresholds && thresholds.target !== undefined ? thresholds.target : null;

    var latestObservedIdx = -1;
    var parsedRows = [];
    var shifts = {};
    var planVersions = {};
    var unreportedCount = 0;
    var confirmedZeroCount = 0;

    for (var i = 0; i < safeData.length; i++) {
      var row = safeData[i] || {};
      var bucket = String(row[xKey] !== undefined && row[xKey] !== null ? row[xKey] : ('#' + (i + 1)));
      var pVal = planKey ? toFiniteNumber(row[planKey]) : scalarPlan;
      var aVal = actualKey ? toFiniteNumber(row[actualKey]) : null;
      if (aVal !== null) {
        latestObservedIdx = i;
        if (aVal === 0) confirmedZeroCount++;
      } else {
        unreportedCount++;
      }
      if (typeof row.shift === 'string' && row.shift.trim()) shifts[row.shift.trim()] = true;
      if (typeof row.plan_version === 'string' && row.plan_version.trim()) planVersions[row.plan_version.trim()] = true;
      parsedRows.push({
        bucket: bucket,
        plan: pVal !== null ? Math.max(0, pVal) : null,
        actual: aVal !== null ? Math.max(0, aVal) : null,
        shift: typeof row.shift === 'string' ? row.shift.trim() : undefined,
        planVersion: typeof row.plan_version === 'string' ? row.plan_version.trim() : undefined,
        rawRow: row,
      });
    }

    var cumPlan = 0;
    var cumActual = 0;
    var observedPlanAtCutoff = 0;
    var observedActualAtCutoff = 0;
    var fullWindowPlanTotal = 0;
    var points = [];

    for (var j = 0; j < parsedRows.length; j++) {
      var pr = parsedRows[j];
      var pInc = pr.plan !== null ? pr.plan : 0;
      cumPlan += pInc;
      fullWindowPlanTotal += pInc;

      var isBeforeOrAtCutoff = latestObservedIdx >= 0 && j <= latestObservedIdx;
      if (isBeforeOrAtCutoff && pr.actual !== null) {
        cumActual += pr.actual;
      }

      var curCumActual = isBeforeOrAtCutoff ? roundN(cumActual, 2) : null;
      if (j === latestObservedIdx) {
        observedPlanAtCutoff = roundN(cumPlan, 2);
        observedActualAtCutoff = roundN(cumActual, 2);
      }

      var variance = pr.actual !== null && pr.plan !== null ? roundN(pr.actual - pr.plan, 2) : null;
      var cumVariance = curCumActual !== null ? roundN(curCumActual - cumPlan, 2) : null;
      var attainmentPct = pr.actual !== null && pr.plan !== null && pr.plan > 0
        ? roundN((pr.actual / pr.plan) * 100, 1)
        : null;
      var cumAttainmentPct = curCumActual !== null && cumPlan > 0
        ? roundN((curCumActual / cumPlan) * 100, 1)
        : null;

      points.push({
        bucket: pr.bucket,
        plan: pr.plan,
        actual: pr.actual,
        cumPlan: roundN(cumPlan, 2),
        cumActual: curCumActual,
        variance: variance,
        cumVariance: cumVariance,
        attainmentPct: attainmentPct,
        cumAttainmentPct: cumAttainmentPct,
        isObserved: pr.actual !== null,
        isConfirmedZero: pr.actual === 0,
        isUnreported: pr.actual === null,
        isAfterCutoff: latestObservedIdx >= 0 && j > latestObservedIdx,
        shift: pr.shift,
        planVersion: pr.planVersion,
      });
    }

    var summaryPlan = latestObservedIdx >= 0 ? observedPlanAtCutoff : roundN(fullWindowPlanTotal, 2);
    var summaryActual = latestObservedIdx >= 0 ? observedActualAtCutoff : 0;
    var summaryVariance = latestObservedIdx >= 0 ? roundN(summaryActual - summaryPlan, 2) : null;
    var summaryAttainment = latestObservedIdx >= 0 && summaryPlan > 0
      ? roundN((summaryActual / summaryPlan) * 100, 1)
      : null;

    var notes = [];
    if (latestObservedIdx < 0) {
      notes.push('当前时间窗内暂无实际产出观测值（全部桶为未报状态）');
    } else if (latestObservedIdx < parsedRows.length - 1) {
      notes.push('实际累计线已截断至最新观测桶「' + parsedRows[latestObservedIdx].bucket + '」，后续仅保留计划线');
    }
    if (summaryPlan <= 0 && latestObservedIdx >= 0) {
      notes.push('截止观测点计划数量为 0，达成率不可用（避免除以零）');
    }
    if (unreportedCount > 0 && latestObservedIdx >= 0) {
      notes.push('存在 ' + unreportedCount + ' 个未报/缺失产出时段（与确认 0 产出严格区分）');
    }
    if (confirmedZeroCount > 0) {
      notes.push('其中 ' + confirmedZeroCount + ' 个时段为已确认 0 产出');
    }
    var planVersionList = Object.keys(planVersions);
    if (planVersionList.length > 1) {
      notes.push('窗内存在多版本计划变更（' + planVersionList.join(' -> ') + '）');
    }
    var shiftList = Object.keys(shifts);
    if (shiftList.length > 1) {
      notes.push('跨班次数据：' + shiftList.join(' / '));
    }

    return {
      preset: 'production_attainment',
      methodVersion: METHOD_VERSION,
      unit: unit,
      planName: planSeries ? planSeries.name : '计划产量',
      actualName: actualSeries ? actualSeries.name : '实际产出',
      planVersion: safeMeta.planVersion || planVersionList[planVersionList.length - 1],
      actualBasis: safeMeta.actualBasis || 'total',
      timezone: safeMeta.timezone,
      source: safeMeta.source,
      coverage: safeMeta.coverage,
      asOf: safeMeta.asOf,
      latestObservedBucket: latestObservedIdx >= 0 ? parsedRows[latestObservedIdx].bucket : undefined,
      latestObservedIndex: latestObservedIdx,
      observedPlanTotal: summaryPlan,
      observedActualTotal: summaryActual,
      fullWindowPlanTotal: roundN(fullWindowPlanTotal, 2),
      variance: summaryVariance,
      attainmentPct: summaryAttainment,
      planZeroUnavailable: summaryPlan <= 0,
      unreportedCount: unreportedCount,
      confirmedZeroCount: confirmedZeroCount,
      points: points,
      notes: notes,
    };
  }

  /**
   * 预设 3: resource_load -> 堆叠负荷与可用产能参考线
   */
  function analyzeResourceLoad(data, xKey, series, thresholds, meta) {
    var safeData = Array.isArray(data) ? data : [];
    var safeSeries = Array.isArray(series) ? series : [];
    var safeMeta = isObj(meta) ? meta : {};
    var unit = safeMeta.unit || (thresholds && thresholds.unit) || 'h';

    var explicitCapKey = safeMeta.capacityKey;
    var capacitySeries = null;
    var loadSeries = [];
    for (var i = 0; i < safeSeries.length; i++) {
      var s = safeSeries[i];
      var isCapCol = explicitCapKey
        ? s.dataKey === explicitCapKey
        : /^(capacity|avail_capacity|available_capacity|cap|可用产能|额定工时|可用工时)$/i.test(s.dataKey) ||
          /(可用产能|可用工时|capacity)/i.test(s.name || '');
      if (isCapCol && !capacitySeries) {
        capacitySeries = s;
      } else {
        loadSeries.push(s);
      }
    }
    if (!explicitCapKey && capacitySeries) explicitCapKey = capacitySeries.dataKey;
    if (!explicitCapKey && safeData[0] && safeData[0].capacity !== undefined) explicitCapKey = 'capacity';
    if (!explicitCapKey && safeData[0] && safeData[0].available_capacity !== undefined) explicitCapKey = 'available_capacity';

    var scalarCapacity = thresholds && thresholds.target !== undefined ? thresholds.target : null;
    var totalLoad = 0;
    var totalCapacity = 0;
    var totalOverload = 0;
    var overloadedBuckets = 0;
    var zeroCapacityBuckets = 0;
    var missingCapacityBuckets = 0;
    var plannedDowntimeBuckets = 0;
    var maxBarOrCap = 0;
    var buckets = [];

    for (var rIdx = 0; rIdx < safeData.length; rIdx++) {
      var row = safeData[rIdx] || {};
      var label = String(row[xKey] !== undefined && row[xKey] !== null ? row[xKey] : ('#' + (rIdx + 1)));
      var loadSum = 0;
      var anyLoadValid = false;
      for (var ls = 0; ls < loadSeries.length; ls++) {
        var lv = toFiniteNumber(row[loadSeries[ls].dataKey]);
        if (lv !== null) {
          loadSum += Math.max(0, lv);
          anyLoadValid = true;
        }
      }
      var bucketLoad = anyLoadValid ? roundN(loadSum, 2) : null;
      var capRaw = explicitCapKey ? toFiniteNumber(row[explicitCapKey]) : scalarCapacity;
      var bucketCap = capRaw !== null ? Math.max(0, roundN(capRaw, 2)) : null;

      var statusText = String(row.status || row.state || row.capacity_status || '').trim();
      var isPlannedDowntime =
        row.planned_downtime === true ||
        /(计划停机|planned_downtime|停产检修|休班|维护停机)/i.test(statusText);

      var bucketStatus = 'normal';
      var utilizationPct = null;
      var overload = 0;

      if (isPlannedDowntime) {
        bucketStatus = 'planned_downtime';
        plannedDowntimeBuckets++;
      }

      if (bucketCap === null) {
        if (!isPlannedDowntime) bucketStatus = 'missing_capacity';
        missingCapacityBuckets++;
      } else if (bucketCap === 0) {
        if (!isPlannedDowntime) bucketStatus = 'zero_capacity';
        zeroCapacityBuckets++;
        if (bucketLoad !== null && bucketLoad > 0) {
          overload = roundN(bucketLoad, 2);
          overloadedBuckets++;
          totalOverload += overload;
        }
      } else if (bucketLoad !== null) {
        utilizationPct = roundN((bucketLoad / bucketCap) * 100, 1);
        overload = roundN(Math.max(0, bucketLoad - bucketCap), 2);
        if (overload > 0) {
          bucketStatus = 'overloaded';
          overloadedBuckets++;
          totalOverload += overload;
        }
      }

      if (bucketLoad !== null) {
        totalLoad += bucketLoad;
        if (bucketLoad > maxBarOrCap) maxBarOrCap = bucketLoad;
      }
      if (bucketCap !== null) {
        totalCapacity += bucketCap;
        if (bucketCap > maxBarOrCap) maxBarOrCap = bucketCap;
      }

      var chartRow = Object.assign({}, row);
      chartRow[xKey] = label;
      chartRow.__capacity = bucketCap;
      chartRow.__totalLoad = bucketLoad;
      chartRow.__overload = overload;
      chartRow.__utilizationPct = utilizationPct;
      chartRow.__status = bucketStatus;

      buckets.push({
        label: label,
        load: bucketLoad,
        capacity: bucketCap,
        overload: overload,
        utilizationPct: utilizationPct,
        status: bucketStatus,
        isPlannedDowntime: isPlannedDowntime,
        chartRow: chartRow,
      });
    }

    var notes = [];
    if (missingCapacityBuckets > 0) {
      notes.push('有 ' + missingCapacityBuckets + ' 个时段缺少可用产能口径，已隐藏其利用率百分比');
    }
    if (zeroCapacityBuckets > 0) {
      notes.push('有 ' + zeroCapacityBuckets + ' 个时段可用产能为 0');
    }
    if (plannedDowntimeBuckets > 0) {
      notes.push('已区分 ' + plannedDowntimeBuckets + ' 个计划停机时段');
    }

    var overallUtilPct = totalCapacity > 0 && missingCapacityBuckets < buckets.length
      ? roundN((totalLoad / totalCapacity) * 100, 1)
      : null;

    return {
      preset: 'resource_load',
      methodVersion: METHOD_VERSION,
      unit: unit,
      source: safeMeta.source,
      coverage: safeMeta.coverage,
      capacityBasis: safeMeta.capacityBasis,
      loadSeries: loadSeries,
      capacityKey: explicitCapKey || '__capacity',
      totalLoad: roundN(totalLoad, 2),
      totalCapacity: roundN(totalCapacity, 2),
      overallUtilizationPct: overallUtilPct,
      totalOverload: roundN(totalOverload, 2),
      overloadedBuckets: overloadedBuckets,
      zeroCapacityBuckets: zeroCapacityBuckets,
      missingCapacityBuckets: missingCapacityBuckets,
      plannedDowntimeBuckets: plannedDowntimeBuckets,
      yMax: Math.ceil(Math.max(maxBarOrCap, 1) * 1.12),
      buckets: buckets,
      chartData: buckets.map(function (b) { return b.chartRow; }),
      notes: notes,
    };
  }

  /**
   * 预设 4: state_timeline -> 单设备多区间状态轨道（裁剪 / 闭合 / 未知补洞 / 重叠裁决）
   */
  function classifyTimelineState(stateText) {
    var s = String(stateText || '').trim();
    if (!s || /^(未知|缺失|unknown|null|n\/a|-)$/i.test(s)) {
      return { category: 'unknown', label: '未知', color: '#94A3B8', priority: 0 };
    }
    if (/(计划停机|planned_downtime|planned.?stop|排休|计划维护|点检计划|休班)/i.test(s)) {
      return { category: 'planned_downtime', label: s, color: '#0EA5E9', priority: 3 };
    }
    if (/(停机|故障|报警|异常|down|fault|error|stop|breakdown)/i.test(s)) {
      return { category: 'downtime', label: s, color: '#DC2626', priority: 4 };
    }
    if (/(换型|调试|预警|等待|缺料|setup|warn|hold)/i.test(s)) {
      return { category: 'setup', label: s, color: '#D97706', priority: 2 };
    }
    if (/(运行|正常|加工|生产|run|running|ok|active)/i.test(s)) {
      return { category: 'running', label: s, color: '#16A34A', priority: 1 };
    }
    return { category: 'running', label: s, color: '#1D4ED8', priority: 1 };
  }

  function buildStateTimeline(data, xKey, labelKey, series, thresholds, meta) {
    var safeData = Array.isArray(data) ? data : [];
    var safeSeries = Array.isArray(series) ? series : [];
    var safeMeta = isObj(meta) ? meta : {};
    var startSeries = safeSeries[0];
    var endSeries = safeSeries[1];
    if (!startSeries || safeData.length === 0) {
      return {
        preset: 'state_timeline',
        methodVersion: METHOD_VERSION,
        mode: 'number',
        windowStart: 0,
        windowEnd: 1,
        windowStartDisplay: '0',
        windowEndDisplay: '1',
        tracks: [],
        notes: ['暂无设备状态时间轴数据'],
        overlapResolvedCount: 0,
        openIntervalsClosedCount: 0,
      };
    }

    var endKey = endSeries ? endSeries.dataKey : '';
    var endName = endSeries ? endSeries.name : '';
    var isDurationMode = Boolean(
      endSeries && /(dur|len|mins|minutes|hours|hrs|时长|耗时|工期|分钟|小时)/i.test(endKey + ' ' + endName)
    );

    var detectedTime = false;
    var detectedDate = false;
    var rawSegments = [];

    for (var i = 0; i < safeData.length; i++) {
      var r = safeData[i] || {};
      var eq = String(r[xKey] !== undefined && r[xKey] !== null ? r[xKey] : ('设备 ' + (i + 1)));
      var stRaw = labelKey && r[labelKey] !== undefined && r[labelKey] !== null
        ? String(r[labelKey])
        : (typeof r.state === 'string' ? r.state : (typeof r.status === 'string' ? r.status : '运行'));
      var sParsed = parseGanttTimeValue(r[startSeries.dataKey]);
      if (!sParsed) continue;
      if (sParsed.kind !== 'number') detectedTime = true;
      if (sParsed.hasDate) detectedDate = true;

      var eVal = null;
      if (endSeries) {
        var rawEnd = r[endSeries.dataKey];
        if (rawEnd !== null && rawEnd !== undefined && String(rawEnd).trim() !== '') {
          if (isDurationMode) {
            var dNum = toFiniteNumber(rawEnd);
            if (dNum !== null && dNum > 0) {
              eVal = sParsed.value + (/hour|hr|小时/i.test(endKey + ' ' + endName) && sParsed.kind !== 'number' ? dNum * 60 : dNum);
            }
          } else {
            var eParsed = parseGanttTimeValue(rawEnd);
            if (eParsed) {
              if (eParsed.kind !== 'number') detectedTime = true;
              if (eParsed.hasDate) detectedDate = true;
              eVal = eParsed.value >= sParsed.value ? eParsed.value : (sParsed.kind === 'time_min' ? eParsed.value + 1440 : sParsed.value);
            }
          }
        }
      }

      rawSegments.push({
        equipment: eq,
        state: stRaw,
        start: sParsed.value,
        end: eVal,
        seq: i,
      });
    }

    if (rawSegments.length === 0) {
      return {
        preset: 'state_timeline',
        methodVersion: METHOD_VERSION,
        mode: 'number',
        windowStart: 0,
        windowEnd: 1,
        windowStartDisplay: '0',
        windowEndDisplay: '1',
        tracks: [],
        notes: ['未解析到有效状态时间戳或起止区间'],
        overlapResolvedCount: 0,
        openIntervalsClosedCount: 0,
      };
    }

    var mode = detectedTime ? 'time' : 'number';
    var wStartParsed = safeMeta.windowStart ? parseGanttTimeValue(safeMeta.windowStart) : null;
    var wEndParsed = safeMeta.windowEnd ? parseGanttTimeValue(safeMeta.windowEnd) : null;
    var asOfParsed = safeMeta.asOf ? parseGanttTimeValue(safeMeta.asOf) : null;

    var minS = Infinity;
    var maxE = -Infinity;
    for (var k = 0; k < rawSegments.length; k++) {
      if (rawSegments[k].start < minS) minS = rawSegments[k].start;
      var candE = rawSegments[k].end !== null ? rawSegments[k].end : rawSegments[k].start;
      if (candE > maxE) maxE = candE;
    }

    var windowStart = wStartParsed ? wStartParsed.value : minS;
    var windowEnd = wEndParsed ? wEndParsed.value : Math.max(maxE, asOfParsed ? asOfParsed.value : maxE);
    if (windowEnd <= windowStart) windowEnd = windowStart + (mode === 'time' ? 60 : 10);

    var effectiveCutoff = asOfParsed ? Math.min(asOfParsed.value, windowEnd) : windowEnd;
    if (effectiveCutoff < windowStart) effectiveCutoff = windowStart;

    // Group by equipment preserving first-seen order
    var eqOrder = [];
    var eqGroups = {};
    for (var gi = 0; gi < rawSegments.length; gi++) {
      var seg = rawSegments[gi];
      if (!eqGroups[seg.equipment]) {
        eqGroups[seg.equipment] = [];
        eqOrder.push(seg.equipment);
      }
      eqGroups[seg.equipment].push(seg);
    }

    var overlapResolvedCount = 0;
    var openIntervalsClosedCount = 0;
    var totalSpan = Math.max(windowEnd - windowStart, 1);

    var tracks = eqOrder.map(function (eqName) {
      var list = eqGroups[eqName].slice().sort(function (a, b) {
        return a.start !== b.start ? a.start - b.start : a.seq - b.seq;
      });

      // Convert event-only stream (end===null followed by next event) + close last open interval at effectiveCutoff
      var clipped = [];
      for (var idx = 0; idx < list.length; idx++) {
        var cur = list[idx];
        var nextStart = idx + 1 < list.length ? list[idx + 1].start : effectiveCutoff;
        var rawEnd = cur.end;
        if (rawEnd === null) {
          openIntervalsClosedCount++;
          rawEnd = nextStart;
        }
        var cs = Math.max(cur.start, windowStart);
        var ce = Math.min(rawEnd, effectiveCutoff);
        if (ce <= cs) continue;
        var cls = classifyTimelineState(cur.state);
        clipped.push({
          start: cs,
          end: ce,
          state: cls.label,
          category: cls.category,
          color: cls.color,
          priority: cls.priority,
          seq: cur.seq,
        });
      }

      // Deterministic non-overlapping sweep-line using unique event boundaries
      var boundariesMap = {};
      boundariesMap[windowStart] = true;
      boundariesMap[effectiveCutoff] = true;
      for (var ci = 0; ci < clipped.length; ci++) {
        boundariesMap[clipped[ci].start] = true;
        boundariesMap[clipped[ci].end] = true;
      }
      var boundaries = Object.keys(boundariesMap).map(Number).sort(function (a, b) { return a - b; });

      var resolved = [];
      for (var bi = 0; bi < boundaries.length - 1; bi++) {
        var b0 = boundaries[bi];
        var b1 = boundaries[bi + 1];
        if (b1 <= b0) continue;
        var covering = clipped.filter(function (c) { return c.start <= b0 && c.end >= b1; });
        if (covering.length === 0) {
          // Explicit unknown gap inside [windowStart, effectiveCutoff]
          resolved.push({
            start: b0,
            end: b1,
            state: '未知',
            category: 'unknown',
            color: '#94A3B8',
            isGap: true,
          });
        } else {
          if (covering.length > 1) overlapResolvedCount++;
          covering.sort(function (a, b) {
            return a.priority !== b.priority ? b.priority - a.priority : b.seq - a.seq;
          });
          var win = covering[0];
          resolved.push({
            start: b0,
            end: b1,
            state: win.state,
            category: win.category,
            color: win.color,
            isGap: false,
          });
        }
      }

      // If windowEnd > effectiveCutoff (post-as_of tail), mark explicit uncollected / unknown segment
      if (windowEnd > effectiveCutoff + 1e-6) {
        resolved.push({
          start: effectiveCutoff,
          end: windowEnd,
          state: '截至后未知',
          category: 'unknown',
          color: '#CBD5E1',
          isGap: true,
        });
      }

      // Merge adjacent segments with identical state & category
      var merged = [];
      for (var mi = 0; mi < resolved.length; mi++) {
        var segM = resolved[mi];
        var prev = merged[merged.length - 1];
        if (prev && prev.state === segM.state && prev.category === segM.category && Math.abs(prev.end - segM.start) < 1e-6) {
          prev.end = segM.end;
        } else {
          merged.push(Object.assign({}, segM));
        }
      }

      var totals = { running: 0, setup: 0, downtime: 0, planned_downtime: 0, unknown: 0 };
      var uiSegments = merged.map(function (m) {
        var dur = m.end - m.start;
        totals[m.category] = (totals[m.category] || 0) + dur;
        return {
          state: m.state,
          category: m.category,
          color: m.color,
          isGap: m.isGap,
          startVal: m.start,
          endVal: m.end,
          startPct: roundN(((m.start - windowStart) / totalSpan) * 100, 2),
          widthPct: roundN(Math.max(0.5, ((m.end - m.start) / totalSpan) * 100), 2),
          startDisplay: formatGanttAxisLabel(m.start, mode, detectedDate),
          endDisplay: formatGanttAxisLabel(m.end, mode, detectedDate),
          durationDisplay: formatDurationLabel(dur, mode, thresholds ? thresholds.unit : undefined),
        };
      });

      var runningDur = totals.running;
      var effectiveAvailSpan = Math.max(windowEnd - windowStart - totals.planned_downtime, 0);
      return {
        equipment: eqName,
        segments: uiSegments,
        stateTotals: totals,
        runningSharePct: effectiveAvailSpan > 0 ? roundN((runningDur / effectiveAvailSpan) * 100, 1) : 0,
      };
    });

    var notes = [];
    if (asOfParsed) {
      notes.push('状态区间已在观测截至时刻 ' + formatGanttAxisLabel(effectiveCutoff, mode, detectedDate) + ' 截断，不向未来外推');
    }
    if (overlapResolvedCount > 0) {
      notes.push('已按确定性优先级裁决 ' + overlapResolvedCount + ' 处重叠/重复事件片段');
    }
    if (openIntervalsClosedCount > 0) {
      notes.push('已将 ' + openIntervalsClosedCount + ' 段未闭合区间按相邻事件或截至时刻自动封口');
    }

    var asOfPct = asOfParsed && effectiveCutoff < windowEnd
      ? roundN(((effectiveCutoff - windowStart) / totalSpan) * 100, 2)
      : undefined;

    return {
      preset: 'state_timeline',
      methodVersion: METHOD_VERSION,
      mode: mode,
      source: safeMeta.source,
      timezone: safeMeta.timezone,
      asOf: safeMeta.asOf,
      asOfDisplay: asOfParsed ? formatGanttAxisLabel(effectiveCutoff, mode, detectedDate) : undefined,
      asOfPct: asOfPct,
      windowStart: windowStart,
      windowEnd: windowEnd,
      windowStartDisplay: formatGanttAxisLabel(windowStart, mode, detectedDate),
      windowEndDisplay: formatGanttAxisLabel(windowEnd, mode, detectedDate),
      tracks: tracks,
      overlapResolvedCount: overlapResolvedCount,
      openIntervalsClosedCount: openIntervalsClosedCount,
      notes: notes,
    };
  }

  /**
   * 预设 5: correlation_matrix -> 多变量 Pearson 相关性矩阵热力图
   */
  function buildCorrelationMatrix(data, xKey, labelKey, series, thresholds, meta) {
    var safeData = Array.isArray(data) ? data : [];
    var safeSeries = Array.isArray(series) ? series : [];
    var safeMeta = isObj(meta) ? meta : {};
    var missingStrategy = safeMeta.missingStrategy === 'complete' ? 'complete' : 'pairwise';
    var notes = ['相关性仅衡量线性统计关联，不代表因果关系'];

    // Case 1: Multi-variable raw paired observations (series >= 2)
    if (safeSeries.length >= 2) {
      var vars = safeSeries.map(function (s) {
        return { dataKey: s.dataKey, name: s.name || s.dataKey };
      });

      var filteredRows = safeData;
      if (missingStrategy === 'complete') {
        filteredRows = safeData.filter(function (r) {
          return vars.every(function (v) { return toFiniteNumber(r ? r[v.dataKey] : null) !== null; });
        });
      }

      var cells = [];
      var counts = [];
      var statuses = [];
      var hasInsufficient = false;
      var hasZeroVar = false;

      for (var i = 0; i < vars.length; i++) {
        var rowCells = [];
        var rowCounts = [];
        var rowStatuses = [];
        for (var j = 0; j < vars.length; j++) {
          var pairs = [];
          for (var rIdx = 0; rIdx < filteredRows.length; rIdx++) {
            var row = filteredRows[rIdx] || {};
            var vx = toFiniteNumber(row[vars[i].dataKey]);
            var vy = toFiniteNumber(row[vars[j].dataKey]);
            if (vx !== null && vy !== null) pairs.push([vx, vy]);
          }
          var n = pairs.length;
          rowCounts.push(n);

          if (n < 3) {
            hasInsufficient = true;
            rowCells.push(null);
            rowStatuses.push('insufficient_pairs');
            continue;
          }

          var sx = 0;
          var sy = 0;
          for (var pi = 0; pi < n; pi++) { sx += pairs[pi][0]; sy += pairs[pi][1]; }
          var mx = sx / n;
          var my = sy / n;
          var num = 0;
          var dxx = 0;
          var dyy = 0;
          for (var pj = 0; pj < n; pj++) {
            var dx = pairs[pj][0] - mx;
            var dy = pairs[pj][1] - my;
            num += dx * dy;
            dxx += dx * dx;
            dyy += dy * dy;
          }
          if (dxx === 0 || dyy === 0) {
            hasZeroVar = true;
            rowCells.push(null);
            rowStatuses.push('zero_variance');
          } else {
            var rVal = Math.max(-1, Math.min(1, roundN(num / Math.sqrt(dxx * dyy), 3)));
            rowCells.push(rVal);
            rowStatuses.push('ok');
          }
        }
        cells.push(rowCells);
        counts.push(rowCounts);
        statuses.push(rowStatuses);
      }

      if (hasInsufficient) notes.push('部分变量配对样本不足（n < 3），相关系数已标为不可用');
      if (hasZeroVar) notes.push('存在常数列（标准差为 0），对应相关系数已标为不可用');

      var labels = vars.map(function (v) { return v.name; });
      return {
        preset: 'correlation_matrix',
        methodVersion: METHOD_VERSION,
        method: 'pearson',
        missingStrategy: missingStrategy,
        source: safeMeta.source,
        coverage: safeMeta.coverage,
        totalObservations: safeData.length,
        rowLabels: labels,
        colLabels: labels,
        cells: cells,
        counts: counts,
        statuses: statuses,
        min: -1,
        max: 1,
        rowField: '变量',
        colField: '变量',
        isCorrelation: true,
        notes: notes,
      };
    }

    // Case 2: Precomputed correlation matrix (long xKey × labelKey)
    var baseMatrix = buildHeatmapMatrix(safeData, xKey, labelKey, safeSeries);
    var preCounts = baseMatrix.rowLabels.map(function (rLbl) {
      return baseMatrix.colLabels.map(function (cLbl) {
        for (var k = 0; k < safeData.length; k++) {
          var row = safeData[k] || {};
          if (String(row[labelKey] || '') === rLbl && String(row[xKey] || '') === cLbl) {
            return toFiniteNumber(row.n || row.sample_count || row.count);
          }
        }
        return null;
      });
    });
    var preStatuses = baseMatrix.cells.map(function (row) {
      return row.map(function (v) { return v === null ? 'unavailable' : 'ok'; });
    });

    return {
      preset: 'correlation_matrix',
      methodVersion: METHOD_VERSION,
      method: safeMeta.correlationMethod || 'pearson',
      missingStrategy: missingStrategy,
      source: safeMeta.source,
      coverage: safeMeta.coverage,
      totalObservations: safeData.length,
      rowLabels: baseMatrix.rowLabels,
      colLabels: baseMatrix.colLabels,
      cells: baseMatrix.cells,
      counts: preCounts,
      statuses: preStatuses,
      min: -1,
      max: 1,
      rowField: baseMatrix.rowField,
      colField: baseMatrix.colField,
      isCorrelation: true,
      notes: notes,
    };
  }

  /**
   * 汇总构建完整分析快照（供 harness.ts / 前端在样本展示裁剪前计算权威统计量）
   */
  function buildChartAnalysisSnapshot(spec) {
    if (!isObj(spec)) return undefined;
    var resolved = resolveA2UIChartSpec(spec);
    var chartType = resolved.chartType;
    var preset = resolved.preset;
    var data = Array.isArray(spec.data) ? spec.data : [];
    var xKey = typeof spec.xKey === 'string' ? spec.xKey : '';
    var labelKey = typeof spec.labelKey === 'string' ? spec.labelKey : undefined;
    var series = Array.isArray(spec.series) ? spec.series : [];
    var thresholds = parseA2UIChartThresholds(spec.thresholds);
    var meta = parseA2UIChartMeta(spec.meta);
    var dim = labelKey || xKey;
    var valKey = series[0] ? series[0].dataKey : '';
    var valName = series[0] ? series[0].name : valKey;

    var snapshot = {
      methodVersion: METHOD_VERSION,
      totalCount: data.length,
      validCount: data.length,
      excludedCount: 0,
    };

    if (chartType === 'spc_control' && valKey) {
      var spc = analyzeSpcSeries(data, dim, valKey, thresholds, meta);
      snapshot.validCount = spc.validCount;
      snapshot.excludedCount = spc.excludedCount;
      snapshot.status = spc.status;
      snapshot.notes = spc.notes;
      snapshot.spc = spc;
    } else if (chartType === 'histogram' && valKey) {
      var hist = buildHistogramAnalysis(data, xKey, valKey, valName, thresholds, meta);
      snapshot.validCount = hist.validCount;
      snapshot.excludedCount = hist.excludedCount;
      snapshot.status = hist.status;
      snapshot.notes = hist.notes;
      snapshot.histogram = hist;
    } else if (chartType === 'boxplot') {
      var box = buildBoxplotGroups(data, dim, series);
      snapshot.validCount = box.validCount;
      snapshot.excludedCount = box.excludedCount;
      snapshot.boxplot = box;
    }

    if (preset === 'energy_flow') {
      snapshot.preset = analyzeEnergyFlow(data, xKey, labelKey, series, thresholds, meta);
    } else if (preset === 'production_attainment') {
      snapshot.preset = analyzeProductionAttainment(data, xKey, series, thresholds, meta);
    } else if (preset === 'resource_load') {
      snapshot.preset = analyzeResourceLoad(data, xKey, series, thresholds, meta);
    } else if (preset === 'state_timeline') {
      snapshot.preset = buildStateTimeline(data, xKey, labelKey, series, thresholds, meta);
    } else if (preset === 'correlation_matrix') {
      snapshot.preset = buildCorrelationMatrix(data, xKey, labelKey, series, thresholds, meta);
    }

    if (
      !snapshot.spc &&
      !snapshot.histogram &&
      !snapshot.boxplot &&
      !snapshot.preset
    ) {
      return undefined;
    }
    return snapshot;
  }

  return {
    METHOD_VERSION: METHOD_VERSION,
    CHART_COLORS: CHART_COLORS,
    CORE_CHART_TYPES: CORE_CHART_TYPES,
    PRESET_DEFS: PRESET_DEFS,
    CHART_TYPE_ALIASES: CHART_TYPE_ALIASES,
    toFiniteNumber: toFiniteNumber,
    normalizeA2UIChartType: normalizeA2UIChartType,
    resolveA2UIChartSpec: resolveA2UIChartSpec,
    parseA2UIChartThresholds: parseA2UIChartThresholds,
    parseA2UIChartMeta: parseA2UIChartMeta,
    isGanttTimeString: isGanttTimeString,
    parseGanttTimeValue: parseGanttTimeValue,
    buildParetoRows: buildParetoRows,
    buildWaterfallRows: buildWaterfallRows,
    analyzeSpcSeries: analyzeSpcSeries,
    downsampleSpcDataForDisplay: downsampleSpcDataForDisplay,
    buildHeatmapMatrix: buildHeatmapMatrix,
    buildGaugeItems: buildGaugeItems,
    buildYamazumiData: buildYamazumiData,
    buildHistogramAnalysis: buildHistogramAnalysis,
    buildDumbbellRows: buildDumbbellRows,
    buildBoxplotGroups: buildBoxplotGroups,
    analyzeQuadrantData: analyzeQuadrantData,
    buildGanttBars: buildGanttBars,
    buildTreemapNodes: buildTreemapNodes,
    buildTornadoRows: buildTornadoRows,
    buildVsmAnalysis: buildVsmAnalysis,
    buildAndonTiles: buildAndonTiles,
    buildSankeyGraph: buildSankeyGraph,
    analyzeEnergyFlow: analyzeEnergyFlow,
    productionGap: productionGap,
    productionPair: productionPair,
    analyzeProductionAttainment: analyzeProductionAttainment,
    analyzeResourceLoad: analyzeResourceLoad,
    buildStateTimeline: buildStateTimeline,
    buildCorrelationMatrix: buildCorrelationMatrix,
    buildChartAnalysisSnapshot: buildChartAnalysisSnapshot,
  };
}
