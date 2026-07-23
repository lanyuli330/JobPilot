"""
crawl4ai_jd.py — 用 Crawl4AI 抓取并结构化 BOSS 直聘 JD

================= 它能做什么 =================
Crawl4AI 基于 Playwright 真实浏览器渲染页面（不是裸 HTTP 请求），
可注入登录 cookie，并用 LLM 把 JD 正文抽成结构化字段。

两条用法：
  1) 后端批量爬（需导出 BOSS cookie）：Crawl4AI 以"已登录真实浏览器"身份打开 JD 页
  2) 结构化层（推荐）：书签已抓到 JD 文本 → 交给 Crawl4AI 的 LLM 抽取 → 结构化字段
     （这正是 career-ops 里手写 parseJd 的 AI 替代方案，契合"偏 AI 方向"）

================= 用法 =================
  # 离线冒烟（本地假 JD 页，不需要 cookie / 不联网）
  python crawl4ai_jd.py --self-test

  # 真实爬取：把 cookie 粘进 crawl4ai_jd.config.json 后
  python crawl4ai_jd.py --config crawl4ai_jd.config.json

================= 注意 =================
  - BOSS 有 Warlock 风控：无登录态请求返回"请稍候"验证页。
    Crawl4AI 用真实浏览器 + 注入 cookie 才能绕过，这跟书签"借用登录态"是同一原理。
  - 服务端 IP / 浏览器指纹仍可能被限流，批量必须限速（参考书签"温和模式"）。
  - 本脚本只负责"抓取 + 结构化"，落库/推回复用 career-ops 既有链路。
"""

import argparse
import asyncio
import json
import sys

try:
    from pydantic import BaseModel, Field
except ImportError:
    BaseModel = object
    Field = lambda *a, **k: None

from crawl4ai import AsyncWebCrawler, BrowserConfig, CrawlerRunConfig, LLMConfig
from crawl4ai.extraction_strategy import LLMExtractionStrategy


# ---------- 结构化输出的 schema（LLM 抽取的目标字段） ----------
class JobDescription(BaseModel):
    title: str = Field(description="职位名称")
    company: str = Field(description="公司名称")
    city: str = Field(description="城市")
    salary: str = Field(description="薪资范围，如 30-50K")
    education: str = Field(description="学历要求，如 本科")
    experience_years: str = Field(description="工作经验年限要求，如 3-5年")
    skills: list[str] = Field(description="技能/技术栈要求清单")
    responsibilities: list[str] = Field(description="岗位职责要点")
    requirements: list[str] = Field(description="任职要求要点")


# ---------- cookie 工具：把 {name:value} 转成 Crawl4AI 需要的列表 ----------
def build_cookies(cookie_dict: dict, domain: str = "zhipin.com") -> list:
    out = []
    for name, value in (cookie_dict or {}).items():
        if name in ("todo",):
            continue
        out.append({
            "name": name,
            "value": str(value),
            "domain": domain,
            "path": "/",
            "secure": True,
            "httpOnly": False,
        })
    return out


# ---------- 单条 JD 抓取 + 结构化 ----------
async def crawl_jd(url: str, cookies: list = None, llm: dict = None, use_llm: bool = False):
    browser_cfg = BrowserConfig(
        browser_type="chromium",
        headless=True,
        verbose=False,
    )

    # 抽取策略：有 LLM key 且开启 → LLM schema 抽取；否则退化为 Markdown 正文
    extraction_strategy = None
    if use_llm and llm and llm.get("api_token") and llm.get("api_token") != "YOUR_KEY_HERE":
        extraction_strategy = LLMExtractionStrategy(
            llm_config=LLMConfig(provider=llm.get("provider", "openai/gpt-4o"),
                                 api_token=llm["api_token"]),
            schema=JobDescription.model_json_schema(),
            extraction_type="schema",
            instruction=(
                "从 BOSS 直聘岗位详情页中提取结构化信息。"
                "skills 是技能/技术栈清单；responsibilities 是岗位职责；"
                "requirements 是任职要求。如果某项缺失就留空字符串或空列表。"
            ),
        )

    run_cfg = CrawlerRunConfig(
        extraction_strategy=extraction_strategy,
        cookies=cookies or [],
        wait_for="css:.job-sec-text, .detail-text-content",
        markdown_generator=None,  # 用默认 markdown
    )

    async with AsyncWebCrawler(config=browser_cfg) as crawler:
        result = await crawler.arun(url=url, config=run_cfg)

    jd = {}
    if extraction_strategy is not None and result.extracted_content:
        try:
            jd = json.loads(result.extracted_content)
        except Exception:
            jd = {"raw": result.extracted_content}
    # 兜底：至少拿到 markdown 正文
    md = getattr(result, "markdown", None)
    md_text = md.fit_markdown if md and hasattr(md, "fit_markdown") else (md or "")
    jd.setdefault("jd_markdown", md_text)
    jd["url"] = url
    return jd


# ---------- 批量 ----------
async def crawl_many(urls, cookies=None, llm=None, use_llm=False):
    out = []
    for u in urls:
        out.append(await crawl_jd(u, cookies, llm, use_llm))
    return out


# ---------- 离线自测：本地假 JD 页，验证管道打通（不需要 cookie / 不联网） ----------
SELF_TEST_HTML = r"""E:\AI_learning_project\career-ops\app\test_jd_local.html"""

async def self_test():
    print("[self-test] 用本地假 JD 页验证 Crawl4AI 管道（无 cookie / 无网络）…")
    data = await crawl_jd("file:///" + SELF_TEST_HTML.replace("\\", "/"),
                          cookies=[], llm=None, use_llm=False)
    print("[self-test] markdown 长度:", len(data.get("jd_markdown", "")))
    print("[self-test] 摘要:", data.get("jd_markdown", "")[:120].replace("\n", " "))
    print("[self-test] OK — 管道可运行；真实 BOSS 抓取需配置 cookie + use_llm。")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-test", action="store_true", help="用本地假 JD 页离线验证")
    ap.add_argument("--config", default="crawl4ai_jd.config.json", help="配置文件路径")
    args = ap.parse_args()

    if args.self_test:
        asyncio.run(self_test())
        return

    with open(args.config, "r", encoding="utf-8") as f:
        cfg = json.load(f)

    urls = cfg.get("urls", [])
    cookies = build_cookies(cfg.get("cookies", {}))
    llm = cfg.get("llm", {})
    use_llm = bool(cfg.get("use_llm", False))

    data = asyncio.run(crawl_many(urls, cookies, llm, use_llm))
    print(json.dumps(data, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
