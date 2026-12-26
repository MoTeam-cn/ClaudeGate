# 整改方案：Fastify 骨架 + naive-ui 前端

> 状态：**已完成（2026-12-04）**。四个 Phase 全部落地并合并 main，方案 A（数据面也走 Fastify）已验证可行。
> 本文保留为决策记录：当时怎么判断的、哪些风险真的出现了、哪些没出现。实测结果见文末「回填」。

---

## 0. 先回答三个问题

| # | 问题 | 我的判断 | 影响 |
|---|---|---|---|
| Q1 | 「fastily」是 **Fastify** 吗？ | 按 Fastify 理解 | 押错 = 后端整个白写一遍 |
| Q2 | 数据面（/v1/messages 那条转发链）也要进 Fastify 吗？ | **建议不要**，理由见 §4.1 | 影响 Phase 2 的工作量与风险 |
| Q3 | 接受「放弃零依赖 + 引入构建产物」吗？ | 需要你点头 | 这是本项目最独特的两条性质，换掉就回不去了 |

Q3 单独说一句：现在这个仓库 `dependencies: {}`，运行时**一个第三方包都没有**；面板是 `String.raw` 拼出来的浏览器脚本，改一行直接生效。
换成 Fastify + Vue + naive-ui + Vite 之后：后端大概 30 个包，前端 700–1000 个包，镜像要先跑去构建产物。
**这不是好坏问题，是取舍**——但既然你说了「我只看效果」，我按你要的做，只是把这个代价先摆在这儿。

---

## 1. 核实结果（实测）

> **这一节的数字全部是「动工前」的基线快照**，原样保留用于对照（34 个 action、163 条断言…）。
> 当前的实际状态见文末[回填 · 阶段结果](#阶段结果)。

### 1.1 代码规模

| 项 | 数值 |
|---|---|
| `src/` TypeScript 文件 | **148** |
| `src/` 总行数 | **15,848** |
| 其中面板（`src/panel/**`） | **4,829 行 / 58 文件** |
| 最大单文件 | `src/server.ts` 293 行（全仓无超过 300 行的文件） |
| 运行时依赖 | **0** |
| 开发依赖 | `@types/node`、`typescript` 两个 |

### 1.2 对外接口

| 项 | 数值 | 说明 |
|---|---|---|
| HTTP 路由 | **14 条显式公开 + 2 条面板资源 + 4 条受保护** | 面板资源由 `PANEL_ASSETS` 派生 |
| 受保护路由 | 4 条 | `/v1/messages`、`/v1/messages/count_tokens`、`/v1/chat/completions`、`/v1/models` |
| 面板资源 | 2 条 | `/panel/assets/*` 派生 |
| 面板 action | **34 个** | 全挤在 `/panel/api?action=xxx` 这一个端点上（动工前；现为 37 条 REST 管理接口） |
| SP 侧还有 | `/`、`/login`、`/callback`、`/login/manual`、`/token`、`/healthz`、`/oauth/token`、`/logout`、`/favicon.ico`、`/api/hello`、`/panel`、`/panel/api`、`/panel/assets/*` | |

面板 action 全名单（34 个，改 REST 时一个都不能漏）：

```
account.batch        account.create       account.delete       account.export
account.refresh      account.reset        account.revive       account.token
account.update       account.usage        accounts             admin.keyinfo
admin.keyreset       key.create           key.delete           key.reset
key.update           keys                 logs.prune           logs.requests
logs.runtime         models.disable       models.limits        models.limits.save
models.refresh       models.status        net.ipcheck          oauth.finish
oauth.relogin.finish oauth.relogin.start  oauth.start          overview
settings             settings.save
```

### 1.3 门禁基线（动工前必须原样保留）

| 门禁 | 当前状态 |
|---|---|
| `npm run typecheck` | 0 error |
| `npm test`（24 个测试文件） | **163 项断言全绿** |
| Docker 构建 | 成功，两阶段（`oven/bun:1-alpine`） |
| CI | 3 个 job：node24 test / **bun test** / docker 真构建+健康检查 |

### 1.4 本机环境

| 项 | 版本 | 备注 |
|---|---|---|
| Node | v24.14.1 | 够（Fastify 5 要 >= 20） |
| npm | 11.19.0 | |
| pnpm | 11.23.0 | 可用，monorepo 可以用 |
| **Bun** | **未安装** | **关键**：本地无法验证 Fastify-on-Bun，只能靠 CI |
| npm registry | 可达 | fastify 5.12.8 / vue 3.5.47 / naive-ui 2.45.3 都能查到 |

---

## 2. 三条红线（破了就不是这个项目了）

### 红线 1：出站 TLS 必须仍然是 BoringSSL（即必须跑在 Bun 上）

Dockerfile 里的原文引用：

> 用 Bun 跑，不是因为它快，是因为它的 TLS 是 BoringSSL —— 出站 ClientHello 与真 Claude Code 同源。
> Node 的 OpenSSL 在密码套件、曲线、点格式上都对不齐。

**这是整个项目存在的理由。** 任何后端改造只要威胁到「跑在 Bun 上」，就必须停下来重新评估。

### 红线 2：代理失效不允许回退直连

用户原话：「如果代理失效连不上不要回退直连。那就纯吃饱了。」

现在的实现是 `src/net/request.ts` 用 `node:http` / `node:https` 走 `cfg.agent`，
**刻意替掉了全局 fetch**——因为 fetch 走 undici，不认自建 Agent，会绕开代理。
改造时这条必须原样保住：OAuth 兑换、令牌刷新、用量查询全在墙外，一条绕过去就露 IP。

### 红线 3：指纹与守卫逻辑一行不动

这些是逆向 Claude Code 抠出来的，重写等于重新逆向一遍，收益为负：

```
src/fingerprint/**      头集合、归因头、JA3 相关
src/upstream/**         上游请求构造、头注入、编码、流式
src/security/**         隐写检测、身份行校验
src/userid.ts           metadata.user_id 构造
src/net/**              出站代理（SOCKS5 / CONNECT / 直连）
```

---

## 3. 目标结构

```
claude-gateway/
├── apps/
│   ├── api/                      Fastify 应用
│   │   ├── src/
│   │   │   ├── app.ts            建实例、注册插件、挂路由
│   │   │   ├── plugins/          db / adminAuth / errorHandler / requestLog
│   │   │   ├── routes/
│   │   │   │   ├── data/         /v1/messages 等（薄适配层，见 §4.1）
│   │   │   │   ├── admin/        面板 REST（34 个 action 重组）
│   │   │   │   └── public/       /login /callback /healthz /oauth/token
│   │   │   └── server.ts         启动入口
│   │   ├── package.json
│   │   └── tsconfig.json
│   └── web/                      Vue 3 + Vite + naive-ui
│       ├── src/
│       │   ├── main.ts
│       │   ├── App.vue
│       │   ├── router/
│       │   ├── views/            Overview / Accounts / Keys / ReqLogs / RtLogs / Settings / Login
│       │   ├── api/              axios 封装 + 类型
│       │   ├── stores/           pinia
│       │   └── components/
│       ├── index.html
│       ├── vite.config.ts
│       └── package.json
├── packages/
│   └── core/                     现在的 src/（除 panel 外）原样搬进来
│       ├── src/                  不改逻辑，只改 import 路径
│       └── package.json
├── pnpm-workspace.yaml
├── package.json                  根：脚本编排
├── Dockerfile                    三阶段
└── .github/workflows/
```

**`packages/core` 是整个方案的关键保险**：90 个非面板文件、11,019 行，逻辑一行不改，只改相对路径。
这样 Phase 2/3 无论怎么折腾，指纹、代理、号池、守卫这些真正难的东西都冻住了。

---

## 4. 风险清单

### 4.1 【致命】Fastify 能不能跑在 Bun 上

**这是整个方案唯一可能直接否掉它的风险。**

- Fastify 建在 `node:http` 之上，Bun 有 node:http 兼容层，但**不是 100% 等价**。
- 本项目 Docker 里跑的是 Bun。如果 Fastify 在 Bun 上起不来、或者 hijack/流式/keep-alive 有偏差，红线 1 就断了。
- 我**没有**验证过这一点，本机也没装 Bun —— 所以这必须是第一个动作，不能留到后面。

**数据面（`/v1/*`）建议不做 Fastify 化**，理由是它需要：

| 需求 | 为什么要 | Fastify 化之后的风险 |
|---|---|---|
| `reply.hijack()` 拿原始 `res` | SSE 真流式，不允许缓冲 | Fastify 默认会管生命周期，写错就是整段缓冲 |
| 精确控制响应头顺序与大小写 | 上游头要原样回，不然客户端行为会变 | Fastify 会加自己的 `x-*` 头 |
| 裸 `IncomingMessage` 做 TLS socket 信息 | JA3/连接信息 | 拿不到原始 socket |

所以建议：**数据面保留现有 `(req, res)` 处理器，用 Fastify 挂一个 catch-all 进 hijack**；
**面板/管理面用标准 Fastify 路由**（JSON 为主，能吃 schema 校验和类型推导的红利）。
这样既满足「后端是 Fastify 框架」，又不拿指纹去冒险。

> 如果你要求数据面也 100% Fastify 风格，我可以做，但需要额外 1–2 天并且要逐条比对响应头，我会单独立项。

### 4.2 【高】依赖体量

| 阶段 | 包数量级 |
|---|---|
| 现在 | **0** |
| 后端（fastify 核心 + 3 个插件） | ~30 |
| 前端（vue/router/pinia/vite/naive-ui/axios） | 700–1000 |

镜像会从 ~60MB（纯 Bun + 编译产物）涨到 ~150MB 量级。**可以接受，但要知道。**

### 4.3 【高】流式转发被缓冲

`/v1/messages` 是 SSE。`src/upstream/stream.ts`（232 行）现在是直接 pipe 原始 res。
Fastify 里必须显式 `reply.hijack()` 并直接用 `reply.raw`，否则会被 Fastify 的完成钩子抢走。
**验收手段**：`test/stream.test.ts` 必须仍然全绿，并且用 curl 实测首字节延迟 < 1s。

### 4.4 【中】34 个 action 改 REST 时契约漂移

前端整个重写，等于没有客户端兜底。改错一个字段名，只有点到那一页才发现。

**处理**：Phase 2 开工前先做**契约快照**——对 34 个 action 各录一份「请求 → 响应 JSON」，
改成 REST 后逐条比对字段名与结构。这是唯一能在没有前端的前提下保证不飘的办法。

### 4.5 【中】现有测试有一批是扫面板源码的

`test/panel.test.ts` 直接读 `src/panel/**` 的源字符串（断言 34 个 action 都在、字段名对得上）。
面板迁走后这批断言必须重写，不能直接删——它们现在挡着「action 漏实现」这类事故。

**处理**：迁走时把「扫源码」换成「打真实接口」，覆盖面反而更强。

### 4.6 【低】开发期端口与热更新

Vite dev server 默认 5173，需要 proxy 到 Fastify 的 8800。生产由 Fastify 的 `@fastify/static` 供 `apps/web/dist`。

---

## 5. 分阶段实施

每个阶段都有**退出条件**，不达标不进下一阶段。

### Phase 0 · Fastify-on-Bun 验证（0.5 天）**—— 不通过就停**

做最小的验证工程，只回答一个问题：**Fastify 在 Bun 上能不能跑，且能不能 hijack 流式。**

- 装 fastify，起一个 `/healthz` + 一个 `/stream`（hijack + 每 100ms 写一段）
- 在 **CI 的 bun job** 里跑（本机没 Bun，这是唯一可靠环境）
- 同时验证：keep-alive 复用、`headersTimeout`、大 body（10MB）不被吞

**退出条件**：CI bun job 全绿 + 流式首字节 < 1s。
**不通过**：回到原生 `node:http` 路由层（保留 20 条路由表结构），只做前端改造。

### Phase 1 · monorepo 骨架（1 天）

- pnpm workspace：`apps/api`、`apps/web`、`packages/core`
- **`src/` 除 `src/panel/**` 外整体挪进 `packages/core/src/`**，只改 import
- 老的 `src/` 保留为 `legacy/`，直到 Phase 4 再删（保证随时可回滚）

**退出条件**：`packages/core` 的 163 项断言全绿；`docker build` 仍成功。
这一阶段**零行为变化**，纯粹搬目录。

### Phase 2 · Fastify 路由层（2–3 天）

- `apps/api/src/app.ts` 建实例 + 5 个插件（db / adminAuth / errorHandler / requestLog / static）
- 数据面 4 条：catch-all + hijack，转发现有处理器
- 公开面 14 条 + 面板资源：逐条搬
- 面板 34 个 action → 约 25 条 REST 路由（同资源合并：`GET/POST <PANEL_PATH>/api/accounts`、`POST <PANEL_PATH>/api/accounts/:id/relogin`、`DELETE <PANEL_PATH>/api/accounts/:id` …）
- 契约快照比对

**退出条件**：契约快照 100% 一致；163 项断言全绿；Bun job 全绿；CI docker job 健康检查通过。

### Phase 3 · naive-ui 前端（3–5 天）

6 个页面 + 登录：

| 页面 | 内容 | 复杂度 |
|---|---|---|
| 登录 | 管理员密钥，存 localStorage | 低 |
| 概览 | 号池状态卡、累计统计、策略、巡检状态 | 低 |
| 号池 | 表格（用量/指纹/操作列）、添加账号、OAuth 授权、重新授权、批量操作 | **高**（现有 3 个文件 468 行） |
| API Key | 表格 + 配额设置 | 中 |
| 请求日志 | 过滤 + 分页 + 详情 | 中 |
| 运行日志 | 实时流 | 中 |
| 设置 | 守卫/隐写/上下文/出站/模型禁用 | 中 |

naive-ui 对应关系：

| 现有手写件 | naive-ui 组件 |
|---|---|
| `web/table.ts`（273 行） | `n-data-table` |
| `web/dialog.ts` | `n-modal` / `useDialog` |
| `web/toast.ts` | `useMessage` |
| `web/select.ts`（136 行） | `n-select` |
| `web/tooltip.ts`（115 行） | `n-tooltip` |
| `web/pager.ts` | `n-pagination` |
| `web/inline-edit.ts` | `n-input` |
| `web/menu.ts` | `n-dropdown` |
| `styles/**`（约 600 行） | 全部丢弃 |

**退出条件**：Playwright 走完 7 个页面 + 关键操作（加号 / 重新授权 / 刷新凭证 / 建 Key / 改设置），控制台 0 错误。

### Phase 4 · 收尾（1 天）

- 删 `legacy/`、删 `src/panel/**`
- Dockerfile 三阶段：`web-build`（vite build）→ `api-build`（tsc）→ `runtime`（Bun + dist + web/dist）
- CI 加 `web` job（typecheck + build）
- 文档：`docs/panel.md` 重写、`docs/architecture.md` 更新、README 截图换新

**总计约 8–11 个工作日。**

---

## 6. 备选方案对比

| 方案 | 工作量 | Bun/TLS 风险 | 后端诉求 | 面板效果 |
|---|---|---|---|---|
| **A. 全换 Fastify + naive-ui**（你要的） | 8–11 天 | 需 Phase 0 验证 | 满足 | 全新 |
| **B. 只换前端**（naive-ui，后端不动） | 3–5 天 | **零风险** | 不满足 | 全新 |
| **C. Fastify 只管面板，数据面留原生** | 5–7 天 | 低 | 部分满足 | 全新 |

我推荐 **C**，你说的 **A** 我也能做。差别就在 §4.1 那一节：
数据面走不走 Fastify，是「框架统一」和「指纹安全」之间的取舍。

如果你就是想让整个后端看起来是一套 Fastify 代码，选 A 没问题 —— 只要 Phase 0 过了，风险是可控的。

---

## 7. 现在就能定的三件事

回我这三个，我就开工：

1. **「fastily」= Fastify？**（是 / 不是，是什么）
2. **选 A 还是 C？**（A = 数据面也进 Fastify；C = 只有面板进，数据面留原生）
3. **pnpm workspaces 可以吗？**（本机 pnpm 11.23.0 在；如果你更习惯 npm workspaces 也完全可以）

另外补一句：**Q3（放弃零依赖）我按「可以」处理**，因为你要 naive-ui，这条已经绕不过去了。
如果你其实想保住零依赖，那就只能选手写 CSS 方案，naive-ui 得放弃 —— 这也要你说一句。

---

## 回填：落地之后回头看

### 阶段结果

| Phase | 内容 | 结果 |
|---|---|---|
| 0 | Fastify-on-Bun 的 hijack / 大 body / 并发验证 | **通过**。16 条断言 Node 与 Bun 双绿 |
| 1 | npm workspaces 化 | **通过**。core 搬进 packages/core，163 个文件相对引用一个没改 |
| 2 | Fastify 接管路由，core 退成运行时 | **通过**。端到端断言起步 21 条，现为 **60 条** |
| 3 | 控制台 REST + Vue/naive-ui 前端 | **通过**。管理接口 **37 条**、页面 **8 个**（登录 + 7 个业务页） |
| 4 | 删旧面板、三阶段 Dockerfile、文档 | **通过** |

### R1（Fastify-on-Bun 是致命风险）—— 没出现

方案里最担心的就是这个：Fastify 在 Bun 上跑不起来就等于整个方案作废。
实测 `apps/api/spike.ts` 在 `oven/bun:1-alpine` 上 16 条全过，包括 hijack 之后
的 SSE 真流式（首字节 < 1s、分段到达）与 10MB body。这条风险可以划掉。

### 真的踩到的坑（方案里没预料到的）

| 坑 | 现象 | 解法 |
|---|---|---|
| 内置 JSON 解析器抢 body | 只注册 `*` 解析器不够，`application/json` 更具体会先吃掉 body 并做校验，非 JSON 直接 400 | 先 `removeAllContentTypeParsers()` 再注册 `*` |
| HEAD 路由撞车 | core 路由表里 GET 与 HEAD `/api/hello` 是两条独立路由，Fastify 默认会给 GET 补一条 HEAD | `exposeHeadRoutes: false` |
| 同一路径同动词冲突 | `models.limits` 与 `models.limits.save` 在 core 里都是 POST | 路径拆成 `<PANEL_PATH>/api/models/limits/read` 与 `<PANEL_PATH>/api/models/limits` |
| 处理器自己会读 body | REST 适配层先把流读了，再交给 core 就只剩空串 | 读完重新包一条 `Readable` 当 req 传进去 |

### 代价（方案里说过的，确实付了）

- 镜像不再是「零依赖 + 零构建产物」：现在是 fastify + @fastify/static + 一份 Vite 产物
- 主 chunk 1.6MB（gzip 450KB），因为 naive-ui 全量注册；换来的是视图里直接用 `<n-xxx>` 不必逐个 import
- Windows 本机构建会被火绒拦 %TEMP%，需要把 TEMP 指到项目内

### 落地之后的演进（2026-12）

方案里没写、后来陆续补上的东西：

- 管理接口 `admin.ts` 一张表 **37 条**（`<PANEL_PATH>/api/accounts|keys|logs|models|settings|oauth|admin|net`），
  另有会话 3 条、模板 5 条、更新检查 1 条、`<PANEL_PATH>/api/panel/info`
- 页面 **8 个**：登录、概览、号池、请求日志、运行日志、Key、模板、设置
- 断言：core **1206**、api **60**、web **17**、spike **16**，三处 `tsc --noEmit` 全 0
- 表现层最后整体对齐 codex-gateway 的设计系统（`styles/base.css` 与 `scrollbar.css` 原样搬过来）
- 新增 `GET <PANEL_PATH>/api/update`：查 GitHub Releases 提示新版；配 `.github/workflows/release.yml`，
  推 `v*` tag 自动建 Release

**红线依旧成立**：`packages/core` 在 `abef7e1` 之后一个字节没动，
转发、指纹、隐写、守卫逻辑与搬家前逐字相同。

### 收益

- 路由、404、静态资源、缓存头都交给框架，core 只剩业务
- 控制台从 58 个文件 4771 行手写 DOM 变成 8 个 Vue 页面（登录 + 7 个业务页）+ 37 条管理接口
- 管理接口的处理器只写一份，REST 与 action 两个门面共用
