/*
 * lib-front.js — 前端共享库（与后端 lib.js 同源逻辑，可在浏览器与 Node 下复用）
 * 职责：
 *   - CV 画像抽取（extractProfile）
 *   - CV→JD 反向匹配打分（scoreJobsAgainstCV）：以简历为输入，找最匹配的岗位
 *   - 离线简历生成（generateTailoredCv）：根据岗位 JD + 用户 CV 产出突出匹配点的优化版简历
 * 同时支持浏览器 <script> 全局 BossRadarLib 与 Node module.exports。
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.BossRadarLib = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 常见技能/领域关键词词典（与后端 lib.js 保持一致）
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
      if (/[a-zA-Z]/.test(s)) {
        if (lower.includes(s.toLowerCase())) found.add(s);
      } else if (text.includes(s)) {
        found.add(s);
      }
    }
    const intent = (text.match(/求职意向[：:]\s*([^\n]+)/) || [])[1] || '';
    return { skills: found, intent };
  }

  function extractProfile(cvText) {
    const { skills, intent } = tokenizeSkills(cvText || '');
    const cities = new Set();
    for (const c of CITY_DICT) if (cvText && cvText.includes(c)) cities.add(c);
    const roles = new Set();
    const roleKw = ['Agent 开发', 'AI 应用开发', '后端开发', '算法工程师', '大模型', 'NLP', '数据', '前端', '全栈', '机器学习'];
    for (const r of roleKw) if (cvText && cvText.includes(r)) roles.add(r);
    if (intent) {
      for (const r of roleKw) if (intent.includes(r)) roles.add(r);
      for (const c of CITY_DICT) if (intent.includes(c)) cities.add(c);
    }
    return { skills: [...skills], cities: [...cities], roles: [...roles], intent: intent.trim(), raw: cvText || '' };
  }

  // CV→JD 反向匹配打分（离线关键词交集，技能词典 + 角色 + 城市）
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
      const roleHit = [...pRoles].some(r => titleLower.includes(r));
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

  // 从简历文本里尽力抽取基本信息（姓名/电话/邮箱/微信）
  function extractContact(cvText) {
    const lines = (cvText || '').split(/\n+/).map(s => s.trim()).filter(Boolean);
    const phone = (cvText || '').match(/1[3-9]\d{9}/);
    const email = (cvText || '').match(/[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}/);
    const wechat = (cvText || '').match(/(?:微信|WeChat|wx)[:：\s]*([\w-]{5,})/i);
    // 名字：最靠前的、像名字的短行（2-4 个汉字，且无技能/标点）
    let name = '';
    for (const l of lines) {
      if (/^[一-龥]{2,4}$/.test(l)) { name = l; break; }
    }
    const out = [];
    if (name) out.push(`- 姓名：${name}`);
    if (phone) out.push(`- 电话：${phone[0]}`);
    if (email) out.push(`- 邮箱：${email[0]}`);
    if (wechat) out.push(`- 微信：${wechat[1]}`);
    return out.join('\n');
  }

  // 解析 JD 正文 → 结构化要求（技能 / 职责 / 任职要求 / 学历 / 年限）
  // 纯字符串处理，浏览器与 Node 均可运行。
  function parseJd(jd) {
    jd = (jd || '').trim();
    const out = { skills: [], experienceYears: null, degree: '', responsibilities: [], requirements: [], keywords: [] };
    if (!jd) return out;
    const lower = jd.toLowerCase();
    const seen = new Set();
    // 1) 技能词典全量扫描（大小写不敏感 + 中文包含）
    for (const s of SKILL_DICT) {
      if (/[a-zA-Z]/.test(s)) { if (lower.includes(s.toLowerCase())) seen.add(s); }
      else if (jd.includes(s)) { seen.add(s); }
    }
    // 2) 上下文捕获：「熟悉/精通/掌握… X」后紧跟的英文技术词（避免把普通英文单词当技能）
    const ctxRe = /(?:熟悉|精通|掌握|了解|熟练|使用|具备|经验|优先|有|能)\s*[:：]?\s*([A-Za-z][A-Za-z0-9.+#]{1,})/g;
    let m;
    while ((m = ctxRe.exec(jd))) { const w = m[1]; if (w.length >= 2) seen.add(w); }
    out.skills = [...seen];
    // 3) 学历 & 工作年限
    const deg = jd.match(/博士|硕士|本科|大专|985|211/);
    out.degree = deg ? deg[0] : '';
    const yr = jd.match(/(\d+)\s*[-~到]?\s*\d*\s*年/);
    if (yr) out.experienceYears = parseInt(yr[1], 10);
    // 4) 拆分「岗位职责」与「任职要求」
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

  // 离线简历生成：真正基于「目标岗位真实 JD」重组简历（Markdown）
  //  cvText: 原始简历全文；job: 目标岗位（含 jd）；profile: 画像；matched: 匹配到的技能数组
  function generateTailoredCv(cvText, job, profile, matched) {
    profile = profile || {};
    matched = matched || [];
    const jTitle = job.title || '目标岗位';
    const jCompany = job.company || '';
    const jCity = job.city || '';
    const jdRaw = (job.jd || '').trim();
    const hasJd = jdRaw.length > 0;
    const jd = hasJd ? parseJd(jdRaw) : { skills: [], responsibilities: [], requirements: [], degree: '', experienceYears: null };

    // 岗位要求技能集合（JD 抽取 ∪ BOSS 标签，去重）
    const reqSkills = new Set();
    [...jd.skills, ...(Array.isArray(job.skills) ? job.skills : [])].forEach(s => { const k = String(s).trim(); if (k) reqSkills.add(k); });

    // 用户技能
    const userSkills = new Set([...(profile.skills || []), ...matched].map(s => String(s).trim()).filter(Boolean));
    const lowerToOrig = new Map();
    for (const s of userSkills) lowerToOrig.set(s.toLowerCase(), s);

    // JD 要求 ∩ 用户技能 = 强匹配（前置突出）
    const matchedJd = [...reqSkills].filter(s => lowerToOrig.has(s.toLowerCase())).map(s => lowerToOrig.get(s.toLowerCase()));
    // 用户具备但 JD 未明说 = 补充技能
    const extraUser = [...userSkills].filter(s => !reqSkills.has(s));
    // JD 要求但用户缺失 = 诚实标注为待补强（不编造）
    const gap = [...reqSkills].filter(s => !lowerToOrig.has(s.toLowerCase()));

    // 技能排序：强匹配 → 补充用户技能
    const skillList = [...matchedJd, ...extraUser];
    const skillMd = skillList.length ? skillList.join('、') : '（请完善简历技能）';

    // 项目/经历：按与 JD 的相关度排序（命中 JD 关键词/职责 + 匹配技能加权）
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

    // 个人简介：贴合 JD 强匹配
    const summary = hasJd
      ? `面向「${jTitle}」岗位，基于其 JD 要求，重点突出以下匹配项：${matchedJd.length ? matchedJd.slice(0, 6).join('、') : '（简历技能与 JD 交集较少，建议补充相关项目经历）'}。` +
        (gap.length ? ` JD 还提到 ${gap.slice(0, 4).join('、')} 等方向，可作为后续补强重点。` : '')
      : `面向「${jTitle}」岗位生成（该岗位暂无 JD 正文，仅基于岗位标题与技能标签；建议补全 JD 后重新生成以获得更高贴合度）。`;

    // JD 要求 ↔ 我的匹配 对照表
    let jdMapMd = '';
    if (hasJd && (matchedJd.length || gap.length)) {
      const rows = [...matchedJd, ...gap].slice(0, 10).map(s => {
        const got = lowerToOrig.has(s.toLowerCase());
        return `- ${got ? '✅' : '➕待补'} **${s}**${got ? '' : '（简历暂未体现，建议补充相关经历）'}`;
      }).join('\n');
      jdMapMd = '## JD 要求 ↔ 我的匹配\n' + rows + '\n';
    }

    const md = [
      `# ${profile.intent || jTitle} · 求职简历`,
      '',
      '> 本简历由 career-ops 根据「我的简历 + 目标岗位真实 JD」自动优化生成（离线版，未调用 LLM）。',
      '> ' + (hasJd ? '已解析该岗位 JD，按 JD 要求重组技能与项目，匹配项前置突出。' : '该岗位暂无 JD，仅按标题/技能生成，建议补全 JD。'),
      '',
      contact ? '## 基本信息\n' + contact : '## 基本信息\n- （请在原始简历中补充姓名/联系方式）',
      '',
      '## 个人简介',
      summary,
      '',
      '## 求职意向',
      `- 目标岗位：**${jTitle}**${jCompany ? ' @ ' + jCompany : ''}${jCity ? '（' + jCity + '）' : ''}`,
      `- 期望城市：${(profile.cities || []).join('、') || '不限'}`,
      jd.degree ? `- 岗位学历要求：${jd.degree}` : '',
      (jd.experienceYears != null) ? `- 岗位经验要求：${jd.experienceYears} 年以上` : '',
      '',
      '## 专业技能（按 JD 匹配度排序）',
      skillMd,
      '',
      '## 项目 / 工作经历（按 JD 相关度排序）',
      projectBlock || '（未从原始简历中识别到相关经历，请补充项目描述）',
      '',
      jdMapMd,
      '## 岗位 JD 原文（节选）',
      hasJd ? jdRaw.slice(0, 1000) : '（无）',
      '',
      '---',
      `_由 career-ops 离线生成 · ${new Date().toISOString().slice(0, 10)}_`,
    ].filter(B => B !== '').join('\n');
    return md;
  }

  return {
    SKILL_DICT, CITY_DICT, tokenizeSkills, extractProfile, scoreJobsAgainstCV,
    extractContact, parseJd, generateTailoredCv,
  };
});
