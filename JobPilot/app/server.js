#!/usr/bin/env node
'use strict';
/*
 * career-ops 求职助手 · 网站后端（零依赖，仅用 Node 内置模块 + 全局 fetch）
 *
 * 核心能力：
 *  1) 服务端直接爬取 BOSS（用户粘贴 cookie，无需任何浏览器扩展）→ 去重存储岗位+JD
 *  2) 接收书签/JSON 导入的岗位（兜底）
 *  3) 我的简历：保存 CV，抽取画像
 *  4) 智能匹配：CV→JD 双向匹配排序（离线打分 + 可选 LLM 理由）
 *  5) 生成简历：JD→CV（调用 OpenRouter 产出优化版简历 Markdown）
 *  6) 托管前端（public/）
 *
 * 运行：node server.js   （PORT 环境变量可改端口，默认 3000）
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');
const lib = require('./lib');

const __dirname0 = __dirname;
const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname0, 'data');
const PUBLIC_DIR = path.join(__dirname0, 'public');
const CORE_JDS = path.join(__dirname0, '..', 'jds');
const SELF_JDS = path.join(DATA_DIR, 'jds');
const STORE = path.join(DATA_DIR, 'boss_ingest.json');
const INDEX = path.join(DATA_DIR, 'boss-import.md');
const COOKIE_FILE = path.join(DATA_DIR, 'boss_cookie.json');
const CV_FILE = path.join(DATA_DIR, 'cv.json');
const KEY_FILE = path.join(DATA_DIR, '.openrouter_key');
const GEN_DIR = path.join(DATA_DIR, 'generated');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(SELF_JDS, { recursive: true });
fs.mkdirSync(GEN_DIR, { recursive: true });
if (fs.existsSync(path.join(__dirname0, '..', 'jds'))) fs.mkdirSync(CORE_JDS, { recursive: true });

function loadStore() {
  try { return JSON.parse(fs.readFileSync(STORE, 'utf8') || '{}'); }
  catch (e) { return {}; }
}
function saveStore(obj) { fs.writeFileSync(STORE, JSON.stringify(obj, null, 2), 'utf8'); }
let store = loadStore();

// 爬取进度（进程内）
let crawlState = { running: false, phase: '', fetched: 0, found: 0, jdDone: 0, done: false, error: null, result: null };

// ---- 小工具 ----
function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(body);
}
function readBody(req, limit = 5 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let data = ''; let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('payload too large')); req.destroy(); return; }
      data += c;
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}
function norm(v) { return v == null ? '' : String(v); }
function fmtSalary(job) {
  const lo = job.salaryMin, hi = job.salaryMax, months = job.salaryMonths;
  const parts = [];
  if (typeof lo === 'number' && typeof hi === 'number') parts.push(`约 ${lo}-${hi}/月`);
  else if (norm(job.salaryDesc)) parts.push(norm(job.salaryDesc));
  if (months) parts.push(`× ${months}薪`);
  return parts.length ? parts.join(' ') : norm(job.salaryDesc);
}
function upsertJob(j) {
  if (!j || !j.jobId) return;
  const id = String(j.jobId);
  if (store[id]) {
    const prev = store[id];
    store[id] = Object.assign({}, prev, j, {
      capturedAt: prev.capturedAt,
      lastSeen: j.capturedAt || new Date().toISOString(),
      jd: j.jd || prev.jd,
      generated: prev.generated || false,
    });
  } else {
    store[id] = Object.assign({}, j, {
      capturedAt: j.capturedAt || new Date().toISOString(),
      lastSeen: j.capturedAt || new Date().toISOString(),
      generated: false,
    });
  }
}

// ---- 把岗位写成 career-ops 兼容的 jds/boss-<id>.md ----
function jobToMarkdown(job) {
  const jobId = norm(job.jobId);
  const title = norm(job.title) || 'untitled';
  const company = norm(job.company);
  const city = norm(job.city);
  const district = norm(job.district);
  const loc = city + (district ? ` · ${district}` : '');
  const dept = norm(job.businessArea) || norm(job.companyIndustry);
  const url = norm(job.url) || `https://www.zhipin.com/job_detail/${jobId}.html`;
  const updated = norm(job.capturedAt).slice(0, 10) || new Date().toISOString().slice(0, 10);
  const jd = norm(job.jd).trim();
  const jdBlock = jd.length >= 50 ? jd : [
    '(BOSS 列表接口未返回 JD 正文；以下为岗位元信息)',
    `- 岗位：${title}`,
    `- 薪资：${norm(job.salaryDesc)}`,
    `- 经验：${norm(job.experience)} ｜ 学历：${norm(job.degree)}`,
  ].join('\n');
  const header = [
    `Source: ${url}`, `Company: ${company}`, `Role: ${title}`,
    `Location: ${loc}`, `Department: ${dept}`, `Salary: ${fmtSalary(job)}`,
    `Updated: ${updated}`, `Source_Type: BOSS直聘 (captured via career-ops server crawl)`, '',
  ].join('\n');
  return { md: header + '# 岗位职责\n' + jdBlock + '\n', fname: `boss-${jobId}.md` };
}
function writeIndex() {
  const rows = Object.values(store).sort((a, b) => (b.capturedAt || '').localeCompare(a.capturedAt || ''));
  const lines = ['# BOSS 直聘导入索引 (career-ops)', '', `更新: ${new Date().toISOString()}`, `岗位数: ${rows.length}`, ''];
  lines.push('| 岗位 | 公司 | 城市 | 薪资 | 链接 | 生成 |');
  lines.push('|------|------|------|------|------|------|');
  for (const j of rows) {
    const u = norm(j.url);
    lines.push(`| ${norm(j.title)} | ${norm(j.company)} | ${norm(j.city)} | ${fmtSalary(j)} | [链接](${u}) | ${j.generated ? '✓' : ''} |`);
  }
  fs.writeFileSync(INDEX, lines.join('\n') + '\n', 'utf8');
}

// ---- 静态文件 ----
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const fp = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!fp.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end('forbidden'); return; }
  fs.readFile(fp, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('404 not found'); return; }
    const ext = path.extname(fp).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(buf);
  });
}

// 读取保存的 OpenRouter key（请求里的优先）
function resolveKey(bodyKey) {
  if (bodyKey && bodyKey.trim()) return bodyKey.trim();
  try { return fs.readFileSync(KEY_FILE, 'utf8').trim(); } catch (e) { return ''; }
}

// ---- 路由 ----
const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname;
  const method = req.method || 'GET';
  if (method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' }); res.end(); return; }

  try {
    if (pathname === '/api/health') return sendJSON(res, 200, { ok: true, jobs: Object.keys(store).length, crawling: crawlState.running });

    // 保存 BOSS cookie（无扩展爬取凭据）
    if (pathname === '/api/crawl/cookie' && method === 'POST') {
      const raw = await readBody(req);
      let p; try { p = JSON.parse(raw); } catch (e) { return sendJSON(res, 400, { error: 'invalid json' }); }
      if (!p.cookie || !p.cookie.trim()) return sendJSON(res, 400, { error: 'cookie 不能为空' });
      const rec = {
        cookie: p.cookie.trim(),
        cityCode: p.cityCode || '101270100',
        cityName: p.cityName || '成都',
        queries: Array.isArray(p.queries) ? p.queries : (p.queries ? [p.queries] : ['AI Agent', '大模型应用', 'AI应用']),
        savedAt: new Date().toISOString(),
      };
      fs.writeFileSync(COOKIE_FILE, JSON.stringify(rec, null, 2), 'utf8');
      return sendJSON(res, 200, { ok: true, cityName: rec.cityName, queries: rec.queries, hasCookie: true });
    }

    // 爬取状态
    if (pathname === '/api/crawl/status' && method === 'GET') {
      let rec = null;
      try { rec = JSON.parse(fs.readFileSync(COOKIE_FILE, 'utf8')); } catch (e) {}
      return sendJSON(res, 200, { hasCookie: !!(rec && rec.cookie), cityName: rec ? rec.cityName : '', queries: rec ? rec.queries : [], state: crawlState });
    }

    // 启动服务端爬取（异步，前端轮询 /api/crawl/progress）
    if (pathname === '/api/crawl/search' && method === 'POST') {
      if (crawlState.running) return sendJSON(res, 409, { error: '已有爬取任务进行中', state: crawlState });
      let rec = null;
      try { rec = JSON.parse(fs.readFileSync(COOKIE_FILE, 'utf8')); } catch (e) {}
      if (!rec || !rec.cookie) return sendJSON(res, 400, { error: '请先在「采集」页粘贴 BOSS cookie' });
      const body = await readBody(req).then(b => { try { return JSON.parse(b); } catch (e) { return {}; } }).catch(() => ({}));
      const queries = Array.isArray(body.queries) && body.queries.length ? body.queries : rec.queries;
      const maxPages = Math.max(1, Math.min(parseInt(body.maxPages, 10) || 3, 10));
      crawlState = { running: true, phase: 'init', fetched: 0, found: 0, jdDone: 0, done: false, error: null, result: null };
      // 异步执行
      (async () => {
        const r = await lib.crawlBOSS({
          cookie: rec.cookie, cityCode: rec.cityCode, cityName: rec.cityName,
          queries, maxPages,
          onLog: (phase, msg, count) => {
            crawlState.phase = phase;
            if (typeof count === 'number') crawlState.found = count;
            else crawlState.found = Object.keys(store).length;
            if (phase === 'page') crawlState.fetched++;
            if (phase === 'enrich') crawlState.phase = 'enrich';
            if (phase === 'done') { crawlState.jdDone = (r && r.jobs ? r.jobs.filter(j => j.jd).length : 0); }
          },
        });
        if (r.error) {
          crawlState.error = r.error; crawlState.hint = r.hint;
          if (r.partial && r.partial.length) { r.partial.forEach(upsertJob); saveStore(store); writeIndex(); crawlState.found = Object.keys(store).length; }
        } else if (r.jobs) {
          r.jobs.forEach(upsertJob); saveStore(store); writeIndex();
          crawlState.found = Object.keys(store).length;
          crawlState.jdDone = r.jobs.filter(j => j.jd).length;
        }
        crawlState.running = false; crawlState.done = true; crawlState.result = r.error ? null : { count: (r.jobs || []).length };
      })();
      return sendJSON(res, 200, { ok: true, started: true, msg: '爬取已启动，请轮询 /api/crawl/progress' });
    }

    // 爬取进度
    if (pathname === '/api/crawl/progress' && method === 'GET') return sendJSON(res, 200, crawlState);

    // 接收书签/JSON 导入的岗位（兜底采集方式）
    if (pathname === '/api/ingest/jobs' && method === 'POST') {
      const raw = await readBody(req);
      let payload;
      try { payload = JSON.parse(raw); } catch (e) { return sendJSON(res, 400, { error: 'invalid json' }); }
      const jobs = Array.isArray(payload) ? payload : (payload.jobs || []);
      let added = 0, updated = 0, received = 0;
      for (const j of jobs) {
        if (!j || !j.jobId) continue;
        received++;
        const isNew = !store[String(j.jobId)];
        upsertJob(j);
        if (isNew) added++; else updated++;
      }
      saveStore(store); writeIndex();
      return sendJSON(res, 200, { ok: true, received, added, updated, total: Object.keys(store).length, note: '导入成功' });
    }

    // 岗位列表（支持 keyword / city 过滤）
    if (pathname === '/api/jobs/clear' && method === 'POST') {
      const n = Object.keys(store).length;
      store = {};
      saveStore(store);
      return sendJSON(res, 200, { ok: true, cleared: n });
    }
    if (pathname === '/api/jobs' && method === 'GET') {
      const kw = (parsed.query.keyword || '').toLowerCase();
      const city = (parsed.query.city || '').toLowerCase();
      let rows = Object.values(store);
      if (kw) rows = rows.filter((j) => {
        const hay = `${norm(j.title)} ${norm((j.skills || []).join(' '))} ${norm((j.labels || []).join(' '))} ${norm(j.company)}`.toLowerCase();
        return hay.includes(kw);
      });
      if (city) rows = rows.filter((j) => norm(j.city).toLowerCase().includes(city));
      rows.sort((a, b) => (b.capturedAt || '').localeCompare(a.capturedAt || ''));
      return sendJSON(res, 200, { count: rows.length, jobs: rows });
    }

    // 保存 / 读取 CV
    if (pathname === '/api/cv' && method === 'POST') {
      const raw = await readBody(req);
      let p; try { p = JSON.parse(raw); } catch (e) { return sendJSON(res, 400, { error: 'invalid json' }); }
      if (!p.text || !p.text.trim()) return sendJSON(res, 400, { error: 'CV 内容不能为空' });
      const profile = lib.extractProfile(p.text);
      const rec = { text: p.text, profile, savedAt: new Date().toISOString() };
      fs.writeFileSync(CV_FILE, JSON.stringify(rec, null, 2), 'utf8');
      return sendJSON(res, 200, { ok: true, profile });
    }
    if (pathname === '/api/cv' && method === 'GET') {
      let rec = null; try { rec = JSON.parse(fs.readFileSync(CV_FILE, 'utf8')); } catch (e) {}
      if (!rec) return sendJSON(res, 404, { error: '尚未保存简历' });
      return sendJSON(res, 200, rec);
    }

    // 智能匹配：CV→JD
    if (pathname === '/api/match' && method === 'POST') {
      let cvRec = null; try { cvRec = JSON.parse(fs.readFileSync(CV_FILE, 'utf8')); } catch (e) {}
      if (!cvRec || !cvRec.profile) return sendJSON(res, 400, { error: '请先到「我的简历」保存 CV' });
      const body = await readBody(req).then(b => { try { return JSON.parse(b); } catch (e) { return {}; } }).catch(() => ({}));
      const top = Math.max(1, Math.min(parseInt(body.top, 10) || 20, 100));
      const jobs = Object.values(store);
      const ranked = lib.scoreJobsAgainstCV(jobs, cvRec.profile).slice(0, top);
      // 可选：用 LLM 生成匹配理由（逐个较慢，默认只对 top5 增强）
      const key = resolveKey(body.apiKey);
      const enhance = body.enhance && key;
      if (enhance) {
        const slice = ranked.slice(0, 5);
        for (const item of slice) {
          try {
            const { system, user } = lib.buildMatchReasonPrompt(cvRec.profile, item.job);
            const reason = await lib.callOpenRouter({ apiKey: key, model: body.model, system, user, maxTokens: 240 });
            item.llmReason = reason;
          } catch (e) { item.llmReason = '(LLM 理由生成失败：' + (e.message || e) + ')'; }
        }
      }
      return sendJSON(res, 200, { ok: true, count: ranked.length, matches: ranked });
    }

    // 生成简历：JD→CV（OpenRouter）
    if (pathname === '/api/generate' && method === 'POST') {
      const raw = await readBody(req);
      let p; try { p = JSON.parse(raw); } catch (e) { return sendJSON(res, 400, { error: 'invalid json' }); }
      const id = norm(p.jobId);
      const job = id ? store[id] : null;
      if (!job) return sendJSON(res, 404, { error: '岗位不存在，请先采集/导入' });
      const targetJob = p.job || job;
      let cvRec = null; try { cvRec = JSON.parse(fs.readFileSync(CV_FILE, 'utf8')); } catch (e) {}
      const cvText = (cvRec && cvRec.text) || p.cvText || '';
      if (!cvText.trim()) return sendJSON(res, 400, { error: '请先到「我的简历」保存 CV，或在请求里带 cvText' });
      const profile = (cvRec && cvRec.profile) || lib.extractProfile(cvText);
      const matched = Array.isArray(p.matched) ? p.matched : [];
      const key = resolveKey(p.apiKey);
      let markdown, usedLLM = false;
      if (key) {
        try {
          const { system, user } = lib.buildCVGenPrompt(cvText, targetJob, matched);
          markdown = await lib.callOpenRouter({ apiKey: key, model: p.model || 'deepseek/deepseek-chat', system, user, maxTokens: 1800 });
          usedLLM = true;
        } catch (e) { return sendJSON(res, 502, { error: 'OpenRouter 调用失败：' + (e.message || e) }); }
      } else {
        markdown = lib.generateTailoredCv(cvText, targetJob, profile, matched);
      }
      const fname = `boss-${norm(targetJob.jobId)}-cv.md`;
      fs.mkdirSync(GEN_DIR, { recursive: true });
      fs.writeFileSync(path.join(GEN_DIR, fname), markdown, 'utf8');
      store[id] = store[id] || {}; store[id].generated = true; saveStore(store); writeIndex();
      return sendJSON(res, 200, { ok: true, file: fname, markdown, usedLLM });
    }

    // 保存 OpenRouter key
    if (pathname === '/api/llm/key' && method === 'POST') {
      const raw = await readBody(req);
      let p; try { p = JSON.parse(raw); } catch (e) { return sendJSON(res, 400, { error: 'invalid json' }); }
      if (!p.key || !p.key.trim()) return sendJSON(res, 400, { error: 'key 不能为空' });
      fs.writeFileSync(KEY_FILE, p.key.trim(), 'utf8');
      return sendJSON(res, 200, { ok: true, masked: p.key.trim().slice(0, 6) + '…' + p.key.trim().slice(-4) });
    }
    if (pathname === '/api/llm/key' && method === 'GET') {
      let k = ''; try { k = fs.readFileSync(KEY_FILE, 'utf8').trim(); } catch (e) {}
      return sendJSON(res, 200, { hasKey: !!k, masked: k ? k.slice(0, 6) + '…' + k.slice(-4) : '' });
    }

    // 生成简历（兼容旧接口：写出 jds/boss-<id>.md）
    if (pathname.startsWith('/api/jobs/') && pathname.endsWith('/generate') && method === 'POST') {
      const id = decodeURIComponent(pathname.split('/')[3]);
      const job = store[id];
      if (!job) return sendJSON(res, 404, { error: 'job not found' });
      const { md, fname } = jobToMarkdown(job);
      const targets = [];
      if (fs.existsSync(path.join(__dirname0, '..', 'jds'))) targets.push(CORE_JDS);
      targets.push(SELF_JDS);
      const written = [];
      for (const dir of targets) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, fname), md, 'utf8');
        written.push(path.join(dir, fname));
      }
      store[id].generated = true; saveStore(store); writeIndex();
      return sendJSON(res, 200, { ok: true, file: fname, paths: written });
    }

    // 单岗位详情
    if (pathname.startsWith('/api/jobs/') && method === 'GET') {
      const id = decodeURIComponent(pathname.split('/')[3]);
      const job = store[id];
      if (!job) return sendJSON(res, 404, { error: 'job not found' });
      return sendJSON(res, 200, job);
    }

    // 提供油猴/书签脚本源码
    if ((pathname === '/boss-radar.user.js' || pathname === '/boss-radar.bookmarklet.js') && method === 'GET') {
      const candidates = [
        path.join(PUBLIC_DIR, pathname.slice(1)),
        path.join(__dirname0, '..', '.agents', 'skills', 'boss-radar', 'boss-radar.user.js'),
      ];
      for (const fp of candidates) {
        if (fs.existsSync(fp)) return fs.readFile(fp, (err, buf) => {
          if (err) { res.writeHead(404); res.end('not found'); return; }
          res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }); res.end(buf);
        });
      }
      res.writeHead(404); res.end('not found'); return;
    }

    if (method === 'GET') return serveStatic(req, res, pathname);
    return sendJSON(res, 404, { error: 'not found' });
  } catch (e) {
    return sendJSON(res, 500, { error: String((e && e.message) || e) });
  }
});

server.listen(PORT, () => {
  console.log(`[career-ops] 求职助手后端已启动: http://localhost:${PORT}`);
  console.log(`[career-ops] 采集方式：① 粘贴 BOSS cookie 服务端爬取（无扩展） ② 书签/JSON 导入`);
});
