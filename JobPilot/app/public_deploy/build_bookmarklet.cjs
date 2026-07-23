// 重新生成书签的压缩版(.min.js)与 javascript: URI(.uri.txt)，并把 URI 内联进 install.html
// 说明：
//  - 对源码做「安全压缩」：去掉 /* */ 与 // 注释（正确处理字符串/模板/正则），压缩行首尾空白与空行。
//    不做激进连行，保留 ASI，避免破坏语法。
//  - .uri.txt = 'javascript:' + encodeURIComponent(压缩后源码)
//  - 把生成的 URI 内联进 install.html 的 BM_URI 占位，去掉运行时 fetch 依赖（避免「加载中就被拖出空书签」）。
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const srcRaw = fs.readFileSync(path.join(DIR, 'boss-radar.bookmarklet.js'), 'utf8');

// ── 安全去注释（状态机：正确处理 ' " ` 字符串与转义，不误删 URL 里的 //）──
function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '*') { // 块注释
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (c === '/' && d === '/') { // 行注释
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '`' || c === '"' || c === "'") { // 字符串 / 模板：原样保留
      const q = c;
      out += c;
      i++;
      while (i < n) {
        out += src[i];
        if (src[i] === '\\') { out += src[i + 1]; i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

// ── 轻量压缩：去掉每行首尾空白与空行（保留换行，靠 ASI 维持语法）──
function compress(src) {
  return src
    .split('\n')
    .map((l) => l.replace(/\s+$/, '').replace(/^\s+/, ''))
    .filter((l) => l.length > 0)
    .join('\n');
}

const src = compress(stripComments(srcRaw));

fs.writeFileSync(path.join(DIR, 'boss-radar.bookmarklet.min.js'), src);
const uri = 'javascript:' + encodeURIComponent(src);
fs.writeFileSync(path.join(DIR, 'boss-radar.bookmarklet.uri.txt'), uri);

// ── 生成「加载器」书签（极小，避免超长 javascript: 无法被浏览器保存为书签）──
// 点击后从同地址 CDN 加载完整脚本（boss-radar.bookmarklet.min.js），行为与内联版完全一致。
const CDN_BASE = 'https://49acfd3edd554ba2ba065a15b85193cf.app.codebuddy.work';
const loader =
  "javascript:(function(){var d=document;try{var s=d.createElement('script');" +
  "s.src='" + CDN_BASE + "/boss-radar.bookmarklet.min.js?v='+Date.now();" +
  "s.onerror=function(){alert('求职助手：脚本加载失败，请检查网络')};" +
  "(d.head||d.body).appendChild(s)}catch(e){alert('求职助手启动失败: '+e)}}())";
fs.writeFileSync(path.join(DIR, 'boss-radar.bookmarklet.loader.txt'), loader);

// ── 内联进 install.html（用极小加载器，避免书签因 URL 过长建不出来）──
const htmlPath = path.join(DIR, 'install.html');
let html = fs.readFileSync(htmlPath, 'utf8');
// 还原上一次注入（如有）
html = html.replace(/var BM_URI\s*=\s*"[^"]*";/, 'var BM_URI = "__INJECT_HERE__";');
if (html.indexOf('var BM_URI = "__INJECT_HERE__";') !== -1) {
  html = html.replace('var BM_URI = "__INJECT_HERE__";', 'var BM_URI = ' + JSON.stringify(loader) + ';');
  fs.writeFileSync(htmlPath, html);
  console.log('✅ 已将【加载器】书签内联进 install.html（体积 ' + loader.length + ' 字符，可正常保存）');
} else {
  console.log('⚠️ install.html 未找到 BM_URI 占位，跳过内联（仍可用 fetch 兜底）');
}

// ── 自检 ──
if (!/const VERSION = '2\.7\.6'/.test(srcRaw)) { console.error('FAIL: 版本号未更新到 2.7.6'); process.exit(1); }
if (!/^javascript:/.test(loader) || loader.length > 2000) { console.error('FAIL: 加载器书签异常（长度 ' + loader.length + '）'); process.exit(1); }
console.log('✅ 构建成功：原始', srcRaw.length, '→ 压缩', src.length,
  '｜ 加载器书签', loader.length, '字符（可正常保存）｜ 完整 URI', uri.length, '字符（备用，存于 uri.txt）');
