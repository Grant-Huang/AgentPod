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
  '  var __blocks = (' + EMBEDDED_BLOCK_ENGINE + ')(window.AgentPodDesktop?.__cardKit?.productionGap);\n' +
  String.raw`
  var sdk = window.AgentPodDesktop;
  var list = (window.__AP_BLOCKS__ || []);
  // 与内置图表共用的卡片外壳与文字测量。先取走再删除：页面脚本拿不到，也就换不掉
  var kit = sdk && sdk.__cardKit;
  if (sdk) delete sdk.__cardKit;
  if (!sdk || !list.length) return;
  var STATE_LABEL = {
    empty: '必需明细为空', missing_path: '字段路径在真实回包里不存在', type_error: '字段类型与声明不符',
    all_null: '字段值全为空', metadata_only: '路径指向元数据而非业务值', no_column: '声明的列不存在',
    zero_denominator: '分母为 0，无法计算'
  };
  var reports = Object.create(null);
  var running = false;
  var retryTimer = 0;

  function esc(v) {
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function note(el, tone, title, detail) {
    var color = tone === 'error' ? '#b91c1c' : tone === 'empty' ? '#475569' : '#0f172a';
    var bg = tone === 'error' ? '#fef2f2' : '#f8fafc';
    el.innerHTML = '<div role="status" style="border:1px solid #e2e8f0;background:' + bg + ';color:' + color +
      ';border-radius:8px;padding:8px 10px;font:12px/1.5 -apple-system,BlinkMacSystemFont,sans-serif">' +
      '<strong>' + esc(title) + '</strong>' + (detail ? '<div style="margin-top:2px;font-size:11px">' + esc(detail) + '</div>' : '') + '</div>';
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
      // 只有一张图时直接画在占位元素上，才能与同一行的其他卡片等高
      var box = el;
      if (block.derived || r.shown) {
        box = document.createElement('div');
        if (block.derived) box.style.marginTop = '6px';
        el.appendChild(box);
      }
      drawChart(block, box, r.chart);
    }
    if (r.shown) {
      var target = el;
      if (block.derived || r.chart) {
        target = document.createElement('div');
        target.style.marginTop = '6px';
        el.appendChild(target);
      }
      var columns = r.columns.map(function (c) { return { key: c.key, label: c.label }; });
      var rows = r.shown.map(function (row) {
        var o = {}; Object.keys(row).forEach(function (k) { o[k] = row[k]; }); return o;
      });
      // 表格列 key 可能含点号，行对象按原 key 存放，渲染器按 key 取值
      // 上面已有统计或图时不再重复区块名；引用标记仍用区块名
      var extra = block.derived || r.chart;
      if (extra) target.setAttribute('data-apw-ref', String(block.label).slice(0, 60));
      sdk.renderWidget(target, { kind: 'table', role: extra ? 'detail' : 'primary', title: extra ? '明细' : block.label, blockLabel: block.label, columns: columns, rows: rows, totalRows: r.rows, partialNote: r.coverage });
    }
  }
  // ── 图：几何与文字都来自内核算好的模型，这里只画，不再计算业务数 ──
  // 状态色只取冷色与中性色：红色只表示用户确认过的异常，琥珀与玫红容易被误读成预警
  var COLORS = kit ? [0, 1, 5, 7, 4, 3].map(function (i) { return kit.palette[i]; }) : [];
  var RED = '#DC2626';
  var patternSeq = 0;
  function colorOf(states, state, alert, unknown) {
    if (alert) return RED;
    if (state === null) return unknown;
    var i = states.indexOf(state);
    return COLORS[(i < 0 ? 0 : i) % COLORS.length];
  }
  function svgText(x, y, s, anchor, color) {
    return '<text x="' + x + '" y="' + y + '" font-size="11" text-anchor="' + (anchor || 'start') + '" fill="' + (color || '#475569') + '">' + esc(s) + '</text>';
  }
  function legendItem(color, s) {
    return '<span class="apw-leg-item"><span class="apw-leg-dot" style="background:' + color + '"></span><span>' + esc(s) + '</span></span>';
  }
  // 时间轴两端的原始时间文本可能很长：一行放不下时终点换到第二行。返回文字与所占高度
  function axisEnds(x1, x2, y, axis) {
    var two = kit.textW(axis[0]) + kit.textW(axis[1]) + 12 > x2 - x1;
    return { height: two ? 30 : 16, svg: svgText(x1, y + 12, axis[0]) + svgText(x2, y + (two ? 26 : 12), axis[1], 'end') };
  }
  function svgBox(block, W, H, inner) {
    return '<svg class="apw-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(block.label).replace(/"/g, '&quot;') + '">' + inner + '</svg>';
  }

  function drawTimeline(block, m, W) {
    // 每次绘制用新的图案 ID：同页多张图同名时，前一张被隐藏会让后面的斜纹失效
    var pid = 'ap-unknown-' + (++patternSeq);
    var states = m.legend.filter(function (l) { return l.state !== null && !l.alert; }).map(function (l) { return l.state; });
    var labelW = m.lanes.reduce(function (w, l) { return Math.max(w, kit.textW(l.label)); }, 0) + 10;
    var L = Math.min(150, Math.floor(W * 0.28), Math.max(36, Math.ceil(labelW)));
    var PW = W - L - 2, ROW = 22, out = '';
    m.lanes.forEach(function (lane, i) {
      var y = 2 + i * ROW;
      // 名称过长时截短显示，完整文字放在 title 里（悬停可见，也供核验比对）
      out += '<g><title>' + esc(lane.label) + '</title>' + svgText(L - 8, y + 12, kit.fitText(lane.label, L - 10), 'end', '#0f172a') + '</g>' +
        '<rect x="' + L + '" y="' + y + '" width="' + PW + '" height="16" rx="3" fill="#f8fafc"/>';
      lane.bars.forEach(function (b) {
        out += '<rect x="' + (L + b.x * PW).toFixed(1) + '" y="' + y + '" width="' + Math.max(1.5, b.w * PW).toFixed(1) + '" height="16" fill="' + colorOf(states, b.state, b.alert, 'url(#' + pid + ')') + '"><title>' +
          esc(lane.label + ' · ' + (b.state === null ? '未给出状态' : b.state) + ' · ' + b.fromText + ' → ' + b.toText) + '</title></rect>';
      });
    });
    var bottom = 2 + m.lanes.length * ROW, ends = axisEnds(L, L + PW, bottom, m.axis);
    var stripes = 'repeating-linear-gradient(45deg,#cbd5e1 0 3px,#f1f5f9 3px 6px)';
    return svgBox(block, W, bottom + ends.height,
      '<defs><pattern id="' + pid + '" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#f1f5f9"/><rect width="3" height="6" fill="#cbd5e1"/></pattern></defs>' + out + ends.svg) +
      '<div class="apw-legend">' + m.legend.map(function (l) { return legendItem(colorOf(states, l.state, l.alert, stripes), l.text); }).join('') + '</div>';
  }

  function drawAndon(m) {
    return '<div class="apw-andon-grid">' + m.tiles.map(function (t) {
      var tone = t.alert ? 'critical' : t.state === null ? 'unknown' : 'info';
      var marker = t.alert ? '<span class="apw-alert-mark" aria-label="异常">!</span>' : '';
      return '<div class="apw-andon-tile apw-andon-' + tone + '" style="overflow-wrap:anywhere">' + marker +
        '<div style="font-size:14px;font-weight:600">' + esc(t.label) + '</div><div style="font-size:12px">' + esc(t.text) + '</div></div>';
    }).join('') + '</div>';
  }

  // 横向条形：类别名能完整显示，累计占比直接写在右侧
  function drawPareto(m) {
    return m.items.map(function (t) {
      return '<div class="apw-rank"><span class="apw-rank-lbl">' + esc(t.label) + '</span>' +
        '<span class="apw-rank-bar"><i style="width:' + (t.h * 65).toFixed(1) + '%"></i><span style="white-space:nowrap">' + esc(t.text) + '</span></span>' +
        '<span class="apw-rank-cum" title="累计占比">' + esc(t.cumText) + '</span></div>';
    }).join('');
  }

  function drawTrend(block, m, W) {
    var TL = Math.max(28, Math.ceil(Math.max(kit.textW(m.range[0]), kit.textW(m.range[1]))) + 8), TW = W - TL - 6, TT = 8, TH = 150;
    var lines = [0, 0.5, 1].map(function (f) {
      var gy = TT + f * TH;
      return '<line x1="' + TL + '" y1="' + gy + '" x2="' + (W - 6) + '" y2="' + gy + '" stroke="#e2e8f0"' + (f === 1 ? '' : ' stroke-dasharray="3 3"') + '/>';
    }).join('') + svgText(TL - 6, TT + 4, m.range[1], 'end', '#64748b') + svgText(TL - 6, TT + TH + 3, m.range[0], 'end', '#64748b');
    m.series.forEach(function (s, k) {
      var color = COLORS[k % COLORS.length], d = '', dots = '', pen = false;
      s.points.forEach(function (p) {
        if (!p) { pen = false; return; }
        var x = (TL + p.x * TW).toFixed(1), y = (TT + (1 - p.y) * TH).toFixed(1);
        d += (pen ? 'L' : 'M') + x + ' ' + y; pen = true;
        dots += '<circle cx="' + x + '" cy="' + y + '" r="3" fill="' + color + '" stroke="#fff"><title>' + esc(p.text) + '</title></circle>';
      });
      lines += '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="2"/>' + dots;
    });
    var ends = axisEnds(TL, W - 6, TT + TH + 2, m.axis);
    // 短时段序列在空间足够时直接标时，触屏用户也能定位低谷。
    var right = TL + kit.textW(m.axis[0]);
    m.ticks.slice(1, -1).forEach(function (tick) {
      var label = tick.label, mid = TL + tick.x * TW, half = kit.textW(label) / 2;
      if (mid - half < right + 8 || mid + half + 8 > W - 6 - kit.textW(m.axis[1])) return;
      ends.svg += svgText(mid, TT + TH + 14, label, 'middle');
      right = mid + half;
    });
    return svgBox(block, W, TT + TH + 2 + ends.height, lines + ends.svg) +
      '<div class="apw-legend">' + m.series.map(function (s, k) { return legendItem(COLORS[k % COLORS.length], s.text); }).join('') + '</div>';
  }

  // 价值流图：一道工序一格（在制三角 → 工序框，下面是时间阶梯），放不下就换行。阶梯的宽度不代表时长
  function drawVsm(block, m, W) {
    var K = Math.max(1, Math.min(m.steps.length, Math.floor(W / 200))), CW = W / K, TOP = 62, RH = 152, out = '';
    var LINE = '#94a3b8', INK = '#0f172a', BLUE = COLORS[0];
    // 放不下的文字截短显示，完整文字放在 title 里
    function fit(x, y, s, px, anchor, color) { return '<g><title>' + esc(s) + '</title>' + svgText(x.toFixed(1), y, kit.fitText(s, px), anchor, color) + '</g>'; }
    function line(x1, y1, x2, y2, extra) { return '<line x1="' + x1.toFixed(1) + '" y1="' + y1 + '" x2="' + x2.toFixed(1) + '" y2="' + y2 + '" stroke="' + LINE + '"' + (extra || '') + '/>'; }
    // 供应商、客户与信息流：来源没有的写“未提供”，不留空也不编造
    var EW = Math.min(130, W * 0.36);
    [[1, '供应商', '到货频次 未提供'], [W - EW - 1, '客户', m.takt]].forEach(function (e) {
      out += '<rect x="' + e[0].toFixed(1) + '" y="1" width="' + EW.toFixed(1) + '" height="38" rx="3" fill="#f8fafc" stroke="' + LINE + '"/>' +
        fit(e[0] + EW / 2, 16, e[1], EW - 8, 'middle', INK) + fit(e[0] + EW / 2, 31, e[2], EW - 8, 'middle');
    });
    out += line(EW + 6, 27, W - EW - 6, 27, ' stroke-dasharray="4 3"') + fit(W / 2, 21, '信息流 未提供', W - 2 * EW - 12, 'middle', '#64748b');
    m.steps.forEach(function (s, i) {
      var x = (i % K) * CW, y = TOP + Math.floor(i / K) * RH, A = CW * 0.42, bx = x + A, bw = CW - A - 10, mid = x + A / 2;
      var tone = s.longest ? INK : '#64748b';
      out += '<path d="M' + mid.toFixed(1) + ' ' + y + 'l17 30h-34z" fill="#f1f5f9" stroke="' + tone + '" stroke-width="' + (s.longest ? 2 : 1) + '"/>' + svgText(mid.toFixed(1), y + 25, 'I', 'middle', tone) +
        fit(mid, y + 46, '在制 ' + s.wip, A - 6, 'middle') + (s.move ? fit(mid, y + 60, '搬运 ' + s.move, A - 6, 'middle') : '');
      // 流向：三角 → 工序框 → 下一格
      out += line(mid + 20, y + 20, bx - 5, y + 20) + '<path d="M' + bx.toFixed(1) + ' ' + (y + 20) + 'l-6 -3.5v7z" fill="' + LINE + '"/>';
      if (i < m.steps.length - 1) out += line(bx + bw, y + 20, x + CW, y + 20);
      out += '<rect x="' + bx.toFixed(1) + '" y="' + (y - 4) + '" width="' + bw.toFixed(1) + '" height="60" rx="3" fill="#fff" stroke="' + BLUE + '"/>' +
        '<rect x="' + bx.toFixed(1) + '" y="' + (y - 4) + '" width="' + bw.toFixed(1) + '" height="20" rx="3" fill="' + BLUE + '" fill-opacity="0.12"/>' +
        fit(bx + bw / 2, y + 10, s.label, bw - 8, 'middle', INK) + fit(bx + 6, y + 31, '加工 ' + s.process, bw - 10) + fit(bx + 6, y + 47, '经过 ' + s.count, bw - 10);
      // 时间阶梯：高处是等待，低处是加工
      var hi = y + 88, lo = y + 108;
      out += '<path d="M' + x.toFixed(1) + ' ' + lo + 'V' + hi + 'H' + bx.toFixed(1) + 'V' + lo + '" fill="none" stroke="' + tone + '" stroke-width="' + (s.longest ? 2.5 : 1.5) + '"/>' +
        '<path d="M' + bx.toFixed(1) + ' ' + lo + 'H' + (x + CW).toFixed(1) + '" stroke="' + BLUE + '" stroke-width="1.5"/>' +
        fit(mid, hi - 6, s.wait, A - 6, 'middle', INK) + fit(bx + (CW - A) / 2, lo + 15, s.process, CW - A - 8, 'middle', BLUE);
    });
    return svgBox(block, W, TOP + Math.ceil(m.steps.length / K) * RH - 22, out);
  }

  function drawChart(block, el, m) {
    // 与内置组件一致的可引用标记，供“问问这个”使用
    // 页面在占位元素上自己写了引用名的不覆盖
    if (!el.getAttribute('data-apw-ref')) el.setAttribute('data-apw-ref', String(block.label).slice(0, 60));
    el.setAttribute('data-apw-binding', String(block.bindingId || '').slice(0, 120));
    var info = m.gap ? '<strong>' + esc(m.gap) + '</strong>'
      : m.kind === 'andon' ? '<strong>' + esc(m.summary) + '</strong>'
      : m.kind === 'pareto' ? '<strong>' + esc(m.total) + '</strong><span>右列为累计占比</span>'
      : m.kind === 'vsm' ? m.summary.map(function (s, i) { return i ? '<span>' + esc(s) + '</span>' : '<strong>' + esc(s) + '</strong>'; }).join('') : '';
    kit.mountCard(el, {
      title: block.label,
      info: info,
      draw: function (W) {
        return m.kind === 'timeline' ? drawTimeline(block, m, W) : m.kind === 'andon' ? drawAndon(m) : m.kind === 'pareto' ? drawPareto(m) : m.kind === 'vsm' ? drawVsm(block, m, W) : drawTrend(block, m, W);
      },
      footer: m.notes.length ? '<div class="apw-meta-bar"><span>' + esc(m.notes.join('；')) + '</span></div>' : ''
    });
  }
  function renderStat(block, el, r) {
    var unit = block.derived && block.derived.unit ? ' ' + block.derived.unit : '';
    sdk.renderWidget(el, { kind: 'metric_grid', items: [{ label: block.label, value: r.visible[0] + unit }] });
    if (r.caption) {
      var cap = document.createElement('div');
      cap.style.cssText = 'font:11px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;color:#64748b;margin-top:4px';
      // 统计值只覆盖已读取的部分时必须写明，否则会被当成全部
      cap.textContent = r.caption + (r.coverage ? '；只统计已读取的部分：' + r.coverage : '');
      el.appendChild(cap);
    }
  }

  // 限频不是来源失败：刚读过的内容仍有效，保留它并说明何时补读
  function waitNote(el, seconds) {
    var old = el.querySelector('[data-ap-wait]');
    if (old) old.remove();
    if (!seconds) return;
    var tip = document.createElement('div');
    tip.setAttribute('data-ap-wait', '');
    tip.style.cssText = 'font:11px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;color:#64748b;margin-top:4px';
    tip.textContent = '刚刚读取过，约 ' + seconds + ' 秒后自动更新';
    el.appendChild(tip);
  }

  function renderBlock(block, res, el) {
    if (!el) { report(block, { rendered: false, reason: 'missing_placeholder' }); return; }
    if (res && res.code === 'RATE_LIMITED' && res.retry_after_sec > 0 && reports[block.id] && el.childNodes.length) {
      waitNote(el, Math.ceil(res.retry_after_sec));
      return;
    }
    waitNote(el, 0);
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

  // only 有值时只补读这些分组；其余分组刚读过，再读又会被限频
  async function mountAll(only) {
    if (running) return;
    running = true;
    clearTimeout(retryTimer);
    var waiting = [], wait = 0;
    try {
      // 同一绑定同一参数只读一次（服务端对相同调用有最短间隔）
      var groups = Object.create(null);
      list.forEach(function (b) {
        var key = b.bindingId + '|' + JSON.stringify(b.arguments || {});
        (groups[key] = groups[key] || { bindingId: b.bindingId, args: b.arguments || {}, blocks: [] }).blocks.push(b);
      });
      for (var key in groups) {
        if (only && only.indexOf(key) < 0) continue;
        var g = groups[key];
        var res;
        try { res = await invokeWithRetry(g.bindingId, g.args); } catch (e) { res = { ok: false, error: '读取失败' }; }
        if (res && res.code === 'RATE_LIMITED' && res.retry_after_sec > 0) { waiting.push(key); wait = Math.max(wait, res.retry_after_sec); }
        g.blocks.forEach(function (b) { renderBlock(b, res, document.querySelector('[data-ap-block="' + b.id + '"]')); });
      }
      setTimeout(recheck, 1500);
    } finally {
      running = false;
      if (waiting.length) retryTimer = setTimeout(function () { mountAll(waiting); }, wait * 1000 + 200);
    }
  }

  sdk.onEvent(function (ev) {
    if (ev.type === 'refresh') mountAll();
    if (ev.type === 'block_probe') recheck();
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { mountAll(); });
  else mountAll();
` +
  '})();';
