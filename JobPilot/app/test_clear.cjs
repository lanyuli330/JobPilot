// 验证工作台「清空岗位库」按钮：点击后弹页面内确认框，点「确定清空」才真正清空 localStorage + 刷新视图
const fs = require('fs');
const { JSDOM } = require('C:/Users/Windows11/.workbuddy/binaries/node/workspace/node_modules/jsdom');

const html = fs.readFileSync('E:/AI_learning_project/career-ops/app/public/index.html', 'utf8');
const sample = [
  { jobId: 'j1', title: 'AI Agent', company: 'A', city: '成都', url: 'u1' },
  { jobId: 'j2', title: '大模型', company: 'B', city: '成都', url: 'u2' },
];
const dom = new JSDOM(html, {
  runScripts: 'dangerously',
  url: 'https://cbf28506b7384231b6cf4af37797d40e.app.codebuddy.work/index.html',
  beforeParse(window) {
    window.confirm = () => true;
    window.fetch = () => Promise.reject(new Error('no net in test'));
    window.navigator.clipboard = { writeText() {} };
  },
});
const { window } = dom;
const KEY = 'bossLocalJobs';

let pass = true;
const assert = (cond, msg) => { console.log((cond ? 'PASS ✅ ' : 'FAIL ❌ ') + msg); if (!cond) pass = false; };
const tick = () => new Promise((r) => setTimeout(r, 0));

(async () => {
  // 预置本地岗位后点「刷新」按钮触发真实渲染路径
  window.localStorage.setItem(KEY, JSON.stringify(sample));
  window.document.getElementById('jobsRefresh').click();
  await tick();
  const gridBefore = (window.document.getElementById('jobsGrid') || {}).innerHTML || '';
  assert(!gridBefore.includes('还没有岗位') && gridBefore.includes('AI Agent'), '渲染出 2 个岗位');

  // 点击「清空岗位库」→ 弹确认框，但暂不清除
  window.document.getElementById('jobsClear').click();
  await tick();
  const modal = window.document.getElementById('confirmModal');
  assert(modal && modal.style.display === 'flex', '点击清空后弹出页面内确认框（未被原生 confirm 静默拦截）');
  assert(JSON.parse(window.localStorage.getItem(KEY) || '[]').length === 2, '确认前岗位仍在（未误删）');

  // 点「确定清空」
  window.document.getElementById('confirmOk').click();
  await tick(); // 等 await confirmDialog 的微任务续体执行完
  const after = window.localStorage.getItem(KEY);
  const gridAfter = (window.document.getElementById('jobsGrid') || {}).innerHTML || '';
  assert(after === null || after === '[]' || JSON.parse(after || '[]').length === 0, '点确定后 localStorage 已清空');
  assert(gridAfter.includes('还没有岗位') || gridAfter.trim() === '', '点确定后网格显示空态');
  assert(modal.style.display === 'none', '确认后弹窗已关闭');

  console.log(pass ? '\n全部通过 ✅' : '\n存在失败 ❌');
  process.exit(pass ? 0 : 1);
})();
