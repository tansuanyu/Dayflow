import test from "node:test";
import assert from "node:assert/strict";
import { cp, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createTemporaryDirectory } from "./temporary-directory";

const sourceData = path.resolve("data");
const temporaryRoot = await createTemporaryDirectory("dayflow-store-");
const temporaryData = path.join(temporaryRoot, "data");
await cp(sourceData, temporaryData, { recursive: true, filter: (source) => !source.includes("backups") });
process.env.DAYFLOW_DATA_DIR = temporaryData;
const { createStore, ConflictError, ValidationError } = await import("../server/store");

test("文件存储可校验、创建任务并生成备份", async () => {
  const store = await createStore({ watchFiles: false });
  const original = store.getState();
  const created = await store.createTask({ title: "临时测试任务", scheduledDate: "2026-07-22" }, original.version);
  const next = store.getState();
  assert.equal(next.tasks.some((task) => task.id === created.id), true);
  assert.notEqual(next.version, original.version);
  assert.equal((await readdir(path.join(temporaryData, "backups"))).some((name) => name.startsWith("tasks-")), true);
});

test("过期版本会拒绝覆盖", async () => {
  const store = await createStore({ watchFiles: false });
  const version = store.getState().version;
  await store.createTask({ title: "第一次修改" }, version);
  await assert.rejects(() => store.createTask({ title: "冲突修改" }, version), ConflictError);
});

test("一次写入只广播一次最新状态", async () => {
  const store = await createStore({ watchFiles: false });
  let notifications = 0;
  store.subscribe(() => { notifications += 1; });
  await store.createTask({ title: "单次广播测试" }, store.getState().version);
  assert.equal(notifications, 1);
});

test("启动封面背景写入设置并参与内容版本", async () => {
  const store = await createStore({ watchFiles: false });
  const before = store.getState();
  await store.setCoverBackground("uploads/cover/background-test.webp", "image", before.version);
  const customized = store.getState();
  assert.equal(customized.settings.coverBackgroundPath, "uploads/cover/background-test.webp");
  assert.equal(customized.settings.coverBackgroundMode, "image");
  assert.notEqual(customized.version, before.version);
  await store.setCoverBackground(null, "wallpaper_engine", customized.version);
  assert.equal(store.getState().settings.coverBackgroundPath, null);
  assert.equal(store.getState().settings.coverBackgroundMode, "wallpaper_engine");
});

test("动态壁纸选择在 Store 重启后保持不变", async () => {
  const store = await createStore({ watchFiles: false });
  const before = store.getState();
  await store.setCoverBackground(null, "wallpaper_engine", before.version);
  store.dispose();

  const restarted = await createStore({ watchFiles: false });
  try {
    assert.equal(restarted.getState().settings.coverBackgroundPath, null);
    assert.equal(restarted.getState().settings.coverBackgroundMode, "wallpaper_engine");
  } finally {
    restarted.dispose();
  }
});

test("全局主题色经过校验并在 Store 重启后保持", async () => {
  const store = await createStore({ watchFiles: false });
  const before = store.getState();
  assert.throws(() => store.setThemeColor("red", before.version), ValidationError);
  await store.setThemeColor("#2563EB", before.version);
  assert.equal(store.getState().settings.themeColor, "#2563eb");
  store.dispose();
  const restarted = await createStore({ watchFiles: false });
  try { assert.equal(restarted.getState().settings.themeColor, "#2563eb"); }
  finally { restarted.dispose(); }
});

test("窗口关闭方式写入设置并在 Store 重启后保持", async () => {
  const store = await createStore({ watchFiles: false });
  const before = store.getState();
  await store.setCloseBehavior("tray", before.version);
  assert.equal(store.getState().settings.closeBehavior, "tray");
  store.dispose();
  const restarted = await createStore({ watchFiles: false });
  try { assert.equal(restarted.getState().settings.closeBehavior, "tray"); }
  finally { restarted.dispose(); }
});

test("启动封面和密码确认方式写入设置并在 Store 重启后保持", async () => {
  const store = await createStore({ watchFiles: false });
  let state = store.getState();
  await store.setShowLaunchCover(false, state.version);
  state = store.getState();
  await store.setPasswordPromptMode("tray_restore", state.version);
  assert.equal(store.getState().settings.showLaunchCover, false);
  assert.equal(store.getState().settings.passwordPromptMode, "tray_restore");
  store.dispose();
  const restarted = await createStore({ watchFiles: false });
  try {
    assert.equal(restarted.getState().settings.showLaunchCover, false);
    assert.equal(restarted.getState().settings.passwordPromptMode, "tray_restore");
  } finally {
    restarted.dispose();
  }
});

test("周期实例完成写入历史和完成说明而不结束任务", async () => {
  const store = await createStore({ watchFiles: false });
  const recurring = await store.createTask({
    title: "周期完成说明测试",
    recurrence: { type: "daily", interval: 1, startDate: "2026-07-22", endDate: null, weekdays: [], monthDay: null, missedPolicy: "merge" },
  }, store.getState().version);
  await store.taskAction(recurring.id, "complete", "2026-07-22", store.getState().version, " 已推进到评审阶段 ");
  const next = store.getState();
  assert.equal(next.tasks.find((task) => task.id === recurring.id)?.status, "active");
  assert.equal(next.history.some((event) => event.taskId === recurring.id && event.occurrenceDate === "2026-07-22" && event.action === "completed" && event.details?.completionNote === "已推进到评审阶段"), true);
});

test("一次性任务完成说明写入完成事件", async () => {
  const store = await createStore({ watchFiles: false });
  const beforeCreate = store.getState();
  const task = await store.createTask({ title: "交付结果" }, beforeCreate.version);
  const beforeComplete = store.getState();
  await store.taskAction(task.id, "complete", undefined, beforeComplete.version, "最终文件已交付");
  const next = store.getState();
  assert.equal(next.tasks.find((item) => item.id === task.id)?.status, "completed");
  assert.equal(next.history.some((event) => event.taskId === task.id && event.action === "completed" && event.details?.completionNote === "最终文件已交付"), true);
});

test("文件存储支持普通任务和周期实例超量完成并可恢复", async () => {
  const store = await createStore({ watchFiles: false });
  const ordinary = await store.createTask({ title: "超量交付" }, store.getState().version);
  await store.taskAction(ordinary.id, "overcomplete", undefined, store.getState().version, "额外交付测试报告");
  let state = store.getState();
  assert.equal(state.tasks.find((item) => item.id === ordinary.id)?.completionKind, "overcompleted");
  assert.equal(state.history.at(-1)?.details?.completionKind, "overcompleted");
  await store.taskAction(ordinary.id, "reopen", undefined, state.version);
  state = store.getState();
  assert.equal(state.tasks.find((item) => item.id === ordinary.id)?.completionKind, null);

  const recurring = await store.createTask({
    title: "周期超量交付",
    recurrence: { type: "daily", interval: 1, startDate: "2026-07-22", endDate: null, weekdays: [], monthDay: null, missedPolicy: "merge" },
  }, state.version);
  await store.taskAction(recurring.id, "overcomplete", "2026-07-22", store.getState().version);
  assert.equal(store.getState().history.at(-1)?.details?.completionKind, "overcompleted");
});

test("重复完成和无效周期日期会被拒绝", async () => {
  const store = await createStore({ watchFiles: false });
  const task = await store.createTask({ title: "状态约束测试" }, store.getState().version);
  await store.taskAction(task.id, "complete", undefined, store.getState().version);
  await assert.rejects(() => store.taskAction(task.id, "complete", undefined, store.getState().version), ValidationError);

  const recurring = await store.createTask({
    title: "周期日期约束测试",
    recurrence: { type: "weekly", interval: 1, startDate: "2026-07-06", endDate: null, weekdays: [1], monthDay: null, missedPolicy: "carry" },
  }, store.getState().version);
  await assert.rejects(() => store.taskAction(recurring.id, "complete", "2026-07-07", store.getState().version), ValidationError);
});

test("成就可以创建、达成并撤销达成", async () => {
  const store = await createStore({ watchFiles: false });
  const beforeCreate = store.getState();
  const achievement = await store.createAchievement({ name: "完成测试", condition: "通过全部测试", experience: 300 }, beforeCreate.version);
  assert.equal(achievement.status, "locked");
  const beforeAchieve = store.getState();
  await store.setAchievementStatus(achievement.id, "achieved", beforeAchieve.version);
  const achieved = store.getState().achievements.find((item) => item.id === achievement.id);
  assert.equal(achieved?.status, "achieved");
  assert.equal(typeof achieved?.achievedAt, "string");
  await store.setAchievementStatus(achievement.id, "locked", store.getState().version);
  const reopened = store.getState().achievements.find((item) => item.id === achievement.id);
  assert.equal(reopened?.status, "locked");
  assert.equal(reopened?.achievedAt, null);
});

test("成就支持创建时填写历史达成时间并在编辑时修改", async () => {
  const store = await createStore({ watchFiles: false });
  const firstTime = "2025-05-01T08:30:00.000Z";
  const achievement = await store.createAchievement({ name: "历史成就", condition: "完成过去的重要节点", experience: 500, status: "achieved", achievedAt: firstTime }, store.getState().version);
  assert.equal(achievement.status, "achieved");
  assert.equal(achievement.achievedAt, firstTime);
  const nextTime = "2025-05-02T09:45:00.000Z";
  const updated = await store.updateAchievement(achievement.id, { achievedAt: nextTime }, store.getState().version);
  assert.equal(updated.achievedAt, nextTime);
});

test("不同进程持有旧版本时不会覆盖磁盘新数据", async () => {
  const first = await createStore({ watchFiles: false });
  const second = await createStore({ watchFiles: false });
  const staleVersion = second.getState().version;
  await first.createTask({ title: "磁盘上的新任务" }, first.getState().version);
  await assert.rejects(() => second.createTask({ title: "不应覆盖的新任务" }, staleVersion), ConflictError);
});

test("非法外部 YAML 会被校验拒绝", async () => {
  const store = await createStore({ watchFiles: false });
  await writeFile(path.join(temporaryData, "tasks.yaml"), "schemaVersion: 1\ntasks: invalid\n", "utf8");
  await assert.rejects(() => store.validate());
});
