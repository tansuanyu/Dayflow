import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { completionNoteFor, occurrenceOutcome } from "../shared/model";
import { createSqliteStore, type SqliteDataStore } from "../server/database";
import { ConflictError, ValidationError } from "../server/store";

async function isolatedStore(): Promise<{ root: string; store: SqliteDataStore }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "dayflow-sqlite-store-"));
  const yamlDirectory = path.join(root, "yaml");
  await cp(path.resolve("data"), yamlDirectory, { recursive: true, filter: (source) => !source.includes("backups") && !source.includes("cache") && !source.includes("uploads") });
  const store = await createSqliteStore({ databasePath: path.join(root, "dayflow.sqlite3"), importYamlDirectory: yamlDirectory });
  return { root, store };
}

async function dispose(fixture: { root: string; store: SqliteDataStore }) {
  fixture.store.dispose();
  await rm(fixture.root, { recursive: true, force: true });
}

test("SQLite 仓储创建、更新、完成和恢复普通任务", async () => {
  const fixture = await isolatedStore();
  try {
    const initial = fixture.store.getState();
    let notifications = 0;
    fixture.store.subscribe(() => { notifications += 1; });
    const created = await fixture.store.createTask({ title: "SQLite 普通任务", tags: ["数据库"], scheduledDate: "2026-08-25" }, initial.version);
    let state = fixture.store.getState();
    assert.equal(state.tasks[0].id, created.id);
    assert.equal(state.history.at(-1)?.action, "created");
    assert.equal(notifications, 1);

    const updated = await fixture.store.updateTask(created.id, { title: "SQLite 已更新任务", priority: "high", tags: ["数据库", "测试"] }, state.version);
    assert.equal(updated.createdAt, created.createdAt);
    state = fixture.store.getState();
    assert.deepEqual(state.tasks.find((task) => task.id === created.id)?.tags, ["数据库", "测试"]);

    await fixture.store.taskAction(created.id, "complete", undefined, state.version, "事务完成说明");
    state = fixture.store.getState();
    const completed = state.tasks.find((task) => task.id === created.id)!;
    assert.equal(completed.status, "completed");
    assert.equal(completionNoteFor(completed, state.history, "2026-08-25"), "事务完成说明");

    await fixture.store.taskAction(created.id, "reopen", undefined, state.version);
    state = fixture.store.getState();
    assert.equal(state.tasks.find((task) => task.id === created.id)?.status, "active");
    assert.equal(state.tasks.find((task) => task.id === created.id)?.completionKind, null);
    await fixture.store.taskAction(created.id, "overcomplete", undefined, state.version, "额外交付验收材料");
    state = fixture.store.getState();
    const overcompleted = state.tasks.find((task) => task.id === created.id)!;
    assert.equal(overcompleted.status, "completed");
    assert.equal(overcompleted.completionKind, "overcompleted");
    assert.equal(completionNoteFor(overcompleted, state.history, "2026-08-25"), "额外交付验收材料");
    assert.equal(state.history.at(-1)?.details?.completionKind, "overcompleted");
    await fixture.store.taskAction(created.id, "reopen", undefined, state.version);
    await assert.rejects(() => fixture.store.updateTask(created.id, { priority: "low" }, initial.version), ConflictError);
  } finally {
    await dispose(fixture);
  }
});

test("SQLite 仓储按实例追加周期完成、跳过和恢复事件", async () => {
  const fixture = await isolatedStore();
  try {
    let state = fixture.store.getState();
    const task = await fixture.store.createTask({
      title: "SQLite 周期任务",
      tags: ["重复标签", "重复标签"],
      recurrence: { type: "daily", interval: 1, startDate: "2026-08-25", endDate: null, weekdays: [1, 1], monthDay: null, missedPolicy: "merge" },
    }, state.version);
    state = fixture.store.getState();
    assert.deepEqual(state.tasks.find((item) => item.id === task.id)?.tags, ["重复标签", "重复标签"]);
    assert.deepEqual(state.tasks.find((item) => item.id === task.id)?.recurrence?.weekdays, [1, 1]);
    await fixture.store.taskAction(task.id, "complete", "2026-08-25", state.version, "完成周期实例");
    state = fixture.store.getState();
    assert.equal(occurrenceOutcome(state.history, task.id, "2026-08-25"), "completed");
    await assert.rejects(() => fixture.store.taskAction(task.id, "complete", "2026-08-25", state.version), ValidationError);
    await fixture.store.taskAction(task.id, "reopen", "2026-08-25", state.version);
    state = fixture.store.getState();
    assert.equal(occurrenceOutcome(state.history, task.id, "2026-08-25"), null);
    await fixture.store.taskAction(task.id, "skip", "2026-08-25", state.version);
    state = fixture.store.getState();
    assert.equal(occurrenceOutcome(state.history, task.id, "2026-08-25"), "skipped");
    await fixture.store.taskAction(task.id, "reopen", "2026-08-25", state.version);
    state = fixture.store.getState();
    await fixture.store.taskAction(task.id, "overcomplete", "2026-08-25", state.version, "超过周期目标");
    state = fixture.store.getState();
    assert.equal(occurrenceOutcome(state.history, task.id, "2026-08-25"), "overcompleted");
    assert.equal(state.history.at(-1)?.details?.completionKind, "overcompleted");
    assert.equal(completionNoteFor(task, state.history, "2026-08-25"), "超过周期目标");
  } finally {
    await dispose(fixture);
  }
});

test("SQLite 仓储维护项目、设置和成就", async () => {
  const fixture = await isolatedStore();
  try {
    let state = fixture.store.getState();
    const project = await fixture.store.createProject({ name: "SQLite 项目", color: "#2563eb" }, state.version);
    state = fixture.store.getState();
    await fixture.store.updateProject(project.id, { description: "项目说明" }, state.version);
    state = fixture.store.getState();
    await fixture.store.setThemeColor("#7c3aed", state.version);
    state = fixture.store.getState();
    await fixture.store.setCloseBehavior("tray", state.version);
    state = fixture.store.getState();
    await fixture.store.setShowLaunchCover(false, state.version);
    state = fixture.store.getState();
    await fixture.store.setPasswordPromptMode("tray_restore", state.version);
    state = fixture.store.getState();
    await fixture.store.setCoverBackground(null, "wallpaper_engine", state.version);
    state = fixture.store.getState();
    assert.equal(state.settings.themeColor, "#7c3aed");
    assert.equal(state.settings.closeBehavior, "tray");
    assert.equal(state.settings.showLaunchCover, false);
    assert.equal(state.settings.passwordPromptMode, "tray_restore");
    assert.equal(state.settings.coverBackgroundMode, "wallpaper_engine");

    const achievement = await fixture.store.createAchievement({ name: "SQLite 成就", condition: "完成数据库测试", experience: 300 }, state.version);
    state = fixture.store.getState();
    assert.equal(state.achievements[0].id, achievement.id);
    await fixture.store.setAchievementStatus(achievement.id, "achieved", state.version);
    state = fixture.store.getState();
    assert.equal(state.achievements.find((item) => item.id === achievement.id)?.status, "achieved");
    await fixture.store.deleteAchievement(achievement.id, state.version);
    state = fixture.store.getState();
    await fixture.store.deleteProject(project.id, state.version);
    assert.equal((await fixture.store.validate()).valid, true);
  } finally {
    await dispose(fixture);
  }
});

test("SQLite 批量操作失败时不会留下部分任务或历史事件", async () => {
  const fixture = await isolatedStore();
  try {
    let state = fixture.store.getState();
    const first = await fixture.store.createTask({ title: "批量任务一" }, state.version);
    state = fixture.store.getState();
    const second = await fixture.store.createTask({ title: "批量任务二" }, state.version);
    state = fixture.store.getState();
    await fixture.store.taskAction(second.id, "complete", undefined, state.version);
    state = fixture.store.getState();
    const versionBeforeBatch = state.version;
    const historyBeforeBatch = state.history.length;
    await assert.rejects(() => fixture.store.batch([first.id, second.id], "complete", undefined, undefined, state.version), ValidationError);
    state = fixture.store.getState();
    assert.equal(state.version, versionBeforeBatch);
    assert.equal(state.history.length, historyBeforeBatch);
    assert.equal(state.tasks.find((task) => task.id === first.id)?.status, "active");
  } finally {
    await dispose(fixture);
  }
});

test("SQLite 图片档案创建默认拍摄感想并可追加时间线", async () => {
  const fixture = await isolatedStore();
  try {
    let state = fixture.store.getState();
    const photo = await fixture.store.createPhoto({
      name: "西贡海边",
      category: "旅行",
      assetPath: "uploads/photos/photo-11111111-1111-1111-1111-111111111111.jpg",
      sha256: "a".repeat(64),
      mimeType: "image/jpeg",
      byteSize: 18 * 1024 * 1024,
      width: 6000,
      height: 4000,
      capturedAt: "2025-04-03T09:30:00.000Z",
      location: "香港 · 西贡",
      latitude: 22.3833,
      longitude: 114.273,
      metadataSource: "exif",
      captureThought: "",
    }, state.version);
    state = fixture.store.getState();
    assert.equal(state.photos.find((item) => item.id === photo.id)?.category, "旅行");
    const capture = state.photoReflections.find((item) => item.photoId === photo.id);
    assert.equal(capture?.kind, "capture");
    assert.equal(capture?.content, "");
    const laterReflection = await fixture.store.addPhotoReflection(photo.id, "多年后再看，仍然记得海风。", "2026-08-25T10:00:00.000Z", state.version);
    state = fixture.store.getState();
    assert.equal(state.photoReflections.filter((item) => item.photoId === photo.id).length, 2);
    const reflectionCreatedAt = laterReflection.createdAt;
    await fixture.store.updatePhotoReflection(laterReflection.id, "重新整理后，仍然记得那天的海风。", state.version);
    state = fixture.store.getState();
    const editedReflection = state.photoReflections.find((item) => item.id === laterReflection.id)!;
    assert.equal(editedReflection.content, "重新整理后，仍然记得那天的海风。");
    assert.equal(editedReflection.createdAt, reflectionCreatedAt);
    assert.notEqual(editedReflection.updatedAt, laterReflection.updatedAt);
    await assert.rejects(() => fixture.store.updatePhotoReflection(laterReflection.id, "", state.version), ValidationError);
    await fixture.store.updatePhoto(photo.id, { name: "西贡的海", category: "旧日旅行" }, state.version);
    state = fixture.store.getState();
    assert.equal(state.photos.find((item) => item.id === photo.id)?.name, "西贡的海");
    assert.equal(state.photos.find((item) => item.id === photo.id)?.latitude, 22.3833);
    await fixture.store.updateCaptureThought(photo.id, "按下快门时只想记住海风。", state.version);
    state = fixture.store.getState();
    assert.equal(state.photoReflections.find((item) => item.photoId === photo.id && item.kind === "capture")?.content, "按下快门时只想记住海风。");

    const job = await fixture.store.createPhotoImportJob("C:\\photos", "旅行", [{ path: "C:\\photos\\1.jpg", name: "1.jpg" }, { path: "C:\\photos\\2.jpg", name: "2.jpg" }], state.version);
    state = fixture.store.getState();
    assert.equal(state.photoImportJobs.find((item) => item.id === job.id)?.pending, 2);
    await fixture.store.setPhotoImportJobStatus(job.id, "paused", state.version);
    state = fixture.store.getState();
    assert.equal(fixture.store.getNextPhotoImportItem(job.id).item, null);
    await fixture.store.setPhotoImportJobStatus(job.id, "active", state.version);
    state = fixture.store.getState();
    const next = fixture.store.getNextPhotoImportItem(job.id).item!;
    await fixture.store.completePhotoImportItem(next.id, "skipped", "重复", state.version);
    state = fixture.store.getState();
    assert.equal(state.photoImportJobs.find((item) => item.id === job.id)?.skipped, 1);
    const finalItem = fixture.store.getNextPhotoImportItem(job.id).item!;
    await fixture.store.completePhotoImportItem(finalItem.id, "failed", "损坏", state.version);
    state = fixture.store.getState();
    assert.equal(state.photoImportJobs.find((item) => item.id === job.id)?.status, "completed");
    await fixture.store.dismissPhotoImportJob(job.id, state.version);
    state = fixture.store.getState();
    assert.equal(state.photoImportJobs.find((item) => item.id === job.id)?.acknowledged, true);

    await assert.rejects(() => fixture.store.createPhoto({ ...photo, assetPath: "uploads/photos/photo-22222222-2222-2222-2222-222222222222.jpg", name: "重复" }, fixture.store.getState().version), ConflictError);
    state = fixture.store.getState();
    const { id: _photoId, ...photoWithoutId } = photo;
    void _photoId;
    const secondPhoto = await fixture.store.createPhoto({
      ...photoWithoutId,
      name: "另一张照片",
      assetPath: "uploads/photos/photo-22222222-2222-2222-2222-222222222222.jpg",
      sha256: "b".repeat(64),
    }, state.version);
    state = fixture.store.getState();
    const achievement = await fixture.store.createAchievement({ name: "引用照片", condition: "测试保护", experience: 50, imagePath: photo.assetPath }, state.version);
    state = fixture.store.getState();
    await assert.rejects(() => fixture.store.deletePhotos([photo.id, secondPhoto.id], state.version), ConflictError);
    assert.equal(fixture.store.getState().photos.length, 2);
    await fixture.store.deleteAchievement(achievement.id, state.version);
    state = fixture.store.getState();
    const deleted = await fixture.store.deletePhotos([photo.id, secondPhoto.id], state.version);
    assert.equal(deleted.length, 2);
    assert.equal(fixture.store.getState().photos.length, 0);
  } finally {
    await dispose(fixture);
  }
});
