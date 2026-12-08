# 定价与计费设计

> 抓取时间：2026-12-08。价格会变，所以设计的第一原则是「数据可替换、来源可追溯」，
> 而不是把一张表硬编码死。

## 1. 一个必须先说的事实：直连拿不到

实测（这台机器）：

```
curl https://docs.anthropic.com/en/docs/about-claude/pricing   → 301 → claude.com/app-unavailable-in-region
curl https://www.anthropic.com/pricing                          → 301 → claude.com/app-unavailable-in-region
curl -x <UPSTREAM_PROXY> .../pricing                            → 200，796KB，内容完整
```

也就是说：**出口 IP 被区域限制，只有走 `UPSTREAM_PROXY` 才拿得到官方页面**。
这直接决定了取价方案 —— 任何"直接 fetch 官方页面"的实现，在没配代理的机器上必然失败。

还有第二层问题：拿到的是**渲染过的 HTML**。docs 站的结构几个月就会改一次，
正则抠表格属于"今天能跑、下个月静默崩"的实现。所以：

**网关不解析官方 HTML。** 官方页面只作为「人工核对来源」，机器可读的价目表由我们自己维护。

## 2. 三层价格来源

| 层 | 内容 | 何时用 |
| --- | --- | --- |
| builtin | 随版本发布的内置表（下面第 3 节） | 默认。离线可用，永不失败 |
| remote | 一个同形状的 JSON 文件，地址由 `PRICING_URL` 指定 | 想自己维护/同步时；拉不到就静默回退 builtin |
| override | 面板里手工改的单个模型价格 | 上游临时改价、或自建中转加价时 |

优先级：override > remote > builtin。面板上永远显示「当前生效来源 + 更新时间」，
builtin 超过 90 天没更新就标黄提示「可能已过时」。

remote JSON 的形状与内置表完全一致（`ModelPrice[]`），所以自建一个静态文件、
扔在自己的对象存储上、让几台网关共享，是可行的。

## 3. 内置价目表（单位：USD / 百万 token）

价格来自 `platform.claude.com/docs/en/about-claude/pricing`（2026-12-08 核对）。

| 模型 | input | output | cache 读 | cache 写 5m | cache 写 1h |
| --- | --- | --- | --- | --- | --- |
| Claude Fable 5.2 | 8 | 40 | 0.20 | 10 | 16 |
| Claude Fable 5.1 | 10 | 50 | 0.25 | 12.50 | 20 |
| Claude Fable 5 | 10 | 50 | 1.00 | 12.50 | 20 |
| Claude Mythos 5.2 | 8 | 40 | 0.20 | 10 | 16 |
| Claude Mythos 5.1 | 10 | 50 | 0.25 | 12.50 | 20 |
| Claude Mythos 5 | 10 | 50 | 1.00 | 12.50 | 20 |
| Claude Opus 5.5 | 4 | 20 | 0.20 | 5 | 8 |
| Claude Opus 5 | 5 | 25 | 0.50 | 6.25 | 10 |
| Claude Opus 4.8 | 5 | 25 | 0.50 | 6.25 | 10 |
| Claude Opus 4.7 | 5 | 25 | 0.50 | 6.25 | 10 |
| Claude Opus 4.6 | 5 | 25 | 0.50 | 6.25 | 10 |
| Claude Opus 4.5 | 5 | 25 | 0.50 | 6.25 | 10 |
| Claude Opus 4.1 | 15 | 75 | 1.50 | 18.75 | 30 |
| Claude Opus 4 | 15 | 75 | 1.50 | 18.75 | 30 |
| Claude Sonnet 5.5 | 2 | 10 | 0.10 | 2.50 | 4 |
| Claude Sonnet 5 | 2 | 10 | 0.20 | 2.50 | 4 |
| Claude Sonnet 4.6 | 3 | 15 | 0.30 | 3.75 | 6 |
| Claude Sonnet 4.5 | 3 | 15 | 0.30 | 3.75 | 6 |
| Claude Sonnet 4 | 3 | 15 | 0.30 | 3.75 | 6 |
| Claude Haiku 4.5 | 1 | 5 | 0.10 | 1.25 | 2 |
| Claude Haiku 5.5（输入 ≤100k） | 0.10 | 0.50 | 0.01 | 0.125 | 0.20 |
| Claude Haiku 5.5（输入 >100k） | 0.50 | 2.50 | 0.05 | 0.625 | 1.00 |

### 派生规则（不给每个模型写死五个数）

官方页面明确写着「其他模型用标准 0.1x 乘数」，且表格数据全都符合：

- **cache 读 = input × 0.1**
- **cache 写 5m = input × 1.25**
- **cache 写 1h = input × 2**

所以内置表只存 `input` 与 `output` 两个数，其余按上式计算；
个别不符合的（Fable 5、Mythos 5 的 cache 读是 1.00，Haiku 5.5 是 0.01）单独给
`cacheRead` 覆盖值。这样新增模型时只填两个数，不容易漏。

### 分档（tiers）

Haiku 5.5 按输入长度分两档。表结构支持 `tiers: { upToTokens, input, output }`，
计价时按该次请求的**输入 token 数**选档。目前只有这一个模型需要，但结构先留出来。

### tokenizer 差异（影响「等价金额」的解释）

官方注明：**Claude 4.7 及之后的模型、以及 Mythos Preview 使用新 tokenizer，
同样文本约多 30% token**。所以在比较「Opus 4.6 与 Opus 4.5 谁更便宜」时，
单价一样但实际花费会因 token 数变多而上升。账本里对这类模型加一个角标提示，
不做自动折算 —— 折算系数依赖具体内容，硬套 1.3 会给出假精确的数字。

## 4. 计费公式

请求日志里四个 token 字段是**互不重叠**的（已核实：`promptTokens` 直接取上游
`usage.input_tokens`，Anthropic 把它与两个 cache 字段分开返回）：

```
cost =
  ( promptTokens        × price.input
  + completionTokens    × price.output
  + cacheCreationTokens × price.cacheWrite
  + cacheReadTokens     × price.cacheRead
  ) / 1_000_000
```

三个要注意的地方：

1. **cache 写分 5m / 1h**，日志目前不区分两者（上游只在请求里带 `ttl`）。
   默认按 5m 计；如果该请求的 body 里出现过 `"ttl":"1h"`，用 1h 价。这一项要在
   抓取请求体时顺带判断（只对 /v1 的 messages 路径，且只读 `cache_control` 字段）。
2. **模型别名要落到价格表**：`claude-opus-5-5[1m]`、`anthropic/claude-sonnet-4-5`
   这类写法先经过 model-catalog 的 normalize 再查价；查不到就记 `unpriced` 并在
   账本里单独列一行「未定价模型（N 次，token 数已统计，金额未知）」，绝不猜。
3. **金额用整数微美元存**（`microUsd`，1 USD = 1e6），避免浮点累积误差。
   显示时再除以 1e6。

## 5. 订阅额度折算成美元（本设计的重点之一）

订阅号（Pro / Max / Ultra）没有逐 token 账单，但用户想知道「这个号的额度值多少钱」。
不能拍脑袋，只能**用网关自己的数据反推**。

### 5.1 已有素材

- `Account.usage.windows[].utilization`：上游给的百分比（0-100），每个窗口一个
- `Account.usage.subscriptionType`：档位（free / pro / max / ultra），上游直接给
- 请求日志：每次请求的模型与四个 token 数

### 5.2 反推方法（首选）

对每个账号、每个窗口，记录**采样点**：`(ts, utilization, resetsAt)`。
当两次相邻采样满足「同一窗口（resetsAt 未变）且 utilization 上升 ≥ 3%」时：

```
Δtoken   = 区间内该号的加权 token 等价量（见 5.3）
capacity = Δtoken / (Δutilization / 100)      // 整个窗口 100% 折多少 token
equivUsd = capacity × 该号加权单价 / 1e6
```

单次采样噪声很大，所以取**最近 7 天内所有有效区间的中位数**，并给出样本数。
样本不足（<3 个区间）时面板显示「样本不足，暂不估算」—— 不显示数字。

这个方法的好处是自洽：它不需要知道 Anthropic 的内部限额数字，
只测量「消耗多少 token 让百分比涨 1%」。

### 5.3 加权 token 等价量

不同模型烧额度的速度不同（Opus 是 Haiku 的几十倍）。所以不能简单把 token 相加。
做法：**按 API 价格把 token 折算成美元，再用美元反推额度**：

```
Δusd = 区间内该号所有请求的成本之和（第 4 节公式）
capacityUsd = Δusd / (Δutilization / 100)
```

这比「折 token」干净得多 —— 直接得到「这个窗口的 100% 相当于多少 API 美元」，
而且天然处理了模型混用。**加权 token 那套不用做了。**

### 5.4 档位锚点（交叉验证）

官方定价页（2026-12-08）：

| 档位 | 月费 | 额度倍数 | 附赠 API credits |
| --- | --- | --- | --- |
| Free | $0 | 有限，每 5 小时 + 每周 | — |
| Pro | $20（年付 $17/月，$200 预付） | 1×（基准） | — |
| Max | $100 | 5× Pro（每 5 小时 + 每周） | $100/月 |
| Ultra | $200 | 10× Pro（每周）；无 5 小时限制 | $200/月 |

用 5.2 算出的各档位账号 `capacityUsd` 应当大致符合 1 : 5 : 10 的比例。
如果实测出来偏离很多，优先怀疑采样有问题（比如窗口中途重置），而不是急着调参。
这个比例在面板上作为「一致性检查」显示，不作为计算依据。

### 5.5 输出什么

每个订阅号一行：

- 档位（自动从 `subscriptionType` 读）
- 本周期已用金额（该窗口内请求成本之和）
- 本周期额度折美元（5.2 的结果）+ 置信度（样本数）
- **性价比**：`capacityUsd / 月费` —— 这个数字才是用户真正想看的，
  它直接回答「Max 一个月 $100 换到多少 API 等值」

### 5.6 必须写清楚的限制

- 这是**估算**，不是账单。上游随时可以调限额，历史中位数会滞后。
- 窗口重置时刻的边界样本要丢弃（跨重置的区间 Δutilization 会变小甚至为负）。
- 5 小时窗口和 7 天窗口是两个独立池子，分开算，不能相加。
- 免费号的「有限使用」没有百分比可比，直接标「无法折算」。

## 6. 实现位置

| 内容 | 位置 |
| --- | --- |
| 价格表类型与内置值 | `packages/core/src/pricing/table.ts` |
| 查价与成本计算（纯函数） | `packages/core/src/pricing/cost.ts` |
| 远端拉取与缓存 | `packages/core/src/pricing/remote.ts`（走 egress，受代理与 egress-guard 约束） |
| 采样落库 | `packages/core/src/store/usage-samples.ts` |
| 折算与统计 | `packages/core/src/analytics/usage-money.ts` |
| 面板接口 | `packages/core/src/admin/get.ts` 新增 `usage.money` / `pricing` |
