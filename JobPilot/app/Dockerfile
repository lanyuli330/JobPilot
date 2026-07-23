# career-ops 求职助手网站 · 轻量镜像（零依赖，仅 Node 内置模块）
FROM node:18-alpine

WORKDIR /app

# 只拷后端与前端（不拷 career-ops 其余内容，保持镜像精简）
COPY package.json server.js ./
COPY public ./public

# 持久化数据卷：爬到的岗位与生成的简历存这里
RUN mkdir -p data/jds
VOLUME ["/app/data"]

ENV PORT=3000
EXPOSE 3000

CMD ["node", "server.js"]
