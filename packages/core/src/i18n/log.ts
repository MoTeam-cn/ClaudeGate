import type { LogLocale } from "#core/types";

/**
 * 后端日志的文案表。
 *
 * 为什么不用现成的 i18n 库：core 是零依赖的（只用 Node 内置），
 * 而且日志只需要「键 → 两种语言 + 占位符替换」，几十行就够。
 *
 * 约定：
 *   - 键名按模块分组：panel.*（面板操作）、pool.*（号池）、boot.*（启动）
 *   - 占位符写 {name}，值是字符串/数字
 *   - 没登记的键原样返回 —— 宁可露原文，也不要吞掉一条日志
 */
type Entry = { "zh-CN": string; "en-US": string };

export const LOG_MESSAGES: Record<string, Entry> = {
  "catalog.fetched": {
    "zh-CN": "模型清单：拉到 {n} 个模型（version {version}）",
    "en-US": "catalog: fetched {n} model(s) (version {version})"
  },
  "req.modelNotInCatalog": {
    "zh-CN": "[{rid}] 模型不在清单里：{model}",
    "en-US": "[{rid}] model not in catalog: {model}"
  },
  "req.compactSkipGuard": {
    "zh-CN": "[{rid}] 压缩请求，跳过上下文检查（约 {n} tokens）",
    "en-US": "[{rid}] compaction request, skipping context guard (~{n} tokens)"
  },
  "req.egressBlocked": {
    "zh-CN": "[{rid}] 出口异常，已拒绝转发：{why}",
    "en-US": "[{rid}] egress check failed, refusing to forward: {why}"
  },
  "req.upstreamError": {
    "zh-CN": "[{rid}] 上游 {status}：{msg}",
    "en-US": "[{rid}] upstream {status}: {msg}"
  },
  "req.abortedBeforeFirstByte": {
    "zh-CN": "[{rid}] 重试后仍在首字节前中断：{msg}",
    "en-US": "[{rid}] aborted before first byte even after retry: {msg}"
  },
  "boot.egressFatalHint": {
    "zh-CN": "修好代理再启动，或用 IP_CHECK=off 显式跳过这项检查",
    "en-US": "fix the proxy and restart, or skip this check explicitly with IP_CHECK=off"
  },
  "boot.listening": {
    "zh-CN": "已监听 {addr}:{port}",
    "en-US": "listening on {addr}:{port}"
  },
  "boot.poolEmpty": {
    "zh-CN": "号池为空：打开面板添加账号，或访问 /login 走 OAuth 授权",
    "en-US": "pool is empty: add an account in the panel, or visit /login to authorise via OAuth"
  },
  "boot.startFailed": {
    "zh-CN": "启动失败：{error}",
    "en-US": "startup failed: {error}"
  },
  "boot.shutdown": {
    "zh-CN": "收到 {sig}，正在退出",
    "en-US": "received {sig}, shutting down"
  },
  "usage.sweepDone": {
    "zh-CN": "额度轮询完成：{n} 个号，失败 {failed}",
    "en-US": "usage sweep: {n} account(s), {failed} failed"
  },
  "usage.sweepFailed": {
    "zh-CN": "额度轮询失败：{error}",
    "en-US": "usage sweep failed: {error}"
  },
  "usage.loopOff": {
    "zh-CN": "额度轮询：关闭",
    "en-US": "usage polling: off"
  },
  "usage.loopOn": {
    "zh-CN": "额度轮询：开启，间隔 {sec}s",
    "en-US": "usage polling: on, every {sec}s"
  },
  "proxy.retryAfterRefresh": {
    "zh-CN": "上游 401，换票后同号重试：{account}",
    "en-US": "upstream 401, refreshed token and retrying on the same account: {account}"
  },
  "proxy.tokenDead": {
    "zh-CN": "上游 401（令牌已失效）：{who}",
    "en-US": "upstream 401 (token dead): {who}"
  },
  "pool.reviveFailed": {
    "zh-CN": "解除额度封印失败：{error}",
    "en-US": "pool: revive failed: {error}"
  },
  "pool.saveRateLimitFailed": {
    "zh-CN": "保存限流快照失败：{error}",
    "en-US": "pool: saving rate-limit snapshot failed: {error}"
  },
  "boot.envLoaded": {
    "zh-CN": "env：从 {path} 补进 {n} 项",
    "en-US": "env: {n} key(s) loaded from {path}"
  },
  "boot.proxyInvalid": {
    "zh-CN": "出站代理配置有误：{error}",
    "en-US": "outbound proxy misconfigured: {error}"
  },
  "boot.proxyActive": {
    "zh-CN": "出站代理 {proxy}",
    "en-US": "outbound proxy {proxy}"
  },
  "boot.metricsWarmed": {
    "zh-CN": "吞吐曲线：从请求日志回填 {n} 条（近 1 小时）",
    "en-US": "throughput: warmed {n} row(s) from the request log (last hour)"
  },
  "boot.freshDb": {
    "zh-CN": "数据目录是空的，正在新建数据库：{file}",
    "en-US": "data dir is empty, creating a fresh database: {file}"
  },
  "boot.freshDbHint": {
    "zh-CN": "如果你是从旧版本升级，请确认 volume 挂到了 {dir}（docker inspect 看 Mounts）",
    "en-US": "upgrading? make sure the volume is mounted at {dir} (see docker inspect Mounts)"
  },
  "boot.dbOpened": {
    "zh-CN": "数据库：{file}",
    "en-US": "database: {file}"
  },
  "boot.schemaMigrated": {
    "zh-CN": "数据库结构 v{v}：{steps}",
    "en-US": "schema v{v}: {steps}"
  },
  "boot.schemaWarn": {
    "zh-CN": "数据库结构提示：{detail}",
    "en-US": "schema notice: {detail}"
  },
  "catalog.loadedFromDisk": {
    "zh-CN": "模型清单：从磁盘缓存装入 {n} 个模型",
    "en-US": "catalog: loaded {n} model(s) from disk cache"
  },
  "catalog.cacheReadFailed": {
    "zh-CN": "模型清单：缓存读取失败（忽略）：{error}",
    "en-US": "catalog: cache read failed (ignored): {error}"
  },
  "catalog.cacheWriteFailed": {
    "zh-CN": "模型清单：缓存写入失败（忽略）：{error}",
    "en-US": "catalog: cache write failed (ignored): {error}"
  },
  "catalog.fetchFailed": {
    "zh-CN": "模型清单：拉取失败 {error}",
    "en-US": "catalog: fetch failed {error}"
  },
  "catalog.usingStale": {
    "zh-CN": "模型清单：{error}，继续用旧数据",
    "en-US": "catalog: {error}, keeping stale data"
  },
  "catalog.fetchError": {
    "zh-CN": "模型清单：拉取出错：{error}",
    "en-US": "catalog: fetch error: {error}"
  },
  "egress.fatal": {
    "zh-CN": "出口异常：{summary}",
    "en-US": "egress check failed: {summary}"
  },
  "egress.warn": {
    "zh-CN": "出口提醒：{summary}",
    "en-US": "egress warning: {summary}"
  },
  "egress.ok": {
    "zh-CN": "出口自检：{summary}",
    "en-US": "egress check: {summary}"
  },
  "adminkey.generated": {
    "zh-CN": "登录密钥：首次派发主密钥 → {file}",
    "en-US": "admin key: master secret generated → {file}"
  },
  "adminkey.fromSecret": {
    "zh-CN": "登录密钥：沿用 ADMIN_SECRET 派发",
    "en-US": "admin key: derived from ADMIN_SECRET"
  },
  "adminkey.rotated": {
    "zh-CN": "登录密钥：主密钥变了（指纹 {fp}），已重新派生",
    "en-US": "admin key: master secret changed ({fp}), re-derived"
  },
  "adminkey.writeFailed": {
    "zh-CN": "登录密钥：写不进 {env}，主密钥只在 {file}",
    "en-US": "admin key: cannot write {env}, master secret lives in {file}"
  },
  "backup.pruned": {
    "zh-CN": "备份清理：删除 {name}",
    "en-US": "backup: pruned {name}"
  },
  "backup.pruneFailed": {
    "zh-CN": "备份清理失败 {name}：{error}",
    "en-US": "backup: prune failed for {name}: {error}"
  },
  "backup.done": {
    "zh-CN": "备份完成：{name}（{kb} KB）",
    "en-US": "backup: done {name} ({kb} KB)"
  },
  "backup.failed": {
    "zh-CN": "备份失败：{error}",
    "en-US": "backup: failed: {error}"
  },
  "backup.scheduled": {
    "zh-CN": "自动备份：{state}，每天 {hour}:00，保留 {keep} 份 → {dir}",
    "en-US": "backup: {state}, daily at {hour}:00, keep {keep} → {dir}"
  },
  "alert.sendFailed": {
    "zh-CN": "告警发送失败（{kind}）：{error}",
    "en-US": "alert: send failed ({kind}): {error}"
  },
  "alert.recoverFailed": {
    "zh-CN": "恢复通知发送失败（{kind}）：{error}",
    "en-US": "alert: recovery notice failed ({kind}): {error}"
  },
  "pool.revived": {
    "zh-CN": "额度重置后恢复了 {n} 个账号",
    "en-US": "pool: revived {n} account(s) after quota reset"
  },
  "pool.sessionPinned": {
    "zh-CN": "会话 {session} 已钉到账号 {account}",
    "en-US": "pool: session {session} pinned to account {account}"
  },
  /* ---------- 面板：账号 ---------- */
  "panel.accountCreated": {
    "zh-CN": "面板：新建账号 {id}（{kind}）",
    "en-US": "panel: account created {id} (kind={kind})"
  },
  "panel.tokenRefreshedForUsage": {
    "zh-CN": "账号 {id} 的 access_token 已过期，额度查询前先换了一次票",
    "en-US": "account {id}: access token had expired, refreshed before the usage query"
  },
  "panel.accountRenamed": {
    "zh-CN": "面板：账号 {id} 名称补全为 {name}",
    "en-US": "panel: account {id} display name filled in as {name}"
  },
  "panel.accountDeleted": {
    "zh-CN": "面板：删除账号 {id}",
    "en-US": "panel: account deleted {id}"
  },
  "panel.accountRefreshed": {
    "zh-CN": "面板：刷新账号信息 {n} 个",
    "en-US": "panel: refreshed profile of {n} account(s)"
  },
  "panel.batchImport": {
    "zh-CN": "面板：批量导入 成功 {created} / 失败 {failed}",
    "en-US": "panel: batch import created={created} failed={failed}"
  },
  "panel.revivedAll": {
    "zh-CN": "面板：解除 {n} 个账号的额度封印",
    "en-US": "panel: revived {n} exhausted account(s)"
  },
  "panel.revivedOne": {
    "zh-CN": "面板：解除账号 {id} 的额度封印",
    "en-US": "panel: revived exhausted account {id}"
  },
  "panel.usageQueried": {
    "zh-CN": "面板：查询 {n} 个账号的用量",
    "en-US": "panel: usage queried for {n} account(s)"
  },
  "panel.tokenRefreshAll": {
    "zh-CN": "面板：全部刷新凭证 成功 {ok} / 失败 {failed}",
    "en-US": "panel: token refresh all — refreshed={ok} failed={failed}"
  },
  "panel.tokenRefreshOne": {
    "zh-CN": "面板：刷新账号 {id} 的凭证，结果 {ok}",
    "en-US": "panel: token refresh {id} ok={ok}"
  },

  /* ---------- 面板：Key ---------- */
  "panel.apiKeyCreated": {
    "zh-CN": "面板：新建 API Key {id}（{name}）",
    "en-US": "panel: api key created {id} name={name}"
  },
  "panel.apiKeySecretReset": {
    "zh-CN": "面板：重置 API Key {id} 的密钥",
    "en-US": "panel: api key secret reset {id}"
  },
  "panel.apiKeyDeleted": {
    "zh-CN": "面板：删除 API Key {id}",
    "en-US": "panel: api key deleted {id}"
  },
  "panel.adminKeyReset": {
    "zh-CN": "面板：登录密钥已重置（{mode}）",
    "en-US": "panel: admin login key reset ({mode})"
  },
  "panel.adminKeyModeCustom": { "zh-CN": "自定义", "en-US": "custom" },
  "panel.adminKeyModeRandom": { "zh-CN": "随机生成", "en-US": "generated" },

  /* ---------- 面板：其他 ---------- */
  "panel.modelsRefreshed": {
    "zh-CN": "面板：模型目录刷新完成，共 {n} 个（来源 {source}）",
    "en-US": "panel: model catalog refreshed, {n} entries (source={source})"
  },
  "panel.modelLimitsUpdated": {
    "zh-CN": "面板：模型上下文限制更新为 {n} 项",
    "en-US": "panel: model context limits updated, {n} entries"
  },
  "panel.hiddenModelsUpdated": {
    "zh-CN": "面板：隐藏模型更新为 {n} 项，对外可见 {total} 个",
    "en-US": "panel: hidden models updated, {n} entries, {total} exposed"
  },
  "panel.egressCheck": {
    "zh-CN": "面板：出口自检 {summary}",
    "en-US": "panel: egress check {summary}"
  },
  "panel.settingsSaved": {
    "zh-CN": "面板：设置已保存",
    "en-US": "panel: settings saved"
  },
  "panel.dbWrite": {
    "zh-CN": "面板：数据库写操作 {sql} → {rows} 行",
    "en-US": "panel: panel db write {sql} -> {rows} rows"
  },
  "panel.loginHint": {
    "zh-CN": "面板路径 /panel（首次进入要登录密钥，存在浏览器 localStorage；忘了可在面板设置里重置）",
    "en-US": "panel at /panel (first visit asks for the login key, kept in localStorage; reset it from panel settings if forgotten)"
  },

  /* ---------- 面板：OAuth ---------- */
  "panel.oauthStart": {
    "zh-CN": "面板：开始 OAuth 授权 state={state}",
    "en-US": "panel: oauth start state={state}"
  },
  "panel.oauthFinish": {
    "zh-CN": "面板：OAuth 授权完成，账号 {account}（{email}）",
    "en-US": "panel: oauth finish account={account} email={email}"
  },
  "panel.oauthUsage": {
    "zh-CN": "面板：查询新账号 {account} 的用量，结果 {ok}{err}",
    "en-US": "panel: oauth usage for {account} ok={ok}{err}"
  },
  "panel.oauthFinishFailed": {
    "zh-CN": "面板：OAuth 授权失败：{msg}",
    "en-US": "panel: oauth finish failed: {msg}"
  },
  "panel.oauthReloginStart": {
    "zh-CN": "面板：开始重新授权账号 {account} state={state}",
    "en-US": "panel: oauth relogin start account={account} state={state}"
  },
  "panel.oauthReloginFailed": {
    "zh-CN": "面板：重新授权失败：{msg}",
    "en-US": "panel: oauth relogin failed: {msg}"
  },

  /* ---------- 模板 ---------- */
  "panel.templateActivated": {
    "zh-CN": "面板：模板已切换为 {id}",
    "en-US": "panel: template activated {id}"
  },
  "panel.templateToggled": {
    "zh-CN": "面板：模板 {id} 已{state}",
    "en-US": "panel: template {id} {state}"
  },
  "panel.templateStateEnabled": { "zh-CN": "启用", "en-US": "enabled" },
  "panel.templateStateDisabled": { "zh-CN": "停用", "en-US": "disabled" },
  "panel.templateRemoved": {
    "zh-CN": "面板：模板 {id} 已注销，产物目录已删除",
    "en-US": "panel: template {id} unregistered, build directory removed"
  }
};

let current: LogLocale = "zh-CN";

/** 设定后端日志语言。非法值忽略（保持当前值） */
export function setLogLocale(v: string | undefined | null): void {
  const s = String(v ?? "").trim().toLowerCase();
  if (s === "en" || s === "en-us") current = "en-US";
  else if (s === "zh" || s === "zh-cn" || s === "cn") current = "zh-CN";
}

export function logLocale(): LogLocale {
  return current;
}

/**
 * 取一条本地化日志文案。
 * 未登记的键原样返回；占位符缺失时留 {name} 不吞。
 */
export function L(code: string, params?: Record<string, string | number>): string {
  const entry = LOG_MESSAGES[code];
  if (!entry) return code;
  let out = entry[current] ?? entry["zh-CN"];
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      out = out.split("{" + k + "}").join(String(v));
    }
  }
  return out;
}
