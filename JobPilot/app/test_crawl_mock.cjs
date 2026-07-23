'use strict';
const lib = require('./lib');
let pass = 0, fail = 0;
function ok(name, cond, extra) { if (cond) { pass++; console.log('  ✅ ' + name); } else { fail++; console.log('  ❌ ' + name + (extra !== undefined ? ' → ' + JSON.stringify(extra).slice(0, 160) : '')); } }

(async () => {
  // 用 mock fetch 模拟 BOSS 成功响应（不真打外网）
  const logs = [];
  globalThis.fetch = async (url) => {
    if (String(url).includes('joblist.json')) {
      return {
        text: async () => JSON.stringify({ code: 0, zpData: { jobList: [
          { encryptJobId: 'X1', jobName: 'AI后端工程师', brandName: '公司A', cityName: '成都', salaryDesc: '15-25K', skills: ['Python', 'RAG'] },
          { encryptJobId: 'X2', jobName: 'Agent开发', brandName: '公司B', cityName: '成都', salaryDesc: '20-30K', skills: ['LangChain'], securityId: 'S2', lid: 'L2' },
        ] } }),
      };
    }
    if (String(url).includes('detail.json')) {
      return { json: async () => ({ code: 0, zpData: { jobDetail: { postDescription: '负责大模型 Agent 系统设计，使用 RAG。' } } }) };
    }
    return { text: async () => '{}', json: async () => ({}) };
  };

  console.log('=== R2-11 模拟真实爬取路径 (mock BOSS) ===');
  const r = await lib.crawlBOSS({ cookie: 'x=1', cityCode: '101270100', cityName: '成都', queries: ['AI'], maxPages: 1, onLog: (p, m, c) => logs.push({ phase: p, count: c }) });
  ok('爬取返回 2 个岗位', r.jobs && r.jobs.length === 2, r.jobs && r.jobs.length);
  ok('岗位已解析(title/城市/薪资)', r.jobs[0].title === 'AI后端工程师' && r.jobs[0].city === '成都' && r.jobs[0].salaryMin === 15000, r.jobs && r.jobs[0]);
  ok('JD 富化生效(X2 有 JD)', r.jobs[1].jd && r.jobs[1].jd.length > 0, r.jobs && r.jobs[1] && r.jobs[1].jd);
  // 进度回传应包含 count=2
  const hasCount2 = logs.some(l => l.count === 2);
  ok('进度回传累计数(实时 count=2)', hasCount2, logs.map(l => l.phase + ':' + l.count));
  ok('含 done 阶段', logs.some(l => l.phase === 'done'), logs.map(l => l.phase));
  ok('无 error', !r.error, r.error);

  console.log('\n=== 结果: ' + pass + ' 通过, ' + fail + ' 失败 ===');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
