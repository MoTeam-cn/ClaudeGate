# 架构

## 一次请求的完整路径

以 `POST /v1/messages` 为例：

```text
 1. Fastify 收到请求，按注册好的路由表匹配（apps/api/src/app.ts）
       · <PANEL_PATH>/api/*     → 控制台 REST（apps/api/src/routes/admin.ts）
       · /panel*    → 前端静态产物（@fastify/static）
       · 其余 18 条  → reply.hijack() 后交给 core 的 runtime.handler
 2. 建 RequestMeta + RequestTracker，用 WeakMap 挂在 res 上
 3. 路由匹配（预建的 Map 索引，不做线性扫描）
 4. 鉴权 middleware/auth.ts —— 识别 sk-gw- / gw1. / sk-ant- 三种令牌，得出 AuthState
 5. 指纹守卫 guard.ts —— 按 Key 策略校验或注入规范头
 6. 配额 middleware/quota.ts —— 限速与每日额度（可控开关，默认关）
 7. 读 body（readJson，受 MAX_BODY_BYTES 限制）
 8. 隐写体检 security/inspect.ts —— block / strip / log / off
 9. Key 策略检查 —— 协议白名单、模型白名单
10. proxy.ts callUpstream
      a. scheduler.pick()  挑号（粘性 → 绑定 → 轮询）
      b. credentials.ensure()  必要时刷新令牌（并发去重）
      c. buildUpstreamHeaders()  注入凭据，其余头保真
      d. rewriteUserId()  把 metadata.user_id.device_id 换成该号专属值
      e. upstreamRequest()  经 Agent（含代理）发出
11. noteUpstream() —— 记下用了哪个号，观测限流响应头
12. 响应
      · 错误：读完错误体，判额度耗尽，原样回给客户端
      · 流式：pipeUpstream 边收边发，旁路嗅探器抽 usage
      · 非流式：读完整 JSON，抽 usage，再原样回
13. res.once("close") → finalize
      · 写请求日志
      · 提交配额（被拦的请求不提交）
      · 向调度器汇报成功 / 失败 / 额度耗尽
```

## 仓库结构

```text
apps/
  api/                  Fastify 服务：路由、控制台 REST、模板静态产物
    src/app.ts          createApp()：注册全部路由，hijack 后转给 core
    src/server.ts       入口：出口自检、监听、启动日志、优雅退出
    src/routes/admin.ts 控制台 REST（<PANEL_PATH>/api/*），实现在 core/src/admin
    src/routes/templates.ts  模板注册表的 REST
    src/templates/registry.ts 模板发现与切换（内置 dist + DATA_DIR/templates）
    spike.ts            阶段 0 的验证脚本：hijack 流式 / 大 body / 并发
    test/app.test.ts    端到端：路由归 Fastify、SSE 真流式、指纹头照样注入
  web/                  控制台前端：Vue 3 + naive-ui + Vite（= 内置模板 default）
packages/
  core/                 网关本体，不依赖 HTTP 框架
```

## 模块地图（packages/core/src）

```text
packages/core/src/
  index.ts              入口（不经过 Fastify 的老形状）：监听、启动日志、优雅退出
  server.ts             装配：路由表、每请求上下文、记账、收尾落库
  config.ts             环境变量解析与运行时设置热应用
  ids.ts                请求 ID 与会话键派生
  session-id.ts         会话 id 裁决：客户端头 > 客户端 body > (Key+账号+时间窗) 派生
  guard.ts              按 Key 的指纹守卫与规范头注入
  proxy.ts              上游调用：挑号 + 注入凭据
  upstream.ts           连接池、TLS 指纹、SSE 转发、用量嗅探、响应头透传
  userid.ts             按号固定 device_id，重写 metadata.user_id
  oauth.ts              OAuth PKCE、令牌刷新、beta 并集
  tokens.ts             自签网关令牌（gw1.）
  models.ts             模型别名映射

  admin/                管理接口处理器：一套实现，两个门面
    get.ts              GET 类 action（overview / accounts / keys / logs / settings …）
    post.ts             POST 分流入口
    post-account.ts     建号、刷新、查用量、恢复、重置、批量
    post-key.ts         Key 的增删改与换密钥
    post-oauth.ts       授权、重新授权
    post-misc.ts        登录密钥、模型目录、出口自检、设置、日志清理
    usage.ts            带状态的 refreshUsage（额度窗口 rejected 就封印）
    views.ts            publicAccount / publicKey 等对外视图，绝不回传凭据原文

  net/
    proxy.ts            出站代理：http / https / socks5 / socks5h
    request.ts          代理感知的 HTTP 客户端（替掉全局 fetch）
    ipcheck.ts          出口自检：带代理与不带代理各探一次，比对出口 IP
    fetch.ts            Bun 专用 fetch 通道（为的是 BoringSSL 的 ClientHello）

  security/
    stego.ts            隐写检测与清洗
    inspect.ts          请求体检裁决

  store/
    db.ts               SQLite 打开、建表、老库补列迁移
    accounts.ts         号池账号 CRUD 与状态机
    apikeys.ts          API Key（sha256 存储）与每日用量
    logs.ts             请求日志与运行日志（批量写）
    settings.ts         键值设置

  pool/
    scheduler.ts        会话粘性 + 加权轮询 + 故障转移 + 耗尽封印与复活
    credentials.ts      按账号的令牌刷新（并发去重）
    usage.ts            上游用量查询与限流响应头观测
    exhaustion.ts       额度耗尽判定
    observe.ts          上游响应观测：记账号、抓错误类型、判耗尽

  middleware/
    auth.ts             三种令牌 + 策略检查 + 拒绝响应
    quota.ts            限速与每日额度

  routes/               admin / admin-api / auth / anthropic / openai
  translate/            OpenAI ↔ Anthropic 双向转译
  http/                 body 读取、响应助手、上下文、错误页
```

## 管理接口的两层

```text
浏览器     ──►  <PANEL_PATH>/api/*                  REST 门面（apps/api/src/routes/admin.ts）
                                        ↓ 路径 + 动词 → action 名
内部/测试  ──►  /admin/api?action=xxx   action 门面（core/src/routes/admin-api.ts）
                                        ↓
                                    core/src/admin/**   ← 唯一实现
```

控制台（`<PANEL_PATH>/api/*`）走会话票据：登录时密钥 POST 一次，之后每个请求带 `Authorization: Bearer`。
响应统一是 `{ code, data, msg, time, rid }` —— 界面认 code 查自己的词条，msg 只做兜底，
rid 用来对日志。
core 的 `/admin/api` 动作门面仍认 `x-admin-token` 头或 `?key=`，那是 CLI 与测试的入口。
REST 那层是给浏览器用的门面，action 那层让内部与测试能精确点到某个处理器。
处理器本身**只写一份** —— 改行为不用改两处。

## 存储

SQLite（`node:sqlite`，WAL 模式，`busy_timeout` 5000）。五张表：

| 表 | 内容 |
|---|---|
| `accounts` | 号池账号：凭据、状态、冷却、耗尽封印、用量快照、限流观测 |
| `api_keys` | API Key（只存 sha256 与前缀）、指纹策略、白名单、配额开关 |
| `api_key_usage` | 按 Key 按天的请求数与四维 token |
| `request_logs` | 每请求一行：来源、协议、模型、账号、状态、耗时、token、拦截原因 |
| `runtime_logs` | 进程级事件 |
| `settings` | 控制台可改的运行时设置 |

表结构变更由启动时的迁移处理：先建表（`CREATE TABLE IF NOT EXISTS`），
再按 `PRAGMA table_info` 探测缺列并 `ALTER TABLE` 补上。老库直接能用。

`node:sqlite` 是同步 API，所以日志走批量写（运行日志 400ms、用量 3s 落一次），
避免每个请求都阻塞事件循环。

## 调度策略

### 号池怎么挑号

会话键 `sessionKey` = `sha256(x-claude-code-session-id)`，客户端没带这个头时退化成按 API Key 归组。
挑号顺序：

1. **Key 绑定** —— 这把 Key 绑了固定账号就优先用它
2. **会话粘性** —— 同一会话键优先复用上次的号
3. **加权轮询** —— 按 `weight` 展开成槽位依次取（weight 3 : 1 就是 4 笔里重的占 3 笔）

第 2 步的粘性有**两种策略**（面板「设置 → 守卫与隐写 → 调度策略」，或 `POOL_STRATEGY`，热生效）：

| 策略 | 粘性维持多久 | 效果 |
|---|---|---|
| `sticky`（默认） | 只要这个号还健康就一直用，静默 30 分钟才失效 | 最贴近真机：同一会话的指纹、会话 id 不跳号。**代价：一个人的长会话只烧一个号的额度，池里其它号一直闲着** |
| `balanced` | 最多 `POOL_STICKY_SEC` 秒（默认 30 分钟），到点下一笔换下一个号 | 池里几个号都会轮流用到，代价是长会话会换号 |

粘性表上限 4096 条，超出时按最近使用时间淘汰；账号出错、冷却、额度耗尽时**立刻**清掉它身上的所有粘性，
下一笔就会换号。

健康判定：状态为 `active` 且不在冷却期。额度耗尽的号单独排除，
到重置时刻由调度器在下次挑号时按需复活（先用已读出的账号列表判断有没有到期的，有才写库）。
挑不到号时 `unavailableReason()` 会说清是冷却中 / 耗尽 / 停用 / 出错，并给出最早恢复时刻与重试间隔。

失败汇报决定冷却时长：

| 上游返回 | 冷却 |
|---|---|
| 401 / 403 | 10 分钟 |
| 429 | 1 分钟 |
| 5xx | 30 秒 |
| 4xx 客户端错误 | 不牵连账号 |
| 额度耗尽 | 封印到重置时刻，最长 6 小时 |

## 并发与背压

- **不启 cluster** —— 单进程足够，也避免多进程争 SQLite 写锁
- **SSE 背压**：`pipeUpstream` 用 `stream.pipeline`；下游写不动时
  （`res.write()` 返回 false）暂停上游，`drain` 后恢复，不会把内存堆爆
- **连接复用**：到上游是 keep-alive Agent，固定 TLS 版本与 ALPN，`maxSockets` 可调
- **令牌刷新去重**：同一账号并发触发刷新只会真的刷一次

## 响应头转发

白名单 + 前缀放行，不是无脑透传：

| 动作 | 头 |
|---|---|
| 放行 | 白名单内的头 + 所有 `anthropic-ratelimit-*` 前缀 |
| 丢弃 | `set-cookie`、`anthropic-organization-id`、上游内部调试头 |
| 兜底补 | 没有 `cache-control` 就补 `no-store`；没有 `content-type` 就补 `application/json` |

响应体本身**逐字节透传**，`usage` 四维完整保留。

## 模板系统

前端不是写死的页面，而是可整套替换的模板。**所有模板共用 `<PANEL_PATH>/` 一个地址**，
用哪个由设置项 `activeTemplate` 决定，URL 里不出现模板 id。

```text
内置  apps/web/dist
用户  DATA_DIR/templates/<id>/      ← 热扫描，丢目录进去就能用
```

`<PANEL_PATH>/*` 那条路由每次请求解析出当前启用模板的目录，再用 `reply.sendFile`
把文件发出去 —— `@fastify/static` 的 root 是注册时固定的，所以目录选择必须自己来。
换模板只是改一个设置项，地址不变。

前提是产物用相对资源路径（Vite `base: "./"`）+ hash 路由，否则换一套产物就 404。
