/**
 * 桌面「必需业务区块」的确定性取值与校验内核（#255）。ES Module，零外部依赖。
 *
 * 与 a2uiStatsCore.js 同一套做法：`createDesktopBlockEngine()` 必须 100% 自包含（不引用模块级变量），
 * 这样服务端、前端和沙箱 iframe 里的运行时可以用同一份代码判定同一个区块，口径不会漂移。
 *
 * 区块声明（由用户确认的规格给出，页面和模型改不了）：
 *   { id, label, worldId, operationId, type: 'list'|'number'|'string'|'boolean', path,
 *     columns?: [{ key, label?, values? }], // list：每行里要展示的字段子路径；values 把来源代码换成说明文字，没列出的代码照原样显示
 *     derived?: { agg, field?, denominator?, unit?, window?, grain?, zeroDenominator? },  // 可与 columns 并存：统计值和明细表都显示
 *     chart?: { kind: 'timeline'|'andon'|'pareto'|'trend'|'vsm'|'spc_control'|'histogram'|'scatter'|'combo', ... },   // list：由宿主绘制的图，字段见 checkChart；可与统计、明细并存
 *     expand?: 'maintenance.preventive_backlog',  // list：每行里的嵌套数组，逐项展开成一行，仍可用原路径取父行字段
 *     allowEmpty?: { confirmed: true, reason } }  // 用户明确确认的可选空状态
 * 例外：derived.agg 为 sd_ratio 或 sum_ratio 时 type 是 number，path 指向含各分量的对象。
 *   sd_ratio = √(Σparts ÷ Σwhole) × scale，floor 为 true 时向下取整（量具能力的 %GRR 与可区分类别数）；
 *   sum_ratio = Σparts ÷ Σwhole × scale（如返工成功率 = 通过 ÷ (通过 + 未通过)）。
 *
 * 路径以回包根为起点：命名查询是 `data.xxx`；Observe 是 `objects.xxx`（objects 为各对象的 state 数组）。
 * 路径点号分隔；list 的 path 指向数组本身（如 `data.items`），columns/field 是相对每一行的子路径。
 *
 * 数据状态（`state`）——只有 ok 允许固化，0 和 false 是合法业务值：
 *   ok            有值（含 0、false、权威来源证实的 0）
 *   empty         必需明细为空数组（除非用户确认过 allowEmpty）
 *   missing_path  路径在真实回包里不存在（读错字段）
 *   type_error    类型与声明不符
 *   all_null      全是 null / 空白，等于没读到
 *   metadata_only 路径落在信封/分页等元数据上，不是业务值
 *   no_column     声明的列在所有行里都不存在
 *   zero_denominator  比率分母为 0：不能补成 0，也不能当成功
 */
export function createDesktopBlockEngine() {
  var METADATA = /^(?:ok|as_of|asOf|observed_at|time_base|time_context|clock|site_id|run_id|operation|protocol_version|truncated|.*_cursor|snapshot_time|from|to|bucket_minutes|.*offset|limit|page|source|scope)$/;
  var AGGS = ['count', 'sum', 'avg', 'min', 'max', 'ratio'];
  var FIELD_PATH = /^[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*)*$/;
  var MAX_ROWS = 200;
  var MAX_LANES = 30;
  var MAX_TILES = 60;
  var MAX_BARS = 15;
  var MAX_STEPS = 24;
  var MAX_SCATTER = 120;
  // 每种图必须声明的字段；都是相对每一行的子路径
  var CHART_FIELDS = {
    timeline: ['label', 'state', 'start', 'end'],
    andon: ['label', 'state'],
    pareto: ['label'],
    trend: ['label'],
    vsm: ['label', 'process', 'wait'],
    spc_control: ['label', 'value'],
    histogram: ['value'],
    scatter: ['x', 'y'],
    combo: ['label', 'value'],
  };

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function isBlank(v) { return v == null || (typeof v === 'string' && v.trim() === ''); }

  /** 沿点号路径取值；中途缺键返回 { found:false } */
  function pick(root, path) {
    var cur = root;
    var parts = String(path || '').split('.');
    for (var i = 0; i < parts.length; i++) {
      var k = parts[i];
      if (!k) return { found: false };
      if (cur == null || typeof cur !== 'object' || Array.isArray(cur) || !(k in cur)) return { found: false };
      cur = cur[k];
    }
    return { found: true, value: cur };
  }

  /** 由一个对象里的几个分量直接算比值的两种算法 */
  function isPartRatio(d) { return !!d && (d.agg === 'sd_ratio' || d.agg === 'sum_ratio'); }

  /** 来源代码 → 说明文字。没有登记的代码照原样显示，不猜 */
  function codeText(columns, key, v) {
    var col = (columns || []).filter(function (c) { return c && c.key === key; })[0];
    return col && col.values && Object.prototype.hasOwnProperty.call(col.values, String(v)) ? col.values[String(v)] : v;
  }

  function lastKey(path) {
    var parts = String(path || '').split('.');
    return parts[parts.length - 1];
  }

  /**
   * operation 既是信封里的操作编号，也是业务上的“工序”。更深处的 operation 明细数组（如 data.layers.operation，按工序分层）
   * 是业务数据；source、scope 等其他名称没有这种歧义，一律按元数据处理。
   */
  function isMetadataPath(path, hit) {
    if (!METADATA.test(lastKey(path))) return false;
    // 更深处的 operation 没读到时按“没有路径”报，否则规划会以为工序不是业务数据
    return !(lastKey(path) === 'operation' && (!hit.found || Array.isArray(hit.value)) && String(path).split('.').length > 2);
  }

  function fmtScalar(v) {
    if (typeof v === 'number') return Number(v).toLocaleString('zh-CN', { maximumFractionDigits: Math.abs(v) >= 1 ? 2 : 4 });
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    return timeText(v);
  }

  /** 带偏移的时刻只重排文字，不换算时区；其他文字原样返回。与 src/shared/instant.ts 一致（本文件要能单独注入页面） */
  function timeText(v) {
    return String(v).replace(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::00(?:\.0+)?|(:\d{2}(?:\.\d+)?))(Z|[+-]\d{2}:\d{2})$/i,
      function (all, date, time, seconds, offset) { return date + ' ' + time + (seconds || '') + ' ' + (/^z$/i.test(offset) ? 'UTC' : offset); });
  }

  /** 明细单元格：整数和文字保持原值，时刻改成易读写法，小数收到 2 位（小于 1 的 4 位），避免露出 1229.031746031746 */
  function cellValue(v) {
    if (typeof v === 'string') return timeText(v);
    return typeof v === 'number' && !Number.isInteger(v) ? Number(v.toFixed(Math.abs(v) >= 1 ? 2 : 4)) : v;
  }

  /** 路径与声明是否合法（不看数据）：规格规整时调用 */
  function checkShape(block) {
    var problems = [];
    if (!block || typeof block !== 'object') return ['区块声明无效'];
    if (!/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(String(block.id || ''))) problems.push('区块 ID 只能用字母、数字、下划线，且以字母开头');
    if (['list', 'number', 'string', 'boolean'].indexOf(block.type) < 0) problems.push('区块类型必须是 list、number、string 或 boolean');
    if (!block.path || !FIELD_PATH.test(String(block.path))) problems.push('字段路径格式无效');
    if (block.expand && (block.type !== 'list' || !FIELD_PATH.test(String(block.expand)))) problems.push('展开字段只能用于 list，且须是每行里的字段路径');
    if (block.type === 'list') {
      if (block.derived) {
        if (AGGS.indexOf(block.derived.agg) < 0) problems.push('派生指标聚合方式必须是 ' + AGGS.join('、'));
        else if (block.derived.agg !== 'count' && !block.derived.field) problems.push('派生指标需要声明输入字段');
        if (block.derived.agg === 'ratio' && !block.derived.denominator) problems.push('比率需要声明分母字段');
      } else if (!block.chart && (!Array.isArray(block.columns) || !block.columns.length)) {
        problems.push('明细区块需要至少一个展示列');
      }
      if (block.chart) problems = problems.concat(checkChart(block.chart));
    } else if (block.type === 'number' && !block.chart && isPartRatio(block.derived)) {
      if (!(block.derived.parts || []).length || !(block.derived.whole || []).length) problems.push('分量之比需要声明 parts 和 whole');
    } else if (block.derived || block.chart) {
      problems.push((block.derived ? '派生指标' : '图表') + '的区块类型必须是 list（对明细行' + (block.derived ? '聚合' : '绘制') + '）');
    }
    return problems;
  }

  /** 图表声明是否完整（不看数据） */
  function checkChart(c) {
    var need = c && Object.prototype.hasOwnProperty.call(CHART_FIELDS, c.kind) ? CHART_FIELDS[c.kind] : null;
    if (!need) return ['图表类型必须是 ' + Object.keys(CHART_FIELDS).join('、')];
    var missing = need.filter(function (k) { return !c[k]; });
    if (c.kind === 'trend' && (!Array.isArray(c.series) || !c.series.length)) missing.push('series');
    if (c.kind === 'combo' && (!Array.isArray(c.series) || !c.series.length) && !c.line) missing.push('series');
    if (missing.length) return ['图表「' + c.kind + '」缺少字段声明 ' + missing.join('、')];
    // 节拍是整条价值流的一个值，不在明细行里，所以写从回包根开始的路径
    return c.kind === 'vsm' && c.takt && !/^data(\.[A-Za-z_][\w-]*)+$/.test(c.takt) ? ['价值流图的 takt 要写回包路径，如 data.takt_minutes'] : [];
  }

  function fail(state, reason) {
    return { ok: false, state: state, reason: reason, visible: [], signature: state };
  }

  /** 读错列名时附上真实列名（只有名称，不带数值），让规划下一轮照着改。嵌套对象写成可直接使用的点号路径 */
  function availableColumns(rows) {
    var names = [];
    function walk(v, path, depth) {
      if (v && typeof v === 'object') {
        // 数组不能当列（要先展开），不列出
        if (!Array.isArray(v) && depth < 5) Object.keys(v).forEach(function (k) { walk(v[k], path ? path + '.' + k : k, depth + 1); });
      } else if (path && names.indexOf(path) < 0) names.push(path);
    }
    rows.slice(0, 20).forEach(function (r) { walk(r, '', 0); });
    return hint('可用列', names);
  }

  /** 列出读错的名称，总长约 120 字以内，给后面的可用列名留出位置 */
  function brief(names) {
    var n = 1, size = names[0].length;
    while (n < names.length && size + names[n].length + 1 <= 120) size += names[n++].length + 1;
    return names.slice(0, n).join('、') + (n < names.length ? ' 等 ' + names.length + ' 列' : '');
  }

  /** 列名逐个放入，总长不超过 240 字；放不下就写“等”，不截断单个名字 */
  function hint(title, names) {
    if (!names.length) return '';
    var shown = [], size = 0;
    for (var i = 0; i < names.length && size + names[i].length + 1 <= 240; i++) { shown.push(names[i]); size += names[i].length + 1; }
    return shown.length ? '（' + title + '：' + shown.join('、') + (shown.length < names.length ? ' 等' : '') + '）' : '';
  }

  /** 路径停在明细的上一层时，列出下面有数据的明细路径（如 data.layers 下的 data.layers.operation） */
  function nestedLists(path, v) {
    if (!v || typeof v !== 'object') return '';
    var lists = Object.keys(v).filter(function (k) { return Array.isArray(v[k]) && v[k].some(function (x) { return x && typeof x === 'object'; }); });
    return hint('可用明细', lists.map(function (k) { return path + '.' + k; }));
  }

  /** 路径写错时，列出最近一层真实存在的字段名 */
  function nearestKeys(root, path) {
    var parts = String(path).split('.');
    while (parts.length > 1) {
      parts.pop();
      var at = pick(root, parts.join('.'));
      if (at.found && at.value && typeof at.value === 'object' && !Array.isArray(at.value)) return hint('「' + parts.join('.') + '」下有', Object.keys(at.value));
    }
    return '';
  }

  /** 明细表：校验声明的列，并给出要展示的行。纯明细区块与「统计 + 明细」区块共用 */
  function evaluateTable(block, rows) {
    var cols = block.columns.map(function (c) { return typeof c === 'string' ? { key: c } : c; });
    var present = cols.filter(function (c) { return rows.some(function (r) { return pick(r, c.key).found; }); });
    if (!present.length) return fail('no_column', '声明的列 ' + brief(cols.map(function (c) { return c.key; })) + ' 在回包里都不存在' + availableColumns(rows));
    var missingCols = cols.filter(function (c) { return present.indexOf(c) < 0; }).map(function (c) { return c.key; });
    if (missingCols.length) return fail('missing_path', '列「' + brief(missingCols) + '」在回包里不存在' + availableColumns(rows));
    var shown = rows.slice(0, MAX_ROWS).map(function (r) {
      var o = {};
      cols.forEach(function (c) {
        var x = pick(r, c.key);
        o[c.key] = x.found && (isNum(x.value) || typeof x.value === 'boolean' || (typeof x.value === 'string' && x.value.trim())) ? cellValue(codeText(cols, c.key, x.value)) : null;
      });
      return o;
    });
    var hasValue = shown.some(function (o) { return cols.some(function (c) { return o[c.key] !== null; }); });
    if (!hasValue) return fail('all_null', '所有展示列的值都为空');
    var first = shown.find(function (o) { return cols.some(function (c) { return o[c.key] !== null; }); });
    return {
      ok: true, state: 'ok', rows: rows.length, shown: shown,
      columns: cols.map(function (c) { return { key: c.key, label: c.label || c.key }; }),
      // 可见文本与表格用同一份值（shown），宿主才能和渲染结果逐字比对
      visible: cols.map(function (c) { return first[c.key]; }).filter(function (x) { return x !== null; }).map(String),
      signature: 'ok|list|' + cols.map(function (c) { return c.key; }).join(','),
    };
  }

  /**
   * 对真实回包判定一个区块。root 为 { data, objects }。
   * 返回 { ok, state, reason, value?, rows?, columns?, visible[], signature, caption?, coverage? }。
   * signature 只含结构事实（状态、类型、列、是否有行），不含具体数值：数据随水位推进时不应让证据失效。
   */
  function evaluateBlock(block, root) {
    var problems = checkShape(block);
    if (problems.length) return fail('missing_path', problems[0]);
    var path = String(block.path);
    var hit = pick(root, path);
    if (isMetadataPath(path, hit)) return fail('metadata_only', '路径「' + path + '」是信封或分页元数据，不是业务数据');
    if (!hit.found) return fail('missing_path', '真实回包里没有路径「' + path + '」' + nearestKeys(root, path));
    var v = hit.value;
    var allowEmpty = block.allowEmpty && block.allowEmpty.confirmed === true;

    if (isPartRatio(block.derived)) return evaluatePartRatio(block, v);
    if (block.type !== 'list') {
      if (v == null || (typeof v === 'string' && !v.trim())) return fail('all_null', '路径「' + path + '」的值为空');
      var okType = block.type === 'number' ? isNum(v) : block.type === 'string' ? typeof v === 'string' : typeof v === 'boolean';
      if (!okType) return fail('type_error', '路径「' + path + '」应为 ' + block.type + '，实际是 ' + (Array.isArray(v) ? 'array' : typeof v));
      return { ok: true, state: 'ok', value: v, visible: [fmtScalar(v)], signature: 'ok|' + block.type };
    }

    if (!Array.isArray(v)) return fail('type_error', '路径「' + path + '」应为数组，实际是 ' + (v == null ? 'null' : typeof v) + nestedLists(path, v));
    if (v.length === 0) {
      if (allowEmpty) {
        return { ok: true, state: 'empty', rows: 0, value: null, columns: [], visible: [], allowedEmpty: true,
          reason: block.allowEmpty.reason || '用户确认的空状态', signature: 'empty-allowed|list' };
      }
      return fail('empty', '路径「' + path + '」读到的明细为空');
    }
    var rows = v.filter(function (r) { return r && typeof r === 'object' && !Array.isArray(r); });
    if (!rows.length) return fail('type_error', '路径「' + path + '」的元素不是对象');
    if (block.expand) {
      if (!rows.some(function (r) { return pick(r, block.expand).found; })) return fail('missing_path', '每行里没有字段「' + block.expand + '」');
      rows = expandRows(rows, block.expand);
      if (!rows.length) {
        return allowEmpty ? { ok: true, state: 'empty', rows: 0, value: null, columns: [], visible: [], allowedEmpty: true,
          reason: block.allowEmpty.reason || '用户确认的空状态', signature: 'empty-allowed|list' }
          : fail('empty', '各行的「' + block.expand + '」都没有记录');
      }
    }

    // 统计、图、明细可以同时声明：都要显示，任何一部分不合格都不算通过
    var stat = block.derived ? evaluateDerived(block, rows) : null;
    if (stat && !stat.ok) return stat;
    var chart = block.chart ? evaluateChart(block.chart, rows, root, block.columns) : null;
    if (chart && !chart.ok) return chart;
    var table = block.columns && block.columns.length ? evaluateTable(block, rows) : null;
    if (table && !table.ok) return table;
    var parts = [stat, chart, table].filter(Boolean);
    // 只读到一部分时的固定说明。列入 visible：预览核验会确认它确实显示在页面上
    var coverage = readCoverage(root, block.arguments, path);
    if (coverage && chart && !stat && !table) {
      // 只有图：来源明确说还有更多时图自带说明；来源没说清楚时图不知道，由这里补在图下
      if (coverage.kind === 'maybe') {
        chart.chart.notes.push(coverage.text);
        chart.visible.push(coverage.text);
      }
      coverage = null;
    }
    return Object.assign({}, table, chart, stat, coverage ? { coverage: coverage.text } : {}, {
      visible: parts.reduce(function (all, p) { return all.concat(p.visible); }, []).concat(coverage ? [coverage.text] : []),
      signature: parts.map(function (p) { return p.signature; }).join('|'),
    });
  }

  /** 每行的嵌套数组逐项展开：复制父行，把数组换成其中一项，所以父行字段和子项字段都用原路径取。没有子项的行不出现 */
  function expandRows(rows, path) {
    var keys = path.split('.');
    return rows.reduce(function (all, r) {
      var items = pick(r, path).value;
      if (!Array.isArray(items)) return all;
      return all.concat(items.filter(function (x) { return x && typeof x === 'object' && !Array.isArray(x); }).map(function (x) {
        var out = Object.assign({}, r);
        var at = out;
        keys.slice(0, -1).forEach(function (k) { at = at[k] = Object.assign({}, at[k]); });
        at[keys[keys.length - 1]] = x;
        return out;
      }));
    }, []);
  }

  /** 分量之比；sd_ratio 的分量是方差，要再开方。任何一个分量缺失都不算，不能把缺的当成 0 */
  function evaluatePartRatio(block, v) {
    var d = block.derived;
    if (v == null) return fail('all_null', '路径「' + block.path + '」的值为空');
    var absent = d.parts.concat(d.whole).filter(function (k) { var x = pick(v, k); return !x.found || !isNum(x.value) || x.value < 0; });
    if (absent.length) return fail('missing_path', '分量「' + absent.join('、') + '」缺失或不是有效数值');
    var total = function (list) { return list.reduce(function (s, k) { return s + pick(v, k).value; }, 0); };
    var den = total(d.whole);
    if (den === 0) return fail('zero_denominator', '分母「' + d.whole.join(' + ') + '」合计为 0，无法计算');
    var scale = isNum(d.scale) ? d.scale : 1;
    var ratio = total(d.parts) / den;
    var out = (d.agg === 'sd_ratio' ? Math.sqrt(ratio) : ratio) * scale;
    if (d.floor) out = Math.floor(out);
    return { ok: true, state: 'ok', value: out, visible: [fmtScalar(out)], caption: derivedCaption(block), signature: 'ok|derived|' + d.agg };
  }

  /** 时间位置：数值或带日期的时间文本。只用来定位，显示一律用来源给出的钟点，不换算时区 */
  function timePos(v) {
    if (isNum(v)) return { kind: 'n', at: v };
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) {
      var t = Date.parse(v);
      if (isFinite(t)) return { kind: 't', at: t };
    }
    return null;
  }
  function textAt(row, key) {
    var x = pick(row, key);
    return x.found && !isBlank(x.value) && typeof x.value !== 'object' ? String(x.value) : null;
  }

  /**
   * 由宿主绘制的图。几何与统计都在这里算好，运行时只负责画，页面脚本不参与。
   * 异常状态只认用户确认过的 alert，不按关键字猜；来源没给状态的单独标出，不当作正常。
   * 返回的 chart 是绘图模型；visible 是图上必有的文字，供宿主与渲染结果比对。
   */
  function evaluateChart(c, rows, root, columns) {
    // 给用户看的文字用列标题，没有对应列时才退回字段名
    var titleOf = function (key) { var hit = (columns || []).filter(function (x) { return x.key === key; })[0]; return (hit && hit.label) || key; };
    var keys = CHART_FIELDS[c.kind].map(function (k) { return c[k]; });
    if (c.kind === 'andon' && c.order) keys.push(c.order);
    if (c.kind === 'pareto') ['value', 'detail'].forEach(function (k) { if (c[k]) keys.push(c[k]); });
    if (c.kind === 'vsm') ['move', 'wip', 'count', 'order'].forEach(function (k) { if (c[k]) keys.push(c[k]); });
    if (c.kind === 'trend') keys = keys.concat(c.series.map(function (s) { return s.key; }));
    if (c.kind === 'spc_control') ['ucl', 'lcl', 'usl', 'lsl', 'target'].forEach(function (k) { if (c[k] && !/^data\./.test(c[k])) keys.push(c[k]); });
    if (c.kind === 'histogram') ['usl', 'lsl', 'target'].forEach(function (k) { if (c[k] && !/^data\./.test(c[k])) keys.push(c[k]); });
    if (c.kind === 'scatter' && c.label) keys.push(c.label);
    if (c.kind === 'combo') {
      if (Array.isArray(c.series) && c.series.length) keys = keys.concat(c.series.map(function (s) { return s.key; }));
      else if (c.line) keys.push(c.line);
    }
    var absent = keys.filter(function (k) { return !rows.some(function (r) { return pick(r, k).found; }); });
    if (absent.length) return fail('missing_path', '图表字段「' + absent.join('、') + '」在回包里不存在' + availableColumns(rows));
    var draw = { timeline: timeline, andon: andon, pareto: pareto, trend: trend, vsm: vsm, spc_control: spcControl, histogram: histogram, scatter: scatter, combo: combo }[c.kind];
    var out = draw(c, rows, root, titleOf, columns);
    if (!out.ok) return out;
    var notes = out.notes;
    if (c.alert && c.alert.length) notes.push('异常状态：' + c.alert.join('、'));
    else if (c.kind === 'timeline' || c.kind === 'andon') notes.push('未声明异常状态，颜色只区分状态');
    if (root && root.partial) notes.push('来源还有未读取的记录，图中只统计本次返回的 ' + rows.length + ' 行');
    return {
      ok: true, state: 'ok', rows: rows.length,
      chart: Object.assign({ kind: c.kind, unit: c.unit || '', notes: notes }, out.model),
      visible: out.visible.slice(0, 8), signature: 'ok|chart|' + c.kind + '|' + keys.concat(c.kind === 'vsm' && c.takt ? [c.takt] : []).join(','),
    };
  }

  function timeline(c, rows, root) {
    var bars = [];
    var kinds = {};
    var skipped = 0;
    rows.forEach(function (r) {
      var label = textAt(r, c.label);
      var sv = pick(r, c.start).value;
      var ev = pick(r, c.end).value;
      var s = timePos(sv);
      var e = ev == null ? null : timePos(ev);
      // 结束为空表示仍在持续；写了结束却无法识别或早于开始，都不能画
      if (label === null || !s || (ev != null && (!e || e.kind !== s.kind || e.at < s.at))) { skipped++; return; }
      kinds[s.kind] = true;
      bars.push({ label: label, state: textAt(r, c.state), from: s.at, to: e ? e.at : null, fromText: timeText(sv), toText: e ? timeText(ev) : '持续中' });
    });
    if (!bars.length) return fail('type_error', '没有可绘制的时间区间，请核对开始和结束字段');
    if (Object.keys(kinds).length > 1) return fail('type_error', '开始时间混用了数值和时间文本，无法放在同一条时间轴上');
    // 来源会给出与窗口相交的完整区间；窗口外的部分不计时长，否则图例会把窗口之前的时间也算进来
    var win = windowOf(root, kinds.n ? 'n' : 't');
    var cut = false;
    if (win) {
      bars = bars.filter(function (b) { return b.from < win.to && (b.to === null || b.to > win.from || b.to === b.from && b.from >= win.from); });
      if (!bars.length) return fail('type_error', '返回的时间区间都不在本次读取窗口内');
      bars.forEach(function (b) {
        if (b.from < win.from) { b.from = win.from; b.axisFrom = win.fromText; cut = true; }
        if (b.to !== null && b.to > win.to) { b.to = win.to; b.axisTo = win.toText; cut = true; }
      });
    }
    var min = Math.min.apply(null, bars.map(function (b) { return b.from; }));
    var max = Math.max.apply(null, bars.map(function (b) { return b.to === null ? b.from : b.to; }));
    // 仍在持续的区间画到本次读取的“现在”；来源没有声明就画到图上最晚时刻
    var now = nowOf(root, kinds.n ? 'n' : 't');
    var maxText = null;
    if (now && now.at > max && bars.some(function (b) { return b.to === null; })) {
      var capped = win && win.to < now.at;
      max = capped ? win.to : now.at;
      maxText = capped ? win.toText : now.text;
    }
    var span = max - min || 1;
    var totals = {};
    var lanes = [];
    var byLabel = {};
    bars.forEach(function (b) {
      var to = b.to === null ? max : b.to;
      var alert = isAlert(c, b.state);
      var key = b.state === null ? '' : 's:' + b.state;
      totals[key] = (totals[key] || 0) + (to - b.from);
      var lane = byLabel['l:' + b.label];
      if (!lane) { lane = byLabel['l:' + b.label] = { label: b.label, alertSpan: 0, bars: [] }; lanes.push(lane); }
      if (alert) lane.alertSpan += to - b.from;
      lane.bars.push({ state: b.state, alert: alert, x: (b.from - min) / span, w: (to - b.from) / span, fromText: b.fromText, toText: b.toText });
    });
    // 异常时间最长的排在最前，其余保持来源顺序
    lanes = lanes.map(function (l, i) { return { l: l, i: i }; })
      .sort(function (a, b) { return b.l.alertSpan - a.l.alertSpan || a.i - b.i; }).map(function (x) { return x.l; });
    var notes = [];
    if (lanes.length > MAX_LANES) notes.push('只显示前 ' + MAX_LANES + ' 个，共 ' + lanes.length + ' 个');
    if (skipped) notes.push('缺少名称或时间的 ' + skipped + ' 行未画出');
    if (cut) notes.push('只画出并统计本次读取窗口内的部分，窗口从 ' + win.fromText + ' 开始');
    var legend = Object.keys(totals).map(function (k) {
      var state = k === '' ? null : k.slice(2);
      // 时间文本的时长单位由这里给出（分钟）；数值时间沿用来源单位，不擅自解释
      var amount = kinds.t ? totals[k] / 60000 : totals[k];
      return { state: state, alert: isAlert(c, state), text: (state === null ? '未给出状态' : state) + ' ' + fmtScalar(amount) + (kinds.t ? ' 分钟' : c.unit ? ' ' + c.unit : '') };
    });
    var shown = lanes.slice(0, MAX_LANES);
    var first = bars.find(function (b) { return b.from === min; });
    var last = bars.find(function (b) { return b.to === max; });
    var axis = [first.axisFrom || first.fromText, last ? last.axisTo || last.toText : maxText || '最晚时刻'];
    return { ok: true, notes: notes, model: { lanes: shown, legend: legend, axis: axis },
      visible: axis.concat(shown.slice(0, 2).map(function (l) { return l.label; }), legend.slice(0, 4).map(function (l) { return l.text; })) };
  }

  /** 回包自报的读取窗口：`data.from` 与 `data.to`。两端都能定位、与区间同一种时间且先后有序才采用，否则不裁剪。 */
  function windowOf(root, kind) {
    var d = root && root.data;
    if (!d || typeof d !== 'object') return null;
    var from = timePos(d.from);
    var to = timePos(d.to);
    return from && to && from.kind === kind && to.kind === kind && from.at < to.at
      ? { from: from.at, to: to.at, fromText: timeText(d.from), toText: timeText(d.to) } : null;
  }

  /** 本次读取的“现在”：先取数据自带的截面时刻，再取业务截止；实时来源没有业务截止，取采集时刻。不用本机时间。 */
  function nowOf(root, kind) {
    var ctx = (root && root.time) || {};
    var data = (root && root.data) || {};
    var raw = [data.snapshot_time, ctx.business_as_of, ctx.kind === 'live_source' ? ctx.captured_at : null]
      .filter(function (v) { var p = timePos(v); return p && p.kind === kind; })[0];
    return raw === undefined ? null : { at: timePos(raw).at, text: timeText(raw) };
  }

  function isAlert(c, state) { return state !== null && Array.isArray(c.alert) && c.alert.indexOf(state) >= 0; }

  function andon(c, rows, root) {
    // 只读到一部分时，本次最新的一条未必是真正的最新状态，不能当作现状展示
    if (c.order && root && root.partial) return fail('type_error', '来源还有未读取的记录，无法确定每个对象的最新状态，请缩小读取范围');
    var latest = {};
    var order = [];
    var skipped = 0;
    for (var i = 0; i < rows.length; i++) {
      var label = textAt(rows[i], c.label);
      if (label === null) { skipped++; continue; }
      var at = c.order ? timePos(pick(rows[i], c.order).value) : null;
      if (c.order && !at) { skipped++; continue; }
      var key = 'l:' + label;
      var prev = latest[key];
      if (prev && !c.order) return fail('type_error', '「' + label + '」有多条记录，需要声明 order 才能确定最新状态');
      if (prev && at.kind !== prev.at.kind) return fail('type_error', '排序字段混用了数值和时间文本');
      if (!prev) order.push(key);
      if (!prev || at.at >= prev.at.at) latest[key] = { label: label, at: at, state: textAt(rows[i], c.state) };
    }
    if (!order.length) return fail('all_null', '没有可显示的对象，请核对名称和排序字段');
    var tiles = order.map(function (k) { var t = latest[k]; return { label: t.label, state: t.state, text: t.state === null ? '未给出状态' : t.state, alert: isAlert(c, t.state) }; });
    var bad = tiles.filter(function (t) { return t.alert; });
    var unknown = tiles.filter(function (t) { return t.state === null; });
    var rest = tiles.filter(function (t) { return !t.alert && t.state !== null; });
    var summary = (c.alert && c.alert.length ? '异常 ' + bad.length + ' · 其他 ' : '有状态 ') + rest.length + ' · 未给出状态 ' + unknown.length;
    // 先看异常，再看没有证据的，最后是其余
    var sorted = bad.concat(unknown, rest);
    var notes = [];
    if (sorted.length > MAX_TILES) notes.push('只显示前 ' + MAX_TILES + ' 个，共 ' + sorted.length + ' 个');
    if (skipped) notes.push('缺少名称或排序值的 ' + skipped + ' 行未计入');
    return { ok: true, notes: notes, model: { tiles: sorted.slice(0, MAX_TILES), summary: summary },
      visible: [summary].concat(sorted.slice(0, 2).reduce(function (a, t) { return a.concat([t.label, t.text]); }, [])) };
  }

  function pareto(c, rows, root, titleOf, columns) {
    var sums = {};
    var order = [];
    var skipped = 0;
    for (var i = 0; i < rows.length; i++) {
      var v = c.value ? pick(rows[i], c.value).value : 1;
      if (!isNum(v)) { skipped++; continue; }
      if (v < 0) return fail('type_error', '帕累托图的数值不能为负');
      var label = textAt(rows[i], c.label);
      if (label !== null) label = codeText(columns, c.label, label);
      // detail 有值才细分（如“待机 · 没有可派工单”），没有值就只写大类
      var detail = c.detail && label !== null ? textAt(rows[i], c.detail) : null;
      if (detail !== null) label += ' · ' + codeText(columns, c.detail, detail);
      var key = label === null ? '' : 'l:' + label;
      if (!Object.prototype.hasOwnProperty.call(sums, key)) { sums[key] = 0; order.push(key); }
      sums[key] += v;
    }
    if (!order.length) return fail('all_null', '字段「' + c.value + '」没有有效数值');
    var total = order.reduce(function (s, k) { return s + sums[k]; }, 0);
    var items = order.map(function (k) { return { label: k === '' ? '未给出' : k.slice(2), value: sums[k] }; })
      .sort(function (a, b) { return b.value - a.value; });
    var notes = [c.value ? '按「' + titleOf(c.value) + '」合计' : '按行数统计'];
    if (items.length > MAX_BARS) {
      var tail = items.slice(MAX_BARS - 1);
      items = items.slice(0, MAX_BARS - 1).concat([{ label: '其余 ' + tail.length + ' 类', value: tail.reduce(function (s, t) { return s + t.value; }, 0) }]);
    }
    if (skipped) notes.push('缺少数值的 ' + skipped + ' 行未计入');
    // 来源明确给出的 0 是真实结果（如没有缺料），照实画；只有占比没有意义
    if (total === 0) notes.push('各类都是 0，不计算占比');
    var max = Math.max.apply(null, items.map(function (t) { return t.value; }));
    var run = 0;
    items = items.map(function (t) {
      run += t.value;
      var cum = total === 0 ? null : run / total;
      return { label: t.label, h: total === 0 ? 0 : t.value / max, cum: cum, text: fmtScalar(t.value) + (c.unit ? ' ' + c.unit : ''), cumText: cum === null ? '—' : (cum * 100).toFixed(1) + '%' };
    });
    var head = '合计 ' + fmtScalar(total) + (c.unit ? ' ' + c.unit : '');
    return { ok: true, notes: notes, model: { items: items, total: head },
      visible: [head].concat(items.slice(0, 2).reduce(function (a, t) { return a.concat([t.label, t.text, t.cumText]); }, [])) };
  }

  function trend(c, rows) {
    var pts = [];
    var seen = {};
    var skipped = 0;
    for (var i = 0; i < rows.length; i++) {
      var x = textAt(rows[i], c.label);
      if (x === null) { skipped++; continue; }
      if (seen['x:' + x]) return fail('type_error', '横轴「' + x + '」有多条记录，请先按对象筛选或改用其他图');
      seen['x:' + x] = true;
      var raw = pick(rows[i], c.label).value;
      // 按对象或类别连线会造成并不存在的走势；“2026-03-08 白班”这类以日期开头的班次可以
      if (!isNum(raw) && !/^\d{4}-\d{2}/.test(x)) return fail('type_error', '趋势图的横轴必须是时间，「' + x + '」不是；比较对象或类别请用帕累托图');
      pts.push({ x: timeText(raw), pos: timePos(raw), v: c.series.map(function (s) { var y = pick(rows[i], s.key).value; return isNum(y) ? y : null; }) });
    }
    var empty = c.series.filter(function (s, k) { return !pts.some(function (p) { return p.v[k] !== null; }); });
    if (empty.length) return fail('all_null', '字段「' + empty.map(function (s) { return s.key; }).join('、') + '」没有有效数值');
    // 横轴全是同一种时间才重新排序并按时间间隔定位；否则保持来源顺序、等距排列
    var timed = pts.every(function (p) { return p.pos && p.pos.kind === pts[0].pos.kind; });
    if (timed) pts.sort(function (a, b) { return a.pos.at - b.pos.at; });
    var lo = timed ? pts[0].pos.at : 0;
    var hi = timed ? pts[pts.length - 1].pos.at : pts.length - 1;
    var all = pts.reduce(function (a, p) { return a.concat(p.v.filter(function (y) { return y !== null; })); }, []);
    // 纵轴包含 0，避免把小波动放大成大趋势
    var min = Math.min.apply(null, all.concat([0]));
    var max = Math.max.apply(null, all.concat([0]));
    var span = max - min || 1;
    var unit = c.unit ? ' ' + c.unit : '';
    var series = c.series.map(function (s, k) {
      var have = pts.filter(function (p) { return p.v[k] !== null; });
      return { text: (s.label || s.key) + ' 最新 ' + fmtScalar(have[have.length - 1].v[k]) + unit,
        points: pts.map(function (p, n) { return p.v[k] === null ? null : { x: hi === lo ? 0.5 : ((timed ? p.pos.at : n) - lo) / (hi - lo), y: (p.v[k] - min) / span, text: p.x + '：' + fmtScalar(p.v[k]) + unit }; }) };
    });
    var notes = [];
    var gaps = pts.filter(function (p) { return p.v.some(function (y) { return y === null; }); }).length;
    if (gaps) notes.push(gaps + ' 个点缺值，折线在该处断开');
    if (skipped) notes.push('缺少横轴值的 ' + skipped + ' 行未画出');
    var axis = [pts[0].x, pts[pts.length - 1].x];
    return { ok: true, notes: notes, model: { series: series, axis: axis, range: [fmtScalar(min), fmtScalar(max)] },
      visible: axis.concat(series.slice(0, 4).map(function (s) { return s.text; })) };
  }

  /**
   * 价值流图：每行一道工序，按流经顺序画工序框、在制三角和时间阶梯。
   * 来源没给的一律写“未提供”，不当作 0；加工占比只在每道工序都有数时才算，也不叫增值占比（增值要由用户界定）。
   */
  function vsm(c, rows, root) {
    // 缺一道工序，流向和合计就都不对
    if (root && root.partial) return fail('type_error', '来源还有未读取的工序，无法画出完整的价值流');
    var unit = c.unit ? ' ' + c.unit : '';
    var NONE = '未提供';
    var steps = [];
    for (var i = 0; i < rows.length; i++) {
      var label = textAt(rows[i], c.label);
      if (label === null) return fail('all_null', '第 ' + (i + 1) + ' 行没有工序名称，无法画出完整的价值流');
      var at = c.order ? pick(rows[i], c.order).value : i;
      if (!isNum(at)) return fail('type_error', '工序「' + label + '」的顺序不是数值');
      var v = {};
      ['process', 'wait', 'move', 'wip', 'count'].forEach(function (k) {
        var x = c[k] ? pick(rows[i], c[k]).value : null;
        v[k] = isNum(x) ? x : null;
      });
      if ([v.process, v.wait, v.move, v.wip, v.count].some(function (x) { return x !== null && x < 0; })) return fail('type_error', '工序「' + label + '」的时间或数量不能为负');
      steps.push({ label: label, at: at, v: v });
    }
    if (c.order) {
      steps.sort(function (a, b) { return a.at - b.at; });
      for (var j = 1; j < steps.length; j++) if (steps[j].at === steps[j - 1].at) return fail('type_error', '工序「' + steps[j - 1].label + '」和「' + steps[j].label + '」顺序相同，无法确定流向');
    }
    var have = function (k) { return steps.filter(function (s) { return s.v[k] !== null; }); };
    var sum = function (k) { return have(k).reduce(function (t, s) { return t + s.v[k]; }, 0); };
    if (!have('process').length && !have('wait').length) return fail('all_null', '各工序的加工和等待时间都为空');
    var show = function (x, u) { return x === null ? NONE : fmtScalar(x) + u; };

    var notes = [];
    // 全部没有搬运是来源没提供；只缺几道则合计不完整
    var moves = have('move').length > 0;
    var gaps = steps.filter(function (s) { return s.v.process === null || s.v.wait === null || (moves && s.v.move === null); }).length;
    if (gaps) notes.push(gaps + ' 道工序缺少加工、等待' + (moves ? '或搬运' : '') + '时间，合计只含已有部分，不计算占比');
    var idle = steps.filter(function (s) { return s.v.process === 0; }).map(function (s) { return s.label; });
    if (idle.length) notes.push(idle.join('、') + ' 的加工时间为 0，来源没有记录到加工');
    var counts = have('count').map(function (s) { return s.v.count; });
    if (counts.some(function (n) { return n !== counts[0]; })) notes.push('各工序经过的数量不同，合计是逐工序相加，不等于实际周期');
    if (!c.order) notes.push('工序按来源返回的顺序排列');
    if (steps.length > MAX_STEPS) notes.push('只画出前 ' + MAX_STEPS + ' 道工序，共 ' + steps.length + ' 道，合计包含全部');
    notes.push(moves ? '图中不含工序换型时间' : '图中不含工序换型和搬运时间');

    var process = sum('process');
    var total = process + sum('wait') + sum('move');
    var summary = ['合计 ' + fmtScalar(total) + unit, '加工 ' + fmtScalar(process) + unit + (gaps || total === 0 ? '' : '（' + (process / total * 100).toFixed(1) + '%）'), '等待 ' + fmtScalar(sum('wait')) + unit];
    if (moves) summary.push('搬运 ' + fmtScalar(sum('move')) + unit);
    var longest = have('wait').reduce(function (m, s) { return s.v.wait > (m ? m.v.wait : 0) ? s : m; }, null);
    if (longest) summary.push('等待最长 ' + longest.label);
    var takt = null;
    if (c.takt) {
      var hit = pick(root, c.takt);
      if (!hit.found) return fail('missing_path', '节拍路径「' + c.takt + '」在回包里不存在');
      if (hit.value !== null && !isNum(hit.value)) return fail('type_error', '节拍「' + c.takt + '」不是数值');
      takt = hit.value;
    }
    var model = steps.slice(0, MAX_STEPS).map(function (s) {
      return { label: s.label, longest: s === longest, process: show(s.v.process, unit), wait: show(s.v.wait, unit), move: moves ? show(s.v.move, unit) : '', wip: show(s.v.wip, ''), count: show(s.v.count, '') };
    });
    var taktText = '节拍 ' + show(takt, unit);
    return { ok: true, notes: notes, model: { steps: model, summary: summary, takt: taktText },
      visible: summary.concat([taktText, model[0].label, model[0].process, model[0].wait]) };
  }

  /** 读取可选界限值：支持 data.xxx 回包根路径，或明细行内首个有效数值 */
  function limitValueOf(spec, rows, root) {
    if (!spec) return null;
    if (/^data(\.[A-Za-z_][\w-]*)+$/.test(spec)) {
      var h = pick(root, spec);
      return h.found && isNum(h.value) ? h.value : null;
    }
    for (var i = 0; i < rows.length; i++) {
      var r = pick(rows[i], spec);
      if (r.found && isNum(r.value)) return r.value;
    }
    return null;
  }

  /** SPC 个体控制图（I-MR）：优先使用来源声明控制限，缺失时按 X̄ ± 2.66·MR̄ 估算并明确标注 */
  function spcControl(c, rows, root) {
    var pts = [];
    var skipped = 0;
    for (var i = 0; i < rows.length; i++) {
      var lbl = textAt(rows[i], c.label);
      var y = pick(rows[i], c.value).value;
      if (lbl === null || !isNum(y)) { skipped++; continue; }
      pts.push({ label: timeText(lbl), y: y });
    }
    if (!pts.length) return fail('all_null', '字段「' + c.value + '」没有有效数值');
    var sum = pts.reduce(function (s, p) { return s + p.y; }, 0);
    var mean = sum / pts.length;
    var mrSum = 0;
    for (var m = 1; m < pts.length; m++) mrSum += Math.abs(pts[m].y - pts[m - 1].y);
    var mrBar = pts.length >= 2 ? mrSum / (pts.length - 1) : 0;
    var srcUcl = limitValueOf(c.ucl, rows, root);
    var srcLcl = limitValueOf(c.lcl, rows, root);
    var usl = limitValueOf(c.usl, rows, root);
    var lsl = limitValueOf(c.lsl, rows, root);
    var target = limitValueOf(c.target, rows, root);
    var estimated = srcUcl === null || srcLcl === null;
    var ucl = srcUcl !== null ? srcUcl : mean + 2.66 * mrBar;
    var lcl = srcLcl !== null ? srcLcl : mean - 2.66 * mrBar;
    var oocCount = 0;
    var oosCount = 0;
    var runSide = 0;
    var runLen = 0;
    var maxRun = 0;
    var unit = c.unit ? ' ' + c.unit : '';
    var points = pts.map(function (p) {
      var ooc = (ucl !== null && p.y > ucl) || (lcl !== null && p.y < lcl);
      var oos = (usl !== null && p.y > usl) || (lsl !== null && p.y < lsl);
      if (ooc) oocCount++;
      if (oos) oosCount++;
      var side = p.y > mean ? 1 : p.y < mean ? -1 : 0;
      if (side !== 0 && side === runSide) runLen++;
      else { runSide = side; runLen = side === 0 ? 0 : 1; }
      if (runLen > maxRun) maxRun = runLen;
      return { label: p.label, v: p.y, text: p.label + '：' + fmtScalar(p.y) + unit, outOfControl: ooc, outOfSpec: oos };
    });
    var bounds = points.map(function (p) { return p.v; }).concat([mean, ucl, lcl]);
    if (usl !== null) bounds.push(usl);
    if (lsl !== null) bounds.push(lsl);
    if (target !== null) bounds.push(target);
    var yMin = Math.min.apply(null, bounds);
    var yMax = Math.max.apply(null, bounds);
    var pad = (yMax - yMin) * 0.08 || 1;
    var lo = yMin - pad;
    var hi = yMax + pad;
    var span = hi - lo || 1;
    var n = points.length;
    var normPoints = points.map(function (p, i) {
      return {
        label: p.label, v: p.v, text: p.text, outOfControl: p.outOfControl, outOfSpec: p.outOfSpec,
        x: n <= 1 ? 0.5 : i / (n - 1), y: (p.v - lo) / span,
      };
    });
    var notes = [];
    if (estimated) notes.push('未声明控制限，按 I-MR（均值 ± 2.66 × 平均移动极差）估算');
    else notes.push('使用来源声明的控制限');
    if (n < 5) notes.push('样本量不足 5（当前 ' + n + '），控制限仅供参考');
    if (mrBar === 0 && n >= 2) notes.push('所有观测值相同，波动为 0');
    if (maxRun >= 7) notes.push('存在连续 ' + maxRun + ' 点位于均值同侧');
    if (skipped) notes.push('缺少标签或数值的 ' + skipped + ' 行未计入');
    var summary = '样本 ' + n + ' · 均值 ' + fmtScalar(mean) + unit + ' · 超控制限 ' + oocCount + (usl !== null || lsl !== null ? ' · 超规格 ' + oosCount : '');
    var axis = [points[0].label, points[n - 1].label];
    return {
      ok: true, notes: notes,
      model: {
        points: normPoints, mean: mean, ucl: ucl, lcl: lcl, usl: usl, lsl: lsl, target: target, mrBar: mrBar,
        meanY: (mean - lo) / span, uclY: (ucl - lo) / span, lclY: (lcl - lo) / span,
        uslY: usl !== null ? (usl - lo) / span : null, lslY: lsl !== null ? (lsl - lo) / span : null,
        targetY: target !== null ? (target - lo) / span : null,
        range: [fmtScalar(lo), fmtScalar(hi)], axis: axis, oocCount: oocCount, oosCount: oosCount,
        limitSource: estimated ? 'estimated_imr' : 'declared', summary: summary,
      },
      visible: [summary, '均值 ' + fmtScalar(mean) + unit, '超控制限 ' + oocCount, axis[0]],
    };
  }

  /** 分布直方图：等宽分箱（Sturges 规则），支持可选规格限与 Cpk 参考估算 */
  function histogram(c, rows, root) {
    var vals = [];
    var skipped = 0;
    for (var i = 0; i < rows.length; i++) {
      var v = pick(rows[i], c.value).value;
      if (!isNum(v)) { skipped++; continue; }
      vals.push(v);
    }
    if (!vals.length) return fail('all_null', '字段「' + c.value + '」没有有效数值');
    var n = vals.length;
    var min = Math.min.apply(null, vals);
    var max = Math.max.apply(null, vals);
    var mean = vals.reduce(function (s, x) { return s + x; }, 0) / n;
    var variance = n >= 2 ? vals.reduce(function (s, x) { return s + (x - mean) * (x - mean); }, 0) / (n - 1) : 0;
    var std = Math.sqrt(variance);
    var usl = limitValueOf(c.usl, rows, root);
    var lsl = limitValueOf(c.lsl, rows, root);
    var target = limitValueOf(c.target, rows, root);
    var unit = c.unit ? ' ' + c.unit : '';
    var binCount = isNum(c.bins) && c.bins >= 3 && c.bins <= 20 ? Math.floor(c.bins)
      : Math.max(4, Math.min(12, Math.ceil(1 + 3.322 * (Math.log(Math.max(1, n)) / Math.LN10))));
    var bins = [];
    var notes = [];
    if (min === max) {
      bins.push({ lo: min, hi: max, count: n, h: 1, label: fmtScalar(min) + unit, ratio: 1 });
      notes.push('所有观测值相同，仅展示单柱');
    } else {
      var width = (max - min) / binCount;
      var counts = [];
      for (var b = 0; b < binCount; b++) counts.push(0);
      for (var j = 0; j < n; j++) {
        var idx = Math.floor((vals[j] - min) / width);
        if (idx >= binCount) idx = binCount - 1;
        if (idx < 0) idx = 0;
        counts[idx]++;
      }
      var maxCount = Math.max.apply(null, counts) || 1;
      for (var k = 0; k < binCount; k++) {
        var lo = min + k * width;
        var hi = k === binCount - 1 ? max : min + (k + 1) * width;
        bins.push({
          lo: lo, hi: hi, count: counts[k], h: counts[k] / maxCount,
          ratio: counts[k] / n, label: fmtScalar(lo) + '–' + fmtScalar(hi),
        });
      }
    }
    var cpk = null;
    if (std > 0 && usl !== null && lsl !== null && usl > lsl) {
      cpk = Math.min((usl - mean) / (3 * std), (mean - lsl) / (3 * std));
      if (n < 30) notes.push('样本量 ' + n + ' < 30，Cpk 仅供参考');
    }
    var oosCount = 0;
    if (usl !== null || lsl !== null) {
      oosCount = vals.filter(function (v) { return (usl !== null && v > usl) || (lsl !== null && v < lsl); }).length;
    }
    if (skipped) notes.push('缺少数值的 ' + skipped + ' 行未计入');
    var summary = '样本 ' + n + ' · 均值 ' + fmtScalar(mean) + unit + ' · 标准差 ' + fmtScalar(std) + (cpk !== null ? ' · Cpk ' + fmtScalar(cpk) : '');
    return {
      ok: true, notes: notes,
      model: { bins: bins, count: n, min: min, max: max, mean: mean, std: std, usl: usl, lsl: lsl, target: target, cpk: cpk, oosCount: oosCount, summary: summary },
      visible: [summary, '均值 ' + fmtScalar(mean) + unit, bins[0].label],
    };
  }

  /** 散点相关性图：双数值字段坐标点与 Pearson 相关系数 r */
  function scatter(c, rows, root, titleOf) {
    var pts = [];
    var skipped = 0;
    for (var i = 0; i < rows.length; i++) {
      var xv = pick(rows[i], c.x).value;
      var yv = pick(rows[i], c.y).value;
      if (!isNum(xv) || !isNum(yv)) { skipped++; continue; }
      var lbl = c.label ? textAt(rows[i], c.label) : null;
      pts.push({ x: xv, y: yv, label: lbl });
    }
    if (!pts.length) return fail('all_null', '字段「' + c.x + '」与「' + c.y + '」没有同时有效的数值对');
    var n = pts.length;
    var xs = pts.map(function (p) { return p.x; });
    var ys = pts.map(function (p) { return p.y; });
    var xMin = Math.min.apply(null, xs), xMax = Math.max.apply(null, xs);
    var yMin = Math.min.apply(null, ys), yMax = Math.max.apply(null, ys);
    var xSpan = xMax - xMin || 1;
    var ySpan = yMax - yMin || 1;
    var r = null, slope = null, intercept = null;
    var notes = [];
    if (n >= 3 && xMax !== xMin && yMax !== yMin) {
      var xm = xs.reduce(function (s, v) { return s + v; }, 0) / n;
      var ym = ys.reduce(function (s, v) { return s + v; }, 0) / n;
      var num = 0, dx2 = 0, dy2 = 0;
      for (var j = 0; j < n; j++) {
        var dx = pts[j].x - xm, dy = pts[j].y - ym;
        num += dx * dy; dx2 += dx * dx; dy2 += dy * dy;
      }
      var den = Math.sqrt(dx2 * dy2);
      if (den > 0) {
        r = num / den;
        slope = num / dx2;
        intercept = ym - slope * xm;
      }
    } else {
      notes.push('有效点不足 3 个或存在常数轴，不计算相关系数');
    }
    if (skipped) notes.push('缺少配对数值的 ' + skipped + ' 行未计入');
    if (n > MAX_SCATTER) notes.push('只画出前 ' + MAX_SCATTER + ' 个点，共 ' + n + ' 个点，统计含全部');
    var shownPts = pts.slice(0, MAX_SCATTER).map(function (p) {
      return {
        nx: xMax === xMin ? 0.5 : (p.x - xMin) / xSpan,
        ny: yMax === yMin ? 0.5 : (p.y - yMin) / ySpan,
        text: (p.label ? p.label + ' · ' : '') + titleOf(c.x) + ' ' + fmtScalar(p.x) + '，' + titleOf(c.y) + ' ' + fmtScalar(p.y),
      };
    });
    var rText = r === null ? '样本不足' : 'r = ' + r.toFixed(3);
    var summary = '样本 ' + n + ' · ' + rText;
    return {
      ok: true, notes: notes,
      model: {
        points: shownPts, count: n, r: r, slope: slope, intercept: intercept,
        xTitle: titleOf(c.x), yTitle: titleOf(c.y),
        xRange: [fmtScalar(xMin), fmtScalar(xMax)], yRange: [fmtScalar(yMin), fmtScalar(yMax)],
        lineStart: slope !== null ? (slope * xMin + intercept - yMin) / ySpan : null,
        lineEnd: slope !== null ? (slope * xMax + intercept - yMin) / ySpan : null,
        summary: summary,
      },
      visible: [summary, rText],
    };
  }

  /** 柱折组合图：主轴柱状度量 + 次轴折线指标（独立量纲，均含 0） */
  function combo(c, rows, root, titleOf) {
    var lineDefs = Array.isArray(c.series) && c.series.length ? c.series : c.line ? [{ key: c.line }] : [];
    if (!lineDefs.length) return fail('missing_path', '柱折组合图缺少折线系列声明');
    var rawItems = [];
    var seen = {};
    var skipped = 0;
    for (var i = 0; i < rows.length; i++) {
      var lbl = textAt(rows[i], c.label);
      if (lbl === null) { skipped++; continue; }
      if (seen['l:' + lbl]) return fail('type_error', '横轴「' + lbl + '」有多条记录，请先汇总或筛选');
      seen['l:' + lbl] = true;
      var bv = pick(rows[i], c.value).value;
      var lv = lineDefs.map(function (s) { var y = pick(rows[i], s.key).value; return isNum(y) ? y : null; });
      rawItems.push({ label: timeText(lbl), bar: isNum(bv) ? bv : null, lines: lv });
    }
    if (!rawItems.length) return fail('all_null', '横轴「' + c.label + '」没有有效类别');
    var notes = [];
    if (rawItems.length > MAX_BARS) {
      notes.push('只显示前 ' + MAX_BARS + ' 项，共 ' + rawItems.length + ' 项');
      rawItems = rawItems.slice(0, MAX_BARS);
    }
    var barVals = rawItems.map(function (t) { return t.bar; }).filter(function (v) { return v !== null; });
    if (!barVals.length) return fail('all_null', '柱状字段「' + c.value + '」没有有效数值');
    var emptyLines = lineDefs.filter(function (s, k) { return !rawItems.some(function (t) { return t.lines[k] !== null; }); });
    if (emptyLines.length) return fail('all_null', '折线字段「' + emptyLines.map(function (s) { return s.key; }).join('、') + '」没有有效数值');
    var barMin = Math.min.apply(null, barVals.concat([0]));
    var barMax = Math.max.apply(null, barVals.concat([0]));
    var barSpan = barMax - barMin || 1;
    var allLine = rawItems.reduce(function (a, t) { return a.concat(t.lines.filter(function (v) { return v !== null; })); }, []);
    var lineMin = Math.min.apply(null, allLine.concat([0]));
    var lineMax = Math.max.apply(null, allLine.concat([0]));
    var lineSpan = lineMax - lineMin || 1;
    var unit = c.unit ? ' ' + c.unit : '';
    var lineUnit = c.lineUnit ? ' ' + c.lineUnit : '';
    var n = rawItems.length;
    var items = rawItems.map(function (t, i) {
      return {
        label: t.label, bar: t.bar,
        barH: t.bar === null ? 0 : (t.bar - barMin) / barSpan,
        barText: t.bar === null ? '—' : fmtScalar(t.bar) + unit,
        x: (i + 0.5) / n,
      };
    });
    var lineSeries = lineDefs.map(function (s, k) {
      var pts = rawItems.map(function (t, i) {
        return t.lines[k] === null ? null : { x: (i + 0.5) / n, y: (t.lines[k] - lineMin) / lineSpan, text: t.label + '：' + fmtScalar(t.lines[k]) + lineUnit };
      });
      var have = rawItems.filter(function (t) { return t.lines[k] !== null; });
      return { label: s.label || titleOf(s.key), latestText: (s.label || titleOf(s.key)) + ' 最新 ' + fmtScalar(have[have.length - 1].lines[k]) + lineUnit, points: pts };
    });
    if (skipped) notes.push('缺少横轴标签的 ' + skipped + ' 行未计入');
    var barTotal = barVals.reduce(function (s, v) { return s + v; }, 0);
    var summary = titleOf(c.value) + ' 合计 ' + fmtScalar(barTotal) + unit + ' · ' + lineSeries.length + ' 条折线';
    return {
      ok: true, notes: notes,
      model: {
        items: items, barTitle: titleOf(c.value), barRange: [fmtScalar(barMin), fmtScalar(barMax)],
        lineSeries: lineSeries, lineRange: [fmtScalar(lineMin), fmtScalar(lineMax)], summary: summary,
      },
      visible: [summary, items[0].label, items[0].barText],
    };
  }

  /** 统计值：按声明对明细行做受控计算 */
  function evaluateDerived(block, rows) {
    var d = block.derived;
    if (d.agg === 'count') {
      return { ok: true, state: 'ok', value: rows.length, rows: rows.length, visible: [fmtScalar(rows.length)],
        caption: derivedCaption(block), signature: 'ok|derived|count' };
    }
    var nums = [];
    var dens = [];
    var excluded = 0;
    for (var i = 0; i < rows.length; i++) {
      var a = pick(rows[i], d.field);
      var b = d.agg === 'ratio' ? pick(rows[i], d.denominator) : { found: true, value: 0 };
      var av = a.found ? a.value : undefined;
      var bv = b.found ? b.value : undefined;
      if (!isNum(av) || (d.agg === 'ratio' && !isNum(bv))) { excluded++; continue; }
      nums.push(av);
      if (d.agg === 'ratio') dens.push(bv);
    }
    if (!nums.length) {
      var has = function (key) { return rows.some(function (r) { return pick(r, key).found; }); };
      // 先指出真正缺的那个字段：缺分母时不能怪到分子头上，否则会照着错误的提示去改
      var absent = [d.field].concat(d.agg === 'ratio' ? [d.denominator] : []).filter(function (k) { return !has(k); });
      if (absent.length) return fail('missing_path', absent.map(function (k) { return (k === d.field ? '输入字段「' : '分母字段「') + k + '」'; }).join('、') + '在回包里不存在' + availableColumns(rows));
      return fail('all_null', '输入字段「' + d.field + '」' + (d.agg === 'ratio' ? '与分母「' + d.denominator + '」没有同时有效的数值' : '没有有效数值'));
    }
    var out;
    var sum = nums.reduce(function (s, x) { return s + x; }, 0);
    if (d.agg === 'sum') out = sum;
    else if (d.agg === 'avg') out = sum / nums.length;
    else if (d.agg === 'min') out = Math.min.apply(null, nums);
    else if (d.agg === 'max') out = Math.max.apply(null, nums);
    else {
      var den = dens.reduce(function (s, x) { return s + x; }, 0);
      if (den === 0) return fail('zero_denominator', '分母「' + d.denominator + '」合计为 0，比率无法计算');
      out = sum / den;
    }
    if (!isNum(out)) return fail('type_error', '派生结果不是有限数值');
    return { ok: true, state: 'ok', value: out, rows: rows.length, excluded: excluded, visible: [fmtScalar(out)],
      caption: derivedCaption(block) + (excluded ? '；排除缺值行 ' + excluded : ''), signature: 'ok|derived|' + d.agg };
  }

  function derivedCaption(block) {
    var d = block.derived;
    var f = isPartRatio(d) ? (d.agg === 'sd_ratio' ? '√(' : '') + '(' + d.parts.join(' + ') + ') ÷ (' + d.whole.join(' + ') + ')' + (d.agg === 'sd_ratio' ? ')' : '') + (isNum(d.scale) ? ' × ' + d.scale : '') + (d.floor ? '，向下取整' : '')
      : d.agg === 'count' ? '行数' : d.agg === 'ratio' ? 'Σ' + d.field + ' ÷ Σ' + d.denominator : d.agg + '(' + d.field + ')';
    return '算法：' + f + (d.unit ? '；单位：' + d.unit : '') + (d.window ? '；时间范围：' + d.window : '') + (d.grain ? '；粒度：' + d.grain : '');
  }

  /**
   * 来源在回包里怎么说“还有没有更多”。
   * has_more 最明确，优先采用；否则看续页字段（next_cursor / next_offset / next_after[_*]），字段在而值为空表示已到末页。
   * 返回 { more, declared }；declared 为 false 表示来源没有说，不能当作“没有更多”。
   */
  function moreInfo(res) {
    var d = res && res.data && typeof res.data === 'object' ? res.data : {};
    if ((res && res.truncated === true) || d.truncated === true) return { more: true, declared: true };
    if (typeof d.has_more === 'boolean') return { more: d.has_more, declared: true };
    var keys = Object.keys(d).filter(function (k) { return /^next_(?:cursor|offset|after(?:_\w+)?)$/.test(k); });
    return { more: keys.some(function (k) { return d[k] != null && d[k] !== ''; }), declared: keys.length > 0 };
  }

  /**
   * 本次读取是否只拿到一部分，以及固定的中文说明；读完整时返回 null。
   * 条数与“是否还有更多”只取自读取结果：总数只用来源给的 total，没有就写明未提供，不估算。
   * path 是区块读取的列表路径；省略时由回包判断主列表，判断不出就不写条数。
   * 注意：Observe / Subscribe 外层的 nextCursor 是事件位置，几乎总有值，不代表还有下一页，不能拿来判断。
   */
  function readCoverage(res, args, path) {
    if (!res) return null;
    var a = args || {};
    var d = res.data && typeof res.data === 'object' && !Array.isArray(res.data) ? res.data : {};
    var lists = Object.keys(d).filter(function (k) { return Array.isArray(d[k]); });
    // 游标翻的是哪张列表：约定的 items，或回包里唯一的数组
    var main = lists.indexOf('items') >= 0 ? 'items' : lists.length === 1 ? lists[0] : null;
    var top = Array.isArray(res.objects) ? res.objects : Array.isArray(res.events) ? res.events : null;
    var list = path ? pick(res, path).value : top || (main ? d[main] : null);
    var rows = Array.isArray(list) ? list.length : null;
    var isMain = !path || path === 'objects' || path === 'data.' + main;
    var info = moreInfo(res);
    if (!info.more) {
      // 来源没说有没有更多，但条数正好顶到上限：只能说“可能”
      // 区块按 id 读单个对象时，回包仍带每页条数，但不存在“更多”（列表区块不允许带 id 参数）
      if (path === 'objects' && (a.id || a.object_id)) return null;
      // 来源只给了 total：与已读到的位置相等就是读全了；更大时可能还有更多，也可能是别的合计（如总件数），如实并列两个数。
      // 用游标翻到中间页时不知道读到了第几条，不据此判断
      if (!info.declared && isMain && rows !== null && Number.isInteger(d.total) && !a.cursor) {
        var read = (a.offset > 0 ? a.offset : 0) + rows;
        if (read === d.total) return null;
        if (read < d.total) return { kind: 'maybe', rows: rows, total: d.total, text: '本次读取 ' + rows + ' 条，来源给出的总数为 ' + d.total + '，可能还有更多' };
      }
      var limit = isNum(res.pageLimit) ? res.pageLimit : a.limit;
      if (info.declared || !isMain || !rows || !isNum(limit) || rows < limit) return null;
      return { kind: 'maybe', rows: rows, text: '仅读取 ' + rows + ' 条，已达单次读取上限，来源未说明是否还有更多' };
    }
    var out = function (text, total) { return { kind: 'more', rows: rows, total: total, text: text }; };
    if (rows === null) return out('仅返回部分数据，还有更多');
    if (rows === 0) return out('本次没有返回记录，但来源还有更多');
    if (!isMain) return out('本次返回 ' + rows + ' 条；来源还有未返回的数据，未说明是否属于这里');
    // 从中间某页读起时不能说“前 N 条”
    var head = !Array.isArray(res.events) && ((typeof a.cursor === 'string' && a.cursor) || a.offset > 0) ? '本页 ' : '仅前 ';
    if (Number.isInteger(d.total) && d.total > rows) return out(head + rows + ' 条，共 ' + d.total + ' 条', d.total);
    return out(head + rows + ' 条，还有更多（来源未提供总数）');
  }

  /** 由读取结果构造求值根：命名查询取 data，Observe 取各对象的 state */
  function buildRoot(res) {
    // 来源声明被截断或还有下一页：图表要如实说明只覆盖了一部分
    return { partial: moreInfo(res).more, truncated: !!(res && res.truncated === true), pageLimit: res && res.pageLimit, time: res && res.time_context, data: res && res.data, objects: res && Array.isArray(res.objects) ? res.objects.map(function (o) { return o && o.state; }) : [] };
  }

  return { checkShape: checkShape, evaluateBlock: evaluateBlock, buildRoot: buildRoot, readCoverage: readCoverage };
}
