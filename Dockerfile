# syntax=docker/dockerfile:1

# 用 Bun 跑，不是因为它快，是因为它的 TLS 是 BoringSSL —— 出站 ClientHello
# 与真 Claude Code 同源。Node 的 OpenSSL 在密码套件、曲线、点格式上都对不齐。
# 详见 docs/fingerprint.md 的 TLS 一节。
#
# 三阶段：
#   deps    装全量依赖（前端构建要用 vite/vue-tsc）
#   web     Vue 产物
#   runtime 只装生产依赖 + 源码 + 前端产物
#
# 入口是 apps/api/src/server.ts（Fastify）。Bun 直接跑 TS，不做 tsc 产物 ——
# 类型检查在 CI 里做（tsc --noEmit / vue-tsc），镜像里只留能跑的东西。

# ---------- 依赖 ----------
FROM oven/bun:1-alpine AS deps
WORKDIR /app
# 工作区要三个 package.json 都在位，bun install 才认得出 workspace
COPY package.json package-lock.json ./
COPY packages/core/package.json ./packages/core/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN bun install

# ---------- 控制台前端 ----------
FROM oven/bun:1-alpine AS web
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY apps/web ./apps/web
# 构建链已迁到 webpack（vite 移除）。bunx webpack --mode production。
# ts-loader 编译 TS 慢于 vite 的 esbuild，镜像构建时间会多一点，可接受。
RUN cd apps/web && bunx webpack --mode production

# ---------- 运行时 ----------
FROM oven/bun:1-alpine AS runtime

ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=8800 \
    HOST=0.0.0.0 \
    LOG_LEVEL=info

WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/core/package.json ./packages/core/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
# 只要生产依赖：fastify / @fastify/static / core 本体
RUN bun install --production

COPY packages/core/src ./packages/core/src
# 价目表：CI 打包前会把 pricing 分支上的最新 json 覆盖到这里（见 docker.yml）。
# 覆盖不到就用仓库里的基线快照 —— 总之镜像里一定有一份完整的价目表。
COPY pricing ./pricing
COPY apps/api/src ./apps/api/src
# 前端产物由上面的 web 阶段产出，运行时不需要 node_modules 里的 vite/vue
COPY --from=web /app/apps/web/dist ./apps/web/dist

# 只有「面板里会读到的」文档进镜像（另外十几份是内部调研/风险笔记，没必要也不该跟着发布）。
# 面板「文件」页的 docs 根默认就是 <cwd>/docs。
COPY docs/templates.md docs/panel.md docs/configuration.md ./docs/

# 面板要显示「镜像里的价格是什么时候的」，所以把 asOf 单独抄一份
RUN bun -e "import fs from 'node:fs'; const t = JSON.parse(fs.readFileSync('pricing/latest.json','utf8')); fs.writeFileSync('pricing/META.json', JSON.stringify({ asOf: t.asOf, sourceUrl: t.sourceUrl, sourceHash: t.sourceHash, models: t.models.length, bundledAt: new Date().toISOString() }));"
# 构建期就断言，省得部署完才发现文档页是空的
RUN test -f ./docs/templates.md && test -f ./docs/panel.md && test ! -f ./docs/risks.md

RUN mkdir -p /data && chown -R bun:bun /data

USER bun

EXPOSE 8800
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:'+(process.env.PORT||8800)+'/api/hello').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["bun", "apps/api/src/server.ts"]
