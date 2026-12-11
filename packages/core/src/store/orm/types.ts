import type { DatabaseSync } from "node:sqlite";

import type { TableModel } from "#core/store/schema/types";

/**
 * 轻量查询构建器 —— 学 GORM 的思路，但不引依赖。
 *
 * 手写 SQL 的问题不是「写起来累」，而是**改表名/列名时编译器帮不了你**：
 * 字符串里的 `account_id` 拼错了，要等运行时那条 SQL 才炸，而且往往是在
 * 某个低频路径上（比如「导出」按钮）炸给用户看。
 *
 * 这里把列名收敛到模型声明上：表来自 TableModel、列来自它的 columns，
 * 写错了立刻抛，改错了立刻在所有调用点报错。
 *
 * 不做的：JOIN、子查询、CTE —— 那些留在 raw 里写，比硬塞进这套 DSL 清楚。
 */

export type SqlValue = string | number | bigint | null | Uint8Array;

export interface RawSource {
  raw: DatabaseSync;
}

/** 操作符标记：让 where 认识「不是等值」的条件 */
export interface Op {
  readonly __op: "gt" | "gte" | "lt" | "lte" | "ne" | "like" | "notLike" | "isNull" | "notNull" | "in" | "notIn";
  readonly value?: unknown;
}

export const gt = (v: number): Op => ({ __op: "gt", value: v });
export const gte = (v: number): Op => ({ __op: "gte", value: v });
export const lt = (v: number): Op => ({ __op: "lt", value: v });
export const lte = (v: number): Op => ({ __op: "lte", value: v });
export const ne = (v: unknown): Op => ({ __op: "ne", value: v });
export const like = (v: string): Op => ({ __op: "like", value: v });
export const isNull = (): Op => ({ __op: "isNull" });
export const notNull = (): Op => ({ __op: "notNull" });
export const inList = (v: readonly SqlValue[]): Op => ({ __op: "in", value: v });

/** where 的取值：具体值 / 操作符 / null（自动转 IS NULL） */
export type WhereValue = SqlValue | Op | readonly SqlValue[];

export type WhereInput<T> = { [K in keyof T]?: WhereValue } & {
  /** 逃生舱：真的需要一段特殊 SQL 时用，参数照样走绑定 */
  raw?: [sql: string, ...params: SqlValue[]];
};

export interface CompiledQuery {
  sql: string;
  params: SqlValue[];
}

/** 把模型转成「列名表」，构建时用它校验 */
export interface TableMeta {
  name: string;
  columns: Set<string>;
}

export function metaOf(model: TableModel): TableMeta {
  return { name: model.name, columns: new Set(Object.keys(model.columns)) };
}

/** 列名必须在模型里，否则说明模型和调用方对不上 —— 这正是要提前炸的地方 */
export function assertColumn(meta: TableMeta, col: string): void {
  if (!meta.columns.has(col)) {
    throw new Error("表 " + meta.name + " 没有列 " + col + "（模型里没声明，检查 store/schema/models.ts）");
  }
}

export function quote(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"';
}
