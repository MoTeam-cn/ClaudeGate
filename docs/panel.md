# 控制台

控制台是 `apps/web` 的 Vue 3 + naive-ui 应用，同时它自己就是**模板系统**里的一个模板：
构建产物挂在 `<PANEL_PATH>/`（默认 `/panel/`）。**所有模板共用这一个地址**，
用哪一个由后端设置决定，URL 里不出现模板 id。

> 控制台 API 跟着面板路径走：面板是 `/x9k2m/`，API 就是 `/x9k2m/api/session`。
> 下文写 `/api/…` 的地址都相对这个前缀（根上的 `/api/hello` 与 `/oauth/token` 是 Claude Code 契约端点，不在此列）。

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

密钥在登录时 POST 一次（`POST <PANEL_PATH>/api/session`），服务端回一张 **12 小时的派生票据**；
之后每个请求带 `Authorization: Bearer <票据>`。票据不是密钥本身，登出会让它在服务端
立刻失效。（**不放 URL** —— URL 会进浏览器历史、Referer 和服务端日志）。

忘了密钥：在「设置」里重置，或删掉 `data/admin-key.json` 重启重新派发。

## 页面

| 页面 | 内容 |
|---|---|
| 概览 | 号池统计、守卫与隐写策略、令牌巡检健康度、**被卡住的号（冷却/额度用尽，带倒计时）** |
| 号池 | 增删改查、查用量、刷新凭证、重新授权、恢复、重置、**批量导入**、**导出**；**设备指纹列**（每号固定的 `device_id`，首次转发时生成）与「共用此指纹」（把该号指纹定为全池共用）；操作按钮按表格宽度自动平铺或收进「⋯」 |
| API Key | 签发、编辑、换密钥、配额与白名单（**模型/协议是下拉多选**） |
| 请求日志 | 每次转发的结果，可按结果/模型/账号筛选；长内容进 tooltip，不占列 |
| 运行日志 | 网关自身的日志，按级别与关键字筛 |
| 数据库 | 表/视图清单与行数、单条 SQL 执行、结果表；**默认脱敏**，写操作要显式开启 |
| 文件 | `data/` 与 `docs/` 两个根的目录浏览与预览（纯只读）。支持深链 `#/files?root=docs&path=templates.md` —— 面板里别的页面指一份文档过来直接 push 这个地址即可 |
| API 文档 | 面板所有 REST 接口的按组清单（数据来自 `GET <PANEL_PATH>/api/openapi.json`）。每条可展开看参数、**请求示例、响应示例（完整信封）与 curl**，示例就是规范里的 example —— Swagger UI 里看到的是同一份 |
| 设置 | 守卫、隐写、请求 ID、**设备指纹分配（按号 / 全池共用，热生效）**、日志保留、管理员密钥、模型目录、**模型映射（上下文限制）**、**隐藏模型**、**出口检测**、**更新检查** |

## 接口

前端只跟 `/api/*` 的 REST 接口打交道。这层是门面，
把路径与动词翻译成 core 内部的 action 名 —— 见 `docs/architecture.md` 的「管理接口的两层」。

```text
GET    <PANEL_PATH>/api/overview                    概览
GET    <PANEL_PATH>/api/accounts                    账号列表
POST   <PANEL_PATH>/api/accounts                    建号（body: kind / secret / label）
PATCH  <PANEL_PATH>/api/accounts/:id                改备注名
DELETE <PANEL_PATH>/api/accounts/:id                删号
POST   <PANEL_PATH>/api/accounts/:id/usage          查这一个号的额度
POST   <PANEL_PATH>/api/accounts/:id/refresh        拉档案 + 查额度
POST   <PANEL_PATH>/api/accounts/:id/token          用 refresh_token 换令牌
POST   <PANEL_PATH>/api/accounts/:id/revive         清掉额度封印
POST   <PANEL_PATH>/api/accounts/:id/reset          清冷却与错误计数
POST   <PANEL_PATH>/api/accounts/usage              全部查额度（body: {all:true}）
POST   <PANEL_PATH>/api/accounts/token              全部换令牌（body: {all:true}）
GET    <PANEL_PATH>/api/keys                         Key 列表
POST   <PANEL_PATH>/api/keys                         签发（响应里带一次性明文）
PATCH  <PANEL_PATH>/api/keys/:id                     改配置
POST   <PANEL_PATH>/api/keys/:id/reset               只换明文，配置不动
DELETE <PANEL_PATH>/api/keys/:id                     删 Key
GET    <PANEL_PATH>/api/logs/requests                请求日志（limit/offset/outcome/search）
GET    <PANEL_PATH>/api/logs/runtime                 运行日志（limit/offset/level/search）
POST   <PANEL_PATH>/api/logs/prune                   手动清理
GET    <PANEL_PATH>/api/settings                     读设置
POST   <PANEL_PATH>/api/settings                     写设置
GET    <PANEL_PATH>/api/models                       模型目录状态
POST   <PANEL_PATH>/api/models/refresh               从上游重拉目录
POST   <PANEL_PATH>/api/models/limits                读模型上下文上限
POST   <PANEL_PATH>/api/models/limits/read           同上（另一个入口）
POST   <PANEL_PATH>/api/models/disable               隐藏模型
GET    /api/admin/key                    登录密钥信息
POST   /api/admin/key/reset              重置登录密钥
POST   /api/oauth/start                  开始授权
POST   /api/oauth/finish                 完成授权
POST   /api/oauth/relogin/start          开始重新授权
POST   /api/oauth/relogin/finish         完成重新授权
GET    <PANEL_PATH>/api/accounts/token-state         令牌巡检状态
GET    <PANEL_PATH>/api/accounts/export              导出号池（不含任何凭据原文）
POST   <PANEL_PATH>/api/accounts/batch               批量导入（body: kind / lines，一行「备注|凭据」）
POST   <PANEL_PATH>/api/net/ipcheck                  出口自检
GET    <PANEL_PATH>/api/db/schema                    数据库页：表/视图、列、行数
POST   <PANEL_PATH>/api/db/query                     数据库页：执行 SQL（读默认脱敏）
GET    <PANEL_PATH>/api/files/roots                  文件页：可用根目录
GET    /api/files                        文件页：列目录（?root=&path=）
GET    <PANEL_PATH>/api/files/read                   文件页：预览（?root=&path=，只读）
GET    <PANEL_PATH>/api/update                       更新检查（?force=1 强制重查）
GET    <PANEL_PATH>/api/panel/info                   面板挂载路径、当前模板、版本
```

所有接口返回同一个信封 `{ code, data, msg, time, rid }`，
分页数据包在 `data` 里（`{ rows, total }`）—— 详见下面的[响应格式](#响应格式)。

## 数据库页与文件页

面板内置两个自助排查页（都不需要登服务器）。

面板用 hash 路由，所以地址是 `<面板路径>/#/db` 与 `<面板路径>/#/files`（不是 `/panel/db`）。

**数据库**（`/#/db`）：

- 左树列出表 / 视图与行数，点表自动 `SELECT * LIMIT 100`
- SQL 单条执行：只放行 `SELECT / WITH / EXPLAIN / PRAGMA` 读语句，
  写操作（`INSERT / UPDATE / DELETE / REPLACE`）要 `PANEL_DB_WRITE=on` 且二次确认
- 硬拒：多语句、`ATTACH / DETACH / VACUUM / REINDEX / load_extension / writefile`
- 有界：单次最多 `PANEL_DB_ROW_LIMIT`（默认 1000）行、4 秒软超时 —— 靠 `iterate()`
  边读边判，读到上限就停，不留一个能把事件循环卡住的裸 SELECT
- **脱敏**：`access_token` / `refresh_token` / `api_key` 这类列一律显示成
  `sk-ant…mnop`，值是密钥形状的也脱敏。只有**回环地址或 HTTPS**
  （含反代声明 `x-forwarded-proto: https`）才允许看原文，其余一律脱敏 ——
  面板走明文 HTTP 时，令牌不会出现在网络上

**文件**（`/#/files`，纯只读，没有任何写接口）：

- 两个根：`data/`（数据集目录）与 `docs/`（`DOCS_DIR`）
- `admin.json`、`.env`、`*.pem / *.key / *.p12`、`~/.ssh` 类凭据文件**按名字直接拒绝**
- `..` 与符号链接都逃不出根目录（解析后还要再校验一次真实路径）
- 文本上限 512KB（超出截断并提示）、图片 4MB 直出、二进制只给元信息与前 32 字节

## 更新检查

窄屏（≤720px，手机）会切到移动布局：横排导航收进左上角抽屉，顶栏只留品牌 / 语言 / 退出；
卡片标题与右侧按钮换行显示；号池表只留「账号 / 状态 / 操作」三列（操作收进 ⋯ 下拉），
宽表和代码块只在卡片内部横向滚动，整页不会产生横向滚动条。

顶栏的版本徽标兼更新提示：查 GitHub Releases 的 latest，比当前版本新就变成可点的暖色标签。
**点它是面板内弹窗**（不是跳浏览器）：弹窗里显示当前/最新版本，以及用 Markdown 渲染过的发布说明
（`marked` + `DOMPurify`，动态 import，不进首屏包）；底部另有一个「在 GitHub 打开」的次要按钮。
点开时会强制重查一次，避免读到 6 小时的本地缓存。

- 服务端 `GET <PANEL_PATH>/api/update` 走网关自己的出口（会沿 `UPSTREAM_PROXY` 出去），
  国内比浏览器直连成功率高；`/releases/latest` 404 时退一步问 `/tags`
- 结果进程内缓存 6 小时（GitHub 匿名接口 60 次/小时），`?force=1` 绕过
- 前端再缓存一份到 localStorage，6 小时有效
- 服务端查不到时兜底用浏览器直连 `api.github.com`

相关变量见[配置 · 更新检查](configuration.md#更新检查)。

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
| `<PANEL_PATH>`（302 补尾斜杠） | `no-store` |
| `<PANEL_PATH>/index.html`（外壳） | `no-store` |
| `<PANEL_PATH>/assets/*`（文件名带内容指纹） | `immutable, max-age=31536000` |

## 模板系统

控制台的前端是**可整套替换**的。后端只认「一个目录」：

| | |
|---|---|
| 挂载点 | `<PANEL_PATH>/`（所有模板共用，URL 里没有 id） |
| 必需文件 | `index.html` |
| 可选 | `manifest.json`（name / version / description / author） |
| 内置 | `default`，来自镜像里的 `apps/web/dist`，删不掉 |
| 用户 | `DATA_DIR/templates/<id>/`，丢进去就生效，不用重启 |
| 启用 | 后端设置项 `templateDisabled`；停用的模板不出现在可切换范围 |

能这么挂的前提是产物用**相对资源路径 + hash 路由**：Vite 里 `base: "./"`，资源就相对
当前文档解析，路由不碰 pathname。于是同一份产物放在哪个目录都能跑 —— 这是能「同一个地址
换模板」的根本原因。

换模板 = 后端改一个设置项。因为地址不变，切换后需要**整页重载**才会换成另一套产物。

接口：

```text
GET    <PANEL_PATH>/api/templates                有哪些模板、来源、版本、当前激活哪个
POST   <PANEL_PATH>/api/templates/:id/activate   切过去（写进 settings 的 activeTemplate）
DELETE <PANEL_PATH>/api/templates/:id            注销（删目录；内置的、正在用的都不许删）
GET    <PANEL_PATH>/api/templates/:id/manifest   模板自述文件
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

## 地址形态

路由用 hash：`/panel/#/accounts`。

- 服务端只看到 `/panel/`，永远只回一个 index.html —— 不需要为每个深链配回退规则，
  反代加不加、挂载点改不改都不影响
- `/panel`（少了尾斜杠）会 302 到 `/panel/`，浏览器跟着跳时**保留 `#` 后面那段**，
  所以手敲 `/panel#/accounts` 也会落到 `/panel/#/accounts`
- 前端启动时还会再兜一次（见 `main.ts` 的 `normalizeAddress`）：`#index` 补成 `#/index`

## 响应格式

所有 `/api/*` 接口返回同一个信封：

```json
{ "code": "OK", "data": {}, "msg": "成功", "time": 1796382866123, "rid": "3f2a…" }
```

| 字段 | 用途 |
|---|---|
| `code` | 稳定的机器标识（`OK` / `UNAUTHORIZED` / `INVALID_INPUT`…）。**前端拿它查自己的 i18n 词条** |
| `data` | 业务数据；出错时是 `null` |
| `msg` | 给人看的白话，按 `Accept-Language` 出（curl / 日志 / 非浏览器客户端靠它） |
| `time` | 服务端毫秒时间戳 |
| `rid` | 本次请求 id，与响应头 `x-request-id` 一致 |

**前端不直接显示 `msg`**：后端只按请求头出一种语言，而用户可能在页面上切了语言，
直接显示会出现「界面英文、报错中文」。所以界面认 `code`，认不出的才退回 `msg`。
`msg` 仍然要本地化 —— 只看到 `msg` 的客户端也得读得懂。

HTTP 状态码照常给（401/403/404/500），反向代理和监控认的是它。
