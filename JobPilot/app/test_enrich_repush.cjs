/*
 * 回归测试：验证"补全 JD 后会重新带 JD 推回工作台"（v2.4.0 修复点）。
 * 复现线上真实 bug：列表抓到岗位后立刻推回(pushed=true)，之后 enrich 补了 JD，
 * 但岗位仍标记 pushed=true → 工作台永远收不到 JD。
 * 运行：node app/test_enrich_repush.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const nodeSetTimeout = setTimeout;
const nodeClearTimeout = clearTimeout;

// 捕获推回消息
const captured = [];
const fakeWb = {
  closed: false,
  focus() {},
  postMessage(msg) { captured.push(msg); },
};

const src = fs.readFileSync(path.join(__dirname, 'public', 'boss-radar.bookmarklet.js'), 'utf8');
const patched = src.replace(
  /\}\)\(\);\s*$/,
  '; globalThis.__T = { collector, extractJobs, normalizeJob, parseSalary, findField, loadDB, saveDB }; })();'
);

// 预置一个"已被推回但无 JD"的岗位（模拟线上 bug 现场）
const store = new Map();
const seed = {
  JOB1: { jobId: 'JOB1', title: 'AI应用开发', securityId: 'SEC_abc123', lid: 'LID_def456', jd: '', pushed: true, city: '成都', company: 'X', skills: ['Python'] },
};
store.set('__bossRadar_jobs', JSON.stringify(seed));
store.set('__bossRadar_cfg', JSON.stringify({ autoPush: true, autoEnrich: true }));

const noopEl = new Proxy({}, {
  get(t, k) {
    if (k === 'querySelector' || k === 'querySelectorAll') return () => [];
    if (k === 'appendChild' || k === 'removeChild' || k === 'remove' || k === 'addEventListener') return () => {};
    if (k === 'style') return {};
    if (k === 'classList') return { contains: () => false };
    if (k === 'closest') return () => null;
    if (k === 'getAttribute') return () => '';
    if (k === 'textContent' || k === 'innerHTML') return '';
    return undefined;
  },
  set() { return true; },
});
const sandbox = {
  console,
  setInterval: () => 0, clearInterval: () => {},
  setTimeout: (fn) => nodeSetTimeout(fn, 0), clearTimeout: (id) => nodeClearTimeout(id),
  URL, Blob: function () {}, JSON, Math, Date, Object, Array, String, Number, RegExp, Set, Proxy,
  window: null,
  open: () => fakeWb,            // 关键：让 resolveWB 拿到可用窗口，触发 postMessage
  addEventListener: () => {},
  document: {
    documentElement: null, head: null, body: null,
    createElement: () => noopEl,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  },
  navigator: { clipboard: null },
  localStorage: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  },
  MutationObserver: function () { this.observe = () => {}; this.disconnect = () => {}; },
  // 详情接口桩：返回含明文 JD 的响应
  fetch: () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve({ code: 0, zpData: { jobInfo: { encryptJobId: 'JOB1', securityId: 'SEC_abc123', lid: 'LID_def456', postDescription: '岗位职责:\n1. 负责 LangFlow 的自定义组件开发与优化;\n2. 负责 AI Agent 开发与优化;\n3. 负责 MCP 的开发与优化;\n4. 负责业务的接口开发,确保系统的稳定性和高效性。' } } }),
    text: () => Promise.resolve('{}'),
  }),
  XMLHttpRequest: function () {},
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(patched, sandbox);

const T = sandbox.__T;
if (!T || !T.collector) { console.error('FAIL: 未能导出 collector'); process.exit(1); }

(async () => {
  // 执行补全 JD（模拟采集结束后自动触发）
  await T.collector.enrichDetails(5);

  // 1) DB 内该岗位应已写入 JD 并重置为待推回
  const db = JSON.parse(store.get('__bossRadar_jobs'));
  const job = db.JOB1;
  const dbJdOk = (job.jd || '').length >= 50;
  const dbPushedOk = job.pushed === false;

  // 2) 应产生一次带 JD 的推回消息
  const pushedJob = captured.length ? (captured[captured.length - 1].jobs || []).find((j) => j.jobId === 'JOB1') : null;
  const pushOk = !!pushedJob && (pushedJob.jd || '').length >= 50;

  console.log('── v2.4.0 JD 补全 + 重新推回 测试 ──');
  console.log('  补全后 DB 中 JD 长度 :', (job.jd || '').length, dbJdOk ? '✅' : '❌');
  console.log('  补全后 pushed 置回 false :', job.pushed, dbPushedOk ? '✅' : '❌');
  console.log('  推回消息含 JD 正文   :', pushOk ? '✅ (长度 ' + (pushedJob.jd || '').length + ')' : '❌', '（捕获到 ' + captured.length + ' 次推回）');

  const PASS = dbJdOk && dbPushedOk && pushOk;
  console.log('\n================ 结论 ================');
  console.log(PASS
    ? '✅ 修复生效：补全 JD 后岗位会重新带 JD 推回工作台，工作台不再只有空壳岗位。'
    : '❌ 修复未生效，需检查 enrichDetails 的推回逻辑。');
  process.exit(PASS ? 0 : 1);
})();
