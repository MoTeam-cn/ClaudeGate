/* 中文 — 额度封禁原因（后端给 code，这里翻译） */
export default {
  upstream_type: "上游判定为用量上限（{type}）",
  window_full: "{window} 已打满",
  rate_limit_rejected: "上游限流头标记为 rejected",
  usage_window_rejected: "用量接口显示 {windows} 已打满",
  window_claim: "上游把约束窗口标成 {window}",
  window_probe: "没拿到利用率，按最早恢复时刻试探",
  proxy_note: "转发路径判定额度耗尽"
};
