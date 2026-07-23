// 主动按关键词搜索 —— 单元测试（node）
// 从书签源码中抽取 parseQueries / SEARCH_API，验证关键词输入与搜索 URL 构造正确。
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, 'public', 'boss-radar.bookmarklet.js');
const src = fs.readFileSync(SRC, 'utf8');

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

// ---- 抽取 parseQueries ----
const m1 = src.match(/function parseQueries\(text\) \{[\s\S]*?\n  \}/);
if (!m1) { console.log('✗ 未找到 parseQueries 定义'); process.exit(1); }
const parseQueries = eval('(' + m1[0] + ')');

// ---- 抽取 SEARCH_API ----
const m2 = src.match(/const SEARCH_API = \(query, city, page\) =>[\s\S]*?;/);
if (!m2) { console.log('✗ 未找到 SEARCH_API 定义'); process.exit(1); }
const SEARCH_API = eval('(' + m2[0].replace('const SEARCH_API =', '').replace(/;\s*$/, '') + ')');

console.log('parseQueries / SEARCH_API 抽取成功');

// ---- 关键词解析 ----
ok('逗号分隔', JSON.stringify(parseQueries('AI Agent, 大模型应用, 后端开发')) === JSON.stringify(['AI Agent', '大模型应用', '后端开发']));
ok('换行分隔', parseQueries('a\nb\nc').length === 3);
ok('中文逗号/顿号/分号', JSON.stringify(parseQueries('a，b、c；d')) === JSON.stringify(['a', 'b', 'c', 'd']));
ok('去空格', JSON.stringify(parseQueries('  AI ,, 后端  ')) === JSON.stringify(['AI', '后端']));
ok('去重', JSON.stringify(parseQueries('AI,AI, 后端')) === JSON.stringify(['AI', '后端']));
ok('空串返回[]', parseQueries('').length === 0);
ok('纯空白返回[]', parseQueries('   \n  ').length === 0);

// ---- 搜索 URL 构造 ----
const u = SEARCH_API('AI Agent', '101270100', 2);
ok('命中搜索接口路径', /wapi\/zpgeek\/search\/joblist\.json/.test(u));
ok('query 已编码', u.indexOf('query=' + encodeURIComponent('AI Agent')) > -1);
ok('city 已编码', u.indexOf('city=' + encodeURIComponent('101270100')) > -1);
ok('page=2', u.indexOf('page=2') > -1);
ok('pageSize=30', u.indexOf('pageSize=30') > -1);
ok('scene=1', u.indexOf('scene=1') > -1);

console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
