import type { Database } from "#core/store/db";
import { dbTable, gte, lt, transaction } from "#core/store/orm/index";
import type { RequestLogInput, RequestLogQuery, RuntimeLogQuery, RuntimeLogRow } from "#core/types";
import { queryRequests as qRequests, queryRuntime as qRuntime } from "#core/store/logs/query";
import type { LogStats, LogStore, RuntimeLogInput } from "#core/store/logs/types";
export * from "#core/store/logs/types";

/* 运行日志批量写：攒批提交，避免每条日志一次事务 */
const RUNTIME_BATCH_MAX = 200;
const RUNTIME_FLUSH_MS = 400;

interface RuntimeRow extends Record<string, unknown> {
  id: number;
  ts: number;
  level: string;
  scope: string | null;
  message: string;
  detail: string | null;
}

interface RequestRow extends Record<string, unknown> {
  id: string;
  ts: number;
  outcome: string;
}

export function createLogStore(db: Database): LogStore {
  const raw = db.raw;
  const runtimeT = dbTable<RuntimeRow>(db, "runtime_logs");
  const requestT = dbTable<RequestRow>(db, "request_logs");

  /* ---- 运行日志批量写：攒批提交，避免每条日志一次事务 ---- */
  let pending: RuntimeLogInput[] = [];
  let timer: NodeJS.Timeout | null = null;

  function flush(): void {
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    try {
      transaction(db, () => runtimeT.insertMany(batch as unknown as Array<Partial<RuntimeRow>>));
    } catch {
      /* 写日志失败就丢弃这批，日志不能拖垮主流程 */
    }
  }

  function schedule(): void {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      flush();
    }, RUNTIME_FLUSH_MS);
    timer.unref();
  }

  function runtime(level: string, scope: string, message: string, detail?: unknown): void {
    let d: string | null = null;
    if (detail !== undefined) {
      try {
        d = JSON.stringify(detail);
      } catch {
        d = String(detail);
      }
    }
    pending.push({ ts: Date.now(), level, scope: scope || null, message, detail: d });
    if (pending.length >= RUNTIME_BATCH_MAX) flush();
    else schedule();
  }

  function writeRequest(input: RequestLogInput): void {
    requestT.upsert(
      {
        id: input.id,
        ts: input.ts,
        client_ip: input.clientIp,
        api_key_id: input.apiKeyId,
        api_key_name: input.apiKeyName,
        protocol: input.protocol,
        method: input.method,
        path: input.path,
        model: input.model,
        upstream_model: input.upstreamModel,
        account_id: input.accountId,
        account_label: input.accountLabel,
        status: input.status,
        outcome: input.outcome,
        block_reason: input.blockReason,
        block_detail: input.blockDetail,
        duration_ms: input.durationMs,
        stream: input.stream ? 1 : 0,
        prompt_tokens: input.promptTokens,
        completion_tokens: input.completionTokens,
        cache_creation_tokens: input.cacheCreationTokens,
        cache_read_tokens: input.cacheReadTokens,
        error_message: input.errorMessage,
        user_agent: input.userAgent,
        upstream_request_id: input.upstreamRequestId ?? null,
        rate_limit_snapshot: input.rateLimitSnapshot ?? null
      } as unknown as Partial<RequestRow>,
      { onConflict: ["id"] }
    );
  }

function prune(maxAgeDays: number, maxRuntimeRows: number): void {
    flush();
    const cutoff = Date.now() - maxAgeDays * 86400000;
    requestT.where({ ts: lt(cutoff) }).remove();
    runtimeT.where({ ts: lt(cutoff) }).remove();
    /*
     * 只保留最新 N 条。SQL 里的 NOT IN (SELECT ... LIMIT) 用两次查询表达：
     * 先取第 N 新的 id 当界，再把更小的一次删掉 —— 比子查询好读，也能走索引。
     */
    const edge = runtimeT.orderBy("id", "desc").offset(Math.max(0, maxRuntimeRows - 1)).limit(1).first();
    if (edge) runtimeT.where({ id: lt(edge.id) }).remove();
  }

  function stats(): LogStats {
    flush();
    const now = Date.now();
    return {
      totalRequests: requestT.all().count(),
      blocked: requestT.where({ outcome: "blocked" }).count(),
      errors: requestT.where({ outcome: "error" }).count(),
      last24h: requestT.where({ ts: gte(now - 86400000) }).count(),
      runtimeEntries: runtimeT.all().count()
    };
  }

  function close(): void {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    flush();
  }

  /* 两条查询搬到 logs/query.ts 了，这里包一层把 db 传进去 */
  return {
    writeRequest,
    queryRequests: (q) => qRequests(db, q),
    runtime,
    queryRuntime: (q) => qRuntime(db, q, flush),
    flush,
    prune,
    stats,
    close
  };
}

