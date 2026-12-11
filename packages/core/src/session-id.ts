import crypto from "node:crypto";

import { uuidFrom } from "#core/utils";

/**
 * 会话 id 的裁决。
 *
 * 1. 客户端自己带的 `x-claude-code-session-id` —— 真 Claude Code 每个会话发一个，最可信
 * 2. 客户端 `metadata.user_id.session_id` —— 有些 SDK 只给这个，那就让头和体对齐
 * 3. 都没有才自己派生
 *
 * ## 派生为什么是「空闲轮换」而不是「按时间片切」
 *
 * 时间片（比如每 6 小时一换）会在**会话中途**硬切：一次长对话用到整点就换了 id，
 * 上游看到同一个话题换了会话，反而假。
 *
 * 所以这里按「静默多久」算：同一 (Key, 账号) 的请求只要还在来，就一直用同一个 id；
 * **彻底静默超过 sessionIdTtlSec 之后**，下一笔才开新会话 —— 一个会话飘完再换下一个。
 *
 * ## 为什么必须掺账号
 * 只掺 Key 的话，号池里所有号共用一个会话，上游看到「同一台设备、同一个会话、三个号」，
 * 一个会话只属于一个账号，这个组合物理上不可能，比三个设备还显眼。
 */
export type SessionIdSource = "client-header" | "client-body" | "derived";

export interface SessionIdInput {
  headerSession?: string | null;
  bodySession?: string | null;
  /** 指纹种子（通常是 API Key 主键） */
  seed: string;
  accountId?: string | null;
  /** 静默多久之后换新会话；<=0 表示永不轮换 */
  ttlSec: number;
  nowMs?: number;
}

interface LiveSession {
  id: string;
  /** 最后一次被用到的时间：据此判静默 */
  seenAt: number;
  startedAt: number;
}

/** 进程内活体会话表。进程重启会换新，这是可以接受的（真机重启后也会开新会话） */
const live = new Map<string, LiveSession>();
const MAX_ENTRIES = 5000;

/** 纯函数：由「会话开始时刻」确定性地派生一个 uuid，便于测试与排查 */
export function deriveSessionId(seed: string, startedAtMs: number): string {
  return uuidFrom(seed + "|" + startedAtMs);
}

/** 测试用：清空活体会话表 */
export function resetSessionTracker(): void {
  live.clear();
}

function pruneIfNeeded(now: number): void {
  if (live.size <= MAX_ENTRIES) return;
  /* 超限就按「最久没被用到」淘汰，别让表无限长 */
  const entries = [...live.entries()].sort((a, b) => a[1].seenAt - b[1].seenAt);
  for (const [k] of entries.slice(0, Math.max(1, entries.length - MAX_ENTRIES))) live.delete(k);
}

export function resolveSessionId(input: SessionIdInput): { id: string; source: SessionIdSource } {
  const header = (input.headerSession ?? "").trim();
  if (header) return { id: header, source: "client-header" };

  const body = (input.bodySession ?? "").trim();
  if (body) return { id: body, source: "client-body" };

  const now = input.nowMs ?? Date.now();
  const key = input.seed + "|" + (input.accountId ?? "");
  const ttlMs = input.ttlSec > 0 ? input.ttlSec * 1000 : 0;
  const cur = live.get(key);

  /* 还在活跃：续用同一个 id，只刷新 lastSeen —— 长对话中途不换 */
  if (cur && (ttlMs === 0 || now - cur.seenAt < ttlMs)) {
    cur.seenAt = now;
    return { id: cur.id, source: "derived" };
  }

  /* 上一个会话已经静默超时（或者从没有过）：开新会话 */
  const fresh: LiveSession = { id: deriveSessionId(key, now), seenAt: now, startedAt: now };
  live.set(key, fresh);
  pruneIfNeeded(now);
  return { id: fresh.id, source: "derived" };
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

/** 会话表当前条数（诊断用） */
export function liveSessionCount(): number {
  return live.size;
}

/** 给测试造一个随机 uuid（真客户端那种形状） */
export function newSessionUuid(): string {
  return crypto.randomUUID();
}
