# 控制台

控制台是 `apps/web` 的 Vue 3 + naive-ui 应用。它不是一个写死的页面，而是**模板系统**里的一个模板：
构建产物挂在 `/panel/t/default/`，而 `/panel` 只是跳到当前激活的那个模板。

## 为什么从手写面板换掉

老面板是零依赖零构建的：源码里的字符串拼出 HTML/CSS/JS，浏览器直接执行。它的好处是
发布时不需要任何构建步骤；代价是每加一个交互都要自己写 DOM 与状态管理 ——
表格、对话框、下拉、分页、提示全都是手写的一套，`src/panel` 一度有 58 个文件 4771 行，
其中大半是在重新发明组件库。

现在的分法：

| | 老面板 | 现在 |
|---|---|---|
| 渲染 | 手写 DOM 操作 | Vue 3 单文件组件 |
| 组件 | 自己写（表格/弹窗/下拉/分页/提示） | naive-ui |
| 路由 | 手写 hash 路由 | vue-router |
| 请求 | 手写 fetch 封装 | axios + 拦截器 |
| 样式 | 600 行手写 CSS | 框架主题 |

## 登录

首次启动时容器日志里会打一段边框横幅，里面是登录密钥：

```text
=========================================================================
  面板登录密钥（只显示这一次，请立刻保存）

      <你的密钥>

  面板地址： http://<本机地址>:8800/panel
=========================================================================
```

密钥在登录时 POST 一次（`POST /api/session`），服务端回一个 **HttpOnly Cookie 票据**；
之后浏览器只带 Cookie —— JS 从头到尾碰不到票据，localStorage 里也没有任何密钥可偷。
（**不放 URL** —— URL 会进浏览器历史、Referer 和服务端日志）。

忘了密钥：在「设置」里重置，或删掉 `data/admin-key.json` 重启重新派发。

## 页面

| 页面 | 内容 |
|---|---|
| 概览 | 号池统计、守卫与隐写策略、令牌巡检健康度 |
| 号池 | 账号增删改查、查用量、刷新凭证、重新授权、恢复与重置 |
| API Key | 签发、编辑、换密钥、配额与白名单 |
| 请求日志 | 每次转发的结果，可按结果/模型/账号筛选 |
| 运行日志 | 网关自身的日志，按级别与关键字筛 |
| 设置 | 守卫、隐写、请求 ID、日志保留、管理员密钥、模型目录 |

## 接口

前端只跟 `/api/*` 的 REST 接口打交道。这层是门面，
把路径与动词翻译成 core 内部的 action 名 —— 见 `docs/architecture.md` 的「管理接口的两层」。

```text
GET    /api/overview                    概览
GET    /api/accounts                    账号列表
POST   /api/accounts                    建号（body: kind / secret / label）
PATCH  /api/accounts/:id                改备注名
DELETE /api/accounts/:id                删号
POST   /api/accounts/:id/usage          查这一个号的额度
POST   /api/accounts/:id/refresh        拉档案 + 查额度
POST   /api/accounts/:id/token          用 refresh_token 换令牌
POST   /api/accounts/:id/revive         清掉额度封印
POST   /api/accounts/:id/reset          清冷却与错误计数
POST   /api/accounts/usage              全部查额度（body: {all:true}）
POST   /api/accounts/token              全部换令牌（body: {all:true}）
GET    /api/keys                         Key 列表
POST   /api/keys                         签发（响应里带一次性明文）
PATCH  /api/keys/:id                     改配置
POST   /api/keys/:id/reset               只换明文，配置不动
DELETE /api/keys/:id                     删 Key
GET    /api/logs/requests                请求日志（limit/offset/outcome/search）
GET    /api/logs/runtime                 运行日志（limit/offset/level/search）
POST   /api/logs/prune                   手动清理
GET    /api/settings                     读设置
POST   /api/settings                     写设置
GET    /api/models                       模型目录状态
POST   /api/models/refresh               从上游重拉目录
POST   /api/models/limits                读模型上下文上限
POST   /api/models/limits/read           同上（另一个入口）
POST   /api/models/disable               隐藏模型
GET    /api/admin/key                    登录密钥信息
POST   /api/admin/key/reset              重置登录密钥
POST   /api/oauth/start                  开始授权
POST   /api/oauth/finish                 完成授权
POST   /api/oauth/relogin/start          开始重新授权
POST   /api/oauth/relogin/finish         完成重新授权
GET    /api/accounts/token-state         令牌巡检状态
GET    /api/accounts/export              导出号池
POST   /api/net/ipcheck                  出口自检
```

响应用两种信封：

- 绝大多数是 `{ ok: true, data: ... }`
- `/api/logs/requests` 与 `/api/logs/runtime` 是 `{ ok, rows, total }`（分页信息摊在顶层）

## 开发

```bash
# 后端（8800）
cd apps/api && PORT=8800 ADMIN_TOKEN=dev IP_CHECK=off \
  node --experimental-strip-types src/server.ts

# 前端（5174，/api 自动代理到 8800）
cd apps/web && npm run dev
```

改完前端要 `npm -w @claudegate/web run build` 才会进 `apps/web/dist`，
Fastify 只在下发时读那个目录。

> Windows 上如果构建报 `vite:esbuild-transpile remove ... Access is denied`，
> 是火绒拦了 %TEMP%。把 TEMP/TMP 指到项目内的 `.tmp/` 即可。

## 缓存

| 资源 | 缓存 |
|---|---|
| `/panel`（302 跳转） | `no-store` |
| `/panel/t/<id>/`（外壳 HTML） | `no-store` |
| `/panel/t/<id>/assets/*`（文件名带内容指纹） | `immutable, max-age=31536000` |

## 模板系统

控制台的前端是**可整套替换**的。后端只认「一个目录」：

| | |
|---|---|
| 挂载点 | `/panel/t/<id>/` |
| 必需文件 | `index.html` |
| 可选 | `manifest.json`（name / version / description / author） |
| 内置 | `default`，来自镜像里的 `apps/web/dist`，删不掉 |
| 用户 | `DATA_DIR/templates/<id>/`，丢进去就生效，不用重启 |

能这么挂的前提是产物用**相对资源路径 + hash 路由**：Vite 里 `base: "./"`，资源就相对当前文档解析，路由不碰 pathname。于是同一份产物放在哪个目录都能跑。

接口：

```text
GET    /api/templates                有哪些模板、来源、版本、当前激活哪个
POST   /api/templates/:id/activate   切过去（写进 settings 的 activeTemplate）
DELETE /api/templates/:id            注销（删目录；内置的、正在用的都不许删）
GET    /api/templates/:id/manifest   模板自述文件
```

控制台的「模板」页就是这三个接口的界面。

## 多语言

三种语言相关的东西收在 `apps/web/src/i18n/` 一处，加语言 = 加一个词条文件：

- `vue-i18n` 的词条（`zh-CN.ts` / `en-US.ts`）
- naive-ui 自己的组件文案（分页、空状态、日期选择器…）
- `<html lang>`

当前语言存在 `localStorage.cg_locale`，没存过就按浏览器 `navigator.language` 猜。
切换入口在右上角。

## 加载反馈

三处反馈共用 `api/client.ts` 里的同一份 `requestState`（axios 拦截器维护）：

| 位置 | 组件 | 数据源 |
|---|---|---|
| 页面顶部横条 | `TopProgress.vue`（naive-ui `useLoadingBar`） | 路由切换 + 在途请求数；出错时变红 |
| 页面标题下细条 | `RequestBar.vue` 经 `PageHeader` 传入 | 该页 `useAsync` 的 loading |
| 右上角转圈 | `RequestIndicator.vue` | 在途请求数，悬停看是哪个请求 |

> 页内那条进度条的百分比是**按经过时间推的**，不是真实字节进度 —— JSON 响应拿不到总长度，
> nprogress 这类库也是这么做的。它表达的是「还没完」，所以停在 90% 附近，真结束才补到 100。

按钮级 loading 用 `useAction()` 的键：每个操作一个键，绑到按钮的 `:loading=` 上，
互不干扰（号池页同时点三个「查用量」，三个按钮各转各的）。
同一个按钮上的其它操作会 `:disabled` 掉，避免重复提交。

返回值是 `{ ok, value }` 而不是 `value | null`：早先版本失败与「成功但返回 null」都是 null，
调用方分不开，按钮 loading 也就在错的时机收掉。

## 演示模式

只想看界面的话：

```bash
npm run demo
```

起一个只带假数据的实例（7 个各种状态的账号、3 个 Key、60 条请求日志），
默认 `http://127.0.0.1:8088/panel`，密钥 `demo-panel-key`。
**不连上游**，别挂公网。数据在 `.demo-data/`，删掉就是重来。

## URL 里没有 #

路由用 history 模式，地址是真正的路径（`/panel/t/default/accounts`）。
深链刷新时服务端会把外壳回下去，并注入 `<base href="<挂载点>/">`，
所以相对资源路径在任何深度的 URL 下都解析到挂载点 —— 这也是模板能挂到任意目录的前提。
