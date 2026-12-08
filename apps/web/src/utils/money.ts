/** 微美元（后端传的是 1e-6 美元整数）→ 可读文本 */
export function fmtUsd(microUsd: number): string {
  const usd = (microUsd || 0) / 1_000_000;
  if (usd === 0) return "$0";
  if (usd < 0.01) return "$" + usd.toFixed(4);
  if (usd < 1) return "$" + usd.toFixed(3);
  if (usd < 100) return "$" + usd.toFixed(2);
  if (usd < 10000) return "$" + usd.toFixed(2);
  return "$" + Math.round(usd).toLocaleString("en-US");
}

/** 只保留数字部分（大数字卡片里用） */
export function fmtUsdValue(microUsd: number): string {
  return fmtUsd(microUsd).replace(/^\$/, "");
}
