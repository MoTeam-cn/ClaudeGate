/**
 * 号池视图的共享类型。index.vue / parts/ / logic.ts 共用。
 */
export interface UsageWindow {
  utilization: number | null;
  resetsAt: number | null;
  status?: string;
}

export interface Account {
  id: string;
  label: string;
  kind: "oauth" | "apikey";
  status: string;
  exhaustedUntil: number | null;
  exhaustedReason: string | null;
  usage: {
    ok: boolean;
    source: string;
    windows: Record<string, UsageWindow>;
    /** 订阅档位：pro / max / ultra / team / enterprise；null = 还没刷出来 */
    subscriptionType?: string | null;
  };
  /** 档位（后端从 usage.subscriptionType 提升上来的同一份数据） */
  plan?: string | null;
  /** 档位来自哪次刷新（秒）；面板据此提示「档位可能已变化」 */
  planAt?: number | null;
  usageAt: number | null;
  email: string | null;
  expiresAt: number | null;
  errorCount: number;
  requestCount: number;
  lastError: string | null;
  cooldownUntil: number | null;
  apiKeyPreview: string | null;
  hasRefreshToken: boolean;
  /** 这个号专属的 device_id（64 位十六进制）；首次转发时生成并落库，之后固定 */
  deviceId: string | null;
  /** OAuth 号的 account_uuid，full 模式下写进 metadata.user_id */
  accountUuid: string | null;
  /** 后端在 DEVICE_ID_MODE=shared 时置 true：这一行显示的是全池共用那个 */
  deviceIdShared?: boolean;
  createdAt: number | null;
}
