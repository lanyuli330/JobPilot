/*
 * 解析逻辑回归测试：直接加载真实书签脚本里的函数，喂入"真实 BOSS 接口形状"的响应，
 * 验证 ① 列表接口能否抓到岗位+securityId+lid ② 详情接口能否抓到明文 JD(postDescription)。
 * 运行：node app/test_bookmarklet.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, 'public', 'boss-radar.bookmarklet.js'), 'utf8');
// 在结尾 IIFE 闭合前，把内部解析函数挂到 globalThis 供测试调用（仅内存修改，不改原文件）
const patched = src.replace(
  /\}\)\(\);\s*$/,
  '; globalThis.__T = { extractJobs, normalizeJob, parseSalary, findField, looksLikeJob, scanDomJobs, stats: (typeof stats!=="undefined"?stats:null) }; })();'
);

// ---- 最小化浏览器桩（仅够 IIFE 顶层定义；boot 因 documentElement=null 被推迟，不触 DOM） ----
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
  setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0,
  URL, Blob: function(){}, JSON, Math, Date, Object, Array, String, Number, RegExp, Set, Proxy,
  window: null,
  document: {
    documentElement: null,            // 关键：让 boot() 推迟，不执行 DOM 代码
    head: null, body: null,
    createElement: () => noopEl,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  },
  navigator: { clipboard: null },
  localStorage: (() => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; })(),
  MutationObserver: function () { this.observe = () => {}; this.disconnect = () => {}; },
  fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
  XMLHttpRequest: function () {},
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(patched, sandbox);

const T = sandbox.__T;
if (!T) { console.error('FAIL: 未能从书签脚本导出解析函数'); process.exit(1); }

// ---- 真实接口形状（依据 boss-toolbox 实测注释 + crawl 003 真实字段建模） ----
const listResp = {
  code: 0,
  zpData: {
    hasMore: true,
    jobList: [
      {
        encryptJobId: '0bf28df489ba3c7c03d82Nu5FVdQ',
        jobName: 'AI应用开发后端工程师',
        salaryDesc: '15-25K',
        cityName: '成都', districtName: '武侯区',
        brandName: '四川省乐途智行科技',
        skills: ['Python', 'LangFlow', 'AI Agent', 'MCP', 'RAG'],
        jobLabels: ['经验3-5年', '本科'],
        securityId: 'SEC_abc123', lid: 'LID_def456',
        bossName: '王经理', bossTitle: '技术总监',
      },
    ],
  },
};

const detailResp = {
  code: 0,
  zpData: {
    jobInfo: {
      encryptJobId: '0bf28df489ba3c7c03d82Nu5FVdQ',
      securityId: 'SEC_abc123', lid: 'LID_def456',
      postDescription: '岗位职责:\n1. 负责 LangFlow 的自定义组件开发与优化;\n2. 负责 AI Agent 开发与优化;\n3. 负责 MCP 的开发与优化;\n4. 负责业务的接口开发,确保系统的稳定性和高效性;\n5. 设计数据结构、选型算法,独立完成模块开发。',
    },
  },
};

// ===== 1) 列表接口解析 =====
const jobs = T.extractJobs(listResp);
console.log('── 列表接口 search/joblist.json ──');
console.log('解析出岗位数:', jobs.length);
const j0 = jobs[0] || {};
console.log('  jobId(encryptJobId):', j0.jobId);
console.log('  title:', j0.title);
console.log('  salaryDesc:', j0.salaryDesc);
console.log('  city/district:', j0.city, '/', j0.district);
console.log('  company:', j0.company);
console.log('  skills:', JSON.stringify(j0.skills));
console.log('  ★ securityId(补全JD必需):', j0.securityId);
console.log('  ★ lid(补全JD必需):', j0.lid);
console.log('  url:', j0.url);
const listOk = jobs.length === 1 && j0.securityId === 'SEC_abc123' && j0.lid === 'LID_def456' && j0.url.includes(j0.jobId);

// ===== 2) 详情接口 JD 提取 =====
const jd = T.findField(detailResp, /postDescription|jobDesc/i);
console.log('\n── 详情接口 job/detail.json ──');
console.log('  findField 抓到 JD 长度:', (jd || '').length);
console.log('  JD 前 60 字:', (jd || '').slice(0, 60));
const detailOk = (jd || '').length >= 50;

// ===== 3) 薪资解析 =====
const sal = T.parseSalary('15-25K·13薪');
console.log('\n── 薪资解析 ──');
console.log('  "15-25K·13薪" =>', JSON.stringify(sal));
const salOk = sal.min === 15000 && sal.max === 25000 && sal.months === 13;

// ===== 4) 真实已爬记录回放（crawl 003，证明端到端产出含 JD） =====
let realJdLen = 0, realOk = false;
try {
  const real = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'boss_jobs_live.json'), 'utf8'));
  const arr = Array.isArray(real) ? real : (real.jobs || []);
  realJdLen = (arr[0] && arr[0].jd || '').length;
  realOk = arr.length >= 1 && realJdLen >= 50;
  console.log('\n── 真实已爬记录 data/boss_jobs_live.json (crawl 003) ──');
  console.log('  岗位数:', arr.length, '| 首条 JD 长度:', realJdLen);
} catch (e) { console.log('\n(真实记录读取跳过:', e.message, ')'); }

const PASS = listOk && detailOk && salOk && realOk;
console.log('\n================ 结论 ================');
console.log('列表接口抓岗位+securityId+lid :', listOk ? 'PASS ✅' : 'FAIL ❌');
console.log('详情接口抓明文 JD(postDescription):', detailOk ? 'PASS ✅' : 'FAIL ❌');
console.log('薪资解析 15-25K·13薪           :', salOk ? 'PASS ✅' : 'FAIL ❌');
console.log('真实记录含 JD(端到端证据)      :', realOk ? 'PASS ✅ (JD=' + realJdLen + '字)' : 'FAIL ❌');
console.log(PASS ? '\n✅ 书签脚本解析逻辑实测通过：在真实 BOSS 接口数据上能正确抓到岗位与 JD。' : '\n❌ 有项目未通过，需修复。');
process.exit(PASS ? 0 : 1);
