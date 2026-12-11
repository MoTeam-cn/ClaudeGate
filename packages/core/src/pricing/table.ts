import type { ModelPrice, PricingTableFile } from "#core/pricing/types";

/**
 * 内置价目表。
 *
 * 来源：https://platform.claude.com/docs/en/about-claude/pricing
 * 核对日期：2026-12-08
 *
 * ===== 为什么只存 input / output 两个数 =====
 * 官方页面写明「其他模型使用标准 0.1x 乘数」，且整张表都符合：
 *     cache 读 = input × 0.1
 *     cache 写 5m = input × 1.25
 *     cache 写 1h = input × 2
 * 只存两个数，新增模型时不容易漏项；不符合这三条关系的那几个单独给覆盖值。
 *
 * 这份表是「compiled 层」——构建镜像时 CI 会用 pricing 分支上的最新 JSON 覆盖它，
 * 所以这里的数字只保证「发版当天是对的」。
 */
function p(id: string, label: string, input: number, output: number, over?: Partial<ModelPrice>): ModelPrice {
  return { id, label, input, output, ...over };
}

export function builtinModels(): ModelPrice[] {
  return [
    /* 5.x 系列的 cache 读价不是 input 的 0.1x —— 官方表里是 0.025x / 0.05x，逐个写死 */
    p("claude-fable-5-2", "Claude Fable 5.2", 8, 40, { cacheRead: 0.2 }),
    p("claude-fable-5-1", "Claude Fable 5.1", 10, 50, { cacheRead: 0.25 }),
    /* Fable 5 / Mythos 5 的 cache 读是 1.00，不符合 0.1x */
    p("claude-fable-5", "Claude Fable 5", 10, 50, { cacheRead: 1 }),
    p("claude-mythos-5-2", "Claude Mythos 5.2", 8, 40, { cacheRead: 0.2 }),
    p("claude-mythos-5-1", "Claude Mythos 5.1", 10, 50, { cacheRead: 0.25 }),
    p("claude-mythos-5", "Claude Mythos 5", 10, 50, { cacheRead: 1 }),
    p("claude-opus-5-5", "Claude Opus 5.5", 4, 20, { cacheRead: 0.2 }),
    p("claude-opus-5", "Claude Opus 5", 5, 25),
    p("claude-opus-4-8", "Claude Opus 4.8", 5, 25),
    p("claude-opus-4-7", "Claude Opus 4.7", 5, 25),
    p("claude-opus-4-6", "Claude Opus 4.6", 5, 25),
    p("claude-opus-4-5", "Claude Opus 4.5", 5, 25),
    p("claude-opus-4-1", "Claude Opus 4.1", 15, 75),
    p("claude-opus-4", "Claude Opus 4", 15, 75),
    p("claude-sonnet-5-5", "Claude Sonnet 5.5", 2, 10, { cacheRead: 0.1 }),
    p("claude-sonnet-5", "Claude Sonnet 5", 2, 10, { cacheRead: 0.2 }),
    p("claude-sonnet-4-6", "Claude Sonnet 4.6", 3, 15, { cacheRead: 0.3 }),
    p("claude-sonnet-4-5", "Claude Sonnet 4.5", 3, 15, { cacheRead: 0.3 }),
    p("claude-sonnet-4", "Claude Sonnet 4", 3, 15, { cacheRead: 0.3 }),
    p("claude-haiku-4-5", "Claude Haiku 4.5", 1, 5, { cacheRead: 0.1 }),
    /*
     * Haiku 5.5 按「这次请求的输入长度」分档：≤100k 一个价，超过另一个价。
     * tiers 按 upToTokens 升序排列，取第一个满足 promptTokens <= upToTokens 的档。
     */
    p("claude-haiku-5-5", "Claude Haiku 5.5", 0.1, 0.5, {
      cacheRead: 0.01,
      tiers: [
        { upToTokens: 100_000, input: 0.1, output: 0.5 },
        { upToTokens: Number.MAX_SAFE_INTEGER, input: 0.5, output: 2.5 }
      ]
    })
  ];
}

export function builtinTable(asOf = "2026-12-08T00:00:00Z"): PricingTableFile {
  return {
    schema: 1,
    asOf,
    sourceUrl: "https://platform.claude.com/docs/en/about-claude/pricing",
    sourceHash: "builtin",
    models: builtinModels()
  };
}
