// 源码级回归：验证 enrichDetails 的 JD 富化已从「fetch 详情 HTML」改为「同源 iframe 读渲染 DOM」
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, 'public', 'boss-radar.bookmarklet.js');
const src = fs.readFileSync(FILE, 'utf8');

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log('✓ ' + name); }
  else { fail++; console.log('✗ ' + name); }
}

// 抽取 enrichDetails 函数体（从 async enrichDetails( 到其结束的 },）
const m = src.match(/async enrichDetails\([\s\S]*?\n    \},/);
ok('能定位 enrichDetails 函数', !!m);
const block = m ? m[0] : '';

// 1) 富化改用 iframe
ok('enrichDetails 用同源 iframe 加载详情页', /createElement\('iframe'\)/.test(block));
// 2) 读 contentDocument（带登录态的真实渲染 DOM）
ok('enrichDetails 读取 iframe.contentDocument', /contentDocument/.test(block));
// 3) 复用「获取当前页面JD」同一解析函数
ok('enrichDetails 复用 resolveJdFromDocument 解析 DOM', /resolveJdFromDocument\(doc, 20\)/.test(block));
// 4) 不再用 fetch 抓详情 HTML（这才是之前被风控拦死的根因）
ok('enrichDetails 不再用 W.fetch 抓详情页', !/W\.fetch/.test(block));
// 5) 风控页检测
ok('enrichDetails 含风控页检测（请稍候/安全验证）', /请稍候|security\.?verif|安全验证/.test(block));
// 6) 超时兜底，避免卡死
ok('enrichDetails 含超时兜底', /setTimeout\(\(\) => doneJd\(''\), 25000\)/.test(block));
// 7) 全文件不再把 fetch 用于 JD 提取（extractJdFromHtml 仍保留但 enrich 不再调用）
ok('整文件已无「fetch 详情页 + extractJdFromHtml」组合', !/W\.fetch[\s\S]{0,200}extractJdFromHtml/.test(src));

// 版本号
ok('版本号为 2.7.3', /const VERSION = '2\.7\.3'/.test(src));

console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
