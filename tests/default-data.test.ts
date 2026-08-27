import test from "node:test";
import assert from "node:assert/strict";
import { cp } from "node:fs/promises";
import path from "node:path";
import { createStore } from "../server/store";
import { createTemporaryDirectory } from "./temporary-directory";

test("安装初始数据为空并使用默认渐变背景", async () => {
  const temporaryRoot = await createTemporaryDirectory("dayflow-default-data-");
  const dataDir = path.join(temporaryRoot, "data");
  await cp(path.resolve("resources", "default-data"), dataDir, { recursive: true });
  const store = await createStore({ dataDir, watchFiles: false });
  try {
    const state = store.getState();
    assert.deepEqual(state.tasks, []);
    assert.deepEqual(state.projects, []);
    assert.deepEqual(state.achievements, []);
    assert.deepEqual(state.history, []);
    assert.equal(state.settings.timezone, "Asia/Shanghai");
    assert.equal(state.settings.themeColor, "#167d72");
    assert.equal(state.settings.closeBehavior, "ask");
    assert.equal(state.settings.showLaunchCover, true);
    assert.equal(state.settings.passwordPromptMode, "app_start");
    assert.equal(state.settings.coverBackgroundPath, null);
    assert.equal(state.settings.coverBackgroundMode, "image");
  } finally {
    store.dispose();
  }
});
