/*
 * 验证工作台岗位卡片的「爬取时间」展示 + 排序逻辑
 * 直接从 index.html 抽取 esc / fmtTime / jobCard 三个真实函数，在 vm 中执行断言。
 */
const fs = require('fs');
const vm = require('vm');
const HTML = 'E:/AI_learning_project/career-ops/app/public/index.html';

const html = fs.readFileSync(HTML, 'utf8');

// 括号配平提取顶层函数声明（函数体内无嵌套 function 声明）
function extractFn(src, name) {
  const idx = src.indexOf('function ' + name);
  if (idx < 0) throw new Error('未找到函数: ' + name);
  const open = src.indexOf('{', idx);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(idx, i + 1); }
  }
  throw new Error('括号未配平: ' + name);
}

const code = [extractFn(html, 'esc'), extractFn(html, 'fmtTime'), extractFn(html, 'jobCard')].join('\n');
const ctx = {};
vm.createContext(ctx);
vm.runInContext(code, ctx);
const { jobCard, fmtTime } = ctx;

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log('  - PASS', name); }
  else { fail++; console.log('  - FAIL', name); }
}

// 1) fmtTime
const ft = fmtTime(new Date().toISOString());
ok('fmtTime 输出 MM-DD HH:mm 格式', /^\d{2}-\d{2} \d{2}:\d{2}$/.test(ft));
ok('fmtTime 空值返回空串', fmtTime('') === '');
ok('fmtTime 非法值返回空串', fmtTime('not-a-date') === '');

// 2) 新岗位（1分钟前）→ 标「🆕 新爬取」+「有JD」
const c1 = jobCard({ jobId: 'j1', title: '测试岗', company: '某司', city: '成都', salaryDesc: '20-40K', jd: 'x'.repeat(60), capturedAt: new Date(Date.now() - 60 * 1000).toISOString() });
ok('卡片含「爬取」时间', c1.includes('爬取'));
ok('10 分钟内标「🆕 新爬取」', c1.includes('🆕 新爬取'));
ok('JD≥50 字标「有JD」', c1.includes('有JD'));
ok('显示公司/城市/薪资', c1.includes('某司') && c1.includes('成都') && c1.includes('20-40K'));

// 3) 老岗位（2小时前）→ 不标新
const c2 = jobCard({ jobId: 'j2', title: '老岗', jd: 'y'.repeat(60), capturedAt: new Date(Date.now() - 2 * 3600 * 1000).toISOString() });
ok('2 小时前不标「🆕 新爬取」', !c2.includes('🆕 新爬取'));
ok('老岗仍显示爬取时间', c2.includes('爬取'));

// 4) 无 capturedAt → 时间显示「—」
const c3 = jobCard({ jobId: 'j3', title: '无时间', jd: 'z'.repeat(60) });
ok('无 capturedAt 时显示「—」', c3.includes('爬取 —'));

// 5) lastSeen 晚于 capturedAt >1 分钟 → 显示「更新」
const c4 = jobCard({ jobId: 'j4', title: '更新岗', jd: 'w'.repeat(60), capturedAt: new Date(Date.now() - 30 * 60 * 1000).toISOString(), lastSeen: new Date(Date.now() - 2 * 60 * 1000).toISOString() });
ok('lastSeen 晚于 capturedAt 显示「更新」', c4.includes('更新'));

// 6) 短 JD → 不标「有JD」，显示占位
const c5 = jobCard({ jobId: 'j5', title: '短JD', jd: '短', capturedAt: new Date().toISOString() });
ok('短 JD 不标「有JD」', !c5.includes('有JD'));
ok('短 JD 显示「暂无 JD 正文」', c5.includes('暂无 JD 正文'));

// 7) 排序逻辑（复制 loadJobs 中的排序）
function sortJobs(jobs) {
  return jobs.slice().sort((a, b) => {
    const ta = new Date(a.lastSeen || a.capturedAt || 0).getTime() || 0;
    const tb = new Date(b.lastSeen || b.capturedAt || 0).getTime() || 0;
    return tb - ta;
  });
}
const arr = [
  { jobId: 'a', capturedAt: new Date(Date.now() - 100 * 1000).toISOString() },
  { jobId: 'b', capturedAt: new Date(Date.now() - 10000 * 1000).toISOString() },
  { jobId: 'c', capturedAt: new Date(Date.now() - 5000 * 1000).toISOString() },
];
const sorted = sortJobs(arr);
ok('排序：最新的排第一', sorted[0].jobId === 'a');
ok('排序：最老的排最后', sorted[2].jobId === 'b');

// 8) lastSeen 优先于 capturedAt 排序（最近更新的冒泡到前）
// x 的首爬很旧(capturedAt 很久前)，但最近刚更新(lastSeen 5秒前)；y 首爬 100 秒前且无 lastSeen
const arr2 = [
  { jobId: 'x', capturedAt: new Date(Date.now() - 9999 * 1000).toISOString(), lastSeen: new Date(Date.now() - 5 * 1000).toISOString() },
  { jobId: 'y', capturedAt: new Date(Date.now() - 100 * 1000).toISOString() },
];
ok('排序：lastSeen 更新的冒泡到前', sortJobs(arr2)[0].jobId === 'x');

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
