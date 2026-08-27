import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { createTemporaryDirectory } from "./temporary-directory";

const require = createRequire(import.meta.url);
const { completeFirstRun, readPreferences, shouldShowFirstRun } = require("../desktop/preferences.cjs");

test("仅全新安装显示首次启动引导，确认后持久化", async () => {
  const root = await createTemporaryDirectory("dayflow-preferences-");
  const filename = path.join(root, "preferences.json");
  assert.equal(shouldShowFirstRun(filename, true), true);
  assert.equal(readPreferences(filename).firstRunCompleted, false);
  assert.equal(shouldShowFirstRun(filename, false), true);
  assert.equal(completeFirstRun(filename), true);
  assert.equal(shouldShowFirstRun(filename, true), false);
  assert.equal(readPreferences(filename).firstRunCompleted, true);
  assert.equal(JSON.parse(await readFile(filename, "utf8")).version, 1);
});

test("损坏的偏好文件不会阻止首次启动判断与修复", async () => {
  const root = await createTemporaryDirectory("dayflow-preferences-corrupt-");
  const filename = path.join(root, "preferences.json");
  await writeFile(filename, "{broken", "utf8");
  assert.equal(readPreferences(filename), null);
  assert.equal(shouldShowFirstRun(filename, false), false);
  completeFirstRun(filename);
  assert.equal(readPreferences(filename).firstRunCompleted, true);
});
