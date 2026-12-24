/**
 * 沙箱 iframe 内的必需业务区块运行时（#255）。
 *
 * 页面只放一个占位 `<div data-ap-block="ID">`，读取、字段映射、计算与渲染都由这里的宿主代码完成，
 * 页面脚本不决定“读哪个字段、显示什么数字”。逐块核验的判定用的是与服务端同一份内核
 * （desktopBlockCore.js，经 toString 原样注入）。
 *
 * 信任边界（必须写清楚）：本脚本和页面脚本在同一个 window 里，它发出的 `block_report` 是自报；
 * 宿主（DesktopCanvas）不采信自报的数值，只用自己从服务端回包算出的结果去比对结构签名与可见文本，
 * 服务端签发证据时再读一次真实数据复核。注意：本文件在 TS 模板字符串里，不得出现反引号与美元花括号。
 *
 * 不依赖 Node 内置模块，可被 Vite 与 Node 22 同时加载。
 */
import { createDesktopBlockEngine } from './desktopBlockCore.js';

const EMBEDDED_BLOCK_ENGINE = createDesktopBlockEngine.toString().replace(/<\/script/gi, '<\\/script');

export const DESKTOP_BLOCK_RUNTIME_SCRIPT =
  '(function(){\n' +
  '  var __blocks = (' + EMBEDDED_BLOCK_ENGINE + ')();\n' +
  String.raw`
  var sdk = window.AgentPodDesktop;
  var list = (window.__AP_BLOCKS__ || []);
  if (!sdk || !list.length) return;
  var STATE_LABEL = {
    empty: '必需明细为空', missing_path: '字段路径在真实回包里不存在', type_error: '字段类型与声明不符',
    all_null: '字段值全为空', metadata_only: '路径指向元数据而非业务值', no_column: '声明的列不存在',
    zero_denominator: '分母为 0，无法计算'
  };
  var reports = Object.create(null);
  var running = false;

  function esc(v) {
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function note(el, tone, title, detail) {
    var color = tone === 'error' ? '#b91c1c' : tone === 'empty' ? '#475569' : '#0f172a';
    var bg = tone === 'error' ? '#fef2f2' : '#f8fafc';
    el.innerHTML = '<div role="status" style="border:1px solid #e2e8f0;background:' + bg + ';color:' + color +
      ';border-radius:10px;padding:12px 14px;font:13px/1.5 -apple-system,BlinkMacSystemFont,sans-serif">' +
      '<strong>' + esc(title) + '</strong>' + (detail ? '<div style="margin-top:4px;font-size:12px">' + esc(detail) + '</div>' : '') + '</div>';
  }
  function report(block, extra) {
    var payload = Object.assign({ id: block.id }, extra);
    reports[block.id] = payload;
    window.parent.postMessage({ __agentpodDesktop: true, token: window.__AP_BLOCK_TOKEN__, desktopId: window.__AP_BLOCK_DESKTOP__, type: 'block_report', payload: payload }, '*');
  }
  function textOf(el) { return el ? String(el.textContent || '') : ''; }

  function renderOk(block, el, r) {
    if (r.allowedEmpty) { note(el, 'empty', block.label, '用户已确认此区块可为空：' + r.reason); return; }
    // 依次画统计值、图、明细表；声明了哪几样就画哪几样
    el.innerHTML = '';
    if (block.type !== 'list' || block.derived) renderStat(block, el, r);
    if (r.chart) {
      var box = document.createElement('div');
      if (block.derived) box.style.marginTop = '8px';
      el.appendChild(box);
      drawChart(block, box, r.chart);
    }
    if (r.shown) {
      var target = el;
      if (block.derived || r.chart) {
        target = document.createElement('div');
        target.style.marginTop = '8px';
        el.appendChild(target);
      }
      var columns = r.columns.map(function (c) { return { key: c.key, label: c.label }; });
      var rows = r.shown.map(function (row) {
        var o = {}; Object.keys(row).forEach(function (k) { o[k] = row[k]; }); return o;
      });
      // 表格列 key 可能含点号，行对象按原 key 存放，渲染器按 key 取值
      sdk.renderWidget(target, { kind: 'table', title: block.label, columns: columns, rows: rows });
    }
  }
  // ── 图：几何与文字都来自内核算好的模型，这里只画，不再计算业务数 ──
  var PALETTE = ['#2563eb', '#0d9488', '#7c3aed', '#64748b', '#0891b2', '#a16207'];
  var RED = '#dc2626';
  function colorOf(states, state, alert) {
    if (alert) return RED;
    if (state === null) return 'url(#ap-unknown)';
    var i = states.indexOf(state);
    return PALETTE[(i < 0 ? 0 : i) % PALETTE.length];
  }
  function svgText(x, y, s, anchor, color) {
    return '<text x="' + x + '" y="' + y + '" font-size="11" text-anchor="' + (anchor || 'start') + '" fill="' + (color || '#475569') + '">' + esc(s) + '</text>';
  }
  // 名称过长时截短显示，完整文字放在 title 里（悬停可见，也供核验比对）
  function short(s, n) { return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  function swatch(color, s) {
    var bg = color.indexOf('url') === 0 ? 'repeating-linear-gradient(45deg,#cbd5e1 0 3px,#f1f5f9 3px 6px)' : color;
    return '<span style="display:inline-flex;align-items:center;gap:5px;margin-right:12px"><i style="width:10px;height:10px;border-radius:2px;background:' + bg + '"></i>' + esc(s) + '</span>';
  }
  function drawChart(block, el, m) {
    var W = Math.max(320, Math.min(1100, el.clientWidth - 30 || 640));
    var body = '', head = '';
    var svg = function (h, inner) {
      return '<svg viewBox="0 0 ' + W + ' ' + h + '" width="100%" role="img" aria-label="' + esc(block.label).replace(/"/g, '&quot;') + '">' +
        '<defs><pattern id="ap-unknown" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#f1f5f9"/><rect width="3" height="6" fill="#cbd5e1"/></pattern></defs>' + inner + '</svg>';
    };
    if (m.kind === 'timeline') {
      var states = m.legend.filter(function (l) { return l.state !== null && !l.alert; }).map(function (l) { return l.state; });
      var L = Math.min(150, W * 0.28), PW = W - L - 8, out = '';
      m.lanes.forEach(function (lane, i) {
        var y = 6 + i * 26;
        out += '<g><title>' + esc(lane.label) + '</title>' + svgText(L - 8, y + 13, short(lane.label, 20), 'end', '#0f172a') + '</g>' +
          '<line x1="' + L + '" y1="' + (y + 21) + '" x2="' + (W - 8) + '" y2="' + (y + 21) + '" stroke="#f1f5f9"/>';
        lane.bars.forEach(function (b) {
          out += '<rect x="' + (L + b.x * PW).toFixed(1) + '" y="' + y + '" width="' + Math.max(1.5, b.w * PW).toFixed(1) + '" height="18" fill="' + colorOf(states, b.state, b.alert) + '"><title>' +
            esc(lane.label + ' · ' + (b.state === null ? '未给出状态' : b.state) + ' · ' + b.fromText + ' → ' + b.toText) + '</title></rect>';
        });
      });
      var H = m.lanes.length * 26 + 26;
      body = svg(H, out + svgText(L, H - 5, m.axis[0]) + svgText(W - 8, H - 5, m.axis[1], 'end'));
      head = m.legend.map(function (l) { return swatch(colorOf(states, l.state, l.alert), l.text); }).join('');
    } else if (m.kind === 'andon') {
      head = '<strong>' + esc(m.summary) + '</strong>';
      body = '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:8px">' + m.tiles.map(function (t) {
        var tone = t.alert ? '#fef2f2;border:1px solid #fca5a5;color:#991b1b' : t.state === null ? '#f8fafc;border:1px dashed #94a3b8;color:#475569' : '#eff6ff;border:1px solid #bfdbfe;color:#1e3a8a';
        return '<div style="border-radius:8px;padding:9px 11px;overflow-wrap:anywhere;background:' + tone + '"><div style="font-weight:600">' + esc(t.label) + '</div><div>' + esc(t.text) + '</div></div>';
      }).join('') + '</div>';
    } else if (m.kind === 'pareto') {
      head = '<strong>' + esc(m.total) + '</strong>';
      // 横向条形：类别名能完整显示，累计占比直接写在右侧
      body = m.items.map(function (t) {
        return '<div style="display:grid;grid-template-columns:minmax(80px,28%) 1fr 64px;gap:8px;align-items:center;margin:4px 0"><span style="overflow-wrap:anywhere;text-align:right">' + esc(t.label) + '</span>' +
          '<span style="display:flex;align-items:center;gap:6px"><i style="height:16px;border-radius:3px;background:#2563eb;width:' + (t.h * 75).toFixed(1) + '%"></i><span style="white-space:nowrap">' + esc(t.text) + '</span></span>' +
          '<span style="color:#64748b;text-align:right" title="累计占比">' + esc(t.cumText) + '</span></div>';
      }).join('') + '<div style="text-align:right;color:#64748b">右列为累计占比</div>';
    } else {
      var TL = 56, TW = W - TL - 14, TH = 170, lines = '';
      lines += svgText(TL - 6, 16, m.range[1], 'end') + svgText(TL - 6, TH + 8, m.range[0], 'end') +
        '<path d="M' + TL + ' 8V' + (TH + 8) + 'H' + (W - 14) + '" fill="none" stroke="#cbd5e1"/>';
      m.series.forEach(function (s, k) {
        var color = PALETTE[k % PALETTE.length], d = '', pen = false;
        s.points.forEach(function (p) {
          if (!p) { pen = false; return; }
          var x = (TL + p.x * TW).toFixed(1), y = (8 + (1 - p.y) * TH).toFixed(1);
          d += (pen ? 'L' : 'M') + x + ' ' + y; pen = true;
          lines += '<circle cx="' + x + '" cy="' + y + '" r="2.5" fill="' + color + '"><title>' + esc(p.text) + '</title></circle>';
        });
        lines += '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="2"/>';
      });
      body = svg(TH + 30, lines + svgText(TL, TH + 25, m.axis[0]) + svgText(W - 14, TH + 25, m.axis[1], 'end'));
      head = m.series.map(function (s, k) { return swatch(PALETTE[k % PALETTE.length], s.text); }).join('');
    }
    // 与内置组件一致的可引用标记，供“问问这个”使用
    el.setAttribute('data-apw-ref', String(block.label).slice(0, 60));
    el.setAttribute('data-apw-binding', String(block.bindingId || '').slice(0, 120));
    el.innerHTML = '<div style="border:1px solid #e2e8f0;border-radius:10px;background:#fff;color:#0f172a;padding:12px 14px;font:12px/1.5 -apple-system,BlinkMacSystemFont,sans-serif">' +
      '<div style="font-weight:600;font-size:13px">' + esc(block.label) + '</div><div style="margin:4px 0 8px">' + head + '</div>' + body +
      (m.notes.length ? '<div style="margin-top:6px;color:#64748b">' + esc(m.notes.join('；')) + '</div>' : '') + '</div>';
  }
  function renderStat(block, el, r) {
    var unit = block.derived && block.derived.unit ? ' ' + block.derived.unit : '';
    sdk.renderWidget(el, { kind: 'metric_grid', title: block.label, items: [{ label: block.label, value: r.visible[0] + unit }] });
    if (r.caption) {
      var cap = document.createElement('div');
      cap.style.cssText = 'font:11px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;color:#64748b;margin-top:4px';
      cap.textContent = r.caption;
      el.appendChild(cap);
    }
  }

  function renderBlock(block, res, el) {
    if (!el) { report(block, { rendered: false, reason: 'missing_placeholder' }); return; }
    if (!res || res.ok !== true) {
      note(el, 'error', block.label + ' · 读取失败', (res && res.error) || '来源暂时不可用；这不是业务清零。');
      report(block, { rendered: false, reason: 'read_failed', code: res && res.code });
      return;
    }
    var r = __blocks.evaluateBlock(block, __blocks.buildRoot(res));
    if (!r.ok) {
      // 运行态：用户已确认过的区块自然转空，保留桌面并明示业务空状态；其余都是错误
      if (r.state === 'empty' && sdk.mode === 'runtime') {
        note(el, 'empty', block.label + ' · 当前无记录', '来源读取正常，当前没有符合条件的记录（业务空状态），有数据后刷新即可恢复。');
        report(block, { rendered: true, state: 'empty', signature: r.signature, visible: [] });
        return;
      }
      note(el, 'error', block.label + ' · ' + (STATE_LABEL[r.state] || '无法显示'), r.reason);
      report(block, { rendered: false, state: r.state, signature: r.signature, visible: [] });
      return;
    }
    renderOk(block, el, r);
    report(block, { rendered: true, state: r.state, signature: r.signature, visible: r.visible });
  }

  function recheck() {
    // 渲染后页面脚本若清掉或隐藏了占位，核验必须失败
    list.forEach(function (block) {
      var prev = reports[block.id];
      if (!prev || prev.rendered !== true || prev.state === 'empty') return;
      var el = document.querySelector('[data-ap-block="' + block.id + '"]');
      var visible = prev.visible || [];
      var shown = el && el.isConnected && el.getClientRects().length > 0 && visible.every(function (t) { return textOf(el).indexOf(t) >= 0; });
      if (!shown) report(block, { rendered: false, reason: 'not_visible', state: prev.state, signature: prev.signature, visible: visible });
      else report(block, prev);
    });
  }

  async function invokeWithRetry(bindingId, args) {
    var res = await sdk.invoke(bindingId, args);
    if (res && res.code === 'RATE_LIMITED' && Number.isFinite(res.retry_after_sec) && res.retry_after_sec <= 8) {
      await new Promise(function (r) { setTimeout(r, res.retry_after_sec * 1000 + 100); });
      res = await sdk.invoke(bindingId, args);
    }
    return res;
  }

  async function mountAll() {
    if (running) return;
    running = true;
    try {
      // 同一绑定同一参数只读一次（服务端对相同调用有最短间隔）
      var groups = Object.create(null);
      list.forEach(function (b) {
        var key = b.bindingId + '|' + JSON.stringify(b.arguments || {});
        (groups[key] = groups[key] || { bindingId: b.bindingId, args: b.arguments || {}, blocks: [] }).blocks.push(b);
      });
      for (var key in groups) {
        var g = groups[key];
        var res;
        try { res = await invokeWithRetry(g.bindingId, g.args); } catch (e) { res = { ok: false, error: '读取失败' }; }
        g.blocks.forEach(function (b) { renderBlock(b, res, document.querySelector('[data-ap-block="' + b.id + '"]')); });
      }
      setTimeout(recheck, 1500);
    } finally { running = false; }
  }

  sdk.onEvent(function (ev) {
    if (ev.type === 'refresh') mountAll();
    if (ev.type === 'block_probe') recheck();
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountAll);
  else mountAll();
` +
  '})();';
