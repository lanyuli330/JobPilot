// 测试：v2.6.2「抓取本页JD」多路径容错 + 面板显示 JD 文本
// 覆盖：① class 路径（含历史改版 .detail-text-content）② 标题关键词路径 ③ 全文扫描兜底
//      ④ 真实详情页 captureCurrentPageJd → 面板 #br-pagejd 显示文本 + DB 入库 ⑤ 失败降级
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('C:/Users/Windows11/.workbuddy/binaries/node/workspace/node_modules/jsdom');

const SRC = fs.readFileSync(path.join(__dirname, 'public', 'boss-radar.bookmarklet.js'), 'utf8');

let failures = 0;
function assert(name, cond, extra) {
  if (cond) console.log('  ✅ ' + name);
  else { console.log('  ❌ ' + name + (extra ? ' → ' + extra : '')); failures++; }
}

// 各版本 DOM 结构样例
const HTML_CLASSIC = `<!DOCTYPE html><html><body>
<div class="job-sec"><div class="job-sec-text">岗位职责：负责 AI 平台后端开发&amp;算法对接；参与大模型应用落地。任职要求：本科，3 年经验。</div></div>
</body></html>`;

const HTML_NEWVER = `<!DOCTYPE html><html><body>
<section class="detail-section"><div class="detail-text-content">负责推荐系统设计与高并发服务开发；要求熟悉 Go/Python，3 年以上经验。</div></section>
</body></html>`;

const HTML_HEADER = `<!DOCTYPE html><html><body>
<div class="job-sec">
  <h3 class="title">职位描述</h3>
  <div class="text">设计推理服务，优化吞吐；熟悉 LLM 部署与微调。</div>
</div>
</body></html>`;

const HTML_BODYSCAN = `<!DOCTYPE html><html><body>
<div>一些导航文字</div>
<div>职位描述：负责数据Pipeline建设，熟悉 Spark/Flink；任职要求：本科及以上。</div>
<div>公司介绍：某科技公司</div>
</body></html>`;

const HTML_RISK = `<!DOCTYPE html><html><body><div class="warning">当前访问存在异常，请完成安全验证</div></body></html>`;

async function run() {
  // ===== resolveJdFromDocument / extractJdFromHtml 多路径单元测试 =====
  const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
    url: 'https://www.zhipin.com/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = dom.window;
  w.__BOSSRADAR_TEST__ = true;
  w.eval(SRC);
  const dbg = w.__bossRadarDebug;
  assert('调试钩子已暴露', !!dbg);
  if (!dbg) return;

  const u1 = dbg.extractJdFromHtml(HTML_CLASSIC);
  assert('classic .job-sec-text 抽到 JD', u1.includes('AI 平台后端开发') && u1.includes('大模型应用落地'), JSON.stringify(u1).slice(0, 80));

  const u2 = dbg.extractJdFromHtml(HTML_NEWVER);
  assert('改版 .detail-text-content 抽到 JD（多路径生效）', u2.includes('推荐系统设计与高并发服务开发') && u2.includes('Go/Python'), JSON.stringify(u2).slice(0, 80));

  const u3 = dbg.extractJdFromHtml(HTML_HEADER);
  assert('标题关键词路径（h3.职位描述 → 其后内容）抽到 JD', u3.includes('设计推理服务') && u3.includes('LLM 部署与微调'), JSON.stringify(u3).slice(0, 80));

  const u4 = dbg.extractJdFromHtml(HTML_BODYSCAN);
  assert('extractJdFromHtml 全文扫描兜底抽到 JD（截到公司介绍前）', u4.includes('数据Pipeline建设') && u4.includes('Spark/Flink') && !u4.includes('公司介绍'), JSON.stringify(u4).slice(0, 100));

  const u5 = dbg.extractJdFromHtml(HTML_RISK);
  assert('风控页不误抽', u5 === '', JSON.stringify(u5));

  // resolveJdFromDocument 直接对 header-only DOM
  const dHeader = new w.DOMParser().parseFromString(HTML_HEADER, 'text/html');
  const rHeader = dbg.resolveJdFromDocument(dHeader);
  assert('resolveJdFromDocument header-only 命中', rHeader.includes('设计推理服务'));

  // ===== captureCurrentPageJd 在真实详情页 =====
  const dom2 = new JSDOM(`<!DOCTYPE html><html><body>
    <h1 class="name">高级后端工程师</h1>
    <div class="job-sec"><div class="job-sec-text">岗位职责：负责推理平台后端；要求精通 Python/Go，熟悉 Kubernetes。</div></div>
  </body></html>`, {
    url: 'https://www.zhipin.com/job_detail/ZZZ999.html', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w2 = dom2.window;
  w2.__BOSSRADAR_TEST__ = true;
  w2.eval(SRC);
  const dbg2 = w2.__bossRadarDebug;
  dbg2.captureCurrentPageJd();
  const lp = dbg2.getLastPageJd();
  assert('capture: lastPageJd.ok = true', lp && lp.ok === true, JSON.stringify(lp));
  assert('capture: 抓到 JD 文本', lp && lp.txt.includes('推理平台后端') && lp.txt.includes('Kubernetes'), JSON.stringify(lp && lp.txt).slice(0, 80));
  assert('capture: 记录识别方式', lp && !!lp.method, lp && lp.method);
  const db2 = dbg2.getDB();
  assert('capture: DB[ZZZ999].jd 已写入', db2.ZZZ999 && db2.ZZZ999.jd && db2.ZZZ999.jd.includes('推理平台后端'));
  assert('capture: DB[ZZZ999].title 已识别', db2.ZZZ999 && db2.ZZZ999.title === '高级后端工程师');
  const ta = w2.document.querySelector('#br-pagejd');
  assert('capture: 面板 #br-pagejd 显示 JD 文本', ta && ta.value.includes('推理平台后端'), ta && ta.value.slice(0, 60));
  const copyBtn = w2.document.querySelector('#br-copyjd');
  assert('capture: 面板出现「复制JD」按钮', !!copyBtn);

  // ===== 全文扫描兜底（captureCurrentPageJd 路径 2）：无 class / 无标题关键词，仅正文含「职位描述」 =====
  const dom4 = new JSDOM(`<!DOCTYPE html><html><body>
    <h1 class="name">数据工程师</h1>
    <div>一些导航文字</div>
    <div>职位描述：负责数据Pipeline建设，熟悉 Spark/Flink；任职要求：本科及以上。</div>
    <div>公司介绍：某科技公司</div>
  </body></html>`, {
    url: 'https://www.zhipin.com/job_detail/BODYSCAN.html', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w4 = dom4.window;
  w4.__BOSSRADAR_TEST__ = true;
  w4.eval(SRC);
  const dbg4 = w4.__bossRadarDebug;
  dbg4.captureCurrentPageJd();
  const lp4 = dbg4.getLastPageJd();
  assert('全文扫描(capture): lastPageJd.ok = true', lp4 && lp4.ok === true, JSON.stringify(lp4));
  assert('全文扫描(capture): 截到公司介绍前', lp4 && lp4.txt.includes('数据Pipeline建设') && lp4.txt.includes('Spark/Flink') && !lp4.txt.includes('公司介绍'), JSON.stringify(lp4 && lp4.txt).slice(0, 100));
  assert('全文扫描(capture): 识别方式记录为 全文扫描', lp4 && lp4.method === '全文扫描', lp4 && lp4.method);

  // ===== 失败降级：非详情页且无 JD =====
  const dom3 = new JSDOM('<!DOCTYPE html><html><body><div>这是 BOSS 首页，没有岗位描述</div></body></html>', {
    url: 'https://www.zhipin.com/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w3 = dom3.window;
  w3.__BOSSRADAR_TEST__ = true;
  w3.eval(SRC);
  const dbg3 = w3.__bossRadarDebug;
  dbg3.captureCurrentPageJd();
  const lp3 = dbg3.getLastPageJd();
  assert('失败降级: lastPageJd.ok = false', lp3 && lp3.ok === false, JSON.stringify(lp3));
  assert('失败降级: 未误入库', Object.keys(dbg3.getDB()).length === 0, JSON.stringify(dbg3.getDB()));

  console.log(failures === 0 ? '\n🎉 全部通过' : '\n💥 失败 ' + failures + ' 项');
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((e) => { console.error('测试运行异常:', e); process.exit(2); });
