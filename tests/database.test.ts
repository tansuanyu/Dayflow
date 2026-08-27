import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  DatabaseRevisionConflictError,
  applyDatabaseMigrations,
  dayflowMigrations,
  importYamlDirectoryToDatabase,
  openDayflowDatabase,
  readAppStateFromDatabase,
  type DatabaseMigration,
} from "../server/database";
import { readValidatedDataDirectory } from "../server/store";

async function temporaryDatabase() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "dayflow-database-"));
  return { directory, filename: path.join(directory, "dayflow.sqlite3") };
}

test("SQLite 骨架创建核心表、默认设置并启用约束", async () => {
  const fixture = await temporaryDatabase();
  const database = openDayflowDatabase({ path: fixture.filename });
  try {
    assert.equal(database.schemaVersion, 7);
    assert.equal(database.version, "db:0");
    const tables = database.connection.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all() as { name: string }[];
    assert.deepEqual(tables.map((row) => row.name), [
      "achievements",
      "app_meta",
      "history_events",
      "photo_import_items",
      "photo_import_jobs",
      "photo_reflections",
      "photos",
      "projects",
      "recurrence_rules",
      "recurrence_weekdays",
      "schema_migrations",
      "settings",
      "task_tags",
      "tasks",
    ]);
    assert.deepEqual({ ...database.connection.prepare("SELECT timezone, backup_limit, cover_background_mode, show_launch_cover, password_prompt_mode FROM settings WHERE id = 1").get() }, {
      timezone: "Asia/Shanghai",
      backup_limit: 20,
      cover_background_mode: "image",
      show_launch_cover: 1,
      password_prompt_mode: "app_start",
    });
    assert.deepEqual({ ...database.connection.prepare("PRAGMA foreign_keys").get() }, { foreign_keys: 1 });
    assert.deepEqual({ ...database.connection.prepare("PRAGMA journal_mode").get() }, { journal_mode: "wal" });
  } finally {
    database.close();
    await rm(fixture.directory, { recursive: true, force: true });
  }
});

test("数据库迁移可重复执行并拒绝被改写的历史迁移", () => {
  const connection = new DatabaseSync(":memory:");
  try {
    assert.equal(applyDatabaseMigrations(connection), 7);
    assert.equal(applyDatabaseMigrations(connection), 7);
    const changed: DatabaseMigration[] = [{ ...dayflowMigrations[0], sql: `${dayflowMigrations[0].sql}\nSELECT 1;` }];
    assert.throws(() => applyDatabaseMigrations(connection, changed), /迁移 1 与程序内置定义不一致/);
  } finally {
    connection.close();
  }
});

test("schema v6 为既有完成任务补齐普通完成类型", () => {
  const connection = new DatabaseSync(":memory:");
  try {
    assert.equal(applyDatabaseMigrations(connection, dayflowMigrations.slice(0, 5)), 5);
    connection.prepare(`
      INSERT INTO tasks (id, title, description, project_id, priority, status, scheduled_date, due_date, created_at, updated_at, completed_at, position)
      VALUES ('task_existing_completed', '既有完成任务', '', NULL, 'medium', 'completed', NULL, NULL, '2026-08-25T00:00:00.000Z', '2026-08-25T01:00:00.000Z', '2026-08-25T01:00:00.000Z', 0)
    `).run();
    assert.equal(applyDatabaseMigrations(connection), 7);
    assert.deepEqual({ ...connection.prepare("SELECT status, completion_kind FROM tasks WHERE id = 'task_existing_completed'").get() }, {
      status: "completed",
      completion_kind: "completed",
    });
    assert.throws(() => connection.prepare("UPDATE tasks SET completion_kind = 'invalid' WHERE id = 'task_existing_completed'").run(), /constraint/i);
  } finally {
    connection.close();
  }
});

test("失败的 schema 迁移不会留下部分表或版本记录", () => {
  const connection = new DatabaseSync(":memory:");
  const broken: DatabaseMigration[] = [{
    version: 1,
    name: "broken",
    sql: "CREATE TABLE should_rollback (id INTEGER PRIMARY KEY) STRICT; INVALID SQL;",
  }];
  try {
    assert.throws(() => applyDatabaseMigrations(connection, broken));
    assert.equal(connection.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'should_rollback'").get(), undefined);
    assert.deepEqual(connection.prepare("SELECT version FROM schema_migrations").all(), []);
  } finally {
    connection.close();
  }
});

test("只读连接验证已有 schema 且不会执行写迁移", async () => {
  const fixture = await temporaryDatabase();
  const writable = openDayflowDatabase({ path: fixture.filename });
  writable.close();
  const readOnly = openDayflowDatabase({ path: fixture.filename, readOnly: true });
  try {
    assert.equal(readOnly.schemaVersion, 7);
    assert.equal(readOnly.version, "db:0");
    assert.throws(() => readOnly.connection.exec("INSERT INTO projects (id, name, description, color, status, created_at, updated_at) VALUES ('x', 'x', '', '#167d72', 'active', 'x', 'x')"), /read.?only/i);
  } finally {
    readOnly.close();
    await rm(fixture.directory, { recursive: true, force: true });
  }
});

test("合法 YAML 可事务迁移并与源文档逐字段逐顺序对账", async () => {
  const fixture = await temporaryDatabase();
  const yamlDirectory = path.join(fixture.directory, "yaml");
  await cp(path.resolve("data"), yamlDirectory, { recursive: true, filter: (source) => !source.includes("backups") && !source.includes("cache") && !source.includes("uploads") });
  const source = await readValidatedDataDirectory(yamlDirectory);
  const database = openDayflowDatabase({ path: fixture.filename });
  try {
    const imported = await importYamlDirectoryToDatabase(yamlDirectory, database);
    assert.equal(imported.status, "imported");
    assert.equal(imported.yamlVersion, source.version);
    assert.equal(database.revision, 1);
    const state = readAppStateFromDatabase(database);
    assert.deepEqual({
      tasks: state.tasks,
      projects: state.projects,
      settings: state.settings,
      history: state.history,
      achievements: state.achievements,
    }, {
      tasks: source.documents.tasks.tasks,
      projects: source.documents.projects.projects,
      settings: source.documents.settings,
      history: source.documents.history.events,
      achievements: source.documents.achievements.achievements,
    });
    const repeated = await importYamlDirectoryToDatabase(yamlDirectory, database);
    assert.equal(repeated.status, "already_imported");
    assert.equal(database.revision, 1);
  } finally {
    database.close();
    await rm(fixture.directory, { recursive: true, force: true });
  }
});

test("业务写入与 revision 在同一事务提交并保护旧版本", () => {
  const database = openDayflowDatabase({ path: ":memory:" });
  try {
    const first = database.write(0, (connection) => {
      connection.prepare(`
        INSERT INTO projects (id, name, description, color, status, created_at, updated_at)
        VALUES (?, ?, '', '#167d72', 'active', ?, ?)
      `).run("project_test", "测试项目", "2026-08-25T00:00:00.000Z", "2026-08-25T00:00:00.000Z");
      return "project_test";
    });
    assert.deepEqual(first, { result: "project_test", revision: 1, version: "db:1" });
    assert.equal(database.revision, 1);
    assert.throws(() => database.write(0, () => undefined), DatabaseRevisionConflictError);
    assert.equal(database.revision, 1);
  } finally {
    database.close();
  }
});

test("失败的业务事务会同时回滚数据和 revision", () => {
  const database = openDayflowDatabase({ path: ":memory:" });
  try {
    assert.throws(() => database.write(0, (connection) => {
      connection.prepare(`
        INSERT INTO projects (id, name, description, color, status, created_at, updated_at)
        VALUES ('project_rollback', '回滚项目', '', '#167d72', 'active', '2026-08-25T00:00:00.000Z', '2026-08-25T00:00:00.000Z')
      `).run();
      throw new Error("模拟失败");
    }), /模拟失败/);
    assert.equal(database.connection.prepare("SELECT COUNT(*) AS count FROM projects").get()?.count, 0);
    assert.equal(database.revision, 0);
  } finally {
    database.close();
  }
});

test("周期任务状态约束与追加式历史由数据库保护", () => {
  const database = openDayflowDatabase({ path: ":memory:" });
  try {
    database.write(0, (connection) => {
      connection.prepare(`
        INSERT INTO tasks (id, title, description, project_id, priority, status, scheduled_date, due_date, created_at, updated_at, completed_at)
        VALUES ('task_cycle', '周期任务', '', NULL, 'medium', 'active', NULL, NULL, '2026-08-25T00:00:00.000Z', '2026-08-25T00:00:00.000Z', NULL)
      `).run();
      connection.prepare(`
        INSERT INTO recurrence_rules (task_id, type, interval, start_date, end_date, month_day, missed_policy)
        VALUES ('task_cycle', 'daily', 1, '2026-08-25', NULL, NULL, 'merge')
      `).run();
      connection.prepare(`
        INSERT INTO history_events (id, task_id, action, occurrence_date, at, details_json)
        VALUES ('evt_cycle', 'task_cycle', 'completed', '2026-08-25', '2026-08-25T01:00:00.000Z', '{"completionNote":"完成"}')
      `).run();
    });
    assert.throws(() => database.write(1, (connection) => connection.prepare("UPDATE tasks SET status = 'completed' WHERE id = 'task_cycle'").run()), /周期任务不能整体标记为完成/);
    assert.throws(() => database.write(1, (connection) => connection.prepare("UPDATE history_events SET action = 'skipped' WHERE id = 'evt_cycle'").run()), /历史事件只能追加/);
    assert.equal(database.revision, 1);
  } finally {
    database.close();
  }
});
