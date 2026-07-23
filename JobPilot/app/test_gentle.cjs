// 验证 v2.7.4 温和模式：配置默认值 + 关键守卫存在
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, 'public', 'boss-radar.bookmarklet.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond) { if (cond) { pass++; console.log('✓ ' + name); } else { fail++; console.log('✗ ' + name); } }

// 1) 版本
ok('版本为 2.7.4', /const VERSION = '2\.7\.4'/.test(src));

// 2) DEFAULT_CFG 默认值（温和）
ok('autoEnrich 默认 false（关闭自动富化，防 IP 风控）', /autoEnrich: false,/.test(src));
ok('gentleMode 默认 true（温和模式开）', /gentleMode: true,/.test(src));
ok('enrichLimit 默认 12', /enrichLimit: 12,/.test(src));
ok('requestBudget 默认 40', /requestBudget: 40,/.test(src));
ok('pages 默认 2（每词页数下降）', /pages: 2,/.test(src));
ok('默认关键词降到 2 个', /searchQueries: \['AI Agent', '大模型应用'\]/.test(src));

// 3) 采集器守卫
ok('canRequest 预算守卫存在', /canRequest\(\)\s*\{/.test(src));
ok('搜索前检查预算', /if \(!this\.canRequest\(\)\) break outer;/.test(src));
ok('富化前检查预算', /if \(!this\.canRequest\(\)\) break;/.test(src));
ok('搜索接口被拦截即标记 banned 并停', /this\.banned = true; this\.running = false; break outer;/.test(src));
ok('被拦截时给出 IP 风控前兆警告', /这通常是 IP 风控前兆/.test(src));
ok('达预算自动停止警告', /已达本轮请求预算/.test(src));

// 4) 间隔拉长为温和
ok('页间间隔温和 5-10s', /CFG\.gentleMode \? this\.rand\(5000, 10000\)/.test(src));
ok('词间间隔温和 4-8s', /CFG\.gentleMode \? this\.rand\(4000, 8000\)/.test(src));
ok('富化延迟温和 4-8s', /CFG\.gentleMode \? this\.rand\(4000, 8000\) : this\.rand\(1500, 3500\)\); renderPanel\(\);\n      \}/.test(src));

// 5) 面板
ok('面板新增 🛡温和 开关', /id="br-gentle">🛡温和:/.test(src));
ok('面板显示本轮请求计数', /本轮请求/.test(src));
ok('手动补全JD 走限量', /collector\.enrichDetails\(CFG\.enrichLimit \|\| 12\)/.test(src));
ok('自动富化仅在未 banned 且未超预算时', /!this\.banned && this\.requests < \(CFG\.requestBudget \|\| 0\)/.test(src));

console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
