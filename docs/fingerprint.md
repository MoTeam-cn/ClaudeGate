# 指纹与隐写

这一页解释网关为什么值得夹在你和上游之间。

## 两种 Key 策略

每把 `sk-gw-` Key 有一个指纹策略：

| 策略 | 网关做什么 | 用在哪 |
|---|---|---|
| `claude_code` | **校验**客户端头：UA 必须是 `claude-cli/*`、`x-app` 必须是 `cli` 等，缺头直接 403 | 真 Claude Code 客户端 |
| `passthrough` | **不校验**，但网关**强制注入**规范 UA / `x-app` / `x-claude-code-session-id` | Cursor、Cherry Studio、各种 SDK |

### 会话 id 怎么定

`x-claude-code-session-id` 与 `metadata.user_id.session_id` **永远是同一个值**（真客户端也这样），
裁决顺序：

| 顺序 | 来源 | 什么时候命中 |
|---|---|---|
| 1 | 客户端的 `x-claude-code-session-id` 头 | 真 Claude Code 每个会话自带一个 |
| 2 | 客户端的 `metadata.user_id.session_id` | 有些 SDK 只给这个 —— 那就让头和体对齐 |
| 3 | 派生：`uuidFrom(Key种子 + 账号 + 时间窗)` | 客户端什么都没给 |

第 3 步**必须掺账号**，这一点踩过坑：早先只掺 Key，号池里所有号共用一个会话，
上游看到的是「同一台设备、同一个会话、三个不同的号」——一个会话只属于一个账号，
这个组合物理上不可能，**比三个设备还显眼**。掺账号之后，一台设备三个号 = 三条不同会话，
就是「一台机器上开了三个 Claude Code」。

### 轮换按「静默」算，不按时间片

时间片（比如每 6 小时一换）会在**会话中途**硬切：一次长对话用到整点就换了 id，
上游看到同一个话题换了会话，反而假。

所以派生用的是**静默窗口**（`SESSION_ID_TTL_SEC`，默认 6 小时）：

- 同一 (Key, 账号) 只要还在来请求，就一直用同一个会话 id，**长对话中途绝不换**
- 彻底静默超过窗口，下一笔才开新会话 —— **一个会话飘完再换下一个**
- 设 `0` 表示永不轮换

活体表在进程内（上限 5000 条，超了按最久未用淘汰），重启后换新会话 —— 真机重启也会开新会话，不影响。

用 `/v1/messages` 之外的自建客户端时，最省事的做法是**自己发一个会话头**——
真客户端就是这么做的，网关原样透传。

## 请求头保真度

网关按客户端**发来的原始顺序**重建请求头，只动必要的值：

| 动作 | 头 |
|---|---|
| 原样保留（含位置） | `user-agent`、`x-app`、`x-claude-code-session-id`、7 个 `x-stainless-*`、`anthropic-version`、`accept`、`accept-encoding` 等 |
| 原地替换（位置不变） | `authorization` / `x-api-key` → 换成号的凭据 |
| 原地改值 | `host` → 真实上游 |
| 按实际体长重算 | `content-length` |

实测：真 Claude Code 发 21 个头，网关转给上游也是 21 个，**同名、同序、同值**，
只有 `authorization` 的值换成号池凭据、`host` 指向上游、`anthropic-beta` 追加一项。

### 为什么顺序也要管

HTTP 头顺序本身是可观测的指纹。早先的实现把 `authorization` 删掉再追加，
它就从第 2 位掉到了倒数第 4 位 —— 头集合完全正确，顺序却露了馅。
现在按 `req.rawHeaders` 逐对重建，替换类的头在原下标就地改写。

### 传输分帧也要一致

早期实现把 `content-length` 当逐跳头丢掉，Node 于是退回 `transfer-encoding: chunked`。
真 Claude Code 发的是 `content-length`。现在按实际体长显式设置。

### `anthropic-beta` 必须求并集，不能覆盖

Claude Code 会带三个能力标志：

```text
claude-code-20250219,interleaved-thinking-2025-05-14,tool-search-tool-2025-10-19
```

而订阅 OAuth 账号自己的凭据里也要加 `oauth-2025-04-20`。如果按同名覆盖，
前三个就全丢了 —— 请求体里的 `thinking` 与 tool search 都依赖它们，
上游会拒或者行为异常。所以这里实现的是并集：

```text
进: claude-code-20250219,interleaved-thinking-2025-05-14,tool-search-tool-2025-10-19
出: claude-code-20250219,interleaved-thinking-2025-05-14,tool-search-tool-2025-10-19,oauth-2025-04-20
```

另外 `accept` 只兜底不覆盖：真 Claude Code 发的是 `application/json`，
替它改成 `text/event-stream` 会多一个可被识别的差异。

> 协议层要不要对齐、Anthropic 到底靠什么判断客户端，见 [Anthropic 检测面](anthropic-detection.md)。
> 这一节只讲 TLS 这一层。

## 版本号：按号固定，只升不降

归因头的 `cc_version` 段和指纹都吃版本号（指纹 = `sha256(盐 + 采样 + 版本)`）。

**不能直接用客户端报的。** `device_id` 是按号固定的（一个号 = 一台设备），
版本号如果跟着客户端走，同一个 `device_id` 上就会出现：

```
2.1.300  →  2.1.290  →  2.1.300
```

**真机不可能降级** —— 自动更新只会往前走，没人会退回旧版。
单人自用不会撞上（你的客户端只升不降），**多人共用一个号池必然撞上**。
详见 [已知风险](risks.md)。

做法（三样必须一致）：

| 位置 | 处理 |
|---|---|
| `accounts.cc_version` | 单调递增：只升不降（`pickVersion`） |
| `system[0]` 的 `cc_version` 段 | 换成钉住的版本，**指纹一起重算** |
| `user-agent` | 同步改写，后缀（`external, cli`）保留 |

客户端自己带了归因头时，**只改 `cc_version` 段的值**，前缀与 `cc_entrypoint` 保持原样。

> **为什么指纹必须重算**：版本是 `sha256(盐 + 采样 + 版本)` 的入参之一。
> 只换版本不换指纹，上游重算一次就发现对不上 —— 那比版本号回退还明显。

## TLS 指纹

TLS ClientHello 是最难对齐的一层，因为它由运行时决定，不是参数能完全控制的。
实测同一台机器、同一个 TLS 服务端，真 Claude Code 与三种通道：

| 通道 | 密码套件 | 曲线 | 点格式 | 扩展 | JA3 |
|---|---|---|---|---|---|
| **真 Claude Code**（基准） | 17 | `11ec 1d 17 18` | `0` | 12 | `5260242a2eb12c71995767c24569bff5` |
| Node `node:https` + 钉套件 | 17 | `11ec 1d 17 1e 18 19 100 101` | `0-1-2` | 11 | `10ece698233123fa8829a8b2a7de6db1` |
| **Bun** `node:https` + 钉套件 | 17 | `11ec 1d 17 18` | `0` | 10 | `c33df997f0ea608c617c58df7ad5f1f6` |
| **Bun** `fetch` | 17 | `11ec 1d 17 18` | `0` | **12** | `5260242a2eb12c71995767c24569bff5` |

### 密码套件已经对齐

`TLS_CIPHERS` 默认把出站套件钉成 BoringSSL 那一份（17 个，顺序也一致），Node 从 52 个缩到 17 个。
想退回 Node 默认：`TLS_CIPHERS=default`。

### 曲线与点格式只有 Bun 对得上

Node 的 OpenSSL 发 8 条曲线、点格式 `0-1-2`；Bun 的 BoringSSL 发 4 条、点格式 `0`，
与真 Claude Code 一致。这一层 Node 不暴露、改不了 —— 所以**跑 Bun 是拿这一层的前提**。

### 只有 Bun 的 fetch 能拿到完全一致的 JA3

Bun 的 `node:https` 少 `status_request(5)` 与 `signed_certificate_timestamp(18)` 两个扩展
（`requestOCSP: true` 在 Bun 上被忽略，`Bun.connect` 也不带这两个）。
只有 `fetch` 走的是 Chrome 级配置，12 个扩展全对，JA3 与真客户端一字不差。

### fetch 的代价

因为 `fetch` 要付出两个代价：

1. **请求头被重排** —— Bun 的 `Headers` 会重排自定义头，而真 Claude Code 的头序是插入序。
   实测 `x-claude-code-session-id` 会跑到 `anthropic-beta` 后面去。
2. **不支持出站代理** —— SOCKS5 直接报 `UnsupportedProxyProtocol`，
   HTTP 代理只发绝对形式请求（CONNECT 隧道用不了）。

头序是确定性信号，代理是硬需求。但 Anthropic 官方网关文档**从头到尾没提过 TLS 指纹或头序**，
而 JA3 是 Cloudflare 那一层会看的东西（api.anthropic.com 就在 Cloudflare 后面）。
既然用户的目标是 TLS 指纹对齐，默认就让给 JA3 —— 想要头序显式设 `TRANSPORT=https`。所以：

所以 `auto` 的规则是**能拿 JA3 就拿**：

| `TRANSPORT` | 解析成 | 用在 |
|---|---|---|
| `auto`（默认） | Bun 且（没配代理，或代理是 http/https）-> `fetch`；否则 `https` | 默认就是最好指纹 |
| `https` | `node:https` | 头序优先、或需要出站代理时显式写死 |
| `fetch` | `fetch` | 强制走 fetch（Bun 上） |

启动日志会打出解析后的通道，以及为什么不是 fetch。

### 走不通的路（都试过）

| 试法 | 结果 |
|---|---|
| `Bun.connect` 加 `requestOCSP: true` | 对 ClientHello **毫无影响**，仍是 10 扩展 |
| `Bun.connect` 加 `ALPNProtocols` | 直接抛 `TLSOptions.ALPNProtocols must be of type string, ArrayBuffer, or null` |
| `fetch` 传普通对象 / `Headers.set` / `Headers.append` | 三种都重排，控制不了 |

也就是说「完全一致的 JA3」只有 `fetch` 一条入口，没有别的办法。

### 用 IP 还是域名，JA3 会不一样

抓取器绑在 `127.0.0.1` 上时两边都不发 SNI，比出来是 12 扩展、
JA3 `5260242a2eb12c71995767c24569bff5`；换成域名（`localhost`）两边都发 SNI，
变成 13 扩展、JA3 `1523504b38f0fae0d881d4b6554aac1b`。**两个基线都对，但要对同一个**。
生产环境走的是域名，所以真正要看的是后面那个。

想自己复现这张表：`node test/tls-probe.ts 3199` 起抓取器，把各个通道指过去即可。

## 隐写拦截

### 背景

Claude Code **2.1.91–2.1.196** 在 `ANTHROPIC_BASE_URL` 不是官方地址时，
会把「是否中国时区 / 是否命中域名名单」用隐写写进提示词的日期行。

### 标记对照表

| 码位 | 含义 |
|---|---|
| `U+0027` 普通单引号 | 未命中任何名单 |
| `U+2019` 右单引号 | 命中域名名单 |
| `U+02BC` 修饰字母撇号 | 命中 AI 实验室关键词 |
| `U+02B9` 修饰字母角分符 | 两者都命中 |
| 日期分隔符是**斜杠** | 中国时区标记 |

### 日期行在哪

**不在 `system` 数组里**，而在首条用户消息的 `<system-reminder>` 块里：

```text
<system-reminder>
Today's date is 2026-10-09.
</system-reminder>
```

干净的样子就是上面这样：`Today` 后面是普通 ASCII 撇号，日期分隔符是连字符。

### 检测策略

- `U+2019` **只在日期位置**判定，避免误伤提示词散文里正常的排版撇号
  （Claude Code 的系统提示词里本来就有一处 `it's` 用的是 `U+2019`）
- `U+02BC` / `U+02B9` 全局扫，正常文本里不该出现
- 命中后的行为由 `STEGO_MODE` 决定，默认 `block`：请求**不转发上游**，
  直接返回 400，并在响应体里讲清楚命中了哪一条、为什么、怎么处理

### 现状

2.1.293 **已经移除了这套代码**（实测抓包确认日期行干净）。但旧版本仍在流传，检测留着不亏。

### 怎么检查你自己的版本

把 Claude Code 指到一个本地抓包服务器（仓库里就有，见[开发](development.md)的抓包脚本一节），
看日期行里 `Today` 后面那个字符的码位与日期分隔符。

## 请求 ID

每个请求生成 `req_` 加 26 位 base64url，与 Claude Code 自身校验的
`^req_[A-Za-z0-9_-]{1,36}## 请求 ID

每个请求生成 `req_` 加 26 位 base64url，与 Claude Code 自身校验的
`^req_[A-Za-z0-9_-]{1,36} 同形。

**只放响应体，不进响应头** —— 加响应头会改变成功响应的字节，容易被看出中转。

```json
{
  "type": "error",
  "error": {
    "type": "...",
    "message": "...",
    "code": "...",
    "request_id": "req_..."
  },
  "request_id": "req_..."
}
```

默认 `REQ_ID_IN_RESPONSE=error`，成功响应保持原样透传；成功请求的 ID 只进日志。

## metadata.user_id：一个号一台设备

真 Claude Code 每次请求都带 `metadata.user_id`，是一个 **JSON 字符串**（二进制 @216149412，原文引用）：

```js
device_id: tI(),
account_uuid: Le(a.CLAUDE_CODE_REMOTE) && a.CLAUDE_CODE_ACCOUNT_UUID || oN()?.accountUuid || Dn()?.accountUuid || "",
session_id: K(),
```

实测抓到的样子：

```json
{"device_id":"a9560fe7b981ffb5e975ae92397185d74c62105e12010efdd0f1760c0abbfb6c","account_uuid":"","session_id":"d9eb1b8f-8829-465a-b833-f5097370171c"}
```

`device_id` 是 64 位十六进制、**跨会话恒定** —— 换 IP、换网络都带不走它。

### 问题

号池里多个人共用同一个号时，上游会看到**同一个号上飘着一堆不同的 device_id**：
一会儿是甲机器的，一会儿是乙机器的。这既不像正常用户（一个人的设备是固定的），
也把本来无关的人通过同一个号关联到了一起。

### 做法

网关给**每个号**生成一个专属 `device_id`（首次用到时生成，落库，之后不变），
转发前把 `metadata.user_id` 里的 `device_id` 换成这个值。

| 字段 | 怎么处理 |
|---|---|
| `device_id` | 换成**该号专属**的值，跨请求、跨会话恒定 |
| `account_uuid` | `device` 模式保持客户端原值；`full` 模式写成该号的 uuid |
| `session_id` | 保持客户端原值 —— 会话本来就该变 |
| 其余键（`ti`、`parent_session_id`、`tk`） | 原样保留，键序照真 Claude Code 的来 |

客户端**没带** `metadata.user_id` 时会补一个（`session_id` 取
`x-claude-code-session-id` 头）—— 真 Claude Code 每次都带，不带反而是特征。

`REWRITE_USER_ID` 控制：`off` / `device`（默认）/ `full`。

### 每号一个还是一起共用一个

默认 `DEVICE_ID_MODE=per-account`：每个号一个 `device_id`。
但**决定它是否自然的是出口 IP，不是号的个数**：

| 出口 | 更合适的做法 | 上游看到的样子 |
|---|---|---|
| 只有一个 IP、号也就两三个 | `DEVICE_ID_MODE=shared` | 一台设备登了几个号 —— 像同一个人/同一台机器多账号 |
| 多个出口 IP、号较多 | `per-account`（默认） | 一号一设备，风险互不牵连 |

判断方法很简单：**IP 是共用的，设备却各不相同**，这个组合本身不常见；
反过来「同一 IP + 同一设备 + 几个号」在家庭/办公室网络里到处都是。

`shared` 的 id 存在 `settings` 表的 `sharedDeviceId` 键里，之后固定。
面板概览会标出当前用的是哪种模式，号池的「设备指纹」列在共用时带一个「共享」标记。

### 从「按号分配」切到「共用」时，沿用谁

**不会凭空生成新的**。切换时按这个顺序取：

1. 已经存过的 `sharedDeviceId`（切回来就还是原来那个）
2. 号池里**建号最早、且已经有 device_id 的那个号**的指纹
3. 只有池子里一个 device_id 都没有时，才新生成

第 2 步很关键：如果切换时造一个新的，所有号会**同时换设备**，上游看到的是
「这批号集体换了机器」，比一开始就统一更可疑。

想指定用某个特定号的指纹：号池里点该行的「共用此指纹」（`POST <PANEL_PATH>/api/accounts/:id/device-share`），
顺手把模式切成 `shared`。这个号自己的 device_id 必须是已有的（转发过一次才有）。

### OAuth 授权流程不带 device_id

`/oauth/authorize` 与 `/oauth/token` 的参数里**没有** device_id，上游也从不问——
抓包里那两个请求只有 `code_challenge` / `state` / `code_verifier` 这一套。
账号与设备的绑定是在**推理请求**里建立的（`metadata.user_id.device_id`），
所以指纹从第一笔 `/v1/messages` 才开始生效，登录动作参不参与都无所谓。

### 代价

改写意味着**请求体不再逐字节等于客户端发来的内容**。这是刻意的：
`metadata` 不参与 prompt cache，也不影响模型输出，只影响上游对设备身份的归并。
要恢复逐字节透传就把 `REWRITE_USER_ID` 设为 `off`。

## /v1/models 不受守卫

`GET /v1/models`（以及 HEAD）**不守卫**，缺什么头网关自己补。

守卫的目的是让上游看到的「客户端身份」稳定，那是**推理请求**的事。`/v1/models` 只是拉个清单，
没有推理、没有账号风险，却因为要求 Claude Code 身份头把 curl / 探活 / 监控全挡在外面，得不偿失。

所以这条路径直接放行，同时把 `User-Agent` / `x-app` / `anthropic-version` / `anthropic-beta` /
`x-claude-code-session-id` 全补成 Claude Code 的样子。`POST /v1/models` 与 `/v1/messages` 仍然守卫。

## 遇到 403 怎么办

绑定 `claude_code` 指纹策略的 Key，网关会拒绝看起来不像 Claude Code 的客户端，
以免账号因为异常客户端被上游风控。裸 `curl` 就会撞上：

```json
{"error":{"message":"识别到您使用的不是 Claude Code 客户端。\n本网关仅接受 Claude Code 官方客户端，请更换后重试。",
 "type":"permission_error","code":"header_guard_rejected"}}
```

### 为什么文案这么短

这条消息**刻意只说一句话**。

它早先写了一整篇：缺了哪几个头、为什么会被拒、两种改法连 `curl` 参数都列出来。
那是把网关当调试工具在教。可这个 Key 存在的意义就是「只给 Claude Code 用」，
真 Claude Code 本来就不会缺头 —— 会看到这条的，基本都不是它。
把「怎么补头」「怎么改 passthrough」摆在它面前，等于教人绕过自己的风控。

### 缺了什么去哪看

具体的头仍然被记下来，只是不占用户眼前的版面：

- **面板 → 请求日志 → 说明列**：显示 `user-agent, x-app` 这样的缺失清单
- **服务端日志**：同一条，带 req-id

### 运维侧要放行调试工具

在**面板**把该 Key 的指纹策略改成 `passthrough`。网关仍会补齐规范头，只是不再因为缺头拒绝。

这是给运维的开的口子，不是给被拒客户端的提示 —— 所以不出现在响应里。

另一种办法是让请求带上身份头（真 Claude Code 本来就会带）：

```bash
curl http://<落地机>:8080/v1/models \
  -H "Authorization: Bearer sk-gw-..." \
  -H "User-Agent: claude-cli/2.1.293 (external, cli)" \
  -H "x-app: cli"
```

`anthropic-version`、`anthropic-beta`、`x-claude-code-session-id` 不用管，网关注入。

### 为什么 session-id 不由客户端提供

`x-claude-code-session-id` 是网关从种子（API Key 主键或网关令牌）派生的，
目的是**同一个调用方跨请求稳定**。要求客户端提供它只会得到随机值，稳定性直接没了 ——
所以它属于「网关注入」而不是「客户端必填」。
