/** 定价：数据形状。金额单位统一 USD / 百万 token */

export interface ModelPrice {
  /** 归一化后的模型 id（小写、无日期后缀、无 [1m]） */
  id: string;
  label: string;
  /** 输入 / 输出（USD per MTok） */
  input: number;
  output: number;
  /** 缓存读：官方是 input 的 0.1x，个别模型例外，所以允许单独给 */
  cacheRead?: number;
  /** 缓存写 5 分钟（input 的 1.25x） */
  cacheWrite5m?: number;
  /** 缓存写 1 小时（input 的 2x） */
  cacheWrite1h?: number;
  /**
   * 分档：输入长度超过 upToTokens 的请求用另一套价（目前只有 Haiku 5.5 需要）。
   * 按「这次请求的输入 token 数」选档，不是按模型选档。
   */
  tiers?: Array<{ upToTokens: number; input: number; output: number }>;
}

export type PriceSource = "compiled" | "cached" | "remote" | "override";

export interface PricingTableFile {
  schema: 1;
  /** 生成时间（ISO 字符串） */
  asOf: string;
  sourceUrl: string;
  sourceHash: string;
  models: ModelPrice[];
}

export interface PricingState {
  /** 生效来源：一眼看出这个价是从哪来的 */
  source: PriceSource;
  asOf: number | null;
  sourceUrl: string;
  models: number;
  /** 手工覆盖了几个模型 */
  overrides: number;
  lastFetchAt: number | null;
  lastError: string | null;
  /** 是不是该提醒更新了（超过 7 天） */
  stale: boolean;
}

/** 一次请求的 token 用量（四项互不重叠，已核实上游语义） */
export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
}

export interface CostBreakdown {
  /** 微美元（1 USD = 1e6），用整数避免浮点累积误差 */
  microUsd: number;
  /** 查不到价时为 true，金额按 0 计但会被单独统计 */
  unpriced: boolean;
  model: string;
}
