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
