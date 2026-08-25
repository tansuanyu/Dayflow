import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cp, mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDesktopDataService } from "../desktop/data-ipc";

const execFileAsync = promisify(execFile);

test("Agent CLI 通过显式开关读写桌面端初始化的 SQLite 数据库", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "dayflow-sqlite-cli-"));
  const dataDir = path.join(temporaryRoot, "data");
  const backupRoot = path.join(temporaryRoot, "snapshots");
  const databasePath = path.join(dataDir, "dayflow.sqlite3");
  await cp(path.resolve("resources", "default-data"), dataDir, { recursive: true });

  const initializingService = await createDesktopDataService({ dataDir, backupRoot, storageMode: "sqlite", watchFiles: false });
  initializingService.dispose();

  const environment = {
    ...process.env,
    DAYFLOW_STORAGE: "sqlite",
    DAYFLOW_DATABASE_PATH: databasePath,
  };
  const added = await execFileAsync(process.execPath, [
    "--import", "tsx", "scripts/task-cli.ts", "add", "--title", "SQLite CLI 联调任务", "--json",
  ], { cwd: path.resolve("."), env: environment, windowsHide: true });
  assert.equal((JSON.parse(added.stdout) as { title: string }).title, "SQLite CLI 联调任务");

  const listed = await execFileAsync(process.execPath, [
    "--import", "tsx", "scripts/task-cli.ts", "list", "--json",
  ], { cwd: path.resolve("."), env: environment, windowsHide: true });
  assert.equal((JSON.parse(listed.stdout) as { title: string }[]).some((task) => task.title === "SQLite CLI 联调任务"), true);

  const reopenedService = await createDesktopDataService({ dataDir, backupRoot, storageMode: "sqlite", watchFiles: false });
  try {
    assert.equal(reopenedService.getState().tasks.some((task) => task.title === "SQLite CLI 联调任务"), true);
  } finally {
    reopenedService.dispose();
  }
});
