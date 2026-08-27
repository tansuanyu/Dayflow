import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createTemporaryDirectory } from "./temporary-directory";

const require = createRequire(import.meta.url);
const { initializeDataDirectory } = require("../desktop/runtime-data.cjs") as {
  initializeDataDirectory(options: { targetDir: string; migrationSourceDir: string | null; defaultSourceDir: string }): { kind: "existing" | "migrated" | "initialized"; dataDir: string };
};

test("首次运行把旧数据迁移到用户目录且不复制缓存和备份", async () => {
  const temporaryRoot = await createTemporaryDirectory("dayflow-migration-");
  const legacyData = path.join(temporaryRoot, "legacy");
  const targetData = path.join(temporaryRoot, "appdata", "data");
  const defaults = path.resolve("resources", "default-data");
  await cp(defaults, legacyData, { recursive: true });
  await writeFile(path.join(legacyData, "settings.yaml"), "schemaVersion: 1\ntimezone: Asia/Hong_Kong\nweekStartsOn: monday\nbackupLimit: 20\ncoverBackgroundPath: null\ncoverBackgroundMode: wallpaper_engine\n", "utf8");
  await mkdir(path.join(legacyData, "uploads", "cover"), { recursive: true });
  await writeFile(path.join(legacyData, "uploads", "cover", "kept.txt"), "kept", "utf8");
  await mkdir(path.join(legacyData, "backups"), { recursive: true });
  await writeFile(path.join(legacyData, "backups", "ignored.yaml"), "ignored", "utf8");

  const migrated = initializeDataDirectory({ targetDir: targetData, migrationSourceDir: legacyData, defaultSourceDir: defaults });
  assert.equal(migrated.kind, "migrated");
  assert.match(await readFile(path.join(targetData, "settings.yaml"), "utf8"), /coverBackgroundMode: wallpaper_engine/);
  assert.equal(await readFile(path.join(targetData, "uploads", "cover", "kept.txt"), "utf8"), "kept");
  await assert.rejects(() => readFile(path.join(targetData, "backups", "ignored.yaml"), "utf8"), { code: "ENOENT" });

  const existing = initializeDataDirectory({ targetDir: targetData, migrationSourceDir: null, defaultSourceDir: defaults });
  assert.equal(existing.kind, "existing");
  assert.match(await readFile(path.join(targetData, "settings.yaml"), "utf8"), /coverBackgroundMode: wallpaper_engine/);
});

test("全新安装从空白模板初始化默认渐变背景", async () => {
  const temporaryRoot = await createTemporaryDirectory("dayflow-initialize-");
  const targetData = path.join(temporaryRoot, "appdata", "data");
  const defaults = path.resolve("resources", "default-data");
  const initialized = initializeDataDirectory({ targetDir: targetData, migrationSourceDir: null, defaultSourceDir: defaults });
  assert.equal(initialized.kind, "initialized");
  assert.match(await readFile(path.join(targetData, "settings.yaml"), "utf8"), /timezone: Asia\/Shanghai/);
  assert.match(await readFile(path.join(targetData, "settings.yaml"), "utf8"), /coverBackgroundMode: image/);
});
