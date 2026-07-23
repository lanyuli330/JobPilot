// 测试：JD 正文抽取（纯字符串 HTML 解析，绕过 JSON 接口风控 / 无需 F12 / 不碰剪贴板）
// 覆盖：① job-sec-text（含 <br> 与 &amp; 实体）② 嵌套 job-detail-section ③ 风控页返回空 ④ 「抓取本页JD」DOM 路径
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('C:/Users/Windows11/.workbuddy/binaries/node/workspace/node_modules/jsdom');

const SRC = fs.readFileSync(path.join(__dirname, 'public', 'boss-radar.bookmarklet.js'), 'utf8');

// ---- 样例 HTML ----
const HTML_A = `<!DOCTYPE html><html><head><title>岗位</title></head><body>
<div class="job-sec"><div class="job-sec-text">岗位职责：<br>1. 负责 AI 平台后端开发&amp;算法对接；<br>2. 参与大模型应用落地。<br><br>任职要求：本科及以上，3 年经验。</div></div>
</body></html>`;

const HTML_B = `<!DOCTYPE html><html><body>
<section class="job-detail-section"><div>职责一：设计推荐系统</div><div>职责二：编写高并发服务</div><p>要求：3 年以上经验，熟悉 Go/Python</p></section>
</body></html>`;

const HTML_RISK = `<!DOCTYPE html><html><body><div class="warning">当前访问存在异常，请稍后再试或完成安全验证</div></body></html>`;

let failures = 0;
function assert(name, cond, extra) {
  if (cond) console.log('  ✅ ' + name);
  else { console.log('  ❌ ' + name + (extra ? ' → ' + extra : '')); failures++; }
}

async function run() {
  // ===== 第一部分：fetch 详情 HTML 页解析 =====
  const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
    url: 'https://www.zhipin.com/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const w = dom.window;
  w.__BOSSRADAR_TEST__ = true;
  const DETAIL = { A: HTML_A, B: HTML_B, C: HTML_RISK };
  w.fetch = async (url) => {
    const u = String(url);
    const m = u.match(/job_detail\/([A-Za-z0-9]+)/);
    const html = m && DETAIL[m[1]] ? DETAIL[m[1]] : HTML_RISK;
    return { text: async () => html, json: async () => ({}) };
  };
  w.eval(SRC);
  const dbg = w.__bossRadarDebug;
  assert('调试钩子已暴露', !!dbg, 'window.__bossRadarDebug 不存在');
  if (!dbg) return;

  // 单元测试：直接验证抽取函数
  const u1 = dbg.extractJdFromHtml(HTML_A);
  assert('extractJdFromHtml 抽到 A 的 JD', u1.includes('AI 平台后端开发') && u1.includes('大模型应用落地'), JSON.stringify(u1).slice(0, 80));
  assert('HTML 实体 &amp; 被还原为 &', u1.includes('开发&算法对接'), u1.slice(0, 60));
  assert('&lt;br&gt; 段落内容完整保留（负责…参与…）', u1.includes('负责') && u1.includes('参与大模型应用落地'), JSON.stringify(u1).slice(0, 80));
  const u2 = dbg.extractJdFromHtml(HTML_B);
  assert('嵌套 job-detail-section 完整抽取', u2.includes('职责一') && u2.includes('职责二') && u2.includes('3 年以上经验'), JSON.stringify(u2).slice(0, 80));
  const u3 = dbg.extractJdFromHtml(HTML_RISK);
  assert('风控页返回空（不误抽）', u3 === '', JSON.stringify(u3));

  // 集成：把三个岗位放进 DB，跑 enrichDetails
  dbg.setDB({
    A: { jobId: 'A', title: 'AI后端' },
    B: { jobId: 'B', title: '推荐算法' },
    C: { jobId: 'C', title: '风控岗' },
  });
  await dbg.enrichDetails();
  const db = dbg.getDB();
  assert('A 经 enrich 写入 JD', db.A.jd && db.A.jd.length > 20, JSON.stringify(db.A.jd).slice(0, 60));
  assert('A 的 JD 含 & 还原', db.A.jd.includes('开发&算法对接'));
  assert('B 经 enrich 写入 JD（嵌套）', db.B.jd && db.B.jd.includes('职责二'));
  assert('A 标记待推回 pushed=false', db.A.pushed === false);
  assert('C 风控页被标记 jdFailed', db.C.jdFailed === true && (!db.C.jd || db.C.jd === ''));

  // ===== 第二部分：「抓取本页JD」DOM 路径 =====
  const dom2 = new JSDOM('<!DOCTYPE html><html><body><div class="job-sec-text">手动抓取JD内容：负责推理服务优化</div></body></html>', {
    url: 'https://www.zhipin.com/job_detail/ZZZ.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const w2 = dom2.window;
  w2.__BOSSRADAR_TEST__ = true;
  w2.fetch = async () => ({ text: async () => HTML_A, json: async () => ({}) });
  w2.eval(SRC);
  const dbg2 = w2.__bossRadarDebug;
  assert('第二实例调试钩子已暴露', !!dbg2);
  dbg2.captureCurrentPageJd();
  const db2 = dbg2.getDB();
  assert('抓取本页JD 从当前 DOM 读到 JD', db2.ZZZ && db2.ZZZ.jd === '手动抓取JD内容：负责推理服务优化', JSON.stringify(db2.ZZZ && db2.ZZZ.jd));

  console.log(failures === 0 ? '\n🎉 全部通过' : '\n💥 失败 ' + failures + ' 项');
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((e) => { console.error('测试运行异常:', e); process.exit(2); });
