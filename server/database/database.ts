import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applyDatabaseMigrations, databaseSchemaVersion, verifyAppliedDatabaseMigrations } from "./migrations";
import { withImmediateTransaction } from "./transaction";

export class DatabaseRevisionConflictError extends Error {}

export type DatabaseWriteResult<T> = {
  result: T;
  revision: number;
  version: string;
};

export type OpenDayflowDatabaseOptions = {
  path: string;
  readOnly?: boolean;
  migrate?: boolean;
};

function versionForRevision(revision: number): string {
  return `db:${revision}`;
}

export class DayflowDatabase {
  readonly connection: DatabaseSync;
  readonly path: string;
  readonly schemaVersion: number;

  constructor(connection: DatabaseSync, databasePath: string, schemaVersion: number) {
    this.connection = connection;
    this.path = databasePath;
    this.schemaVersion = schemaVersion;
  }

  get revision(): number {
    const row = this.connection.prepare("SELECT revision FROM app_meta WHERE id = 1").get() as { revision: number } | undefined;
    if (!row) throw new Error("数据库缺少 app_meta 单例记录");
    return row.revision;
  }

  get version(): string {
    return versionForRevision(this.revision);
  }

  write<T>(expectedRevision: number | undefined, operation: (database: DatabaseSync) => T): DatabaseWriteResult<T> {
    return withImmediateTransaction(this.connection, () => {
      const currentRevision = this.revision;
      if (expectedRevision !== undefined && expectedRevision !== currentRevision) {
        throw new DatabaseRevisionConflictError("数据库已被其他页面或 Agent 更新，请刷新后重试");
      }
      const result = operation(this.connection);
      const nextRevision = currentRevision + 1;
      const updated = this.connection.prepare(`
        UPDATE app_meta
        SET revision = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = 1 AND revision = ?
      `).run(nextRevision, currentRevision);
      if (updated.changes !== 1) throw new DatabaseRevisionConflictError("数据库版本更新冲突，请刷新后重试");
      return { result, revision: nextRevision, version: versionForRevision(nextRevision) };
    });
  }

  close() {
    this.connection.close();
  }
}

export function openDayflowDatabase(options: OpenDayflowDatabaseOptions): DayflowDatabase {
  const databasePath = options.path === ":memory:" ? options.path : path.resolve(options.path);
  if (databasePath !== ":memory:" && !options.readOnly) mkdirSync(path.dirname(databasePath), { recursive: true });
  const connection = new DatabaseSync(databasePath, {
    readOnly: options.readOnly ?? false,
    enableForeignKeyConstraints: true,
    enableDoubleQuotedStringLiterals: false,
    allowExtension: false,
  });
  try {
    connection.exec("PRAGMA foreign_keys = ON");
    connection.exec("PRAGMA busy_timeout = 5000");
    if (!options.readOnly && databasePath !== ":memory:") connection.exec("PRAGMA journal_mode = WAL");
    if (!options.readOnly) connection.exec("PRAGMA synchronous = NORMAL");
    let schemaVersion: number;
    if (options.migrate === false) schemaVersion = databaseSchemaVersion(connection);
    else if (options.readOnly) {
      verifyAppliedDatabaseMigrations(connection);
      schemaVersion = databaseSchemaVersion(connection);
    } else schemaVersion = applyDatabaseMigrations(connection);
    return new DayflowDatabase(connection, databasePath, schemaVersion);
  } catch (error) {
    connection.close();
    throw error;
  }
}
