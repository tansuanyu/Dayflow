import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { dayflowMigrations, type DatabaseMigration } from "./schema";
import { withImmediateTransaction } from "./transaction";

type AppliedMigration = {
  version: number;
  name: string;
  checksum: string;
};

function checksumFor(migration: DatabaseMigration): string {
  return createHash("sha256").update(migration.sql, "utf8").digest("hex");
}

function validateMigrationSet(migrations: readonly DatabaseMigration[]) {
  let previous = 0;
  for (const migration of migrations) {
    if (!Number.isInteger(migration.version) || migration.version <= previous) {
      throw new Error("数据库迁移版本必须为严格递增的正整数");
    }
    if (!migration.name.trim()) throw new Error(`数据库迁移 ${migration.version} 缺少名称`);
    previous = migration.version;
  }
}

function ensureMigrationTable(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ) STRICT;
  `);
}

function appliedMigrations(database: DatabaseSync): AppliedMigration[] {
  return database.prepare("SELECT version, name, checksum FROM schema_migrations ORDER BY version").all() as AppliedMigration[];
}

function hasMigrationTable(database: DatabaseSync): boolean {
  return Boolean(database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'schema_migrations'").get());
}

export function databaseSchemaVersion(database: DatabaseSync): number {
  if (!hasMigrationTable(database)) return 0;
  const row = database.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  return row.version;
}

export function verifyAppliedDatabaseMigrations(database: DatabaseSync, migrations: readonly DatabaseMigration[] = dayflowMigrations) {
  validateMigrationSet(migrations);
  if (!hasMigrationTable(database)) {
    if (migrations.length) throw new Error("数据库尚未初始化");
    return;
  }
  const expected = new Map(migrations.map((migration) => [migration.version, migration]));
  for (const applied of appliedMigrations(database)) {
    const migration = expected.get(applied.version);
    if (!migration) throw new Error(`数据库包含当前程序无法识别的迁移版本：${applied.version}`);
    if (applied.name !== migration.name || applied.checksum !== checksumFor(migration)) {
      throw new Error(`数据库迁移 ${applied.version} 与程序内置定义不一致`);
    }
  }
}

export function applyDatabaseMigrations(database: DatabaseSync, migrations: readonly DatabaseMigration[] = dayflowMigrations): number {
  validateMigrationSet(migrations);
  ensureMigrationTable(database);
  verifyAppliedDatabaseMigrations(database, migrations);
  const findApplied = database.prepare("SELECT name, checksum FROM schema_migrations WHERE version = ?");
  const recordApplied = database.prepare("INSERT INTO schema_migrations (version, name, checksum) VALUES (?, ?, ?)");

  for (const migration of migrations) {
    withImmediateTransaction(database, () => {
      const existing = findApplied.get(migration.version) as { name: string; checksum: string } | undefined;
      const checksum = checksumFor(migration);
      if (existing) {
        if (existing.name !== migration.name || existing.checksum !== checksum) {
          throw new Error(`数据库迁移 ${migration.version} 与程序内置定义不一致`);
        }
        return;
      }
      database.exec(migration.sql);
      recordApplied.run(migration.version, migration.name, checksum);
    });
  }

  verifyAppliedDatabaseMigrations(database, migrations);
  return databaseSchemaVersion(database);
}
