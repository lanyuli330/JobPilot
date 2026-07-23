// 从真实源码抽取 upsertJobs 函数，验证「补 JD / JD 变化 → 重置 pushed=false 重新推回」修复
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, 'public', 'boss-radar.bookmarklet.js');
const src = fs.readFileSync(FILE, 'utf8');

// 静态确认：修复代码确实存在于源码
const hasFix =
  /firstJd/.test(src) &&
  /jdChanged/.test(src) &&
  /pushed: \(firstJd \|\| jdChanged\) \? false : \(prev\.pushed \|\| false\)/.test(src);
console.log((hasFix ? '✓ ' : '✗ ') + '源码含 pushed 重置修复');

// 抽取整个 function upsertJobs 定义（大括号平衡扫描）
function extractFn(src, name) {
  const start = src.indexOf('function ' + name);
  if (start < 0) return null;
  let i = src.indexOf('{', start);
  let depth = 0, j = i;
  for (; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') { depth--; if (depth === 0) break; }
  }
  return src.slice(start, j + 1);
}

const fnCode = extractFn(src, 'upsertJobs');
if (!fnCode) { console.log('✗ 未能抽取 upsertJobs'); process.exit(1); }

// 在可控作用域用 eval 定义 upsertJobs，使其操作本作用域的 DB / saveDB
let DB = {};
let saveDB = function () {};
eval(fnCode); // 定义 function upsertJobs
if (typeof upsertJobs !== 'function') { console.log('✗ eval 后未定义 upsertJobs'); process.exit(1); }

let pass = hasFix ? 1 : 0, total = 7;
function ok(name, cond) { console.log((cond ? '✓ ' : '✗ ') + name); if (cond) pass++; }

// 场景1：列表已推回(pushed=true, 无JD)，现在补 JD → 必须重新推回(pushed=false)
DB = { a: { jobId: 'a', title: 'X', jd: '', pushed: true } };
upsertJobs([{ jobId: 'a', jd: '岗位职责：负责大模型应用开发与落地。', pushed: false, source: 'boss-dom', capturedAt: new Date().toISOString() }]);
ok('已推回岗位补 JD → pushed 重置为 false（重新推回）', DB.a.pushed === false);
ok('已推回岗位补 JD → jd 字段已写入', (DB.a.jd || '').indexOf('大模型') >= 0);

// 场景2：已推回且已有 JD，JD 内容变化 → 重新推回(pushed=false)
DB = { b: { jobId: 'b', title: 'Y', jd: '旧JD内容', pushed: true } };
upsertJobs([{ jobId: 'b', jd: '新JD内容完全不同', pushed: false, source: 'boss-dom', capturedAt: new Date().toISOString() }]);
ok('JD 内容变化 → pushed 重置为 false（重新推回）', DB.b.pushed === false);

// 场景3：已推回且 JD 没变 → 保持 pushed=true（不重复推）
DB = { c: { jobId: 'c', title: 'Z', jd: 'sameJD', pushed: true } };
upsertJobs([{ jobId: 'c', jd: 'sameJD', pushed: false, source: 'boss-dom', capturedAt: new Date().toISOString() }]);
ok('JD 未变化 → 保持 pushed=true（不重复推）', DB.c.pushed === true);

// 场景4：全新岗位（带 JD）入库 → pushed=false 待推回
DB = {};
const r4 = upsertJobs([{ jobId: 'd', title: '新', jd: '岗位职责描述', pushed: false, source: 'boss-dom', capturedAt: new Date().toISOString() }]);
ok('全新岗位带 JD 入库 → added=1 且 pushed=false', r4.added === 1 && DB.d.pushed === false);

// 场景5：极短噪声 jd（<5字）不触发重置（避免把噪声当 JD 重推）
DB = { e: { jobId: 'e', jd: '', pushed: true } };
upsertJobs([{ jobId: 'e', jd: 'abc', pushed: false, source: 'boss-dom', capturedAt: new Date().toISOString() }]);
ok('极短 jd(<5字) 不触发重置', DB.e.pushed === true);

console.log('\n结果: ' + pass + '/' + total + ' 通过');
process.exit(pass === total ? 0 : 1);
