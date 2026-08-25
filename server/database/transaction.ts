import type { DatabaseSync } from "node:sqlite";

const activeTransactions = new WeakSet<DatabaseSync>();

export function withImmediateTransaction<T>(database: DatabaseSync, operation: () => T): T {
  if (activeTransactions.has(database)) throw new Error("不支持嵌套数据库事务");
  database.exec("BEGIN IMMEDIATE");
  activeTransactions.add(database);
  try {
    const result = operation();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    try { database.exec("ROLLBACK"); } catch { /* The failed operation may already have ended the transaction. */ }
    throw error;
  } finally {
    activeTransactions.delete(database);
  }
}
