// 源码级回归：验证「补全JD」已从「单次最多 12 条」改为「一键连续补全部缺 JD 岗位」(v2.7.6)
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, 'public', 'boss-radar.bookmarklet.js');
const src = fs.readFileSync(FILE, 'utf8');

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log('✓ ' + name); }
  else { fail++; console.log('✗ ' + name); }
}

// 抽取 enrichDetails 函数体
const m = src.match(/async enrichDetails\([\s\S]*?\n    \},/);
ok('能定位 enrichDetails 函数', !!m);
const block = m ? m[0] : '';

// 1) 函数签名接收 opts，支持 full 参数
ok('enrichDetails 接收 opts 参数', /async enrichDetails\(max, opts\)/.test(block));
ok('enrichDetails 定义 full 开关', /const full = !!opts\.full/.test(block));

// 2) full=true 时补全部（不再无脑 slice(0,12)）
ok('full 模式补全部候选、非 full 才 slice 限量', /const need = full \? cand : cand\.slice\(0, max \|\| \(CFG\.enrichLimit \|\| 12\)\)/.test(block));
ok('候选集只按 !jd && !jdFailed && jobId 过滤', /!j\.jd && !j\.jdFailed && j\.jobId/.test(block));

// 3) full 模式重置独立预算、绕过 requestBudget 卡死；非 full 仍受预算约束
ok('full 模式重置 requests 独立预算', /if \(full\) this\.requests = 0/.test(block));
ok('仅非 full 富化受 canRequest 预算约束', /if \(!full && !this\.canRequest\(\)\) break/.test(block));

// 4) 风控即停护栏：连续 5 条失败自动停
ok('含连续失败计数 consecFail', /let consecFail = 0/.test(block));
ok('连续 5 条被拦即停止', /if \(consecFail >= 5\)/.test(block));
ok('成功时清零连续失败计数', /consecFail = 0/.test(block));

// 5) 预计耗时提示 + 进度日志
ok('富化前给出预计耗时(ETA)提示', /etaMin/.test(block) && /预计约 /.test(block));
ok('每 10 条打印一次富化进度', /% 10 === 0/.test(block) && /富化进度/.test(block));

// 6) 间隔仍走温和预设（防封）
ok('间隔仍用 MODE_PRESETS 的 enrichGap', /const gap = MODE_PRESETS\[CFG\.mode\]\.enrichGap/.test(block) && /this\.rand\(\.\.\.gap\)/.test(block));

// 7) 「补全JD」按钮改为一键补全部
ok('按钮点击调用 enrichDetails(0, { full: true })', /collector\.enrichDetails\(0, \{ full: true \}\)/.test(src));
ok('按钮文案标注(全部)', /补全JD\(全部\)/.test(src));

// 8) 版本号
ok('版本号为 2.7.6', /const VERSION = '2\.7\.6'/.test(src));

console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
