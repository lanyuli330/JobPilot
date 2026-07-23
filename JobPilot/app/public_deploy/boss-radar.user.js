// ==UserScript==
// @name         BOSS 直聘 → 求职助手 采集器
// @namespace    career-ops
// @version      1.0.2
// @description  自动采集 BOSS 直聘岗位（含完整 JD 职责/要求与岗位详情链接），并实时推送到你的求职助手网站后端。无需任何编程基础：登录 BOSS → 点「开始采集」即可。
// @author       career-ops
// @match        https://www.zhipin.com/*
// @match        https://zhipin.com/*
// @match        https://*.zhipin.com/*
// @run-at       document-start
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @connect      *
// ==/UserScript==

/*
 * 设计要点（为什么用油猴而非服务端爬虫）：
 *  - BOSS 有①薪资字体混淆（DOM 拿不到数字，但接口 JSON 里薪资是明文）②自动化检测（无头浏览器会被拦）。
 *  - 所以唯一稳的路子：在你自己「登录态浏览器」里，用 @run-at document-start + unsafeWindow 钩住页面真实的
 *    fetch/XHR，截获岗位列表/详情接口的 JSON → 递归提取 → 归一化（含薪资正则、JD 正文、岗位详情链接）→ 入库。
 *  - 捕获到的岗位（含 JD 与详情链接 url）会自动 POST 到你在面板里配置的「后端地址」，即「返回链接」。
 *  - 纯前端运行，零依赖；也保留「导出 JSON」作为离线兜底。
 */
(function () {
  'use strict';

  const W = (typeof unsafeWindow !== 'undefined') ? unsafeWindow : window;
  const VERSION = '1.0.0';

  // ---------------------------------------------------------------- 配置（非技术人员只需填「后端地址」）
  const CFG_KEY = '__bossRadar_cfg';
  const DB_KEY = '__bossRadar_jobs';
  // 默认后端地址：本地开发用 localhost:3000；部署后请在面板里改成你的网站地址。
  const DEFAULT_CFG = {
    backend: 'http://localhost:3000/api/ingest/jobs',
    autoPush: true,          // 捕获即自动推回后端（"返回链接"）
    token: '',               // 可选：网站下发的访问令牌，留空则不带
    searchQueries: ['AI Agent', '大模型应用', 'AI应用', '算法工程师', '后端开发'],
    cityCode: '101270100',   // 成都；全国=100010000 深圳=101280600 北京=101010100 上海=101020100 杭州=101210100
    cityName: '成都',
    capture: true,
  };
  function loadCfg() {
    try { return Object.assign({}, DEFAULT_CFG, JSON.parse(localStorage.getItem(CFG_KEY) || '{}')); }
    catch (e) { return Object.assign({}, DEFAULT_CFG); }
  }
  function saveCfg(c) { localStorage.setItem(CFG_KEY, JSON.stringify(c)); }
  let CFG = loadCfg();

  let captureSource = 'boss';

  // ---------------------------------------------------------------- 日志（环形缓冲）
  const LOG_MAX = 200;
  const logs = [];
  function log(level, msg) {
    logs.push({ t: new Date().toISOString(), level, msg });
    if (logs.length > LOG_MAX) logs.shift();
    if (level === 'error') console.error('[bossRadar]', msg);
    else console.debug('[bossRadar]', msg);
    try { renderPanel(); } catch (_) {}
  }

  // ---------------------------------------------------------------- 存储（localStorage，按 jobId 去重）
  function loadDB() {
    try { return JSON.parse(localStorage.getItem(DB_KEY) || '{}'); }
    catch (e) { return {}; }
  }
  function saveDB(db) { localStorage.setItem(DB_KEY, JSON.stringify(db)); }
  let DB = loadDB();

  function upsertJobs(records) {
    let added = 0, updated = 0;
    for (const r of records) {
      if (!r || !r.jobId) continue;
      if (DB[r.jobId]) {
        const prev = DB[r.jobId];
        DB[r.jobId] = Object.assign({}, prev, r, {
          capturedAt: prev.capturedAt,
          lastSeen: r.capturedAt,
          jd: r.jd || prev.jd,
          pushed: prev.pushed || false,
        });
        updated++;
      } else {
        r.lastSeen = r.capturedAt;
        r.pushed = false;
        DB[r.jobId] = r;
        added++;
      }
    }
    if (added || updated) saveDB(DB);
    return { added, updated };
  }

  // ---------------------------------------------------------------- 薪资解析（"15-25K·13薪" / "1.5-2万" / "面议"）
  function parseSalary(desc) {
    if (!desc || typeof desc !== 'string') return { min: null, max: null, months: null, raw: desc || '' };
    const out = { min: null, max: null, months: null, raw: desc };
    const m = desc.match(/(\d+(?:\.\d+)?)\s*[-~]\s*(\d+(?:\.\d+)?)\s*(K|k|千|万|W|w)?/);
    if (m) {
      let lo = parseFloat(m[1]), hi = parseFloat(m[2]);
      const unit = (m[3] || 'K').toLowerCase();
      const mult = (unit === '万' || unit === 'w') ? 10000 : 1000;
      out.min = Math.round(lo * mult);
      out.max = Math.round(hi * mult);
    }
    const mm = desc.match(/(\d+)\s*薪/);
    if (mm) out.months = parseInt(mm[1], 10);
    return out;
  }

  // ---------------------------------------------------------------- normalizer：从任意 BOSS 接口 JSON 递归提取岗位
  function looksLikeJob(o) {
    return o && typeof o === 'object' && (o.encryptJobId || o.jobId) && (o.jobName || o.brandName);
  }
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
      jd: o.postDescription || o.jobDesc || '',   // 列表接口通常无，详情接口才有（"返回链接"时一并带 JD）
      lid: o.lid || '',
      securityId: o.securityId || '',
      // ★ 岗位详情链接（"返回链接"的核心字段）
      url: o.encryptJobId ? `https://www.zhipin.com/job_detail/${o.encryptJobId}.html` : (o.url || ''),
      source: captureSource,
      capturedAt: new Date().toISOString(),
    };
  }
  function extractJobs(root) {
    const found = [];
    const seen = new Set();
    (function walk(node, depth) {
      if (!node || depth > 8) return;
      if (Array.isArray(node)) { for (const x of node) walk(x, depth + 1); return; }
      if (typeof node === 'object') {
        if (looksLikeJob(node)) {
          const id = node.encryptJobId || node.jobId;
          if (!seen.has(id)) { seen.add(id); found.push(normalizeJob(node)); }
        }
        for (const k in node) {
          if (Object.prototype.hasOwnProperty.call(node, k)) walk(node[k], depth + 1);
        }
      }
    })(root, 0);
    return found;
  }

  // ---------------------------------------------------------------- 是否目标接口
  function isJobApi(url) {
    if (!url) return false;
    return /zpgeek\/(search\/joblist|recommend\/job\/list|pc\/recommend\/job\/list|job\/card|job\/detail|jobs)/i.test(url)
        || /\/wapi\/.*job.*list/i.test(url)
        || /joblist\.json/i.test(url);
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
    log('info', `采集 ${jobs.length} 岗(新增${added}/更新${updated})`);
    // 捕获即自动推回后端（仅推新增+未推送的），即"返回链接"
    if (CFG.autoPush && (added || updated)) schedulePush();
  }

  function shortUrl(u) { try { return new URL(u, location.href).pathname; } catch (e) { return String(u).slice(0, 60); } }

  // ---------------------------------------------------------------- 网络钩子（fetch + XHR），钩页面真实对象
  const stats = { totalCaptured: 0, lastCaptureAt: null, fetchHooked: false, xhrHooked: false, errors: 0, pushOk: 0, pushFail: 0 };
  const pushTimers = { timer: null };

  function hookFetch() {
    if (!W.fetch || W.fetch.__bossHooked) return;
    const orig = W.fetch;
    const wrapped = function (input, init) {
      const url = (typeof input === 'string') ? input : (input && input.url);
      return orig.apply(this, arguments).then((resp) => {
        try {
          if (isJobApi(url)) {
            resp.clone().text().then((t) => { try { handleApiPayload(url, t); } catch (e) { stats.errors++; } });
          }
        } catch (e) { stats.errors++; }
        return resp;
      });
    };
    wrapped.__bossHooked = true;
    W.fetch = wrapped;
    stats.fetchHooked = true;
  }
  function hookXHR() {
    const XHR = W.XMLHttpRequest;
    if (!XHR || XHR.prototype.__bossHooked) return;
    const origOpen = XHR.prototype.open;
    const origSend = XHR.prototype.send;
    XHR.prototype.open = function (method, url) { this.__bossUrl = url; return origOpen.apply(this, arguments); };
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
    XHR.prototype.__bossHooked = true;
    stats.xhrHooked = true;
  }
  // 钩子改在 boot() 内安装（见底部），避免在 @run-at document-start 阶段因异常导致面板永不出现

  // ---------------------------------------------------------------- 推回后端（"返回链接"）
  // 捕获到的岗位（含 JD 与详情链接 url）会自动 POST 到 CFG.backend。
  function schedulePush() {
    if (pushTimers.timer) return;           // 防抖：3s 内多次采集合并推送一次
    pushTimers.timer = setTimeout(() => { pushTimers.timer = null; pushToBackend(); }, 3000);
  }
  function pushToBackend() {
    const pending = Object.values(DB).filter((j) => !j.pushed);
    if (!pending.length) return;
    const payload = { source: 'boss', pushedAt: new Date().toISOString(), jobs: pending };
    const headers = { 'Content-Type': 'application/json' };
    if (CFG.token) headers['X-Token'] = CFG.token;
    GM_xmlhttpRequest({
      method: 'POST',
      url: CFG.backend,
      headers,
      data: JSON.stringify(payload),
      timeout: 15000,
      onload: (res) => {
        if (res.status >= 200 && res.status < 300) {
          pending.forEach((j) => { DB[j.jobId].pushed = true; });
          saveDB(DB);
          stats.pushOk += pending.length;
          log('info', `已返回 ${pending.length} 岗到网站后端 ✓`);
        } else {
          stats.pushFail += pending.length;
          log('error', `推回失败 HTTP ${res.status}（后端地址对吗？）`);
        }
        renderPanel();
      },
      onerror: () => { stats.pushFail += pending.length; log('error', '推回网络错误（网站后端未启动/地址错误？）'); renderPanel(); },
      ontimeout: () => { stats.pushFail += pending.length; log('error', '推回超时'); renderPanel(); },
    });
  }

  // ---------------------------------------------------------------- 导出（离线兜底）
  function download(name, text, mime) {
    const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
  }
  function exportJSON() {
    const data = Object.values(DB);
    download(`boss_jobs_${Date.now()}.json`, JSON.stringify(data, null, 2), 'application/json');
    log('info', `已导出 ${data.length} 岗到 JSON`);
  }

  // ---------------------------------------------------------------- 采集器（按搜索词×城市精确采集 + JD 富化）
  const SEARCH_API = (query, city, page) =>
    `https://www.zhipin.com/wapi/zpgeek/search/joblist.json?scene=1&query=${encodeURIComponent(query)}` +
    `&city=${encodeURIComponent(city)}&page=${page}&pageSize=30`;
  const DETAIL_API = (sid, lid) =>
    `https://www.zhipin.com/wapi/zpgeek/job/detail.json?securityId=${encodeURIComponent(sid)}` +
    (lid ? `&lid=${encodeURIComponent(lid)}` : '');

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

  const collector = {
    running: false,
    progress: { phase: 'idle', fetched: 0 },
    rand: (min, max) => Math.floor(min + Math.random() * (max - min)),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),

    async searchCollect(maxPagesPerQuery) {
      if (this.running) { log('info', '采集中,忽略重复触发'); return; }
      maxPagesPerQuery = maxPagesPerQuery || 3;
      this.running = true;
      const before = Object.keys(DB).length;
      this.progress = { phase: 'searching', fetched: 0 };
      const qs = CFG.searchQueries || [];
      log('info', `开始采集:${qs.length} 词 × ${CFG.cityName}(每词最多 ${maxPagesPerQuery} 页)`);
      outer:
      for (const q of qs) {
        for (let p = 1; p <= maxPagesPerQuery; p++) {
          if (!this.running) { log('info', '采集中止'); break outer; }
          try {
            const r = await W.fetch(SEARCH_API(q, CFG.cityCode, p), { credentials: 'include' });
            const d = await r.json().catch(() => null);
            if (!d || d.code !== 0) { log('error', `「${q}」第${p}页 code=${d && d.code}(可能被限流),停止`); this.running = false; break outer; }
            const jobs = extractJobs(d);
            upsertJobs(jobs);
            this.progress.fetched++; renderPanel();
            log('info', `「${q}」第${p}页:${jobs.length} 岗`);
            const hasMore = d.zpData ? d.zpData.hasMore : undefined;
            if (jobs.length === 0 || hasMore === false) break;
            if (CFG.autoPush) schedulePush();
            await this.sleep(this.rand(2500, 5000));
          } catch (e) { stats.errors++; log('error', `「${q}」第${p}页异常 ${e}`); break; }
        }
        await this.sleep(this.rand(1500, 3000));
      }
      const newCnt = Object.keys(DB).length - before;
      this.progress.phase = 'idle'; this.running = false;
      log('info', `采集完成:新增 ${newCnt} 岗,库存 ${Object.keys(DB).length}`);
      if (CFG.autoPush) pushToBackend();
      renderPanel();
    },

    // JD 富化：列表接口通常没有 JD 正文，详情接口才有。补全后自动推回（更新 JD）。
    async enrichDetails(max) {
      max = max || 20;
      const need = Object.values(DB).filter((j) => !j.jd && j.securityId).slice(0, max);
      if (!need.length) { log('info', '无需富化(JD 已全或缺少 securityId)'); return; }
      if (this.running) { log('info', '采集进行中,稍后再富化'); return; }
      this.running = true; this.progress.phase = 'enriching';
      log('info', `JD 富化 ${need.length} 条…`);
      let done = 0;
      for (const j of need) {
        if (!this.running) break;
        try {
          const r = await W.fetch(DETAIL_API(j.securityId, j.lid), { credentials: 'include' });
          const d = await r.json().catch(() => null);
          if (d && d.code === 0) {
            const jd = findField(d, /postDescription|jobDesc/i);
            if (jd) { DB[j.jobId].jd = jd; saveDB(DB); done++; }
          } else if (d && d.code !== 0) { log('error', `详情 code=${d.code},停止富化`); break; }
        } catch (e) { stats.errors++; }
        await this.sleep(this.rand(2000, 4000));
        renderPanel();
      }
      this.progress.phase = 'idle'; this.running = false;
      log('info', `JD 富化完成:${done}/${need.length}`);
      if (CFG.autoPush) pushToBackend();
      renderPanel();
    },

    stop() { this.running = false; log('info', '采集已停'); renderPanel(); },
  };

  // ---------------------------------------------------------------- 悬浮 UI（非技术人员友好）
  let panelEl = null;
  function ensurePanel() {
    if (panelEl) return;
    try { GM_addStyle(`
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
    `); } catch (e) { /* 样式注入失败不影响面板创建 */ }
    panelEl = document.createElement('div');
    panelEl.id = 'bossradar-panel';
    panelEl.innerHTML = `<header><b>求职助手 · 采集器</b><span>v${VERSION}</span>
        <button id="br-min" style="border:none;background:none;color:#888">—</button></header>
      <div id="bossradar-body"></div>`;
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
    panelEl.querySelector('#bossradar-body').innerHTML = `
      <label>网站后端地址（爬到的岗位会推送到这里）</label>
      <input id="br-backend" value="${CFG.backend}" placeholder="https://你的网站/api/ingest/jobs" />
      <label>访问令牌（可选，网站提供则填）</label>
      <input id="br-token" value="${CFG.token}" placeholder="留空可不填" />
      <label>采集城市</label>
      <select id="br-city">
        ${Object.keys(CITY_CODES).map((c) => `<option value="${c}" ${c === CFG.cityName ? 'selected' : ''}>${c}</option>`).join('')}
      </select>
      <div class="row"><span>本地岗位</span><span>${dbCount}</span></div>
      <div class="row"><span>其中含 JD</span><span>${withJd}</span></div>
      <div class="row"><span>待推回</span><span>${pending}</span></div>
      <div class="row"><span>推回成功/失败</span><span>${s.pushOk}/${s.pushFail}</span></div>
      <div class="row"><span>钩子</span><span>fetch:${s.fetchHooked ? '✓' : '✗'} xhr:${s.xhrHooked ? '✓' : '✗'}</span></div>
      <div class="row"><span>状态</span><span>${collector.running ? '采集中…' : '空闲'}${collector.progress.phase === 'enriching' ? ' · 富化JD' : ''}</span></div>
      <div class="btns">
        <button id="br-start" class="primary">▶ 开始采集</button>
        <button id="br-enrich">补全JD</button>
        <button id="br-stop">停止</button>
      </div>
      <div class="btns">
        <button id="br-push">手动推回</button>
        <button id="br-json">导出JSON</button>
        <button id="br-autopush">自动推回:${CFG.autoPush ? '开' : '关'}</button>
      </div>
      <div id="bossradar-log">${logs.slice(-6).map((l) => `[${l.level}] ${l.msg}`).join('\n')}</div>`;
    const $ = (id) => panelEl.querySelector(id);
    $('#br-backend').onchange = (e) => { CFG.backend = e.target.value.trim() || DEFAULT_CFG.backend; saveCfg(CFG); };
    $('#br-token').onchange = (e) => { CFG.token = e.target.value.trim(); saveCfg(CFG); };
    $('#br-city').onchange = (e) => { CFG.cityName = e.target.value; CFG.cityCode = CITY_CODES[e.target.value]; saveCfg(CFG); };
    $('#br-start').onclick = () => collector.searchCollect(3);
    $('#br-enrich').onclick = () => collector.enrichDetails(20);
    $('#br-stop').onclick = () => collector.stop();
    $('#br-push').onclick = () => pushToBackend();
    $('#br-json').onclick = () => exportJSON();
    $('#br-autopush').onclick = () => { CFG.autoPush = !CFG.autoPush; saveCfg(CFG); renderPanel(); };
  }

  // ---------------------------------------------------------------- 启动 + SPA 存活保障
  // BOSS 直聘是 SPA：框架挂载时会替换 <body> 内容，把挂在 body 上的面板一起删掉。
  // 因此面板挂在 <html> 上，并用 MutationObserver 监听：一旦被移除立即重新挂回，保证常驻右下角。
  function mountPanel() {
    if (panelEl) return;
    ensurePanel();
    try {
      if (!window.__bossRadarObserver) {
        window.__bossRadarObserver = new MutationObserver(() => {
          if (panelEl && !panelEl.isConnected) {
            (document.documentElement || document.body).appendChild(panelEl);
            renderPanel();
          }
        });
        window.__bossRadarObserver.observe(document.documentElement, { childList: true });
      }
    } catch (e) { /* 观察器不可用时靠轮询兜底 */ }

    // 保活轮询：万一 MutationObserver 漏掉、或页面整体跳转/重载把面板弄丢，每 1.5s 重新挂回
    try {
      if (!window.__bossRadarKeepAlive) {
        window.__bossRadarKeepAlive = setInterval(() => {
          if (panelEl && !panelEl.isConnected) {
            (document.documentElement || document.body).appendChild(panelEl);
            renderPanel();
          }
        }, 1500);
      }
    } catch (e) {}

    // 启动确认气泡：脚本一旦运行就立刻可见，方便确认"脚本到底跑没跑"
    if (!window.__bossRadarToastShown) {
      window.__bossRadarToastShown = true;
      const toast = document.createElement('div');
      toast.textContent = '求职助手已启动 ✓';
      toast.style.cssText = 'position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:9999998;'
        + 'background:#3b82f6;color:#fff;font:14px/1.4 -apple-system,sans-serif;padding:8px 16px;border-radius:20px;'
        + 'box-shadow:0 6px 20px rgba(0,0,0,.4);transition:opacity .6s';
      (document.documentElement || document.body).appendChild(toast);
      setTimeout(() => { toast.style.opacity = '0'; }, 1800);
      setTimeout(() => { try { toast.remove(); } catch (e) {} }, 2600);
    }
  }

  // 致命错误可见化：任何启动异常都弹红条，避免"什么都不显示"却找不到原因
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
    // 面板优先挂载：即便后续钩子安装失败，用户也至少能看到面板与错误提示
    try { mountPanel(); } catch (e) { showFatal(e); }
    try {
      hookFetch();
      hookXHR();
      log('info', `网络钩子已装 (fetch=${stats.fetchHooked}, xhr=${stats.xhrHooked})`);
    } catch (e) {
      log('error', '钩子安装失败: ' + (e && e.message) + '（采集功能可能失效，但面板正常）');
    }
    log('info', '求职助手采集器就绪。登录 BOSS 后点「开始采集」即可。');
  }

  // 立即启动（@run-at document-start 时 <html> 已存在）；极端情况下轮询兜底，确保脚本一定跑起来
  if (document.documentElement) {
    boot();
  } else {
    let n = 0;
    const t = setInterval(() => {
      if (document.documentElement) { clearInterval(t); boot(); }
      else if (++n > 100) clearInterval(t);
    }, 200);
  }

})();
