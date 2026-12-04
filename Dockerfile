# syntax=docker/dockerfile:1

# 用 Bun 跑，不是因为它快，是因为它的 TLS 是 BoringSSL —— 出站 ClientHello
# 与真 Claude Code 同源。Node 的 OpenSSL 在密码套件、曲线、点格式上都对不齐。
# 详见 docs/fingerprint.md 的 TLS 一节。
#
# 入口在 apps/api/src/server.ts（Fastify）。Bun 直接跑 TS，不需要编译产物 ——
# 类型检查在 CI 里做（bunx tsc --noEmit），镜像里只留源码与生产依赖。

FROM oven/bun:1-alpine

ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=8800 \
    HOST=0.0.0.0 \
    LOG_LEVEL=info

WORKDIR /app

# 依赖清单单独一层，改代码不必重装依赖。
# 工作区要三个 package.json 都在位，bun install 才认得出 workspace。
COPY package.json package-lock.json ./
COPY packages/core/package.json ./packages/core/package.json
COPY apps/api/package.json ./apps/api/package.json
RUN bun install --production

# 源码
COPY packages/core/src ./packages/core/src
COPY apps/api/src ./apps/api/src

RUN mkdir -p /data && chown -R bun:bun /data

USER bun

EXPOSE 8800
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:'+(process.env.PORT||8800)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["bun", "apps/api/src/server.ts"]
