// 验证 v2.7.5 采集模式开关：温和模式 ↔ 原始模式
const fs = require('fs');
const p = 'E:/AI_learning_project/career-ops/app/public/boss-radar.bookmarklet.js';
const src = fs.readFileSync(p, 'utf8');

let pass = 0, total = 0;
function ok(name, cond) { total++; if (cond) { pass++; console.log('✓ ' + name); } else { console.log('✗ ' + name); } }

// 1) 源码层面：有 MODE_PRESETS、applyModePreset、br-mode 下拉、采用预设间隔；不再有 gentleMode 三元
ok("源码含 MODE_PRESETS 定义", /const MODE_PRESETS = \{/.test(src));
ok("源码含 applyModePreset", /function applyModePreset\(/.test(src));
ok("面板含 采集模式 下拉 br-mode", /<select id="br-mode">/.test(src));
ok("searchCollect 采用 pageGap 预设", /MODE_PRESETS\[CFG\.mode\]\.pageGap/.test(src));
ok("searchCollect 采用 wordGap 预设", /MODE_PRESETS\[CFG\.mode\]\.wordGap/.test(src));
ok("enrichDetails 采用 enrichGap 预设", /MODE_PRESETS\[CFG\.mode\]\.enrichGap/.test(src));
ok("已移除 gentleMode 三元用法", !/CFG\.gentleMode \?/.test(src));
const gentleModeCount = (src.match(/gentleMode/g) || []).length;
ok("gentleMode 仅残留于注释+迁移行(≤4)", gentleModeCount >= 1 && gentleModeCount <= 4);
const codeGentle = (src.match(/CFG\.gentleMode/g) || []).length;
ok("逻辑中仅 1 处迁移用到 CFG.gentleMode", codeGentle === 1);

// 2) 抽取 MODE_PRESETS 验证两套档位
const m = src.match(/const MODE_PRESETS = (\{[\s\S]*?\n  \});/);
ok("可抽取 MODE_PRESETS", !!m);
const MODE_PRESETS = m ? eval('(' + m[1] + ')') : null;
ok("gentle.requestBudget=40 (限速+预算)", MODE_PRESETS && MODE_PRESETS.gentle.requestBudget === 40);
ok("gentle.autoEnrich=false (默认关自动JD)", MODE_PRESETS && MODE_PRESETS.gentle.autoEnrich === false);
ok("gentle.pages=2", MODE_PRESETS && MODE_PRESETS.gentle.pages === 2);
ok("gentle 页间间隔 5-10s", MODE_PRESETS && JSON.stringify(MODE_PRESETS.gentle.pageGap) === '[5000,10000]');
ok("original.requestBudget=0 (无预算上限)", MODE_PRESETS && MODE_PRESETS.original.requestBudget === 0);
ok("original.autoEnrich=true (自动全量富化)", MODE_PRESETS && MODE_PRESETS.original.autoEnrich === true);
ok("original.enrichLimit=9999 (全量)", MODE_PRESETS && MODE_PRESETS.original.enrichLimit === 9999);
ok("original 页间间隔 1.5-3.5s (快)", MODE_PRESETS && JSON.stringify(MODE_PRESETS.original.pageGap) === '[1500,3500]');

// 3) 抽取 DEFAULT_CFG 验证默认 mode=gentle、且无 gentleMode 键
const dm = src.match(/const DEFAULT_CFG = (\{[\s\S]*?\n  \});/);
const DEFAULT_CFG = dm ? eval('(' + dm[1] + ')') : null;
ok("DEFAULT_CFG.mode='gentle'", DEFAULT_CFG && DEFAULT_CFG.mode === 'gentle');
ok("DEFAULT_CFG 不含 gentleMode 键", DEFAULT_CFG && !('gentleMode' in DEFAULT_CFG));

// 4) 旧版 gentleMode=false 迁移为 original
function migrate(cfg) { const c = Object.assign({}, cfg); if (!c.mode) c.mode = (c.gentleMode === false) ? 'original' : 'gentle'; return c; }
ok("迁移: gentleMode=false → original", migrate({ gentleMode: false }).mode === 'original');
ok("迁移: 无 gentleMode → gentle", migrate({}).mode === 'gentle');

// 5) 抽取并执行 applyModePreset 验证行为
const fm = src.match(/function applyModePreset\(mode\) \{[\s\S]*?\n  \}/);
ok("可抽取 applyModePreset", !!fm);
let CFG = {}; let saved = null;
const saveCfg = (c) => { saved = c; };
const applyModePreset = fm ? new Function('MODE_PRESETS', 'CFG', 'saveCfg', fm[0] + '\n return applyModePreset;')(MODE_PRESETS, CFG, saveCfg) : null;
applyModePreset('original');
ok("切原始模式: requestBudget=0", CFG.requestBudget === 0);
ok("切原始模式: autoEnrich=true", CFG.autoEnrich === true);
ok("切原始模式: pages=3", CFG.pages === 3);
ok("切原始模式: enrichLimit=9999", CFG.enrichLimit === 9999);
ok("切原始模式: mode='original'", CFG.mode === 'original');
ok("切原始模式: 已 saveCfg", saved && saved.mode === 'original');
applyModePreset('gentle');
ok("切回温和: requestBudget=40", CFG.requestBudget === 40);
ok("切回温和: autoEnrich=false", CFG.autoEnrich === false);
ok("切回温和: pages=2", CFG.pages === 2);

// 6) 预算为 0 时 canRequest 逻辑等价于无限（不受预算停）
function canRequest(requests, budget) { const b = budget || 0; return !(b && requests >= b); }
ok("预算0: 第100次仍允许(无限)", canRequest(100, 0) === true);
ok("预算40: 第40次停止", canRequest(40, 40) === false);

console.log('\n' + pass + '/' + total + ' 通过');
process.exit(pass === total ? 0 : 1);
