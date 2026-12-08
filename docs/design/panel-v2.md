# 面板 v2 设计：可观测 / 可告警 / 可计费

> 目标版本：1.10.0 → 1.13.0（可分四步提交，一个分支内连续做完）
> 本文只讲设计与取舍；定价与计费的细节见 [pricing.md](./pricing.md)。

## 0. 一句话

现在的面板回答「**现在怎么样**」，v2 要回答「**什么时候会坏、坏了会喊我、这次花了多少钱**」。

## 1. 现状盘点

已经有了：概览（饼图 / 吞吐曲线 / 链路拓扑）、号池、请求日志、运行日志、API Key、
模板、数据库、文件、API 文档、设置，共 19 个管理接口。

四个缺口：

| 缺口 | 现在的样子 |
| --- | --- |
| 出事没人喊 | 只能自己盯着面板看 |
| 失败只有列表 | 没有「按时间聚合的失败分布」，看不出风控是从几点开始的 |
| 排查要翻日志 | 有 `id` 但没有下钻视图，看不到这条请求命中了谁、上游回了什么 |
| 不知道花了多少钱 | 有 token 数，没有金额；订阅号更是只有一个百分比 |

## 2. 数据模型

### 2.0 账号档位（Pro / Max / Ultra）—— 已经有了，只是没显示

后端早就拿到了，两处来源：

| 来源 | 字段 | 说明 |
| --- | --- | --- |
| OAuth profile | `org.type` → 映射表 | `claude_max` → `max`、`claude_pro` → `pro`、`claude_team` → `team`、`claude_enterprise` → `enterprise` |
| 用量接口 | `subscription_type` | `/api/oauth/usage` 原始返回 |
| 展示名 | `org.plan_display_name` | 上游给的人类可读名，有就优先用 |

`views.ts` 里 `usage.subscriptionType` 已经下发到面板，**前端一次都没读过**。

所以 1.10.0 只需要做展示，不需要新增采集：

- 号池列表加一列「档位」标签（Pro / Max / Ultra / Team / Enterprise / API）
- 账号详情头部加档位标签，与 `kind`（oauth / apikey）分开显示
- 拉不到时显示「未知」而不是空 —— 空白看起来像 bug，未知是事实

要注意的边界：档位来自「上一次成功刷新的用量快照」，所以

- 刚导入、还没刷新过的号 → 未知
- `apiKey` 类型的号没有订阅概念 → 显示「按量」
- 上游改档（升级/降级）后，要等下一次刷新才更新，面板上标出 `usageAt` 时间

### 2.1 已有的东西尽量不动

- `request_logs` 四个 token 字段已够算钱（`promptTokens` 不含 cache，互不重叠 —— 已核实）
- `Account.usage.windows[].utilization` + `subscriptionType` 已能拿到档位与用量百分比
- `metrics` 是内存环形桶，只保 1 小时，**不能用来做账本**

### 2.2 新增表

```ts
// 额度采样：算「1% 额度值多少钱」的唯一数据源
usage_samples(
  accountId TEXT, ts INTEGER, window TEXT,
  utilization REAL, resetsAt INTEGER
)
// 索引：(accountId, ts)

// 告警规则
alert_rules(
  id TEXT PRIMARY KEY, kind TEXT, enabled INTEGER,
  threshold REAL, windowSec INTEGER, cooldownSec INTEGER,
  channelId TEXT, createdAt INTEGER
)

// 告警事件（含是否已恢复）
alert_events(
  id TEXT PRIMARY KEY, ruleId TEXT, kind TEXT,
  firedAt INTEGER, resolvedAt INTEGER,
  payload TEXT, notified INTEGER, notifyError TEXT
)

// 通知通道
alert_channels(
  id TEXT PRIMARY KEY, kind TEXT,  // webhook | email
  url TEXT, headers TEXT, template TEXT, enabled INTEGER
)
```

不新建日志聚合表：风控信号先**从 `request_logs` 现算**（SQL group by）。
理由：单机网关的日志量（万级到十万级）现算完全够，加一张聚合表就多一份
「聚合和明细对不上」的麻烦。真到算不动的那天再补预聚合，接口形状不用改。

要给 `request_logs` 补两个索引：`(ts)`、`(account_id, ts)`。

### 2.3 请求日志补两个字段（可选开启）

```ts
upstreamRequestId: string | null   // 上游的 request-id 头，报障时唯一有用的东西
rateLimitSnapshot: string | null   // 24h 窗口的关键头，JSON 截断 512B
```

风控分析里，「同样的号，什么时候开始被限流」靠的就是这两个。
默认开（体积可忽略）；`LOG_RATE_HEADERS=off` 可关。

## 3. 六个功能

### 3.1 告警（P0）

**要解决的事**：号池全挂、上游持续 5xx、代理断掉，现在是「你恰好看到才知道」。

内置规则（都带冷却，默认 30 分钟）：

| 规则 | 触发条件 |
| --- | --- |
| 号池可用数归零 | `active == 0` |
| 单号连续失败 | 同一账号 5 分钟内 `outcome=error` ≥ 3 次 |
| 全池失败率过高 | 10 分钟内失败率 > 50% 且请求数 ≥ 10 |
| 上游持续 5xx | 10 分钟内 5xx ≥ 5 次 |
| 额度即将耗尽 | 任一窗口 `utilization ≥ 90%` |
| 代理探测失败 | 见 3.5 |

通道：**webhook 优先**（钉钉 / 飞书 / 企业微信 / bark / 自建都能收），
邮件（SMTP）第二。webhook 带一个可编辑的 JSON 模板，默认给一个通用的
`{text: "..."}` 形状 —— 那是最多平台能直接认的。

去重与恢复：同一规则在冷却期内不重复发；条件消失时发一条「已恢复」。
**不做**「每 5 分钟一直喊」，那是骚扰不是告警。

### 3.2 风控信号（P1）

**要解决的事**：一次上游风控收紧，往往先在某一批号上体现出来，但现在是混在一起的列表。

页面内容（一个页签，不进概览，避免概览过载）：

1. **失败分布**：按小时堆叠柱状图，分层是 429 / 403 / 5xx / 其他，可切「按账号」「按模型」
2. **异常账号表**：最近 24 小时失败率对比前 24 小时，涨幅最大的排前面
   （变化率用 `(r1 - r0) / max(r0, 1%)`，避免小样本炸出 1000%）
3. **风控时间线**：把「第一个 429」「第一个 403」这类事件按时间排出来，
   回答「从几点开始不对」

数据全部现算 SQL，不落预聚合。

### 3.3 请求下钻（P1）

请求日志加一列「详情」，点开一个抽屉（不是弹窗，日志场景适合从右侧滑出）：

- 基本信息：时间、耗时、状态、outcome、block 原因
- 链路：Key → 账号（当时的 deviceId / ccVersion）→ 上游模型
- token 明细：四个字段 + **本次金额**（第 4 节公式现算）
- 上游回执：`upstreamRequestId`、`rateLimitSnapshot`、`errorMessage`（原样，不美化）
- 客户端：IP、User-Agent、协议

不做「重新发送这个请求」—— 那会绕过密钥、并且可能把坏请求再打一次上游。

### 3.4 额度耗尽预测（P1）

用 `usage_samples` 的最近 24 小时斜率外推：

```
rate  = Δutilization / Δt（只用未重置的区间）
etaAt = now + (100 - utilization) / rate
```

在号池列表和账号详情里显示「预计 3 小时 20 分钟后耗尽」，同时显示样本数。
样本不足时显示「数据不足」而不是「∞」。**预测值永远带一个"预计"前缀**，
因为限额随时可能变。

### 3.5 代理与上游探测（P2）

红线是「代理失败绝不回退」，所以代理半死不活必须能提前看见。

- 复用已有的 `egress-guard` 定时探测（它本来就在打 IP 检查）
- 新增：TCP 连接耗时 + TLS 握手耗时（这两个能区分「代理挂了」和「代理活着但慢」）
- 面板显示最近 60 次探测的成功率与 P50/P95 延迟
- 连续 3 次失败 → 触发 3.1 的告警规则

上游本身不主动打（没有无副作用的健康端点，打 `/v1/messages` 会花钱），
改用「最近 10 分钟请求成功率」作为健康度。

### 3.6 用量账本（P1）

新页面「用量与费用」：

- 顶栏：今日 / 本周 / 本月 / 累计 四个数字（美元），旁边并列 **API 等值 vs 订阅实付**
- 明细表：按天 × 模型，可切「按 Key」「按账号」
- 每个订阅号一行折算结果（见 pricing.md 第 5 节）
- 导出 CSV（明细，不含密钥）

金额一律以「微美元整数」存储与传输，前端只做显示格式化。

## 4. 接口

新增（都是 `/api` 下的管理接口，走现有会话 + 签名）：

```
GET  /api/pricing                      价格表 + 当前来源 + 更新时间
PUT  /api/pricing/:model               单模型覆盖价
POST /api/pricing/reload               强制重拉远端
GET  /api/usage/money?range=day|week|month|all&groupBy=model|key|account
GET  /api/usage/money/series?from=&to=&bucket=hour|day
GET  /api/usage/subscriptions          订阅号折算（含置信度）
GET  /api/logs/request/:id             单条请求完整明细（下钻）
GET  /api/signals/failures?from=&to=&groupBy=account|model|hour
GET  /api/signals/anomalies?window=24h
GET  /api/signals/timeline?from=&to=
GET  /api/probe/egress?limit=60
GET  /api/alerts/rules
POST /api/alerts/rules
PATCH /api/alerts/rules/:id
DELETE /api/alerts/rules/:id
GET  /api/alerts/events?limit=&since=
POST /api/alerts/channels
POST /api/alerts/test/:channelId       发一条测试消息
```

返回仍然走统一信封 `{code, data, msg, time, rid}`。

## 5. 前端

| 变化 | 位置 |
| --- | --- |
| 新页面「用量与费用」 | `views/usage/`（顶栏加一个导航项） |
| 设置页新增「定价」卡 | `views/settings/parts/PricingPanel.vue`（状态 / 源地址 / 逐模型覆盖 / 手工导入） |
| 新页面「告警」 | `views/alerts/`（规则列表 + 事件流 + 通道） |
| 新页面「风控信号」 | `views/signals/` |
| 请求日志加「详情」抽屉 | `views/request-logs/parts/RequestDetail.vue` |
| 号池列表加「档位 / 预计耗尽 / 额度折美元」 | `accounts` 列 + 详情弹窗 |
| 概览加「今日花费」一张卡 | `views/overview/parts/SpendCard.vue` |

组件约定不变：单视图子组件放 `views/<name>/parts/`，样式走 `styles.scss`，
只用 naive-ui 原生件，不造渐变发光。图表继续手写 SVG（`ChartArea` / `PieChart` 已有，
柱状图补一个 `BarStack.vue`）。

## 6. 配置项

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PRICING_URLS` | 内置候选列表 | 价目表地址，逗号分隔、依次尝试（见 pricing.md 2.5） |
| `PRICING_REFRESH_SEC` | `21600` | 运行时间隔；0 关闭，只用镜像内置表 |
| `PRICING_STRICT` | `off` | on = 拉取失败直接报错，默认静默回退 |
| `PRICING_CURRENCY` | `USD` | 仅显示用，不换算 |
| `ALERT_ENABLED` | `off` | 总开关 |
| `ALERT_WEBHOOK_URL` | 空 | 快速配置一个默认通道 |
| `ALERT_COOLDOWN_SEC` | `1800` | 全局冷却 |
| `USAGE_SAMPLE_SEC` | `300` | 额度采样间隔 |
| `LOG_RATE_HEADERS` | `on` | 记录限流头快照 |
| `PROBE_INTERVAL_SEC` | `300` | 出站探测间隔 |

采样间隔 300 秒、单号单窗口一次 → 7 个号 × 3 窗口 × 288 次/天 ≈ 6000 行/天。
一个月 18 万行，SQLite 毫无压力；保留 90 天滚动删除。

## 7. 实施顺序

| 版本 | 内容 | 为什么这个顺序 |
| --- | --- | --- |
| 1.10.0 | 定价表 + **pricing 分支 CI 同步** + 计费 + 账本页 + 概览花费卡 + **档位显示** + 设置页定价卡 | 纯读，风险最低；金额数据是后面「额度折算」的输入；档位只是把已有字段显示出来 |
| 1.11.0 | 告警（规则 / 事件 / 通道 / 去重） | 收益最大：不用人守着 |
| 1.12.0 | 风控信号 + 请求下钻 | 依赖 1.10 的金额列与 1.11 的日志字段 |
| 1.11.0 | **以上 1.11 ~ 1.13 的三步全部合并到此版** | 三块共用同一批接口与页面骨架，拆开发布的收益不抵三次 CI 的噪音 |

> 实现状态（2026-12-08）：1.10.0 与 1.11.0 均已发布。1.11.0 包含告警、风控信号、
> 请求下钻、额度折算、耗尽预测、出站探测。下一步是模板市场与多语言日志。

每步都：单测 → 门禁 → main → 打标签 → CI → release notes。

## 8. 明确不做

- **用户 / 权限 / 多租户**：单人本地工具，加了只是负担
- **主题、皮肤、动画**：面板是工具，不是作品展示
- **「AI 帮你分析日志」**：无法验证的输出等于噪音
- **主动打 `/v1/messages` 做健康检查**：花钱且有副作用，用请求成功率代替
- **把订阅额度换算成 token 数**：换算成美元就够了，token 数在混用模型时没有意义

## 9. 风险与开放问题

| 风险 | 处理 |
| --- | --- |
| 定价会变 | builtin 带 `asOf` 与来源 URL；超过 90 天标黄；支持 remote / override |
| 官方页面拿不到（区域限制） | 已实测确认，所以**不解析 HTML**，只维护自己的 JSON |
| 额度折算不准 | 只在中位数样本 ≥3 时显示；永远带「估算」字样；档位倍数做一致性检查 |
| 告警刷屏 | 冷却 + 同规则不重复 + 恢复通知，三条一起才不烦 |
| 采样表膨胀 | 90 天滚动删除；单次采样一行，无 JSON 大字段 |
| 账本与上游账单对不上 | 我们算的是「按公开价折算的 API 等值」，不是实际账单；页面标题就叫「API 等值」 |

开放问题（实现时需要确认的）：

1. cache 写 5m / 1h 的区分 —— 需要读请求体的 `cache_control.ttl`，这会不会和
   「转发面一个字节都不碰」冲突？倾向：只在 `/v1/messages` 且 body < 1MB 时扫一次
   字符串 `"ttl":"1h"`，不做 JSON 解析，零分配。
2. 邮件通道要不要做 —— 单机场景下 webhook 更常用，SMTP 配置成本高。
   先只做 webhook，邮件留接口。
3. `usage_samples` 是否按「窗口重置」事件打点更省 —— 现在选等间隔采样，
   实现简单且能算斜率；如果数据量真成问题再改事件驱动。

## 会话粘性调度板（1.12.0）

概览页上的可视化调度板，回答「这个会话现在打在哪个号上」，并且能当场改。

数据来自调度器内存里的粘性表（`pool/sticky.ts`）。三种改法：

| 方式 | 适合 | 行为 |
| --- | --- | --- |
| 拖箭头 | 直观确认 | 把行尾圆点拖到右侧账号卡上 |
| 下拉框 | 快速、不用瞄准 | 选中即生效 |
| 手输查找 | 会话太多 | 按会话键前缀或名字定位并高亮（不改绑定） |

钉住（pin）的语义：

- 压过 balanced 策略的窗口限制 —— 你手动指定的，就该一直生效
- 不参与静默过期与上限淘汰
- 落 `settings.sessionPins`，重启还在
- 钉住的号临时不可用时**不会自动解绑**，这轮先走正常调度，号恢复了自动回来

会话键是 `sha256(session-id | apiKeyId)` 前 32 位，本身不可读；面板上的名字来自请求头
`x-claude-code-session-id` 前 8 位，没有该头的走 API Key 名，再没有就是「匿名调用」。

接口：`GET /api/scheduler/sticky`、`POST /api/scheduler/sticky/{pin,unpin,unpin-all}`。

## 图表：为什么最后引入了 ECharts（1.13.0）

概览的「请求链路」和「RPM/TPM 曲线」原先都是自绘 SVG，结论是**不值得自己造**：

- 链路图 180 行，画出来三个账号挤一列、连线像毛线球，看不出流向
- 曲线 154 行，手写的十字准星又大又笨，还要自己处理轴刻度、tooltip、响应式重排

换成 ECharts（按需注册 line / pie / sankey + tooltip / legend / grid，不引编辑器、地图、WebGL）：

| 图 | 之前 | 现在 |
| --- | --- | --- |
| 请求链路 | 自绘 SVG 拓扑 | 桑基图，带宽 = 请求量，颜色 = 成功率 |
| RPM/TPM | 两块自绘 SVG + 十字准星 | 一张双线图，一个 tooltip 同时给两条线的读数 |

代价：vendor 从 ~370 KiB 涨到 ~499 KiB（gzip 约 +50 KiB）。面板是本地工具，这个代价换掉 330 行难维护的绘图代码，值。

顺带删掉两个自绘组件（ChartArea.vue、TraceGraph.vue）。

## 概览页的取舍

概览只放「一眼要看」的东西：四个关键数、今日花费、卡住的号、请求结果/模型分布、吞吐曲线、请求链路。

移出去的东西：

- **会话粘性** → 独立页面 `/dispatch`（调度）。它不是「一眼要看」，而是「出问题才翻」
- **号池构成饼图** → 删掉，与顶部四个关键数重复

## 数据库：声明式迁移 + 自动备份（1.14.0）

### 为什么要改

之前表结构写在两个地方：`SCHEMA` 里手写 `CREATE TABLE`、`ADDITIONS` 里手写
`ALTER TABLE`。改一次表要同时改两处，时间一长必然对不上 —— 这次改迁移引擎时
就立刻抓到了两个「只活在 ADDITIONS 里」的列（`accounts.device_id`、
`accounts.cc_version`）和一个只活在 SCHEMA 里的列（`settings.updated_at`）。
后者的后果是设置写库直接报 `no such column`。

### 现在怎么工作

模型声明（`store/schema/models.ts`）是唯一真相，启动时 diff 后自动补：

| 现状 | 动作 |
| --- | --- |
| 表不存在 | `CREATE TABLE` |
| 缺列 | `ALTER TABLE ADD COLUMN`（NOT NULL 自动补默认值） |
| 缺索引 / 唯一约束 | `CREATE INDEX` |
| 列类型不一致 | **只告警**（SQLite 动态类型 + 重建表风险） |
| 多余列 | **不删**（删列丢数据），告警提示 |
| 破坏性变更 | `BROKEN_MIGRATIONS` 编号脚本，按序执行一次 |

版本号记在 `schema_migrations`，重复启动不会重跑。

### 备份

`VACUUM INTO` 每天凌晨 4 点（可改）生成一致快照，保留最近 3 份（可改）。
关键是它把 `-wal` 里没 checkpoint 的内容一起折进去 —— 裸拷 `gateway.db` 会丢那部分。
同一秒内多次手点也不会互相覆盖（自动加序号）。

## 查询构建器（1.15.0）

手写 SQL 的真正问题不是麻烦，是**改表名/列名时编译器帮不上忙**：字符串里的列名
写错了，要等那条 SQL 执行时才炸，而且往往在低频路径上炸给用户看。

`store/orm/` 学 GORM 的思路但不引依赖（core 维持零依赖）：

| 能力 | 写法 |
| --- | --- |
| 等值 | `where({ status: "active" })` |
| 操作符 | `where({ n: gt(0) })` —— gt/gte/lt/lte/ne/like/isNull/notNull/inList |
| IN | `where({ id: ["a","b"] })` 或 `inList([...])` |
| 逻辑 | 连续 `where` 是 AND，`orWhere` 是 OR |
| 原子自增 | `increment({ request_count: 1 })` → `SET x = x + ?` |
| 逃生舱 | `where({ raw: ["json_extract(x,'$.a') = ?", 1] })` |

四条硬约束（都有测试钉着）：

1. 列名必须在模型里，写错立刻抛
2. insert/update 只认模型里的列，多传的字段告警而不是静默丢弃
3. 没有 where 的 update/remove/increment 直接抛（防手滑全表）
4. 构建器**不可变** —— 这条是测试逼出来的：可变版本下 `events.where({id}).update()`
   之后再 `events.where({rule_id}).find()` 会带上上一条的 id 条件，SQL 里凭空多一个 AND

已迁移：`alerts/store.ts`（21 处 SQL → 0）、`store/settings.ts`（4 → 0）。
未迁移：`store/apikeys.ts`、`store/accounts/ops.ts`、日志写入与分析聚合 ——
这些要么是原子累加的 upsert、要么是 GROUP BY，改造收益低于风险，留待按需分批。
