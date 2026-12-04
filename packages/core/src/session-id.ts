import { uuidFrom } from "./utils.ts";

/**
 * 会话 id 的裁决顺序。
 *
 * 1. 客户端自己带的 `x-claude-code-session-id` —— 真 Claude Code 每个会话发一个，最可信
 * 2. 客户端 `metadata.user_id.session_id` —— 有些 SDK 只给这个，那就让头和体对齐
 * 3. 都没有才派生：(Key, 账号, 时间窗)
 *
 * 为什么第 3 步必须掺**账号**和**时间窗**：
 *
 * - 只掺 Key：号池里所有号共用一个 session。上游看到的是「同一台设备、同一个会话、
 *   三个不同的号」——一个会话只属于一个账号，这个组合物理上不可能，比三个设备还显眼。
 * - 不掺时间：会话终身不变。真客户端的会话活几天就换了，一个 ID 用半年本身就是特征。
 *
 * 掺了账号之后：同一台设备（共用 device_id）+ 三个账号 = 三条不同会话，
 * 就是「一台机器上开了三个 Claude Code」，说得通。
 */
export function deriveSessionId(seed: string, ttlSec: number, nowMs = Date.now()): string {
  const bucket = ttlSec > 0 ? Math.floor(nowMs / 1000 / ttlSec) : 0;
  return uuidFrom(seed + "|" + bucket);
}

export type SessionIdSource = "client-header" | "client-body" | "derived";

export interface SessionIdInput {
  /** 客户端的 x-claude-code-session-id 头 */
  headerSession?: string | null;
  /** 客户端 metadata.user_id 里的 session_id */
  bodySession?: string | null;
  /** 指纹种子（通常是 API Key 主键） */
  seed: string;
  accountId?: string | null;
  /** 派生会话的轮转周期；<=0 表示不轮转 */
  ttlSec: number;
  nowMs?: number;
}

export function resolveSessionId(input: SessionIdInput): { id: string; source: SessionIdSource } {
  const header = (input.headerSession ?? "").trim();
  if (header) return { id: header, source: "client-header" };
  const body = (input.bodySession ?? "").trim();
  if (body) return { id: body, source: "client-body" };
  return {
    id: deriveSessionId(input.seed + "|" + (input.accountId ?? ""), input.ttlSec, input.nowMs),
    source: "derived"
  };
}

/** 从请求体里读客户端的 session_id（不解析就返回 null，绝不猜） */
export function bodySessionOf(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const meta = (body as Record<string, unknown>).metadata;
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const raw = (meta as Record<string, unknown>).user_id;
  if (typeof raw !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const sid = (parsed as Record<string, unknown>).session_id;
    return typeof sid === "string" && sid.trim() ? sid.trim() : null;
  } catch {
    return null;
  }
}
