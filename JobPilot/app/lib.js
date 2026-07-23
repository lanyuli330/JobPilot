'use strict';
/*
 * lib.js — career-ops 求职助手 · 共享库（零依赖，仅用 Node 内置模块 + 全局 fetch）
 * 被 server.js 与测试脚本复用。
 * 职责：
 *  - BOSS 接口响应解析（搜索 / 详情 / JD 富化）
 *  - 薪资解析、CV 画像抽取、CV→JD 匹配打分
 *  - JD→CV 生成 prompt 构建、OpenRouter 调用封装
 */

// ─────────────────────────────────────────────────────────── BOSS 接口

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const SEARCH_API = (query, city, page) =>
  'https://www.zhipin.com/wapi/zpgeek/search/joblist.json?scene=1' +
  '&query=' + encodeURIComponent(query) +
  '&city=' + encodeURIComponent(city) +
  '&page=' + page + '&pageSize=30';

const DETAIL_API = (sid, lid) =>
  'https://www.zhipin.com/wapi/zpgeek/job/detail.json?securityId=' +
  encodeURIComponent(sid) + (lid ? '&lid=' + encodeURIComponent(lid) : '');

// 深度查找对象里第一个匹配 key 正则的字段值
function findField(obj, keyRe, depth) {
  depth = depth || 0;
  if (obj == null || depth > 6) return undefined;
  if (typeof obj !== 'object') return undefined;
  if (Array.isArray(obj)) {
    for (const it of obj) {
      const r = findField(it, keyRe, depth + 1);
      if (r !== undefined) return r;
    }
    return undefined;
  }
  for (const k of Object.keys(obj)) {
    if (keyRe.test(k)) return obj[k];
    const r = findField(obj[k], keyRe, depth + 1);
    if (r !== undefined) return r;
  }
  return undefined;
}

function norm(v) { return v == null ? '' : String(v); }

// 把单个 BOSS 岗位对象归一化成内部记录
function parseJob(o) {
  if (!o || typeof o !== 'object') return null;
  const jobId = norm(o.encryptJobId || o.jobId || o.encryptId);
  if (!jobId) return null;
  const title = norm(o.jobName || o.title || o.positionName);
  const company = norm(o.brandName || o.companyName || o.company);
  const city = norm(o.cityName || o.city || (o.cityNameText || ''));
  const district = norm(o.areaDistrict || o.district || (o.area ? (String(o.area).split('·')[1] || '') : ''));
  const salaryDesc = norm(o.salaryDesc || o.salary);
  // 技能 / 标签
  let skills = [];
  if (Array.isArray(o.skills)) skills = o.skills.map(norm).filter(Boolean);
  else if (typeof o.skills === 'string') skills = o.skills.split(/[,，、/]/).map(s => s.trim()).filter(Boolean);
  if (!skills.length && Array.isArray(o.jobLabels)) skills = o.jobLabels.map(norm).filter(Boolean);
  if (!skills.length && Array.isArray(o.tags)) skills = o.tags.map(norm).filter(Boolean);
  const lid = norm(o.lid);
  const securityId = norm(o.securityId);
  const experience = norm(o.jobExperience || o.experience);
  const degree = norm(o.jobDegree || o.degree);
  const jd = norm(o.postDescription || o.jobDesc || o.description);
  const url = o.encryptJobId
    ? 'https://www.zhipin.com/job_detail/' + o.encryptJobId + '.html'
    : norm(o.url);
  const parsedSalary = parseSalary(salaryDesc);
  return {
    jobId, title, company, city, district,
    salaryDesc, salaryMin: parsedSalary.min, salaryMax: parsedSalary.max, salaryMonths: parsedSalary.months,
    skills, labels: skills, experience, degree,
    lid, securityId, jd, url,
    capturedAt: new Date().toISOString(),
  };
}

// 薪资解析："15-25K·13薪" → {min,max,months}
function parseSalary(s) {
  s = norm(s);
  const out = { min: null, max: null, months: null };
  if (!s) return out;
  const m = s.match(/(\d+(?:\.\d+)?)\s*[-~]\s*(\d+(?:\.\d+)?)\s*([KkWw万])?/);
  if (m) {
    let unit = 1;
    if (m[3]) unit = (/[Kk]/.test(m[3]) ? 1000 : 10000);
    out.min = Math.round(parseFloat(m[1]) * unit);
    out.max = Math.round(parseFloat(m[2]) * unit);
  }
  const mm = s.match(/(\d+)\s*薪/);
  if (mm) out.months = parseInt(mm[1], 10);
  return out;
}

// 服务端带 cookie 爬取 BOSS（无扩展；用户只需粘贴一次 cookie）
// 返回 { jobs:[...] } 或 { error, code, hint }
async function crawlBOSS({ cookie, cityCode, cityName, queries, maxPages, onLog }) {
  const log = onLog || (() => {});
  if (!cookie || !cookie.trim()) return { error: '缺少 BOSS cookie，无法爬取', hint: '请在「采集」页粘贴你的 BOSS 登录 cookie。' };
  const results = {};
  const headers = {
    'Cookie': cookie,
    'User-Agent': UA,
    'Referer': 'https://www.zhipin.com/',
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
  };
  const qs = (queries && queries.length) ? queries : ['AI Agent'];
  const pages = Math.max(1, Math.min(maxPages || 3, 10));
  const cnt = () => Object.keys(results).length;
  try {
    for (const q of qs) {
      log('search', `采集关键词「${q}」@${cityName || cityCode}`, cnt());
      for (let p = 1; p <= pages; p++) {
        const url = SEARCH_API(q, cityCode || '101270100', p);
        const r = await fetch(url, { headers, redirect: 'follow' });
        const text = await r.text();
        let d = null;
        try { d = JSON.parse(text); } catch (e) { d = null; }
        // BOSS 风控：返回非 JSON / code!=0 / 含 _security_check
        if (text.includes('_security_check') || (d && d.code && d.code !== 0)) {
          return {
            error: 'BOSS 触发了安全验证（人机校验 / 风控），服务端 cookie 爬取被拦截。',
            code: d ? d.code : 'HTML',
            hint: '换用「书签小工具」在已登录的浏览器里采集（那是用你自己的登录态，不会被拦），或等几分钟再试。',
            partial: Object.values(results),
          };
        }
        if (!d) return { error: 'BOSS 接口返回非预期内容', hint: 'cookie 可能已失效，请重新复制。', partial: Object.values(results) };
        const list = findField(d, /jobList/i) || [];
        if (!Array.isArray(list)) return { error: 'BOSS 接口结构变化，未找到岗位列表', hint: '接口可能已更新，请联系维护者。', partial: Object.values(results) };
        for (const o of list) {
          const job = parseJob(o);
          if (job) results[job.jobId] = job;
        }
        log('page', `  ${q} 第${p}页 → 累计 ${cnt()} 个岗位`, cnt());
        if (list.length < 30) break; // 末页
      }
    }
    // JD 富化：对缺 JD 且有 securityId 的岗位调详情接口
    const need = Object.values(results).filter(j => !j.jd && j.securityId);
    log('enrich', `补全 JD：需富化 ${need.length} 个`, cnt());
    let done = 0;
    for (const j of need) {
      try {
        const r = await fetch(DETAIL_API(j.securityId, j.lid), { headers });
        const d = await r.json();
        if (d && d.code === 0) {
          const jd = findField(d, /postDescription|jobDesc/i);
          if (jd) { j.jd = norm(jd); done++; }
        }
      } catch (e) { /* 单条失败不影响整体 */ }
    }
    log('done', `采集完成：岗位 ${cnt()}，其中含 JD ${done + Object.values(results).filter(j => j.jd && !need.includes(j)).length}`, cnt());
    return { jobs: Object.values(results) };
  } catch (e) {
    return { error: '爬取异常：' + (e && e.message || e), partial: Object.values(results) };
  }
}

// ─────────────────────────────────────────────────────────── CV 画像 + 匹配

// 常见技能/领域关键词词典（用于在 CV 与岗位里做交集匹配）
const SKILL_DICT = [
  'Agent', 'RAG', 'LLM', '大模型', '多模态', 'Transformer', 'Swin', 'PyTorch', 'TensorFlow',
  'Python', 'Java', 'Go', 'C++', 'Rust', 'JavaScript', 'TypeScript', 'Node', 'FastAPI', 'Flask',
  'Spring', 'React', 'Vue', 'LangChain', 'LangGraph', 'LlamaIndex', 'ChromaDB', 'Milvus',
  '向量数据库', 'Embedding', 'Fine-tuning', '微调', 'MCP', 'Function Calling', '工具调用',
  '深度学习', '机器学习', 'NLP', 'CV', '计算机视觉', '强化学习', 'Prompt', '知识图谱',
  'MySQL', 'PostgreSQL', 'Redis', 'MongoDB', 'Kafka', 'Docker', 'Kubernetes', '微服务',
  '分布式', '高并发', '推荐系统', 'A/B', '数据清洗', '特征工程', 'SQL', 'Linux', 'Git',
  'Streamlit', 'Gradio', 'Chainlit', 'Coze', 'Dify', '智能体', '工作流', '编排', 'RPA',
];

const CITY_DICT = ['北京', '上海', '广州', '深圳', '杭州', '成都', '南京', '武汉', '西安', '苏州', '重庆', '长沙', '天津', '厦门', '青岛', '合肥', '郑州', '宁波'];

function tokenizeSkills(text) {
  const found = new Set();
  const lower = text.toLowerCase();
  for (const s of SKILL_DICT) {
    // 大小写不敏感匹配（中文直接包含即可）
    if (/[a-zA-Z]/.test(s)) {
      if (lower.includes(s.toLowerCase())) found.add(s);
    } else if (text.includes(s)) {
      found.add(s);
    }
  }
  // 从「求职意向」行额外抽取角色关键词
  const intent = (text.match(/求职意向[：:]\s*([^\n]+)/) || [])[1] || '';
  return { skills: found, intent };
}

function extractProfile(cvText) {
  const { skills, intent } = tokenizeSkills(cvText || '');
  const cities = new Set();
  for (const c of CITY_DICT) if (cvText && cvText.includes(c)) cities.add(c);
  // 角色关键词
  const roles = new Set();
  const roleKw = ['Agent 开发', 'AI 应用开发', '后端开发', '算法工程师', '大模型', 'NLP', '数据', '前端', '全栈', '机器学习'];
  for (const r of roleKw) if (cvText && cvText.includes(r)) roles.add(r);
  if (intent) {
    for (const r of roleKw) if (intent.includes(r)) roles.add(r);
    for (const c of CITY_DICT) if (intent.includes(c)) cities.add(c);
  }
  return { skills: [...skills], cities: [...cities], roles: [...roles], intent: intent.trim(), raw: cvText || '' };
}

// CV→JD 匹配打分（离线关键词交集，可选 LLM 增强理由）
function scoreJobsAgainstCV(jobs, profile) {
  const origSkills = (profile.skills || []);
  const lowerToOrig = new Map(origSkills.map(s => [s.toLowerCase(), s]));
  const pSkills = new Set(origSkills.map(s => s.toLowerCase()));
  const pCities = new Set((profile.cities || []));
  const pRoles = new Set((profile.roles || []).map(s => s.toLowerCase()));
  const scored = jobs.map(job => {
    const jobSkills = new Set([
      ...(job.skills || []).map(s => String(s).toLowerCase()),
      ...(job.labels || []).map(s => String(s).toLowerCase()),
    ]);
    const titleLower = (job.title || '').toLowerCase();
    const matchedLower = [...pSkills].filter(s => jobSkills.has(s));
    const matched = matchedLower.map(s => lowerToOrig.get(s) || s);
    // 角色/标题匹配
    const roleHit = [...pRoles].some(r => titleLower.includes(r));
    // 城市匹配（岗位城市含在期望城市里，或反过来）
    const cityHit = pCities.has(job.city) || (job.city && [...pCities].some(c => job.city.includes(c)));
    let score = Math.min(70, matched.length * 14);
    if (roleHit) score += 18;
    if (cityHit) score += 12;
    score = Math.min(100, score);
    const reasons = [];
    if (matched.length) reasons.push('技能匹配：' + matched.slice(0, 6).join('、'));
    if (roleHit) reasons.push('方向契合：岗位与你的求职意向一致');
    if (cityHit) reasons.push('城市匹配：' + job.city);
    if (!reasons.length) reasons.push('暂未检测到强匹配项，可查看 JD 细节');
    return { job, score, matched, reasons, roleHit, cityHit };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

// ─────────────────────────────────────────────────────────── LLM（OpenRouter）

async function callOpenRouter({ apiKey, model, system, user, maxTokens }) {
  if (!apiKey) throw new Error('缺少 OpenRouter API Key（在「我的简历」页填写，或后端 /api/llm/key 保存）');
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + apiKey },
    body: JSON.stringify({
      model: model || 'deepseek/deepseek-chat',
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      max_tokens: maxTokens || 1600,
      temperature: 0.3,
    }),
  });
  const d = await res.json();
  if (d.error) throw new Error(d.error.message || 'OpenRouter 调用失败');
  return (d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || '';
}

function buildMatchReasonPrompt(profile, job) {
  const system = '你是求职匹配分析师。根据用户画像与目标岗位，用中文给出 2-3 句匹配判断，说明为什么适合/不适合，并给出 1 条提升建议。不要编造经历。';
  const user = `【用户画像】\n技能：${(profile.skills || []).join('、') || '未填写'}\n期望城市：${(profile.cities || []).join('、') || '不限'}\n求职意向：${profile.intent || '未填写'}\n\n【目标岗位】\n${job.title} @ ${job.company}（${job.city}）\n薪资：${job.salaryDesc || '-'}\n技能要求：${(job.skills || []).join('、') || '-'}\nJD：${(job.jd || '').slice(0, 600)}\n\n请给出匹配分析与建议。`;
  return { system, user };
}

function buildCVGenPrompt(cvText, job, matched) {
  const jdParsed = parseJd(job.jd || '');
  const reqList = [...new Set([...jdParsed.skills, ...(job.skills || [])])].join('、') || '-';
  const m = (matched && matched.length) ? '\n用户已与岗位匹配的技能：' + matched.join('、') + '（请在简历中重点突出这些）。' : '';
  const jdNote = jdParsed.requirements.length
    ? '\n岗位「任职要求」要点：\n- ' + jdParsed.requirements.slice(0, 10).join('\n- ')
    : '';
  const respNote = jdParsed.responsibilities.length
    ? '\n岗位「岗位职责」要点：\n- ' + jdParsed.responsibilities.slice(0, 10).join('\n- ')
    : '';
  const system = '你是资深简历优化师。基于用户原始简历与目标岗位 JD，产出一份 Markdown 格式的中文简历：保留用户真实经历，按与目标岗位的匹配度重新排列/突出相关项目与技能，删除明显无关内容，不编造任何经历。结构：个人信息、教育经历、项目经历（按匹配度排序，突出与岗位相关的技术点）、专业技能。';
  const user = `【我的原始简历】\n${cvText || '(未提供，请基于岗位要求给出能力建议)'}\n\n【目标岗位 JD】\n岗位：${job.title} @ ${job.company}（${job.city}）\n薪资：${job.salaryDesc || '-'}\nJD 要求的核心技能：${reqList}\n${jdNote}${respNote}\nJD 正文：\n${job.jd || '(无 JD 正文)'}${m}\n\n请产出优化后的简历 Markdown，务必围绕上述 JD 要求来组织与突出用户的经历。`;
  return { system, user };
}

// 从简历文本里尽力抽取基本信息（姓名/电话/邮箱/微信）
function extractContact(cvText) {
  const lines = (cvText || '').split(/\n+/).map(s => s.trim()).filter(Boolean);
  const phone = (cvText || '').match(/1[3-9]\d{9}/);
  const email = (cvText || '').match(/[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}/);
  const wechat = (cvText || '').match(/(?:微信|WeChat|wx)[:：\s]*([\w-]{5,})/i);
  let name = '';
  for (const l of lines) { if (/^[一-龥]{2,4}$/.test(l)) { name = l; break; } }
  const out = [];
  if (name) out.push(`- 姓名：${name}`);
  if (phone) out.push(`- 电话：${phone[0]}`);
  if (email) out.push(`- 邮箱：${email[0]}`);
  if (wechat) out.push(`- 微信：${wechat[1]}`);
  return out.join('\n');
}

// 解析 JD 正文 → 结构化要求（技能 / 职责 / 任职要求 / 学历 / 年限）
// 与前端 lib-front.js 同源，纯字符串处理。
function parseJd(jd) {
  jd = (jd || '').trim();
  const out = { skills: [], experienceYears: null, degree: '', responsibilities: [], requirements: [], keywords: [] };
  if (!jd) return out;
  const lower = jd.toLowerCase();
  const seen = new Set();
  for (const s of SKILL_DICT) {
    if (/[a-zA-Z]/.test(s)) { if (lower.includes(s.toLowerCase())) seen.add(s); }
    else if (jd.includes(s)) { seen.add(s); }
  }
  const ctxRe = /(?:熟悉|精通|掌握|了解|熟练|使用|具备|经验|优先|有|能)\s*[:：]?\s*([A-Za-z][A-Za-z0-9.+#]{1,})/g;
  let m;
  while ((m = ctxRe.exec(jd))) { const w = m[1]; if (w.length >= 2) seen.add(w); }
  out.skills = [...seen];
  const deg = jd.match(/博士|硕士|本科|大专|985|211/);
  out.degree = deg ? deg[0] : '';
  const yr = jd.match(/(\d+)\s*[-~到]?\s*\d*\s*年/);
  if (yr) out.experienceYears = parseInt(yr[1], 10);
  const lines = jd.split(/\n+/).map(s => s.replace(/^[\s\-•·*▶◆]+/, '').replace(/<[^>]+>/g, '').trim()).filter(Boolean);
  const reqKw = /任职|要求|资格|优先|熟悉|精通|掌握|了解|具备|有.{0,4}经验|学历|熟练|能够|良好的|年以上|沟通|团队|责任心|语言/;
  const respKw = /职责|负责|参与|主导|设计|开发|维护|搭建|推动|协助|跟进|完成|撰写|输出|对接|落地|支持|制定|优化|实现/;
  for (const l of lines) {
    if (l.length < 6) continue;
    if (reqKw.test(l)) out.requirements.push(l);
    else if (respKw.test(l)) out.responsibilities.push(l);
  }
  if (!out.requirements.length && !out.responsibilities.length) {
    out.requirements = lines.filter(l => l.length >= 8).slice(0, 12);
  }
  out.keywords = out.skills.slice(0, 12);
  return out;
}

// 离线简历生成（与前端 lib-front.js 同源）：真正基于「目标岗位真实 JD」重组简历
function generateTailoredCv(cvText, job, profile, matched) {
  profile = profile || {};
  matched = matched || [];
  const jTitle = job.title || '目标岗位';
  const jCompany = job.company || '';
  const jCity = job.city || '';
  const jdRaw = (job.jd || '').trim();
  const hasJd = jdRaw.length > 0;
  const jd = hasJd ? parseJd(jdRaw) : { skills: [], responsibilities: [], requirements: [], degree: '', experienceYears: null };

  const reqSkills = new Set();
  [...jd.skills, ...(Array.isArray(job.skills) ? job.skills : [])].forEach(s => { const k = String(s).trim(); if (k) reqSkills.add(k); });

  const userSkills = new Set([...(profile.skills || []), ...matched].map(s => String(s).trim()).filter(Boolean));
  const lowerToOrig = new Map();
  for (const s of userSkills) lowerToOrig.set(s.toLowerCase(), s);

  const matchedJd = [...reqSkills].filter(s => lowerToOrig.has(s.toLowerCase())).map(s => lowerToOrig.get(s.toLowerCase()));
  const extraUser = [...userSkills].filter(s => !reqSkills.has(s));
  const gap = [...reqSkills].filter(s => !lowerToOrig.has(s.toLowerCase()));

  const skillList = [...matchedJd, ...extraUser];
  const skillMd = skillList.length ? skillList.join('、') : '（请完善简历技能）';

  const lines = (cvText || '').split(/\n+/).map(s => s.trim()).filter(Boolean);
  const jdKw = new Set([...jd.skills, ...jd.responsibilities, ...jd.requirements, ...(Array.isArray(job.skills) ? job.skills : [])].map(s => String(s).toLowerCase()).filter(Boolean));
  const scored = lines.map(l => {
    const ll = l.toLowerCase();
    let hit = 0;
    for (const k of jdKw) if (k.length >= 2 && ll.includes(k)) hit++;
    for (const s of matchedJd) if (ll.includes(String(s).toLowerCase())) hit += 2;
    return { l, hit };
  });
  scored.sort((a, b) => b.hit - a.hit);
  const top = scored.filter(x => x.hit > 0).slice(0, 12).map(x => '- ' + x.l);
  const projectBlock = top.length >= 2 ? top.join('\n') : lines.slice(0, 12).map(l => '- ' + l).join('\n');

  const contact = extractContact(cvText);
  const summary = hasJd
    ? `面向「${jTitle}」岗位，基于其 JD 要求，重点突出以下匹配项：${matchedJd.length ? matchedJd.slice(0, 6).join('、') : '（简历技能与 JD 交集较少，建议补充相关项目经历）'}。` +
      (gap.length ? ` JD 还提到 ${gap.slice(0, 4).join('、')} 等方向，可作为后续补强重点。` : '')
    : `面向「${jTitle}」岗位生成（该岗位暂无 JD 正文，仅基于岗位标题与技能标签；建议补全 JD 后重新生成以获得更高贴合度）。`;

  let jdMapMd = '';
  if (hasJd && (matchedJd.length || gap.length)) {
    const rows = [...matchedJd, ...gap].slice(0, 10).map(s => {
      const got = lowerToOrig.has(s.toLowerCase());
      return `- ${got ? '✅' : '➕待补'} **${s}**${got ? '' : '（简历暂未体现，建议补充相关经历）'}`;
    }).join('\n');
    jdMapMd = '## JD 要求 ↔ 我的匹配\n' + rows + '\n';
  }

  const md = [
    `# ${profile.intent || jTitle} · 求职简历`, '',
    '> 本简历由 career-ops 根据「我的简历 + 目标岗位真实 JD」自动优化生成（离线版，未调用 LLM）。',
    '> ' + (hasJd ? '已解析该岗位 JD，按 JD 要求重组技能与项目，匹配项前置突出。' : '该岗位暂无 JD，仅按标题/技能生成，建议补全 JD。'), '',
    contact ? '## 基本信息\n' + contact : '## 基本信息\n- （请在原始简历中补充姓名/联系方式）', '',
    '## 个人简介',
    summary, '',
    '## 求职意向',
    `- 目标岗位：**${jTitle}**${jCompany ? ' @ ' + jCompany : ''}${jCity ? '（' + jCity + '）' : ''}`,
    `- 期望城市：${(profile.cities || []).join('、') || '不限'}`,
    jd.degree ? `- 岗位学历要求：${jd.degree}` : '',
    (jd.experienceYears != null) ? `- 岗位经验要求：${jd.experienceYears} 年以上` : '',
    '',
    '## 专业技能（按 JD 匹配度排序）', skillMd, '',
    '## 项目 / 工作经历（按 JD 相关度排序）',
    projectBlock || '（未从原始简历中识别到相关经历，请补充项目描述）', '',
    jdMapMd,
    '## 岗位 JD 原文（节选）',
    hasJd ? jdRaw.slice(0, 1000) : '（无）',
    '',
    '---', `_由 career-ops 离线生成 · ${new Date().toISOString().slice(0, 10)}_`,
  ].filter(B => B !== '').join('\n');
  return md;
}

module.exports = {
  UA, SEARCH_API, DETAIL_API, findField, norm, parseJob, parseSalary,
  crawlBOSS, SKILL_DICT, CITY_DICT, tokenizeSkills, extractProfile,
  scoreJobsAgainstCV, callOpenRouter, buildMatchReasonPrompt, buildCVGenPrompt,
  parseJd, extractContact, generateTailoredCv,
};
