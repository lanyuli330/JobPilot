# ResumeForge AI

> 纯前端、多 Agent 的 AI 求职系统 —— 书签采集 · 简历解析 · 行情分析 · 混合匹配 · 防幻觉定制简历生成

**English:** A zero-backend, multi-agent AI job-hunting toolkit. Scrape BOSS listings via a bookmarklet, parse resumes, analyze the market, then forge JD-tailored, hallucination-guarded resumes and outreach messages with DeepSeek.

**中文:** 纯前端多 Agent AI 求职工具：书签一键采集 BOSS 直聘岗位、AI 解析简历、行情数据分析，再用 DeepSeek 生成「贴合 JD、防幻觉」的定制简历与招呼语。

> 说明：本目录 `public/` 为**纯前端静态版**（无需后端，适合 CloudStudio 等静态托管）；若使用 `app/server.js` 后端爬取，参见 `../README.md`。

---

## 功能特性

- **书签采集**：浏览器书签一键启动，fetch 钩子 + DOM 双路解析 BOSS 岗位（标题 / 公司 / 薪资 / 技能 / 完整 JD 正文），限速防风控，跨窗口回推工作台。
- **简历解析 Agent**：粘贴原始简历，DeepSeek 抽取结构化画像（技能 / 城市 / 意向 / 年限 / 学历），失败回退离线正则提取。
- **行情数据分析**：薪资归一化（折算月薪 K/月）、四分位分档、技能频次 Top，纯前端 SVG 渲染，无图表库依赖。
- **智能匹配**：关键词粗筛（免费、秒出）预排，可选 LLM 语义精排生成匹配理由，带连续失败熔断保护。
- **定制简历生成**：两段式管线（先 gap 分析、再低温改写）+ 技能白名单校验，抑制幻觉；无 Key 走离线模板兜底。
- **招呼语 Agent**：按目标 JD 与简历生成开场白，Prompt 硬约束不编造。
- **数据可移植**：一键导出全部岗位（含完整 JD）、导入合并去重、自动本地备份与恢复。

## 架构

```
BOSS 直聘页面
   │  (书签采集: fetch 钩子 + DOM 双路)
   ▼
书签工具 ──postMessage 跨窗口──► 工作台 index.html (浏览器本地存储)
                                      │
              ┌───────────────────────┼───────────────────────┐
              ▼                       ▼                       ▼
       简历解析 Agent          行情数据分析            智能匹配 / 简历生成
              │                       │                   │
              └───────── DeepSeek API 直连 ──────────────┘
                        (Key 存浏览器 localStorage)
```

设计要点：

- **零后端**：整套系统纯前端，DeepSeek 由浏览器直连 `api.deepseek.com`，部署只需一个静态目录。
- **混合架构**：重活（匹配排序）用免费关键词粗筛，贵活（理由 / 改写 / 招呼语）才调 LLM，且都带温度控制与熔断 —— 成本与质量的工程权衡。
- **防幻觉三道防线**：Prompt 硬规则禁止编造 → 两段式先分析后改写 → 成稿技能白名单校验。
- **离线降级**：每个 AI 能力都有无 Key / 失败时的本地兜底，系统永不白屏。
- **反爬 + 跨窗口**：fetch 钩子 + DOM 双路采集；postMessage 跨窗口回推；极小加载器 + `?v` 缓存破除（Edge 兼容：书签为自包含内联脚本，`#` 转义为 `\x23`）。

## 快速开始

1. 打开安装页：`install.html`（部署地址见下方）。
2. 把页面里的「拖我到书签栏」链接拖进浏览器书签栏（Edge / Firefox / Chrome 通用）。
3. 登录 BOSS 直聘，在搜索 / 列表页点书签，自动采集并回推工作台。
   - **补全 JD**：列表页采集往往只抓到 JD 摘要（甚至为空）。点书签面板里的「补全 JD」按钮，会按岗位的 `securityId` 调详情接口把**完整 JD 正文**补回来（默认补前 20 条缺 JD 的岗位）。补全后，工作台的行情分析、智能匹配、简历生成才有完整 JD 依据。
4. 工作台「我的简历」粘贴简历，「设置」填 DeepSeek API Key。
5. 使用：行情分析 / 智能匹配 / 生成简历 / 招呼语。

## 本地运行与部署

- **纯静态托管**：将 `public/` 目录整体部署到任意静态服务（如 CloudStudio）即可，无需后端。
- **书签回推地址**：由 `build_bookmarklet.cjs` 的 `CDN_BASE` / `boss-radar.bookmarklet.js` 的 `frontend` 控制，需与部署地址一致。
- **重建书签产物**：

  ```bash
  node build_bookmarklet.cjs
  ```

  生成 `boss-radar.bookmarklet.min.js` / `.uri.txt` 及 `install.html` 内联书签。

当前部署（静态沙箱）：

- 工作台：`https://49acfd3edd554ba2ba065a15b85193cf.app.codebuddy.work/index.html`
- 安装页：`https://49acfd3edd554ba2ba065a15b85193cf.app.codebuddy.work/install.html`

## 隐私与安全

- DeepSeek API Key 仅存于你当前浏览器的 localStorage，**不上传任何服务器**。
- 全部逻辑在浏览器内运行，无后端收集你的岗位或简历数据。
- 采集数据存浏览器本地，支持导出 JSON / 自动备份到磁盘，便于迁移与防丢。

## 合规提醒

书签批量采集 BOSS 直聘数据通常违反其用户协议；大规模自动化可能触发账号风控。建议控制采集量级、避免使用主力账号猛采。

## 目录结构

```
public/
├── index.html                    # 工作台（采集/解析/分析/匹配/生成/招呼语）
├── install.html                  # 安装与部署引导页（内联书签）
├── boss-radar.bookmarklet.js     # 书签源码（含 frontend 回推地址）
├── boss-radar.bookmarklet.min.js # 构建产物（压缩）
├── boss-radar.bookmarklet.uri.txt# 构建产物（javascript: URI 兜底）
├── build_bookmarklet.cjs         # 书签构建脚本（生成 min/uri/内联）
├── lib-front.js                  # 离线兜底（无 Key 简历模板等）
└── README.md
```

## 技术栈关键词（简历 / GitHub Topics）

`bookmarklet` · `deepseek` · `llm` · `resume-tailoring` · `jd-matching` · `ats-friendly` · `multi-agent` · `zero-backend` · `hallucination-guard` · `job-scraping`

## License

基于 career-ops 衍生的前端子系统，采用 MIT License。
