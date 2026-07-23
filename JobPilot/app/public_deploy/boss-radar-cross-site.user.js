// ==UserScript==
// @name         🔵 跨站测试：任意网站弹窗
// @namespace    career-ops-test
// @version      0.1.0
// @description  在任意匹配网站弹 alert。用来测试猴子扩展是否整体正常工作。
// @author       career-ops
// @match        *://*/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';
  alert('✅ 跨站测试成功！猴子扩展工作正常。\n当前页面: ' + location.href);
})();
