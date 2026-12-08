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

## 2. 取价策略：CI 抓取 → **独立分支** → 打包进镜像 → 运行时增量更新

三条约束定下了这个形状：

1. 解析 HTML 必须放在能看见失败的地方（GitHub Actions），不放用户机器
2. 机器写的提交**不能进主分支** —— 否则 commit 历史被机器人淹没、每次同步还白跑一遍 CI
3. 离线/内网机器也要有「发版当天最新」的价格，所以打包时得带一份进去

### 2.1 数据流

```
GitHub Actions（每 6 小时 + 手动触发）
  │  抓 https://platform.claude.com/docs/en/about-claude/pricing
  │  解析 → PricingTable → 校验（见 2.3）
  ▼
pricing 分支                    ← 机器提交只落在这里，主分支完全不受影响
  ├── latest.json               ← 当前价格
  └── history/2026-12-08.json   ← 每天一份，价格变动可回溯
  │
  ├── 打包镜像时取出 latest.json ──► 镜像内 pricing/latest.json（compiled 层）
  │
  └── 运行时每 6 小时拉一次 ──────► data/pricing-cache.json（cached 层）
        │
        ▼
      面板「设置 → 定价」显示来源 + 时间，可手动改 / 立即同步
```

主分支只保留两样东西：解析脚本（`tools/pricing-sync/`）和一份**基线快照**
（`pricing/latest.json`，人工偶尔更新）。基线的作用是「pricing 分支不存在、
或构建时拉不到」时的兜底，保证任何情况下都能构建出带价格的镜像。

### 2.2 CI 侧

`.github/workflows/pricing.yml`：

```yaml
on:
  schedule: [{ cron: "0 */6 * * *" }]
  workflow_dispatch:
permissions:
  contents: write          # 只为了写 pricing 分支
jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { ref: pricing }          # 直接在 pricing 分支上干活
      - run: node tools/pricing-sync/sync.mjs   # 抓取 + 解析 + 校验 + 写 latest.json 与 history/
      - run: node tools/pricing-sync/parse.test.mjs
      - name: 只在真的有变化时提交
        run: |
          git config user.name  "pricing-bot"
          git config user.email "bot@claudegate.local"
          git add -A
          git diff --cached --quiet && echo "无变化" && exit 0
          git commit -m "chore(pricing): 同步官方价目表 $(date -u +%F)"
          git push origin HEAD:pricing
```

要点：

- **只写 pricing 分支**：主分支的提交历史干净，也不会触发 ci/docker
- 抓不到 / 解析失败 / 校验不过 → 一个字节都不写，CI 红，旧价格继续有效
- 价格与上次完全一致 → 不提交（避免每天一条空提交）
- `pricing` 分支第一次由 workflow 自己创建（`git checkout --orphan pricing` + 删掉工作区），
  不需要人工准备

### 2.3 校验（不通过就不写）

| 检查 | 阈值 | 为什么 |
| --- | --- | --- |
| 模型数量 | 不少于上次的 80% | 防止解析器只抓到半个表格 |
| 单价区间 | > 0 且 < 1000 USD/MTok | 防止把 \$0 或错位数字写成价格 |
| 必需字段 | input / output 必须存在 | 缺了就算解析失败 |
| 派生一致性 | cacheRead ≈ input × 0.1（容差 5%） | 不满足说明表格结构变了，宁可报错 |
| 时间戳 | asOf 必须比上次新 | 防止抓缓存页 |

### 2.4 打包时怎么拿到最新 JSON

docker job 里多一步（不依赖主分支被污染）：

```yaml
- uses: actions/checkout@v4
- name: 取最新价目表
  run: |
    if git fetch origin pricing --depth=1 2>/dev/null; then
      git show origin/pricing:latest.json > pricing/latest.json
      echo "用了 pricing 分支的版本"
    else
      echo "pricing 分支不存在，用主分支基线"
    fi
- run: docker build ...
```

镜像里同时写一个 `pricing/META.json`（`asOf`、`sourceHash`、来自哪个分支），
面板上直接显示「镜像内价格生成于 2026-12-08 16:00」。

### 2.5 运行时

```
PRICING_REFRESH_SEC = 21600     # 6 小时；0 = 关闭，只用镜像里的
PRICING_URLS = 内置候选列表     # 依次尝试，第一个成功的就用
PRICING_STRICT = off            # on = 拉取失败直接报错
```

内置候选（raw.githubusercontent 在国内经常不通，所以有备份）：

1. `https://raw.githubusercontent.com/MoTeam-cn/ClaudeGate/pricing/latest.json`
2. `https://cdn.jsdelivr.net/gh/MoTeam-cn/ClaudeGate@pricing/latest.json`
3. `https://ghproxy.net/https://raw.githubusercontent.com/MoTeam-cn/ClaudeGate/pricing/latest.json`
4. 用户自填（设置页可改）

行为：

- 带 `If-None-Match` / `If-Modified-Since`，304 直接跳过
- 成功写 `data/pricing-cache.json`，**启动优先读缓存**（重启不依赖网络）
- 失败：缓存 → 镜像内置 → 报错（三档都失败才会报）
- 校验 `asOf`：比现有旧就丢弃，防止镜像源回退

### 2.6 设置页「定价」（手动编辑第三方价格源）

设置页加一张卡，四块：

1. **当前状态**：生效来源（compiled / cached / override）、`asOf`、模型数、
   上次拉取结果（成功/失败原因）、「立即同步」按钮
2. **价格源**：可编辑的 URL 列表（每行一个，可上下移动排序）、`PRICING_REFRESH_SEC`、
   「测试连通性」按钮（只发 HEAD/GET 并显示状态码与耗时，不写入）
3. **逐模型覆盖**：表格列出所有模型，`input` / `output` / `cacheRead` 可直接改，
   改过的行打「已覆盖」标并可一键「恢复官方值」。这就是自建中转加价、或者上游临时
   改价时的入口 —— 不用等 CI
4. **手工导入**：粘贴一段同形状 JSON → 预览 diff（哪些模型变了、变成多少）→ 确认写入

覆盖值存 `settings`（跟其它面板设置一起），不落进价目表文件，
所以「同步」永远不会冲掉你手改的那几个数。

### 2.7 三层来源（最终形态）

| 层 | 来源 | 何时生效 |
| --- | --- | --- |
| compiled | 打包时从 pricing 分支取的那份 | 出厂即有，离线可用 |
| cached | 运行时拉到、存在 `data/` 的那份 | 比 compiled 新时 |
| override | 设置页手工改的单个模型 | 永远最高优先 |

面板显示例如「价格来源：GitHub 同步（2 小时前）· 覆盖 2 个模型」，
超过 7 天没更新标黄。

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
| CI 抓取与解析 | `tools/pricing-sync/`（fetch / parse / sync / fixture 回归） |
| 生成物 | `pricing` 分支的 `latest.json` + `history/`（CI 写，主分支不碰） |
| 主分支基线 | `pricing/latest.json`（人工偶尔更新，构建兜底） |
| 设置页 | `views/settings/parts/PricingPanel.vue` |
| 采样落库 | `packages/core/src/store/usage-samples.ts` |
| 折算与统计 | `packages/core/src/analytics/usage-money.ts` |
| 面板接口 | `packages/core/src/admin/get.ts` 新增 `usage.money` / `pricing` |
