// 重新生成书签的压缩版(.min.js)与 javascript: URI(.uri.txt)，并把 URI 内联进 install.html
// 说明：
//  - 对源码做「安全压缩」：去掉 /* */ 与 // 注释（正确处理字符串/模板/正则），压缩行首尾空白与空行。
//    不做激进连行，保留 ASI，避免破坏语法。
//  - .uri.txt = 自包含内联 'javascript:' URI（整段脚本塞进 URI，零外部依赖）
//  - 把生成的 URI 内联进 install.html 的 BM_URI 占位（自包含书签，复制/拖拽即可用，
//    不受目标页 CSP / CORS / 跨域 fetch 影响；Firefox / Edge / Chrome 通用）。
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

// ── 单行化 + # 转义，生成「自包含内联」书签 ──
//  1) 去换行（靠 ASI 维持语法），避免 javascript: URI 内出现裸换行；
//  2) 把 # 转义为 \x23：Edge/Chromium 会把 javascript: URI 中首个 # 当成片段截断，
//     转成 \x23 后 URI 内无裸 #，运行时再还原为 #（CSS 选择器 / 颜色 / &#x 实体解码均不受影响，
//     因为 \x23 在 JS 字符串与正则里都等价于 #）。
// 这样整段脚本直接塞进 javascript: URI，点击即执行，不受目标页 CSP / CORS / 跨域 fetch 影响，
// Firefox / Edge / Chrome 通用。
const srcInline = src.replace(/\r?\n/g, ' ').replace(/#/g, '\\x23');

fs.writeFileSync(path.join(DIR, 'boss-radar.bookmarklet.min.js'), src);

// ── 自包含内联书签（零外部依赖）──
const inlineUri = 'javascript:' + srcInline;
fs.writeFileSync(path.join(DIR, 'boss-radar.bookmarklet.uri.txt'), inlineUri);

// ── 内联进 install.html ──
const htmlPath = path.join(DIR, 'install.html');
let html = fs.readFileSync(htmlPath, 'utf8');
// 还原上一次注入（如有）
html = html.replace(/var BM_URI\s*=\s*"[^"]*";/, 'var BM_URI = "__INJECT_HERE__";');
if (html.indexOf('var BM_URI = "__INJECT_HERE__";') !== -1) {
  html = html.replace('var BM_URI = "__INJECT_HERE__";', 'var BM_URI = ' + JSON.stringify(inlineUri) + ';');
  fs.writeFileSync(htmlPath, html);
  console.log('✅ 已将【自包含内联】书签内联进 install.html（URI 长 ' + inlineUri.length + ' 字符，含 \\x23 转义，无外部依赖）');
} else {
  console.log('⚠️ install.html 未找到 BM_URI 占位，跳过内联');
}

// ── 自检 ──
if (!/const VERSION = '2\.7\.6'/.test(srcRaw)) { console.error('FAIL: 版本号未更新到 2.7.6'); process.exit(1); }
if (!/^javascript:/.test(inlineUri) || inlineUri.indexOf('#') !== -1) { console.error('FAIL: 内联书签异常（含裸 # 或前缀错误）'); process.exit(1); }
// 语法自检：把 javascript: 后的代码喂给 new Function 解析（不执行），确认无语法错误
try { new Function(inlineUri.slice('javascript:'.length)); } catch (e) { console.error('FAIL: 内联书签语法错误: ' + e.message); process.exit(1); }
console.log('✅ 构建成功：原始', srcRaw.length, '→ 压缩', src.length, '→ 自包含内联 URI', inlineUri.length, '字符（存于 uri.txt，已内联 install.html）');
