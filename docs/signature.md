# 请求签名

面板每个管理接口请求（登录握手那三个免签入口除外）都要带三个头：`X-Sign` / `X-Timestamp` / `X-Nonce`。

## 为什么

票据（Bearer）一旦被偷，攻击者可以直接拿去用。签名要求每个请求当场算一个 HMAC
外加一次性 nonce，**重放窗口收窄到一次**，被盗票据也只能在时间窗内用一次。

## 算法

```
bodyHash = SHA256(body)
payload  = METHOD \n PATH \n TIMESTAMP \n NONCE \n bodyHash
sign     = HMAC-SHA256(key = 会话票据, payload)
```

- 时间窗 ±300 秒
- nonce 保留 360 秒，上限 5000 条，超限丢最旧
- 签名绑定路径与时间戳：签 A 拿 B 必失败

## 脚本下发链路

```
前端  →  <PANEL_PATH>/_web/pre.js               固定入口，浏览器只需要认这一个地址
        →  <PANEL_PATH><PANEL_PATH>/api/preSign/manifest.json  取清单：当前脚本在哪
        →  <PANEL_PATH><PANEL_PATH>/api/preSign/<ts>/<hash>.js 带票据取回脚本并执行
        →  window.__cgSign             挂上签名函数

路径跟着面板走：面板是 /x9k2m/，这些地址就是 /x9k2m/_web/pre.js、/x9k2m/api/preSign/…
```

地址里带构建时间戳与内容 hash，**换算法就换地址**，旧地址直接 404 —— 缓存和
「记住 URL」都没法把过期的算法留在线上。

## 脚本形态

签名程序（SHA-256 + HMAC + payload 拼接）被编译成自定义字节码，由一台内嵌的
虚拟机执行：

- 指令流与常量池 → JSON → XOR（随机 32 字节）→ base64，只有运行时才成型
- 操作码做 0..255 全排列置换，运行时反查
- 内建成员名（charCodeAt / toUpperCase / toString …）进字符串表，逐字符异或

脚本里搜不到 `sha256`、`hmac`，也搜不到 SHA-256 的 K 常量表。

## 边界（务必读）

混淆提高的是**抄走成本，不是保密**。任何人都能在浏览器里 hook `window.__cgSign`
的入参和出参，从而复现签名。它防的是「随手抄一份算法」和「票据被盗后重放」，
防不了愿意坐下来逆向的人。

签名覆盖 **METHOD/PATH/TS/NONCE/bodyHash** —— 请求体也在里面：改一个字节，
签名立刻失效（实测篡改 body 返回 401）。

实现上要在 `preParsing` 阶段把 `<PANEL_PATH>/api/*` 的 body 读成 Buffer 缓存一份，再把内容
包成新流传给下游（管理接口 body 都是小 JSON）。转发面 `/v1/*` 一个字节都不碰 ——
那边可能是几十 MB 的 prompt，缓冲会毁掉流式与内存。

## 配置

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `SIGN_MODE` | `on` | `off` 关闭 / `warn` 只记日志（灰度）/ `on` 强制 |

`warn` 模式下校验失败会打印 `[sign] ...` 日志并放行，用于观察到底是谁在发
不带签名的请求。

## 用 curl 调试

`SIGN_MODE=on` 时裸 curl 会被拒。两种办法：

1. 起容器时加 `-e SIGN_MODE=warn`（或 `off`）
2. 用面板「API 文档」页的「试一试」—— 它走的是带签名的那条链路
