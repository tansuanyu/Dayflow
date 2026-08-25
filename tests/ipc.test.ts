import test from "node:test";
import assert from "node:assert/strict";
import { access, cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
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
    const themed = await service.execute({ type: "settings.themeColor", color: "#7c3aed", version: response.state.version });
    assert.equal(themed.state.settings.themeColor, "#7c3aed");
    const closeBehavior = await service.execute({ type: "settings.closeBehavior", behavior: "tray", version: themed.state.version });
    assert.equal(closeBehavior.state.settings.closeBehavior, "tray");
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
    assert.equal((await service.readAsset("achievement", imageFilename, true)).content.toString(), "thumbnail-cover");
    assert.equal((await service.readAsset("achievement", iconFilename, true)).content.toString(), "thumbnail-icon");
    assert.deepEqual(thumbnailKinds, ["cover", "icon"]);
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
