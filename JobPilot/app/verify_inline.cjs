const fs = require('fs');
const h = fs.readFileSync('E:/AI_learning_project/career-ops/app/public/install.html', 'utf8');
const m = h.match(/var BM_URI = "([^"]+)";/);
if (!m) { console.log('NO_BM_URI'); process.exit(1); }
const code = decodeURIComponent(m[1].replace(/^javascript:/, ''));
const checks = ['2.7.5', 'id="br-mode"', 'MODE_PRESETS', 'applyModePreset', '原始模式', '温和模式'];
let all = true;
for (const k of checks) {
  const hit = code.indexOf(k) > -1;
  if (!hit) all = false;
  console.log((hit ? '✓ ' : '✗ ') + k);
}
console.log('ALL_OK: ' + all);
console.log('URL长度: ' + m[1].length);
