import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cp } from "node:fs/promises";
import path from "node:path";
import { createDesktopDataService } from "../desktop/data-ipc";
import { createTemporaryDirectory } from "./temporary-directory";

const execFileAsync = promisify(execFile);

test("迁移脚本激活 marker 后 Agent CLI 与桌面端读取同一 SQLite 数据库", async () => {
  const temporaryRoot = await createTemporaryDirectory("dayflow-sqlite-cli-");
  const dataDir = path.join(temporaryRoot, "data");
  const backupRoot = path.join(temporaryRoot, "snapshots");
  await cp(path.resolve("resources", "default-data"), dataDir, { recursive: true });

  const environment = {
    ...process.env,
    DAYFLOW_DATA_DIR: dataDir,
    DAYFLOW_BACKUP_DIR: backupRoot,
    DAYFLOW_STORAGE: undefined,
    DAYFLOW_DATABASE_PATH: undefined,
  };
  const migrated = await execFileAsync(process.execPath, [
    "--import", "tsx", "scripts/database-migration.ts", "--activate", "--confirm", "--json",
  ], { cwd: path.resolve("."), env: environment, windowsHide: true });
  const migration = JSON.parse(migrated.stdout) as { ready: boolean; activated: boolean };
  assert.equal(migration.ready, true);
  assert.equal(migration.activated, true);

  const added = await execFileAsync(process.execPath, [
    "--import", "tsx", "scripts/task-cli.ts", "add", "--title", "SQLite CLI 联调任务", "--json",
  ], { cwd: path.resolve("."), env: environment, windowsHide: true });
  assert.equal((JSON.parse(added.stdout) as { title: string }).title, "SQLite CLI 联调任务");

  const listed = await execFileAsync(process.execPath, [
    "--import", "tsx", "scripts/task-cli.ts", "list", "--json",
  ], { cwd: path.resolve("."), env: environment, windowsHide: true });
  assert.equal((JSON.parse(listed.stdout) as { title: string }[]).some((task) => task.title === "SQLite CLI 联调任务"), true);

  const reopenedService = await createDesktopDataService({ dataDir, backupRoot, watchFiles: false });
  try {
    assert.equal(reopenedService.getState().tasks.some((task) => task.title === "SQLite CLI 联调任务"), true);
  } finally {
    reopenedService.dispose();
  }
});
