# claude-gateway 规格（锁定版）

决策日期 2026-10-09。以下为已拍板项，实现以此为准。

## 1. 锁定决策

| # | 议题 | 决策 |
|---|---|---|
| 1 | 请求头守卫 | **按 Key 区分**：绑定了 Claude Code 指纹的 Key 走 strict 守卫；其他 Key 不守卫，但由网关注入规范指纹（UA / x-app / session-id / 去隐写） |
| 2 | 隐写命中 | **直接 Block**，响应体里说明本次为什么报错；同时按请求 ID 记录日志 |
| 3 | 号池导入 | 面板逐个 OAuth 登录 + 批量粘贴 refresh_token + 导入 Console API Key 列表（不做 ~/.claude 凭据文件导入） |
| 4 | 调度策略 | **会话粘性 + 轮询**：同一会话尽量固定一个号，号挂了才切；新会话轮询分配 |
| 5 | 日志存储 | **SQLite**，用 Node 内置 node:sqlite（零外部依赖） |
| 6 | 面板鉴权 | **首次启动自动派发登录密钥**，日志打印一次；登录密钥由主密钥单向派生，盘上只存 scrypt 哈希；面板内可重置。`ADMIN_TOKEN` 仅作逃生口 |
| 7 | 配额限速 | 支持限速与额度，但**做成可控开关**，默认关闭 |
| 8 | 号池凭据 | 订阅 OAuth 与 Console API Key **都支持**，默认订阅 OAuth |

## 2. 请求 ID 约定

- 每个请求生成一个 ID，格式为 req_ 加 26 个 base64url 字符。
  之所以用 req_ 前缀：Claude Code 自身校验的是 ^req_[A-Za-z0-9_-]{1,36}$，
  沿用同一形状便于客户端日志与服务端日志两侧对齐。
- **不进响应头**。按决策只放在**响应体**里：
  - 顶层 request_id 字段
  - 同时放进 error.request_id，方便各类 SDK 取用
- 成功响应默认不改写上游响应体（保证 Anthropic 原生透传保真）；
  成功请求的 ID 只进日志，靠日志检索定位。
  需要成功响应也带 ID 时，把 REQ_ID_IN_RESPONSE 设为 always。

## 3. 隐写拦截约定

检测规则（来自对 Claude Code 2.1.91 至 2.1.196 隐写标记机制的还原）：

| 规则 | 判定 |
|---|---|
| Today 与 s date is 之间的撇号不是 U+0027 | 命中，按码位区分含义 |
| 日期分隔符是斜杠而不是连字符 | 命中，表示中国时区标记 |
| 文本里出现 U+02BC 或 U+02B9 | 命中（这两个字符在正常文本里几乎不会出现） |

四个撇号的语义：

| 码位 | 含义 |
|---|---|
| U+0027 正常单引号 | 未命中任何名单 |
| U+2019 右单引号 | 命中域名名单 |
| U+02BC 修饰字母撇号 | 命中 AI 实验室关键词 |
| U+02B9 修饰字母角分符 | 两者都命中 |

拦截时响应体给出可读原因，例如：检测到 Claude Code 隐写标记，Today 后的撇号是 U+2019，
表示本机域名命中域名名单；该标记会把用户地域与中转站信息回传上游，已拦截。

STEGO_MODE 三档，默认 block：

| 值 | 行为 |
|---|---|
| block | 拒绝请求，返回错误（默认） |
| strip | 清洗标记后转发，仍记录日志 |
| log | 只记录，不改请求 |

## 4. 错误响应形状

Anthropic 路径：

    {
      "type": "error",
      "error": { "type": "...", "message": "...", "request_id": "req_..." },
      "request_id": "req_..."
    }

OpenAI 路径：

    {
      "error": { "message": "...", "type": "...", "code": "...", "param": null, "request_id": "req_..." },
      "request_id": "req_..."
    }

## 5. 模块规划

    src/
      ids.ts                请求 ID
      security/
        stego.ts            隐写检测与清洗
        inspect.ts          请求体检（隐写 + 指纹），产出裁决
      store/
        db.ts               node:sqlite 打开与建表
        accounts.ts         号池
        apikeys.ts          API Key
        logs.ts             请求日志与运行日志
      pool/
        scheduler.ts        会话粘性 + 轮询
      middleware/
        apikey.ts           Key 鉴权 + 守卫策略 + 配额
      routes/               对外协议路由（Fastify 与老入口共用同一张路由表）

  # 注：旧的手写面板（panel/html.ts + panel/api.ts）已在 2026-12 删掉。
  # 现在控制台是 apps/web（Vue 3 + naive-ui）+ apps/api（Fastify 门面）两个 workspace。

## 6. 分阶段交付

1. **第一阶段**：请求 ID + 隐写检测与拦截 + 测试
2. 第二阶段：SQLite 存储层（号池 / Key / 日志）
3. 第三阶段：调度器 + 按 Key 守卫 + 配额开关
4. 第四阶段：面板（登录、号池、Key、日志、设置）
5. 第五阶段：文档、部署、全量回归

## 7. 已知风险

- Anthropic 2026-02-19 更新文档，禁止第三方使用 Free/Pro/Max 订阅的 OAuth 令牌代路由请求，
  要求改用 Console API Key。号池默认走订阅 OAuth，属条款灰色地带，由使用者自担。
- node:sqlite 在 Node 22.5 至 23.3 需要 --experimental-sqlite 标志；Node 23.4 及以上默认可用。
- 隐写检测基于已知机制。若上游改变手法，需要同步更新 src/security/stego.ts 的规则表。

---

## 8. 实现状态（2026-10-09 收尾）

五个阶段全部交付，tsc --noEmit 0 错误，309 项断言全绿（smoke 84 + stego 56 + pool 95 + usage 74）。

| 阶段 | 内容 | 状态 |
|---|---|---|
| 一 | 请求 ID + 隐写检测拦截 | 完成 |
| 二 | SQLite 存储层（号池 / API Key / 请求日志 / 运行日志 / 设置） | 完成 |
| 三 | 调度器 + 按 Key 守卫 + 可控配额 | 完成 |
| 四 | 内置管理面板 | 完成 |
| 五 | 文档与部署 | 完成 |

## 9. 实现期补充的约定

### 配额只统计真正转发出去的请求
被守卫、隐写或配额自己拦下的请求不计入用量。否则被拒的请求会不断推高自己的计数，形成自锁。

### 用量写入攒批
node:sqlite 是同步 API，会阻塞事件循环。运行日志与 API Key 用量都先在内存攒批，
分别每 400ms 与 3s 落库；面板读用量时走 quota.usageToday，把攒批中的增量也算进去。

### 面板接口形状（2026-12 改造后）
控制台改成 REST：`apps/web` 里是 Vue 3 + naive-ui，`apps/api` 里是 Fastify 门面，
把路径与动词翻译成 core 的 action 名（一套实现、两个门面，见 `docs/architecture.md`）。
旧的 `/panel/api?action=` 单端点与 `X-Admin-Token` 已经不存在。

鉴权用 `Authorization: Bearer <ticket>`（HMAC 票据，12 小时、滑动续期，
新票据放在 `x-cg-renew-token` 响应头）。登录密钥首次启动自动派发并在日志打印一次，
主密钥存 `data/admin.json` 并镜像到 `.env`，登录密钥由主密钥单向派生，面板内可重置。
所有接口返回 `{ code, data, msg, time, rid }` 信封。
面板返回的账号视图绝不包含 access_token / refresh_token / api_key 原文，只回布尔与预览。

### 号池的账号计数
账号请求数不逐请求更新（避免每请求一次写），面板的统计一律从 request_logs 聚合。

### 老数据迁移
启动时若号池为空且存在 data/credential.json，自动把它迁成一个账号，升级不丢登录态。

### 故障转移语义
上游返回 401 / 403 / 429 / 5xx 才冷却账号（分别 10 分钟 / 10 分钟 / 1 分钟 / 30 秒）；
4xx 里的客户端错误不牵连账号。冷却期内调度器跳过该号，并清掉指向它的会话粘性。

---

## 10. 用量与额度（2026-10-09 补充）

### 需求
1. token 与 usage 统计要准
2. 支持去上游查 API Key 额度
3. OAuth 账号也要能看用量
4. 特定错误码要标记账号并禁用，到额度重置或手动启用才恢复

### 上游能力（从 Claude Code 2.1.293 二进制还原）
- **OAuth 用量**：GET /api/oauth/usage
  - 响应：subscription_type、rate_limits_available、
    rate_limits{ five_hour / seven_day / seven_day_opus / seven_day_sonnet /
    seven_day_oauth_apps / seven_day_overage_included } 各含 utilization 与 resets_at，
    extra_usage{ is_enabled, monthly_limit, used_credits, utilization, currency }，
    以及 limits[] 数组（status 取 allowed / allowed_warning / rejected）
  - 该接口对 API Key、Bedrock、Vertex 会话不适用，rate_limits 恒为 null
- **限流响应头**（只出现在订阅流量上）
  - anthropic-ratelimit-unified-status：allowed / allowed_warning / rejected
  - anthropic-ratelimit-unified-5h-reset、-7d-reset：unix 秒
  - anthropic-ratelimit-unified-5h-utilization、-7d-utilization（**0-1 的小数**，见下方「用量单位」）
  - anthropic-ratelimit-unified-grace-5h-utilization、-7d-utilization（同样是 0-1，官方对这两个做 clamp(0,1)）
  - anthropic-ratelimit-unified-overage-disabled-reason：
    overage_not_provisioned / org_level_disabled / org_level_disabled_until / out_of_credits /
    seat_tier_level_disabled / member_level_disabled / seat_tier_zero_credit_limit /
    group_zero_credit_limit / member_zero_credit_limit / org_service_level_disabled /
    no_limits_configured / fetch_error / unknown
  - anthropic-ratelimit-{requests,tokens,input-tokens,output-tokens}-{limit,remaining,reset}
- **额度耗尽的错误分类**（取自客户端自身的分类表）
  - billing_error（官方文案 usage limit reached — check plan）
  - 消息含 credit balance is too low
  - 消息含 usage credits are required / extra usage is required
  - 消息含 reached your specified ... usage limits
  - 429 且 unified-status 为 rejected

### 实现约定
- 记账四维：input_tokens、output_tokens、cache_creation_input_tokens、cache_read_input_tokens
- 流式用量必须在每个分片上同步抄进记账对象。原因：ServerResponse 的 close 事件可能早于
  await 之后的赋值，收尾时再写就来不及落库（这是测试跑出来的竞态）
- 账号新增状态 exhausted，与 error / disabled 并列
- 恢复时刻取 5h / 7d 重置里最早的一个，再封顶 6 小时；到期由调度器在挑号时按需复活，
  不做时间节流（节流会让刚到点的号多关一会儿）
- Console API Key 没有用量接口，改为从响应头观察并落库；面板对这类账号明确显示「查询失败」原因
- 面板动作新增 account.usage（查用量，可单个或全部）与 account.revive（解除封印，可单个或全部）
- 手动「启用」一个 exhausted 账号时，同时清空封印，不需要额外点一次恢复

## 模型目录（2026-10-09）

- 来源：`https://downloads.claude.ai/model-catalog/v1/catalog.json`，从 Claude Code 二进制还原。
- 模块：`src/model-catalog.ts`（拉取 + 解析 + 内存快照 + 磁盘兜底）。
- `/v1/models` 只读内存快照，不按请求出网；过期时后台刷新。
- 内置兜底清单与 Claude Code 2.1.293 编译进去的 seed 对齐（22 个模型）。
- `/v1/messages` 与 `/v1/chat/completions` 校验 model，`MODEL_VALIDATION=off` 可关。
- 面板「设置 → 模型目录」可看状态与手动重拉。

## 模型隐藏清单（2026-10-09）

- 面板勾选（`models.disable`，存 settings 的 `modelDisabled`）+ 部署级 `MODEL_DISABLED`，取并集。
- 隐藏 = 不在 `/v1/models` 出现 **且** 消息接口拒收（400 `model_not_found`）。
- `catalogStatus.count` 是**对外**条数，`total` 才是目录全量。

## 请求日志字段（2026-10-09 修正）

- 视图列名必须跟 `store/logs.ts` 的 `queryRequests` 返回一致。
- 曾经写成 `reqId`/`ip`/`keyName`/`tokensIn`/`blocked`，五个全对不上，整片列渲染成 `-`。
- 正确：`id`/`clientIp`/`apiKeyName`/`promptTokens`/`completionTokens`/`outcome`。
- 面板测试里有反向断言钉住这件事。

## 用量字段名（2026-10-09 修正）

从二进制里的 Zod schema 抠出来的权威形状：

```js
rate_limits: { limits: [{ kind, group, percent, resets_at, scope, severity, is_active }] }
```

- 百分比字段叫 **`percent`**（0-100），**不叫 `utilization`**。读错就恒为 null，
  面板表现为「有窗口但没数字」。老的 `utilization` 仍然兼容。
- `resets_at` 是 **ISO 8601 字符串**，不是 unix 秒。
- `scope` 是 `{ model: { display_name }, surface: { display_name } }`，不是 `{ label }`。
- `is_active` 是服务端挑的头条行，面板上标「当前」。
- `kind` 是行名（`session` / `weekly_all` / `weekly_scoped`），`group` 是分组（`session` / `weekly`）。
- 数组可能在顶层 `limits`，也可能嵌在 `rate_limits.limits` 下，两种都认。

## 用量单位（2026-10-10 修正）

同一个「用了多少」有三种字段，**单位不同**，混用会让面板上的百分比差 100 倍。
三条证据都从 Claude Code 2.1.293 二进制里抠出来（原文引用）：

1. 响应体 `rate_limits.<窗口>.utilization` 与 `limits[].percent` 都是 **0-100**。
   Zod schema 的 describe 写得很直白：
   ```
   utilization: k().nullable().describe("Percentage of the window used, 0-100.")
   percent:     k().describe("Share of the window used, 0-100.")
   ```
2. 官方 /usage 对话框直接把它当百分数打印：
   ```
   i.push(`${r}: ${Math.floor(l.utilization)}% used${u}`)
   ```
3. 响应头 `anthropic-ratelimit-unified-*-utilization` 是 **0-1 的小数**。
   `unifiedWindows` 字段的 describe：
   ```
   utilization is the fraction of the window used (usually 0-1, same scale as the
   top-level utilization field; values above 1 occur when usage legitimately runs
   past a window's cap)
   ```
   客户端把它转成响应体形状时要乘 100（原文引用，`cun` 函数里）：
   ```
   let o=(s)=>s?{utilization:s.utilization*100, resets_at:new Date(s.resets_at*1000).toISOString()}:void 0
   ```
   渲染时也是先乘 100（原文引用）：
   ```
   used_percentage: UPt(ot.five_hour.utilization)   // UPt(e)=Math.round(e*1000)/10
   ```
   近限流提醒的阈值也印证了这一点：`thresholds:[{utilization:0.9,...}]`。

### 落地规则

- **响应体**里的 `percent`、`used_percent`、`percentUsed`、`percent_used`、裸 `utilization`
  一律除以 100。单位由**字段名**决定，不看数值大小 ——
  早先写成「超过 1.5 才除以 100」，`percent` 为 1（1%）会被当成 1.0 渲染成 100%。
- **响应头**里的 `-5h-utilization` / `-7d-utilization` 原样使用，**不再除以 100**。
  这条曾经写反了：凡是靠响应头取额度的账号（Console API Key、以及还没查过用量接口的订阅号）
  都会少 100 倍。
- 内部表示统一是 **0-1 的小数**，只在渲染时乘 100（`src/panel/views.ts` 的 `usageRow`）。
- 面板的用量单元格会把上游原文挂在 `title` 上，对不上数时先看原文，别猜。
