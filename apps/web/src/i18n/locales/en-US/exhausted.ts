/* English — quota exhaustion reasons (backend sends a code, translated here) */
export default {
  upstream_type: "Upstream reported a quota error ({type})",
  window_full: "{window} is maxed out",
  rate_limit_rejected: "Upstream rate-limit header says rejected",
  usage_window_rejected: "Usage API reports {windows} maxed out",
  window_claim: "Upstream pinned the constraint to {window}",
  window_probe: "No utilisation available; probing at the earliest reset",
  proxy_note: "Proxy path decided the quota is exhausted"
};
