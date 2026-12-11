import type { Database } from "#core/store/db";
import { dbTable, gte, inList, like } from "#core/store/orm/index";
import type { QueryBuilder } from "#core/store/orm/index";
import type { Paged, RequestLogRow } from "#core/store/logs/types";
import type { RequestLogQuery, RuntimeLogRow, RuntimeLogQuery } from "#core/types";

/**
 * 两条分页查询。
 *
 * 条件都是「有就加上」的可选链，用不可变 builder 一步步拼 ——
 * 以前是手写 WHERE 字符串数组，加一个条件就要同步维护 where/params 两个数组，
 * 漏一次就是错位取值的经典 bug。
 */

interface RequestDbRow extends Record<string, unknown> {
  id: string;
  ts: number;
  outcome: string;
}

interface RuntimeDbRow extends Record<string, unknown> {
  id: number;
  ts: number;
}

export function queryRequests(db: Database, q: RequestLogQuery): Paged<RequestLogRow> {
  const table = dbTable<RequestDbRow>(db, "request_logs");
  let b: QueryBuilder<RequestDbRow> = table;
  if (q.outcome) b = b.where({ outcome: q.outcome });
  if (q.protocol) b = b.where({ protocol: q.protocol });
  if (q.apiKeyId) b = b.where({ api_key_id: q.apiKeyId });
  if (q.accountId) b = b.where({ account_id: q.accountId });
  if (q.since) b = b.where({ ts: gte(q.since) });
  if (q.search) {
    /* 多列搜索是一组 OR —— builder 会把它整组加括号，不会被后面的 AND 切断 */
    const v = like("%" + q.search + "%");
    b = b
      .where({ id: v })
      .orWhere({ path: v })
      .orWhere({ model: v })
      .orWhere({ account_label: v })
      .orWhere({ error_message: v })
      .orWhere({ block_reason: v })
      .orWhere({ client_ip: v });
  }

  const total = b.count();
  const limit = Math.max(1, Math.min(500, q.limit ?? 50));
  const offset = Math.max(0, q.offset ?? 0);
  const rows = b.orderBy("ts", "desc").limit(limit).offset(offset).find() as unknown as Array<Record<string, unknown>>;

  return {
    rows: rows.map((r) => ({
      id: String(r.id),
      ts: Number(r.ts),
      clientIp: (r.client_ip as string) ?? null,
      apiKeyId: (r.api_key_id as string) ?? null,
      apiKeyName: (r.api_key_name as string) ?? null,
      protocol: (r.protocol as string) ?? null,
      method: (r.method as string) ?? null,
      path: (r.path as string) ?? null,
      model: (r.model as string) ?? null,
      upstreamModel: (r.upstream_model as string) ?? null,
      accountId: (r.account_id as string) ?? null,
      accountLabel: (r.account_label as string) ?? null,
      status: r.status === null || r.status === undefined ? null : Number(r.status),
      outcome: String(r.outcome),
      blockReason: (r.block_reason as string) ?? null,
      blockDetail: (r.block_detail as string) ?? null,
      durationMs: r.duration_ms === null || r.duration_ms === undefined ? null : Number(r.duration_ms),
      stream: Number(r.stream) === 1,
      promptTokens: Number(r.prompt_tokens ?? 0),
      completionTokens: Number(r.completion_tokens ?? 0),
      cacheCreationTokens: Number(r.cache_creation_tokens ?? 0),
      cacheReadTokens: Number(r.cache_read_tokens ?? 0),
      errorMessage: (r.error_message as string) ?? null,
      userAgent: (r.user_agent as string) ?? null
    })),
    total
  };
}

/* 日志级别从低到高。面板默认只要 info 及以上 —— 每个请求都会写几条 debug，
   不挡掉的话运行日志页永远被它们刷屏，真正要紧的 warn/error 反而滚没了。 */
const LEVELS = ["debug", "info", "warn", "error"];

export function queryRuntime(db: Database, q: RuntimeLogQuery, flush: () => void): Paged<RuntimeLogRow> {
  flush();
  const table = dbTable<RuntimeDbRow>(db, "runtime_logs");
  let b: QueryBuilder<RuntimeDbRow> = table;
  if (q.level) b = b.where({ level: q.level });
  if (q.minLevel) {
    const from = LEVELS.indexOf(q.minLevel);
    if (from >= 0) b = b.where({ level: inList(LEVELS.slice(from)) });
  }
  if (q.scope) b = b.where({ scope: q.scope });
  if (q.since) b = b.where({ ts: gte(q.since) });
  if (q.search) {
    const v = like("%" + q.search + "%");
    b = b.where({ message: v }).orWhere({ detail: v });
  }

  const total = b.count();
  const limit = Math.max(1, Math.min(500, q.limit ?? 100));
  const offset = Math.max(0, q.offset ?? 0);
  const rows = b.orderBy("id", "desc").limit(limit).offset(offset).find() as unknown as RuntimeLogRow[];

  return { rows, total };
}
