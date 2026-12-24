/**
 * 桌面「必需业务区块」的确定性取值与校验内核（#255）。ES Module，零外部依赖。
 *
 * 与 a2uiStatsCore.js 同一套做法：`createDesktopBlockEngine()` 必须 100% 自包含（不引用模块级变量），
 * 这样服务端、前端和沙箱 iframe 里的运行时可以用同一份代码判定同一个区块，口径不会漂移。
 *
 * 区块声明（由用户确认的规格给出，页面和模型改不了）：
 *   { id, label, worldId, operationId, type: 'list'|'number'|'string'|'boolean', path,
 *     columns?: [{ key, label? }],          // list：每行里要展示的字段子路径
 *     derived?: { agg, field?, denominator?, unit?, window?, grain?, zeroDenominator? },  // 可与 columns 并存：统计值和明细表都显示
 *     allowEmpty?: { confirmed: true, reason } }  // 用户明确确认的可选空状态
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
  var METADATA = /^(?:ok|as_of|asOf|observed_at|time_base|time_context|clock|site_id|run_id|operation|protocol_version|truncated|.*_cursor|committed_minute|from_minute|to_minute|bucket_minutes|.*offset|limit|page|source|scope)$/;
  var AGGS = ['count', 'sum', 'avg', 'min', 'max', 'ratio'];
  var MAX_ROWS = 200;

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

  function lastKey(path) {
    var parts = String(path || '').split('.');
    return parts[parts.length - 1];
  }

  function fmtScalar(v) {
    if (typeof v === 'number') return Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 4 });
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    return String(v);
  }

  /** 路径与声明是否合法（不看数据）：规格规整时调用 */
  function checkShape(block) {
    var problems = [];
    if (!block || typeof block !== 'object') return ['区块声明无效'];
    if (!/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(String(block.id || ''))) problems.push('区块 ID 只能用字母、数字、下划线，且以字母开头');
    if (['list', 'number', 'string', 'boolean'].indexOf(block.type) < 0) problems.push('区块类型必须是 list、number、string 或 boolean');
    if (!block.path || !/^[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*)*$/.test(String(block.path))) problems.push('字段路径格式无效');
    if (block.type === 'list') {
      if (block.derived) {
        if (AGGS.indexOf(block.derived.agg) < 0) problems.push('派生指标聚合方式必须是 ' + AGGS.join('、'));
        else if (block.derived.agg !== 'count' && !block.derived.field) problems.push('派生指标需要声明输入字段');
        if (block.derived.agg === 'ratio' && !block.derived.denominator) problems.push('比率需要声明分母字段');
      } else if (!Array.isArray(block.columns) || !block.columns.length) {
        problems.push('明细区块需要至少一个展示列');
      }
    } else if (block.derived) {
      problems.push('派生指标的区块类型必须是 list（对明细行聚合）');
    }
    return problems;
  }

  function fail(state, reason) {
    return { ok: false, state: state, reason: reason, visible: [], signature: state };
  }

  /** 明细表：校验声明的列，并给出要展示的行。纯明细区块与「统计 + 明细」区块共用 */
  function evaluateTable(block, rows) {
    var cols = block.columns.map(function (c) { return typeof c === 'string' ? { key: c } : c; });
    var present = cols.filter(function (c) { return rows.some(function (r) { return pick(r, c.key).found; }); });
    if (!present.length) return fail('no_column', '声明的列 ' + cols.map(function (c) { return c.key; }).join('、') + ' 在回包里都不存在');
    var missingCols = cols.filter(function (c) { return present.indexOf(c) < 0; }).map(function (c) { return c.key; });
    if (missingCols.length) return fail('missing_path', '列「' + missingCols.join('、') + '」在回包里不存在');
    var shown = rows.slice(0, MAX_ROWS).map(function (r) {
      var o = {};
      cols.forEach(function (c) {
        var x = pick(r, c.key);
        o[c.key] = x.found && (isNum(x.value) || typeof x.value === 'boolean' || (typeof x.value === 'string' && x.value.trim())) ? x.value : null;
      });
      return o;
    });
    var hasValue = shown.some(function (o) { return cols.some(function (c) { return o[c.key] !== null; }); });
    if (!hasValue) return fail('all_null', '所有展示列的值都为空');
    var first = shown.find(function (o) { return cols.some(function (c) { return o[c.key] !== null; }); });
    return {
      ok: true, state: 'ok', rows: rows.length, shown: shown,
      columns: cols.map(function (c) { return { key: c.key, label: c.label || c.key }; }),
      // 表格按原值显示，可见文本也用原值，宿主才能和渲染结果逐字比对
      visible: cols.map(function (c) { return first[c.key]; }).filter(function (x) { return x !== null; }).map(String),
      signature: 'ok|list|' + cols.map(function (c) { return c.key; }).join(','),
    };
  }

  /**
   * 对真实回包判定一个区块。root 为 { data, objects }。
   * 返回 { ok, state, reason, value?, rows?, columns?, visible[], signature, caption? }。
   * signature 只含结构事实（状态、类型、列、是否有行），不含具体数值：数据随水位推进时不应让证据失效。
   */
  function evaluateBlock(block, root) {
    var problems = checkShape(block);
    if (problems.length) return fail('missing_path', problems[0]);
    var path = String(block.path);
    if (METADATA.test(lastKey(path))) return fail('metadata_only', '路径「' + path + '」是信封或分页元数据，不是业务数据');
    var hit = pick(root, path);
    if (!hit.found) return fail('missing_path', '真实回包里没有路径「' + path + '」');
    var v = hit.value;
    var allowEmpty = block.allowEmpty && block.allowEmpty.confirmed === true;

    if (block.type !== 'list') {
      if (v == null || (typeof v === 'string' && !v.trim())) return fail('all_null', '路径「' + path + '」的值为空');
      var okType = block.type === 'number' ? isNum(v) : block.type === 'string' ? typeof v === 'string' : typeof v === 'boolean';
      if (!okType) return fail('type_error', '路径「' + path + '」应为 ' + block.type + '，实际是 ' + (Array.isArray(v) ? 'array' : typeof v));
      return { ok: true, state: 'ok', value: v, visible: [fmtScalar(v)], signature: 'ok|' + block.type };
    }

    if (!Array.isArray(v)) return fail('type_error', '路径「' + path + '」应为数组，实际是 ' + (v == null ? 'null' : typeof v));
    if (v.length === 0) {
      if (allowEmpty) {
        return { ok: true, state: 'empty', rows: 0, value: null, columns: [], visible: [], allowedEmpty: true,
          reason: block.allowEmpty.reason || '用户确认的空状态', signature: 'empty-allowed|list' };
      }
      return fail('empty', '路径「' + path + '」读到的明细为空');
    }
    var rows = v.filter(function (r) { return r && typeof r === 'object' && !Array.isArray(r); });
    if (!rows.length) return fail('type_error', '路径「' + path + '」的元素不是对象');

    if (block.derived) {
      var stat = evaluateDerived(block, rows);
      // 同一区块既有统计又有展示列：两者都要显示，任何一边不合格都不算通过
      if (!stat.ok || !block.columns || !block.columns.length) return stat;
      var table = evaluateTable(block, rows);
      if (!table.ok) return table;
      return Object.assign({}, stat, { shown: table.shown, columns: table.columns,
        visible: stat.visible.concat(table.visible), signature: stat.signature + '|' + table.signature });
    }

    return evaluateTable(block, rows);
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
      var seen = rows.some(function (r) { return pick(r, d.field).found; });
      return fail(seen ? 'all_null' : 'missing_path', '输入字段「' + d.field + '」' + (seen ? '没有有效数值' : '在回包里不存在'));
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
    var f = d.agg === 'count' ? '行数' : d.agg === 'ratio' ? 'Σ' + d.field + ' ÷ Σ' + d.denominator : d.agg + '(' + d.field + ')';
    return '算法：' + f + (d.unit ? '；单位：' + d.unit : '') + (d.window ? '；时间范围：' + d.window : '') + (d.grain ? '；粒度：' + d.grain : '');
  }

  /** 由读取结果构造求值根：命名查询取 data，Observe 取各对象的 state */
  function buildRoot(res) {
    return { data: res && res.data, objects: res && Array.isArray(res.objects) ? res.objects.map(function (o) { return o && o.state; }) : [] };
  }

  return { checkShape: checkShape, evaluateBlock: evaluateBlock, buildRoot: buildRoot };
}
