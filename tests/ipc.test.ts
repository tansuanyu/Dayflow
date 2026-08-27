import test from "node:test";
import assert from "node:assert/strict";
import { access, cp, lstat, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDesktopDataService, errorCode } from "../desktop/data-ipc";

async function isolatedService() {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "dayflow-ipc-"));
  const dataDir = path.join(temporaryRoot, "data");
  await cp(path.resolve("data"), dataDir, { recursive: true, filter: (source) => !source.includes("backups") });
  return createDesktopDataService({ dataDir, watchFiles: false });
}

test("IPC 数据服务可以读取状态并执行语义化任务命令", async () => {
  const service = await isolatedService();
  try {
    const initial = service.getState();
    const response = await service.execute({ type: "task.create", input: { title: "IPC 测试任务" }, version: initial.version });
    assert.notEqual(response.state.version, initial.version);
    assert.equal(response.state.tasks.some((task) => task.title === "IPC 测试任务"), true);
    const created = response.state.tasks.find((task) => task.title === "IPC 测试任务")!;
    const overcompleted = await service.execute({ type: "task.action", id: created.id, action: "overcomplete", completionNote: "IPC 超量完成", version: response.state.version });
    assert.equal(overcompleted.state.tasks.find((task) => task.id === created.id)?.completionKind, "overcompleted");
    assert.equal(overcompleted.state.history.at(-1)?.details?.completionKind, "overcompleted");
    const themed = await service.execute({ type: "settings.themeColor", color: "#7c3aed", version: overcompleted.state.version });
    assert.equal(themed.state.settings.themeColor, "#7c3aed");
    const closeBehavior = await service.execute({ type: "settings.closeBehavior", behavior: "tray", version: themed.state.version });
    assert.equal(closeBehavior.state.settings.closeBehavior, "tray");
    const cover = await service.execute({ type: "settings.showLaunchCover", enabled: false, version: closeBehavior.state.version });
    assert.equal(cover.state.settings.showLaunchCover, false);
    const promptMode = await service.execute({ type: "settings.passwordPromptMode", mode: "tray_restore", version: cover.state.version });
    assert.equal(promptMode.state.settings.passwordPromptMode, "tray_restore");
  } finally {
    service.dispose();
  }
});

test("IPC 数据服务保留版本冲突保护并广播最新状态", async () => {
  const service = await isolatedService();
  try {
    const version = service.getState().version;
    let notificationVersion = "";
    const unsubscribe = service.subscribe((state) => { notificationVersion = state.version; });
    await service.execute({ type: "task.create", input: { title: "第一次 IPC 写入" }, version });
    assert.equal(notificationVersion, service.getState().version);
    await assert.rejects(
      () => service.execute({ type: "task.create", input: { title: "冲突 IPC 写入" }, version }),
      (error) => errorCode(error) === "CONFLICT",
    );
    unsubscribe();
  } finally {
    service.dispose();
  }
});

test("IPC 只接受白名单命令", async () => {
  const service = await isolatedService();
  try {
    await assert.rejects(
      () => service.execute({ type: "filesystem.read" }),
      (error) => errorCode(error) === "VALIDATION",
    );
  } finally {
    service.dispose();
  }
});

test("IPC 拒绝伪造扩展名或损坏的图片内容", async () => {
  const service = await isolatedService();
  try {
    await assert.rejects(
      () => service.execute({ type: "achievement.saveAsset", kind: "image", dataUrl: "data:image/png;base64,aGVsbG8=" }),
      (error) => errorCode(error) === "VALIDATION",
    );
  } finally {
    service.dispose();
  }
});

test("成就展示图与图标使用不同的中心裁剪缩略图", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "dayflow-thumbnail-"));
  const dataDir = path.join(temporaryRoot, "data");
  await cp(path.resolve("resources", "default-data"), dataDir, { recursive: true });
  const thumbnailKinds: string[] = [];
  const service = await createDesktopDataService({
    dataDir,
    backupRoot: path.join(temporaryRoot, "backups"),
    watchFiles: false,
    imageProcessor: {
      validate: () => undefined,
      thumbnail: (_content, kind) => {
        thumbnailKinds.push(kind);
        return Buffer.from(`thumbnail-${kind}`);
      },
    },
  });
  const png = "data:image/png;base64,iVBORw0KGgo=";
  try {
    const image = await service.execute({ type: "achievement.saveAsset", kind: "image", dataUrl: png });
    const icon = await service.execute({ type: "achievement.saveAsset", kind: "icon", dataUrl: png });
    const imageFilename = path.basename((image.result as { path: string }).path);
    const iconFilename = path.basename((icon.result as { path: string }).path);
    const imagePreview = await service.readAsset("achievement", imageFilename, true);
    const iconPreview = await service.readAsset("achievement", iconFilename, true);
    assert.equal(imagePreview.content.toString(), "thumbnail-cover");
    assert.equal(iconPreview.content.toString(), "thumbnail-icon");
    assert.match(imagePreview.cacheControl, /immutable/);
    assert.match(iconPreview.cacheControl, /immutable/);
    assert.deepEqual(thumbnailKinds, ["cover", "icon"]);
  } finally {
    service.dispose();
  }
});

test("SQLite 批量目录导入提取元数据并可暂停续传和删除", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "dayflow-photo-batch-"));
  const dataDir = path.join(temporaryRoot, "data");
  const sourceDir = path.join(temporaryRoot, "source", "nested");
  await cp(path.resolve("resources", "default-data"), dataDir, { recursive: true });
  await mkdir(sourceDir, { recursive: true });
  const png = Buffer.from("iVBORw0KGgo=", "base64");
  await writeFile(path.join(sourceDir, "one.png"), png);
  await writeFile(path.join(sourceDir, "duplicate.png"), png);
  const thumbnailKinds: string[] = [];
  const service = await createDesktopDataService({
    dataDir,
    storageMode: "sqlite",
    backupRoot: path.join(temporaryRoot, "backups"),
    watchFiles: false,
    imageProcessor: {
      validate: () => ({ width: 200, height: 100, capturedAt: "2024-01-02T03:04:05.000Z", latitude: 22.3, longitude: 114.2 }),
      thumbnail: (_content, kind) => {
        thumbnailKinds.push(kind);
        return Buffer.from("thumbnail");
      },
    },
  });
  try {
    let response = await service.execute({ type: "photo.batchScan", directory: path.join(temporaryRoot, "source"), category: "旅行", version: service.getState().version });
    const jobId = (response.result as { id: string }).id;
    assert.equal(response.state.photoImportJobs[0].pending, 2);
    response = await service.execute({ type: "photo.batchPause", jobId, version: response.state.version });
    assert.equal(response.state.photoImportJobs[0].status, "paused");
    response = await service.execute({ type: "photo.batchResume", jobId, version: response.state.version });
    response = await service.execute({ type: "photo.batchProcessNext", jobId, version: response.state.version });
    assert.equal(response.state.photos[0].capturedAt, "2024-01-02T03:04:05.000Z");
    assert.equal(response.state.photos[0].latitude, 22.3);
    response = await service.execute({ type: "photo.batchProcessNext", jobId, version: response.state.version });
    assert.equal(response.state.photoImportJobs[0].status, "completed");
    assert.equal(response.state.photoImportJobs[0].imported, 1);
    assert.equal(response.state.photoImportJobs[0].skipped, 1);
    const photo = response.state.photos[0];
    response = await service.execute({ type: "photo.batchDismiss", jobId, version: response.state.version });
    assert.equal(response.state.photoImportJobs[0].acknowledged, true);
    const preview = await service.readAsset("photo", path.basename(photo.assetPath), true);
    assert.equal(preview.content.toString(), "thumbnail");
    assert.match(preview.cacheControl, /immutable/);
    assert.deepEqual(thumbnailKinds, ["photo-grid"]);
    response = await service.execute({ type: "photo.batchDelete", ids: [photo.id], version: response.state.version });
    assert.equal(response.state.photos.length, 0);
    await assert.rejects(() => access(path.join(dataDir, photo.assetPath)));
  } finally {
    service.dispose();
  }
});

test("SQLite 批量目录导入可取消剩余队列并保留已经导入的照片", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "dayflow-photo-batch-cancel-"));
  const dataDir = path.join(temporaryRoot, "data");
  const sourceDir = path.join(temporaryRoot, "source");
  await cp(path.resolve("resources", "default-data"), dataDir, { recursive: true });
  await mkdir(sourceDir, { recursive: true });
  await writeFile(path.join(sourceDir, "one.png"), Buffer.from("iVBORw0KGgo=", "base64"));
  await writeFile(path.join(sourceDir, "two.png"), Buffer.from("iVBORw0KGgoAAA=", "base64"));
  const service = await createDesktopDataService({
    dataDir,
    storageMode: "sqlite",
    backupRoot: path.join(temporaryRoot, "backups"),
    watchFiles: false,
    imageProcessor: {
      validate: () => ({ width: 200, height: 100, capturedAt: null, latitude: null, longitude: null }),
      thumbnail: () => Buffer.from("thumbnail"),
    },
  });
  try {
    let response = await service.execute({ type: "photo.batchScan", directory: sourceDir, category: "待取消", version: service.getState().version });
    const jobId = (response.result as { id: string }).id;
    response = await service.execute({ type: "photo.batchProcessNext", jobId, version: response.state.version });
    const importedPhoto = response.state.photos[0];
    assert.equal(response.state.photoImportJobs[0].pending, 1);
    response = await service.execute({ type: "photo.batchCancel", jobId, version: response.state.version });
    assert.equal((response.result as { pending: number }).pending, 1);
    assert.equal(response.state.photoImportJobs.length, 0);
    assert.equal(response.state.photos.length, 1);
    await access(path.join(dataDir, importedPhoto.assetPath));
  } finally {
    service.dispose();
  }
});

test("SQLite 目录导入按真实签名识别扩展名错误的本地图片", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "dayflow-photo-signature-"));
  const dataDir = path.join(temporaryRoot, "data");
  const sourceDir = path.join(temporaryRoot, "source");
  await cp(path.resolve("resources", "default-data"), dataDir, { recursive: true });
  await mkdir(sourceDir, { recursive: true });
  await writeFile(path.join(sourceDir, "actually-png.jpg"), Buffer.from("iVBORw0KGgo=", "base64"));
  const service = await createDesktopDataService({
    dataDir,
    storageMode: "sqlite",
    backupRoot: path.join(temporaryRoot, "backups"),
    watchFiles: false,
    imageProcessor: {
      validate: () => ({ width: 1200, height: 853, capturedAt: null, latitude: null, longitude: null }),
      thumbnail: () => Buffer.from("thumbnail"),
    },
  });
  try {
    let response = await service.execute({ type: "photo.batchScan", directory: sourceDir, category: "签名识别", version: service.getState().version });
    const jobId = (response.result as { id: string }).id;
    response = await service.execute({ type: "photo.batchProcessNext", jobId, version: response.state.version });
    assert.equal(response.state.photoImportJobs[0].failed, 0);
    assert.equal(response.state.photoImportJobs[0].imported, 1);
    assert.equal(response.state.photos[0].mimeType, "image/png");
    assert.match(response.state.photos[0].assetPath, /\.png$/);
  } finally {
    service.dispose();
  }
});

test("完整备份复制 YAML 与上传资源，但不嵌套缓存和滚动备份", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "dayflow-full-backup-"));
  const dataDir = path.join(temporaryRoot, "data");
  const backupRoot = path.join(temporaryRoot, "snapshots");
  await cp(path.resolve("resources", "default-data"), dataDir, { recursive: true });
  await mkdir(path.join(dataDir, "uploads", "cover"), { recursive: true });
  await mkdir(path.join(dataDir, "cache"), { recursive: true });
  await mkdir(path.join(dataDir, "backups"), { recursive: true });
  await writeFile(path.join(dataDir, "uploads", "cover", "sample.txt"), "upload", "utf8");
  await writeFile(path.join(dataDir, "cache", "ignored.txt"), "cache", "utf8");
  await writeFile(path.join(dataDir, "backups", "ignored.yaml"), "backup", "utf8");
  const service = await createDesktopDataService({ dataDir, backupRoot, watchFiles: false });
  try {
    const initialVersion = service.getState().version;
    const response = await service.execute({ type: "maintenance.createBackup", version: initialVersion });
    const result = response.result as { directory: string };
    assert.equal(response.state.version, initialVersion);
    assert.equal(await readFile(path.join(result.directory, "uploads", "cover", "sample.txt"), "utf8"), "upload");
    assert.equal(JSON.parse(await readFile(path.join(result.directory, "manifest.json"), "utf8")).version, initialVersion);
    await assert.rejects(() => access(path.join(result.directory, "cache", "ignored.txt")));
    await assert.rejects(() => access(path.join(result.directory, "backups", "ignored.yaml")));
  } finally {
    service.dispose();
  }
});

test("完整备份可以读取 Junction 数据根目录但仍复制实际内容", { skip: process.platform !== "win32" }, async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "dayflow-junction-backup-"));
  const sourceDataDir = path.join(temporaryRoot, "source-data");
  const linkedDataDir = path.join(temporaryRoot, "linked-data");
  const backupRoot = path.join(temporaryRoot, "snapshots");
  await cp(path.resolve("resources", "default-data"), sourceDataDir, { recursive: true });
  await symlink(sourceDataDir, linkedDataDir, "junction");
  const service = await createDesktopDataService({ dataDir: linkedDataDir, backupRoot, watchFiles: false });
  try {
    const response = await service.execute({ type: "maintenance.createBackup", version: service.getState().version });
    const directory = (response.result as { directory: string }).directory;
    await access(path.join(directory, "tasks.yaml"));
    assert.equal((await lstat(path.join(directory, "tasks.yaml"))).isSymbolicLink(), false);
  } finally {
    service.dispose();
  }
});

test("完整快照始终只保留最新 5 份", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "dayflow-backup-retention-"));
  const dataDir = path.join(temporaryRoot, "data");
  const backupRoot = path.join(temporaryRoot, "snapshots");
  await cp(path.resolve("resources", "default-data"), dataDir, { recursive: true });
  const service = await createDesktopDataService({ dataDir, backupRoot, watchFiles: false });
  try {
    const createdNames: string[] = [];
    for (let index = 0; index < 7; index += 1) {
      const response = await service.execute({ type: "maintenance.createBackup", version: service.getState().version });
      createdNames.push((response.result as { name: string }).name);
    }
    const listed = await service.execute({ type: "maintenance.listBackups" });
    const backups = listed.result as { name: string; valid: boolean }[];
    assert.equal(backups.length, 5);
    assert.equal(backups.every((backup) => backup.valid), true);
    assert.equal(backups.some((backup) => backup.name === createdNames[0]), false);
    assert.equal(backups.some((backup) => backup.name === createdNames.at(-1)), true);
  } finally {
    service.dispose();
  }
});

test("恢复完整快照会替换数据并先保存当前状态", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "dayflow-backup-restore-"));
  const dataDir = path.join(temporaryRoot, "data");
  const backupRoot = path.join(temporaryRoot, "snapshots");
  await cp(path.resolve("resources", "default-data"), dataDir, { recursive: true });
  const service = await createDesktopDataService({ dataDir, backupRoot, watchFiles: false });
  try {
    const original = await service.execute({ type: "maintenance.createBackup", version: service.getState().version });
    const originalName = (original.result as { name: string }).name;
    await service.execute({ type: "task.create", input: { title: "恢复前临时任务" }, version: service.getState().version });
    assert.equal(service.getState().tasks.some((task) => task.title === "恢复前临时任务"), true);
    const restored = await service.execute({ type: "maintenance.restoreBackup", name: originalName, version: service.getState().version });
    const result = restored.result as { safetyBackup: { name: string }; version: string };
    assert.equal(restored.state.tasks.some((task) => task.title === "恢复前临时任务"), false);
    assert.notEqual(result.safetyBackup.name, originalName);
    const backups = (await service.execute({ type: "maintenance.listBackups" })).result as { name: string }[];
    assert.equal(backups.some((backup) => backup.name === result.safetyBackup.name), true);
  } finally {
    service.dispose();
  }
});

test("损坏的完整快照会被标记并拒绝恢复", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "dayflow-backup-invalid-"));
  const dataDir = path.join(temporaryRoot, "data");
  const backupRoot = path.join(temporaryRoot, "snapshots");
  await cp(path.resolve("resources", "default-data"), dataDir, { recursive: true });
  const service = await createDesktopDataService({ dataDir, backupRoot, watchFiles: false });
  try {
    const created = await service.execute({ type: "maintenance.createBackup", version: service.getState().version });
    const name = (created.result as { name: string }).name;
    await writeFile(path.join(backupRoot, name, "tasks.yaml"), "not: valid", "utf8");
    const listed = (await service.execute({ type: "maintenance.listBackups" })).result as { name: string; valid: boolean }[];
    assert.equal(listed.find((backup) => backup.name === name)?.valid, false);
    const version = service.getState().version;
    await assert.rejects(() => service.execute({ type: "maintenance.restoreBackup", name, version }), (error) => errorCode(error) === "INTERNAL" || errorCode(error) === "VALIDATION");
    assert.equal(service.getState().version, version);
  } finally {
    service.dispose();
  }
});

test("SQLite 模式首次迁移先备份 YAML，并支持数据库与上传资源的完整恢复", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "dayflow-sqlite-ipc-"));
  const dataDir = path.join(temporaryRoot, "data");
  const backupRoot = path.join(temporaryRoot, "snapshots");
  await cp(path.resolve("resources", "default-data"), dataDir, { recursive: true });
  await mkdir(path.join(dataDir, "uploads", "cover"), { recursive: true });
  await writeFile(path.join(dataDir, "uploads", "cover", "archived.txt"), "snapshot asset", "utf8");
  const yamlBefore = await Promise.all(["tasks.yaml", "projects.yaml", "settings.yaml", "history.yaml", "achievements.yaml"]
    .map((filename) => readFile(path.join(dataDir, filename), "utf8")));

  const service = await createDesktopDataService({ dataDir, backupRoot, storageMode: "sqlite", watchFiles: false });
  try {
    assert.equal(service.storageMode, "sqlite");
    await access(path.join(dataDir, "dayflow.sqlite3"));
    const initialCount = service.getState().tasks.length;
    const firstManifests = await Promise.all((await (await import("node:fs/promises")).readdir(backupRoot))
      .filter((name) => name.startsWith("Dayflow-backup-"))
      .map((name) => readFile(path.join(backupRoot, name, "manifest.json"), "utf8").then(JSON.parse)));
    assert.equal(firstManifests.some((manifest) => manifest.storage === "yaml"), true);

    await service.execute({ type: "task.create", input: { title: "SQLite 快照内任务" }, version: service.getState().version });
    const snapshot = await service.execute({ type: "maintenance.createBackup", version: service.getState().version });
    const snapshotName = (snapshot.result as { name: string }).name;
    await service.execute({ type: "task.create", input: { title: "SQLite 恢复后应消失" }, version: service.getState().version });
    await writeFile(path.join(dataDir, "uploads", "cover", "archived.txt"), "changed asset", "utf8");
    await writeFile(path.join(dataDir, "uploads", "cover", "temporary.txt"), "remove me", "utf8");
    const restored = await service.execute({ type: "maintenance.restoreBackup", name: snapshotName, version: service.getState().version });
    assert.equal(restored.state.tasks.length, initialCount + 1);
    assert.equal(restored.state.tasks.some((task) => task.title === "SQLite 快照内任务"), true);
    assert.equal(restored.state.tasks.some((task) => task.title === "SQLite 恢复后应消失"), false);
    assert.equal(await readFile(path.join(dataDir, "uploads", "cover", "archived.txt"), "utf8"), "snapshot asset");
    await assert.rejects(() => access(path.join(dataDir, "uploads", "cover", "temporary.txt")));
    assert.notEqual((restored.result as { safetyBackup: { name: string } }).safetyBackup.name, snapshotName);

    const listed = (await service.execute({ type: "maintenance.listBackups" })).result as { name: string; valid: boolean }[];
    assert.equal(listed.find((backup) => backup.name === snapshotName)?.valid, true);
    assert.equal(listed.some((backup) => backup.valid === false), true);
  } finally {
    service.dispose();
  }

  const yamlAfter = await Promise.all(["tasks.yaml", "projects.yaml", "settings.yaml", "history.yaml", "achievements.yaml"]
    .map((filename) => readFile(path.join(dataDir, filename), "utf8")));
  assert.deepEqual(yamlAfter, yamlBefore);

  const reopened = await createDesktopDataService({ dataDir, backupRoot, storageMode: "sqlite", watchFiles: false });
  try {
    assert.equal(reopened.getState().tasks.some((task) => task.title === "SQLite 快照内任务"), true);
  } finally {
    reopened.dispose();
  }
});
