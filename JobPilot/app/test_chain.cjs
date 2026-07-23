'use strict';
// 端到端测试：简历 → 找岗位 → 生成对应简历（前端 lib-front 与后端 lib/server 两条路径）
const assert = require('assert');
const http = require('http');
const libFront = require('./public/lib-front.js');
const lib = require('./lib.js');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { console.log('  ✅ ' + name); pass++; }
  else { console.log('  ❌ ' + name + (extra ? '  → ' + extra : '')); fail++; }
}

// ── 模拟用户：兰钰立，Agent/AI应用开发，成都，Python + RAG ──
const CV = `兰钰立
电话：13800001111  邮箱：lanyuli@example.com  微信：lanyuli_ai
求职意向：AI 应用开发（成都）
教育经历：某大学 计算机科学 本科
项目一：基于 RAG 的企业知识库问答系统，使用 Python + LangChain + ChromaDB 搭建检索增强管线，支持多轮对话。
项目二：Agent 编排平台，集成 Function Calling 与 MCP 工具调用，落地大模型应用在客服场景。
技能：Python、RAG、Agent、LLM、LangChain、向量数据库、FastAPI、Docker。`;

const jobs = [
  { jobId: 'J1', title: 'AI 应用开发工程师', company: '甲科技', city: '成都', salaryDesc: '20-35K', skills: ['Python', 'RAG', 'LangChain', 'Agent'], jd: '负责大模型应用落地，熟悉 RAG、Agent 编排，精通 Python。' },
  { jobId: 'J2', title: '前端开发工程师', company: '乙网络', city: '上海', salaryDesc: '15-25K', skills: ['React', 'Vue'], jd: '负责前端页面开发。' },
  { jobId: 'J3', title: '后端开发工程师', company: '丙信息', city: '成都', salaryDesc: '18-30K', skills: ['Go', '微服务', 'Redis'], jd: '服务端架构与高并发。' },
];

console.log('=== A. 前端 lib-front 链路 ===');
const profile = libFront.extractProfile(CV);
ok('画像抽取到 Python', profile.skills.includes('Python'), JSON.stringify(profile.skills));
ok('画像抽取到 RAG', profile.skills.includes('RAG'));
ok('画像抽取到 Agent', profile.skills.includes('Agent'));
ok('画像期望城市含 成都', profile.cities.includes('成都'));
ok('画像求职意向含 AI 应用开发', profile.roles.includes('AI 应用开发'), JSON.stringify(profile.roles));

const scored = libFront.scoreJobsAgainstCV(jobs, profile);
ok('匹配结果按分数降序', scored[0].score >= scored[1].score && scored[1].score >= scored[2].score);
ok('Top1 是 AI 应用开发岗(J1)', scored[0].job.jobId === 'J1', 'top=' + scored[0].job.jobId + ' score=' + scored[0].score);
ok('J1 命中技能含 RAG/Agent', scored[0].matched.includes('RAG') && scored[0].matched.includes('Agent'), JSON.stringify(scored[0].matched));
ok('J1 城市命中(成都)', scored[0].cityHit === true);
ok('J2(上海前端)分数明显低于 J1', scored[1].score < scored[0].score);

const top = scored[0];
const mdFront = libFront.generateTailoredCv(CV, top.job, profile, top.matched);
ok('离线简历含目标岗位标题', mdFront.includes('AI 应用开发工程师'));
ok('离线简历突出匹配技能 RAG', mdFront.includes('RAG'));
ok('离线简历含基本信息(电话)', mdFront.includes('13800001111'));
ok('离线简历含项目经历(RAG)', mdFront.includes('项目一') || mdFront.includes('RAG'));
ok('离线简历含岗位 JD 要点', mdFront.includes('大模型应用落地'));

console.log('=== B. 后端 lib 同源逻辑一致性 ===');
const profileB = lib.extractProfile(CV);
const scoredB = lib.scoreJobsAgainstCV(jobs, profileB);
ok('后端 Top1 也是 J1', scoredB[0].job.jobId === 'J1');
ok('后端/前端 匹配分一致', scoredB[0].score === scored[0].score, 'b=' + scoredB[0].score + ' f=' + scored[0].score);
const mdB = lib.generateTailoredCv(CV, top.job, profile, top.matched);
ok('后端离线简历与前端同源(都含 J1 标题)', mdB.includes('AI 应用开发工程师'));

console.log('=== C. 后端 /api/generate 离线生成（无 Key）===');
// 启动一个隔离数据目录的临时后端，注入一份 CV + 岗位，调用 /api/generate
const fs = require('fs');
const path = require('path');
const DATA = path.join(__dirname, 'data_test_chain');
fs.rmSync(DATA, { recursive: true, force: true });
fs.mkdirSync(DATA, { recursive: true });
process.env.DATA_DIR = DATA;
process.env.PORT = '3100';
const S = require('./server.js');
// 直接复用 server 的内存存储：通过 API 注入
function req(method, p, body) {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port: 3100, path: p, method, headers: data ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      let b = ''; res.on('data', (c) => b += c); res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(b) }); } catch (e) { resolve({ status: res.statusCode, body: b }); } });
    });
    if (data) r.write(data);
    r.end();
  });
}
(async () => {
  // server.js 在被 require 时已自动监听 PROCESS.env.PORT（3100），这里仅等待就绪
  await new Promise((r) => setTimeout(r, 400));
  await req('POST', '/api/cv', { text: CV });
  await req('POST', '/api/ingest/jobs', { jobs });
  const g = await req('POST', '/api/generate', { jobId: 'J1', cvText: CV, matched: top.matched });
  ok('generate 接口返回 ok', g.body.ok === true, JSON.stringify(g.body).slice(0, 120));
  ok('generate 离线(无Key) usedLLM=false', g.body.usedLLM === false);
  ok('generate 返回含岗位标题的 markdown', (g.body.markdown || '').includes('AI 应用开发工程师'));
  ok('generate 返回含匹配技能 RAG', (g.body.markdown || '').includes('RAG'));

  // 无 CV 时报错（先删掉刚保存的 CV，模拟"完全没有简历"）
  try { fs.unlinkSync(path.join(DATA, 'cv.json')); } catch (e) {}
  const g2 = await req('POST', '/api/generate', { jobId: 'J1' });
  ok('无简历时 generate 报 400', g2.status === 400, 'status=' + g2.status);

  // 缺岗位报 404
  const g3 = await req('POST', '/api/generate', { jobId: 'NOPE', cvText: CV });
  ok('缺岗位时 generate 报 404', g3.status === 404, 'status=' + g3.status);

  fs.rmSync(DATA, { recursive: true, force: true });
  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
