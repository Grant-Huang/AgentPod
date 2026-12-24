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
    // 声明了统计：先画统计值；同时声明了展示列的，再在下面画明细表
    if (block.type !== 'list' || block.derived) renderStat(block, el, r);
    if (r.shown) {
      var target = el;
      if (block.derived) {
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
