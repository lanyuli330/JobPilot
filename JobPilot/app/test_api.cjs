'use strict';
const fs = require('fs');
const BASE = 'http://localhost:3000';
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (extra !== undefined ? ' → ' + JSON.stringify(extra).slice(0, 200) : '')); }
}
async function req(path, opts) {
  const r = await fetch(BASE + path, opts);
  let d = null; try { d = await r.json(); } catch (e) {}
  return { status: r.status, d };
}

(async () => {
  console.log('=== R2-1 health (clean) ===');
  let r = await req('/api/health');
  ok('health ok & jobs=0', r.d && r.d.ok && r.d.jobs === 0, r.d);

  console.log('=== R2-2 ingest 真实数据 ===');
  const raw = JSON.parse(fs.readFileSync('../data/boss_jobs_live.json', 'utf8'));
  const arr = Array.isArray(raw) ? raw : (raw.jobs || []);
  ok('真实样本非空', arr.length > 0, arr.length);
  r = await req('/api/ingest/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(arr) });
  ok('ingest 成功', r.d && r.d.ok, r.d);
  ok('ingest total>0', r.d && r.d.total > 0, r.d && r.d.total);
  const total = r.d.total;

  console.log('=== R2-3 jobs 列表 + 过滤 ===');
  r = await req('/api/jobs');
  ok('jobs count 一致', r.d && r.d.count === total, r.d && r.d.count);
  const firstCity = r.d.jobs[0] && r.d.jobs[0].city;
  r = await req('/api/jobs?city=' + encodeURIComponent(firstCity || '成都'));
  ok('city 过滤生效', r.d && r.d.count > 0 && r.d.jobs.every(j => j.city === (firstCity || '成都')), r.d && r.d.count);
  r = await req('/api/jobs?keyword=后端');
  ok('keyword 过滤不崩', r.d && Array.isArray(r.d.jobs), r.d && r.d.count);

  console.log('=== R2-4 CV 保存/读取 ===');
  const cv = fs.readFileSync('../cv.md', 'utf8');
  r = await req('/api/cv', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: cv }) });
  ok('cv 保存 ok', r.d && r.d.ok && r.d.profile && r.d.profile.skills.length > 0, r.d && r.d.profile && r.d.profile.skills.length);
  r = await req('/api/cv');
  ok('cv 读取 ok', r.d && r.d.text && r.d.text.length > 100, r.d && (r.d.text || '').length);
  ok('cv 读取含 profile', r.d && r.d.profile && r.d.profile.cities.includes('成都'), r.d && r.d.profile && r.d.profile.cities);

  console.log('=== R2-5 智能匹配 CV→JD ===');
  r = await req('/api/match', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ top: 5 }) });
  ok('match ok & count>0', r.d && r.d.ok && r.d.count > 0, r.d && r.d.count);
  ok('match 降序', r.d.matches.length < 2 || r.d.matches[0].score >= r.d.matches[1].score, r.d.matches && r.d.matches.map(m => m.score));
  ok('match 含理由', r.d.matches[0] && r.d.matches[0].reasons && r.d.matches[0].reasons.length > 0, r.d.matches && r.d.matches[0] && r.d.matches[0].reasons);
  const topJobId = r.d.matches[0].job.jobId;

  console.log('=== R2-6 生成简历 (离线, 无 key) ===');
  r = await req('/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobId: topJobId }) });
  ok('generate ok', r.d && r.d.ok, r.d);
  ok('generate 离线(usedLLM=false)', r.d && r.d.usedLLM === false, r.d && r.d.usedLLM);
  ok('generate markdown 非空', r.d && (r.d.markdown || '').length > 200, r.d && (r.d.markdown || '').length);
  ok('generate 写文件', r.d && /boss-.*-cv\.md/.test(r.d.file || ''), r.d && r.d.file);
  ok('generate 标记 generated', (await req('/api/jobs/' + encodeURIComponent(topJobId))).d.generated === true);

  console.log('=== R2-7 单岗详情 + 旧版 generate 兼容 ===');
  r = await req('/api/jobs/' + encodeURIComponent(topJobId));
  ok('单岗详情 ok', r.d && r.d.jobId === topJobId, r.d && r.d.jobId);
  r = await req('/api/jobs/' + encodeURIComponent(topJobId) + '/generate', { method: 'POST' });
  ok('旧版 /generate 兼容', r.d && r.d.ok && r.d.file, r.d);

  console.log('=== R2-8 LLM Key 保存/读取 ===');
  r = await req('/api/llm/key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'sk-or-test1234567890abcdef' }) });
  ok('key 保存 ok', r.d && r.d.ok && /sk-or/.test(r.d.masked), r.d);
  r = await req('/api/llm/key');
  ok('key 读取 hasKey', r.d && r.d.hasKey === true, r.d);
  // match enhance with key 但会真实调用 openrouter? 用 fake key -> 应优雅失败不崩（仅 top5）
  r = await req('/api/match', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ top: 3, enhance: true }) });
  ok('match enhance 不崩', r.d && (r.d.ok || r.d.error), r.d && (r.d.ok ? 'ok' : r.d.error));

  console.log('=== R2-9 爬取守卫 (无 cookie) ===');
  r = await req('/api/crawl/status');
  ok('初始无 cookie', r.d && r.d.hasCookie === false, r.d);
  r = await req('/api/crawl/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ queries: ['AI Agent'] }) });
  ok('无 cookie 启动→400', r.status === 400 && r.d.error, { status: r.status, d: r.d });

  console.log('=== R2-10 爬取 (假 cookie → 优雅风控) ===');
  r = await req('/api/crawl/cookie', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cookie: 'a=1; b=2', cityCode: '101270100', cityName: '成都', queries: ['AI Agent'] }) });
  ok('cookie 保存 ok', r.d && r.d.ok, r.d);
  r = await req('/api/crawl/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ queries: ['AI Agent'], maxPages: 1 }) });
  ok('爬取已启动', r.d && r.d.started === true, r.d);
  // 轮询进度，最多 ~12s，期待优雅结束（安全验证或错误，不崩溃）
  let finalState = null;
  for (let i = 0; i < 12; i++) {
    await new Promise(s => setTimeout(s, 1000));
    const st = (await req('/api/crawl/progress')).d;
    if (!st.running) { finalState = st; break; }
  }
  ok('爬取任务正常结束(未卡死)', finalState !== null, finalState);
  ok('假 cookie 优雅返回(错误提示)', finalState && (finalState.error || finalState.found >= 0), finalState);
  ok('爬取不污染已有岗位', (await req('/api/health')).d.jobs === total, (await req('/api/health')).d.jobs);

  console.log('\n=== 结果: ' + pass + ' 通过, ' + fail + ' 失败 ===');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST CRASH', e); process.exit(2); });
