'use strict';
const lib = require('./lib');
const fs = require('fs');
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (extra ? ' → ' + JSON.stringify(extra) : '')); }
}

async function main() {
  console.log('=== R1-1 parseJob：多种 BOSS 形状 ===');
  const a = lib.parseJob({ encryptJobId: 'ENC123', jobName: 'AI应用后端', brandName: '乐途智行', cityName: '成都', areaDistrict: '高新区', salaryDesc: '15-25K·13薪', skills: ['Python', 'RAG', 'LangChain'], lid: 'LID1', securityId: 'SEC1' });
  ok('A 基本字段', a && a.jobId === 'ENC123' && a.title === 'AI应用后端' && a.city === '成都' && a.salaryMonths === 13, a);
  ok('A 薪资解析', a.salaryMin === 15000 && a.salaryMax === 25000, a);
  ok('A 技能数组', a.skills.join(',') === 'Python,RAG,LangChain', a.skills);
  ok('A labels=skills', a.labels.join(',') === 'Python,RAG,LangChain');
  ok('A 详情富化钥匙', a.lid === 'LID1' && a.securityId === 'SEC1');
  ok('A url 构造', a.url === 'https://www.zhipin.com/job_detail/ENC123.html', a.url);

  const b = lib.parseJob({ jobId: 'J1', title: '后端工程师', companyName: '某公司', city: '上海', salary: '20-40K', jobLabels: ['Go', '微服务'], jobExperience: '3-5年', jobDegree: '本科', postDescription: '负责后端架构。' });
  ok('B 字段映射', b.title === '后端工程师' && b.company === '某公司' && b.city === '上海', b);
  ok('B jobLabels→skills', b.skills.join(',') === 'Go,微服务', b.skills);
  ok('B JD 直读', b.jd === '负责后端架构。', b.jd);

  const c = lib.parseJob({ encryptJobId: 'C1', jobName: '算法', salaryDesc: '1.5-2万', skills: '深度学习,Python' });
  ok('C 万单位解析', c.salaryMin === 15000 && c.salaryMax === 20000, c);

  ok('D 缺 jobId 丢弃', lib.parseJob({ jobName: 'x' }) === null);
  const e = lib.parseJob({ encryptJobId: 'E1', jobName: '实习', salaryDesc: '面议' });
  ok('E 面议→null', e.salaryMin === null && e.salaryMonths === null, e);

  console.log('=== R1-2 findField 深度查找 ===');
  const nested = { zpData: { jobDetail: { postDescription: 'JD正文' } } };
  ok('findField 深度命中', lib.findField(nested, /postDescription/i) === 'JD正文');
  ok('findField 数组遍历', lib.findField({ a: [{ x: 1 }, { x: 2 }] }, /x/) === 1);
  ok('findField 未命中', lib.findField({ a: 1 }, /zzz/) === undefined);

  console.log('=== R1-3 extractProfile ===');
  const cv = fs.readFileSync('../cv.md', 'utf8');
  const prof = lib.extractProfile(cv);
  ok('profile 含 Python', prof.skills.includes('Python'), prof.skills.slice(0, 10));
  ok('profile 含 RAG', prof.skills.includes('RAG'), prof.skills.slice(0, 20));
  ok('profile 城市含成都', prof.cities.includes('成都'), prof.cities);
  ok('profile roles 非空', prof.roles.length > 0, prof.roles);

  console.log('=== R1-4 scoreJobsAgainstCV 排序/打分 ===');
  const jobs = [
    lib.parseJob({ encryptJobId: 'm1', jobName: 'AI Agent 开发', city: '成都', skills: ['Python', 'RAG', 'LangChain'] }),
    lib.parseJob({ encryptJobId: 'm2', jobName: '前端开发', city: '北京', skills: ['React', 'Vue'] }),
    lib.parseJob({ encryptJobId: 'm3', jobName: '后端工程师', city: '成都', skills: ['Go', 'Python'] }),
  ].filter(Boolean);
  const ranked = lib.scoreJobsAgainstCV(jobs, prof);
  ok('排序数量', ranked.length === 3, ranked.length);
  ok('最高分是 AI Agent', ranked[0].job.jobId === 'm1', ranked.map(r => r.job.jobId + ':' + r.score));
  ok('分数在 0-100', ranked.every(r => r.score >= 0 && r.score <= 100));
  ok('m1 技能匹配理由', ranked[0].reasons.some(r => r.includes('技能匹配')), ranked[0].reasons);
  ok('m1 城市命中理由', ranked[0].reasons.some(r => r.includes('城市匹配')), ranked[0].reasons);

  console.log('=== R1-5 crawlBOSS 守卫（无 cookie）===');
  const g = await lib.crawlBOSS({ cookie: '' });
  ok('无 cookie 直接返回错误', g && g.error && /cookie/i.test(g.error), g);

  console.log('=== R1-6 prompt 构建 ===');
  const pg = lib.buildCVGenPrompt(cv, jobs[0]);
  ok('CV生成 prompt 含 JD', /目标岗位 JD/.test(pg.user) && /AI Agent/.test(pg.user));
  ok('CV生成 prompt 含原始简历', /【我的原始简历】/.test(pg.user));
  const pm = lib.buildMatchReasonPrompt(prof, jobs[0]);
  ok('匹配理由 prompt 含画像', /【用户画像】/.test(pm.user) && prof.skills.includes('Python'));

  console.log('\n=== 结果: ' + pass + ' 通过, ' + fail + ' 失败 ===');
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('TEST CRASH', e); process.exit(2); });
