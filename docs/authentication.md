# 控制台登录与令牌

## 双令牌

登录（`POST /api/session`）一次给两张票：

| 票 | 有效期 | 用途 |
| --- | --- | --- |
| access | 2 小时 | 每个请求带在 `Authorization: Bearer` 里 |
| refresh | 30 天 | 只用来换新的 access |

access 故意做得短：它是每个请求都要带的东西，被截获的概率最高，窗口越小越好。
「用户不用重新登录」靠的是**静默刷新**，不是把 access 拉长。

## 静默刷新

前端两处触发：

1. **提前换**：access 剩余不足 90 秒时，发请求前先换一张（`POST /api/session/refresh`）
2. **兜底换**：收到 401 时先换再重放原请求（只重放一次，避免死循环）

刷新是单飞的 —— 并发请求共用同一次换票，不会十个请求同时去换十次。

## 作废

`DELETE /api/session` 会让服务端把会话「代次」+1，**所有**旧的 access 与 refresh
立刻失效（不是只清客户端手里那份）。改了 `data/secret` 重启同理。

## 为什么不用 Cookie

面板常跑在 `http://127.0.0.1` 或内网 IP 上：带 Secure 的 Cookie 发不出去，
不带又等于把「明文环境也能用」写成默认；反代改写 Host/Path 还容易把作用域配错，
表现是「登录成功但一刷新又回登录页」。

## 与请求签名的关系

签名（`X-Sign` / `X-Timestamp` / `X-Nonce`）用 **access** 当 HMAC 密钥，见
[signature.md](./signature.md)。两者是叠加的：票据证明「你是谁」，签名证明
「这个请求是你此刻亲手发的」。
