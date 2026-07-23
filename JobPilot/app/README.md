# career-ops 求职助手 · 网站（无扩展爬取 + 双向匹配 + 简历生成）

把 `career-ops` 从一个命令行工具，变成一个**非技术人员也能一键上手**的网站。
核心升级：**不再依赖任何浏览器扩展**——服务端用你粘贴的 BOSS cookie 直接爬取；并补齐了 **CV→JD 反向匹配** 与完整的网页工作台。

## 五大功能（网页工作台 `index.html`）
1. **采集** — 粘贴 BOSS cookie，后端直接带 cookie 调 BOSS 接口抓岗位 + JD（无扩展）；书签/JSON 导入作为风控兜底。
2. **岗位库** — 筛选、展开 JD、一键生成简历。
3. **我的简历** — 粘贴 CV，自动抽取技能 / 期望城市 / 求职意向；填 DeepSeek API Key 启用 AI 解析与生成。
4. **智能匹配** — CV → JD 双向匹配排序 + 理由（离线关键词打分；可选 LLM 增强理由）。
5. **生成简历** — JD → CV 生成优化版（LLM；无 Key 走离线模板）。

## 为什么不用扩展？
服务端用用户提供的登录 cookie 调 BOSS 接口（`wapi/zpgeek/search/joblist.json` 列表、`job/detail.json?securityId=&lid=` 取 JD 正文 `postDescription`），
浏览器端零安装。若 BOSS 触发风控（人机验证），提示改用「书签小工具」在已登录浏览器内采集 JSON 再导入。

## 目录结构
```
app/
├── lib.js             # 共享库：BOSS 解析 / 薪资解析 / CV 画像 / 匹配打分 / OpenRouter 调用
├── server.js          # 零依赖 Node 后端（爬取 / 导入 / 匹配 / 生成 / 托管前端）
├── package.json
├── Dockerfile
├── public/
│   ├── index.html     # 五标签页工作台
│   ├── install.html   # 安装与部署引导（Cookie 爬取为主、书签兜底）
│   └── boss-radar.bookmarklet.js  # 书签小工具（风控兜底采集）
└── data/              # 运行时数据（岗位库 boss_ingest.json、CV cv.json、生成 generated/、Key）
```

## 本地运行
```bash
cd app
node server.js          # 默认 http://localhost:3000
# 或自定义端口： PORT=8080 node server.js
```
打开 http://localhost:3000/ （工作台）。部署到 Render / Railway 时把 `app/` 整体部署（前端 + 后端）。

## 接口
| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/crawl/cookie` | 保存 BOSS cookie（城市/关键词） |
| POST | `/api/crawl/search` | 启动服务端爬取（异步，轮询 `/api/crawl/progress`） |
| GET  | `/api/crawl/status` `/api/crawl/progress` | 爬取状态 / 进度 |
| POST | `/api/ingest/jobs` | 书签/JSON 导入岗位，按 jobId 去重 |
| GET  | `/api/jobs?keyword=&city=` | 岗位列表（支持过滤） |
| POST | `/api/cv` / GET | 保存 / 读取简历 + 自动画像 |
| POST | `/api/match` | CV→JD 匹配排序（`{top, enhance}`） |
| POST | `/api/generate` | JD→CV 生成优化简历（`{jobId, model, apiKey?}`） |
| POST/GET | `/api/llm/key` | 保存 / 查询 OpenRouter Key |
| GET  | `/boss-radar.bookmarklet.js` | 提供书签脚本源码 |

## 部署
- **Docker**：`docker build -t career-ops-web ./app && docker run -d -p 3000:3000 -v boss-data:/app/data career-ops-web`
- **Railway / Render**：连 Git 仓库，启动命令 `node server.js`、暴露 3000 端口即可（前端与后端同进程，无需额外静态托管）。
- 仅静态托管（如 CloudStudio）只能放前端；此时需在「⚙ 设置」里填你的后端地址（本地 `localhost:3000` 或线上 Render URL）。

> 生成目录 `data/jds` 与 `../jds/` 双写，便于衔接现有 `auto-pipeline` 出完整简历 PDF。
