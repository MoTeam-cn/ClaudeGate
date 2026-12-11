import type { CostBreakdown, ModelPrice, TokenUsage } from "#core/pricing/types";

/**
 * 模型 id 归一化：日志里可能长这样
 *   claude-opus-5-5-20260101 / claude-opus-5-5[1m] / anthropic/claude-opus-5-5
 * 统一成 claude-opus-5-5 再去查价。
 */
export function normalizeModel(raw: string | null | undefined): string {
  let v = String(raw ?? "").trim().toLowerCase();
  if (!v) return "";
  v = v.replace(/\[1m\]$/, "");
  /* 厂商前缀（anthropic/、claude-3-5-… 之类的中转常见写法） */
  const slash = v.lastIndexOf("/");
  if (slash >= 0) v = v.slice(slash + 1);
  /* 日期后缀：-20260101，也可能带 -v1 之类的尾巴 */
  v = v.replace(/-\d{8}$/, "");
  return v;
}

/** 用于「找不到精确价格」时的模糊匹配：去掉尾部版本号再试一次 */
function looseKey(id: string): string {
  return id.replace(/-\d+(-\d+)*$/, "");
}

export function findPrice(models: ModelPrice[], model: string): ModelPrice | null {
  const key = normalizeModel(model);
  if (!key) return null;
  const exact = models.find((m) => m.id === key);
  if (exact) return exact;

  const loose = looseKey(key);
  const byLoose = models.find((m) => m.id === loose || looseKey(m.id) === loose);
  if (byLoose) return byLoose;

  /* 前缀匹配兜底：claude-opus-5-5-thinking → claude-opus-5-5 */
  const prefixed = models
    .filter((m) => key.startsWith(m.id))
    .sort((a, b) => b.id.length - a.id.length)[0];
  return prefixed ?? null;
}

/** 按输入长度选档；没有 tiers 就用基础价 */
export function priceFor(price: ModelPrice, promptTokens: number): { input: number; output: number } {
  const tiers = price.tiers;
  if (!tiers || tiers.length === 0) return { input: price.input, output: price.output };
  const hit = [...tiers].sort((a, b) => a.upToTokens - b.upToTokens).find((t) => promptTokens <= t.upToTokens);
  return hit ? { input: hit.input, output: hit.output } : { input: price.input, output: price.output };
}

/** 派生缓存价：官方关系是 读 0.1x / 写5m 1.25x / 写1h 2x */
export function cacheRates(price: ModelPrice): { read: number; write5m: number; write1h: number } {
  return {
    read: price.cacheRead ?? price.input * 0.1,
    write5m: price.cacheWrite5m ?? price.input * 1.25,
    write1h: price.cacheWrite1h ?? price.input * 2
  };
}

/**
 * 一次请求的金额（微美元）。
 *
 * 四个 token 字段互不重叠 —— 上游把 input_tokens 与两个 cache 字段分开返回，
 * 所以这里可以分别计价，不存在重复计费。这一点在实现前核实过。
 */
export function costOf(
  models: ModelPrice[],
  model: string,
  usage: TokenUsage,
  cacheTtl: "5m" | "1h" = "5m"
): CostBreakdown {
  const price = findPrice(models, model);
  if (!price) return { microUsd: 0, unpriced: true, model: normalizeModel(model) };

  const { input, output } = priceFor(price, usage.promptTokens);
  const rate = cacheRates(price);
  const writeRate = cacheTtl === "1h" ? rate.write1h : rate.write5m;

  const usd =
    (usage.promptTokens * input +
      usage.completionTokens * output +
      usage.cacheCreationTokens * writeRate +
      usage.cacheReadTokens * rate.read) /
    1_000_000;

  /* 先转成微美元整数；四舍五入到最近的 1e-6 美元 */
  return { microUsd: Math.round(usd * 1_000_000), unpriced: false, model: price.id };
}

/** 微美元 → 人类可读（面板与日志用） */
export function formatUsd(microUsd: number): string {
  const usd = microUsd / 1_000_000;
  if (usd === 0) return "$0";
  if (usd < 0.01) return "$" + usd.toFixed(4);
  if (usd < 1) return "$" + usd.toFixed(3);
  if (usd < 100) return "$" + usd.toFixed(2);
  return "$" + Math.round(usd).toLocaleString("en-US");
}
