// ==UserScript==
// @name         🔴 终极诊断：Alert 弹窗版
// @namespace    career-ops-test
// @version      0.2.0
// @description  用原生 alert 测试注入。如果这个都不弹窗 → 猴子扩展本身没注入。
// @author       career-ops
// @match        https://www.zhipin.com/*
// @match        https://zhipin.com/*
// @match        https://*.zhipin.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';
  alert('✅ 注入成功！如果你看到这个弹窗，说明猴子扩展可以正常注入 zhipin.com。');
})();
