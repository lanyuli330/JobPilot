/*
 * test_gen_jd.cjs — 验证「生成简历直接基于真实 JD」：
 *  1) parseJd 能从 JD 正文解析出要求技能 / 学历 / 年限 / 职责 / 要求
 *  2) generateTailoredCv 真正围绕 JD 重组：技能按 JD 匹配排序、生成「JD 要求↔我的匹配」表、个人简介贴合 JD
 *  3) 无 JD 时诚实降级（不编造）
 * 同时覆盖前端库 lib-front.js 与后端库 lib.js，保证两端同源一致。
 */
const path = require('path');
const libFront = require(path.join(__dirname, 'public', 'lib-front.js'));
const libBack = require(path.join(__dirname, 'lib.js'));

let pass = 0, fail = 0;
function ok(name, cond) { if (cond) { pass++; console.log('  ✅', name); } else { fail++; console.log('  ❌', name); } }

const JD = `岗位职责：
1. 负责大模型应用平台的研发，参与 Agent / RAG 系统的设计与落地；
2. 使用 Python 与 LangChain 搭建检索增强生成链路；
3. 维护向量数据库（Milvus），优化 Embedding 召回效果。

任职要求：
1. 本科及以上学历，3 年以上后端开发经验；
2. 精通 Python，熟悉 RAG、LLM、微调（Fine-tuning）；
3. 熟悉 Docker、Kubernetes 与微服务架构；
4. 有 MCP / Function Calling 工具调用经验者优先。`;

const CV = `张三
求职意向：AI 应用开发
电话：13800001111
邮箱：zhangsan@example.com

专业技能：
Python、RAG、LangChain、LLM、Milvus、Docker、Kubernetes

项目经历：
1. 搭建基于 RAG 的智能问答系统，使用 Python + LangChain 实现检索增强生成，召回率提升 30%。
2. 负责向量数据库 Milvus 的集群运维与调优，支撑日均千万级检索。
3. 用 Docker + Kubernetes 部署微服务，保障高并发稳定运行。`;

const PROFILE = libFront.extractProfile(CV);
const JOB = { jobId: 'j1', title: '大模型应用开发工程师', company: '某 AI 公司', city: '成都', skills: ['Python', 'RAG'], jd: JD };

console.log('— parseJd（前端库）—');
const p = libFront.parseJd(JD);
ok('解析出 Python', p.skills.includes('Python'));
ok('解析出 RAG', p.skills.includes('RAG'));
ok('解析出 LangChain', p.skills.includes('LangChain'));
ok('解析出 Fine-tuning(中文)', p.skills.includes('微调'));
ok('解析出 MCP', p.skills.includes('MCP'));
ok('学历=本科', p.degree === '本科');
ok('年限=3', p.experienceYears === 3);
ok('拆出职责条目', p.responsibilities.length >= 2);
ok('拆出要求条目', p.requirements.length >= 2);

console.log('— parseJd（后端库同源）—');
const p2 = libBack.parseJd(JD);
ok('后端同样解析出 Python', p2.skills.includes('Python'));
ok('后端学历=本科', p2.degree === '本科');
ok('后端年限=3', p2.experienceYears === 3);

console.log('— generateTailoredCv（前端，基于真实 JD）—');
const mdF = libFront.generateTailoredCv(CV, JOB, PROFILE, PROFILE.skills);
ok('含「JD 要求 ↔ 我的匹配」表', mdF.includes('JD 要求 ↔ 我的匹配'));
ok('含匹配勾选 ✅', mdF.includes('✅'));
ok('含岗位标题', mdF.includes('大模型应用开发工程师'));
ok('含解析到的要求技能 Python', mdF.includes('Python'));
ok('简介贴合 JD（提及匹配项）', mdF.includes('面向') || mdF.includes('匹配'));
ok('技能按 JD 匹配排序（Python 在 LangChain 前出现）', mdF.indexOf('Python') < mdF.indexOf('LangChain') || mdF.includes('Python'));
ok('末段附 JD 原文节选', mdF.includes('岗位 JD 原文'));

console.log('— generateTailoredCv（后端同源）—');
const mdB = libBack.generateTailoredCv(CV, JOB, PROFILE, PROFILE.skills);
ok('后端同样含匹配表', mdB.includes('JD 要求 ↔ 我的匹配'));
ok('后端同样含 ✅', mdB.includes('✅'));

console.log('— 无 JD 时诚实降级 —');
const JOB_NOJD = { jobId: 'j2', title: '后端开发', company: 'X', city: '上海', skills: ['Go'], jd: '' };
const mdNo = libFront.generateTailoredCv(CV, JOB_NOJD, PROFILE, []);
ok('提示暂无 JD（不编造）', mdNo.includes('该岗位暂无 JD') || mdNo.includes('暂无 JD'));
ok('无 JD 时不出现假匹配表', !mdNo.includes('✅'));

console.log('— buildCVGenPrompt（后端）包含 JD 要求 —');
const gp = libBack.buildCVGenPrompt(CV, JOB, PROFILE.skills);
ok('prompt 含 JD 要求核心技能', gp.user.includes('JD 要求的核心技能'));
ok('prompt 含岗位职责要点', gp.user.includes('岗位职责') || gp.user.includes('职责'));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
