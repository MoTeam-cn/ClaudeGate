# 配置

全部配置项都在 `.env.example` 里有注释版本，这里做分组说明。

## 配置优先级

```text
面板里改的设置（写进 SQLite）  >  .env / 环境变量  >  代码内默认值
```

面板可改的项：`guardMode`、`stegoMode`、`reqIdInResponse`、`injectMissing`、`deviceIdMode`、
`poolStrategy`、`logRetentionDays`、`runtimeLogMax`。改完立即生效，重启也保留。

## 监听

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `8080` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `PUBLIC_URL` | 无 | 对外展示地址，面板与文档里引用 |
| `TRUST_PROXY` | `true` | 是否信任 `x-forwarded-for` / `x-real-ip`；放在反代后面保持 true |

## 安全

| 变量 | 默认 | 说明 |
|---|---|---|
| `SECRET` | 空 | 网关令牌签名密钥；留空则首次启动生成到 `data/secret` |
| `ADMIN_TOKEN` | 空 | **逃生口**。留空时首次启动自动派发面板登录密钥并在日志里打印一次；显式设了就完全接管，不派发也不打印 |
| `ADMIN_SECRET` | 空 | 主密钥。留空则首次启动生成，写进 `data/admin.json` 并镜像到 `.env`。改它会让登录密钥重新派生并再打印一次 |
| `CG_ENV_FILE` | 工作目录的 `.env` | 读哪个 .env。设成空字符串表示既不读也不写（测试用） |
| `TOKEN_TTL_DAYS` | `365` | 自签网关令牌有效期 |
| `PANEL_PATH` | `/panel` | 控制台挂载路径。改成一个猜不到的名字（`/x9k2m`）能挡掉扫路径的脚本，但真正的防线仍是登录密钥。**控制台 API 跟着它走**：`<PANEL_PATH>/api/…`（如 `/x9k2m/api/session`）。开不开头斜杠都行，会自动补 |
| `PANEL_ROOT_REDIRECT` | `false` | 访问 `/` 是否 302 到面板路径。默认关 —— 跳转等于把入口位置告诉扫描器 |
| `ADMIN_API` | `false` | 是否把 core 的 `/admin/api` action 门面（`x-admin-token` / `?key=` 直连）挂到 HTTP 面。默认关：公网暴露时它是绕开登录握手的入口，只给本地调试用 |

> Windows 的 Git Bash / MSYS 会把 `PANEL_PATH=/x9k2m` 里的值当成路径自动转换，
> 结果变成 `C:/Program Files/Git/x9k2m` 这种。写成 `PANEL_PATH=x9k2m`（不带前导斜杠）即可，
> 或者用 `MSYS_NO_PATHCONV=1`。Docker / Linux 上没这个问题。

## 控制台登录

**路径跟着面板走**：`PANEL_PATH=/x9k2m` 时面板是 `/x9k2m/#/…`，控制台 API 就是
`/x9k2m/api/…`（`/x9k2m/api/session` 等）。下文写 `/api/…` 的地方都相对这个前缀；
根上的 `/api/hello` 与 `/oauth/token` 是 Claude Code 契约端点，不受影响。

### 登录握手（CSRF + 一次性 challenge）

`POST <PANEL_PATH>/api/session` 不能直接调，先 `GET <PANEL_PATH>/api/session/challenge` 拿两样凭证：

- **CSRF token** → 放进 `X-CSRF-Token` 请求头
- **一次性 challenge** → 放进 body 的 `challenge` 字段，同时服务端已把它写进
  `HttpOnly; SameSite=Strict` 的 `cg_login` Cookie（双提交）

两者都对才去验管理员密钥；缺一样 → `403 LOGIN_CHALLENGE`。challenge 120 秒过期、
用一次即废（成功失败都废）。跨站 `Origin` / `Sec-Fetch-Site` → `403 BAD_ORIGIN`。
错密钥 → `401 BAD_KEY`，并先等 `AUTH_FAIL_DELAY_MS`（默认 2s）。详见
[authentication.md](./authentication.md)。

### 票据

| 项目 | 值 |
|---|---|
| 票据形态 | `p1.<b64url(payload)>.<b64url(hmac-sha256)>`，签名密钥是 `data/secret` |
| 有效期 | access 2 小时（剩不到 20 分钟自动续期）；refresh 30 天，**一次性** |
| 登出 | `DELETE <PANEL_PATH>/api/session`（要带票据）→ 会话代次 +1，**所有**已发出的票据立刻作废 |

**为什么不用 Cookie**：面板常挂在 http 上（127.0.0.1 或内网 IP），带 `Secure` 的 Cookie
发不出去；反代改写 Host/Path 又很容易把 Cookie 作用域配错，表现出来是「登录成功但一刷新
又回登录页」。独立请求头没有这些约束。唯一的 Cookie 是登录握手那 120 秒的 `cg_login`
（HttpOnly + SameSite=Strict），不承载登录态，用完即废。

代价要说清楚：票据在浏览器 localStorage 里，理论上 XSS 能读走。但它只有 2 小时、
只代表「这个浏览器登录过」，不是能重置别人密钥的主密钥；真出事在面板点一次退出登录，
服务端立刻让它失效。

删掉 `data/secret` 或 `data/` 里的设置，重启后全部会话失效。

### 公网暴露时的其他闸

- 面板与 API 响应带 `X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、
  `Referrer-Policy: no-referrer`、`Content-Security-Policy: frame-ancestors 'none'`
- 跨站请求（`Origin` / `Sec-Fetch-Site` 对不上）一律 403
- `/admin/api`（core 的 action 门面，`x-admin-token` / `?key=` 直连）默认不挂到 HTTP 面；
  本地调试要临时开就设 `ADMIN_API=on`
- 面板路径 `PANEL_PATH` 改成猜不到的名字，页面 + API 一起藏

## 鉴权失败：统一延迟 + 404

`/v1/*` 鉴权失败（没带 key、错 key、停用 key、格式不认识）不再回 401：

- **先等 `AUTH_FAIL_DELAY_MS`（默认 2000 毫秒）**，再回响应 —— 拖慢猜 key 的速度；
- 回 **404**，错误体和「路径不存在」一样（anthropic：`not_found_error`；
  openai：`code: "not_found"`）—— 不告诉扫描器「路径对、只是 key 不对」，让它摸不着头脑。

**没有任何限速 / 封禁 / 计数状态**（1.25.x 的 auth-guard 已全部删除）：连续猜错多少次都只是
每条延迟 2 秒再 404，不会 429，也不会因为来源 IP 相同而误伤 —— Docker 里所有来源都是
`172.17.0.1`，按 IP 的限速/封禁在那里本来就没有意义。**有效 key 永远直接通过，不受影响。**

| 变量 | 默认 | 说明 |
|---|---|---|
| `AUTH_FAIL_DELAY_MS` | `2000` | 每次鉴权失败先等多久（毫秒）；`0` = 不延迟 |
| `AUTH_FAIL_STATUS` | `404` | 鉴权失败回的状态码：`404`（默认，伪装成路径不存在）/ `401`（旧行为）/ `403` |

- 延迟在响应发出之前 `await`，不阻塞事件循环（其他请求照常处理）。
- 鉴权失败的请求仍然**不进「请求链路」与 RPM 桶**；请求日志照常记一条（`status=404`、`outcome=error`）。
- 网关令牌（`gw1.*`）标「网关令牌」、透传 Key 标「透传 Key」，不再算作「未认证」。

## 上游

| 变量 | 默认 | 说明 |
|---|---|---|
| `UPSTREAM_BASE` | `https://api.anthropic.com` | 上游地址 |
| `UPSTREAM_PROXY` | 空 | 出站代理，见[出站代理](proxy.md) |
| `IP_CHECK` | `block` | 出口自检。启动时带代理与不带代理各查一次出口 IP，两次相同说明请求没走代理。`block` 拒绝启动 / `warn` 只告警 / `off` 跳过。查不出结论（如内网无直连出口）不算失败 |
| `IP_CHECK_URL` | `https://ipinfo.io/json` | 出口自检用的 IP 回显服务。返回 `{ip:"..."}` / `{query:"..."}` 或纯 IP 文本都可以 |
| `TLS_MIN` / `TLS_MAX` | `TLSv1.2` / `TLSv1.3` | 到上游的 TLS 版本范围，**不要随意改**，它是指纹的一部分 |
| `REWRITE_USER_ID` | `device` | `metadata.user_id` 重写模式：`off` 不动 / `device` 只换 device_id / `full` 连 account_uuid 一起 |
| `SESSION_ID_TTL_SEC` | `21600`（6 小时） | 客户端没给会话 id 时，派生会话的**静默窗口**：一直有请求就一直沿用，静默超过这个时长后下一笔才开新会话。`0` = 永不轮换。见[指纹 · 会话 id 怎么定](fingerprint.md#会话-id-怎么定) |
| `LOG_LOCALE` | `zh-CN` | 后端日志语言（`zh-CN` / `en-US`）。日志文案在 `packages/core/src/i18n/log.ts` 里成对登记，未登记的键原样输出 |
| `POOL_STRATEGY` | `sticky` | 号池调度（面板「设置 → 守卫与隐写」里也能改，**热生效**）。`sticky`：一个会话认准一个号，只要它还能用就一直用它——最贴近真机，代价是一个人的长会话只会烧一个号的额度，池里其它号一直闲着。`balanced`：会话仍有粘性，但**最多占用一个号 `POOL_STICKY_SEC` 秒**，到点换下一个（按 weight 轮询），几个号都会轮流用到 |
| `POOL_STICKY_SEC` | `1800`（30 分钟） | `balanced` 模式下同一会话最多占一个号多久。范围 30 秒 ~ 24 小时。见[号池怎么挑号](architecture.md#号池怎么挑号) |
| `DEVICE_ID_MODE` | `per-account` | device_id 怎么分配（面板「设置 → 守卫与隐写」里也能改，热生效）。`per-account` 每号一个 / `shared` 全池共用一个（**出口只有一个 IP、号也少时更自然**：一台设备登多个号，好过同一 IP 后面冒出几台设备）。切到 `shared` 时**沿用号池里已有最早的那个 device_id**，不新生成。非法值退回 `per-account` |
| `TRANSPORT` | `auto` | 上游通道。`auto` = Bun 且（没配代理或代理是 http/https）时走 `fetch`（JA3 与真 Claude Code 逐位一致，代价是请求头被重排），否则走 `node:https`（保头序、支持 SOCKS5 但 JA3 对不上）。要头序优先就显式设 `https` |
| `TLS_CIPHERS` | BoringSSL 那 17 个 | 出站密码套件。默认与真 Claude Code 一致；填 `default` 退回 Node 自带 52 个 |
| `UPSTREAM_ALPN` | `http/1.1` | ALPN 协议列表，同上 |
| `UPSTREAM_TIMEOUT_MS` | `600000` | 上游请求超时 |
| `UPSTREAM_MAX_SOCKETS` | `64` | 到上游的最大并发连接，按落地机内存与上游限额调 |

## 占用与限流

| 变量 | 默认 | 说明 |
|---|---|---|
| `MAX_BODY_BYTES` | 128 MiB | 单请求体上限（Anthropic Messages / Token Counting 当前上限是 128 MB）；超过回 `413 request_too_large` |
| `SHUTDOWN_GRACE_MS` | `5000` | 优雅退出宽限期 |

## 指纹守卫

| 变量 | 默认 | 说明 |
|---|---|---|
| `GUARD_MODE` | `strict` | `strict` 缺头直接 403 / `lenient` 缺头放行并告警 / `off` 不校验。**只对指纹策略为 `claude_code` 的 Key 生效** |
| `GUARD_REQUIRE` | `user-agent,x-app` | 要求客户端提供的头。只该放「表明自己是 Claude Code」的身份头；`anthropic-version` / `anthropic-beta` / `x-claude-code-session-id` 由网关注入 —— session-id 是从 Key 种子派生的，让客户端提供只会被塞随机值，反而破坏跨请求稳定性 |
| `ATTRIBUTION_HEADER` | `on` | 把 Claude Code 的归因头作为 `system` 第一段注入请求体。**这是官方客户端的必需指纹**，关掉只用于对照排查 |
| `UPSTREAM_RETRIES` | `3` | 上游 403/429/5xx/529 时最多换几个号重试（含第一次，所以 `1` = 不重试）。**只对「换个号可能就好了」的状态重试**，400 之类的请求本身有问题，换号也一样，重试只是白烧额度。**401 不在其中**，见下方[401 怎么处理](#401-怎么处理) |
| `INJECT_MISSING` | `false` | 为缺失的头注入规范值。指纹策略为 `passthrough` 的 Key 一律强制注入，与此开关无关 |

细节见[指纹与隐写](fingerprint.md)。

## 隐写拦截

| 变量 | 默认 | 说明 |
|---|---|---|
| `STEGO_MODE` | `block` | `block` 拒绝并说明原因 / `strip` 清洗后转发 / `log` 只记录 / `off` 不检测 |

## 请求 ID

| 变量 | 默认 | 说明 |
|---|---|---|
| `REQ_ID_IN_RESPONSE` | `error` | `error` 只有错误响应带 / `always` 成功响应也带 / `off` 不带 |

默认 `error` 是为了让成功响应保持字节级原样透传。

## OAuth

| 变量 | 默认 | 说明 |
|---|---|---|
| `OAUTH_MODE` | `claude_ai` | `claude_ai` 建订阅账号、走 Bearer 推理，**保留 OAuth 令牌以便查订阅额度**；`console` 会把令牌兑换成 API Key（兑换失败直接报错，不会静默降级成订阅号）；`design` 走设计版客户端 |
| `OAUTH_CLIENT_ID` / `OAUTH_SCOPES` / `OAUTH_AUTHORIZE_URL` / `OAUTH_TOKEN_URL` | 内置 | 一般不用改 |
| `OAUTH_MANUAL_REDIRECT` | 官方回调页 | 手动粘贴授权码时的回调地址 |
| `OAUTH_PROFILE_URL` | `https://api.anthropic.com/api/oauth/profile` | 订阅账号档案端点。用来把「账号 1」这种占位名换成真实用户名（`account.display_name` / `full_name`），拿不到就退回占位名，不影响建号 |

## 401 怎么处理

401 是**这个号的令牌失效**，不是「这个号不行」，所以不换号（换号只是绕过去，还会把一个刷一下就能救的号判罚掉）：

1. 强制刷一次令牌（单飞；失败会在内部落成 `status=error`）
2. 令牌确实变了 → 用**同一个号**再发一次
3. 仍然 401 → 直接回一个说明白话的 401 给客户端，带
   `x-cg-error: account_token_invalid` 与 `x-cg-retryable: 1`，
   文案里点明是哪个号、网关已经试过自动刷新、需要的话去面板「重新授权」

每个号每次请求只给一次刷新机会，不会出现 401 → 刷 → 401 的死循环。

## 令牌巡检

OAuth 账号的 `access_token` 由网关**后台自动维护**：每隔 `TOKEN_REFRESH_INTERVAL_SEC`
秒扫一遍号池，剩余有效期不足 `TOKEN_REFRESH_LEAD_SEC` 的提前换掉。

| 变量 | 默认 | 说明 |
|---|---|---|
| `TOKEN_AUTO_REFRESH` | `on` | 关掉就只剩请求路径上的兜底 |
| `TOKEN_REFRESH_INTERVAL_SEC` | `60` | 巡检间隔，最小 15 |
| `TOKEN_REFRESH_LEAD_SEC` | `600` | 提前量，最小 60 |
| `USAGE_AUTO_REFRESH` | `on` | 额度后台轮询开关（`off` 关闭）。开启后面板里的额度永远是最近的，不用手动点刷新 |
| `USAGE_REFRESH_INTERVAL_SEC` | `900` | 额度轮询间隔（秒），最小 60。查额度是真实上游请求，调太快会自己吃自己的额度 |
| `SIGN_MODE` | `on` | 面板 API 请求签名：`off` 关闭 / `warn` 只记日志（灰度用）/ `on` 强制。签名脚本由 `<PANEL_PATH>/api/sign.js` 下发 |

**为什么不再「请求来了才刷」**：原来的 `credentials.ensure()` 是请求路径上的检查 ——
请求到了发现快过期才去换。问题是换的过程中那个请求已经压在路上了，上游一旦在
这个窗口里返回 401，请求就白失败；并发一多还会几个请求同时发现过期、同时去换。

现在请求路径上那层**保留但只当保险丝**：真触发时会打一条
`token refreshed on request path (background sweep missed it)` 的 warn，
并计入 `account.tokenState` 的 `requestPathRefreshes`。**这个数长期非零就说明
巡检没覆盖住**（间隔调太长、或刷新一直失败），面板能直接看到。

**跳过的号**：`apikey`、没有 `refresh_token` 的、`disabled` 的，
以及 `expires_at` 为空的（建号时没拿到 `expires_in`，只能等请求路径兜底）。

**refresh_token 失效怎么办**：一旦上游回 `invalid_grant` / `invalid_client` / 401 / 403，
这个号的刷新链就断了，巡检怎么试都没用（面板上会显示
`refresh token rejected: <上游原文>`）。这时用账号行「更多操作 → **重新授权**」：
生成授权链接 → 在新标签页登录 → 把页面给的 `code` 粘回来。
它把新令牌**写回这个号**，不是新建 —— 备注名与 `deviceId` 这类指纹绑定都不会丢，
同时把 `status` 拉回 `active`、清掉 `error_count` / `last_error` / 冷却 / 耗尽状态。

> 重新授权不会自动退掉别处的登录。如果同一个号还在另一个网关或客户端里登着，
> 两边会互相把对方的 refresh_token 刷作废 —— 新拿到的还会再断一次。

**手动刷新**：面板账号页「刷新凭证」，或直接打接口：

```bash
# 单个
curl -X POST "$BASE/api/accounts/acc_xxx/token" -H "authorization: Bearer $TICKET"
# 全部
curl -X POST "$BASE/api/accounts/token" -H "content-type: application/json" \
     -H "authorization: Bearer $TICKET" -d '{"all":true}'
# 巡检状态
curl "$BASE/api/accounts/token-state" -H "authorization: Bearer $TICKET"
```

它**不看剩余时间强制换一次**，用于「怀疑令牌坏了」或「巡检报错」这些情况。
`$BASE` 是面板地址 `http://<host>:<port><PANEL_PATH>`（例如 `http://192.168.1.11:27666/panel`），控制台 API 就在 `$BASE/api/…`；`$TICKET` 见[控制台登录](#控制台登录)。

## 模型与其他

| 变量 | 默认 | 说明 |
|---|---|---|
| `DEFAULT_MODEL` | `claude-sonnet-4-5-20250929` | 客户端没给模型时用 |
| `MAX_TOKENS_DEFAULT` | `8192` | 客户端没给 `max_tokens` 时用 |
| `DATA_DIR` | `./data` | SQLite 与密钥存放目录 |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |

## 更新检查

面板问 GitHub Releases 有没有新版本。**只读**，不会自己替换镜像或重启容器 ——
升级还是 `docker pull` + 重建（见[部署](deployment.md)）。

| 变量 | 默认 | 说明 |
|---|---|---|
| `UPDATE_REPO` | `MoTeam-cn/ClaudeGate` | 查哪个仓库的 Release |
| `UPDATE_API_BASE` | `https://api.github.com` | 数据源。国内直连不稳时换成反代前缀，例如 `https://gh-proxy.com/https://api.github.com` |
| `UPDATE_CACHE_SEC` | `21600`（6 小时） | 进程内缓存时长。GitHub 匿名接口 60 次/小时，别调太小 |
| `UPDATE_USE_PROXY` | `true` | 是否沿 `UPSTREAM_PROXY` 出去。设 `false` 则直连（给「代理只放行 Anthropic」的环境留口子） |

版本基准取 `CG_VERSION`，没有就读仓库根的 `package.json`。

发布流程：改 `package.json` 的 `version` → `git tag v1.2.3` → `git push --tags`，
CI 里的 `release` 工作流会校验 tag 与版本一致并创建 GitHub Release。

## 面板数据页

| 变量 | 默认 | 说明 |
|---|---|---|
| `PANEL_DB_WRITE` | `off` | 面板「数据库」页是否允许写操作。能写库等于能伪造 API Key，默认只读 |
| `PANEL_DB_ROW_LIMIT` | `1000` | 单次查询最多回多少行（上限 5000） |
| `DOCS_DIR` | `<cwd>/docs` | 「文件」页的第二个根目录。容器里通常没有 `docs`，会显示为不可用 |

## 数据目录

`DATA_DIR` 下有：

```text
data/
  gateway.db         SQLite：账号、API Key、请求日志、运行日志、设置
  gateway.db-wal     预写日志（WAL 模式）
  secret             自动生成的签名密钥（如果 .env 里没给 SECRET）
  admin.json         面板登录密钥的 scrypt 哈希与主密钥（0600；删掉它会重新派发）
```

备份直接拷整个目录即可。

## 上下文限制

按模型配「上下文窗口 / 最大输出」，并在**每次调用发上游之前**检查输入 token。

| 变量 | 默认 | 说明 |
|---|---|---|
| `MODEL_LIMITS` | 空 | `<模型>=<上下文>[/<最大输出>]`，逗号分隔，`*` 是兜底项 |
| `CONTEXT_GUARD` | `block` | 超限怎么处理：`block` 拒绝（400 `context_too_long`）/ `log` 只记 / `off` 不查 |
| `CONTEXT_HEADROOM` | `0.1` | 容差。输入超过「窗口 × (1 + 容差)」才拒绝 |
| `IMAGE_MAX_TOKENS` | `1600` | 单张图片的 token 上限 |

**尺寸写法**：`256000` / `256k` / `1m` / `256`（100–1000 的裸数字当 k）。
模型名会归一化：小写、去 `[1m]` 后缀、去日期后缀 —— 所以
`claude-opus-5-5`、`claude-opus-5-5[1m]`、`claude-opus-5-5-20260101` 是同一个键。
**坏条目跳过，不整体报错** —— 一个手滑的逗号不该让网关起不来。

```bash
MODEL_LIMITS=*=256000,claude-opus-5-5=1000000/128000
```

**面板里也能改**（设置 → 模型上下文），面板的值覆盖 env，同名以面板为准。
只存「专门给这个模型配的」那些项，没配的留给 `*` 兜底 —— 以后目录里加新模型会自动继承。

### 为什么要有这个

Claude Code 的自动压缩窗口是**按模型名**去它自己的目录里查的：查得到就用目录值
（`claude-opus-5-5` 是 1M），查不到才用通用兜底。我们实际打到上游的是第三方模型，
窗口跟名字对不上，会话就会一路长下去都不压缩。

**客户端压缩窗口 ≠ 上游真实窗口**，两个数不该填成一样：

| 配置 | 语义 |
|---|---|
| 客户端 `CLAUDE_CODE_AUTO_COMPACT_WINDOW` | 客户端**何时压缩**（要比真实窗口小） |
| 网关 `MODEL_LIMITS` | 上游**真实能吃的窗口**（超过就被上游拒绝） |

### 输入 token 怎么估

没有分词器，**结构化遍历**请求体（不是序列化成字符串数字符）：

- 文本：ASCII 约 4 字符一个 token，非 ASCII 约 1.5 字符一个；键名也算
- 图片：从 base64 **头部**读宽高（认 PNG / JPEG / GIF），按约 `宽 × 高 / 750` 算，
  夹到 `IMAGE_MAX_TOKENS`；读不出来（http 图、别的格式）才退回上限

> **绝不能把图片的 base64 当文本算。** 一张 1.5MB 的 PNG 编码后约 140 万字符，
> 按「4 字符一 token」会估出 35 万 token —— 而它真实只值约 1600。
> 后果是客户端认为还在 43%（不压缩），网关却以为爆了，把正常请求打掉。
> 官方口径是按模型给的：Haiku 4.5 是 `max_image_tokens:1568`，
> Opus 5.5 / Sonnet 5.5 是 `4784`。

**`/compact` 压缩请求永远放行** —— 压缩本身就要把整个超长上下文发给上游，
拦它等于把用户锁死（只能 `/clear` 丢光上下文）。

## 请求体身份校验

确认调用方真是 Claude Code，不只是头长得像。**只作用在 `/v1/messages`**，
且只对走守卫的 Key 生效（`passthrough` 的 Key 跳过）。

| 变量 | 默认 | 说明 |
|---|---|---|
| `IDENTITY_MODE` | `block` | `block` 拒绝（403 `not_claude_code`）/ `log` 只记 / `off` 不查 |

**两条判据**：

1. `system[0]` 是**完整**的归因头（前缀 + `cc_version` + `cc_entrypoint` + 指纹段）
2. `system` 里有一段**含** Claude Code 的身份行（三个变体之一，**子串匹配**）

第 1 条为什么不是多余：`injectAttributionHeader` 看到前缀就认为「已有」而不再注入，
伪造一个只有前缀的空壳就能把真正的归因头顶掉 —— 这条堵的就是它。

第 2 条为什么用子串：真客户端把身份行和日期行**拼在同一个文本块**里，
要求整块相等会把官方客户端自己挡在外面（线上踩过）。

> **这是提高门槛，不是安全边界。** 身份行是公开的固定文本，真下决心的人照着抄就能过。
> 目标是挡掉随手 `curl` 和拿别的客户端蹭的。真正的隔离要靠密钥管理。
>
> **首次上线先用 `log` 跑一天**，看日志里 `身份校验失败` 出现的都是谁，
> 确认没误伤再换 `block`。

## 模型目录

`/v1/models` 返回的清单不再写死在代码里 —— 网关从 **Claude Code 自己用的那份远端目录** 拉取：

```
https://downloads.claude.ai/model-catalog/v1/catalog.json
```

这个地址是从 Claude Code 二进制里还原出来的（旁边还有 `schema.json` 定义形状，
以及 `raw-sig.json` 做 RSASSA-PKCS1-v1_5 / SHA-512 签名校验；网关不验签，只取数据）。

目录里每个模型长这样：

```json
{ "id": "claude-haiku-4-5", "family": "haiku", "display_name": "Haiku 4.5",
  "provider_ids": { "first_party": "claude-haiku-4-5-20251001" },
  "context": { "window": 200000 }, "max_output_tokens": { "default": 32000 } }
```

`id` 是家族名，`provider_ids.first_party` 才是真正发给上游的 id。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `MODEL_CATALOG_URL` | `https://downloads.claude.ai/model-catalog/v1/catalog.json` | 目录地址 |
| `MODEL_CATALOG_TTL_MS` | `21600000`（6 小时） | 多久算过期 |
| `MODEL_VALIDATION` | `strict` | 消息接口是否校验模型 |

### 缓存怎么走

1. 启动时先从磁盘缓存装上（`<DATA_DIR>/model-catalog.json`），装不上就用内置清单。
2. 进程内只留一份快照。`/v1/models` **永远读内存**，不会为了这个请求出网。
3. 快照过期时，下一次访问会**在后台**刷一次，当前请求照旧用旧数据返回。
4. 拉不到就保留旧清单，并把原因记在面板的「模型目录」卡片上。

面板「设置 → 模型目录」能看到来源、条数、版本、上次拉取时间，也有「重新拉取」按钮。

### 模型校验

`MODEL_VALIDATION=strict`（默认）时，`/v1/messages` 与 `/v1/chat/completions` 的 `model`
必须在当前清单里，否则：

```json
{ "type": "error", "error": { "type": "invalid_request_error",
  "code": "model_not_found", "message": "model \"gpt-9-ultra\" 不在可用模型清单里。…" } }
```

认这几种写法：

- 家族 id：`claude-opus-5`
- 规范 id：`claude-haiku-4-5-20251001`
- 别名：`opus` / `sonnet` / `haiku` / `gpt-4o` …
- 带 `[1m]` 后缀：`claude-opus-5[1m]`（Claude Code 的 1M 上下文写法）
- 日期后缀可省：`claude-haiku-4-5` 等价于 `claude-haiku-4-5-20251001`

（最后两条跟 Claude Code 自己一致 —— 它匹配模型时会 `replace(/-\d{8}$/, "")`。）

校验读的是**当前快照**：目录刷新后，新出现的模型立刻可用，消失的立刻被拒。
想完全关掉就设 `MODEL_VALIDATION=off`。

### 控制对外返回哪些模型

目录里有的模型不一定每个账号都能用（比如 Fable / Mythos）。两处可以控制：

**面板**：「设置 → 模型目录」里有勾选清单，取消勾选即隐藏。保存后立刻生效。

**环境变量**（部署级底座，面板改不动）：

```bash
MODEL_DISABLED=claude-fable-5,claude-fable-5-1,claude-mythos-5,claude-mythos-5-1
```

两边**取并集**：env 里钉死的那些在面板上显示为禁用框。

隐藏的效果是两件事，缺一不可：

1. 不出现在 `/v1/models` 里
2. 消息接口也**拒收**（400 `model_not_found`）—— 只藏不拒的话，客户端还能硬发过去

匹配跟校验同一套规则：家族 id、规范 id、日期后缀、`[1m]` 后缀都算同一个模型。


## 定价与账本

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PRICING_URLS` | 内置候选列表 | 价目表地址，逗号分隔、依次尝试。默认依次试 raw.githubusercontent / jsDelivr / ghproxy |
| `PRICING_REFRESH_SEC` | `21600` | 运行时拉取间隔；`0` = 只用镜像内置表，不联网 |
| `PRICING_STRICT` | `off` | `on` = 拉取失败直接报错；默认静默回退到旧价 |

价目表的三个来源（优先级从高到低）：面板里手改的**覆盖值** → 运行时**拉到的** →
**镜像内置**的（打包时从 `pricing` 分支取的最新 json）。

手改的价格存在 `settings` 里，所以「立即同步」永远不会覆盖它们。

## 告警

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `ALERT_ENABLED` | `off` | 总开关。关着时规则和事件照常记录，只是不推送 |
| `ALERT_WEBHOOK_URL` | 空 | 启动时自动建一个默认 webhook 通道 |
| `ALERT_COOLDOWN_SEC` | `1800` | 全局冷却（秒） |

内置六条规则：号池没有可用账号、账号连续失败、全池失败率过高、上游持续 5xx、额度即将耗尽、
出站（代理）探测失败。条件消失时会发一条「已恢复」。

额度采样（用于算「1% 额度值多少钱」）跟着额度轮询走：每查完一个号落一行
`usage_samples`，保留 90 天。

## 数据库与备份

存储是 SQLite 单文件 `data/gateway.db`，驱动用 Node 内置的 `node:sqlite`（零依赖）。
WAL 模式下旁边还有 `gateway.db-wal`（已提交但未 checkpoint 的数据）和 `gateway.db-shm`
（共享内存索引，可重建）。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `SQLITE_SYNC` | `full` | `full` 每次提交都 fsync；`normal` 更快，但断电可能丢最近几次提交 |
| `BACKUP_ENABLED` | `on` | 每天自动备份 |
| `BACKUP_HOUR` | `4` | 备份时刻（0-23，本地时间） |
| `BACKUP_KEEP` | `3` | 保留最近几份 |

前三项也能在面板「设置 → 自动备份」里改，改完立即重排定时器，不用重启。

备份文件放在 `data/backups/gateway-YYYYMMDD-HHmmss.db`，用
`VACUUM INTO` 生成 —— **不要直接拷 gateway.db**：WAL 里尚未 checkpoint 的数据
那份文件里没有。恢复就是把备份文件改名成 `gateway.db` 放回 `data/`（先停容器）。

## 表结构怎么管

表结构只在 `packages/core/src/store/schema/models.ts` 里声明一次，
启动时自动对比真实库并补齐（加表、加列、加索引）。加字段就在对应表里加一行，
不要再写 `ALTER TABLE`。

改名、删列、改约束这类破坏性变更走同文件的 `BROKEN_MIGRATIONS`（带版本号，
按序执行一次，记在 `schema_migrations` 表里）。

## 查询怎么写

日常增删改查走 `store/orm`，不再手写 SQL：

```ts
import { dbTable, gt, inList, isNull } from "#core/store/orm/index";

interface AccountRow extends Record<string, unknown> { id: string; status: string; error_count: number }
const accounts = dbTable<AccountRow>(db, "accounts");

accounts.where({ status: "active" }).orderBy("created_at", "desc").limit(50).find();
accounts.where({ id }).first();
accounts.where({ error_count: gt(0) }).count();
accounts.insert(row);
accounts.where({ id }).update({ status: "disabled" });
accounts.where({ error_count: gt(0) }).increment({ error_count: 1 });  // 原子自增
accounts.where({ id }).remove();
```

四条硬约束：

1. **列名必须在模型里** —— 写错立刻抛，不等那条 SQL 跑到线上
2. **insert/update 只认模型里的列** —— 多传的字段被忽略并 `console.warn`
3. **没有 `where` 的 update/remove/increment 直接抛** —— 防手滑全表，真要全表得显式 `.all()`
4. **构建器不可变** —— `where()` 返回新实例，复用 repo 时条件不会互相污染

JOIN、子查询、CTE、聚合统计仍然写在 `raw.prepare` 里（`analytics/` 那些），
硬塞进这套 DSL 只会更难读。`toSql()` 可以打出最终 SQL 与参数，调试用。

## 升级前先预检

数据库迁移是**纯增量**的（只建表、加列、加索引，从不删改），但升级前还是建议先看一眼：

```bash
# 1) 停容器，把整个数据目录拷出来（WAL 也一起拷，别只拷 gateway.db）
docker stop claudegate
docker cp claudegate:/data ./data-backup-$(date +%Y%m%d)

# 2) 在本机仓库里跑预检 —— 它只操作副本，原库一个字都不动
node --experimental-strip-types packages/core/scripts/preflight.ts ./data-backup-XXXX/gateway.db
```

输出长这样：

```
结构版本：1
变更：2 项
  · add-column accounts.device_id
  · add-column accounts.cc_version
索引检查：12 个已就绪
行数：
  accounts              7
  request_logs          60
  ...
结论：纯增量变更，可以升级
```

看到 `warn` 不用慌（类型不一致、多余列都会告警但不动数据）；只有预检本身报错才别升级 ——
那种情况把输出贴出来。

升级后想回滚：拉回旧镜像 tag，用第 1 步的备份覆盖 `/data` 即可（新版本只会加列，
旧版本读到多余列不受影响）。

## 数据到底存在哪（升级丢数据的排查顺序）

数据全部在 `DATA_DIR` 指向的一个目录里（默认 `/data`，镜像里已设好），
核心是 `gateway.db` 加它的 `-wal` / `-shm` 两个伴生文件。

**升级前依次确认这三件事**：

```bash
# 1) 容器真的挂卷了吗？Mounts 为空就是没挂 —— 数据在容器的可写层，
#    一旦 docker rm 就跟着容器一起消失
docker inspect claudegate --format "{{json .Mounts}}"

# 2) 卷里到底有什么？看得到 gateway.db 才有历史数据
docker run --rm -v claudegate-data:/data alpine ls -la /data

# 3) 容器看到的路径和卷是不是同一个
docker exec claudegate ls -la /data
```

判断：

- `Mounts` 为空 → 数据从来没持久化过。每次 `docker rm` 都在删库。
  补救：以后固定用 `-v claudegate-data:/data`，并且**升级时不要删卷**
  （`docker rm -f` 不删命名卷，`docker rm -fv` 才删）
- `Mounts` 指向的是另一个卷名（比如早先用过别的名字）→ 把旧卷挂回来即可
- 卷里确实有 `gateway.db`，但面板上的数据是空的 → 看面板「数据库」页顶部显示的
  库路径与体积，那行就是服务实际读写的文件

面板「数据库」页现在会显示**当前库的绝对路径与体积**；如果启动时发现库是新建的，
日志会打两条 warn，页面顶部也会挂一条黄色提示 —— 这正是为了在「数据看起来没了」
的第一时间告诉你：你连的是个新库。
