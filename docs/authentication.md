# 控制台登录与令牌

## 路径前缀：API 跟着面板走

控制台 API 挂在**面板路径**下：`PANEL_PATH=/x9k2m` 时面板是 `/x9k2m/#/…`，
API 就是 `/x9k2m/api/…`（`/x9k2m/api/session`、`/x9k2m/api/overview`…）。
本文下面写 `/api/…` 的地方都相对这个前缀。

- 根路径的 `/api/hello` 与 `/oauth/token` 是 Claude Code 契约端点（也是 Docker 健康检查打的地址），**不**跟着走
- 面板改了路径，根上的 `<PANEL_PATH>/api/session`、`<PANEL_PATH>/api/overview` 就都是 404 —— 扫路径的脚本连入口都找不到
- 面板静态资源、签名脚本也都在 `<PANEL_PATH>/` 下（`<PANEL_PATH>/_web/pre.js`、`<PANEL_PATH><PANEL_PATH>/api/preSign/…`）

## 登录握手：CSRF + 一次性 challenge

`POST <PANEL_PATH>/api/session` 不能直接调。登录前必须先拿到两样握手凭证：

```
GET <PANEL_PATH>/api/session/challenge
→ data: { csrf, challenge, expiresAt, expiresIn }
→ Set-Cookie: cg_login=<challenge>; Path=<apiBase>/session; HttpOnly; SameSite=Strict; Max-Age=120
```

然后把它们一起交回来：

```
POST <PANEL_PATH>/api/session
X-CSRF-Token: <csrf>
Cookie: cg_login=<challenge>
{"key":"<管理员密钥>","challenge":"<challenge>"}
```

| 凭证 | 放在哪 | 挡什么 |
| --- | --- | --- |
| CSRF token | `X-CSRF-Token` 请求头 | 跨站页面读不到 challenge 的响应（同源策略），也带不了自定义头（预检过不去） |
| 一次性 challenge | `body.challenge` + `cg_login` Cookie（双提交） | 重放：120 秒过期、**用一次即废**（不管密钥对不对）；Cookie 是 HttpOnly + SameSite=Strict，跨站请求带不上 |

- 缺任意一样、或对不上 → `403 LOGIN_CHALLENGE`，**连密钥都不验**
- challenge 过期 / 已用过 → 前端自动重新拿一张重试一次
- 跨站请求：`Origin` 与 `Host` 不同源，或 `Sec-Fetch-Site` 是 `cross-site` → `403 BAD_ORIGIN`
- 密钥错 → `401 BAD_KEY`；和 /v1 一样先等 `AUTH_FAIL_DELAY_MS`（默认 2s）再回
- 登录成功后票据还是走 `Authorization: Bearer`，**不发会话 Cookie**

## 双令牌

登录一次给两张票：

| 票 | 有效期 | 用途 |
| --- | --- | --- |
| access | 2 小时 | 每个请求带在 `Authorization: Bearer` 里 |
| refresh | 30 天 | 只用来换新的 access |

access 故意做得短：它是每个请求都要带的东西，被截获的概率最高，窗口越小越好。
「用户不用重新登录」靠的是**静默刷新**，不是把 access 拉长。

## 静默刷新

前端两处触发：

1. **提前换**：access 剩余不足 90 秒时，发请求前先换一张（`POST <PANEL_PATH>/api/session/refresh`）
2. **兜底换**：收到 401 时先换再重放原请求（只重放一次，避免死循环）

刷新是单飞的 —— 并发请求共用同一次换票，不会十个请求同时去换十次。

## refresh 是一次性的

每一张 refresh 只能换一次票。实现方式是服务端只登记**一个**「当前有效的 refresh 编号」
（存在 settings 里）：换票时比对并当场清空，再登记新票的编号。于是同一张 refresh
第二次来就对不上，直接 401。

不这么做的话，30 天有效期 + 无限重放 = 一次泄露就是永久后门。

两个配套细节：

- `GET <PANEL_PATH>/api/session` 的滑动续期**只换 access、不动 refresh**。否则多标签页共用
  同一张 refresh，谁先续期就把别人的作废了，表现为「另一个标签页莫名其妙被登出」。
- 前端换票失败时会重读一次 localStorage：另一个标签页可能刚换过新票并写回存储，
  拿新票再试一次就不会误判掉线。

代价说清楚：如果服务端已经消费了 refresh、响应却在网络上丢了，前端拿不到新票，
只能重新登录一次。这是「一次性」必然的取舍 —— 宁可偶尔重登，也不要可无限重放的长期凭证。

## 作废

`DELETE <PANEL_PATH>/api/session` 会让服务端把会话「代次」+1，**所有**旧的 access 与 refresh
立刻失效（不是只清客户端手里那份）。这个接口要带有效票据（没票据 401）——
以前它被免鉴权豁免了，任何人都能把所有人的会话踢掉。改了 `data/secret` 重启同理。

## 为什么不用 Cookie

面板常跑在 `http://127.0.0.1` 或内网 IP 上：带 Secure 的 Cookie 发不出去，
不带又等于把「明文环境也能用」写成默认；反代改写 Host/Path 还容易把作用域配错，
表现是「登录成功但一刷新又回登录页」。

唯一的 Cookie 是登录握手那 120 秒的 `cg_login`（HttpOnly + SameSite=Strict），
它不承载登录态，用完即废。

## 公网暴露时的其他闸

- 所有控制台响应带 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、
  `Referrer-Policy: no-referrer`、`Content-Security-Policy: frame-ancestors 'none'`
- 跨站请求（`Origin` / `Sec-Fetch-Site` 对不上）一律 403
- core 的 `/admin/api` action 门面（`x-admin-token` / `?key=` 直连）默认**不挂到 HTTP 面**；
  本地调试要临时开就设 `ADMIN_API=on`
- 面板路径 `PANEL_PATH` 改成猜不到的名字，整套控制台（页面 + API）一起藏

## 与请求签名的关系

签名（`X-Sign` / `X-Timestamp` / `X-Nonce`）用 **access** 当 HMAC 密钥，见
[signature.md](./signature.md)。两者是叠加的：票据证明「你是谁」，签名证明
「这个请求是你此刻亲手发的」。
