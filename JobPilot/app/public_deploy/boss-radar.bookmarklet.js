/*
 * 求职助手 · BOSS 采集（书签小工具版 / Bookmarklet）
 * 不依赖 Tampermonkey 等任何扩展：把本文件整段设为书签的网址即可。
 * 在 zhipin.com 任意页面点一下该书签，右下角出现采集面板。
 */
(function () {
  'use strict';

  const W = window;
  const VERSION = '2.7.6';

  // ---------------------------------------------------------------- 配置（非技术人员只需填「后端地址」）
  const CFG_KEY = '__bossRadar_cfg';
  const DB_KEY = '__bossRadar_jobs';
  const DEFAULT_CFG = {
    frontend: 'https://49acfd3edd554ba2ba065a15b85193cf.app.codebuddy.work/index.html',
    autoPush: true,
    autoEnrich: false,        // 自动富化 JD（原始模式下默认开，温和默认关；亦可单独开关）
    mode: 'gentle',           // 采集模式：'gentle'=温和模式（防封默认） | 'original'=原始模式（激进、快、无预算上限、易封）
    enrichLimit: 12,          // 自动富化最多岗位数（启用时）
    requestBudget: 40,        // 一轮采集（搜索+富化）最多打向 BOSS 的请求数，超过自动停（原始模式为 0=不限）
    pages: 2,                 // 每词默认搜索页数
    searchQueries: ['AI Agent', '大模型应用'],
    cityCode: '101270100',
    cityName: '成都',
    capture: true,
  };
  function loadCfg() {
    try { return Object.assign({}, DEFAULT_CFG, JSON.parse(localStorage.getItem(CFG_KEY) || '{}')); }
    catch (e) { return Object.assign({}, DEFAULT_CFG); }
  }
  function saveCfg(c) { try { localStorage.setItem(CFG_KEY, JSON.stringify(c)); } catch (e) {} }
  let CFG = loadCfg();
  // 旧版 gentleMode 布尔迁移为 mode 枚举（关过 gentleMode 的 → 原始模式）
  if (!CFG.mode) CFG.mode = (CFG.gentleMode === false) ? 'original' : 'gentle';
  // 模式预设：温和（防封限速）/ 原始（激进、快、无预算上限、自动富化全量）
  const MODE_PRESETS = {
    gentle:   { pages: 2, requestBudget: 40, enrichLimit: 12, autoEnrich: false,
                pageGap: [5000, 10000], wordGap: [4000, 8000], enrichGap: [4000, 8000] },
    original: { pages: 3, requestBudget: 0,  enrichLimit: 9999, autoEnrich: true,
                pageGap: [1500, 3500], wordGap: [1500, 3000], enrichGap: [1500, 3500] },
  };
  function applyModePreset(mode) {
    const p = MODE_PRESETS[mode] || MODE_PRESETS.gentle;
    CFG.mode = mode; CFG.pages = p.pages; CFG.requestBudget = p.requestBudget;
    CFG.enrichLimit = p.enrichLimit; CFG.autoEnrich = p.autoEnrich; saveCfg(CFG);
  }
  let wbWin = null;
  // 关键词解析：支持逗号 / 换行 / 顿号 / 分号多种分隔，去空去重
  function parseQueries(text) {
    if (!text) return [];
    const arr = String(text).split(/[\n,，、;；]+/).map((s) => s.trim()).filter(Boolean);
    return Array.from(new Set(arr));
  }
  function openWorkbench() { try { wbWin = window.open(CFG.frontend, 'bossRadarWB'); } catch (e) { wbWin = null; } }

  // ---------------------------------------------------------------- 日志
  const LOG_MAX = 200;
  const logs = [];
  function log(level, msg) {
    logs.push({ t: new Date().toISOString(), level, msg });
    if (logs.length > LOG_MAX) logs.shift();
    if (level === 'error') console.error('[bossRadar]', msg); else console.debug('[bossRadar]', msg);
    try { renderPanel(); } catch (_) {}
  }

  // ---------------------------------------------------------------- 存储（按 jobId 去重）
  function loadDB() { try { return JSON.parse(localStorage.getItem(DB_KEY) || '{}'); } catch (e) { return {}; } }
  function saveDB(db) { try { localStorage.setItem(DB_KEY, JSON.stringify(db)); } catch (e) {} }
  let DB = loadDB();
  // 最近一次「抓取本页JD」的结果（用于在面板中直接显示文本）
  let lastPageJd = null;

  function upsertJobs(records) {
    let added = 0, updated = 0;
    for (const r of records) {
      if (!r || !r.jobId) continue;
      if (DB[r.jobId]) {
        const prev = DB[r.jobId];
        // JD 首次补全或内容更新时，强制重置 pushed=false，让工作台重新收到「带 JD 的版本」
        const jdGot = !!(r.jd && r.jd.length >= 5);
        const firstJd = !prev.jd && jdGot;
        const jdChanged = !!prev.jd && jdGot && r.jd !== prev.jd;
        DB[r.jobId] = Object.assign({}, prev, r, {
          capturedAt: prev.capturedAt, lastSeen: r.capturedAt,
          jd: r.jd || prev.jd,
          pushed: (firstJd || jdChanged) ? false : (prev.pushed || false),
        });
        updated++;
      } else {
        r.lastSeen = r.capturedAt; r.pushed = false; DB[r.jobId] = r; added++;
      }
    }
    if (added || updated) saveDB(DB);
    return { added, updated };
  }

  // ---------------------------------------------------------------- 薪资解析
  function parseSalary(desc) {
    if (!desc || typeof desc !== 'string') return { min: null, max: null, months: null, raw: desc || '' };
    const out = { min: null, max: null, months: null, raw: desc };
    const m = desc.match(/(\d+(?:\.\d+)?)\s*[-~]\s*(\d+(?:\.\d+)?)\s*(K|k|千|万|W|w)?/);
    if (m) {
      let lo = parseFloat(m[1]), hi = parseFloat(m[2]);
      const unit = (m[3] || 'K').toLowerCase();
      const mult = (unit === '万' || unit === 'w') ? 10000 : 1000;
      out.min = Math.round(lo * mult); out.max = Math.round(hi * mult);
    }
    const mm = desc.match(/(\d+)\s*薪/);
    if (mm) out.months = parseInt(mm[1], 10);
    return out;
  }

  // ---------------------------------------------------------------- 从任意 BOSS 接口 JSON 递归提取岗位
  function looksLikeJob(o) { return o && typeof o === 'object' && (o.encryptJobId || o.jobId) && (o.jobName || o.brandName); }
  function normalizeJob(o) {
    const sal = parseSalary(o.salaryDesc || o.salary || '');
    return {
      jobId: o.encryptJobId || o.jobId || null,
      title: o.jobName || '',
      salaryDesc: o.salaryDesc || o.salary || '',
      salaryMin: sal.min, salaryMax: sal.max, salaryMonths: sal.months,
      experience: o.jobExperience || o.experienceName || '',
      degree: o.jobDegree || o.degreeName || '',
      skills: o.skills || o.jobLabels || [],
      labels: o.jobLabels || o.welfareList || [],
      welfare: o.welfareList || [],
      city: o.cityName || o.city || '',
      district: o.areaDistrict || o.districtName || '',
      businessArea: o.businessDistrict || o.businessName || '',
      company: o.brandName || o.companyName || '',
      companyScale: o.brandScaleName || o.scaleName || '',
      companyIndustry: o.brandIndustry || o.industryName || '',
      companyStage: o.brandStageName || o.stageName || '',
      bossName: o.bossName || '',
      bossTitle: o.bossTitle || o.bossPosition || '',
      bossOnline: !!(o.bossOnline || o.activeTimeDesc === '在线'),
      activeDesc: o.activeTimeDesc || o.bossActiveTimeDesc || '',
      jd: o.postDescription || o.jobDesc || o.description || o.jobDescription || o.postDesc || findField(o, /postDescription|jobDesc|jobDescription|description/i) || '',
      lid: o.lid || findFieldAny(o, /lid/i) || '',
      securityId: o.securityId || findFieldAny(o, /securityId|security_id/i) || '',
      url: o.encryptJobId ? 'https://www.zhipin.com/job_detail/' + o.encryptJobId + '.html' : (o.url || ''),
      source: 'boss',
      capturedAt: new Date().toISOString(),
    };
  }
  function extractJobs(root) {
    const found = []; const seen = new Set();
    (function walk(node, depth) {
      if (!node || depth > 8) return;
      if (Array.isArray(node)) { for (const x of node) walk(x, depth + 1); return; }
      if (typeof node === 'object') {
        if (looksLikeJob(node)) {
          const id = node.encryptJobId || node.jobId;
          if (!seen.has(id)) { seen.add(id); found.push(normalizeJob(node)); }
        }
        for (const k in node) if (Object.prototype.hasOwnProperty.call(node, k)) walk(node[k], depth + 1);
      }
    })(root, 0);
    return found;
  }

  // ---------------------------------------------------------------- 是否目标接口
  function isJobApi(url) {
    if (!url) return false;
    return /zpgeek\/(search\/joblist|recommend\/job\/list|pc\/recommend\/job\/list|job\/card|job\/detail|jobs)/i.test(url)
        || /\/wapi\/.*job.*list/i.test(url) || /joblist\.json/i.test(url);
  }

  function handleApiPayload(url, text) {
    if (!CFG.capture) return;
    let data;
    try { data = JSON.parse(text); } catch (e) { return; }
    const jobs = extractJobs(data);
    if (!jobs.length) return;
    const { added, updated } = upsertJobs(jobs);
    stats.totalCaptured += jobs.length;
    stats.lastCaptureAt = new Date().toISOString();
    log('info', '采集 ' + jobs.length + ' 岗(新增' + added + '/更新' + updated + ')');
    if (CFG.autoPush && (added || updated)) schedulePush();
  }

  // ---------------------------------------------------------------- 网络钩子（fetch + XHR）
  const stats = { totalCaptured: 0, lastCaptureAt: null, fetchHooked: false, xhrHooked: false, errors: 0, pushOk: 0, pushFail: 0 };
  const pushTimers = { timer: null };

  function hookFetch() {
    if (!W.fetch || W.fetch.__bossHooked) return;
    const orig = W.fetch;
    const wrapped = function () {
      const url = (typeof arguments[0] === 'string') ? arguments[0] : (arguments[0] && arguments[0].url);
      return orig.apply(this, arguments).then((resp) => {
        try {
          if (isJobApi(url)) {
            resp.clone().text().then((t) => { try { handleApiPayload(url, t); } catch (e) { stats.errors++; } });
          }
        } catch (e) { stats.errors++; }
        return resp;
      });
    };
    wrapped.__bossHooked = true; W.fetch = wrapped; stats.fetchHooked = true;
  }
  function hookXHR() {
    const XHR = W.XMLHttpRequest;
    if (!XHR || XHR.prototype.__bossHooked) return;
    const origOpen = XHR.prototype.open;
    const origSend = XHR.prototype.send;
    XHR.prototype.open = function () { this.__bossUrl = arguments[1]; return origOpen.apply(this, arguments); };
    XHR.prototype.send = function () {
      const self = this;
      if (isJobApi(self.__bossUrl)) {
        this.addEventListener('load', function () {
          try {
            const t = self.responseType === '' || self.responseType === 'text' ? self.responseText
                     : (self.responseType === 'json' ? JSON.stringify(self.response) : null);
            if (t) handleApiPayload(self.__bossUrl, t);
          } catch (e) { stats.errors++; }
        });
      }
      return origSend.apply(this, arguments);
    };
    XHR.prototype.__bossHooked = true; stats.xhrHooked = true;
  }

  // ---------------------------------------------------------------- 扫描已渲染的岗位卡片（书签点击时页面已加载，先抓可见的）
  function scanDomJobs() {
    if (!CFG.capture) return 0;
    let n = 0;
    const cards = document.querySelectorAll('.job-card-wrapper, li[class*="job-card"], [class*="job-card-wrapper"]');
    const list = cards.length ? cards : document.querySelectorAll('a[href*="/job_detail/"]');
    list.forEach((el) => {
      const card = el.classList && (el.classList.contains('job-card-wrapper') || /job-card/.test(el.className)) ? el
        : (el.closest('.job-card-wrapper') || el.closest('[class*="job-card"]') || el.parentElement.parentElement);
      const link = card ? (card.querySelector('a[href*="/job_detail/"]') || (card.tagName === 'A' ? card : null)) : (el.tagName === 'A' ? el : null);
      if (!link) return;
      const href = link.getAttribute('href') || '';
      const m = href.match(/\/job_detail\/([A-Za-z0-9]+)\.html/);
      if (!m) return;
      const encryptId = m[1];
      const titleEl = card ? (card.querySelector('.job-name') || card.querySelector('[class*="job-name"]')) : null;
      const salaryEl = card ? (card.querySelector('.job-salary') || card.querySelector('[class*="salary"]')) : null;
      const companyEl = card ? (card.querySelector('.company-name') || card.querySelector('[class*="company"]')) : null;
      const areaEl = card ? (card.querySelector('.job-area') || card.querySelector('[class*="area"]')) : null;
      const title = (titleEl ? titleEl.textContent : link.textContent).replace(/\s+/g, ' ').trim();
      const salaryDesc = salaryEl ? salaryEl.textContent.trim() : '';
      const sal = parseSalary(salaryDesc);
      const company = companyEl ? companyEl.textContent.replace(/\s+/g, ' ').trim() : '';
      const area = areaEl ? areaEl.textContent.trim() : '';
      const city = (area.split('·')[0] || '').trim();
      const district = (area.split('·')[1] || '').trim();
      const tagEls = card ? card.querySelectorAll('.tag-item, [class*="job-labels"] span, .job-labels') : [];
      const skills = [];
      tagEls.forEach((t) => { const txt = t.textContent.trim(); if (txt && txt.length < 30) skills.push(txt); });
      const rec = {
        jobId: encryptId, title: title, salaryDesc: salaryDesc,
        salaryMin: sal.min, salaryMax: sal.max, salaryMonths: sal.months,
        city: city, district: district, company: company,
        skills: skills, labels: skills, url: 'https://www.zhipin.com/job_detail/' + encryptId + '.html',
        source: 'boss', capturedAt: new Date().toISOString(), scanned: true,
      };
      const { added } = upsertJobs([rec]);
      if (added) n++;
    });
    if (n) { stats.totalCaptured += n; stats.lastCaptureAt = new Date().toISOString(); log('info', '扫描页面卡片 +' + n + ' 岗'); if (CFG.autoPush) schedulePush(); }
    return n;
  }

  // ---------------------------------------------------------------- 推回工作台（postMessage，绕开 BOSS 的 CSP 限制）
  function schedulePush() {
    if (pushTimers.timer) return;
    pushTimers.timer = setTimeout(() => { pushTimers.timer = null; pushToFrontend(); }, 3000);
  }
  // 重新解析工作台窗口（仅在同一用户手势或手动推回时调用，避免被弹窗拦截）
  function resolveWB() {
    try { wbWin = window.open(CFG.frontend, 'bossRadarWB'); } catch (e) { wbWin = null; }
    return !!(wbWin && !wbWin.closed);
  }
  function pushToFrontend() {
    const pending = Object.values(DB).filter((j) => !j.pushed);
    if (!pending.length) { log('info', '没有待推回的岗位'); renderPanel(); return; }
    if (!wbWin || wbWin.closed) {
      if (!resolveWB()) {
        log('warn', '未连接到工作台：请保持工作台标签页打开，再点「手动推回」；或点「复制全部」手动粘贴导入');
        renderPanel(); return;
      }
    }
    try {
      wbWin.postMessage({ __bossRadar: true, type: 'jobs', jobs: pending, from: (typeof location !== 'undefined' && location && location.origin) || '' }, '*');
      log('info', '已发送 ' + pending.length + ' 岗到工作台，等待确认…');
      // 4 秒内未收到工作台回执 → 判为失败，保留待推回以便手动重试/复制
      setTimeout(() => {
        const still = Object.values(DB).filter((j) => !j.pushed).length;
        if (still) { stats.pushFail += still; log('error', '推回未确认（工作台可能未打开或未加载完成），请用「复制全部」或稍后点「手动推回」'); }
        renderPanel();
      }, 4000);
    } catch (e) {
      stats.pushFail += pending.length;
      log('error', '推回失败: ' + e.message + '（可点「复制全部」手动导入）');
    }
    renderPanel();
  }
  // 接收工作台回执：确认收到后才标记 pushed
  W.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.__bossRadar !== true) return;
    if (d.type === 'clearLocal') {
      const n = Object.keys(DB).length;
      DB = {}; saveDB(DB);
      stats.pushOk = 0; stats.pushFail = 0; stats.errors = 0;
      log('info', '已收到工作台指令，清空本书签采集库（' + n + ' 岗）→ 现在点「开始采集」抓到的都是全新数据');
      renderPanel();
      return;
    }
    if (d.type !== 'ack') return;
    let cnt = 0;
    Object.values(DB).forEach((j) => { if (!j.pushed) { j.pushed = true; cnt++; } });
    if (cnt) { saveDB(DB); stats.pushOk += cnt; log('info', '工作台已确认收到 ' + cnt + ' 岗 ✓'); }
    renderPanel();
  });

  // ---------------------------------------------------------------- 导出（离线兜底）
  function download(name, text, mime) {
    const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    (document.body || document.documentElement).appendChild(a); a.click(); a.remove();
  }
  function exportJSON() { const data = Object.values(DB); download('boss_jobs_' + Date.now() + '.json', JSON.stringify(data, null, 2), 'application/json'); log('info', '已导出 ' + data.length + ' 岗到 JSON（里面有链接，可直接拖进求职助手）'); }
  function copyAll() {
    const data = Object.values(DB);
    const text = JSON.stringify(data, null, 2);
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(() => log('info', '已复制 ' + data.length + ' 岗 JSON 到剪贴板')).catch(() => log('error', '复制失败，请用「下载JSON」'));
    } else { log('error', '当前页面不支持自动复制，请用「下载JSON」'); }
    renderPanel();
  }

  // ---------------------------------------------------------------- 采集器（同域 fetch，可靠）
  const SEARCH_API = (query, city, page) =>
    'https://www.zhipin.com/wapi/zpgeek/search/joblist.json?scene=1&query=' + encodeURIComponent(query) +
    '&city=' + encodeURIComponent(city) + '&page=' + page + '&pageSize=30';
  const DETAIL_API = (sid, lid) =>
    'https://www.zhipin.com/wapi/zpgeek/job/detail.json?securityId=' + encodeURIComponent(sid) +
    (lid ? '&lid=' + encodeURIComponent(lid) : '');
  const CITY_CODES = {
    '北京': '101010100', '上海': '101020100', '广州': '101280100', '深圳': '101280600',
    '杭州': '101210100', '武汉': '101200100', '南京': '101190100', '苏州': '101190400',
    '成都': '101270100', '天津': '101030100', '西安': '101110100', '重庆': '101040100',
    '合肥': '101220100', '厦门': '101230200', '全国': '100010000',
  };
  function findField(obj, re) {
    let v = '';
    (function w(n, dep) {
      if (v || !n || dep > 9) return;
      if (Array.isArray(n)) { n.forEach((x) => w(x, dep + 1)); return; }
      if (typeof n === 'object') {
        for (const k in n) {
          if (re.test(k) && typeof n[k] === 'string' && n[k].length > 20) { v = n[k]; return; }
          w(n[k], dep + 1);
        }
      }
    })(obj, 0);
    return v;
  }
  // 同 findField，但不限制取值长度（用于 securityId / lid 等短字段）
  function findFieldAny(obj, re) {
    let v;
    (function w(n, dep) {
      if (v !== undefined || !n || dep > 9) return;
      if (Array.isArray(n)) { n.forEach((x) => w(x, dep + 1)); return; }
      if (typeof n === 'object' && n !== null) {
        for (const k in n) {
          if (re.test(k) && (typeof n[k] === 'string' || typeof n[k] === 'number')) { v = n[k]; return; }
          w(n[k], dep + 1);
        }
      }
    })(obj, 0);
    return v;
  }
  // ---------------------------------------------------------------- JD 正文抽取（纯字符串，浏览器/Node 通用，不依赖 DOMParser）
  // 思路：直接 fetch 详情页 HTML（zhipin.com/job_detail/{encryptJobId}.html，同源带登录态），
  // 再用固定的 JD 容器 class 抠正文。绕开 JSON 详情接口的 Warlock 风控，且不需要 F12 / 不碰剪贴板。
  function stripHtml(s) {
    if (!s) return '';
    return String(s)
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
      .replace(/<(p|div|li|tr|h[1-6])[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
      .replace(/&[a-z]+;/gi, ' ')
      .replace(/[ \t]*\n[ \t]*/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  // 从 HTML 中按 class 截取某个标签的完整内部 HTML（处理嵌套 div，手动配平标签）
  function sliceInner(html, tag, cls) {
    const re = new RegExp('<' + tag + '\\b[^>]*\\bclass="[^"]*' + cls + '[^"]*"[^>]*>', 'i');
    const m = html.match(re);
    if (!m) return '';
    const start = m.index + m[0].length;
    let i = start, depth = 1;
    const tl = tag.toLowerCase();
    while (i < html.length && depth > 0) {
      const lt = html.indexOf('<', i);
      if (lt === -1) break;
      const gt = html.indexOf('>', lt);
      if (gt === -1) break;
      const token = html.slice(lt, gt + 1);
      if (token.toLowerCase().startsWith('</' + tl + '>')) depth--;
      else if (token.toLowerCase().startsWith('<' + tl) && !token.toLowerCase().startsWith('</') && !token.endsWith('/>')) depth++;
      i = gt + 1;
      if (depth === 0) return html.slice(start, lt);
    }
    return '';
  }
  // BOSS 详情页 DOM 平均每季度改版（CSDN 实测 .job-sec-text 曾被改为 .detail-text-content、
  // 父容器从 div.job-sec 变 section.detail-section）。所以放弃单一选择器，用多路径容错。
  const JD_HEADERS = /职位描述|岗位职责|工作内容|任职要求|任职资格|岗位要求|职位职责|工作要求|岗位职责描述|\bJD\b/i;

  function textOf(el) {
    if (!el) return '';
    // 浏览器用 innerText（自带块级换行、保留单空格）；jsdom 无 innerText 时退回 textContent
    const t = (typeof el.innerText === 'string' && el.innerText.length) ? el.innerText : (el.textContent || '');
    // 仅压缩多余空白与 3+ 连续换行，保留段落结构（不把单空格变成换行）
    return t.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  }
  function escHtml(s) { return (s == null ? '' : String(s)).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  // 在某个 document 上解析 JD：先按 class，再按「含 JD 关键词的标题 → 其后内容」
  // minLen：判定为有效 JD 的最小长度（自动补全用较严的 20，手动抓取用较松的 5）
  function resolveJdFromDocument(doc, minLen) {
    minLen = minLen || 20;
    if (!doc || !doc.querySelector) return '';
    // 1) class 路径（覆盖多个历史版本）
    const clsSels = ['.job-sec-text', '.detail-text-content', '.job-detail-section', '.job-detail', '.job-sec .text', '.text'];
    for (const sel of clsSels) {
      const el = doc.querySelector(sel);
      if (el) { const t = textOf(el); if (t.length > minLen) return t; }
    }
    // 2) 标题关键词路径：找到「岗位职责/任职要求…」这类标题，取其后的内容
    const heads = doc.querySelectorAll('h1,h2,h3,h4,.title,dt,th');
    let best = '';
    for (const h of heads) {
      const ht = textOf(h).trim();
      if (!JD_HEADERS.test(ht) || ht.length > 30) continue;
      const sib = h.nextElementSibling;
      if (sib) { const t = textOf(sib); if (t.length > best.length) best = t; }
      const container = h.parentElement;
      if (container) { const t = textOf(container); if (t.length > best.length) best = t; }
    }
    return best.length > minLen ? best : '';
  }

  // 在 HTML 字符串里做「职位描述」后的全文扫描（与 captureCurrentPageJd 同逻辑，供自动补全兜底）
  function scanJdFromHtmlString(html) {
    const mm = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr)>/gi, '\n').replace(/<[^>]+>/g, '').match(/(?:职位描述|岗位职责|任职要求|工作内容)[：: ]*([\s\S]{30,4000})/);
    if (!mm) return '';
    return mm[1].replace(/公司介绍[\s\S]*/, '').replace(/工作时间[\s\S]*/, '').replace(/\s+/g, ' ').trim();
  }

  // 从详情页 HTML 字符串解析 JD（自动补全走这条路，先 DOMParser 再回退字符串算法）
  function extractJdFromHtml(html) {
    if (!html) return '';
    // 风控页（无 JD 正文）：直接返回空，由上层标记 jdFailed 并提示用「抓取本页JD」
    if (/访问异常|当前访问存在异常|请完成安全验证|security.?verif/i.test(html)) return '';
    let doc = null;
    try { if (typeof DOMParser !== 'undefined') doc = new DOMParser().parseFromString(html, 'text/html'); } catch (e) { doc = null; }
    if (doc) {
      const t = resolveJdFromDocument(doc);
      if (t) return t;
    }
    // 兜底 1：标题关键词全文扫描
    const scanned = scanJdFromHtmlString(html);
    if (scanned) return scanned;
    // 兜底 2：沿用原字符串算法（配平标签 + 去标签）
    const cands = [
      ['job-sec-text', ['div', 'section']],
      ['detail-text-content', ['div', 'section']],
      ['job-detail-section', ['section', 'div']],
      ['job-detail', ['div', 'section']],
      ['text', ['div', 'section']],
    ];
    for (const [cls, tags] of cands) {
      for (const tag of tags) {
        const inner = sliceInner(html, tag, cls);
        if (inner) { const t = stripHtml(inner); if (t.length > 20) return t; }
      }
    }
    return '';
  }

  // 当用户手动打开某个 BOSS 详情页时点「抓取本页JD」：直接读当前页已渲染 DOM，零网络请求
  function captureCurrentPageJd() {
    const doc = (typeof document !== 'undefined') ? document : null;
    if (!doc) { log('warn', '当前环境无 DOM，无法抓取本页 JD'); renderPanel(); return; }
    const href = (typeof location !== 'undefined' && location.href) || '';
    const onDetail = /job_detail|geek\/job|web\/geek\/job|zhipin\.com\/job/i.test(href);

    // 路径 1：class 选择器（覆盖历史多个版本，手动抓取放宽到 5 字）
    let txt = resolveJdFromDocument(doc, 5);
    let method = txt ? 'class/标题解析' : '';
    // 路径 2：正文全文扫描（找「职位描述」关键词之后的大段内容；兼容 innerText 与 textContent）
    if (!txt) {
      const body = doc.body ? (doc.body.innerText || doc.body.textContent || '') : '';
      const lines = body.split(/\n+/).map((s) => s.trim()).filter(Boolean);
      const idx = lines.findIndex((l) => JD_HEADERS.test(l) && l.length < 24);
      if (idx !== -1) {
        const chunk = [];
        for (let i = idx + 1; i < lines.length && chunk.join('').length < 4000; i++) {
          const l = lines[i];
          if (/公司介绍|工作时间|福利待遇|联系我们|举报|^\d+[-－]\d+$|工商/i.test(l)) break;
          chunk.push(l);
        }
        const c = chunk.join('\n').trim();
        if (c.length > 5) { txt = c; method = '全文扫描'; }
      }
      // 没有独立标题行（如 textContent 未换行）时，用子串截取
      if (!txt) {
        const mm = body.match(/(?:职位描述|岗位职责|任职要求|工作内容)[：: ]*([\s\S]{30,4000})/);
        if (mm) {
          const c = mm[1].replace(/公司介绍[\s\S]*/, '').replace(/工作时间[\s\S]*/, '').trim();
          if (c.length > 5) { txt = c; method = '全文扫描'; }
        }
      }
    }
    // 路径 3：整页 innerText 兜底
    if (!txt) {
      const full = doc.body ? (doc.body.innerText || '').trim() : '';
      if (full.length > 20) { txt = full; method = '整页全文(未定位到 JD 区块)'; }
    }

    if (txt.length < 5) {
      log('warn', '本页未识别到 JD 文本（可能页面还在加载，或当前不是岗位详情页）。' + (onDetail ? '请稍候几秒再点一次。' : '请确认在岗位详情页（网址含 /job_detail/）打开本书签。'));
      lastPageJd = { ok: false, txt: '', method: '', jobId: null };
      renderPanel(); return;
    }

    // 定位岗位 id：优先 URL 中的 encryptJobId；否则用标题做键，便于与列表岗位合并
    let jobId = null;
    const m = href.match(/\/job_detail\/([A-Za-z0-9]+)\.html/)
      || href.match(/jobId=([A-Za-z0-9]+)/i)
      || href.match(/\/job\/([A-Za-z0-9]+)/i);
    if (m) jobId = m[1];
    else {
      const titleEl = doc.querySelector('h1.name, .job-banner h1, .job-name, h1');
      const t = titleEl ? textOf(titleEl) : '';
      jobId = 'dom-' + (t || 'page') + '-' + txt.length;
    }
    const titleEl = doc.querySelector('h1.name, .job-banner h1, .job-name, h1');
    const title = titleEl ? textOf(titleEl) : '';

    const r = upsertJobs([{
      jobId: jobId, title: title || undefined, jd: txt,
      jdCapturedAt: new Date().toISOString(), pushed: false, source: 'boss-dom',
      capturedAt: new Date().toISOString(),
    }]);
    lastPageJd = { ok: true, txt: txt, method: method, len: txt.length, jobId: jobId };
    let pushTip = '下方「本页JD」可直接复制。';
    if (CFG.autoPush) pushTip = '即将自动推回工作台（含本次 JD）。';
    else pushTip = '请点「手动推回」把它送到工作台。';
    log('info', '✅ 已抓取本页 JD（' + txt.length + ' 字，方式:' + method + '）' + (r.added ? '，新岗位已入库' : '，已更新到已有岗位') + '。' + pushTip);
    if (CFG.autoPush) schedulePush();
    renderPanel();
  }

  const collector = {
    running: false, progress: { phase: 'idle', fetched: 0 }, requests: 0, banned: false,
    rand: (min, max) => Math.floor(min + Math.random() * (max - min)),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    // 请求预算：只统计打向 BOSS 的请求（搜索 fetch + 富化 iframe），推回工作台不算
    canRequest() {
      const b = (CFG && CFG.requestBudget) || 0;
      if (b && this.requests >= b) {
        log('error', '⚠️ 已达本轮请求预算(' + b + ')，自动停止以避免触发 IP 风控。请停止操作，等待解封或提高预算后再跑');
        this.running = false; return false;
      }
      return true;
    },
    async searchCollect(maxPagesPerQuery) {
      if (this.running) { log('info', '采集中,忽略重复触发'); return; }
      maxPagesPerQuery = maxPagesPerQuery || (CFG.pages || 2);
      this.running = true; this.requests = 0; this.banned = false;
      const before = Object.keys(DB).length;
      this.progress = { phase: 'searching', fetched: 0 };
      const qs = CFG.searchQueries || [];
      log('info', '开始采集:' + qs.length + ' 词 × ' + CFG.cityName + '(每词最多 ' + maxPagesPerQuery + ' 页)' + (CFG.mode === 'gentle' ? ' · 温和模式' : ' · 原始模式'));
      outer:
      for (const q of qs) {
        for (let p = 1; p <= maxPagesPerQuery; p++) {
          if (!this.running) { log('info', '采集中止'); break outer; }
          if (!this.canRequest()) break outer;       // 预算耗尽 → 自动停
          this.requests++;
          try {
            const r = await W.fetch(SEARCH_API(q, CFG.cityCode, p), { credentials: 'include' });
            const d = await r.json().catch(() => null);
            if (!d || d.code !== 0) {
              log('error', '「' + q + '」第' + p + '页 搜索接口被拦截(code=' + (d && d.code) + ')。⚠️ 这通常是 IP 风控前兆，已停止本轮采集以防被封。请停止操作、等待解封后再试');
              this.banned = true; this.running = false; break outer;
            }
            const jobs = extractJobs(d);
            upsertJobs(jobs);
            this.progress.fetched++; renderPanel();
            log('info', '「' + q + '」第' + p + '页:' + jobs.length + ' 岗（本轮请求 ' + this.requests + '/' + (CFG.requestBudget || '∞') + '）');
            // 诊断：首词首页打印搜索接口是否直接返回 JD 字段，帮用户判断能否「爬岗位即带 JD」(省去二次请求)
            if (p === 1 && q === qs[0]) {
              const s0 = jobs[0] || {};
              const hasJd = !!(s0.postDescription || s0.jobDesc || s0.description || findField(s0, /postDescription|jobDesc|jobDescription|description/i));
              log('info', '【诊断】搜索接口 joblist 含 JD 字段: ' + (hasJd ? '是 → 直接合并(零额外请求)' : '否 → 需二次抓详情页(平台限制)'));
            }
            const hasMore = d.zpData ? d.zpData.hasMore : undefined;
            if (jobs.length === 0 || hasMore === false) break;
            if (CFG.autoPush) schedulePush();
            // 页间间隔按模式预设（温和更长，降低被风控概率）
            await this.sleep(this.rand(...MODE_PRESETS[CFG.mode].pageGap));
          } catch (e) { stats.errors++; log('error', '「' + q + '」第' + p + '页异常 ' + e); break; }
        }
        // 词间间隔按模式预设（温和更长）
        await this.sleep(this.rand(...MODE_PRESETS[CFG.mode].wordGap));
      }
      const newCnt = Object.keys(DB).length - before;
      this.progress.phase = 'idle'; this.running = false;
      log('info', '采集完成:新增 ' + newCnt + ' 岗,库存 ' + Object.keys(DB).length + '（本轮共 ' + this.requests + ' 次请求）');
      // 自动补全 JD：列表接口通常不含完整 JD，需逐岗打开详情页补齐；但逐岗 iframe 富化最易触发
      // IP 风控，故默认关闭(autoEnrich=false)。启用且本轮未触发风控/未超预算时才自动富化，且限量。
      const needJd = Object.values(DB).filter((j) => !j.jd).length;
      if (needJd && CFG.autoEnrich !== false && !this.banned) {
        const lim = Math.min(needJd, CFG.enrichLimit || 12);
        log('info', '开始自动补全 JD（限量 ' + lim + ' 岗）…');
        await this.enrichDetails(lim);
      } else if (needJd && CFG.autoEnrich === false) {
        log('info', '自动JD默认关闭（防 IP 风控）。缺 JD 的岗可用「抓取本页JD」按需补，或在面板开启「自动JD」后点「补全JD」');
      }
      if (CFG.autoPush) pushToFrontend();
      renderPanel();
    },
    async enrichDetails(max, opts) {
      opts = opts || {};
      const full = !!opts.full;   // full=true：一键连续补全部缺 JD 岗位（手动点「补全JD」），不受 12 条上限约束
      // 关键修复：不要求 securityId，只认 encryptJobId（jobId）即可；每个岗位都有 jobId，
      // 所以「扫描本页」进来的岗位也能补全 JD。已失败的（jdFailed）跳过以免重复触发风控。
      const cand = Object.values(DB).filter((j) => !j.jd && !j.jdFailed && j.jobId);
      const need = full ? cand : cand.slice(0, max || (CFG.enrichLimit || 12));
      if (!need.length) {
        if (Object.values(DB).some((j) => !j.jd)) log('warn', '剩余缺 JD 的岗位均已被风控拦截，请点「抓取本页JD」手动补，或在登录态下重抓');
        else log('info', '所有岗位 JD 已齐全，无需富化');
        return;
      }
      if (this.running) { log('info', '采集进行中,稍后再富化'); return; }
      this.running = true; this.progress.phase = 'enriching';
      if (full) this.requests = 0;   // 手动一键补全：用独立预算连续慢补，靠「风控即停」护栏，不被 requestBudget 卡死
      const gap = MODE_PRESETS[CFG.mode].enrichGap;
      const etaMin = Math.ceil((need.length * (gap[0] + gap[1]) / 2) / 60000);
      log('info', 'JD 富化 ' + need.length + ' 条（同源隐藏 iframe 读渲染页 DOM，慢补不受 fetch 风控拦截）｜预计约 ' + etaMin + ' 分钟，可随时点「停止」中断');
      let done = 0, failed = 0;
      // 抓单岗 JD：用「同源隐藏 iframe」加载详情页，等渲染完读 contentDocument（带登录态的真实导航，
      // 与手动「获取当前页面JD」共用 resolveJdFromDocument 解析逻辑）。fetch 详情 HTML 会被 Warlock
      // 风控拦成「请稍候」，所以这里坚决不用 fetch。风控页检测 + 1 次重试 + 25s 超时兜底。
      const fetchJd = (j) => new Promise((resolve) => {
        const url = 'https://www.zhipin.com/job_detail/' + j.jobId + '.html';
        const ifr = document.createElement('iframe');
        ifr.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:0;height:0;border:0;visibility:hidden;';
        let settled = false, tries = 0, timer = null;
        const cleanup = () => { try { if (ifr.parentNode) ifr.parentNode.removeChild(ifr); } catch (e) {} };
        const doneJd = (jd) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); cleanup(); resolve(jd || ''); };
        const read = () => {
          tries++;
          let jd = '';
          try {
            const doc = ifr.contentDocument || (ifr.contentWindow && ifr.contentWindow.document);
            if (doc && doc.body) {
              const html = doc.documentElement ? doc.documentElement.outerHTML : '';
              if (/访问异常|当前访问存在异常|请完成安全验证|请稍候|security.?verif|robot/i.test(html)) {
                if (tries < 2) { setTimeout(read, 1500); return; } // 风控页，稍后重试一次
                doneJd(''); return;
              }
              jd = resolveJdFromDocument(doc, 20);
            }
          } catch (e) {}
          if (jd && jd.length > 20) { doneJd(jd); return; }
          if (tries < 2) { setTimeout(read, 1500); return; } // 首屏可能未渲染完，重试一次
          doneJd('');
        };
        ifr.onload = () => setTimeout(read, 800); // 等首屏渲染
        ifr.onerror = () => doneJd('');
        ifr.src = url;
        document.body.appendChild(ifr);
        timer = setTimeout(() => doneJd(''), 25000); // 超时兜底
      });
      let consecFail = 0;
      for (let i = 0; i < need.length; i++) {
        const j = need[i];
        if (!this.running) break;
        if (!full && !this.canRequest()) break;     // 自动富化仍受预算约束；手动一键补全靠「风控即停」护栏
        this.requests++;
        const jd = await fetchJd(j);
        if (jd && jd.length > 20) { DB[j.jobId].jd = jd; DB[j.jobId].pushed = false; saveDB(DB); done++; consecFail = 0; }
        else {
          DB[j.jobId].jdFailed = true; saveDB(DB); failed++; consecFail++;
          if (consecFail >= 5) { log('error', '⚠️ 连续 5 条被风控验证页拦截，已自动停止以防封号。请稍后再点「补全JD」续补（已成功的不会重抓），或改用「抓取本页JD」'); this.running = false; break; }
        }
        if ((i + 1) % 10 === 0) log('info', '富化进度 ' + (i + 1) + '/' + need.length + '（成功 ' + done + '，失败 ' + failed + '）');
        await this.sleep(this.rand(...gap)); renderPanel();
      }
      this.progress.phase = 'idle'; this.running = false;
      log('info', 'JD 富化完成:' + done + '/' + need.length + (failed ? '（' + failed + ' 条触发风控验证页，可点「抓取本页JD」补救）' : ''));
      // 关键修复：补全 JD 的岗位要重新标为「待推回」，否则工作台永远只收到无 JD 的版本
      if (done > 0 && CFG.autoPush) pushToFrontend();
      renderPanel();
    },
    stop() { this.running = false; log('info', '采集已停'); renderPanel(); },
  };

  // ---------------------------------------------------------------- 悬浮 UI
  let panelEl = null;
  function injectStyle(css) {
    let s = document.getElementById('br-style');
    if (!s) { s = document.createElement('style'); s.id = 'br-style'; (document.head || document.documentElement).appendChild(s); }
    s.textContent = css;
  }
  function ensurePanel() {
    if (panelEl) return;
    injectStyle(`
      #bossradar-panel{position:fixed;right:18px;bottom:18px;z-index:999999;width:380px;
        background:#16181d;color:#e6e6e6;font:14px/1.6 -apple-system,Segoe UI,sans-serif;
        border:1px solid #3b82f6;border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.5);overflow:hidden}
      #bossradar-panel header{background:#1f2430;padding:10px 14px;cursor:move;display:flex;
        justify-content:space-between;align-items:center;font-size:14px;border-bottom:1px solid #2c3240}
      #bossradar-panel header b{color:#3b82f6}
      #bossradar-body{padding:12px 14px;max-height:64vh;overflow:auto}
      #bossradar-body label{display:block;font-size:12px;color:#9aa3b2;margin:8px 0 3px}
      #bossradar-body input,#bossradar-body select{width:100%;box-sizing:border-box;background:#0f1115;
        color:#e6e6e6;border:1px solid #2c3240;border-radius:7px;padding:7px 9px;font-size:13px}
      #bossradar-body .row{display:flex;justify-content:space-between;margin:4px 0;font-size:13px}
      #bossradar-body .row span:last-child{color:#3b82f6;font-weight:600}
      #bossradar-panel .btns{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
      #bossradar-panel button{background:#2a2f3a;color:#e6e6e6;border:1px solid #3a4250;border-radius:7px;
        padding:7px 11px;cursor:pointer;font-size:13px}
      #bossradar-panel button.primary{background:#3b82f6;border-color:#3b82f6;color:#fff;font-weight:600}
      #bossradar-panel button:hover{border-color:#3b82f6}
      #bossradar-log{margin-top:10px;border-top:1px solid #2c3240;padding-top:7px;max-height:120px;overflow:auto;
        color:#8b93a3;font-size:12px;line-height:1.5;white-space:pre-wrap}
      #bossradar-toggle{position:fixed;right:18px;bottom:18px;z-index:999998;background:#16181d;color:#3b82f6;
        border:1px solid #3b82f6;border-radius:50%;width:46px;height:46px;font-size:17px;cursor:pointer;display:none}
    `);
    panelEl = document.createElement('div');
    panelEl.id = 'bossradar-panel';
    panelEl.innerHTML = '<header><b>求职助手 · 采集器</b><span>v' + VERSION + '</span>'
        + '<button id="br-min" style="border:none;background:none;color:#888">—</button></header>'
        + '<div id="bossradar-body"></div>';
    const root = document.documentElement || document.body;
    root.appendChild(panelEl);
    const toggle = document.createElement('button');
    toggle.id = 'bossradar-toggle'; toggle.textContent = 'B';
    root.appendChild(toggle);
    panelEl.querySelector('#br-min').onclick = () => { panelEl.style.display = 'none'; toggle.style.display = 'block'; };
    toggle.onclick = () => { panelEl.style.display = 'block'; toggle.style.display = 'none'; };
    makeDraggable(panelEl, panelEl.querySelector('header'));
    renderPanel();
  }
  function makeDraggable(el, handle) {
    let sx, sy, ox, oy, drag = false;
    handle.addEventListener('mousedown', (e) => { drag = true; sx = e.clientX; sy = e.clientY;
      const r = el.getBoundingClientRect(); ox = r.left; oy = r.top; e.preventDefault(); });
    document.addEventListener('mousemove', (e) => { if (!drag) return;
      el.style.left = (ox + e.clientX - sx) + 'px'; el.style.top = (oy + e.clientY - sy) + 'px';
      el.style.right = 'auto'; el.style.bottom = 'auto'; });
    document.addEventListener('mouseup', () => { drag = false; });
  }
  function renderPanel() {
    if (!panelEl) return;
    const s = stats;
    const dbCount = Object.keys(DB).length;
    const pending = Object.values(DB).filter((j) => !j.pushed).length;
    const withJd = Object.values(DB).filter((j) => j.jd).length;
    panelEl.querySelector('#bossradar-body').innerHTML =
      '<label>工作台网页地址（采集后会一键推回这里，推荐）</label>'
      + '<input id="br-frontend" value="' + CFG.frontend + '" placeholder="https://你的求职助手网页/index.html" />'
      + '<label>采集城市</label>'
      + '<select id="br-city">' + Object.keys(CITY_CODES).map((c) => '<option value="' + c + '"' + (c === CFG.cityName ? ' selected' : '') + '>' + c + '</option>').join('') + '</select>'
      + '<label>搜索关键词（每行 / 逗号分隔，可多个）</label>'
      + '<textarea id="br-queries" placeholder="如：AI Agent, 大模型应用, 后端开发" '
      + 'style="width:100%;height:54px;box-sizing:border-box;background:#0f1115;color:#e6e6e6;'
      + 'border:1px solid #2c3240;border-radius:7px;font-size:13px;padding:7px 9px;resize:vertical">'
      + (CFG.searchQueries || []).join('\n') + '</textarea>'
      + '<label>每词搜索页数（每页约 30 岗）</label>'
      + '<input id="br-pages" type="number" min="1" max="10" value="' + (CFG.pages || 2) + '" style="width:80px" />'
      + '<label>采集模式（🛡温和=限速防封 / ⚡原始=激进快、易封）</label>'
      + '<select id="br-mode">'
      +   '<option value="gentle"' + (CFG.mode === 'gentle' ? ' selected' : '') + '>🛡 温和模式（推荐）</option>'
      +   '<option value="original"' + (CFG.mode === 'original' ? ' selected' : '') + '>⚡ 原始模式（激进）</option>'
      + '</select>'
      + '<div class="row"><span>本地岗位</span><span>' + dbCount + '</span></div>'
      + '<div class="row"><span>其中含 JD</span><span>' + withJd + '</span></div>'
      + '<div class="row"><span>待推回</span><span>' + pending + '</span></div>'
      + '<div class="row"><span>推回成功/失败</span><span>' + s.pushOk + '/' + s.pushFail + '</span></div>'
      + '<div class="row"><span>钩子</span><span>fetch:' + (s.fetchHooked ? '✓' : '✗') + ' xhr:' + (s.xhrHooked ? '✓' : '✗') + '</span></div>'
      + '<div class="row"><span>状态</span><span>' + (collector.running ? '采集中…' : '空闲') + (collector.progress.phase === 'enriching' ? ' · 富化JD' : '') + '</span></div>'
      + '<div class="row"><span>本轮请求</span><span>' + collector.requests + '/' + (CFG.requestBudget || '∞') + '</span></div>'
      + '<div class="btns">'
      + '<button id="br-scan">扫描本页</button>'
      + '<button id="br-start" class="primary">🔍 按关键词搜索</button>'
      + '<button id="br-enrich">补全JD(全部)</button>'
      + '<button id="br-current">抓取本页JD</button>'
      + '<button id="br-stop">停止</button>'
      + '</div>'
      + '<div class="btns">'
      + '<button id="br-push">手动推回</button>'
      + '<button id="br-json">下载JSON</button>'
      + '<button id="br-copy">复制全部</button>'
      + '<button id="br-clear">🗑清空库</button>'
      + '<button id="br-autopush">自动推回:' + (CFG.autoPush ? '开' : '关') + '</button>'
      + '<button id="br-autoenrich">自动JD:' + (CFG.autoEnrich !== false ? '开' : '关') + '</button>'
      + '</div>'
      + '<div class="btns"><button id="br-cookie">📋 复制登录Cookie</button></div>'
      + '<textarea id="br-cookie-box" readonly placeholder="点上方按钮读取本页 cookie（HttpOnly 项仍须在 F12 取；书签采集本身不需要它）" '
      + 'style="width:100%;height:52px;box-sizing:border-box;background:#0f1115;color:#9aa3b2;border:1px solid #2c3240;border-radius:7px;font-size:12px;margin-top:4px"></textarea>'
      + '<div style="margin-top:8px;">'
      + '<div style="display:flex;gap:6px;align-items:center;margin-bottom:4px;">'
      + '<label style="flex:1;font-size:12px;color:#9aa3b2;">本页 JD 预览' + (lastPageJd && lastPageJd.ok ? '（' + lastPageJd.len + ' 字）' : '') + '</label>'
      + (lastPageJd && lastPageJd.ok ? '<button id="br-copyjd">复制JD</button>' : '')
      + '</div>'
      + '<textarea id="br-pagejd" readonly placeholder="点「抓取本页JD」后，这里显示抓到的 JD 文本（可直接框选复制）" '
      + 'style="width:100%;height:130px;box-sizing:border-box;background:#0f1115;color:#cfe3ff;border:1px solid #2c3240;border-radius:7px;font-size:12px;line-height:1.5;padding:8px;white-space:pre-wrap;overflow:auto">' + (lastPageJd && lastPageJd.ok ? escHtml(lastPageJd.txt) : '') + '</textarea>'
      + (lastPageJd && lastPageJd.ok ? '<div class="row"><span>识别方式</span><span>' + escHtml(lastPageJd.method || '-') + '</span></div>' : '')
      + '</div>'
      + '<div id="bossradar-log">' + logs.slice(-6).map((l) => '[' + l.level + '] ' + l.msg).join('\n') + '</div>';
    const $ = (id) => panelEl.querySelector(id);
    $('#br-frontend').onchange = (e) => { CFG.frontend = e.target.value.trim() || DEFAULT_CFG.frontend; saveCfg(CFG); };
    $('#br-city').onchange = (e) => { CFG.cityName = e.target.value; CFG.cityCode = CITY_CODES[e.target.value]; saveCfg(CFG); };
    const qEl = panelEl.querySelector('#br-queries');
    if (qEl) qEl.onchange = (e) => { CFG.searchQueries = parseQueries(e.target.value); saveCfg(CFG); };
    const pEl = panelEl.querySelector('#br-pages');
    if (pEl) pEl.onchange = (e) => { CFG.pages = Math.max(1, Math.min(10, parseInt(e.target.value, 10) || 2)); saveCfg(CFG); };
    const modeEl = panelEl.querySelector('#br-mode');
    if (modeEl) modeEl.onchange = (e) => {
      const m = e.target.value;
      applyModePreset(m);
      log('info', '采集模式 → ' + (m === 'gentle'
        ? '🛡 温和（拉长间隔 + 请求预算 ' + CFG.requestBudget + ' + 风控即停，自动JD关）'
        : '⚡ 原始（快、无预算上限、自动富化JD开启，易触发 IP 风控）'));
      renderPanel();
    };
    $('#br-scan').onclick = () => { const n = scanDomJobs(); log('info', '已扫描本页，新增 ' + n + ' 岗'); renderPanel(); };
    $('#br-start').onclick = () => {
      const q = panelEl.querySelector('#br-queries');
      if (q) CFG.searchQueries = parseQueries(q.value);
      const p = panelEl.querySelector('#br-pages');
      const pages = p ? Math.max(1, Math.min(10, parseInt(p.value, 10) || 2)) : 2;
      saveCfg(CFG);
      if (!CFG.searchQueries.length) { log('warn', '请先在上方填写至少一个搜索关键词'); renderPanel(); return; }
      collector.searchCollect(pages);
    };
    $('#br-enrich').onclick = () => collector.enrichDetails(0, { full: true });
    $('#br-current').onclick = () => captureCurrentPageJd();
    const copyJdBtn = panelEl.querySelector('#br-copyjd');
    if (copyJdBtn) copyJdBtn.onclick = () => {
      const box = panelEl.querySelector('#br-pagejd');
      const v = box ? box.value : '';
      if (!v) return;
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(v).then(() => log('info', '已复制本页 JD 到剪贴板')).catch(() => log('error', '复制失败，请手动框选文本'));
      } else { try { box.select(); document.execCommand('copy'); log('info', '已复制本页 JD（兼容模式）'); } catch (e) { log('error', '复制失败，请手动框选'); } }
      renderPanel();
    };
    $('#br-stop').onclick = () => collector.stop();
    $('#br-push').onclick = () => pushToFrontend();
    $('#br-json').onclick = () => exportJSON();
    $('#br-copy').onclick = () => copyAll();
    $('#br-clear').onclick = () => {
      const n = Object.keys(DB).length;
      if (!W.confirm('确定清空书签本地采集库（' + n + ' 岗）？\n此操作不可撤销，用于重新采集全新数据（含最新 JD）。')) return;
      DB = {}; saveDB(DB);
      stats.pushOk = 0; stats.pushFail = 0; stats.errors = 0;
      log('info', '已清空本地采集库（' + n + ' 岗）→ 现在点「开始采集」抓到的都是全新数据');
      // 反向通知工作台一并清空，避免只清一边、下次采集又把旧岗推回
      if (wbWin && !wbWin.closed && wbWin.postMessage) {
        try { wbWin.postMessage({ __bossRadar: true, type: 'clearLocal' }, '*'); } catch (_) {}
      } else {
        log('warn', '工作台窗口未连接，已清本书签库；如需清空工作台，请到工作台点「🗑清空岗位库」');
      }
      renderPanel();
    };
    $('#br-autopush').onclick = () => { CFG.autoPush = !CFG.autoPush; saveCfg(CFG); renderPanel(); };
    $('#br-autoenrich').onclick = () => { CFG.autoEnrich = !(CFG.autoEnrich !== false); saveCfg(CFG); renderPanel(); };
    $('#br-cookie').onclick = () => {
      const c = document.cookie || '';
      const box = $('#br-cookie-box'); if (box) box.value = c;
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(c).then(() => log('info', '已复制 cookie 到剪贴板（书签采集无需它；如需服务端爬取且含 HttpOnly 项，请用 F12 取）')).catch(() => log('error', '复制失败，请手动框选文本'));
      } else { log('info', '请手动框选文本框内的 cookie 复制'); }
      renderPanel();
    };
  }

  // ---------------------------------------------------------------- 启动 + SPA 存活保障
  function mountPanel() {
    if (panelEl) return;
    ensurePanel();
    try {
      if (!window.__bossRadarObserver) {
        window.__bossRadarObserver = new MutationObserver(() => {
          if (panelEl && !panelEl.isConnected) { (document.documentElement || document.body).appendChild(panelEl); renderPanel(); }
        });
        window.__bossRadarObserver.observe(document.documentElement, { childList: true });
      }
    } catch (e) {}
    try {
      if (!window.__bossRadarKeepAlive) {
        window.__bossRadarKeepAlive = setInterval(() => {
          if (panelEl && !panelEl.isConnected) { (document.documentElement || document.body).appendChild(panelEl); renderPanel(); }
        }, 1500);
      }
    } catch (e) {}
    if (!window.__bossRadarToastShown) {
      window.__bossRadarToastShown = true;
      const toast = document.createElement('div');
      toast.textContent = '求职助手已启动 ✓（书签版）';
      toast.style.cssText = 'position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:9999998;'
        + 'background:#3b82f6;color:#fff;font:14px/1.4 -apple-system,sans-serif;padding:8px 16px;border-radius:20px;'
        + 'box-shadow:0 6px 20px rgba(0,0,0,.4);transition:opacity .6s';
      (document.documentElement || document.body).appendChild(toast);
      setTimeout(() => { toast.style.opacity = '0'; }, 1800);
      setTimeout(() => { try { toast.remove(); } catch (e) {} }, 2600);
    }
  }
  function showFatal(err) {
    try {
      const d = document.createElement('div');
      d.style.cssText = 'position:fixed;left:12px;top:12px;z-index:9999999;background:#7f1d1d;color:#fff;'
        + 'font:13px/1.5 -apple-system,sans-serif;padding:10px 12px;border-radius:8px;max-width:340px;box-shadow:0 8px 24px rgba(0,0,0,.5)';
      d.textContent = '求职助手脚本出错：' + (err && err.message ? err.message : String(err));
      (document.documentElement || document.body).appendChild(d);
    } catch (e) {}
  }
  function boot() {
    try { mountPanel(); } catch (e) { showFatal(e); }
    try { hookFetch(); hookXHR(); log('info', '网络钩子已装 (fetch=' + stats.fetchHooked + ', xhr=' + stats.xhrHooked + ')'); }
    catch (e) { log('error', '钩子安装失败: ' + (e && e.message)); }
    // 书签点击时页面多半已加载：先扫一遍当前可见卡片
    try { scanDomJobs(); } catch (e) { log('error', '扫描卡片失败: ' + (e && e.message)); }
    log('info', '求职助手采集器就绪。点「开始采集」或滚动页面自动捕获岗位。');
  }

  // 调试钩子：仅供自动化测试使用，生产环境（无 __BOSSRADAR_TEST__）不会暴露任何全局变量
  if (typeof window !== 'undefined' && window.__BOSSRADAR_TEST__) {
    window.__bossRadarDebug = {
      extractJdFromHtml, stripHtml, sliceInner, resolveJdFromDocument, captureCurrentPageJd,
      getLastPageJd: () => lastPageJd,
      collector, enrichDetails: () => collector.enrichDetails(20),
      getDB: () => DB, setDB: (o) => { DB = o; },
      CFG: () => CFG,
    };
  }

  if (document.documentElement) boot();
  else { let n = 0; const t = setInterval(() => { if (document.documentElement) { clearInterval(t); boot(); } else if (++n > 100) clearInterval(t); }, 200); }

})();
