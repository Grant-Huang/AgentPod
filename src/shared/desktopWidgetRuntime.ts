/**
 * G-UI 沙箱（sandbox="allow-scripts" iframe）内置的轻量可视化渲染内核。
 *
 * 挂载在 `window.AgentPodDesktop` 上：
 *  - `window.AgentPodDesktop.renderChart(target, spec)`：支持全部 26 类 A2UI 专业图表 + 5 类制造分析预设
 *  - `window.AgentPodDesktop.renderWidget(target, component)`：支持 5 类 A2UI 容器组件
 *    （metric_grid / chart / table / insight / composite）与班次产能试算 `scenario`（只读）
 *
 * 尺寸：图表按容器实际像素宽度绘制（1 单位 = 1px，字号恒为 11px），高度默认 200px，容器变宽变窄时重画。
 *
 * 约束：
 *  - 零外部依赖、零网络请求（遵循 DESKTOP_IFRAME_CSP `connect-src 'none'`）
 *  - 不依赖 Node 内置模块或 DOM 宿主变量（可同时被 Vite 打包与 Node 22 strip-types 导入）
 *  - 统计引擎直接注入 `createA2UIStatsEngine()`（来自 `src/shared/a2uiStatsCore.js`），
 *    确保与主对话/报告渲染器统计口径 100% 一致（零漂移）。
 */
import { tableHasConstraints, tableNeedsAttention, tableNotice } from './a2uiPresentation.ts';
import { createA2UIStatsEngine } from './a2uiStatsCore.js';
import { createShiftCapacityEngine } from './scenarioShiftCapacityCore.js';
import { createShiftCapacityViews } from './scenarioShiftCapacityViews.js';
import { A2UI_FONTS, A2UI_SERIES_COLORS } from './a2uiTheme.ts';

const EMBEDDED_STATS_FACTORY = createA2UIStatsEngine
  .toString()
  .replace(/<\/script/gi, '<\\/script');

/** 班次产能内核与展示构造器：同样经 toString() 原样注入沙箱，与会话报告同一份计算、同一个模型版本 */
const EMBEDDED_SCENARIO_ENGINE = createShiftCapacityEngine.toString().replace(/<\/script/gi, '<\\/script');
const EMBEDDED_SCENARIO_VIEWS = createShiftCapacityViews.toString().replace(/<\/script/gi, '<\\/script');
const EMBEDDED_PALETTE_JSON = JSON.stringify(A2UI_SERIES_COLORS);
const EMBEDDED_FONTS_JSON = JSON.stringify(A2UI_FONTS);

export const DESKTOP_WIDGET_RUNTIME_SCRIPT =
  '(function(){\n' +
  '  if (!window.AgentPodDesktop) return;\n' +
  '  var tableNotice = (' + tableNotice.toString().replace(/<\/script/gi, '<\\/script') + ');\n' +
  '  var tableHasConstraints = (' + tableHasConstraints.toString().replace(/<\/script/gi, '<\\/script') + ');\n' +
  '  var needsAttention = (' + tableNeedsAttention.toString().replace(/<\/script/gi, '<\\/script') + ');\n' +
  '  var __stats = (' + EMBEDDED_STATS_FACTORY + ')();\n' +
  '  var __cap = (' + EMBEDDED_SCENARIO_ENGINE + ')();\n' +
  '  var __scv = (' + EMBEDDED_SCENARIO_VIEWS + ')();\n' +
  '  var PALETTE = ' + EMBEDDED_PALETTE_JSON + ';\n' +
  '  var FONTS = ' + EMBEDDED_FONTS_JSON + ';\n' +
  String.raw`

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  function toFinite(raw) {
    return __stats.toFiniteNumber(raw);
  }
  function fmtNum(v, d) {
    if (typeof v !== 'number' || !isFinite(v)) return '-';
    var digits = d === undefined ? 2 : d;
    var p = Math.pow(10, digits);
    var r = Math.round((v + Number.EPSILON) * p) / p;
    return Number(r).toLocaleString('zh-CN', { maximumFractionDigits: digits });
  }
  function tableCell(row, column) {
    var value = row?.[column.key];
    if (column.format === 'percent') {
      if (!Number.isFinite(value)) return '缺失';
      var percent = value * 100;
      return Number.isFinite(percent) ? percent.toFixed(1) + '%' : '缺失';
    }
    if (typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return value;
    return '-';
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
      '.apw-card{background:#fff;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;box-sizing:border-box;min-height:100%;font-family:' + FONTS.sans + ';color:#0f172a;}',
      // 页面排版用的行与宽度（12 份制）。用弹性换行而不是媒体查询：放不下就换行，剩余宽度自动填满
      // 页面留白由外层容器负责：让模型自己写时，容易只给标题留白而区块贴边（实测）
      '.ap-page{padding:10px;box-sizing:border-box;}',
      '.ap-page>.ap-head{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;margin:0 0 8px;}',
      '.ap-head h1{margin:0;font-size:16px;line-height:1.4;font-weight:600;}',
      '.ap-row{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 8px;}',
      '.ap-row>*{box-sizing:border-box;min-width:min(100%,260px);flex:12 1 100%;}',
      '.ap-row>.ap-stat{min-width:min(100%,150px);flex:1 1 0;}',
      '.ap-row>.ap-w4{flex:4 1 0;}',
      '.ap-row>.ap-w6{min-width:min(100%,320px);flex:6 1 0;}',
      '.ap-row>.ap-w8{min-width:min(100%,440px);flex:8 1 0;}',
      '.apw-hdr{padding:6px 10px;border-bottom:1px solid #f1f5f9;display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap;}',
      '.apw-title{font-family:' + FONTS.display + ';font-size:13.5px;font-weight:600;color:#0f172a;margin:0;letter-spacing:-0.01em;}',
      '.apw-sub{font-size:11px;color:#64748b;margin:1px 0 0 0;}',
      '.apw-unit{font-size:11px;color:#64748b;white-space:nowrap;}',
      '.apw-bar-info{padding:5px 10px 0;display:flex;flex-wrap:wrap;gap:2px 10px;justify-content:space-between;font-size:11px;color:#475569;font-family:' + FONTS.mono + ';font-variant-numeric:tabular-nums;}',
      '.apw-meta-bar{padding:4px 10px;background:#f8fafc;border-top:1px solid #f1f5f9;display:flex;flex-wrap:wrap;gap:2px 10px;font-size:11px;color:#64748b;}',
      '.apw-warn-banner{padding:5px 10px;background:#fffbeb;border-bottom:1px solid #fde68a;color:#92400e;font-size:11px;line-height:1.5;}',
      '.apw-body{padding:8px 10px;}',
      '.apw-svg{width:100%;height:auto;display:block;overflow:visible;font-family:' + FONTS.sans + ';font-variant-numeric:tabular-nums;}',
      '.apw-svg text{font-variant-numeric:tabular-nums;}',
      '.apw-legend{display:flex;flex-wrap:wrap;gap:2px 12px;margin-top:4px;font-size:11px;color:#334155;}',
      '.apw-leg-item{display:inline-flex;align-items:center;gap:6px;}',
      '.apw-leg-dot{width:8px;height:8px;border-radius:2px;display:inline-block;}',
      '.apw-kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(128px,1fr));gap:8px;}',
      '.apw-kpi-item{background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:7px 10px;display:flex;flex-wrap:wrap;align-items:baseline;align-content:flex-start;gap:1px 6px;min-width:0;}',
      '.apw-kpi-lbl{flex:0 0 100%;font-size:11.5px;color:#64748b;}',
      '.apw-kpi-val{font-family:' + FONTS.mono + ';font-size:20px;font-weight:600;color:#0f172a;font-variant-numeric:tabular-nums;line-height:1.25;min-width:0;overflow-wrap:anywhere;}',
      '.apw-kpi-delta{font-size:11px;font-weight:500;font-variant-numeric:tabular-nums;}',
      '.apw-kpi-spark{margin-left:auto;align-self:center;}',
      '.apw-tone-positive{color:#15803d;}.apw-tone-warning{color:#b45309;}.apw-tone-negative{color:#b91c1c;}.apw-tone-neutral{color:#64748b;}',
      '.apw-tbl-wrap{overflow-x:auto;}',
      '.apw-tbl-preview{min-height:0;}',
      '.apw-tbl-preview .apw-hdr{border:0;}',
      '.apw-tbl-preview:not(.apw-evidence) .apw-tbl-scroll{display:none;}',
      '.apw-tbl-preview.apw-evidence thead,.apw-tbl-preview.apw-evidence tbody tr:not(:first-child){display:none;}',
      '.apw-tbl-preview.apw-evidence td{font-size:11px;white-space:nowrap;color:#475569;}',
      '.apw-tbl-preview.apw-evidence td:before{content:attr(data-label) " ";color:#64748b;}',
      '.apw-tbl-preview.apw-evidence td:first-child:before{content:"首条 · " attr(data-label) " ";}',
      '.apw-table-toggle{font:inherit;font-size:12px;color:#1d4ed8;cursor:pointer;white-space:nowrap;background:none;border:0;padding:4px 6px;}',
      '.apw-table-toggle:hover{text-decoration:underline;}',
      '.apw-tbl-scroll{max-height:320px;overflow:auto;}',
      '.apw-tbl-scroll thead th{position:sticky;top:0;z-index:1;border-bottom:0;box-shadow:inset 0 -1px 0 #e2e8f0;}',
      '.apw-tbl-note{padding:4px 10px;border-top:1px solid #f1f5f9;font-size:11px;color:#64748b;}',
      '.apw-tbl-partial{background:#fffbeb;border-top-color:#fde68a;color:#92400e;}',
      '.apw-tbl{width:100%;border-collapse:collapse;font-size:12px;font-variant-numeric:tabular-nums;}',
      '.apw-tbl th{text-align:left;padding:4px 10px;background:#f8fafc;border-bottom:1px solid #e2e8f0;font-weight:600;color:#334155;white-space:nowrap;}',
      '.apw-tbl td{padding:4px 10px;border-bottom:1px solid #f1f5f9;color:#1e293b;}',
      '.apw-tbl th.apw-num,.apw-tbl td.apw-num{text-align:right;}',
      '.apw-tbl tr:last-child td{border-bottom:none;}',
      '.apw-rank{display:grid;grid-template-columns:minmax(64px,28%) 1fr 48px;gap:8px;align-items:center;min-height:22px;font-size:12px;font-variant-numeric:tabular-nums;}',
      '.apw-rank-lbl{text-align:right;color:#334155;overflow-wrap:anywhere;}',
      '.apw-rank-bar{display:flex;align-items:center;gap:6px;min-width:0;}',
      '.apw-rank-bar i{flex:none;height:14px;border-radius:3px;background:' + PALETTE[0] + ';}',
      '.apw-rank-cum{text-align:right;color:#64748b;}',
      '.apw-insight{border-radius:8px;padding:8px 10px;border:1px solid #bfdbfe;background:#eff6ff;color:#1e3a8a;font-size:12px;line-height:1.6;}',
      '.apw-insight.positive{border-color:#bbf7d0;background:#f0fdf4;color:#14532d;}',
      '.apw-insight.warning{border-color:#fde68a;background:#fffbeb;color:#92400e;}',
      '.apw-insight-ttl{font-family:' + FONTS.display + ';font-weight:600;margin-bottom:4px;font-size:13px;}',
      '.apw-comp-grid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:8px;}',
      '.apw-span-full{grid-column:span 12 / span 12;}.apw-span-half{grid-column:span 6 / span 6;}.apw-span-wide{grid-column:span 7 / span 7;}.apw-span-narrow{grid-column:span 5 / span 5;}',
      '@media (max-width:760px){.apw-span-half,.apw-span-wide,.apw-span-narrow{grid-column:span 12 / span 12;}}',
      '.apw-andon-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(138px,1fr));gap:8px;}',
      '.apw-andon-tile{border-radius:8px;padding:6px 10px;border:1px solid #e2e8f0;}',
      '.apw-andon-good{background:#f0fdf4;border-color:#bbf7d0;color:#14532d;}',
      '.apw-andon-warn{background:#fffbeb;border-color:#fde68a;color:#92400e;}',
      '.apw-alert-mark{float:right;display:grid;place-items:center;width:20px;height:20px;border-radius:50%;background:#b91c1c;color:white;font:bold 14px/1 sans-serif;}',
      '.apw-andon-critical{background:#fef2f2;border-color:#fecaca;color:#991b1b;}',
      '.apw-andon-info{background:#eff6ff;border-color:#bfdbfe;color:#1e3a8a;}',
      '.apw-andon-unknown{background:#f8fafc;border:1px dashed #94a3b8;color:#475569;}',
      '.apw-andon-idle{background:#f8fafc;border-color:#e2e8f0;color:#475569;}',
      '.apw-empty{padding:24px;text-align:center;color:#64748b;font-size:12px;}'
    ].join('');
    (document.head || document.documentElement).appendChild(st);
  }

  // 取整坐标轴：步长只取 1 / 2 / 2.5 / 5 / 10 的倍数，两端对齐到步长。
  // 不额外留白，所以 lo=0 时下限就是 0：柱子从真正的零点画起，不会出现凭空的负刻度。
  function niceAxis(lo, hi, intOnly) {
    if (!isFinite(lo) || !isFinite(hi)) { lo = 0; hi = 1; }
    if (lo === hi) { if (lo > 0) lo = 0; else if (hi < 0) hi = 0; else hi = 1; }
    var raw = (hi - lo) / 4;
    var mag = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10 + 1e-9));
    var n = raw / mag - 1e-9;
    var step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
    if (intOnly) step = Math.max(1, Math.ceil(step - 1e-9));
    var iMin = Math.floor(lo / step + 1e-9), iMax = Math.ceil(hi / step - 1e-9);
    var digits = 0;
    while (digits < 8 && Math.abs(step * Math.pow(10, digits) - Math.round(step * Math.pow(10, digits))) > 1e-6) digits++;
    var ticks = [];
    for (var i = iMin; i <= iMax; i++) ticks.push({ value: i * step, text: fmtNum(i * step, digits) });
    return { min: iMin * step, max: iMax * step, ticks: ticks };
  }
  // 按 11px 字号估算文字宽度：中日韩等宽字符约 11px，其余约 6.5px
  function textW(s) {
    var str = String(s == null ? '' : s), w = 0;
    for (var i = 0; i < str.length; i++) w += str.charCodeAt(i) > 0x2e7f ? 11 : 6.5;
    return w;
  }
  function maxTextW(list) {
    return list.reduce(function(m, s) { return Math.max(m, textW(s)); }, 0);
  }
  function fitText(s, px) {
    var str = String(s == null ? '' : s);
    while (str.length > 1 && textW(str) > px) str = str.slice(0, str.charAt(str.length - 1) === '…' ? -2 : -1) + '…';
    return str;
  }
  // 左边距跟着最长的刻度文字走，大数不会被卡片裁掉
  function axisPadL(axis) {
    return Math.max(28, Math.ceil(maxTextW(axis.ticks.map(function(t) { return t.text; }))) + 8);
  }
  // 画布 1 单位 = 1 像素：取容器的实际内容宽度，字号不再随卡片宽度缩放。
  // 量不到宽度（隐藏、尚未挂载）时先按 640 画，变为可见后由 ResizeObserver 重画。
  function chartWidth(el) {
    var w = el.clientWidth;
    if (!(w > 0)) return 640;
    var cs = window.getComputedStyle(el);
    // 22 = 卡片左右内边距 10×2 + 边框 1×2
    w = w - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0) - 22;
    return Math.max(260, Math.floor(w));
  }
  // 桑基图布局内核与会话报告共用，固定按 640 宽、左右各留 110；
  // 沙箱里文字画在节点内侧，用不到这段留白，所以把横坐标映射到整个实际宽度
  function fitSankey(g, W) {
    var nw = g.nodeWidth, padX = 110;
    var k = (W - 4 - nw) / (g.width - padX * 2 - nw);
    function mapX(x) { return 2 + (x - padX) * k; }
    return Object.assign({}, g, {
      width: W,
      nodes: g.nodes.map(function(nd) { return Object.assign({}, nd, { x: mapX(nd.x) }); }),
      links: g.links.map(function(lk) { return Object.assign({}, lk, { sx: mapX(lk.sx - nw) + nw, tx: mapX(lk.tx) }); })
    });
  }

  function normalizeSpec(spec) {
    var s = spec && typeof spec === 'object' ? spec : {};
    var resolved = __stats.resolveA2UIChartSpec(s);
    var type = resolved.chartType;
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
        return k !== xKey && (typeof data[0][k] === 'number' || toFinite(data[0][k]) !== null || ((type === 'gantt' || resolved.preset === 'state_timeline') && __stats.isGanttTimeString(data[0][k])));
      }).slice(0, 6).map(function(k, i) { return { dataKey: k, name: k, color: PALETTE[i % PALETTE.length] }; });
    }
    var sSet = {};
    series.forEach(function(it) { sSet[it.dataKey] = true; });
    var labelKey = typeof s.labelKey === 'string' && keys.indexOf(s.labelKey) >= 0
      ? s.labelKey
      : keys.find(function(k) { return k !== xKey && !sSet[k] && typeof data[0][k] === 'string'; });
    var thresholds = __stats.parseA2UIChartThresholds(s.thresholds) || {};
    var meta = __stats.parseA2UIChartMeta(s.meta) || {};
    var analysis = s.analysis && typeof s.analysis === 'object' ? s.analysis : undefined;

    return {
      chartType: type,
      preset: resolved.preset,
      presetStatus: resolved.presetStatus,
      presetWarning: resolved.presetWarning,
      title: typeof s.title === 'string' ? s.title : '',
      subtitle: typeof s.subtitle === 'string' ? s.subtitle : '',
      xKey: xKey,
      labelKey: labelKey,
      series: series,
      data: data,
      thresholds: thresholds,
      meta: meta,
      analysis: analysis,
      height: typeof s.height === 'number' && s.height > 120 ? s.height : 200
    };
  }

  function svgGridAxes(W, H, pad, xLabels, axis) {
    var out = [];
    var plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
    axis.ticks.forEach(function(tk) {
      var y = pad.t + plotH - ((tk.value - axis.min) / (axis.max - axis.min)) * plotH;
      // 有负值时零线画成实线，正负一眼可分
      var zero = axis.min < 0 && Math.abs(tk.value) < 1e-12;
      out.push('<line x1="' + pad.l + '" y1="' + y.toFixed(1) + '" x2="' + (W - pad.r) + '" y2="' + y.toFixed(1) + '" stroke="' + (zero ? '#94a3b8"' : '#e2e8f0" stroke-dasharray="3 3"') + '/>');
      out.push('<text x="' + (pad.l - 6) + '" y="' + (y + 3).toFixed(1) + '" text-anchor="end" font-size="11" fill="#64748b">' + esc(tk.text) + '</text>');
    });
    // 横轴标签按实际宽度抽稀，互不重叠
    var slot = plotW / Math.max(1, xLabels.length);
    var texts = xLabels.map(function(l) { return truncText(l, 10); });
    var step = Math.max(1, Math.ceil((maxTextW(texts) + 6) / Math.max(1, slot)));
    for (var j = 0; j < texts.length; j += step) {
      var x = pad.l + (j + 0.5) * slot;
      out.push('<text x="' + x.toFixed(1) + '" y="' + (H - pad.b + 14) + '" text-anchor="middle" font-size="11" fill="#475569">' + esc(texts[j]) + '</text>');
    }
    return out.join('');
  }

  function legendHtml(items) {
    if (!items || !items.length) return '';
    return '<div class="apw-legend">' + items.map(function(it) {
      return '<span class="apw-leg-item"><span class="apw-leg-dot" style="background:' + esc(it.color) + '"></span><span>' + esc(it.name) + '</span></span>';
    }).join('') + '</div>';
  }

  function buildMetaFooter(cfg, extraNotes) {
    var parts = [];
    var m = cfg.meta || {};
    if (m.source) parts.push('来源: ' + m.source);
    if (m.coverage) parts.push('范围: ' + m.coverage);
    else if (m.timeRange && (m.timeRange.start || m.timeRange.end)) {
      parts.push('时间窗: ' + (m.timeRange.start || '') + ' ~ ' + (m.timeRange.end || ''));
    }
    if (m.asOf) parts.push('观测截至: ' + m.asOf);
    if (m.timezone) parts.push('时区: ' + m.timezone);
    if (m.totalRows !== undefined) {
      var txt = '分析样本 ' + m.totalRows + ' 条';
      if (m.validRows !== undefined && m.validRows !== m.totalRows) txt += ' (有效 ' + m.validRows + ')';
      if (m.truncatedForDisplay && m.displayedRows !== undefined) txt += ' · 展示 ' + m.displayedRows + ' 点';
      parts.push(txt);
    }
    var notes = [].concat(m.notes || []).concat(extraNotes || []);
    if (notes.length) parts.push(notes.join('；'));
    if (!parts.length) return '';
    return '<div class="apw-meta-bar">' + parts.map(function(p) { return '<span>' + esc(p) + '</span>'; }).join('') + '</div>';
  }

  function renderPresetChart(cfg) {
    var W = cfg.width, H = cfg.height, pad = { t: 10, r: 10, b: 20, l: 44 };
    var plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
    // 纵轴确定后再定左边距，绘图区宽度随之更新
    function fitAxis(axis) { pad.l = axisPadL(axis); plotW = W - pad.l - pad.r; return axis; }
    var p = cfg.preset;

    if (p === 'energy_flow') {
      var ef = (cfg.analysis && cfg.analysis.preset && cfg.analysis.preset.preset === 'energy_flow')
        ? cfg.analysis.preset
        : __stats.analyzeEnergyFlow(cfg.data, cfg.xKey, cfg.labelKey, cfg.series, cfg.thresholds, cfg.meta);
      var unitE = ef.unit || '';
      var g = ef.graph;
      if (!g || !g.links || !g.links.length) {
        return { html: '<div class="apw-empty">暂无有效能源流向数据</div>', notes: ef.notes };
      }
      g = fitSankey(g, W);
      var svgE = [];
      g.links.forEach(function(lk) {
        var mx = (lk.sx + lk.tx) / 2;
        var d = 'M ' + lk.sx + ' ' + lk.sy0 + ' C ' + mx + ' ' + lk.sy0 + ', ' + mx + ' ' + lk.ty0 + ', ' + lk.tx + ' ' + lk.ty0 + ' L ' + lk.tx + ' ' + lk.ty1 + ' C ' + mx + ' ' + lk.ty1 + ', ' + mx + ' ' + lk.sy1 + ', ' + lk.sx + ' ' + lk.sy1 + ' Z';
        var pctOfIn = ef.totalInput > 0 ? Math.round((lk.value / ef.totalInput) * 1000) / 10 : lk.shareOfTotalPct;
        svgE.push('<path d="' + d + '" fill="' + esc(lk.color) + '" fill-opacity="0.38"><title>' + esc(lk.source + ' → ' + lk.target + ': ' + fmtNum(lk.value) + unitE + ' / ' + fmtNum(ef.totalInput) + unitE + ' (' + pctOfIn + '%)') + '</title></path>');
      });
      g.nodes.forEach(function(nd) {
        var isLast = nd.layer === g.layerCount - 1 && g.layerCount > 1;
        var lx = isLast ? nd.x - 6 : nd.x + g.nodeWidth + 6;
        var anc = isLast ? 'end' : 'start';
        svgE.push('<rect x="' + nd.x + '" y="' + nd.y + '" width="' + g.nodeWidth + '" height="' + nd.height + '" rx="3" fill="' + esc(nd.color) + '" stroke="#fff" stroke-width="1"/>');
        svgE.push('<text x="' + lx + '" y="' + (nd.y + nd.height / 2 + 4) + '" text-anchor="' + anc + '" font-size="11" fill="#1e293b">' + esc(nd.id + ' (' + fmtNum(nd.value, 1) + unitE + ')') + '</text>');
      });
      var infoE = '<span>总输入 ' + fmtNum(ef.totalInput) + unitE + ' · 已分配 ' + fmtNum(ef.allocatedOutput) + unitE + '</span>' +
        (ef.unbalancedResidual > 0 ? '<span style="color:#d97706;font-weight:600">未平衡量 ' + fmtNum(ef.unbalancedResidual) + unitE + ' (' + ef.unbalancedPct + '%)</span>' : '<span>平衡闭合</span>');
      return {
        svg: '<svg class="apw-svg" viewBox="0 0 ' + g.width + ' ' + g.height + '">' + svgE.join('') + '</svg>',
        info: infoE,
        notes: ef.notes
      };
    }

    if (p === 'production_attainment') {
      var pa = (cfg.analysis && cfg.analysis.preset && cfg.analysis.preset.preset === 'production_attainment')
        ? cfg.analysis.preset
        : __stats.analyzeProductionAttainment(cfg.data, cfg.xKey, cfg.series, cfg.thresholds, cfg.meta);
      var unitP = pa.unit || '';
      if (!pa.points.length) return { html: '<div class="apw-empty">暂无产线达成数据</div>', notes: pa.notes };
      var xLblsP = pa.points.map(function(pt) { return pt.bucket; });
      var allVP = [];
      pa.points.forEach(function(pt) {
        if (pt.cumPlan !== null) allVP.push(pt.cumPlan);
        if (pt.cumActual !== null) allVP.push(pt.cumActual);
        if (pt.actual !== null) allVP.push(pt.actual);
      });
      var yrP = fitAxis(niceAxis(0, Math.max.apply(null, allVP.concat([1]))));
      var partsP = [svgGridAxes(W, H, pad, xLblsP, yrP)];
      var slotP = plotW / Math.max(1, pa.points.length);
      var mapYP = function(v) { return pad.t + plotH - ((v - yrP.min) / Math.max(1e-6, yrP.max - yrP.min)) * plotH; };

      // Period actual bars (left axis)
      pa.points.forEach(function(pt, i) {
        if (pt.actual === null) return;
        var bw = Math.min(28, slotP * 0.56);
        var bx = pad.l + i * slotP + (slotP - bw) / 2;
        var bh = Math.max(0, ((pt.actual - yrP.min) / Math.max(1e-6, yrP.max - yrP.min)) * plotH);
        var by = pad.t + plotH - bh;
        partsP.push('<rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="3" fill="#93C5FD" fill-opacity="0.65"><title>' + esc(pt.bucket + ' 当期实际: ' + fmtNum(pt.actual) + unitP + (pt.plan !== null ? ' / 计划 ' + fmtNum(pt.plan) + unitP : '')) + '</title></rect>');
      });

      // Cumulative Plan line (full window, dashed)
      var planLinePts = pa.points.map(function(pt, i) {
        return (pad.l + (i + 0.5) * slotP).toFixed(1) + ',' + mapYP(pt.cumPlan).toFixed(1);
      });
      partsP.push('<polyline fill="none" stroke="#64748B" stroke-width="1.8" stroke-dasharray="5 3" points="' + planLinePts.join(' ') + '"/>');

      // Cumulative Actual line (strictly truncated at latest observed cutoff)
      var actLinePts = [];
      pa.points.forEach(function(pt, i) {
        if (pt.cumActual === null) return;
        actLinePts.push((pad.l + (i + 0.5) * slotP).toFixed(1) + ',' + mapYP(pt.cumActual).toFixed(1));
      });
      if (actLinePts.length) {
        partsP.push('<polyline fill="none" stroke="#1D4ED8" stroke-width="2.4" points="' + actLinePts.join(' ') + '"/>');
      }
      pa.points.forEach(function(pt, i) {
        if (pt.cumActual === null) return;
        var cxA = pad.l + (i + 0.5) * slotP;
        var cyA = mapYP(pt.cumActual);
        partsP.push('<circle cx="' + cxA.toFixed(1) + '" cy="' + cyA.toFixed(1) + '" r="3.8" fill="#1D4ED8" stroke="#fff" stroke-width="1"><title>' + esc(pt.bucket + ' 累计实际 ' + fmtNum(pt.cumActual) + unitP + ' vs 累计计划 ' + fmtNum(pt.cumPlan) + unitP) + '</title></circle>');
      });

      var varStr = pa.variance !== null ? ((pa.variance >= 0 ? '+' : '') + fmtNum(pa.variance) + unitP) : '-';
      var attStr = pa.attainmentPct !== null ? (fmtNum(pa.attainmentPct, 1) + '%') : '计划为0不可用';
      var infoP = '<span>截止' + esc(pa.latestObservedBucket || '当前') + '：累计实际 ' + fmtNum(pa.observedActualTotal) + unitP + ' / 计划 ' + fmtNum(pa.observedPlanTotal) + unitP + '</span>' +
        '<span>累计偏差 ' + esc(varStr) + ' · 达成率 ' + esc(attStr) + '</span>';
      var legP = legendHtml([
        { name: '当期实际 (柱, 左轴 ' + (unitP || '数量') + ')', color: '#93C5FD' },
        { name: '累计实际 (实线, 左轴, 截断至最新观测)', color: '#1D4ED8' },
        { name: '累计计划 (虚线, 左轴)', color: '#64748B' }
      ]);
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + partsP.join('') + '</svg>', info: infoP, legend: legP, notes: pa.notes };
    }

    if (p === 'resource_load') {
      var rl = (cfg.analysis && cfg.analysis.preset && cfg.analysis.preset.preset === 'resource_load')
        ? cfg.analysis.preset
        : __stats.analyzeResourceLoad(cfg.data, cfg.xKey, cfg.series, cfg.thresholds, cfg.meta);
      var unitR = rl.unit || 'h';
      if (!rl.buckets.length) return { html: '<div class="apw-empty">暂无资源负荷数据</div>', notes: rl.notes };
      var xLblsR = rl.buckets.map(function(b) { return b.label; });
      var axisR = fitAxis(niceAxis(0, rl.yMax || 10));
      var yMaxR = axisR.max;
      var partsR = [svgGridAxes(W, H, pad, xLblsR, axisR)];
      var slotR = plotW / Math.max(1, rl.buckets.length);
      var mapYR = function(v) { return pad.t + plotH - (v / yMaxR) * plotH; };

      rl.buckets.forEach(function(bk, i) {
        var bw = Math.min(34, slotR * 0.62);
        var bx = pad.l + i * slotR + (slotR - bw) / 2;
        var sy = pad.t + plotH;
        rl.loadSeries.forEach(function(s, si) {
          var v = Math.max(0, toFinite(bk.chartRow[s.dataKey]) || 0);
          var bh = (v / yMaxR) * plotH;
          sy -= bh;
          var col = bk.overload > 0 && si === rl.loadSeries.length - 1 ? '#DC2626' : (s.color || PALETTE[si % PALETTE.length]);
          partsR.push('<rect x="' + bx.toFixed(1) + '" y="' + sy.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" fill="' + esc(col) + '"><title>' + esc(bk.label + ' · ' + s.name + ': ' + fmtNum(v) + unitR + (bk.overload > 0 ? ' (超载 ' + fmtNum(bk.overload) + unitR + ')' : '')) + '</title></rect>');
        });
      });

      // Capacity line/segments on the EXACT SAME Y-axis scale and unit
      var capSegments = [];
      rl.buckets.forEach(function(bk, i) {
        if (bk.capacity === null) return;
        var cx = (pad.l + (i + 0.5) * slotR).toFixed(1);
        var cy = mapYR(bk.capacity).toFixed(1);
        capSegments.push(cx + ',' + cy);
      });
      if (capSegments.length > 1) {
        partsR.push('<polyline fill="none" stroke="#DC2626" stroke-width="2" stroke-dasharray="5 3" points="' + capSegments.join(' ') + '"/>');
      }
      rl.buckets.forEach(function(bk, i) {
        if (bk.capacity === null) return;
        var cx = (pad.l + (i + 0.5) * slotR).toFixed(1);
        var cy = mapYR(bk.capacity).toFixed(1);
        partsR.push('<circle cx="' + cx + '" cy="' + cy + '" r="3.5" fill="#DC2626" stroke="#fff" stroke-width="1"><title>' + esc(bk.label + ' 可用产能: ' + fmtNum(bk.capacity) + unitR + (bk.utilizationPct !== null ? ' · 利用率 ' + bk.utilizationPct + '%' : '')) + '</title></circle>');
      });

      var utilStr = rl.overallUtilizationPct !== null ? (fmtNum(rl.overallUtilizationPct, 1) + '%') : '不可用';
      var infoR = '<span>总负荷 ' + fmtNum(rl.totalLoad) + unitR + ' / 产能 ' + fmtNum(rl.totalCapacity) + unitR + ' · 利用率 ' + esc(utilStr) + '</span>' +
        (rl.totalOverload > 0 ? '<span style="color:#dc2626;font-weight:600">超载 ' + fmtNum(rl.totalOverload) + unitR + ' (' + rl.overloadedBuckets + ' 时段)</span>' : '<span style="color:#15803D">无超载</span>');
      var legR = legendHtml(rl.loadSeries.concat([{ name: '可用产能 (' + unitR + ', 同左轴)', color: '#DC2626' }]));
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + partsR.join('') + '</svg>', info: infoR, legend: legR, notes: rl.notes };
    }

    if (p === 'state_timeline') {
      var st = (cfg.analysis && cfg.analysis.preset && cfg.analysis.preset.preset === 'state_timeline')
        ? cfg.analysis.preset
        : __stats.buildStateTimeline(cfg.data, cfg.xKey, cfg.labelKey, cfg.series, cfg.thresholds, cfg.meta);
      if (!st.tracks.length) return { html: '<div class="apw-empty">暂无设备状态时间轴数据</div>', notes: st.notes };
      var svgHT = Math.max(120, st.tracks.length * 32 + 34);
      var partsT = [];
      for (var tk = 0; tk <= 4; tk++) {
        var gx = 120 + (tk / 4) * (W - 140);
        partsT.push('<line x1="' + gx.toFixed(1) + '" y1="10" x2="' + gx.toFixed(1) + '" y2="' + (svgHT - 22) + '" stroke="#e2e8f0" stroke-dasharray="3 3"/>');
      }
      partsT.push('<text x="120" y="' + (svgHT - 6) + '" font-size="11" fill="#64748b">' + esc(st.windowStartDisplay) + '</text>');
      partsT.push('<text x="' + (W - 20) + '" y="' + (svgHT - 6) + '" text-anchor="end" font-size="11" fill="#64748b">' + esc(st.windowEndDisplay) + '</text>');

      st.tracks.forEach(function(tr, idx) {
        var y = 14 + idx * 32;
        partsT.push('<text x="112" y="' + (y + 14) + '" text-anchor="end" font-size="11" font-weight="600" fill="#1e293b">' + esc(truncText(tr.equipment, 14)) + '</text>');
        partsT.push('<rect x="120" y="' + y + '" width="' + (W - 140) + '" height="20" rx="4" fill="#f1f5f9"/>');
        tr.segments.forEach(function(seg) {
          var sx = 120 + (seg.startPct / 100) * (W - 140);
          var sw = Math.max(1.5, (seg.widthPct / 100) * (W - 140));
          partsT.push('<rect x="' + sx.toFixed(1) + '" y="' + (y + 2) + '" width="' + sw.toFixed(1) + '" height="16" rx="2" fill="' + esc(seg.color) + '" fill-opacity="' + (seg.isGap ? '0.65' : '0.92') + '"><title>' + esc(tr.equipment + ' [' + seg.state + ']: ' + seg.startDisplay + ' ~ ' + seg.endDisplay + ' (' + seg.durationDisplay + ')') + '</title></rect>');
        });
      });

      if (st.asOfPct !== undefined) {
        var ax = 120 + (st.asOfPct / 100) * (W - 140);
        partsT.push('<line x1="' + ax.toFixed(1) + '" y1="8" x2="' + ax.toFixed(1) + '" y2="' + (svgHT - 20) + '" stroke="#0f172a" stroke-dasharray="4 3" stroke-width="1.5"/>');
        partsT.push('<text x="' + (ax + 4).toFixed(1) + '" y="16" font-size="11" fill="#0f172a">as_of ' + esc(st.asOfDisplay || '') + '</text>');
      }

      var infoT = '<span>时间窗 ' + esc(st.windowStartDisplay) + ' ~ ' + esc(st.windowEndDisplay) + '</span><span>' + st.tracks.length + ' 台设备轨道</span>';
      var legT = legendHtml([
        { name: '运行', color: '#16A34A' },
        { name: '换型/预警', color: '#D97706' },
        { name: '停机/故障', color: '#DC2626' },
        { name: '计划停机', color: '#0EA5E9' },
        { name: '未知', color: '#94A3B8' }
      ]);
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + svgHT + '">' + partsT.join('') + '</svg>', info: infoT, legend: legT, notes: st.notes };
    }

    if (p === 'correlation_matrix') {
      var cm = (cfg.analysis && cfg.analysis.preset && cfg.analysis.preset.preset === 'correlation_matrix')
        ? cfg.analysis.preset
        : __stats.buildCorrelationMatrix(cfg.data, cfg.xKey, cfg.labelKey, cfg.series, cfg.thresholds, cfg.meta);
      if (!cm.rowLabels.length) return { html: '<div class="apw-empty">暂无相关矩阵数据</div>', notes: cm.notes };

      var corrStyle = function(val) {
        if (val === null || !isFinite(val)) return 'background:#f8fafc;color:#94a3b8;';
        var abs = Math.min(1, Math.abs(val));
        if (val >= 0) {
          var aPos = (0.08 + abs * 0.72).toFixed(2);
          return 'background:rgba(220,38,38,' + aPos + ');color:' + (abs > 0.58 ? '#fff' : '#0f172a') + ';';
        }
        var aNeg = (0.08 + abs * 0.72).toFixed(2);
        return 'background:rgba(37,99,235,' + aNeg + ');color:' + (abs > 0.58 ? '#fff' : '#0f172a') + ';';
      };

      var tbl = '<div class="apw-tbl-wrap"><table class="apw-tbl"><thead><tr><th>Pearson r</th>' +
        cm.colLabels.map(function(c) { return '<th style="text-align:center">' + esc(c) + '</th>'; }).join('') +
        '</tr></thead><tbody>';
      cm.rowLabels.forEach(function(rl, rIdx) {
        tbl += '<tr><th>' + esc(rl) + '</th>';
        cm.colLabels.forEach(function(cl, cIdx) {
          var val = cm.cells[rIdx] ? cm.cells[rIdx][cIdx] : null;
          var nVal = cm.counts[rIdx] ? cm.counts[rIdx][cIdx] : null;
          var stVal = cm.statuses[rIdx] ? cm.statuses[rIdx][cIdx] : '';
          var tip = rl + ' × ' + cl + ': ' + (val !== null ? 'r=' + val : '不可用(' + stVal + ')') + (nVal !== null ? ', n=' + nVal + ', Pearson' : '');
          tbl += '<td title="' + esc(tip) + '" style="' + corrStyle(val) + 'text-align:center;font-weight:600">' +
            (val !== null ? esc(fmtNum(val, 2)) : '不可用') +
            (nVal !== null ? '<div style="font-size:11px;opacity:0.82;font-weight:400">n=' + nVal + '</div>' : '') +
            '</td>';
        });
        tbl += '</tr>';
      });
      tbl += '</tbody></table></div>';
      var infoC = '<span>方法: Pearson · 固定色阶 [-1, +1] (0 为中心)</span><span>负相关(蓝) ↔ 0(白) ↔ 正相关(红)</span>';
      return { html: tbl, info: infoC, notes: cm.notes };
    }

    return null;
  }

  function renderCartesianChart(cfg) {
    var W = cfg.width, H = cfg.height, pad = { t: 10, r: 10, b: 20, l: 44 };
    var plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
    // 纵轴确定后再定左边距，绘图区宽度随之更新
    function fitAxis(axis) { pad.l = axisPadL(axis); plotW = W - pad.l - pad.r; return axis; }
    var rows = cfg.data, xKey = cfg.xKey, series = cfg.series, t = cfg.chartType;
    var unit = cfg.thresholds.unit || '';

    if (t === 'horizontal_bar' || t === 'funnel') {
      var s0 = series[0];
      var list = rows.map(function(r, idx) {
        return { label: String(r[xKey] || ('#' + (idx + 1))), val: toFinite(r[s0.dataKey]) || 0 };
      });
      var maxV = Math.max.apply(null, list.map(function(x) { return x.val; }).concat([1]));
      var minV = t === 'horizontal_bar' ? Math.min.apply(null, list.map(function(x) { return x.val; }).concat([0])) : 0;
      var valTexts = list.map(function(item, i) {
        var conv = t === 'funnel' && i > 0 && list[i - 1].val > 0 ? ' (' + Math.round((item.val / list[i - 1].val) * 100) + '%)' : '';
        return fmtNum(item.val) + unit + conv;
      });
      var labX = Math.min(150, Math.floor(W * 0.36), Math.max(36, Math.ceil(maxTextW(list.map(function(x) { return x.label; }))) + 10));
      var barW = Math.max(40, W - labX - Math.ceil(maxTextW(valTexts)) - 14);
      var rowH = 24, svgH = list.length * rowH + 8;
      var zeroX = labX + ((0 - minV) / (maxV - minV)) * barW;
      var elems = [];
      list.forEach(function(item, i) {
        var y = 4 + i * rowH;
        // 长度与数值成正比；0 就不画条，非零至少 2px 以便看见
        var bw = item.val === 0 ? 0 : Math.max(2, (Math.abs(item.val) / (maxV - minV)) * barW);
        var bx = t === 'funnel' ? labX + (barW - bw) / 2 : (item.val < 0 ? zeroX - bw : zeroX);
        elems.push('<text x="' + (labX - 8) + '" y="' + (y + 15) + '" text-anchor="end" font-size="11" fill="#334155">' + esc(fitText(item.label, labX - 10)) + '</text>');
        elems.push('<rect x="' + bx.toFixed(1) + '" y="' + (y + 3) + '" width="' + bw.toFixed(1) + '" height="17" rx="3" fill="' + esc(PALETTE[t === 'funnel' ? i % PALETTE.length : 0]) + '" fill-opacity="0.88"><title>' + esc(item.label + ': ' + valTexts[i]) + '</title></rect>');
        elems.push('<text x="' + (Math.max(bx + bw, zeroX) + 6).toFixed(1) + '" y="' + (y + 15) + '" font-size="11" fill="#0f172a" font-weight="600">' + esc(valTexts[i]) + '</text>');
      });
      var bars = '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + svgH + '">' + elems.join('') + '</svg>';
      if (t === 'horizontal_bar' && list.length > 12) {
        var peak = list.reduce(function(a, b) { return b.val > a.val ? b : a; });
        return { info: '<span>共 ' + list.length + ' 项' + (peak.val > 0 ? ' · 最大项 ' + esc(peak.label + '（' + fmtNum(peak.val) + unit + '）') : '') + '</span>',
          html: '<div tabindex="0" role="region" aria-label="横条图" style="max-height:320px;overflow:auto">' + bars + '</div>' };
      }
      return { svg: bars };
    }

    if (t === 'pie') {
      var s0p = series[0];
      var items = rows.map(function(r, i) { return { label: String(r[xKey] || ('项' + (i + 1))), val: Math.max(0, toFinite(r[s0p.dataKey]) || 0), color: PALETTE[i % PALETTE.length] }; });
      var sum = items.reduce(function(a, b) { return a + b.val; }, 0) || 1;
      var R = Math.min(92, H * 0.42, W * 0.24), legW = Math.min(190, W - 2 * R - 40);
      var cx = Math.max(R + 6, (W - 2 * R - 24 - legW) / 2 + R), cy = H / 2, legX = cx + R + 24, rIn = R * 0.56, angle = -Math.PI / 2;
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
        var gap = Math.min(22, (H - 8) / Math.min(8, items.length)), ly = H / 2 + (idx - (Math.min(8, items.length) - 1) / 2) * gap - 5;
        return '<rect x="' + legX.toFixed(1) + '" y="' + ly.toFixed(1) + '" width="10" height="10" rx="2" fill="' + esc(it.color) + '"/><text x="' + (legX + 16).toFixed(1) + '" y="' + (ly + 9).toFixed(1) + '" font-size="11" fill="#334155">' + esc(truncText(it.label, Math.max(3, Math.min(14, Math.floor((legW - 66) / 11)))) + ' · ' + fmtNum((it.val / sum) * 100, 1) + '%') + '</text>';
      }).join('');
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + arcs.join('') + '<text x="' + cx + '" y="' + (cy + 4) + '" text-anchor="middle" font-size="12" font-weight="700" fill="#0f172a">' + esc(fmtNum(sum) + unit) + '</text>' + legRight + '</svg>' };
    }

    if (t === 'radar') {
      var cxR = W / 2, cyR = H / 2, rad = Math.min(92, H * 0.37), nDim = Math.max(3, rows.length);
      var allVals = [];
      rows.forEach(function(r) { series.forEach(function(s) { var v = toFinite(r[s.dataKey]); if (v !== null) allVals.push(v); }); });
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
        rings.push('<text x="' + lx.toFixed(1) + '" y="' + (ly + 3).toFixed(1) + '" text-anchor="middle" font-size="11" fill="#475569">' + esc(truncText(rows[k2] ? rows[k2][xKey] : '', 10)) + '</text>');
      }
      series.forEach(function(s) {
        var pts2 = [];
        for (var k3 = 0; k3 < nDim; k3++) {
          var v = rows[k3] ? Math.max(0, toFinite(rows[k3][s.dataKey]) || 0) : 0;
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
      var qa = t === 'quadrant'
        ? __stats.analyzeQuadrantData(rows, xKey, sx.dataKey, cfg.labelKey, cfg.thresholds)
        : null;
      var ptsQ = qa
        ? qa.points.map(function(pt) { return { x: pt.x, y: pt.y, name: pt.label, quadrant: pt.quadrant }; })
        : rows.map(function(r, idx) {
            var xv = toFinite(r[xKey]), yv = toFinite(r[sx.dataKey]);
            if (xv === null || yv === null) return null;
            return { x: xv, y: yv, name: cfg.labelKey ? String(r[cfg.labelKey] || '') : ('#' + (idx + 1)) };
          }).filter(Boolean);
      if (!ptsQ.length) return { html: '<div class="apw-empty">暂无有效二维数值点</div>' };
      var xs = ptsQ.map(function(p) { return p.x; }), ys = ptsQ.map(function(p) { return p.y; });
      var xr = niceAxis(Math.min.apply(null, xs), Math.max.apply(null, xs));
      var yr = fitAxis(niceAxis(Math.min.apply(null, ys), Math.max.apply(null, ys)));
      var g = [svgGridAxes(W, H, pad, [], yr)];
      xr.ticks.forEach(function(tk) {
        var gx = pad.l + ((tk.value - xr.min) / (xr.max - xr.min)) * plotW;
        g.push('<text x="' + gx.toFixed(1) + '" y="' + (H - pad.b + 14) + '" text-anchor="middle" font-size="11" fill="#64748b">' + esc(tk.text) + '</text>');
      });
      if (qa) {
        var qx = pad.l + ((qa.xMid - xr.min) / Math.max(1e-6, xr.max - xr.min)) * plotW;
        var qy = pad.t + plotH - ((qa.yMid - yr.min) / Math.max(1e-6, yr.max - yr.min)) * plotH;
        g.push('<line x1="' + qx.toFixed(1) + '" y1="' + pad.t + '" x2="' + qx.toFixed(1) + '" y2="' + (H - pad.b) + '" stroke="#64748b" stroke-dasharray="4 4"/>');
        g.push('<line x1="' + pad.l + '" y1="' + qy.toFixed(1) + '" x2="' + (W - pad.r) + '" y2="' + qy.toFixed(1) + '" stroke="#64748b" stroke-dasharray="4 4"/>');
      }
      ptsQ.forEach(function(p) {
        var cxP = pad.l + ((p.x - xr.min) / Math.max(1e-6, xr.max - xr.min)) * plotW;
        var cyP = pad.t + plotH - ((p.y - yr.min) / Math.max(1e-6, yr.max - yr.min)) * plotH;
        var col = qa ? (p.quadrant === 'q1' ? '#1D4ED8' : p.quadrant === 'q2' ? '#D97706' : p.quadrant === 'q3' ? '#64748B' : '#16A34A') : sx.color;
        g.push('<circle cx="' + cxP.toFixed(1) + '" cy="' + cyP.toFixed(1) + '" r="5" fill="' + col + '" fill-opacity="0.85" stroke="#fff" stroke-width="1"><title>' + esc(p.name + ' (' + fmtNum(p.x) + ', ' + fmtNum(p.y) + ')') + '</title></circle>');
      });
      return {
        svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + g.join('') + '</svg>',
        info: qa ? '<span>基准线 X=' + fmtNum(qa.xMid) + ' · Y=' + fmtNum(qa.yMid) + '</span><span>右上 ' + qa.counts.q1 + ' · 左上 ' + qa.counts.q2 + ' · 左下 ' + qa.counts.q3 + ' · 右下 ' + qa.counts.q4 + '</span>' : ''
      };
    }

    var xLabels = rows.map(function(r, idx) { return String(r[xKey] || ('#' + (idx + 1))); });
    var vals = [];
    rows.forEach(function(r) {
      if (t === 'stacked_bar') {
        // 正负分开累加：正值向上叠、负值向下叠
        var posSum = 0, negSum = 0;
        series.forEach(function(s) { var sv = toFinite(r[s.dataKey]); if (sv > 0) posSum += sv; else if (sv < 0) negSum += sv; });
        vals.push(posSum, negSum);
      } else {
        series.forEach(function(s) { var v = toFinite(r[s.dataKey]); if (v !== null) vals.push(v); });
      }
    });
    // 始终包含 0：柱长与数值成正比
    var yr2 = fitAxis(niceAxis(Math.min.apply(null, vals.concat([0])), Math.max.apply(null, vals.concat([0]))));
    // 组合图的折线共用右轴，右轴刻度必须画出来，否则会被当成左轴读数
    var axisLine = null;
    if (t === 'combo' && series.length > 1) {
      var lVals = [];
      rows.forEach(function(r) { series.slice(1).forEach(function(s) { var v = toFinite(r[s.dataKey]); if (v !== null) lVals.push(v); }); });
      if (lVals.length) {
        axisLine = niceAxis(Math.min.apply(null, lVals), Math.max.apply(null, lVals));
        pad.r = axisPadL(axisLine);
        plotW = W - pad.l - pad.r;
      }
    }
    var mapY2 = function(v) { return pad.t + plotH - ((v - yr2.min) / (yr2.max - yr2.min)) * plotH; };
    var zeroY = mapY2(0);
    var parts = [svgGridAxes(W, H, pad, xLabels, yr2)];
    if (axisLine) axisLine.ticks.forEach(function(tk) {
      var ry = pad.t + plotH - ((tk.value - axisLine.min) / (axisLine.max - axisLine.min)) * plotH;
      parts.push('<text x="' + (W - pad.r + 6) + '" y="' + (ry + 3).toFixed(1) + '" font-size="11" fill="' + esc(series[1].color) + '">' + esc(tk.text) + '</text>');
    });
    var slotW = plotW / Math.max(1, rows.length);

    if (t === 'bar' || t === 'stacked_bar' || t === 'combo') {
      var barSeries = t === 'combo' ? [series[0]] : series;
      rows.forEach(function(r, ri) {
        var posY = zeroY, negY = zeroY;
        barSeries.forEach(function(s, si) {
          var v = toFinite(r[s.dataKey]);
          if (v === null) return;
          var bh = Math.abs(mapY2(v) - zeroY);
          if (t === 'stacked_bar') {
            var bwS = Math.min(34, slotW * 0.62);
            var bxS = pad.l + ri * slotW + (slotW - bwS) / 2;
            var stackY = v >= 0 ? (posY -= bh) : negY;
            if (v < 0) negY += bh;
            parts.push('<rect x="' + bxS.toFixed(1) + '" y="' + stackY.toFixed(1) + '" width="' + bwS.toFixed(1) + '" height="' + bh.toFixed(1) + '" fill="' + esc(s.color) + '"><title>' + esc(xLabels[ri] + ' · ' + s.name + ': ' + fmtNum(v) + unit) + '</title></rect>');
          } else {
            var bw = Math.min(28, (slotW * 0.68) / Math.max(1, barSeries.length));
            var bx = pad.l + ri * slotW + (slotW - bw * barSeries.length) / 2 + si * bw;
            var by = v >= 0 ? zeroY - bh : zeroY;
            parts.push('<rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="3" fill="' + esc(s.color) + '"><title>' + esc(xLabels[ri] + ' · ' + s.name + ': ' + fmtNum(v) + unit) + '</title></rect>');
          }
        });
      });
    }

    if (t === 'line' || t === 'area' || (t === 'combo' && series.length > 1)) {
      var lineList = t === 'combo' ? series.slice(1) : series;
      lineList.forEach(function(s) {
        var r2 = axisLine || yr2;
        var poly = [];
        rows.forEach(function(r, ri) {
          var v = toFinite(r[s.dataKey]);
          if (v === null) return;
          var cxL = pad.l + (ri + 0.5) * slotW;
          var cyL = pad.t + plotH - ((v - r2.min) / Math.max(1e-6, r2.max - r2.min)) * plotH;
          poly.push({ pt: cxL.toFixed(1) + ',' + cyL.toFixed(1), x: cxL, y: cyL, ri: ri, val: v });
        });
        var polyStr = poly.map(function(p) { return p.pt; });
        if (t === 'area' && polyStr.length > 1) {
          var firstX = poly[0].x.toFixed(1), lastX = poly[poly.length - 1].x.toFixed(1);
          var baseY = zeroY.toFixed(1);
          parts.push('<polygon points="' + firstX + ',' + baseY + ' ' + polyStr.join(' ') + ' ' + lastX + ',' + baseY + '" fill="' + esc(s.color) + '" fill-opacity="0.14"/>');
        }
        if (polyStr.length > 0) parts.push('<polyline fill="none" stroke="' + esc(s.color) + '" stroke-width="2" points="' + polyStr.join(' ') + '"/>');
        poly.forEach(function(p) {
          parts.push('<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="3.5" fill="' + esc(s.color) + '" stroke="#fff" stroke-width="1"><title>' + esc(xLabels[p.ri] + ' · ' + s.name + ': ' + fmtNum(p.val)) + '</title></circle>');
        });
      });
    }
    return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + parts.join('') + '</svg>', legend: legendHtml(axisLine ? series.map(function(s, i) { return { name: s.name + (i ? '（右轴）' : '（左轴）'), color: s.color }; }) : series) };
  }

  function renderManufacturingChart(cfg) {
    var t = cfg.chartType, rows = cfg.data, xKey = cfg.xKey, series = cfg.series, th = cfg.thresholds || {}, unit = th.unit || '';
    var W = cfg.width, H = cfg.height, pad = { t: 10, r: 10, b: 20, l: 44 };
    var plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
    // 纵轴确定后再定左边距，绘图区宽度随之更新
    function fitAxis(axis) { pad.l = axisPadL(axis); plotW = W - pad.l - pad.r; return axis; }
    var s0 = series[0];
    var dimField = cfg.labelKey || xKey;

    if (t === 'pareto') {
      var pRows = __stats.buildParetoRows(rows, dimField, s0.dataKey);
      var total = pRows.reduce(function(a, b) { return a + b.value; }, 0) || 1;
      var maxV = Math.max.apply(null, pRows.map(function(x) { return x.value; }).concat([1]));
      pad.r = 34; // 右侧留给 80% 标注
      var axisPa = fitAxis(niceAxis(0, maxV));
      var parts = [svgGridAxes(W, H, pad, pRows.map(function(x) { return x.label; }), axisPa)];
      var y80 = pad.t + plotH * 0.2;
      parts.push('<line x1="' + pad.l + '" y1="' + y80.toFixed(1) + '" x2="' + (W - pad.r) + '" y2="' + y80.toFixed(1) + '" stroke="#dc2626" stroke-dasharray="4 3"/>');
      parts.push('<text x="' + (W - pad.r + 4) + '" y="' + (y80 + 3).toFixed(1) + '" font-size="11" fill="#dc2626">80%</text>');
      var slot = plotW / Math.max(1, pRows.length), linePts = [];
      pRows.forEach(function(it, i) {
        var bw = Math.min(34, slot * 0.62), bx = pad.l + i * slot + (slot - bw) / 2;
        var bh = (it.value / axisPa.max) * plotH, by = pad.t + plotH - bh;
        parts.push('<rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="3" fill="' + (it.cumPct <= 80.5 ? '#1D4ED8' : '#94A3B8') + '"><title>' + esc(it.label + ': ' + fmtNum(it.value) + unit + ' (累计 ' + fmtNum(it.cumPct, 1) + '%)') + '</title></rect>');
        linePts.push((pad.l + (i + 0.5) * slot).toFixed(1) + ',' + (pad.t + plotH - (it.cumPct / 100) * plotH).toFixed(1));
      });
      parts.push('<polyline fill="none" stroke="#D97706" stroke-width="2" points="' + linePts.join(' ') + '"/>');
      var top80 = pRows.filter(function(x) { return x.cumPct <= 80.5; }).length || 1;
      return {
        svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + parts.join('') + '</svg>',
        info: '<span>总计 ' + fmtNum(total) + unit + '</span><span>前 ' + top80 + ' 项累计占 80% 主因</span>'
      };
    }

    if (t === 'waterfall') {
      var wf = __stats.buildWaterfallRows(rows, dimField, s0.dataKey);
      var minW = Math.min.apply(null, wf.rows.map(function(x) { return x.base; }).concat([0]));
      var maxW = Math.max.apply(null, wf.rows.map(function(x) { return x.base + x.magnitude; }).concat([1]));
      var yrW = fitAxis(niceAxis(minW, maxW));
      var spanW = Math.max(1e-6, yrW.max - yrW.min);
      var partsW = [svgGridAxes(W, H, pad, wf.rows.map(function(x) { return x.label; }), yrW)];
      var slotW = plotW / Math.max(1, wf.rows.length);
      wf.rows.forEach(function(w, i) {
        var bw = Math.min(36, slotW * 0.62), bx = pad.l + i * slotW + (slotW - bw) / 2;
        var yTop = pad.t + plotH - (((w.base + w.magnitude) - yrW.min) / spanW) * plotH;
        var bh = Math.max(2, (w.magnitude / spanW) * plotH);
        var fill = w.kind === 'start' ? '#1D4ED8' : w.kind === 'total' ? '#0f172a' : w.kind === 'positive' ? '#16A34A' : '#DC2626';
        partsW.push('<rect x="' + bx.toFixed(1) + '" y="' + yTop.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="3" fill="' + fill + '"><title>' + esc(w.label + ': ' + fmtNum(w.delta) + unit) + '</title></rect>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + partsW.join('') + '</svg>', info: '<span>净结果 ' + fmtNum(wf.netTotal) + unit + '</span>' };
    }

    if (t === 'spc_control') {
      var spc = __stats.analyzeSpcSeries(rows, dimField, s0.dataKey, th, cfg.meta, cfg.analysis);
      if (spc.status === 'empty' || !spc.points.length) {
        return { html: '<div class="apw-empty">暂无有效 SPC 样本数据</div>', notes: spc.notes };
      }
      var effSigma = spc.sigma > 0 ? spc.sigma : Math.max(Math.abs(spc.ucl - spc.lcl) / 6, 1);
      var valsS = spc.points.map(function(p) { return p.value; });
      var yMin = Math.min.apply(null, valsS.concat([spc.lcl])) - effSigma * 0.4;
      var yMax = Math.max.apply(null, valsS.concat([spc.ucl])) + effSigma * 0.4;
      if (yMax <= yMin) { yMin -= 1; yMax += 1; }
      pad.r = Math.ceil(maxTextW(['UCL ' + fmtNum(spc.ucl), 'CL ' + fmtNum(spc.cl), 'LCL ' + fmtNum(spc.lcl)])) + 6;
      var axisS = fitAxis(niceAxis(yMin, yMax));
      yMin = axisS.min; yMax = axisS.max;
      var partsS = [svgGridAxes(W, H, pad, spc.points.map(function(p) { return p.label; }), axisS)];
      var mapY = function(v) { return pad.t + plotH - ((v - yMin) / Math.max(1e-6, yMax - yMin)) * plotH; };
      [[spc.ucl, '#dc2626', 'UCL ' + fmtNum(spc.ucl)], [spc.cl, '#16a34a', 'CL ' + fmtNum(spc.cl)], [spc.lcl, '#dc2626', 'LCL ' + fmtNum(spc.lcl)]].forEach(function(ref) {
        var ry = mapY(ref[0]);
        partsS.push('<line x1="' + pad.l + '" y1="' + ry.toFixed(1) + '" x2="' + (W - pad.r) + '" y2="' + ry.toFixed(1) + '" stroke="' + ref[1] + '" stroke-dasharray="4 3"/>');
        partsS.push('<text x="' + (W - pad.r + 3) + '" y="' + (ry + 3).toFixed(1) + '" font-size="11" fill="' + ref[1] + '">' + esc(ref[2]) + '</text>');
      });
      var ptsS = [], slotS = plotW / Math.max(1, spc.points.length);
      spc.points.forEach(function(pt, i) { ptsS.push((pad.l + (i + 0.5) * slotS).toFixed(1) + ',' + mapY(pt.value).toFixed(1)); });
      partsS.push('<polyline fill="none" stroke="#1D4ED8" stroke-width="1.8" points="' + ptsS.join(' ') + '"/>');
      spc.points.forEach(function(pt, i) {
        var xy = ptsS[i].split(',');
        var dotCol = pt.outOfControl ? '#dc2626' : (pt.runRule7 ? '#d97706' : '#1D4ED8');
        var dotR = (pt.outOfControl || pt.runRule7) ? 4.5 : 3;
        var tip = pt.label + ': ' + fmtNum(pt.value, 3) + unit + (pt.outOfControl ? ' [超限]' : '') + (pt.runRule7 ? ' [连续7点同侧偏移]' : '');
        partsS.push('<circle cx="' + xy[0] + '" cy="' + xy[1] + '" r="' + dotR + '" fill="' + dotCol + '"><title>' + esc(tip) + '</title></circle>');
      });
      var spcStatusText = spc.status === 'insufficient_data'
        ? '样本不足 (n=' + spc.validCount + ')'
        : spc.outOfControlCount > 0
          ? '超限点数 ' + spc.outOfControlCount + (spc.runRule7Count > 0 ? ' · 连续 7 点同侧偏移预警 (' + spc.runRule7Count + '点)' : '')
          : spc.runRule7Count > 0
            ? '超限点数 0 · 连续 7 点同侧偏移预警 (' + spc.runRule7Count + '点)'
            : '超限点数 0 · 过程受控';
      var sampleStr = 'n=' + spc.validCount + (spc.truncatedForDisplay ? ' (展示 ' + spc.displayedCount + ')' : '');
      return {
        svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + partsS.join('') + '</svg>',
        info: '<span>CL=' + fmtNum(spc.cl) + ' · UCL=' + fmtNum(spc.ucl) + ' · LCL=' + fmtNum(spc.lcl) + ' · ' + esc(sampleStr) + '</span><span>' + esc(spcStatusText) + '</span>',
        notes: spc.notes
      };
    }

    if (t === 'heatmap') {
      var hm = __stats.buildHeatmapMatrix(rows, xKey, cfg.labelKey, series);
      var spanH = hm.max - hm.min;
      var tbl = '<div class="apw-tbl-wrap"><table class="apw-tbl"><thead><tr><th></th>' + hm.colLabels.map(function(c) { return '<th>' + esc(c) + '</th>'; }).join('') + '</tr></thead><tbody>';
      hm.rowLabels.forEach(function(rl, rIdx) {
        tbl += '<tr><th>' + esc(rl) + '</th>';
        hm.colLabels.forEach(function(_ck, cIdx) {
          var v = hm.cells[rIdx] ? hm.cells[rIdx][cIdx] : null;
          var ratio = v !== null && spanH > 0 ? (v - hm.min) / spanH : (v !== null ? 0.5 : 0);
          var alpha = (0.1 + ratio * 0.72).toFixed(2);
          tbl += '<td style="background:' + (v === null ? '#f8fafc' : 'rgba(37,99,235,' + alpha + ')') + ';color:' + (v === null ? '#94a3b8' : (ratio > 0.55 ? '#fff' : '#0f172a')) + ';text-align:center;font-weight:600">' + (v !== null ? esc(fmtNum(v) + unit) : '—') + '</td>';
        });
        tbl += '</tr>';
      });
      return { html: tbl + '</tbody></table></div>' };
    }

    if (t === 'gauge') {
      var gItems = __stats.buildGaugeItems(rows, xKey, cfg.labelKey, series, th);
      if (gItems.length === 1) {
        var gi = gItems[0];
        var endA = Math.PI + (gi.pct / 100) * Math.PI, rG = 78, cxG = W / 2, cyG = 92;
        var ex = cxG + rG * Math.cos(endA), ey = cyG + rG * Math.sin(endA);
        var colorG = gi.status === 'good' ? '#16A34A' : gi.status === 'warn' ? '#D97706' : '#DC2626';
        var svgG = '<svg class="apw-svg" viewBox="0 0 ' + W + ' 108">' +
          '<path d="M ' + (cxG - rG) + ' ' + cyG + ' A ' + rG + ' ' + rG + ' 0 0 1 ' + (cxG + rG) + ' ' + cyG + '" fill="none" stroke="#e2e8f0" stroke-width="14" stroke-linecap="round"/>' +
          '<path d="M ' + (cxG - rG) + ' ' + cyG + ' A ' + rG + ' ' + rG + ' 0 0 1 ' + ex.toFixed(1) + ' ' + ey.toFixed(1) + '" fill="none" stroke="' + colorG + '" stroke-width="14" stroke-linecap="round"/>' +
          '<text x="' + cxG + '" y="' + (cyG - 14) + '" text-anchor="middle" font-size="22" font-weight="700" fill="#0f172a">' + esc(fmtNum(gi.value) + (gi.unit || '')) + '</text>' +
          '<text x="' + cxG + '" y="' + (cyG + 8) + '" text-anchor="middle" font-size="11" fill="#64748b">' + esc(gi.label) + (gi.target !== undefined ? ' · 目标 ' + fmtNum(gi.target) + (gi.unit || '') : '') + '</text></svg>';
        return { svg: svgG };
      }
      var rowsHtml = gItems.map(function(it) {
        var col = it.status === 'good' ? '#16A34A' : it.status === 'warn' ? '#D97706' : '#DC2626';
        return '<div style="margin-bottom:8px"><div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:3px"><span>' + esc(it.label) + '</span><strong>' + esc(fmtNum(it.value) + (it.unit || '')) + '</strong></div><div style="height:10px;background:#f1f5f9;border-radius:5px;position:relative;overflow:hidden"><div style="height:100%;width:' + it.pct + '%;background:' + col + ';border-radius:5px"></div></div></div>';
      }).join('');
      return { html: rowsHtml };
    }

    if (t === 'yamazumi') {
      var yam = __stats.buildYamazumiData(rows, xKey, series, th);
      var takt = yam.taktTime;
      if (takt !== undefined) pad.r = Math.ceil(textW('Takt ' + fmtNum(takt))) + 6;
      var axisY = fitAxis(niceAxis(0, Math.max(yam.bottleneckValue, takt !== undefined ? takt : 0, 1)));
      var yMaxY = axisY.max;
      var partsY = [svgGridAxes(W, H, pad, yam.stations.map(function(x) { return x.label; }), axisY)];
      var slotY = plotW / Math.max(1, rows.length);
      rows.forEach(function(r, ri) {
        var sy = pad.t + plotH, bw = Math.min(36, slotY * 0.62), bx = pad.l + ri * slotY + (slotY - bw) / 2;
        series.forEach(function(s) {
          var v = Math.max(0, toFinite(r[s.dataKey]) || 0), bh = (v / yMaxY) * plotH;
          sy -= bh;
          partsY.push('<rect x="' + bx.toFixed(1) + '" y="' + sy.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" fill="' + esc(s.color) + '"><title>' + esc(yam.stations[ri].label + ' · ' + s.name + ': ' + fmtNum(v) + unit) + '</title></rect>');
        });
      });
      if (takt !== undefined) {
        var ty = pad.t + plotH - (takt / yMaxY) * plotH;
        partsY.push('<line x1="' + pad.l + '" y1="' + ty.toFixed(1) + '" x2="' + (W - pad.r) + '" y2="' + ty.toFixed(1) + '" stroke="#dc2626" stroke-dasharray="5 3" stroke-width="1.5"/>');
        partsY.push('<text x="' + (W - pad.r + 3) + '" y="' + (ty + 3).toFixed(1) + '" font-size="11" fill="#dc2626">Takt ' + fmtNum(takt) + '</text>');
      }
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + partsY.join('') + '</svg>', legend: legendHtml(series), info: '<span>线平衡率 LOB ' + fmtNum(yam.lineBalanceRate, 1) + '%</span><span>瓶颈工位 ' + esc(yam.bottleneckStation) + ' (' + fmtNum(yam.bottleneckValue) + unit + ')</span>' };
    }

    if (t === 'histogram') {
      var hist = __stats.buildHistogramAnalysis(rows, xKey, s0.dataKey, s0.name, th, cfg.meta, cfg.analysis);
      if (hist.status === 'empty' || !hist.bins.length) {
        return { html: '<div class="apw-empty">暂无直方图有效样本</div>', notes: hist.notes };
      }
      var infoH = hist.isPreBinned
        ? '<span>已分箱直方图 · 样本总数 N=' + fmtNum(hist.sampleCount, 0) + '</span><span>Cp/Cpk 不可用</span>'
        : '<span>样本 N=' + hist.sampleCount + (hist.mean !== undefined ? ' · 均值 ' + fmtNum(hist.mean, 2) : '') + (hist.sigma !== undefined ? ' · σ ' + fmtNum(hist.sigma, 3) : '') + '</span>' +
          (hist.cpk !== undefined ? '<span>' + (hist.cp !== undefined ? 'Cp ' + fmtNum(hist.cp, 2) + ' · ' : '') + 'Cpk ' + fmtNum(hist.cpk, 2) + '</span>' : '<span>Cpk 不可用</span>');
      var maxC = Math.max.apply(null, hist.bins.map(function(b) { return b.count; }).concat([1]));
      var axisH = fitAxis(niceAxis(0, maxC, true)); // 频数只有整数刻度
      var partsH = [svgGridAxes(W, H, pad, hist.bins.map(function(b) { return b.label; }), axisH)];
      var slotH = plotW / Math.max(1, hist.bins.length);
      hist.bins.forEach(function(b, i) {
        var bw = Math.min(48, slotH * 0.86), bx = pad.l + i * slotH + (slotH - bw) / 2, bh = (b.count / axisH.max) * plotH;
        partsH.push('<rect x="' + bx.toFixed(1) + '" y="' + (pad.t + plotH - bh).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="2" fill="' + (b.outOfSpec ? '#DC2626' : '#1D4ED8') + '" fill-opacity="0.85"><title>' + esc(b.label + ': ' + b.count + (b.outOfSpec ? ' [超规格限]' : '')) + '</title></rect>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + partsH.join('') + '</svg>', info: infoH, notes: hist.notes };
    }

    if (t === 'dumbbell') {
      var db = __stats.buildDumbbellRows(rows, dimField, series, th);
      if (!db.rows.length) return { html: '<div class="apw-empty">暂无改善前后对比数据</div>' };
      var spanD = Math.max(1e-6, db.max - db.min);
      var svgHD = Math.max(120, db.rows.length * 30 + 24), elemsD = [];
      db.rows.forEach(function(d, i) {
        var y = 18 + i * 30;
        var x1 = 130 + ((d.before - db.min) / spanD) * (W - 220);
        var x2 = 130 + ((d.after - db.min) / spanD) * (W - 220);
        elemsD.push('<text x="122" y="' + (y + 4) + '" text-anchor="end" font-size="11" fill="#334155">' + esc(truncText(d.label, 14)) + '</text>');
        elemsD.push('<line x1="' + x1.toFixed(1) + '" y1="' + y + '" x2="' + x2.toFixed(1) + '" y2="' + y + '" stroke="#94a3b8" stroke-width="2.5"/>');
        elemsD.push('<circle cx="' + x1.toFixed(1) + '" cy="' + y + '" r="5" fill="#94A3B8"><title>' + esc(db.beforeName + ': ' + fmtNum(d.before) + unit) + '</title></circle>');
        elemsD.push('<circle cx="' + x2.toFixed(1) + '" cy="' + y + '" r="5.5" fill="#1D4ED8"><title>' + esc(db.afterName + ': ' + fmtNum(d.after) + unit) + '</title></circle>');
        elemsD.push('<text x="' + (Math.max(x1, x2) + 9).toFixed(1) + '" y="' + (y + 4) + '" font-size="11" fill="#475569">' + esc(fmtNum(d.delta) + unit) + '</text>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + svgHD + '">' + elemsD.join('') + '</svg>' };
    }

    if (t === 'boxplot') {
      var bx = __stats.buildBoxplotGroups(rows, dimField, series, cfg.analysis);
      if (!bx.groups.length) return { html: '<div class="apw-empty">暂无箱线图有效样本</div>' };
      var axisB = fitAxis(niceAxis(bx.globalMin, bx.globalMax));
      var partsB = [svgGridAxes(W, H, pad, bx.groups.map(function(g) { return g.label; }), axisB)];
      var slotB = plotW / Math.max(1, bx.groups.length);
      var spanB = axisB.max - axisB.min;
      var mapYB = function(v) { return pad.t + plotH - ((v - axisB.min) / spanB) * plotH; };
      bx.groups.forEach(function(st, i) {
        var cx = pad.l + (i + 0.5) * slotB, bw = Math.min(28, slotB * 0.5);
        partsB.push('<line x1="' + cx.toFixed(1) + '" y1="' + mapYB(st.whiskerHigh).toFixed(1) + '" x2="' + cx.toFixed(1) + '" y2="' + mapYB(st.whiskerLow).toFixed(1) + '" stroke="#64748b" stroke-width="1.5"/>');
        partsB.push('<rect x="' + (cx - bw / 2).toFixed(1) + '" y="' + mapYB(st.q3).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + Math.max(2, mapYB(st.q1) - mapYB(st.q3)).toFixed(1) + '" fill="#dbeafe" stroke="#1D4ED8" stroke-width="1.5"><title>' + esc(st.label + ' 中位=' + fmtNum(st.median) + ' IQR=[' + fmtNum(st.q1) + ',' + fmtNum(st.q3) + ']') + '</title></rect>');
        partsB.push('<line x1="' + (cx - bw / 2).toFixed(1) + '" y1="' + mapYB(st.median).toFixed(1) + '" x2="' + (cx + bw / 2).toFixed(1) + '" y2="' + mapYB(st.median).toFixed(1) + '" stroke="#1e3a8a" stroke-width="2"/>');
        (st.outliers || []).forEach(function(ov) {
          partsB.push('<circle cx="' + cx.toFixed(1) + '" cy="' + mapYB(ov).toFixed(1) + '" r="3.5" fill="#DC2626" stroke="#fff" stroke-width="1"><title>' + esc(st.label + ' 离群点: ' + fmtNum(ov) + unit) + '</title></circle>');
        });
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + partsB.join('') + '</svg>' };
    }

    if (t === 'gantt') {
      var gb = __stats.buildGanttBars(rows, xKey, cfg.labelKey, series, th);
      if (!gb.bars.length) return { html: '<div class="apw-empty">暂无甘特时间数据</div>' };
      var svgHG = Math.max(120, gb.bars.length * 28 + 30), partsG = [];
      for (var tk = 0; tk <= 4; tk++) {
        var gx = 135 + (tk / 4) * (W - 155);
        partsG.push('<line x1="' + gx.toFixed(1) + '" y1="10" x2="' + gx.toFixed(1) + '" y2="' + (svgHG - 20) + '" stroke="#e2e8f0" stroke-dasharray="3 3"/>');
      }
      partsG.push('<text x="135" y="' + (svgHG - 6) + '" font-size="11" fill="#64748b">' + esc(gb.minDisplay) + '</text>');
      partsG.push('<text x="' + (W - 20) + '" y="' + (svgHG - 6) + '" text-anchor="end" font-size="11" fill="#64748b">' + esc(gb.maxDisplay) + '</text>');
      gb.bars.forEach(function(b, i) {
        var y = 12 + i * 28, bx = 135 + (b.startPct / 100) * (W - 155), bw = Math.max(4, (b.widthPct / 100) * (W - 155));
        var stText = b.group || '';
        var col = /停机|故障|异常|超时|延误|stop|error|down/.test(stText) ? '#DC2626' : /换型|调试|预警|等待|setup|warn/.test(stText) ? '#D97706' : /运行|正常|完成|run|ok/.test(stText) ? '#16A34A' : '#1D4ED8';
        partsG.push('<text x="128" y="' + (y + 13) + '" text-anchor="end" font-size="11" fill="#334155">' + esc(truncText(b.label, 14)) + '</text>');
        partsG.push('<rect x="' + bx.toFixed(1) + '" y="' + y + '" width="' + bw.toFixed(1) + '" height="18" rx="4" fill="' + col + '"><title>' + esc(b.label + (b.group ? ' [' + b.group + ']' : '') + ': ' + b.startDisplay + ' ~ ' + b.endDisplay + ' (' + b.durationDisplay + ')') + '</title></rect>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + svgHG + '">' + partsG.join('') + '</svg>', info: '<span>时间窗 ' + esc(gb.minDisplay) + ' ~ ' + esc(gb.maxDisplay) + '</span>' };
    }

    if (t === 'treemap') {
      var tm = __stats.buildTreemapNodes(rows, xKey, cfg.labelKey, s0.dataKey);
      if (!tm.nodes.length) return { html: '<div class="apw-empty">暂无正数面积数据</div>' };
      var flatLeaves = [];
      if (tm.grouped) {
        tm.nodes.forEach(function(grp) { (grp.children || []).forEach(function(ch) { flatLeaves.push(ch); }); });
      } else {
        flatLeaves = tm.nodes;
      }
      var xCur = 4, yCur = 4, wRem = W - 8, hRem = H - 8, tiles = [];
      flatLeaves.forEach(function(it, idx) {
        var remSum = flatLeaves.slice(idx).reduce(function(a, b) { return a + b.value; }, 0);
        var frac = remSum > 0 ? Math.min(1, it.value / remSum) : 0;
        var rw, rh, rx = xCur, ry = yCur;
        if (wRem >= hRem) { rw = wRem * frac; rh = hRem; xCur += rw; wRem = Math.max(0, wRem - rw); }
        else { rw = wRem; rh = hRem * frac; yCur += rh; hRem = Math.max(0, hRem - rh); }
        tiles.push('<rect x="' + rx.toFixed(1) + '" y="' + ry.toFixed(1) + '" width="' + Math.max(1, rw - 2).toFixed(1) + '" height="' + Math.max(1, rh - 2).toFixed(1) + '" rx="4" fill="' + PALETTE[idx % PALETTE.length] + '" fill-opacity="0.88"><title>' + esc((it.group ? it.group + ' / ' : '') + it.name + ': ' + fmtNum(it.value) + unit + ' (' + it.sharePct + '%)') + '</title></rect>');
        if (rw > 48 && rh > 26) tiles.push('<text x="' + (rx + 6).toFixed(1) + '" y="' + (ry + 16).toFixed(1) + '" font-size="11" font-weight="600" fill="#fff">' + esc(truncText(it.name, Math.floor(rw / 8))) + '</text>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '">' + tiles.join('') + '</svg>', info: '<span>总计 ' + fmtNum(tm.total) + unit + '</span><span>最大项 ' + esc(tm.topLabel) + ' (' + tm.topSharePct + '%)</span>' };
    }

    if (t === 'tornado') {
      var tn = __stats.buildTornadoRows(rows, dimField, series, th);
      if (!tn.rows.length) return { html: '<div class="apw-empty">暂无敏感性/偏差数据</div>' };
      var midX = 140 + (tn.baselinePct / 100) * (W - 180), plotT = W - 180, svgHT = Math.max(120, tn.rows.length * 28 + 20), partsT = [];
      partsT.push('<line x1="' + midX.toFixed(1) + '" y1="6" x2="' + midX.toFixed(1) + '" y2="' + (svgHT - 6) + '" stroke="#475569" stroke-dasharray="3 3"/>');
      tn.rows.forEach(function(r, i) {
        var y = 12 + i * 28;
        var lx = 140 + (r.leftPct / 100) * plotT, lw = (r.leftWidthPct / 100) * plotT, rw = (r.rightWidthPct / 100) * plotT;
        partsT.push('<text x="130" y="' + (y + 13) + '" text-anchor="end" font-size="11" fill="#334155">' + esc(truncText(r.label, 15)) + '</text>');
        if (lw > 0) partsT.push('<rect x="' + lx.toFixed(1) + '" y="' + y + '" width="' + lw.toFixed(1) + '" height="18" rx="3" fill="#DC2626"><title>' + esc(r.label + ' ' + fmtNum(r.low) + unit) + '</title></rect>');
        if (rw > 0) partsT.push('<rect x="' + midX.toFixed(1) + '" y="' + y + '" width="' + rw.toFixed(1) + '" height="18" rx="3" fill="#1D4ED8"><title>' + esc(r.label + ' ' + fmtNum(r.high) + unit) + '</title></rect>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + svgHT + '">' + partsT.join('') + '</svg>', info: '<span>基准线 ' + fmtNum(tn.baseline) + unit + '</span>' };
    }

    if (t === 'vsm') {
      var vsm = __stats.buildVsmAnalysis(rows, xKey, cfg.labelKey, series, th);
      var cards = '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:stretch">';
      vsm.steps.forEach(function(st, i) {
        cards += '<div style="flex:1 1 115px;border:1px solid #cbd5e1;border-radius:8px;padding:8px 10px;background:#f8fafc">' +
          '<div style="font-size:12px;font-weight:600;color:#0f172a;margin-bottom:4px">' + esc(st.label) + '</div>' +
          '<div style="font-size:11px;color:#15803D">VA: <strong>' + fmtNum(st.va) + vsm.unit + '</strong></div>' +
          '<div style="font-size:11px;color:#d97706">NVA: <strong>' + fmtNum(st.nva) + vsm.unit + '</strong></div>' +
          (st.wip !== undefined ? '<div style="font-size:11px;color:#475569;margin-top:2px">WIP: ' + fmtNum(st.wip) + '</div>' : '') +
          '</div>' + (i < vsm.steps.length - 1 ? '<div style="display:flex;align-items:center;color:#94a3b8;font-weight:700">→</div>' : '');
      });
      cards += '</div>';
      return { html: cards, info: '<span>总前置时间 LT ' + fmtNum(vsm.totalLeadTime) + vsm.unit + '</span><span>VA ' + fmtNum(vsm.totalVa) + vsm.unit + ' · PCE ' + fmtNum(vsm.pcePct, 1) + '%</span>' };
    }

    if (t === 'andon') {
      var an = __stats.buildAndonTiles(rows, xKey, cfg.labelKey, series, th);
      var tilesHtml = an.tiles.map(function(tl) {
        return '<div class="apw-andon-tile apw-andon-' + esc(tl.status) + '"><div style="font-size:12px;font-weight:600">' + esc(tl.label) + '</div><div style="font-size:17px;font-weight:700;margin:2px 0">' + esc(fmtNum(tl.value) + (tl.unit || '')) + '</div><div style="font-size:11px;opacity:0.9">' + esc(tl.statusText) + '</div></div>';
      }).join('');
      return { html: '<div class="apw-andon-grid">' + tilesHtml + '</div>', info: '<span>正常 ' + an.counts.good + ' · 预警 ' + an.counts.warn + ' · 停机 ' + an.counts.critical + '</span>' };
    }

    if (t === 'sankey') {
      var rKeysS = rows.length ? Object.keys(rows[0]) : [];
      var tgtCol = cfg.labelKey ||
        rKeysS.find(function(k) { return k !== xKey && k !== s0.dataKey && /(target|to|dest|去向|目标|下级)/i.test(k); }) ||
        rKeysS.find(function(k) { return k !== xKey && k !== s0.dataKey && typeof rows[0][k] === 'string'; }) ||
        (series[1] ? series[1].dataKey : 'target');
      var gSk = __stats.buildSankeyGraph(rows, xKey, tgtCol, s0.dataKey);
      if (!gSk.links.length) return { html: '<div class="apw-empty">暂无桑基流向数据</div>' };
      gSk = fitSankey(gSk, W);
      var svgSK = [];
      gSk.links.forEach(function(lk) {
        var mx = (lk.sx + lk.tx) / 2;
        var d = 'M ' + lk.sx + ' ' + lk.sy0 + ' C ' + mx + ' ' + lk.sy0 + ', ' + mx + ' ' + lk.ty0 + ', ' + lk.tx + ' ' + lk.ty0 + ' L ' + lk.tx + ' ' + lk.ty1 + ' C ' + mx + ' ' + lk.ty1 + ', ' + mx + ' ' + lk.sy1 + ', ' + lk.sx + ' ' + lk.sy1 + ' Z';
        svgSK.push('<path d="' + d + '" fill="' + esc(lk.color) + '" fill-opacity="0.34"><title>' + esc(lk.source + ' → ' + lk.target + ': ' + fmtNum(lk.value) + unit + ' (' + lk.shareOfTotalPct + '%)') + '</title></path>');
      });
      gSk.nodes.forEach(function(nd) {
        var isLast = nd.layer === gSk.layerCount - 1 && gSk.layerCount > 1;
        var lx = isLast ? nd.x - 6 : nd.x + gSk.nodeWidth + 6;
        var anc = isLast ? 'end' : 'start';
        svgSK.push('<rect x="' + nd.x + '" y="' + nd.y + '" width="' + gSk.nodeWidth + '" height="' + nd.height + '" rx="3" fill="' + esc(nd.color) + '" stroke="#fff" stroke-width="1"/>');
        svgSK.push('<text x="' + lx + '" y="' + (nd.y + nd.height / 2 + 4) + '" text-anchor="' + anc + '" font-size="11" fill="#1e293b">' + esc(nd.id) + '</text>');
      });
      return { svg: '<svg class="apw-svg" viewBox="0 0 ' + gSk.width + ' ' + gSk.height + '">' + svgSK.join('') + '</svg>', info: '<span>总流入 ' + fmtNum(gSk.totalFlow) + unit + ' · ' + gSk.layerCount + ' 层流向</span>' };
    }

    return renderCartesianChart(cfg);
  }

  // 给组件容器打上"可引用"标记：桥接脚本据此在鼠标悬停时提供"问问这个"。
  // 标题来自组件自己的 title；可选 bindingId 是页面声明的数据来源操作（宿主会用读取记录核对，核对不了就如实说明）。
  // 页面自己已经写了标记的不覆盖。
  function tagRef(el, comp) {
    try {
      var t = comp && comp.title != null ? String(comp.title) : '';
      if (t && !el.getAttribute('data-apw-ref')) el.setAttribute('data-apw-ref', t.slice(0, 60));
      var b = comp && typeof comp.bindingId === 'string' ? comp.bindingId : '';
      if (b && !el.getAttribute('data-apw-binding')) el.setAttribute('data-apw-binding', b.slice(0, 120));
    } catch (e) {}
  }

  var MFG_TYPES = { pareto:1, waterfall:1, spc_control:1, heatmap:1, gauge:1, yamazumi:1, histogram:1, dumbbell:1, boxplot:1, quadrant:1, gantt:1, treemap:1, tornado:1, vsm:1, andon:1, sankey:1 };
  function drawChart(cfg) {
    var out = cfg.preset && cfg.presetStatus === 'ok' ? renderPresetChart(cfg) : null;
    if (out) return out;
    var result = MFG_TYPES[cfg.chartType] ? renderManufacturingChart(cfg) : renderCartesianChart(cfg);
    if (cfg.chartType === 'line' && !cfg.meta.truncatedForDisplay) {
      var gap = __stats.productionGap(cfg.data, cfg.xKey, cfg.series.map(function (s) { return s.dataKey; }), cfg.meta.unit || cfg.thresholds.unit);
      if (gap) result.info = '<strong>' + esc(gap) + '</strong>';
    }
    return result;
  }
  function chartBody(out) { return (out.svg || out.html || '') + (out.legend || ''); }

  // 容器宽度变化（窗口缩放、侧栏开合、由隐藏变可见）时按新宽度重画。
  // 只替换绘图区：标题与说明和宽度无关；页面已经换掉这张卡片时停止观察，不把旧图写回去。
  var liveCharts = typeof WeakMap === 'function' ? new WeakMap() : null;
  var chartResize = liveCharts && typeof ResizeObserver === 'function' ? new ResizeObserver(function(entries) {
    entries.forEach(function(en) {
      var el = en.target, live = liveCharts.get(el);
      if (!live || live.card !== el.firstElementChild) {
        chartResize.unobserve(el);
        liveCharts.delete(el);
        return;
      }
      if (!(el.clientWidth > 0)) return;
      var w = chartWidth(el);
      if (w === live.width) return;
      live.width = w;
      live.card.querySelector('.apw-body').innerHTML = live.draw(w);
    });
  }) : null;

  // 内置图表与必需区块（desktopBlockRuntime.ts）共用的卡片：标题行、说明、绘图区、脚注。
  // part 里 title / subtitle / unit / warning 是纯文字；info / footer 是已转义的 HTML；draw(宽度) 返回绘图区 HTML。
  function mountCard(el, part) {
    ensureStyles();
    var w = chartWidth(el);
    var body = part.draw(w);
    // info 与 footer 可能由绘图结果决定，所以写成函数，在画完之后取
    var info = typeof part.info === 'function' ? part.info() : part.info;
    var footer = typeof part.footer === 'function' ? part.footer() : part.footer;
    var hdr = (part.title || part.subtitle || part.unit)
      ? '<div class="apw-hdr"><div>' + (part.title ? '<div class="apw-title">' + esc(part.title) + '</div>' : '') + (part.subtitle ? '<div class="apw-sub">' + esc(part.subtitle) + '</div>' : '') + '</div>' + (part.unit ? '<span class="apw-unit">单位: ' + esc(part.unit) + '</span>' : '') + '</div>'
      : '';
    el.innerHTML = '<div class="apw-card">' + hdr +
      (part.warning ? '<div class="apw-warn-banner">' + esc(part.warning) + '</div>' : '') +
      (info ? '<div class="apw-bar-info">' + info + '</div>' : '') +
      '<div class="apw-body">' + body + '</div>' + (footer || '') + '</div>';
    if (chartResize) {
      liveCharts.set(el, { card: el.firstElementChild, width: w, draw: part.draw });
      chartResize.observe(el);
    }
  }

  function renderChart(target, spec) {
    ensureStyles();
    var el = resolveEl(target);
    if (!el) return false;
    tagRef(el, spec);
    var cfg = normalizeSpec(spec);
    if (!cfg.data.length) {
      el.innerHTML = '<div class="apw-card"><div class="apw-empty">暂无图表数据</div></div>';
      return false;
    }
    var out;
    mountCard(el, {
      title: cfg.title, subtitle: cfg.subtitle, unit: cfg.meta.unit || cfg.thresholds.unit || '', warning: cfg.presetWarning,
      draw: function(w) { cfg.width = w; out = drawChart(cfg); return chartBody(out); },
      info: function() { return out.info; },
      footer: function() { return buildMetaFooter(cfg, out.notes); }
    });
    return true;
  }

  // ───────────────────────── scenario（班次产能试算）─────────────────────────
  // 契约（docs/SCENARIO_SNAPSHOT_CONTRACT.md「桌面通道」）：快照由页面代码经桥接 invoke 读取并原样传入；
  // 基线只取快照里的 currentAllocation（来源给出的当前实际分配），页面不得另传 baseline；
  // 本组件只读、不写任何系统，计算与会话报告用同一份内核（__cap）和同一份展示构造器（__scv）。
  function ensureScenarioStyles() {
    if (document.getElementById('ap-desktop-scenario-style')) return;
    var st = document.createElement('style');
    st.id = 'ap-desktop-scenario-style';
    st.textContent = [
      '.apw-scn{border:1px solid #e2e8f0;border-radius:10px;background:#fff;overflow:hidden;font-size:12.5px;color:#0f172a;}',
      '.apw-scn-hd{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:10px 14px 4px;}',
      '.apw-scn-ttl{font-weight:600;font-size:13px;}',
      '.apw-scn-badge{border:1px solid #cbd5e1;border-radius:999px;padding:1px 8px;font-size:11px;background:#f1f5f9;color:#475569;}',
      '.apw-scn-badge.ok{background:#ecfdf5;border-color:#a7f3d0;color:#047857;}',
      '.apw-scn-badge.short{background:#fffbeb;border-color:#fde68a;color:#b45309;}',
      '.apw-scn-badge.bad{background:#fef2f2;border-color:#fecaca;color:#b91c1c;}',
      '.apw-scn-src{padding:0 14px 6px;font-size:11px;color:#64748b;}',
      '.apw-scn-note{margin:4px 14px;padding:6px 10px;font-size:11px;border:1px solid #fde68a;background:#fffbeb;color:#92400e;border-radius:6px;}',
      '.apw-scn-err{margin:4px 14px;padding:6px 10px;font-size:12px;border:1px solid #fecaca;background:#fef2f2;color:#b91c1c;border-radius:6px;}',
      '.apw-scn-form{padding:6px 14px;overflow-x:auto;}',
      '.apw-scn-form table{border-collapse:collapse;width:100%;}',
      '.apw-scn-form th,.apw-scn-form td{padding:3px 6px;text-align:left;font-size:12px;white-space:nowrap;}',
      '.apw-scn-form input{width:72px;border:1px solid #cbd5e1;border-radius:4px;padding:2px 6px;font-size:12px;}',
      '.apw-scn-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:6px 14px 10px;}',
      '.apw-scn-btn{border:1px solid #cbd5e1;background:#fff;border-radius:6px;padding:3px 10px;font-size:12px;cursor:pointer;}',
      '.apw-scn-btn.pri{background:#2563eb;border-color:#2563eb;color:#fff;}',
      '.apw-scn-stale{font-size:11px;color:#b45309;background:#fffbeb;border:1px solid #fde68a;border-radius:4px;padding:1px 6px;}',
      '.apw-scn-res{padding:4px 14px 12px;display:grid;gap:10px;}',
      '.apw-scn-res.stale{opacity:.6;}',
      '.apw-scn-cons{margin:0;padding-left:16px;font-size:12px;color:#334155;}'
    ].join('\n');
    document.head.appendChild(st);
  }

  function scnFail(el, why) {
    el.innerHTML = '<div class="apw-scn-err">' + esc(why) + '</div>';
    return false;
  }

  function renderScenario(el, comp) {
    ensureScenarioStyles();
    if (String(comp.scenarioType || 'shift_capacity') !== 'shift_capacity') return scnFail(el, '不支持的试算类型');
    if (comp.baseline !== undefined) return scnFail(el, '桌面试算不接受页面传入的基线：基线只取快照里来源给出的当前实际分配（currentAllocation）。');
    var snap = comp.snapshot;
    if (!snap || typeof snap !== 'object' || Array.isArray(snap)) return scnFail(el, '缺少快照：请先经桥接 invoke 读取快照，并原样传给 renderWidget。');
    var base = snap.currentAllocation;
    if (!base || typeof base !== 'object') return scnFail(el, '快照没有当前实际分配（currentAllocation），无法给出事实基线，不做试算。');

    var unit = (snap.product && snap.product.unit) || (snap.demand && snap.demand.unit) || '';
    var draft = JSON.parse(JSON.stringify(base));
    var applied = JSON.parse(JSON.stringify(base));
    var baseResult = __cap.computeShiftCapacity(snap, base);
    var result = baseResult;

    function same(a, b) { return __cap.stableStringify(a) === __cap.stableStringify(b); }

    function draw() {
      var isBaseline = same(applied, base);
      var cmp = result.status === 'cannot_compute' ? null : __cap.compareResults(baseResult, result);
      var built = __scv.buildViews({ id: String(comp.id || 'scn'), unit: unit, result: result, baseResult: baseResult, cmp: cmp, isBaseline: isBaseline });
      var badge = result.status === 'feasible_meets' ? 'ok' : result.status === 'feasible_short' ? 'short' : 'bad';
      var nominal = built.canShowNumbers && result.evidence && Array.isArray(result.evidence.nominalRateProcessIds) ? result.evidence.nominalRateProcessIds : [];
      var procs = Array.isArray(snap.processes) ? snap.processes : [];

      var rows = procs.map(function(p) {
        var row = (draft.processes && draft.processes[p.id]) || {};
        var nm = esc(p.name || p.id);
        function cell(field, label) {
          var v = row[field] == null ? '' : row[field];
          return '<input type="number" min="0" step="1" data-pid="' + esc(p.id) + '" data-field="' + field + '" aria-label="' + nm + label + '" value="' + esc(v) + '">';
        }
        return '<tr><td>' + nm + '</td><td>' + cell('headcount', '分配人数') + '</td><td>' +
          (p.kind === 'machine' ? cell('enabledDevices', '启用设备数') : '-') + '</td><td>' + cell('overtimeMinutes', '加班分钟') + '</td></tr>';
      }).join('');
      var demandVal = draft.demandQuantity == null ? '' : draft.demandQuantity;

      el.innerHTML = '';
      var root = document.createElement('div');
      root.className = 'apw-scn';
      root.innerHTML =
        '<div class="apw-scn-hd"><span class="apw-scn-ttl">' + esc(comp.title || '班次产能试算') + '</span>' +
        '<span class="apw-scn-badge ' + badge + '">' + esc(__scv.STATUS_TEXT[result.status] || result.status) + '</span></div>' +
        '<div class="apw-scn-src">' + esc(comp.source ? '数据来源：' + comp.source : '快照由页面经桥接读取并原样传入；本组件只做计算，不核验来源。') +
        (snap.asOf ? ' · 数据截至 ' + esc(snap.asOf) : ' · 观测时间未提供') + '</div>' +
        (nominal.length ? '<div class="apw-scn-note" data-testid="scenario-nominal-note">' + (nominal.length === result.processes.length ? '全部工序' : nominal.length + ' 道工序') +
          '按名义节拍 / 标准工时估算，不含良率、速度损失与计划外停线，实际产出通常低于该数字。</div>' : '') +
        '<div class="apw-scn-form"><table><thead><tr><th>工序</th><th>分配人数</th><th>启用设备</th><th>加班分钟</th></tr></thead><tbody>' + rows + '</tbody></table>' +
        '<div style="margin-top:6px">需求目标 <input type="number" min="0" step="1" data-demand="1" aria-label="需求目标" value="' + esc(demandVal) + '"> ' + esc(unit) + '</div></div>' +
        '<div class="apw-scn-bar"><button type="button" class="apw-scn-btn pri" data-act="recalc">重算</button>' +
        '<button type="button" class="apw-scn-btn" data-act="reset">恢复基线</button><span data-slot="stale"></span></div>';
      el.appendChild(root);

      if (result.inputErrors && result.inputErrors.length) {
        var errBox = document.createElement('div');
        errBox.className = 'apw-scn-err';
        errBox.innerHTML = '输入有误，无法计算：<ul class="apw-scn-cons">' + result.inputErrors.map(function(e) { return '<li>' + esc(e.path) + '：' + esc(e.message) + '</li>'; }).join('') + '</ul>';
        root.appendChild(errBox);
      }
      var res = document.createElement('div');
      res.className = 'apw-scn-res';
      root.appendChild(res);
      [built.metric, built.chart, built.table, built.insight].forEach(function(v) {
        if (!v) return;
        var cell = document.createElement('div');
        res.appendChild(cell);
        renderWidget(cell, v);
      });
      if (built.canShowNumbers && result.constraints && result.constraints.length) {
        var cons = document.createElement('div');
        cons.innerHTML = '<ul class="apw-scn-cons">' + result.constraints.map(function(c) {
          return '<li>[' + (c.severity === 'infeasible' ? '不可行' : '无法核验') + '] ' + esc(c.message) + '</li>';
        }).join('') + '</ul>';
        res.appendChild(cons);
      }
      wire(root, res);
    }

    // 交互接线：只在真实 DOM 里存在（测试用的极简 DOM 没有 querySelectorAll，直接跳过）
    function wire(root, res) {
      if (typeof root.querySelectorAll !== 'function') return;
      var slot = root.querySelector('[data-slot=stale]');
      function markStale() {
        var stale = !same(draft, applied);
        if (slot) slot.innerHTML = stale ? '<span class="apw-scn-stale" data-testid="scenario-stale">已过期：点「重算」查看新结果</span>' : '';
        res.className = 'apw-scn-res' + (stale ? ' stale' : '');
      }
      Array.prototype.forEach.call(root.querySelectorAll('input'), function(inp) {
        inp.addEventListener('input', function() {
          var raw = inp.value;
          var v = raw === '' ? undefined : Number(raw);
          if (inp.getAttribute('data-demand')) { draft.demandQuantity = v; }
          else {
            draft.processes = draft.processes || {};
            var row = (draft.processes[inp.getAttribute('data-pid')] = draft.processes[inp.getAttribute('data-pid')] || {});
            row[inp.getAttribute('data-field')] = v;
          }
          markStale();
        });
      });
      root.querySelector('[data-act=recalc]').addEventListener('click', function() {
        applied = JSON.parse(JSON.stringify(draft));
        result = __cap.computeShiftCapacity(snap, applied);
        draw();
      });
      root.querySelector('[data-act=reset]').addEventListener('click', function() {
        draft = JSON.parse(JSON.stringify(base));
        applied = JSON.parse(JSON.stringify(base));
        result = baseResult;
        draw();
      });
    }

    draw();
    return true;
  }

  function renderWidget(target, comp) {
    ensureStyles();
    var el = resolveEl(target);
    if (!el || !comp || typeof comp !== 'object') return false;
    tagRef(el, comp);
    var kind = String(comp.kind || '');
    if (kind === 'chart') return renderChart(el, comp);
    if (kind === 'scenario') return renderScenario(el, comp);
    if (kind === 'metric_grid') {
      var items = Array.isArray(comp.items) ? comp.items : [];
      var cards = items.map(function(m) {
        var tone = m.tone || 'neutral';
        var spark = '';
        if (Array.isArray(m.sparkline) && m.sparkline.length > 1) {
          var mn = Math.min.apply(null, m.sparkline), mx = Math.max.apply(null, m.sparkline), sp = Math.max(1e-6, mx - mn);
          var pts = m.sparkline.map(function(v, i) { return (i * (80 / (m.sparkline.length - 1))).toFixed(1) + ',' + (22 - ((v - mn) / sp) * 18).toFixed(1); }).join(' ');
          spark = '<svg class="apw-kpi-spark" width="80" height="24" viewBox="0 0 80 24"><polyline fill="none" stroke="#1D4ED8" stroke-width="1.6" points="' + pts + '"/></svg>';
        }
        // 每张指标卡单独可引用（标签就是卡片名）；继承组件声明的数据来源操作
        var refAttrs = ' data-apw-ref="' + esc(String(m.label == null ? '' : m.label).slice(0, 60)) + '"' + (typeof comp.bindingId === 'string' && comp.bindingId ? ' data-apw-binding="' + esc(comp.bindingId.slice(0, 120)) + '"' : '');
        return '<div class="apw-kpi-item"' + refAttrs + '><div class="apw-kpi-lbl">' + esc(m.label) + '</div><div class="apw-kpi-val">' + esc(m.value) + '</div>' + (m.delta ? '<div class="apw-kpi-delta apw-tone-' + esc(tone) + '">' + esc(m.delta) + '</div>' : '') + spark + '</div>';
      }).join('');
      el.innerHTML = (comp.title ? '<div style="font-size:13px;font-weight:600;margin-bottom:4px;color:#0f172a">' + esc(comp.title) + '</div>' : '') + '<div class="apw-kpi-grid">' + cards + '</div>';
      return true;
    }
    if (kind === 'table') {
      var rows = Array.isArray(comp.rows) ? comp.rows : [];
      var cols = Array.isArray(comp.columns) && comp.columns.length ? comp.columns : (rows[0] ? Object.keys(rows[0]) : []);
      cols = cols.flatMap(function(col) {
        if (typeof col === 'string') return [{ key: col, label: col }];
        if (typeof col?.key !== 'string') return [];
        return [{ key: col.key, label: typeof col.label === 'string' ? col.label : col.key, format: col.format }];
      });
      // 数字列右对齐便于比大小：声明了百分比，或该列有数字且没有文字 / 布尔值
      cols.forEach(function(c) {
        var vals = rows.map(function(r) { return r ? r[c.key] : null; });
        c.cls = c.format === 'percent' || (vals.some(function(v) { return Number.isFinite(v); }) && !vals.some(function(v) { return typeof v === 'string' || typeof v === 'boolean'; })) ? ' class="apw-num"' : '';
      });
      var MAX_ROWS = 50;
      // 调用方可能已经先截过一次（必需区块最多传 200 行），总数以它声明的为准
      var total = Math.max(rows.length, toFinite(comp.totalRows) || 0);
      var listed = Math.min(rows.length, MAX_ROWS);
      // partialNote 由必需区块运行时按读取结果给出：来源还有更多时，已读取的行数不能写成“共”
      var partial = tableNotice(comp);
      var noteText = [total > listed ? (partial ? '表格只列出前 ' + listed + ' 行' : '共 ' + total + ' 行，仅显示前 ' + listed + ' 行') : '', partial].filter(Boolean).join(comp.partialNote ? ' · 本次读取：' : ' · ');
      // 普通批量表只留入口。必需区块的附表保留首条带字段名的核验证据。
      var preview = listed > 8 && total === listed && !window.__AP_KEEP_TABLES_OPEN__ &&
        (!comp.role || comp.role === 'detail') &&
        !comp.linked && !tableHasConstraints(comp, partial) &&
        !needsAttention([comp.title, comp.blockLabel, comp.subtitle].concat(cols.map(function(c) { return c.label; })).join(' '),
          cols.map(function(c) { return c.key; }), rows);
      var evidence = preview && Boolean(comp.blockLabel);
      var toggle = preview ? '<button type="button" class="apw-table-toggle" aria-expanded="false">展开表格（' + listed + ' 行）</button>' : '';
      var tbl = '<div class="apw-card' + (preview ? ' apw-tbl-preview' : '') + (evidence ? ' apw-evidence' : '') + '">' +
        (comp.title || toggle ? '<div class="apw-hdr"><div class="apw-title">' + esc(comp.title || '明细') + '</div>' + toggle + '</div>' : '') +
        '<div class="apw-tbl-wrap apw-tbl-scroll"' + (preview || rows.length > 10 ? ' tabindex="0" role="region" aria-label="' + esc(comp.title || '明细表') + '"' : '') + '><table class="apw-tbl"><thead><tr>' + cols.map(function(c) { return '<th' + c.cls + '>' + esc(c.label) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        rows.slice(0, MAX_ROWS).map(function(r, i) { return '<tr>' + cols.map(function(c) { return '<td' + c.cls + (evidence && !i ? ' data-label="' + esc(c.label) + '"' : '') + '>' + esc(tableCell(r, c)) + '</td>'; }).join('') + '</tr>'; }).join('') +
        '</tbody></table></div>' + (noteText ? '<div class="apw-tbl-note' + (partial ? ' apw-tbl-partial' : '') + '">' + esc(noteText) + '</div>' : '') + '</div>';
      el.innerHTML = tbl;
      if (preview && el.querySelector) {
        var button = el.querySelector('.apw-table-toggle');
        if (button && button.addEventListener) button.addEventListener('click', function() {
          var expanded = button.getAttribute('aria-expanded') !== 'true';
          button.setAttribute('aria-expanded', String(expanded));
          el.firstElementChild.classList.toggle('apw-tbl-preview', !expanded);
          button.textContent = expanded ? '收起表格' : '展开表格（' + listed + ' 行）';
        });
      }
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
        renderWidget(cell, ch && ch.kind === 'table' && (comp.linked || comp.linkField) ? Object.assign({}, ch, { linked: true }) : ch);
      });
      return true;
    }
    return false;
  }

  // 排版类在页面脚本运行前就要可用，不能等到第一次渲染组件
  ensureStyles();
  // 供紧随其后注入的必需区块运行时取用；它在页面脚本之前取走并删除，不属于页面 SDK
  window.AgentPodDesktop.__cardKit = { productionGap: __stats.productionGap, mountCard: mountCard, textW: textW, fitText: fitText, palette: PALETTE };
  window.AgentPodDesktop.widgetsVersion = '1.1';
  window.AgentPodDesktop.renderChart = renderChart;
  window.AgentPodDesktop.renderWidget = renderWidget;
  window.AgentPodDesktop.__stats = __stats;
})();`;
