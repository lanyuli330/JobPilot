// ==UserScript==
// @name         🔴 油猴诊断测试（仅此一个红字）
// @namespace    career-ops-test
// @version      0.1.0
// @description  极简诊断：如果此脚本能显示，说明篡改猴可以注入 zhipin.com。如果不能 → 篡改猴本身的问题。
// @author       career-ops
// @match        https://www.zhipin.com/*
// @match        https://zhipin.com/*
// @match        https://*.zhipin.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';
  // 不依赖任何 API、不读 localStorage、不用 GM_addStyle——纯 DOM 操作
  var el = document.createElement('div');
  el.textContent = '✅ 油猴注入成功！如果你看到这行字，篡改猴工作正常。';
  el.style.cssText =
    'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);' +
    'z-index:9999999;background:#b91c1c;color:#fff;font:bold 24px sans-serif;' +
    'padding:24px 36px;border-radius:16px;box-shadow:0 16px 48px rgba(0,0,0,.6);';
  // 挂载策略：优先 <html>，兜底 <body> 或 <head>
  function mount() {
    try {
      var root = document.documentElement || document.body || document.head;
      if (root) { root.appendChild(el); return true; }
    } catch (e) {}
    return false;
  }
  if (!mount()) {
    // DOM 还没就绪就等
    var n = 0;
    var t = setInterval(function () {
      if (mount() || ++n > 200) clearInterval(t);
    }, 100);
  }
})();
