/**
 * G-UI 沙箱（sandbox="allow-scripts" iframe）内置的轻量可视化渲染内核。
 *
 * 挂载在 `window.AgentPodDesktop` 上：
 *  - `window.AgentPodDesktop.renderChart(target, spec)`：支持全部 26 类 A2UI 专业图表
 *  - `window.AgentPodDesktop.renderWidget(target, component)`：支持 5 类 A2UI 容器组件
 *    （metric_grid / chart / table / insight / composite）
 *
 * 约束：
 *  - 零外部依赖、零网络请求（遵循 DESKTOP_IFRAME_CSP `connect-src 'none'`）
 *  - 不依赖 Node 内置模块或 DOM 宿主变量（可同时被 Vite 打包与 Node 22 strip-types 导入）
 *  - 统计口径与 `src/shared/a2uiCharts.ts` 保持一致（Pareto 80/20、OEE 瀑布、SPC 7点偏移、
 *    Yamazumi LOB%、Cp/Cpk 直方图、VSM LT/PCE%、Andon 阈值分级、Gantt 时间解析等）
 */

export const DESKTOP_WIDGET_RUNTIME_SCRIPT = String.raw`(function(){
  if (!window.AgentPodDesktop) return;
  var PALETTE = ['#2563EB', '#0EA5E9', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899', '#14B8A6'];
  var ALIASES = {
    bar:'bar', column:'bar', line:'line', area:'area', pie:'pie', donut:'pie', doughnut:'pie',
    horizontal_bar:'horizontal_bar', hbar:'horizontal_bar', scatter:'scatter', bubble:'scatter',
    combo:'combo', composed:'combo', dual_axis:'combo', bar_line:'combo',
    stacked_bar:'stacked_bar', stacked:'stacked_bar', radar:'radar', funnel:'funnel',
    pareto:'pareto', pareto_chart:'pareto', '80_20':'pareto',
    waterfall:'waterfall', oee_waterfall:'waterfall', bridge:'waterfall',
    spc_control:'spc_control', spc:'spc_control', control:'spc_control', control_chart:'spc_control', xbar:'spc_control', imr:'spc_control',
    heatmap:'heatmap', heat_map:'heatmap', matrix:'heatmap',
    gauge:'gauge', bullet:'gauge', dial:'gauge', meter:'gauge',
    yamazumi:'yamazumi', line_balance:'yamazumi', balance:'yamazumi', takt:'yamazumi',
    histogram:'histogram', hist:'histogram', dist:'histogram', distribution:'histogram', cpk:'histogram',
    dumbbell:'dumbbell', before_after:'dumbbell', slope:'dumbbell', kaizen:'dumbbell',
    boxplot:'boxplot', box_plot:'boxplot', box:'boxplot', whisker:'boxplot',
    quadrant:'quadrant', '2x2':'quadrant', four_quadrant:'quadrant',
    gantt:'gantt', timeline:'gantt', schedule:'gantt', aps:'gantt',
    treemap:'treemap', tree_map:'treemap', hierarchy:'treemap',
    tornado:'tornado', butterfly:'tornado', sensitivity:'tornado', diverging:'tornado',
    vsm:'vsm', value_stream:'vsm', value_stream_map:'vsm', lead_time:'vsm',
    andon:'andon', status_grid:'andon', status_board:'andon', machine_status:'andon',
    sankey:'sankey', flow:'sankey', material_flow:'sankey', energy_flow:'sankey'
  };

  function normType(raw) {
    var k = String(raw || 'bar').trim().toLowerCase();
    return ALIASES[k] || 'bar';
  }
  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  function toNum(raw) {
    if (typeof raw === 'number') return isFinite(raw) ? raw : NaN;
    if (typeof raw === 'string' && raw.trim()) {
      var n = Number(raw.replace(/[,%￥$\s]/g, ''));
      return isFinite(n) ? n : NaN;
    }
    return NaN;
  }
  function fmtNum(v, d) {
    if (typeof v !== 'number' || !isFinite(v)) return '-';
    var digits = d === undefined ? 2 : d;
    var p = Math.pow(10, digits);
    var r = Math.round(v * p) / p;
    return Number(r).toLocaleString('zh-CN', { maximumFractionDigits: digits });
  }
  function resolveEl(target) {
    if (!target) return null;
    if (typeof target === 'string') return document.querySelector(target);
    if (target && target.nodeType === 1) return target;
    return null;
  }
  function truncText(s, maxLen) {
    var str = String(s == null ? '' : s);
    return str.length > maxLen ? str.slice(0, maxLen - 1) + '…' : str;
  }
  function ensureStyles() {
    if (document.getElementById('ap-desktop-widgets-style')) return;
    var st = document.createElement('style');
    st.id = 'ap-desktop-widgets-style';
    st.textContent = [
      '.apw-card{background:#fff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#0f172a;}',
      '.apw-hdr{padding:10px 14px;border-bottom:1px solid #f1f5f9;display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap;}',
      '.apw-title{font-size:13px;font-weight:600;color:#0f172a;margin:0;}',
      '.apw-sub{font-size:11px;color:#64748b;margin:2px 0 0 0;}',
      '.apw-tag{font-size:10px;padding:1px 6px;border-radius:4px;background:#f1f5f9;color:#475569;font-family:ui-monospace,monospace;}',
      '.apw-bar-info{padding:6px 14px;background:#f8fafc;border-bottom:1px solid #f1f5f9;display:flex;flex-wrap:wrap;gap:12px;justify-content:space-between;font-size:11px;color:#475569;font-variant-numeric:tabular-nums;}',
      '.apw-body{padding:12px 14px;}',
      '.apw-svg{width:100%;height:auto;display:block;overflow:visible;}',
      '.apw-legend{display:flex;flex-wrap:wrap;gap:10px;margin-top:8px;font-size:11px;color:#475569;}',
      '.apw-leg-item{display:inline-flex;align-items:center;gap:5px;}',
      '.apw-leg-dot{width:8px;height:8px;border-radius:2px;display:inline-block;}',
      '.apw-kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;}',
      '.apw-kpi-item{background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px;}',
      '.apw-kpi-lbl{font-size:11px;color:#64748b;margin-bottom:4px;}',
      '.apw-kpi-val{font-size:20px;font-weight:700;color:#0f172a;font-variant-numeric:tabular-nums;line-height:1.2;}',
      '.apw-kpi-delta{font-size:11px;margin-top:4px;font-variant-numeric:tabular-nums;}',
      '.apw-tone-positive{color:#059669;}.apw-tone-warning{color:#d97706;}.apw-tone-negative{color:#dc2626;}.apw-tone-neutral{color:#64748b;}',
      '.apw-tbl-wrap{overflow-x:auto;}',
      '.apw-tbl{width:100%;border-collapse:collapse;font-size:12px;font-variant-numeric:tabular-nums;}',
      '.apw-tbl th{text-align:left;padding:7px 10px;background:#f8fafc;border-bottom:1px solid #e2e8f0;font-weight:600;color:#475569;white-space:nowrap;}',
      '.apw-tbl td{padding:7px 10px;border-bottom:1px solid #f1f5f9;color:#1e293b;}',
      '.apw-tbl tr:last-child td{border-bottom:none;}',
      '.apw-insight{border-radius:10px;padding:12px 14px;border:1px solid #bfdbfe;background:#eff6ff;color:#1e3a8a;font-size:12.5px;line-height:1.6;}',
      '.apw-insight.positive{border-color:#a7f3d0;background:#ecfdf5;color:#065f46;}',
      '.apw-insight.warning{border-color:#fde68a;background:#fffbeb;color:#92400e;}',
      '.apw-insight-ttl{font-weight:600;margin-bottom:4px;font-size:13px;}',
      '.apw-comp-grid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:12px;}',
      '.apw-span-full{grid-column:span 12 / span 12;}.apw-span-half{grid-column:span 6 / span 6;}.apw-span-wide{grid-column:span 7 / span 7;}.apw-span-narrow{grid-column:span 5 / span 5;}',
      '@media (max-width:760px){.apw-span-half,.apw-span-wide,.apw-span-narrow{grid-column:span 12 / span 12;}}',
      '.apw-andon-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(138px,1fr));gap:8px;}',
      '.apw-andon-tile{border-radius:8px;padding:9px 10px;border:1px solid #e2e8f0;}',
      '.apw-andon-good{background:#ecfdf5;border-color:#a7f3d0;color:#065f46;}',
      '.apw-andon-warn{background:#fffbeb;border-color:#fde68a;color:#92400e;}',
      '.apw-andon-critical{background:#fef2f2;border-color:#fecaca;color:#991b1b;}',
      '.apw-andon-idle{background:#f8fafc;border-color:#e2e8f0;color:#475569;}',
      '.apw-empty{padding:24px;text-align:center;color:#94a3b8;font-size:12px;}'
    ].join('');
    (document.head || document.documentElement).appendChild(st);
  }

  function parseGanttMs(raw) {
    if (typeof raw === 'number' && isFinite(raw)) return { val: raw, mode: 'number' };
    if (typeof raw !== 'string') return null;
    var s = raw.trim();
    if (!s) return null;
    var m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (m) {
      var hh = Number(m[1]), mm = Number(m[2]), ss = m[3] ? Number(m[3]) : 0;
      if (hh <= 23 && mm <= 59 && ss <= 59) return { val: hh * 60 + mm + ss / 60, mode: 'time' };
    }
    var nOnly = toNum(s);
    if (isFinite(nOnly) && s.indexOf(':') < 0 && !/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(s)) {
      return { val: nOnly, mode: 'number' };
    }
    var ms = Date.parse(s.replace(/\//g, '-'));
    if (isFinite(ms)) return { val: ms, mode: 'datetime' };
    return null;
  }

  function fmtGanttTick(val, mode) {
    if (mode === 'datetime') {
      var d = new Date(val);
      var m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
      var hh = String(d.getHours()).padStart(2, '0'), mm = String(d.getMinutes()).padStart(2, '0');
      return hh === '00' && mm === '00' ? (m + '-' + day) : (m + '-' + day + ' ' + hh + ':' + mm);
    }
    if (mode !== 'time') return fmtNum(val, 1);
    var mins = Math.round(val) % 1440;
    if (mins < 0) mins += 1440;
    var h = Math.floor(mins / 60), mi = mins % 60;
    return (h < 10 ? '0' : '') + h + ':' + (mi < 10 ? '0' : '') + mi;
  }

  function quantile(sorted, p) {
    if (!sorted.length) return 0;
    var idx = (sorted.length - 1) * p;
    var lo = Math.floor(idx), hi = Math.ceil(idx);
    return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }

  function niceRange(minV, maxV) {
    if (!isFinite(minV) || !isFinite(maxV)) return { min: 0, max: 100 };
    if (minV === maxV) return { min: minV > 0 ? 0 : minV - 1, max: maxV === 0 ? 10 : maxV * 1.2 };
    var span = maxV - minV;
    return { min: minV > 0 && minV < span * 0.25 ? 0 : minV - span * 0.08, max: maxV + span * 0.08 };
  }

  function normalizeSpec(spec) {
    var s = spec && typeof spec === 'object' ? spec : {};
    var type = normType(s.chartType);
    var data = Array.isArray(s.data) ? s.data.filter(function(r) { return r && typeof r === 'object'; }) : [];
    var keys = data.length ? Object.keys(data[0]) : [];
    var xKey = typeof s.xKey === 'string' && keys.indexOf(s.xKey) >= 0 ? s.xKey : (keys[0] || 'x');
    var series = Array.isArray(s.series)
      ? s.series.filter(function(x) { return x && x.dataKey; }).map(function(x, i) {
          return { dataKey: String(x.dataKey), name: String(x.name || x.dataKey), color: x.color || PALETTE[i % PALETTE.length] };
        })
      : [];
    if (!series.length && data.length) {
      series = keys.filter(function(k) {
        return k !== xKey && (typeof data[0][k] === 'number' || isFinite(toNum(data[0][k])) || (type === 'gantt' && parseGanttMs(data[0][k])));
      }).slice(0, 4).map(function(k, i) { return { dataKey: k, name: k, color: PALETTE[i % PALETTE.length] }; });
    }
    var sSet = {};
    series.forEach(function(it) { sSet[it.dataKey] = true; });
    var labelKey = typeof s.labelKey === 'string' && keys.indexOf(s.labelKey) >= 0
      ? s.labelKey
      : keys.find(function(k) { return k !== xKey && !sSet[k] && typeof data[0][k] === 'string'; });
    return {
      chartType: type,
      title: typeof s.title === 'string' ? s.title : '',
      subtitle: typeof s.subtitle === 'string' ? s.subtitle : '',
      xKey: xKey,
      labelKey: labelKey,
      series: series,
      data: data,
      thresholds: s.thresholds && typeof s.thresholds === 'object' ? s.thresholds : {},
      height: typeof s.height === 'number' && s.height > 120 ? s.height : 250
    };
  }

  function svgGridAxes(W, H, pad, xLabels, yMin, yMax, unit) {
    var out = [];
    var plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
    var ticks = 4;
    for (var i = 0; i <= ticks; i++) {
      var frac = i / ticks;
      var y = pad.t + plotH - frac * plotH;
      var val = yMin + frac * (yMax - yMin);
      out.push('<line x1="' + pad.l + '" y1="' + y.toFixed(1) + '" x2="' + (W - pad.r) + '" y2="' + y.toFixed(1) + '" stroke="#e2e8f0" stroke-dasharray="3 3"/>');
      out.push('<text x="' + (pad.l - 6) + '" y="' + (y + 3).toFixed(1) + '" text-anchor="end" font-size="10" fill="#64748b">' + esc(fmtNum(val, 1) + (i === ticks && unit ? unit : '')) + '</text>');
    }
    var step = Math.max(1, Math.ceil(xLabels.length / 10));
    for (var j = 0; j < xLabels.length; j += step) {
      var x = pad.l + (j + 0.5) * (plotW / Math.max(1, xLabels.length));
      out.push('<text x="' + x.toFixed(1) + '" y="' + (H - pad.b + 14) + '" text-anchor="middle" font-size="10" fill="#475569">' + esc(truncText(xLabels[j], 10)) + '</text>');
    }
    return out.join('');
  }

  function legendHtml(items) {
    if (!items || !items.length) return '';
    return '<div class="apw-legend">' + items.map(function(it) {
      return '<span class="apw-leg-item"><span class="apw-leg-dot" style="background:' + esc(it.color) + '"></span><span>' + esc(it.name) + '</span></span>';
    }).join('') + '</div>';
  }

  function renderCartesianChart(cfg) {
    var W = 640, H = cfg.height, pad = { t: 16, r: 22, b: 32, l: 50 };
    var plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
    var rows = cfg.data, xKey = cfg.xKey, series = cfg.series, t = cfg.chartType;
    var unit = cfg.thresholds.unit || '';

    if (t === 'horizontal_bar' || t === 'funnel') {
      var s0 = series[0];
      var list = rows.map(function(r, idx) {
        return { label: String(r[xKey] || ('#' + (idx + 1))), val: toNum(r[s0.dataKey]) || 0 };
      });
      if (t === 'horizontal_bar') list.sort(function(a, b) { return b.val - a.val; });
      var maxV = Math.max.apply(null, list.map(function(x) { return x.val; }).concat([1]));
      var rowH = 26, svgH = Math.max(120, list.length * rowH + 18);
      var elems = [];
      list.forEach(function(item, i) {
        var y = 10 + i * rowH;
        var bw = Math.max(2, (item.val / maxV) * (W - 210));
        var bx = t === 'funnel' ? 130 + ((W - 210) - bw) / 2 : 130;
        var conv = t === 'funnel' && i > 0 && list[i - 1].val > 0 ? ' (' + Math.round((item.val / list[i - 1].val) * 100) + '%)' : '';
        elems.push('<text x="122" y="' + (y + 15) + '" text-anchor="end" font-size="11" fill="#334155">' + esc(truncText(item.label, 14)) + '</text>');
        elems.push('<rect x="' + bx.toFixed(1) + '" y="' + (y + 3) + '" width="' + bw.toFixed(1) + '" height="18" rx="4" fill="' + esc(PALETTE[t === 'funnel' ? i % PALETTE.length : 0]) + '" fill-opacity="0.88"><title>' + esc(item.label + ': ' + fmtNum(item.val) + unit + conv) + '</title></rect>');
        elems.push('<text x="' + (t === 'funnel' ? bx + bw + 6 : 136 + bw) + '" y="' + (y + 15) + '" font-size="11" fill="#0f172a" font-weight="600">' + esc(fmtNum(item.val) + unit + conv) + '</text>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + svgH + '">' + elems.join('') + '</svg>' };
    }

    if (t === 'pie') {
      var s0p = series[0];
      var items = rows.map(function(r, i) { return { label: String(r[xKey] || ('项' + (i + 1))), val: Math.max(0, toNum(r[s0p.dataKey]) || 0), color: PALETTE[i % PALETTE.length] }; });
      var sum = items.reduce(function(a, b) { return a + b.val; }, 0) || 1;
      var cx = 140, cy = H / 2, R = Math.min(92, H * 0.38), rIn = R * 0.56, angle = -Math.PI / 2;
      var arcs = [];
      items.forEach(function(it) {
        var slice = (it.val / sum) * Math.PI * 2;
        if (slice <= 0) return;
        if (slice >= Math.PI * 2 - 1e-4) {
          var midR = (R + rIn) / 2, strokeW = R - rIn;
          arcs.push('<circle cx="' + cx + '" cy="' + cy + '" r="' + midR.toFixed(1) + '" fill="none" stroke="' + esc(it.color) + '" stroke-width="' + strokeW.toFixed(1) + '"><title>' + esc(it.label + ': ' + fmtNum(it.val) + unit + ' (100%)') + '</title></circle>');
          return;
        }
        var a1 = angle, a2 = angle + slice;
        angle = a2;
        var large = slice > Math.PI ? 1 : 0;
        var x1 = cx + R * Math.cos(a1), y1 = cy + R * Math.sin(a1);
        var x2 = cx + R * Math.cos(a2), y2 = cy + R * Math.sin(a2);
        var x3 = cx + rIn * Math.cos(a2), y3 = cy + rIn * Math.sin(a2);
        var x4 = cx + rIn * Math.cos(a1), y4 = cy + rIn * Math.sin(a1);
        var d = 'M ' + x1.toFixed(1) + ' ' + y1.toFixed(1) + ' A ' + R + ' ' + R + ' 0 ' + large + ' 1 ' + x2.toFixed(1) + ' ' + y2.toFixed(1) +
          ' L ' + x3.toFixed(1) + ' ' + y3.toFixed(1) + ' A ' + rIn + ' ' + rIn + ' 0 ' + large + ' 0 ' + x4.toFixed(1) + ' ' + y4.toFixed(1) + ' Z';
        arcs.push('<path d="' + d + '" fill="' + esc(it.color) + '" stroke="#fff" stroke-width="2"><title>' + esc(it.label + ': ' + fmtNum(it.val) + unit + ' (' + fmtNum((it.val / sum) * 100, 1) + '%)') + '</title></path>');
      });
      var legRight = items.slice(0, 8).map(function(it, idx) {
        var ly = 28 + idx * 24;
        return '<rect x="275" y="' + ly + '" width="10" height="10" rx="2" fill="' + esc(it.color) + '"/><text x="292" y="' + (ly + 9) + '" font-size="11" fill="#334155">' + esc(truncText(it.label, 14) + ' · ' + fmtNum((it.val / sum) * 100, 1) + '%') + '</text>';
      }).join('');
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + arcs.join('') + '<text x="' + cx + '" y="' + (cy + 4) + '" text-anchor="middle" font-size="12" font-weight="700" fill="#0f172a">' + esc(fmtNum(sum) + unit) + '</text>' + legRight + '</svg>' };
    }

    if (t === 'radar') {
      var cxR = W / 2, cyR = H / 2, rad = Math.min(92, H * 0.37), nDim = Math.max(3, rows.length);
      var allVals = [];
      rows.forEach(function(r) { series.forEach(function(s) { var v = toNum(r[s.dataKey]); if (isFinite(v)) allVals.push(v); }); });
      var maxR = Math.max.apply(null, allVals.concat([1]));
      var rings = [];
      for (var rg = 1; rg <= 4; rg++) {
        var rr = rad * (rg / 4), pts = [];
        for (var k = 0; k < nDim; k++) {
          var ag = -Math.PI / 2 + (2 * Math.PI * k) / nDim;
          pts.push((cxR + rr * Math.cos(ag)).toFixed(1) + ',' + (cyR + rr * Math.sin(ag)).toFixed(1));
        }
        rings.push('<polygon points="' + pts.join(' ') + '" fill="none" stroke="#e2e8f0" stroke-width="1"/>');
      }
      for (var k2 = 0; k2 < nDim; k2++) {
        var ag2 = -Math.PI / 2 + (2 * Math.PI * k2) / nDim;
        var lx = cxR + (rad + 16) * Math.cos(ag2), ly = cyR + (rad + 14) * Math.sin(ag2);
        rings.push('<line x1="' + cxR + '" y1="' + cyR + '" x2="' + (cxR + rad * Math.cos(ag2)).toFixed(1) + '" y2="' + (cyR + rad * Math.sin(ag2)).toFixed(1) + '" stroke="#e2e8f0"/>');
        rings.push('<text x="' + lx.toFixed(1) + '" y="' + (ly + 3).toFixed(1) + '" text-anchor="middle" font-size="10" fill="#475569">' + esc(truncText(rows[k2] ? rows[k2][xKey] : '', 10)) + '</text>');
      }
      series.forEach(function(s, si) {
        var pts2 = [];
        for (var k3 = 0; k3 < nDim; k3++) {
          var v = rows[k3] ? Math.max(0, toNum(rows[k3][s.dataKey]) || 0) : 0;
          var ag3 = -Math.PI / 2 + (2 * Math.PI * k3) / nDim;
          var rLen = (v / maxR) * rad;
          pts2.push((cxR + rLen * Math.cos(ag3)).toFixed(1) + ',' + (cyR + rLen * Math.sin(ag3)).toFixed(1));
        }
        rings.push('<polygon points="' + pts2.join(' ') + '" fill="' + esc(s.color) + '" fill-opacity="0.18" stroke="' + esc(s.color) + '" stroke-width="2"/>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + rings.join('') + '</svg>', legend: legendHtml(series) };
    }

    if (t === 'scatter' || t === 'quadrant') {
      var sx = series[0];
      var ptsQ = rows.map(function(r, idx) {
        return {
          x: toNum(r[xKey]) || 0,
          y: toNum(r[sx.dataKey]) || 0,
          name: cfg.labelKey ? String(r[cfg.labelKey] || '') : ('#' + (idx + 1))
        };
      });
      var xs = ptsQ.map(function(p) { return p.x; }), ys = ptsQ.map(function(p) { return p.y; });
      var xr = niceRange(Math.min.apply(null, xs), Math.max.apply(null, xs));
      var yr = niceRange(Math.min.apply(null, ys), Math.max.apply(null, ys));
      var xMid = toNum(cfg.thresholds.xTarget); if (!isFinite(xMid)) xMid = xs.reduce(function(a, b) { return a + b; }, 0) / Math.max(1, xs.length);
      var yMid = toNum(cfg.thresholds.yTarget); if (!isFinite(yMid)) yMid = ys.reduce(function(a, b) { return a + b; }, 0) / Math.max(1, ys.length);
      var g = [];
      for (var gi = 0; gi <= 4; gi++) {
        var gy = pad.t + plotH - (gi / 4) * plotH;
        var yv = yr.min + (gi / 4) * (yr.max - yr.min);
        g.push('<line x1="' + pad.l + '" y1="' + gy.toFixed(1) + '" x2="' + (W - pad.r) + '" y2="' + gy.toFixed(1) + '" stroke="#e2e8f0" stroke-dasharray="3 3"/>');
        g.push('<text x="' + (pad.l - 6) + '" y="' + (gy + 3).toFixed(1) + '" text-anchor="end" font-size="10" fill="#64748b">' + esc(fmtNum(yv, 1)) + '</text>');
        var gx = pad.l + (gi / 4) * plotW;
        var xv = xr.min + (gi / 4) * (xr.max - xr.min);
        g.push('<text x="' + gx.toFixed(1) + '" y="' + (H - pad.b + 14) + '" text-anchor="middle" font-size="10" fill="#64748b">' + esc(fmtNum(xv, 1)) + '</text>');
      }
      if (t === 'quadrant') {
        var qx = pad.l + ((xMid - xr.min) / Math.max(1e-6, xr.max - xr.min)) * plotW;
        var qy = pad.t + plotH - ((yMid - yr.min) / Math.max(1e-6, yr.max - yr.min)) * plotH;
        g.push('<line x1="' + qx.toFixed(1) + '" y1="' + pad.t + '" x2="' + qx.toFixed(1) + '" y2="' + (H - pad.b) + '" stroke="#64748b" stroke-dasharray="4 4"/>');
        g.push('<line x1="' + pad.l + '" y1="' + qy.toFixed(1) + '" x2="' + (W - pad.r) + '" y2="' + qy.toFixed(1) + '" stroke="#64748b" stroke-dasharray="4 4"/>');
      }
      ptsQ.forEach(function(p) {
        var cxP = pad.l + ((p.x - xr.min) / Math.max(1e-6, xr.max - xr.min)) * plotW;
        var cyP = pad.t + plotH - ((p.y - yr.min) / Math.max(1e-6, yr.max - yr.min)) * plotH;
        var col = t === 'quadrant' ? (p.x >= xMid && p.y >= yMid ? '#10B981' : p.x < xMid && p.y >= yMid ? '#2563EB' : p.x < xMid && p.y < yMid ? '#94A3B8' : '#F59E0B') : sx.color;
        g.push('<circle cx="' + cxP.toFixed(1) + '" cy="' + cyP.toFixed(1) + '" r="5" fill="' + col + '" fill-opacity="0.85" stroke="#fff" stroke-width="1"><title>' + esc(p.name + ' (' + fmtNum(p.x) + ', ' + fmtNum(p.y) + ')') + '</title></circle>');
      });
      return {
        svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + g.join('') + '</svg>',
        info: t === 'quadrant' ? '<span>基准线 X=' + fmtNum(xMid) + ' · Y=' + fmtNum(yMid) + '</span><span>共 ' + ptsQ.length + ' 项</span>' : ''
      };
    }

    // Standard bar / stacked_bar / combo / line / area
    var xLabels = rows.map(function(r, idx) { return String(r[xKey] || ('#' + (idx + 1))); });
    var vals = [];
    rows.forEach(function(r) {
      if (t === 'stacked_bar') {
        var stSum = 0;
        series.forEach(function(s) { stSum += Math.max(0, toNum(r[s.dataKey]) || 0); });
        vals.push(stSum);
      } else {
        series.forEach(function(s) { var v = toNum(r[s.dataKey]); if (isFinite(v)) vals.push(v); });
      }
    });
    var yr2 = niceRange(Math.min.apply(null, vals.concat([0])), Math.max.apply(null, vals.concat([1])));
    var parts = [svgGridAxes(W, H, pad, xLabels, yr2.min, yr2.max, unit)];
    var slotW = plotW / Math.max(1, rows.length);

    if (t === 'bar' || t === 'stacked_bar' || t === 'combo') {
      var barSeries = t === 'combo' ? [series[0]] : series;
      rows.forEach(function(r, ri) {
        var stackY = pad.t + plotH;
        barSeries.forEach(function(s, si) {
          var v = toNum(r[s.dataKey]) || 0;
          var ratio = (v - yr2.min) / Math.max(1e-6, yr2.max - yr2.min);
          var bh = Math.max(0, ratio * plotH);
          if (t === 'stacked_bar') {
            var bwS = Math.min(34, slotW * 0.62);
            var bxS = pad.l + ri * slotW + (slotW - bwS) / 2;
            stackY -= bh;
            parts.push('<rect x="' + bxS.toFixed(1) + '" y="' + stackY.toFixed(1) + '" width="' + bwS.toFixed(1) + '" height="' + bh.toFixed(1) + '" fill="' + esc(s.color) + '"><title>' + esc(xLabels[ri] + ' · ' + s.name + ': ' + fmtNum(v) + unit) + '</title></rect>');
          } else {
            var bw = Math.min(28, (slotW * 0.68) / Math.max(1, barSeries.length));
            var bx = pad.l + ri * slotW + (slotW - bw * barSeries.length) / 2 + si * bw;
            var by = pad.t + plotH - bh;
            parts.push('<rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="3" fill="' + esc(s.color) + '"><title>' + esc(xLabels[ri] + ' · ' + s.name + ': ' + fmtNum(v) + unit) + '</title></rect>');
          }
        });
      });
    }

    if (t === 'line' || t === 'area' || (t === 'combo' && series.length > 1)) {
      var lineList = t === 'combo' ? series.slice(1) : series;
      lineList.forEach(function(s) {
        var r2 = yr2;
        if (t === 'combo') {
          var lVals = rows.map(function(r) { return toNum(r[s.dataKey]) || 0; });
          r2 = niceRange(Math.min.apply(null, lVals), Math.max.apply(null, lVals));
        }
        var poly = [];
        rows.forEach(function(r, ri) {
          var v = toNum(r[s.dataKey]) || 0;
          var cxL = pad.l + (ri + 0.5) * slotW;
          var cyL = pad.t + plotH - ((v - r2.min) / Math.max(1e-6, r2.max - r2.min)) * plotH;
          poly.push(cxL.toFixed(1) + ',' + cyL.toFixed(1));
        });
        if (t === 'area' && poly.length > 1) {
          var firstX = (pad.l + 0.5 * slotW).toFixed(1), lastX = (pad.l + (rows.length - 0.5) * slotW).toFixed(1);
          var baseY = (pad.t + plotH).toFixed(1);
          parts.push('<polygon points="' + firstX + ',' + baseY + ' ' + poly.join(' ') + ' ' + lastX + ',' + baseY + '" fill="' + esc(s.color) + '" fill-opacity="0.14"/>');
        }
        if (poly.length > 0) parts.push('<polyline fill="none" stroke="' + esc(s.color) + '" stroke-width="2" points="' + poly.join(' ') + '"/>');
        poly.forEach(function(pt, ri) {
          var xy = pt.split(',');
          parts.push('<circle cx="' + xy[0] + '" cy="' + xy[1] + '" r="3.5" fill="' + esc(s.color) + '" stroke="#fff" stroke-width="1"><title>' + esc(xLabels[ri] + ' · ' + s.name + ': ' + fmtNum(toNum(rows[ri][s.dataKey]))) + '</title></circle>');
        });
      });
    }
    return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + parts.join('') + '</svg>', legend: legendHtml(series) };
  }

  function renderManufacturingChart(cfg) {
    var t = cfg.chartType, rows = cfg.data, xKey = cfg.xKey, series = cfg.series, th = cfg.thresholds || {}, unit = th.unit || '';
    var W = 640, H = cfg.height, pad = { t: 18, r: 44, b: 34, l: 50 };
    var plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
    var s0 = series[0];

    if (t === 'pareto') {
      var items = rows.map(function(r, i) { return { label: String(r[xKey] || ('#' + (i + 1))), val: Math.max(0, toNum(r[s0.dataKey]) || 0) }; });
      items.sort(function(a, b) { return b.val - a.val; });
      var total = items.reduce(function(a, b) { return a + b.val; }, 0) || 1;
      var run = 0;
      items.forEach(function(it) { run += it.val; it.cum = (run / total) * 100; });
      var maxV = Math.max.apply(null, items.map(function(x) { return x.val; }).concat([1]));
      var parts = [svgGridAxes(W, H, pad, items.map(function(x) { return x.label; }), 0, maxV * 1.1, unit)];
      var y80 = pad.t + plotH * 0.2;
      parts.push('<line x1="' + pad.l + '" y1="' + y80.toFixed(1) + '" x2="' + (W - pad.r) + '" y2="' + y80.toFixed(1) + '" stroke="#dc2626" stroke-dasharray="4 3"/>');
      parts.push('<text x="' + (W - pad.r + 4) + '" y="' + (y80 + 3).toFixed(1) + '" font-size="10" fill="#dc2626">80%</text>');
      var slot = plotW / Math.max(1, items.length), linePts = [];
      items.forEach(function(it, i) {
        var bw = Math.min(34, slot * 0.62), bx = pad.l + i * slot + (slot - bw) / 2;
        var bh = (it.val / (maxV * 1.1)) * plotH, by = pad.t + plotH - bh;
        parts.push('<rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="3" fill="' + (it.cum <= 80.5 ? '#2563EB' : '#94A3B8') + '"><title>' + esc(it.label + ': ' + fmtNum(it.val) + unit + ' (累计 ' + fmtNum(it.cum, 1) + '%)') + '</title></rect>');
        linePts.push((pad.l + (i + 0.5) * slot).toFixed(1) + ',' + (pad.t + plotH - (it.cum / 100) * plotH).toFixed(1));
      });
      parts.push('<polyline fill="none" stroke="#F59E0B" stroke-width="2" points="' + linePts.join(' ') + '"/>');
      var top80 = items.filter(function(x) { return x.cum <= 80.5; }).length || 1;
      return {
        svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + parts.join('') + '</svg>',
        info: '<span>总计 ' + fmtNum(total) + unit + '</span><span>前 ' + top80 + ' 项累计占 80% 主因</span>'
      };
    }

    if (t === 'waterfall') {
      var acc = 0, wRows = [];
      rows.forEach(function(r, idx) {
        var v = toNum(r[s0.dataKey]) || 0, lbl = String(r[xKey] || ('#' + (idx + 1)));
        var isLast = idx === rows.length - 1 && v > 0 && Math.abs(v - acc) <= Math.max(1, Math.abs(acc) * 0.05);
        if (idx === 0) { acc = v; wRows.push({ label: lbl, base: 0, val: v, kind: 'start' }); }
        else if (isLast) { wRows.push({ label: lbl, base: 0, val: v, kind: 'total' }); }
        else { var prev = acc; acc += v; wRows.push({ label: lbl, base: Math.min(prev, acc), val: Math.abs(v), delta: v, kind: v >= 0 ? 'pos' : 'neg' }); }
      });
      var minW = Math.min.apply(null, wRows.map(function(x) { return x.base; }).concat([0]));
      var maxW = Math.max.apply(null, wRows.map(function(x) { return x.base + x.val; }).concat([1]));
      var yrW = { min: minW < 0 ? minW * 1.1 : 0, max: maxW * 1.1 };
      var spanW = Math.max(1e-6, yrW.max - yrW.min);
      var partsW = [svgGridAxes(W, H, pad, wRows.map(function(x) { return x.label; }), yrW.min, yrW.max, unit)];
      var slotW = plotW / Math.max(1, wRows.length);
      wRows.forEach(function(w, i) {
        var bw = Math.min(36, slotW * 0.62), bx = pad.l + i * slotW + (slotW - bw) / 2;
        var yTop = pad.t + plotH - (((w.base + w.val) - yrW.min) / spanW) * plotH;
        var bh = Math.max(2, (w.val / spanW) * plotH);
        var fill = w.kind === 'start' ? '#2563EB' : w.kind === 'total' ? '#0f172a' : w.kind === 'pos' ? '#10B981' : '#EF4444';
        partsW.push('<rect x="' + bx.toFixed(1) + '" y="' + yTop.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="3" fill="' + fill + '"><title>' + esc(w.label + ': ' + fmtNum(w.delta !== undefined ? w.delta : w.val) + unit) + '</title></rect>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + partsW.join('') + '</svg>', info: '<span>净结果 ' + fmtNum(acc) + unit + '</span>' };
    }

    if (t === 'spc_control') {
      var vals = rows.map(function(r) { return toNum(r[s0.dataKey]) || 0; });
      var mean = toNum(th.target); if (!isFinite(mean)) mean = vals.reduce(function(a, b) { return a + b; }, 0) / Math.max(1, vals.length);
      var variance = vals.reduce(function(a, v) { return a + Math.pow(v - mean, 2); }, 0) / Math.max(1, vals.length);
      var sigma = Math.sqrt(variance) || 1;
      var ucl = isFinite(toNum(th.ucl)) ? toNum(th.ucl) : mean + 3 * sigma;
      var lcl = isFinite(toNum(th.lcl)) ? toNum(th.lcl) : mean - 3 * sigma;
      var yMin = Math.min.apply(null, vals.concat([lcl])) - sigma * 0.4, yMax = Math.max.apply(null, vals.concat([ucl])) + sigma * 0.4;
      var partsS = [svgGridAxes(W, H, pad, rows.map(function(r, i) { return String(r[xKey] || (i + 1)); }), yMin, yMax, unit)];
      var mapY = function(v) { return pad.t + plotH - ((v - yMin) / Math.max(1e-6, yMax - yMin)) * plotH; };
      [[ucl, '#dc2626', 'UCL ' + fmtNum(ucl)], [mean, '#2563EB', 'CL ' + fmtNum(mean)], [lcl, '#dc2626', 'LCL ' + fmtNum(lcl)]].forEach(function(ref) {
        var ry = mapY(ref[0]);
        partsS.push('<line x1="' + pad.l + '" y1="' + ry.toFixed(1) + '" x2="' + (W - pad.r) + '" y2="' + ry.toFixed(1) + '" stroke="' + ref[1] + '" stroke-dasharray="4 3"/>');
        partsS.push('<text x="' + (W - pad.r + 3) + '" y="' + (ry + 3).toFixed(1) + '" font-size="9" fill="' + ref[1] + '">' + esc(ref[2]) + '</text>');
      });
      var ptsS = [], outCnt = 0, slotS = plotW / Math.max(1, vals.length);
      vals.forEach(function(v, i) { ptsS.push((pad.l + (i + 0.5) * slotS).toFixed(1) + ',' + mapY(v).toFixed(1)); if (v > ucl || v < lcl) outCnt++; });
      partsS.push('<polyline fill="none" stroke="#334155" stroke-width="1.8" points="' + ptsS.join(' ') + '"/>');
      vals.forEach(function(v, i) {
        var xy = ptsS[i].split(','), bad = v > ucl || v < lcl;
        partsS.push('<circle cx="' + xy[0] + '" cy="' + xy[1] + '" r="' + (bad ? 4.5 : 3) + '" fill="' + (bad ? '#dc2626' : '#2563EB') + '"><title>' + esc((rows[i][xKey] || i + 1) + ': ' + fmtNum(v) + unit) + '</title></circle>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + partsS.join('') + '</svg>', info: '<span>CL=' + fmtNum(mean) + '</span><span>超限点数 ' + outCnt + '</span>' };
    }

    if (t === 'heatmap') {
      var colKeys = cfg.labelKey ? Array.from(new Set(rows.map(function(r) { return String(r[xKey] || ''); }))) : series.map(function(s) { return s.name; });
      var rowLabels = cfg.labelKey ? Array.from(new Set(rows.map(function(r) { return String(r[cfg.labelKey] || ''); }))) : rows.map(function(r) { return String(r[xKey] || ''); });
      var cellMap = {}, allH = [];
      if (cfg.labelKey) {
        rows.forEach(function(r) {
          var v = toNum(r[s0.dataKey]) || 0;
          cellMap[String(r[cfg.labelKey] || '') + '||' + String(r[xKey] || '')] = v;
          allH.push(v);
        });
      } else {
        rows.forEach(function(r) {
          series.forEach(function(s) {
            var v = toNum(r[s.dataKey]) || 0;
            cellMap[String(r[xKey] || '') + '||' + s.name] = v;
            allH.push(v);
          });
        });
      }
      var minH = Math.min.apply(null, allH.concat([0])), maxH = Math.max.apply(null, allH.concat([1]));
      var tbl = '<div class="apw-tbl-wrap"><table class="apw-tbl"><thead><tr><th></th>' + colKeys.map(function(c) { return '<th>' + esc(c) + '</th>'; }).join('') + '</tr></thead><tbody>';
      rowLabels.forEach(function(rl) {
        tbl += '<tr><th>' + esc(rl) + '</th>';
        colKeys.forEach(function(ck) {
          var v = cellMap[rl + '||' + ck];
          var ratio = isFinite(v) ? (v - minH) / Math.max(1e-6, maxH - minH) : 0;
          var alpha = (0.1 + ratio * 0.72).toFixed(2);
          tbl += '<td style="background:rgba(37,99,235,' + alpha + ');color:' + (ratio > 0.55 ? '#fff' : '#0f172a') + ';text-align:center;font-weight:600">' + (isFinite(v) ? esc(fmtNum(v) + unit) : '-') + '</td>';
        });
        tbl += '</tr>';
      });
      return { html: tbl + '</tbody></table></div>' };
    }

    if (t === 'gauge') {
      if (rows.length === 1) {
        var valG = toNum(rows[0][s0.dataKey]) || 0, minG = isFinite(toNum(th.min)) ? toNum(th.min) : 0, maxG = isFinite(toNum(th.max)) ? toNum(th.max) : Math.max(100, valG * 1.2);
        var pct = Math.max(0, Math.min(1, (valG - minG) / Math.max(1e-6, maxG - minG)));
        var endA = Math.PI + pct * Math.PI, rG = 78, cxG = 160, cyG = 115;
        var ex = cxG + rG * Math.cos(endA), ey = cyG + rG * Math.sin(endA);
        var tgt = toNum(th.target), colorG = isFinite(tgt) ? (valG >= tgt ? '#10B981' : valG >= tgt * 0.85 ? '#F59E0B' : '#EF4444') : '#2563EB';
        var svgG = '<svg class="apw-svg" viewBox="0 0 320 140">' +
          '<path d="M ' + (cxG - rG) + ' ' + cyG + ' A ' + rG + ' ' + rG + ' 0 0 1 ' + (cxG + rG) + ' ' + cyG + '" fill="none" stroke="#e2e8f0" stroke-width="14" stroke-linecap="round"/>' +
          '<path d="M ' + (cxG - rG) + ' ' + cyG + ' A ' + rG + ' ' + rG + ' 0 0 1 ' + ex.toFixed(1) + ' ' + ey.toFixed(1) + '" fill="none" stroke="' + colorG + '" stroke-width="14" stroke-linecap="round"/>' +
          '<text x="' + cxG + '" y="' + (cyG - 14) + '" text-anchor="middle" font-size="22" font-weight="700" fill="#0f172a">' + esc(fmtNum(valG) + unit) + '</text>' +
          '<text x="' + cxG + '" y="' + (cyG + 8) + '" text-anchor="middle" font-size="11" fill="#64748b">' + esc(rows[0][xKey] || s0.name) + (isFinite(tgt) ? ' · 目标 ' + fmtNum(tgt) + unit : '') + '</text></svg>';
        return { svg: svgG };
      }
      var maxB = Math.max.apply(null, rows.map(function(r) { return toNum(r[s0.dataKey]) || 0; }).concat([toNum(th.target) || 0, 1]));
      var tgtB = toNum(th.target);
      var rowsHtml = rows.map(function(r) {
        var v = toNum(r[s0.dataKey]) || 0, wPct = Math.min(100, Math.round((v / maxB) * 100));
        var col = isFinite(tgtB) ? (v >= tgtB ? '#10B981' : v >= tgtB * 0.85 ? '#F59E0B' : '#EF4444') : '#2563EB';
        return '<div style="margin-bottom:8px"><div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:3px"><span>' + esc(r[xKey]) + '</span><strong>' + esc(fmtNum(v) + unit) + '</strong></div><div style="height:10px;background:#f1f5f9;border-radius:5px;position:relative;overflow:hidden"><div style="height:100%;width:' + wPct + '%;background:' + col + ';border-radius:5px"></div></div></div>';
      }).join('');
      return { html: rowsHtml };
    }

    if (t === 'yamazumi') {
      var stTotals = rows.map(function(r) {
        var sum = 0; series.forEach(function(s) { sum += Math.max(0, toNum(r[s.dataKey]) || 0); });
        return { label: String(r[xKey] || ''), total: sum };
      });
      var takt = toNum(th.target), bottleneck = Math.max.apply(null, stTotals.map(function(s) { return s.total; }).concat([1]));
      var sumTot = stTotals.reduce(function(a, b) { return a + b.total; }, 0);
      var lob = (sumTot / (Math.max(1, stTotals.length) * Math.max(bottleneck, isFinite(takt) ? takt : bottleneck))) * 100;
      var yMaxY = Math.max(bottleneck, isFinite(takt) ? takt : 0) * 1.15;
      var partsY = [svgGridAxes(W, H, pad, stTotals.map(function(x) { return x.label; }), 0, yMaxY, unit)];
      var slotY = plotW / Math.max(1, rows.length);
      rows.forEach(function(r, ri) {
        var sy = pad.t + plotH, bw = Math.min(36, slotY * 0.62), bx = pad.l + ri * slotY + (slotY - bw) / 2;
        series.forEach(function(s) {
          var v = Math.max(0, toNum(r[s.dataKey]) || 0), bh = (v / yMaxY) * plotH;
          sy -= bh;
          partsY.push('<rect x="' + bx.toFixed(1) + '" y="' + sy.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" fill="' + esc(s.color) + '"><title>' + esc(stTotals[ri].label + ' · ' + s.name + ': ' + fmtNum(v) + unit) + '</title></rect>');
        });
      });
      if (isFinite(takt)) {
        var ty = pad.t + plotH - (takt / yMaxY) * plotH;
        partsY.push('<line x1="' + pad.l + '" y1="' + ty.toFixed(1) + '" x2="' + (W - pad.r) + '" y2="' + ty.toFixed(1) + '" stroke="#dc2626" stroke-dasharray="5 3" stroke-width="1.5"/>');
        partsY.push('<text x="' + (W - pad.r + 3) + '" y="' + (ty + 3).toFixed(1) + '" font-size="10" fill="#dc2626">Takt ' + fmtNum(takt) + '</text>');
      }
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + partsY.join('') + '</svg>', legend: legendHtml(series), info: '<span>线平衡率 LOB ' + fmtNum(lob, 1) + '%</span><span>瓶颈节拍 ' + fmtNum(bottleneck) + unit + '</span>' };
    }

    if (t === 'histogram') {
      var binLabelRe = /^\s*[\[(]?\s*-?\d+(?:\.\d+)?\s*[-~～,]\s*-?\d+(?:\.\d+)?\s*[\])]?\s*$|以下|以上|[<>≤≥]/;
      var allRangeLike = rows.length > 0 && rows.every(function(r) { return binLabelRe.test(String(r[xKey] || '')); });
      var countKeyLike = /(count|freq|频次|频数|数量|件数|人数|笔数)/i.test(s0.dataKey + ' ' + s0.name);
      var isPreBinned = allRangeLike || (rows.length <= 15 && countKeyLike);
      var bins = [], infoH = '';
      if (isPreBinned) {
        bins = rows.map(function(r) { return { lbl: String(r[xKey] || '-'), count: Math.max(0, toNum(r[s0.dataKey]) || 0) }; });
        var totalPre = bins.reduce(function(a, b) { return a + b.count; }, 0);
        infoH = '<span>已分箱直方图 · 样本总数 N=' + fmtNum(totalPre, 0) + '</span>';
      } else {
        var rawNums = rows.map(function(r) { return toNum(r[s0.dataKey]); }).filter(isFinite);
        var nH = rawNums.length;
        if (!nH) return { html: '<div class="apw-empty">暂无直方图样本</div>' };
        var meanH = rawNums.reduce(function(a, b) { return a + b; }, 0) / nH;
        var sdH = nH >= 2 ? Math.sqrt(rawNums.reduce(function(a, v) { return a + Math.pow(v - meanH, 2); }, 0) / (nH - 1)) : 0;
        var minH = Math.min.apply(null, rawNums), maxH = Math.max.apply(null, rawNums);
        var binCount = maxH === minH ? 1 : Math.min(12, Math.max(5, Math.ceil(Math.log2(nH) + 1)));
        var spanH = Math.max(1e-6, maxH - minH), stepH = spanH / binCount;
        for (var bi = 0; bi < binCount; bi++) bins.push({ lbl: maxH === minH ? fmtNum(minH, 2) : (fmtNum(minH + bi * stepH, 1) + '~' + fmtNum(minH + (bi + 1) * stepH, 1)), count: 0 });
        rawNums.forEach(function(v) { var idx = maxH === minH ? 0 : Math.min(binCount - 1, Math.floor((v - minH) / stepH)); bins[idx].count++; });
        var lsl = toNum(th.lcl), usl = toNum(th.ucl), cpkTxt = '';
        if (sdH > 0) {
          var cpk;
          if (isFinite(lsl) && isFinite(usl) && usl > lsl) cpk = Math.min((usl - meanH) / (3 * sdH), (meanH - lsl) / (3 * sdH));
          else if (isFinite(usl)) cpk = (usl - meanH) / (3 * sdH);
          else if (isFinite(lsl)) cpk = (meanH - lsl) / (3 * sdH);
          if (cpk !== undefined && isFinite(cpk)) cpkTxt = '<span>Cpk ' + fmtNum(cpk, 2) + '</span>';
        }
        infoH = '<span>样本 N=' + nH + ' · 均值 ' + fmtNum(meanH, 2) + ' · SD ' + fmtNum(sdH, 2) + '</span>' + cpkTxt;
      }
      var maxC = Math.max.apply(null, bins.map(function(b) { return b.count; }).concat([1]));
      var partsH = [svgGridAxes(W, H, pad, bins.map(function(b) { return b.lbl; }), 0, maxC * 1.15, '')];
      var slotH = plotW / Math.max(1, bins.length);
      bins.forEach(function(b, i) {
        var bw = Math.min(48, slotH * 0.86), bx = pad.l + i * slotH + (slotH - bw) / 2, bh = (b.count / (maxC * 1.15)) * plotH;
        partsH.push('<rect x="' + bx.toFixed(1) + '" y="' + (pad.t + plotH - bh).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="2" fill="#2563EB" fill-opacity="0.85"><title>' + esc(b.lbl + ': ' + b.count) + '</title></rect>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + partsH.join('') + '</svg>', info: infoH };
    }

    if (t === 'dumbbell') {
      var sAfter = series[1], tgtD = toNum(th.target);
      var dRows = rows.map(function(r) {
        var a = toNum(r[s0.dataKey]) || 0, b = sAfter ? (toNum(r[sAfter.dataKey]) || 0) : (isFinite(tgtD) ? tgtD : a);
        return { label: String(r[xKey] || ''), a: a, b: b };
      });
      var allD = []; dRows.forEach(function(d) { allD.push(d.a, d.b); });
      var rD = niceRange(Math.min.apply(null, allD), Math.max.apply(null, allD));
      var svgHD = Math.max(120, dRows.length * 30 + 24), elemsD = [];
      dRows.forEach(function(d, i) {
        var y = 18 + i * 30;
        var x1 = 130 + ((d.a - rD.min) / Math.max(1e-6, rD.max - rD.min)) * (W - 220);
        var x2 = 130 + ((d.b - rD.min) / Math.max(1e-6, rD.max - rD.min)) * (W - 220);
        elemsD.push('<text x="122" y="' + (y + 4) + '" text-anchor="end" font-size="11" fill="#334155">' + esc(truncText(d.label, 14)) + '</text>');
        elemsD.push('<line x1="' + x1.toFixed(1) + '" y1="' + y + '" x2="' + x2.toFixed(1) + '" y2="' + y + '" stroke="#94a3b8" stroke-width="2.5"/>');
        elemsD.push('<circle cx="' + x1.toFixed(1) + '" cy="' + y + '" r="5" fill="#94A3B8"><title>前: ' + fmtNum(d.a) + unit + '</title></circle>');
        elemsD.push('<circle cx="' + x2.toFixed(1) + '" cy="' + y + '" r="5.5" fill="#2563EB"><title>后: ' + fmtNum(d.b) + unit + '</title></circle>');
        elemsD.push('<text x="' + (Math.max(x1, x2) + 9).toFixed(1) + '" y="' + (y + 4) + '" font-size="10.5" fill="#475569">' + esc(fmtNum(d.b - d.a) + unit) + '</text>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + svgHD + '">' + elemsD.join('') + '</svg>' };
    }

    if (t === 'boxplot') {
      var rKeys = rows.length ? Object.keys(rows[0]) : [];
      var findCol = function(re) {
        var k1 = rKeys.find(function(k) { return re.test(k); });
        if (k1) return k1;
        var sMatch = series.find(function(s) { return re.test(s.dataKey) || re.test(s.name); });
        return sMatch ? sMatch.dataKey : undefined;
      };
      var minCol = findCol(/^(min|最小|p0)$/i), q1Col = findCol(/^(q1|p25|下四分位)$/i), medCol = findCol(/^(median|med|p50|中位)$/i), q3Col = findCol(/^(q3|p75|上四分位)$/i), maxCol = findCol(/^(max|最大|p100)$/i);
      var stats = [], order = [];
      if (minCol && q1Col && medCol && q3Col && maxCol) {
        stats = rows.map(function(r, idx) {
          var nm = String(r[xKey] || ('#' + (idx + 1)));
          order.push(nm);
          var mn = toNum(r[minCol]); if (!isFinite(mn)) mn = 0;
          var q1 = toNum(r[q1Col]); if (!isFinite(q1)) q1 = mn;
          var md = toNum(r[medCol]); if (!isFinite(md)) md = q1;
          var q3 = toNum(r[q3Col]); if (!isFinite(q3)) q3 = md;
          var mx = toNum(r[maxCol]); if (!isFinite(mx)) mx = q3;
          return { name: nm, min: mn, q1: q1, med: md, q3: q3, max: mx };
        });
      } else {
        var groups = {};
        rows.forEach(function(r) {
          var gName = String(r[xKey] || '默认');
          if (!groups[gName]) { groups[gName] = []; order.push(gName); }
          var v = toNum(r[s0.dataKey]); if (isFinite(v)) groups[gName].push(v);
        });
        stats = order.map(function(name) {
          var arr = groups[name].slice().sort(function(a, b) { return a - b; });
          return { name: name, min: arr[0] || 0, q1: quantile(arr, 0.25), med: quantile(arr, 0.5), q3: quantile(arr, 0.75), max: arr[arr.length - 1] || 0 };
        });
      }
      if (!stats.length) return { html: '<div class="apw-empty">暂无箱线图数据</div>' };
      var yMinB = Math.min.apply(null, stats.map(function(s) { return s.min; }));
      var yMaxB = Math.max.apply(null, stats.map(function(s) { return s.max; }));
      var yrB = niceRange(yMinB, yMaxB);
      var partsB = [svgGridAxes(W, H, pad, order, yrB.min, yrB.max, unit)];
      var slotB = plotW / Math.max(1, stats.length);
      var mapYB = function(v) { return pad.t + plotH - ((v - yrB.min) / Math.max(1e-6, yrB.max - yrB.min)) * plotH; };
      stats.forEach(function(st, i) {
        var cx = pad.l + (i + 0.5) * slotB, bw = Math.min(28, slotB * 0.5);
        partsB.push('<line x1="' + cx.toFixed(1) + '" y1="' + mapYB(st.max).toFixed(1) + '" x2="' + cx.toFixed(1) + '" y2="' + mapYB(st.min).toFixed(1) + '" stroke="#64748b" stroke-width="1.5"/>');
        partsB.push('<rect x="' + (cx - bw / 2).toFixed(1) + '" y="' + mapYB(st.q3).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + Math.max(2, mapYB(st.q1) - mapYB(st.q3)).toFixed(1) + '" fill="#dbeafe" stroke="#2563EB" stroke-width="1.5"><title>' + esc(st.name + ' 中位=' + fmtNum(st.med) + ' IQR=[' + fmtNum(st.q1) + ',' + fmtNum(st.q3) + ']') + '</title></rect>');
        partsB.push('<line x1="' + (cx - bw / 2).toFixed(1) + '" y1="' + mapYB(st.med).toFixed(1) + '" x2="' + (cx + bw / 2).toFixed(1) + '" y2="' + mapYB(st.med).toFixed(1) + '" stroke="#1e3a8a" stroke-width="2"/>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + partsB.join('') + '</svg>' };
    }

    if (t === 'gantt') {
      var sEnd = series[1], parsedBars = [];
      var durRe = /duration|dur|span|len|耗时|时长|工期|分钟|小时/i;
      var hrRe = /hour|hr|小时/i;
      rows.forEach(function(r, idx) {
        var p1 = parseGanttMs(r[s0.dataKey]), p2 = sEnd ? parseGanttMs(r[sEnd.dataKey]) : null;
        if (!p1) return;
        var startV = p1.val, modeG = p1.mode;
        var defaultSpan = modeG === 'datetime' ? 3600000 : 30;
        var endV = p2 ? p2.val : startV + defaultSpan;
        if (sEnd && p2 && durRe.test(sEnd.dataKey + ' ' + sEnd.name)) {
          var scaleD = modeG === 'datetime' ? (hrRe.test(sEnd.dataKey + ' ' + sEnd.name) ? 3600000 : 60000) : (modeG === 'time' && hrRe.test(sEnd.dataKey + ' ' + sEnd.name) ? 60 : 1);
          endV = startV + Math.max(0, p2.val * scaleD);
        } else if (p2 && modeG !== 'number' && p2.mode === 'number') {
          var scaleD2 = modeG === 'datetime' ? (hrRe.test(sEnd.dataKey + ' ' + sEnd.name) ? 3600000 : 60000) : 1;
          endV = startV + Math.max(0, p2.val * scaleD2);
        }
        if (endV < startV) endV = startV;
        var stText = cfg.labelKey ? String(r[cfg.labelKey] || '') : '';
        var col = /停机|故障|异常|超时|延误/.test(stText) ? '#EF4444' : /换型|调试|预警|等待/.test(stText) ? '#F59E0B' : /运行|正常|完成/.test(stText) ? '#10B981' : '#2563EB';
        parsedBars.push({ label: String(r[xKey] || ('#' + (idx + 1))), start: startV, end: endV, mode: modeG, status: stText, color: col });
      });
      if (!parsedBars.length) return { html: '<div class="apw-empty">暂无甘特时间数据</div>' };
      var minG = Math.min.apply(null, parsedBars.map(function(b) { return b.start; })), maxG = Math.max.apply(null, parsedBars.map(function(b) { return b.end; }));
      var spanG = Math.max(1, maxG - minG), svgHG = Math.max(120, parsedBars.length * 28 + 30), partsG = [];
      for (var tk = 0; tk <= 4; tk++) {
        var gx = 135 + (tk / 4) * (W - 155);
        partsG.push('<line x1="' + gx.toFixed(1) + '" y1="10" x2="' + gx.toFixed(1) + '" y2="' + (svgHG - 20) + '" stroke="#e2e8f0" stroke-dasharray="3 3"/>');
        partsG.push('<text x="' + gx.toFixed(1) + '" y="' + (svgHG - 6) + '" text-anchor="middle" font-size="10" fill="#64748b">' + esc(fmtGanttTick(minG + (tk / 4) * spanG, parsedBars[0].mode)) + '</text>');
      }
      parsedBars.forEach(function(b, i) {
        var y = 12 + i * 28, bx = 135 + ((b.start - minG) / spanG) * (W - 155), bw = Math.max(4, ((b.end - b.start) / spanG) * (W - 155));
        partsG.push('<text x="128" y="' + (y + 13) + '" text-anchor="end" font-size="11" fill="#334155">' + esc(truncText(b.label, 14)) + '</text>');
        partsG.push('<rect x="' + bx.toFixed(1) + '" y="' + y + '" width="' + bw.toFixed(1) + '" height="18" rx="4" fill="' + b.color + '"><title>' + esc(b.label + (b.status ? ' [' + b.status + ']' : '') + ': ' + fmtGanttTick(b.start, b.mode) + ' ~ ' + fmtGanttTick(b.end, b.mode)) + '</title></rect>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + svgHG + '">' + partsG.join('') + '</svg>' };
    }

    if (t === 'treemap') {
      var tItems = rows.map(function(r, i) { return { name: String(r[xKey] || ''), group: cfg.labelKey ? String(r[cfg.labelKey] || '') : '', val: Math.max(0, toNum(r[s0.dataKey]) || 0), color: PALETTE[i % PALETTE.length] }; }).filter(function(x) { return x.val > 0; });
      if (!tItems.length) return { html: '<div class="apw-empty">暂无正数面积数据</div>' };
      tItems.sort(function(a, b) { return b.val - a.val; });
      var sumT = tItems.reduce(function(a, b) { return a + b.val; }, 0) || 1;
      var xCur = 4, yCur = 4, wRem = W - 8, hRem = H - 8, tiles = [];
      tItems.forEach(function(it, idx) {
        var remSum = tItems.slice(idx).reduce(function(a, b) { return a + b.val; }, 0);
        var frac = remSum > 0 ? Math.min(1, it.val / remSum) : 0;
        var rw, rh, rx = xCur, ry = yCur;
        if (wRem >= hRem) { rw = wRem * frac; rh = hRem; xCur += rw; wRem = Math.max(0, wRem - rw); }
        else { rw = wRem; rh = hRem * frac; yCur += rh; hRem = Math.max(0, hRem - rh); }
        tiles.push('<rect x="' + rx.toFixed(1) + '" y="' + ry.toFixed(1) + '" width="' + Math.max(1, rw - 2).toFixed(1) + '" height="' + Math.max(1, rh - 2).toFixed(1) + '" rx="4" fill="' + it.color + '" fill-opacity="0.88"><title>' + esc((it.group ? it.group + ' / ' : '') + it.name + ': ' + fmtNum(it.val) + unit + ' (' + fmtNum((it.val / sumT) * 100, 1) + '%)') + '</title></rect>');
        if (rw > 48 && rh > 26) tiles.push('<text x="' + (rx + 6).toFixed(1) + '" y="' + (ry + 16).toFixed(1) + '" font-size="11" font-weight="600" fill="#fff">' + esc(truncText(it.name, Math.floor(rw / 8))) + '</text>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + tiles.join('') + '</svg>', info: '<span>总计 ' + fmtNum(sumT) + unit + '</span>' };
    }

    if (t === 'tornado') {
      var sHi = series[1], baseT = toNum(th.target);
      var tRows = rows.map(function(r) {
        var lo = toNum(r[s0.dataKey]) || 0, hi = sHi ? (toNum(r[sHi.dataKey]) || 0) : lo;
        return { label: String(r[xKey] || ''), lo: sHi ? lo : Math.min(0, lo), hi: sHi ? hi : Math.max(0, lo) };
      });
      if (!isFinite(baseT)) baseT = sHi ? tRows.reduce(function(a, b) { return a + (b.lo + b.hi) / 2; }, 0) / Math.max(1, tRows.length) : 0;
      tRows.forEach(function(r) { r.swing = Math.abs(r.hi - baseT) + Math.abs(baseT - r.lo); });
      tRows.sort(function(a, b) { return b.swing - a.swing; });
      var maxDev = Math.max.apply(null, tRows.map(function(r) { return Math.max(Math.abs(r.lo - baseT), Math.abs(r.hi - baseT)); }).concat([1]));
      var midX = 140 + (W - 180) / 2, halfW = (W - 180) / 2, svgHT = Math.max(120, tRows.length * 28 + 20), partsT = [];
      partsT.push('<line x1="' + midX + '" y1="6" x2="' + midX + '" y2="' + (svgHT - 6) + '" stroke="#475569" stroke-dasharray="3 3"/>');
      tRows.forEach(function(r, i) {
        var y = 12 + i * 28, lw = Math.max(0, ((baseT - r.lo) / maxDev) * halfW), rw = Math.max(0, ((r.hi - baseT) / maxDev) * halfW);
        partsT.push('<text x="130" y="' + (y + 13) + '" text-anchor="end" font-size="11" fill="#334155">' + esc(truncText(r.label, 15)) + '</text>');
        if (lw > 0) partsT.push('<rect x="' + (midX - lw).toFixed(1) + '" y="' + y + '" width="' + lw.toFixed(1) + '" height="18" rx="3" fill="#EF4444"><title>' + esc(r.label + ' 低位 ' + fmtNum(r.lo) + unit) + '</title></rect>');
        if (rw > 0) partsT.push('<rect x="' + midX + '" y="' + y + '" width="' + rw.toFixed(1) + '" height="18" rx="3" fill="#2563EB"><title>' + esc(r.label + ' 高位 ' + fmtNum(r.hi) + unit) + '</title></rect>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + svgHT + '">' + partsT.join('') + '</svg>', info: '<span>基准线 ' + fmtNum(baseT) + unit + '</span>' };
    }

    if (t === 'vsm') {
      var sNva = series[1], sWip = series[2], totalVa = 0, totalNva = 0, totalWip = 0;
      var steps = rows.map(function(r) {
        var va = Math.max(0, toNum(r[s0.dataKey]) || 0), nva = sNva ? Math.max(0, toNum(r[sNva.dataKey]) || 0) : 0, wip = sWip ? Math.max(0, toNum(r[sWip.dataKey]) || 0) : 0;
        totalVa += va; totalNva += nva; totalWip += wip;
        return { name: String(r[xKey] || ''), va: va, nva: nva, wip: wip };
      });
      var lt = totalVa + totalNva, pce = lt > 0 ? (totalVa / lt) * 100 : 0;
      var cards = '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:stretch">';
      steps.forEach(function(st, i) {
        cards += '<div style="flex:1 1 115px;border:1px solid #cbd5e1;border-radius:8px;padding:8px 10px;background:#f8fafc">' +
          '<div style="font-size:12px;font-weight:600;color:#0f172a;margin-bottom:4px">' + esc(st.name) + '</div>' +
          '<div style="font-size:11px;color:#059669">VA: <strong>' + fmtNum(st.va) + unit + '</strong></div>' +
          '<div style="font-size:11px;color:#d97706">NVA: <strong>' + fmtNum(st.nva) + unit + '</strong></div>' +
          (sWip ? '<div style="font-size:10.5px;color:#64748b;margin-top:2px">WIP: ' + fmtNum(st.wip) + '</div>' : '') +
          '</div>' + (i < steps.length - 1 ? '<div style="display:flex;align-items:center;color:#94a3b8;font-weight:700">→</div>' : '');
      });
      cards += '</div>';
      return { html: cards, info: '<span>总前置时间 LT ' + fmtNum(lt) + unit + '</span><span>VA ' + fmtNum(totalVa) + unit + ' · PCE ' + fmtNum(pce, 1) + '%</span>' };
    }

    if (t === 'andon') {
      var tgtA = toNum(th.target), counts = { good: 0, warn: 0, critical: 0, idle: 0 };
      var tilesHtml = rows.map(function(r) {
        var val = toNum(r[s0.dataKey]), stRaw = cfg.labelKey ? String(r[cfg.labelKey] || '') : '';
        var st = 'idle';
        if (/故障|停机|异常|报警|red|critical|down/i.test(stRaw)) st = 'critical';
        else if (/换型|预警|等待|慢|yellow|warn/i.test(stRaw)) st = 'warn';
        else if (/运行|正常|达标|green|ok|run/i.test(stRaw)) st = 'good';
        else if (isFinite(tgtA) && isFinite(val)) st = val >= tgtA ? 'good' : val >= tgtA * 0.85 ? 'warn' : 'critical';
        else if (isFinite(val)) st = 'good';
        counts[st]++;
        return '<div class="apw-andon-tile apw-andon-' + st + '"><div style="font-size:12px;font-weight:600">' + esc(r[xKey]) + '</div><div style="font-size:17px;font-weight:700;margin:2px 0">' + (isFinite(val) ? esc(fmtNum(val) + unit) : '-') + '</div>' + (stRaw ? '<div style="font-size:10.5px;opacity:0.9">' + esc(stRaw) + '</div>' : '') + '</div>';
      }).join('');
      return { html: '<div class="apw-andon-grid">' + tilesHtml + '</div>', info: '<span>正常 ' + counts.good + ' · 预警 ' + counts.warn + ' · 停机 ' + counts.critical + '</span>' };
    }

    if (t === 'sankey') {
      var rKeysS = rows.length ? Object.keys(rows[0]) : [];
      var tgtCol = cfg.labelKey ||
        rKeysS.find(function(k) { return k !== xKey && k !== s0.dataKey && /(target|to|dest|去向|目标|下级)/i.test(k); }) ||
        rKeysS.find(function(k) { return k !== xKey && k !== s0.dataKey && typeof rows[0][k] === 'string'; }) ||
        (series[1] ? series[1].dataKey : '');
      var edgeMap = {}, edges = [], nodes = {}, nodeList = [];
      rows.forEach(function(r) {
        var src = String(r[xKey] || '').trim(), dst = tgtCol ? String(r[tgtCol] || '').trim() : '', v = Math.max(0, toNum(r[s0.dataKey]) || 0);
        if (!src || !dst || src === dst || v <= 0) return;
        var ek = src + '\u0000' + dst;
        if (edgeMap[ek]) { edgeMap[ek].val += v; }
        else { edgeMap[ek] = { src: src, dst: dst, val: v }; edges.push(edgeMap[ek]); }
        if (!nodes[src]) { nodes[src] = true; nodeList.push(src); }
        if (!nodes[dst]) { nodes[dst] = true; nodeList.push(dst); }
      });
      if (!edges.length) return { html: '<div class="apw-empty">暂无桑基流向数据</div>' };
      var layerOf = {};
      nodeList.forEach(function(n) { layerOf[n] = 0; });
      for (var iter = 0; iter < nodeList.length; iter++) {
        var changed = false;
        edges.forEach(function(e) {
          if (layerOf[e.dst] <= layerOf[e.src] && layerOf[e.src] + 1 < nodeList.length) {
            layerOf[e.dst] = layerOf[e.src] + 1;
            changed = true;
          }
        });
        if (!changed) break;
      }
      var maxLayer = Math.max.apply(null, Object.values(layerOf).concat([1])), layers = {};
      nodeList.forEach(function(n) { var l = layerOf[n]; (layers[l] = layers[l] || []).push(n); });
      var pos = {}, svgSK = [], colStep = (W - 140) / Math.max(1, maxLayer);
      Object.keys(layers).forEach(function(lKey) {
        var arr = layers[lKey], lIdx = Number(lKey), x = 24 + lIdx * colStep, stepY = (H - 32) / Math.max(1, arr.length);
        arr.forEach(function(nm, idx) {
          var ny = 18 + idx * stepY, nh = Math.max(18, stepY - 12);
          pos[nm] = { x: x, y: ny, h: nh };
          var isLoss = /(废品|报废|损耗|返工|不良|scrap|waste|loss|defect|reject)/i.test(nm);
          svgSK.push('<rect x="' + x.toFixed(1) + '" y="' + ny.toFixed(1) + '" width="12" height="' + nh.toFixed(1) + '" rx="2" fill="' + (isLoss ? '#EF4444' : PALETTE[lIdx % PALETTE.length]) + '"/>');
          svgSK.push('<text x="' + (x + 16).toFixed(1) + '" y="' + (ny + nh / 2 + 4).toFixed(1) + '" font-size="11" fill="#1e293b">' + esc(nm) + '</text>');
        });
      });
      var totalFlow = (layers[0] || []).reduce(function(acc, id) {
        return acc + edges.filter(function(e) { return e.src === id; }).reduce(function(s, e) { return s + e.val; }, 0);
      }, 0) || 1;
      var maxEdge = Math.max.apply(null, edges.map(function(e) { return e.val; }).concat([1]));
      edges.forEach(function(e) {
        var a = pos[e.src], b = pos[e.dst]; if (!a || !b) return;
        var x1 = a.x + 12, y1 = a.y + a.h / 2, x2 = b.x, y2 = b.y + b.h / 2, mx = (x1 + x2) / 2;
        var sw = Math.max(2, (e.val / maxEdge) * 18), isLoss = /(废品|报废|损耗|返工|不良|scrap|waste|loss|defect|reject)/i.test(e.dst);
        svgSK.push('<path d="M ' + x1 + ' ' + y1 + ' C ' + mx + ' ' + y1 + ' ' + mx + ' ' + y2 + ' ' + x2 + ' ' + y2 + '" fill="none" stroke="' + (isLoss ? '#EF4444' : '#3B82F6') + '" stroke-opacity="0.32" stroke-width="' + sw.toFixed(1) + '"><title>' + esc(e.src + ' → ' + e.dst + ': ' + fmtNum(e.val) + unit + ' (' + fmtNum((e.val / totalFlow) * 100, 1) + '%)') + '</title></path>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + svgSK.join('') + '</svg>', info: '<span>总流入 ' + fmtNum(totalFlow) + unit + ' · ' + Object.keys(layers).length + ' 层流向</span>' };
    }

    return renderCartesianChart(cfg);
  }

  function renderChart(target, spec) {
    ensureStyles();
    var el = resolveEl(target);
    if (!el) return false;
    var cfg = normalizeSpec(spec);
    if (!cfg.data.length) {
      el.innerHTML = '<div class="apw-card"><div class="apw-empty">暂无图表数据</div></div>';
      return false;
    }
    var mfgTypes = { pareto:1, waterfall:1, spc_control:1, heatmap:1, gauge:1, yamazumi:1, histogram:1, dumbbell:1, boxplot:1, quadrant:1, gantt:1, treemap:1, tornado:1, vsm:1, andon:1, sankey:1 };
    var out = mfgTypes[cfg.chartType] ? renderManufacturingChart(cfg) : renderCartesianChart(cfg);
    var hdr = (cfg.title || cfg.subtitle)
      ? '<div class="apw-hdr"><div><div class="apw-title">' + esc(cfg.title || '数据可视化') + '</div>' + (cfg.subtitle ? '<div class="apw-sub">' + esc(cfg.subtitle) + '</div>' : '') + '</div><span class="apw-tag">' + esc(cfg.chartType) + '</span></div>'
      : '';
    var info = out.info ? '<div class="apw-bar-info">' + out.info + '</div>' : '';
    el.innerHTML = '<div class="apw-card">' + hdr + info + '<div class="apw-body">' + (out.svg || out.html || '') + (out.legend || '') + '</div></div>';
    return true;
  }

  function renderWidget(target, comp) {
    ensureStyles();
    var el = resolveEl(target);
    if (!el || !comp || typeof comp !== 'object') return false;
    var kind = String(comp.kind || '');
    if (kind === 'chart') return renderChart(el, comp);
    if (kind === 'metric_grid') {
      var items = Array.isArray(comp.items) ? comp.items : [];
      var cards = items.map(function(m) {
        var tone = m.tone || 'neutral';
        var spark = '';
        if (Array.isArray(m.sparkline) && m.sparkline.length > 1) {
          var mn = Math.min.apply(null, m.sparkline), mx = Math.max.apply(null, m.sparkline), sp = Math.max(1e-6, mx - mn);
          var pts = m.sparkline.map(function(v, i) { return (i * (80 / (m.sparkline.length - 1))).toFixed(1) + ',' + (22 - ((v - mn) / sp) * 18).toFixed(1); }).join(' ');
          spark = '<svg width="80" height="24" viewBox="0 0 80 24" style="margin-top:6px"><polyline fill="none" stroke="#2563EB" stroke-width="1.6" points="' + pts + '"/></svg>';
        }
        return '<div class="apw-kpi-item"><div class="apw-kpi-lbl">' + esc(m.label) + '</div><div class="apw-kpi-val">' + esc(m.value) + '</div>' + (m.delta ? '<div class="apw-kpi-delta apw-tone-' + esc(tone) + '">' + esc(m.delta) + '</div>' : '') + spark + '</div>';
      }).join('');
      el.innerHTML = (comp.title ? '<div style="font-size:13px;font-weight:600;margin-bottom:8px;color:#0f172a">' + esc(comp.title) + '</div>' : '') + '<div class="apw-kpi-grid">' + cards + '</div>';
      return true;
    }
    if (kind === 'table') {
      var rows = Array.isArray(comp.rows) ? comp.rows : [];
      var cols = Array.isArray(comp.columns) && comp.columns.length ? comp.columns : (rows[0] ? Object.keys(rows[0]) : []);
      var tbl = '<div class="apw-card">' + (comp.title ? '<div class="apw-hdr"><div class="apw-title">' + esc(comp.title) + '</div></div>' : '') +
        '<div class="apw-tbl-wrap"><table class="apw-tbl"><thead><tr>' + cols.map(function(c) { return '<th>' + esc(c) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        rows.slice(0, 50).map(function(r) { return '<tr>' + cols.map(function(c) { return '<td>' + esc(r[c] == null ? '-' : r[c]) + '</td>'; }).join('') + '</tr>'; }).join('') +
        '</tbody></table></div></div>';
      el.innerHTML = tbl;
      return true;
    }
    if (kind === 'insight') {
      var tn = comp.tone === 'positive' ? ' positive' : comp.tone === 'warning' ? ' warning' : '';
      el.innerHTML = '<div class="apw-insight' + tn + '"><div class="apw-insight-ttl">' + esc(comp.title || '关键洞察') + '</div><div>' + esc(comp.summary || '') + '</div></div>';
      return true;
    }
    if (kind === 'composite') {
      var children = Array.isArray(comp.children) ? comp.children : [];
      el.innerHTML = '<div class="apw-card"><div class="apw-hdr"><div><div class="apw-title">' + esc(comp.title || '组合分析面板') + '</div>' + (comp.subtitle ? '<div class="apw-sub">' + esc(comp.subtitle) + '</div>' : '') + '</div></div><div class="apw-body"><div class="apw-comp-grid"></div></div></div>';
      var grid = el.querySelector('.apw-comp-grid');
      children.forEach(function(ch) {
        var cell = document.createElement('div');
        var lay = ch && ch.layout ? ch.layout : (ch && ch.kind === 'chart' ? 'half' : 'full');
        cell.className = 'apw-span-' + (['full', 'half', 'wide', 'narrow'].indexOf(lay) >= 0 ? lay : 'full');
        grid.appendChild(cell);
        renderWidget(cell, ch);
      });
      return true;
    }
    return false;
  }

  window.AgentPodDesktop.widgetsVersion = '1.0';
  window.AgentPodDesktop.renderChart = renderChart;
  window.AgentPodDesktop.renderWidget = renderWidget;
})();`;
