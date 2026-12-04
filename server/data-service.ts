import { createHash, randomUUID } from "node:crypto";
import { access, cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DayflowDataCommand } from "../shared/ipc";
import { ConflictError, createStore, NotFoundError, validateDataDirectory, ValidationError } from "./store";
import { openDayflowDatabase } from "./database/database";
import { createSqliteStore, SqliteDataStore } from "./database/store";
import { validateDatabaseState } from "./database/state";
import { defaultSqliteDatabaseFilename, resolveRuntimeStorage } from "./runtime-storage";
import { LocalMediaObjectStore } from "./media-store";

const imageTypes = {
  "image/png": { extension: "png", contentType: "image/png" },
  "image/jpeg": { extension: "jpg", contentType: "image/jpeg" },
  "image/webp": { extension: "webp", contentType: "image/webp" },
  "image/gif": { extension: "gif", contentType: "image/gif" },
} as const;
const maximumImageBytes = 64 * 1024 * 1024;
const requiredDataFiles = ["tasks.yaml", "projects.yaml", "settings.yaml", "history.yaml", "achievements.yaml"];
const backupNamePattern = /^Dayflow-backup-\d{8}-\d{6}(?:-\d{3})?(?:-\d+)?$/;
const fullBackupLimit = 5;
const sqliteDatabaseFilename = defaultSqliteDatabaseFilename;

export type StorageMode = "yaml" | "sqlite";

type ImageProcessor = {
  validate: (content: Buffer) => Promise<void | ImageMetadata> | void | ImageMetadata;
  thumbnail: (content: Buffer, kind: "icon" | "cover" | "photo-grid") => Promise<Buffer> | Buffer;
};

type ImageMetadata = { width: number; height: number; capturedAt?: string | null; latitude?: number | null; longitude?: number | null };

async function assertNoLinkedEntries(root: string, directory = root) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    const relative = path.relative(root, target);
    const firstSegment = relative.split(path.sep)[0];
    if (directory === root && (firstSegment === "backups" || firstSegment === "cache")) continue;
    if (entry.isSymbolicLink()) throw new ValidationError(`数据目录包含不允许备份的链接：${relative}`);
    if (entry.isDirectory()) await assertNoLinkedEntries(root, target);
  }
}

function imageSignatureMatches(content: Buffer, extension: string) {
  if (extension === "png") return content.length >= 8 && content.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (extension === "jpg") return content.length >= 3 && content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff;
  if (extension === "gif") return content.length >= 6 && ["GIF87a", "GIF89a"].includes(content.subarray(0, 6).toString("ascii"));
  return content.length >= 12 && content.subarray(0, 4).toString("ascii") === "RIFF" && content.subarray(8, 12).toString("ascii") === "WEBP";
}

function timestampForDirectory(date = new Date()) {
  const iso = date.toISOString();
  return `${iso.slice(0, 10).replaceAll("-", "")}-${iso.slice(11, 19).replaceAll(":", "")}-${iso.slice(20, 23)}`;
}

async function availableBackupPath(backupRoot: string) {
  const baseName = `Dayflow-backup-${timestampForDirectory()}`;
  for (let suffix = 0; suffix < 1000; suffix += 1) {
    const name = suffix ? `${baseName}-${suffix}` : baseName;
    const directory = path.join(backupRoot, name);
    try { await access(directory); } catch { return { name, directory }; }
  }
  throw new Error("无法生成不重复的备份目录名称");
}

async function backupEntries(backupRoot: string) {
  await mkdir(backupRoot, { recursive: true });
  const entries = await readdir(backupRoot, { withFileTypes: true });
  return Promise.all(entries.filter((entry) => entry.isDirectory() && backupNamePattern.test(entry.name)).map(async (entry) => {
    const directory = path.join(backupRoot, entry.name);
    const stats = await stat(directory);
    let manifest: { createdAt?: unknown; version?: unknown; storage?: unknown } = {};
    try { manifest = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8")); } catch { /* Older or damaged snapshots are validated separately. */ }
    const createdAt = typeof manifest.createdAt === "string" && !Number.isNaN(Date.parse(manifest.createdAt)) ? manifest.createdAt : stats.mtime.toISOString();
    const version = typeof manifest.version === "string" ? manifest.version : null;
    const storage = manifest.storage === "sqlite" ? "sqlite" : "yaml";
    return { name: entry.name, directory, createdAt, version, storage, orderTime: stats.birthtimeMs || stats.mtimeMs };
  }));
}

async function pruneFullBackups(backupRoot: string) {
  const entries = (await backupEntries(backupRoot)).sort((left, right) => right.orderTime - left.orderTime || right.name.localeCompare(left.name));
  await Promise.all(entries.slice(fullBackupLimit).map((entry) => rm(entry.directory, { recursive: true, force: true })));
}

async function validateSqliteSnapshot(directory: string) {
  await assertNoLinkedEntries(directory);
  const database = openDayflowDatabase({ path: path.join(directory, sqliteDatabaseFilename), readOnly: true });
  try {
    return validateDatabaseState(database);
  } finally {
    database.close();
  }
}

async function listFullBackups(backupRoot: string, storageMode: StorageMode) {
  const entries = (await backupEntries(backupRoot)).sort((left, right) => right.orderTime - left.orderTime || right.name.localeCompare(left.name));
  return Promise.all(entries.map(async (entry) => {
    const summary = { name: entry.name, createdAt: entry.createdAt, version: entry.version };
    try {
      if (entry.storage !== storageMode) throw new ValidationError(`该快照属于 ${entry.storage === "sqlite" ? "SQLite" : "YAML"} 模式，不能在当前模式直接恢复`);
      const validated = storageMode === "sqlite" ? await validateSqliteSnapshot(entry.directory) : await validateDataDirectory(entry.directory);
      return { ...summary, version: entry.version || validated.version, valid: true as const };
    } catch (error) {
      return { ...summary, valid: false as const, reason: error instanceof Error ? error.message : "快照校验失败" };
    }
  }));
}

async function backupDirectory(backupRoot: string, name: unknown) {
  if (typeof name !== "string" || !backupNamePattern.test(name)) throw new ValidationError("备份名称无效");
  const directory = path.resolve(backupRoot, name);
  if (path.dirname(directory) !== path.resolve(backupRoot)) throw new ValidationError("备份路径无效");
  const stats = await stat(directory).catch(() => null);
  if (!stats?.isDirectory()) throw new NotFoundError("未找到要恢复的完整备份");
  return directory;
}

async function createFullBackup(dataDir: string, backupRoot: string, version: string) {
  const relativeRoot = path.relative(dataDir, backupRoot);
  if (!relativeRoot || (!relativeRoot.startsWith("..") && !path.isAbsolute(relativeRoot))) {
    throw new ValidationError("完整备份目录不能位于运行时数据目录内部");
  }
  await Promise.all(requiredDataFiles.map((filename) => access(path.join(dataDir, filename))));
  await assertNoLinkedEntries(dataDir);
  await mkdir(backupRoot, { recursive: true });
  const { name, directory } = await availableBackupPath(backupRoot);
  const temporary = path.join(backupRoot, `.creating-${process.pid}-${Date.now()}`);
  try {
    await mkdir(temporary, { recursive: false });
    const entries = await readdir(dataDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === "backups" || entry.name === "cache") continue;
      await cp(path.join(dataDir, entry.name), path.join(temporary, entry.name), {
        recursive: entry.isDirectory(),
        errorOnExist: true,
        force: false,
      });
    }
    const createdAt = new Date().toISOString();
    await writeFile(path.join(temporary, "manifest.json"), `${JSON.stringify({ format: 1, storage: "yaml", createdAt, version, files: requiredDataFiles }, null, 2)}\n`, "utf8");
    await rename(temporary, directory);
    await pruneFullBackups(backupRoot);
    return { name, directory, createdAt };
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
}

async function createSqliteFullBackup(dataDir: string, backupRoot: string, store: SqliteDataStore, expectedVersion?: string) {
  const relativeRoot = path.relative(dataDir, backupRoot);
  if (!relativeRoot || (!relativeRoot.startsWith("..") && !path.isAbsolute(relativeRoot))) {
    throw new ValidationError("完整备份目录不能位于运行时数据目录内部");
  }
  await assertNoLinkedEntries(dataDir);
  await mkdir(backupRoot, { recursive: true });
  const { name, directory } = await availableBackupPath(backupRoot);
  const temporary = path.join(backupRoot, `.creating-${process.pid}-${Date.now()}`);
  try {
    await mkdir(temporary, { recursive: false });
    const version = await store.backupTo(path.join(temporary, sqliteDatabaseFilename), expectedVersion);
    const uploadsDirectory = path.join(dataDir, "uploads");
    if ((await stat(uploadsDirectory).catch(() => null))?.isDirectory()) {
      await cp(uploadsDirectory, path.join(temporary, "uploads"), { recursive: true, errorOnExist: true, force: false });
    }
    const createdAt = new Date().toISOString();
    await writeFile(path.join(temporary, "manifest.json"), `${JSON.stringify({
      format: 2,
      storage: "sqlite",
      createdAt,
      version,
      database: sqliteDatabaseFilename,
      uploads: true,
    }, null, 2)}\n`, "utf8");
    await rename(temporary, directory);
    await pruneFullBackups(backupRoot);
    return { name, directory, createdAt };
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
}

async function pathExists(target: string) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function initializeSqliteStore(dataDir: string, backupRoot: string | null, databasePath: string) {
  if (await pathExists(databasePath)) return createSqliteStore({ databasePath });
  if (!backupRoot) throw new ValidationError("首次启用 SQLite 前必须配置完整备份目录");

  const yamlState = await validateDataDirectory(dataDir);
  await createFullBackup(dataDir, backupRoot, yamlState.version);
  const temporaryPath = path.join(path.dirname(databasePath), `.migrating-${process.pid}-${Date.now()}-${sqliteDatabaseFilename}`);
  try {
    const imported = await createSqliteStore({ databasePath: temporaryPath, importYamlDirectory: dataDir });
    imported.dispose();
    await rename(temporaryPath, databasePath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    await rm(`${temporaryPath}-wal`, { force: true });
    await rm(`${temporaryPath}-shm`, { force: true });
    throw error;
  }
  return createSqliteStore({ databasePath });
}

async function decodeImageDataUrl(dataUrl: unknown, missingMessage: string, invalidMessage: string, imageProcessor?: ImageProcessor) {
  if (typeof dataUrl !== "string") throw new ValidationError(missingMessage);
  if (dataUrl.length > Math.ceil(maximumImageBytes * 4 / 3) + 256) throw new ValidationError("图片不能超过 64 MB");
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([a-zA-Z0-9+/=\r\n]+)$/);
  if (!match) throw new ValidationError(invalidMessage);
  const type = imageTypes[match[1] as keyof typeof imageTypes];
  const content = Buffer.from(match[2], "base64");
  if (!content.length) throw new ValidationError("图片内容为空");
  if (content.length > maximumImageBytes) throw new ValidationError("图片不能超过 64 MB");
  try {
    if (!imageSignatureMatches(content, type.extension)) throw new Error("format mismatch");
    const dimensions = await imageProcessor?.validate(content);
    return { type, content, width: dimensions?.width || 1, height: dimensions?.height || 1, capturedAt: dimensions?.capturedAt || null, latitude: dimensions?.latitude ?? null, longitude: dimensions?.longitude ?? null };
  } catch {
    throw new ValidationError("图片内容损坏或实际格式与声明不一致");
  }
}

function contentTypeForImage(filename: string): string {
  const extension = path.extname(filename).slice(1).toLowerCase();
  return extension === "png" ? "image/png" : extension === "jpg" ? "image/jpeg" : extension === "webp" ? "image/webp" : "image/gif";
}

function commandVersion(command: DayflowDataCommand): string | undefined {
  return "version" in command ? command.version : undefined;
}

function validateCommand(command: unknown): asserts command is DayflowDataCommand {
  if (!command || typeof command !== "object" || typeof (command as { type?: unknown }).type !== "string") {
    throw new ValidationError("IPC 操作格式无效");
  }
}

export function errorCode(error: unknown): "CONFLICT" | "NOT_FOUND" | "VALIDATION" | "INTERNAL" {
  if (error instanceof ConflictError) return "CONFLICT";
  if (error instanceof NotFoundError) return "NOT_FOUND";
  if (error instanceof ValidationError || (error && typeof error === "object" && "issues" in error)) return "VALIDATION";
  return "INTERNAL";
}

export async function createDataService(options: {
  dataDir: string;
  backupRoot?: string;
  imageProcessor?: ImageProcessor;
  watchFiles?: boolean;
  storageMode?: StorageMode;
  databasePath?: string;
  bootstrapEmptyDatabase?: boolean;
}) {
  const dataDir = path.resolve(options.dataDir);
  const backupRoot = options.backupRoot ? path.resolve(options.backupRoot) : null;
  if (backupRoot) {
    const relative = path.relative(dataDir, backupRoot);
    if (!relative || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
      throw new ValidationError("完整备份目录不能位于运行时数据目录内部");
    }
  }
  const runtimeStorage = await resolveRuntimeStorage({
    dataDir,
    environment: options.storageMode || options.databasePath ? {
      ...process.env,
      ...(options.storageMode ? { DAYFLOW_STORAGE: options.storageMode } : {}),
      ...(options.databasePath ? { DAYFLOW_DATABASE_PATH: options.databasePath } : {}),
    } : process.env,
  });
  const storageMode = runtimeStorage.engine;
  const achievementThumbnailDir = path.join(dataDir, "cache", "achievement-thumbnails");
  const photoThumbnailDir = path.join(dataDir, "cache", "photo-thumbnails");
  const mediaStore = new LocalMediaObjectStore(dataDir);
  const pendingThumbnails = new Map<string, Promise<Buffer>>();
  type RuntimeStore = Awaited<ReturnType<typeof createStore>> | SqliteDataStore;
  if (storageMode === "sqlite" && options.bootstrapEmptyDatabase && !(await pathExists(runtimeStorage.databasePath))) {
    const bootstrap = await createSqliteStore({ databasePath: runtimeStorage.databasePath });
    bootstrap.dispose();
  }
  let store: RuntimeStore = storageMode === "sqlite"
    ? await initializeSqliteStore(dataDir, backupRoot, runtimeStorage.databasePath)
    : await createStore({ dataDir, watchFiles: options.watchFiles ?? true });
  const listeners = new Set<(state: ReturnType<RuntimeStore["getState"]>) => void>();
  let unsubscribeFromStore = store.subscribe((state) => {
    for (const listener of listeners) listener(state);
  });

  function replaceStore(nextStore: RuntimeStore, currentAlreadyDisposed = false) {
    unsubscribeFromStore();
    if (!currentAlreadyDisposed) store.dispose();
    store = nextStore;
    unsubscribeFromStore = store.subscribe((state) => {
      for (const listener of listeners) listener(state);
    });
    const state = store.getState();
    for (const listener of listeners) listener(state);
  }

  async function cachedThumbnail(cachePath: string, objectKey: string, kind: "icon" | "cover" | "photo-grid", original?: Buffer) {
    try {
      return await readFile(cachePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const existing = pendingThumbnails.get(cachePath);
    if (existing) return existing;
    if (!options.imageProcessor) return original || mediaStore.read(objectKey);
    const pending = (async () => {
      const content = await options.imageProcessor!.thumbnail(original || await mediaStore.read(objectKey), kind);
      await mkdir(path.dirname(cachePath), { recursive: true });
      const temporaryPath = `${cachePath}.${process.pid}.tmp`;
      try {
        await writeFile(temporaryPath, content);
        await rename(temporaryPath, cachePath);
      } catch (error) {
        await rm(temporaryPath, { force: true }).catch(() => undefined);
        throw error;
      }
      return content;
    })();
    pendingThumbnails.set(cachePath, pending);
    try {
      return await pending;
    } finally {
      pendingThumbnails.delete(cachePath);
    }
  }

  function photoThumbnailPath(filename: string) {
    return path.join(photoThumbnailDir, `${path.parse(filename).name}-grid-v2.jpg`);
  }

  function achievementThumbnailPath(filename: string) {
    return path.join(achievementThumbnailDir, `${path.parse(filename).name}-crop-v4.jpg`);
  }

  async function saveAchievementAsset(dataUrl: unknown, kind: unknown) {
    if (kind !== "icon" && kind !== "image") throw new ValidationError("图片用途无效");
    const { type, content } = await decodeImageDataUrl(dataUrl, "缺少图片内容", "仅支持 PNG、JPEG、WebP 或 GIF 图片", options.imageProcessor);
    const filename = `${kind}-${randomUUID()}.${type.extension}`;
    const objectKey = `uploads/achievements/${filename}`;
    await mediaStore.put(objectKey, content);
    try {
      if (options.imageProcessor) {
        await cachedThumbnail(achievementThumbnailPath(filename), objectKey, kind === "icon" ? "icon" : "cover", content);
      }
    } catch (error) {
      await Promise.all([
        mediaStore.remove(objectKey).catch(() => undefined),
        rm(achievementThumbnailPath(filename), { force: true }).catch(() => undefined),
      ]);
      throw error;
    }
    return { path: objectKey };
  }

  async function saveCoverAsset(dataUrl: unknown) {
    const { type, content } = await decodeImageDataUrl(dataUrl, "缺少背景图片内容", "背景仅支持 PNG、JPEG、WebP 或 GIF 图片", options.imageProcessor);
    const filename = `background-${randomUUID()}.${type.extension}`;
    const objectKey = `uploads/cover/${filename}`;
    await mediaStore.put(objectKey, content);
    return objectKey;
  }

  async function importPhoto(dataUrl: unknown, input: Extract<DayflowDataCommand, { type: "photo.import" }>["input"], expectedVersion: string | undefined) {
    if (!(store instanceof SqliteDataStore)) throw new ValidationError("图片档案需要先启用 SQLite 数据库");
    const { type, content, width, height, capturedAt, latitude, longitude } = await decodeImageDataUrl(dataUrl, "缺少照片内容", "照片仅支持 PNG、JPEG、WebP 或 GIF 图片", options.imageProcessor);
    const sha256 = createHash("sha256").update(content).digest("hex");
    if (store.getState().photos.some((photo) => photo.sha256 === sha256)) throw new ConflictError("这张图片已经在图片档案中");
    const filename = `photo-${randomUUID()}.${type.extension}`;
    const objectKey = `uploads/photos/${filename}`;
    await mediaStore.put(objectKey, content);
    try {
      if (options.imageProcessor) await cachedThumbnail(photoThumbnailPath(filename), objectKey, "photo-grid", content);
      const finalLatitude = input.latitude ?? latitude;
      const finalLongitude = input.longitude ?? longitude;
      return await store.createPhoto({
        ...input,
        capturedAt: input.capturedAt || capturedAt,
        location: input.location || formatGpsLocation(finalLatitude, finalLongitude),
        latitude: finalLatitude,
        longitude: finalLongitude,
        metadataSource: capturedAt || latitude !== null || longitude !== null ? "exif" : "none",
        assetPath: objectKey, sha256, mimeType: type.contentType, byteSize: content.length, width, height,
      }, expectedVersion);
    } catch (error) {
      await mediaStore.remove(objectKey);
      await rm(photoThumbnailPath(filename), { force: true }).catch(() => undefined);
      throw error;
    }
  }

  function formatGpsLocation(latitude: number | null | undefined, longitude: number | null | undefined) {
    return latitude === null || latitude === undefined || longitude === null || longitude === undefined ? "" : `GPS ${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
  }

  async function inspectPhotoBuffer(content: Buffer, extension: string) {
    const normalized = extension.toLowerCase() === "jpeg" ? "jpg" : extension.toLowerCase();
    const declaredType = Object.values(imageTypes).find((value) => value.extension === normalized);
    const type = declaredType && imageSignatureMatches(content, declaredType.extension)
      ? declaredType
      : Object.values(imageTypes).find((value) => imageSignatureMatches(content, value.extension));
    if (!type || content.length > maximumImageBytes || !content.length) throw new ValidationError("图片内容损坏或格式不受支持");
    try {
      const metadata = await options.imageProcessor?.validate(content);
      return { type, width: metadata?.width || 1, height: metadata?.height || 1, capturedAt: metadata?.capturedAt || null, latitude: metadata?.latitude ?? null, longitude: metadata?.longitude ?? null };
    } catch {
      throw new ValidationError("图片内容损坏或格式不受支持");
    }
  }

  async function scanPhotoDirectory(directory: string) {
    if (!(store instanceof SqliteDataStore)) throw new ValidationError("图片档案需要先启用 SQLite 数据库");
    const rootPath = path.resolve(directory);
    if (!path.isAbsolute(directory) || !(await stat(rootPath).catch(() => null))?.isDirectory()) throw new ValidationError("请选择有效的图片目录");
    const files: Array<{ path: string; name: string }> = [];
    async function visit(current: string) {
      for (const entry of await readdir(current, { withFileTypes: true })) {
        if (files.length >= 10_000) throw new ValidationError("单次最多扫描 10000 张图片，请拆分目录后导入");
        if (entry.isSymbolicLink()) continue;
        const target = path.join(current, entry.name);
        if (entry.isDirectory()) await visit(target);
        else if (entry.isFile() && /\.(png|jpe?g|webp|gif)$/i.test(entry.name)) files.push({ path: target, name: entry.name });
      }
    }
    await visit(rootPath);
    return { rootPath, files };
  }

  async function processNextPhotoImport(jobId: string, expectedVersion: string | undefined) {
    if (!(store instanceof SqliteDataStore)) throw new ValidationError("图片档案需要先启用 SQLite 数据库");
    const { job, item } = store.getNextPhotoImportItem(jobId);
    if (!item) return { status: job.status, processed: false };
    let objectKey: string | null = null;
    let photoCreated = false;
    try {
      const fileStats = await stat(item.sourcePath);
      if (!fileStats.isFile() || fileStats.size > maximumImageBytes) throw new ValidationError("文件不存在或超过 64 MB");
      const content = await readFile(item.sourcePath);
      const metadata = await inspectPhotoBuffer(content, path.extname(item.sourceName).slice(1));
      const sha256 = createHash("sha256").update(content).digest("hex");
      if (store.getState().photos.some((photo) => photo.sha256 === sha256)) {
        return await store.completePhotoImportItem(item.id, "skipped", "图片内容已存在", expectedVersion);
      }
      objectKey = `uploads/photos/photo-${randomUUID()}.${metadata.type.extension}`;
      await mediaStore.put(objectKey, content);
      if (options.imageProcessor) await cachedThumbnail(photoThumbnailPath(path.basename(objectKey)), objectKey, "photo-grid", content);
      await store.createPhoto({
        name: path.parse(item.sourceName).name.slice(0, 120) || "未命名图片",
        category: job.category,
        assetPath: objectKey,
        sha256,
        mimeType: metadata.type.contentType,
        byteSize: content.length,
        width: metadata.width,
        height: metadata.height,
        capturedAt: metadata.capturedAt,
        location: formatGpsLocation(metadata.latitude, metadata.longitude),
        latitude: metadata.latitude,
        longitude: metadata.longitude,
        metadataSource: metadata.capturedAt || metadata.latitude !== null || metadata.longitude !== null ? "exif" : "none",
      }, expectedVersion);
      photoCreated = true;
      return await store.completePhotoImportItem(item.id, "imported", null, store.getState().version);
    } catch (error) {
      if (objectKey && !photoCreated) {
        await Promise.all([
          mediaStore.remove(objectKey).catch(() => undefined),
          rm(photoThumbnailPath(path.basename(objectKey)), { force: true }).catch(() => undefined),
        ]);
      }
      const message = error instanceof Error ? error.message : "导入失败";
      return await store.completePhotoImportItem(item.id, "failed", message, store.getState().version);
    }
  }

  async function removePhotoAssets(photo: { assetPath: string }) {
    await Promise.all([
      mediaStore.remove(photo.assetPath),
      rm(photoThumbnailPath(path.basename(photo.assetPath)), { force: true }),
      rm(path.join(photoThumbnailDir, `${path.parse(photo.assetPath).name}-crop-v1.jpg`), { force: true }),
    ]);
  }

  async function restoreSqliteBackup(snapshot: string, expectedVersion: string | undefined) {
    if (!backupRoot || !(store instanceof SqliteDataStore)) throw new ValidationError("当前运行模式不支持 SQLite 快照恢复");
    const manifest = JSON.parse(await readFile(path.join(snapshot, "manifest.json"), "utf8")) as { storage?: unknown };
    if (manifest.storage !== "sqlite") throw new ValidationError("该快照不是 SQLite 完整备份");
    await validateSqliteSnapshot(snapshot);

    const safetyBackup = await createSqliteFullBackup(dataDir, backupRoot, store, expectedVersion);
    const databasePath = runtimeStorage.databasePath;
    const uploadsPath = path.join(dataDir, "uploads");
    const token = `${process.pid}-${Date.now()}`;
    const stagedDatabase = path.join(path.dirname(databasePath), `.restoring-${token}-${sqliteDatabaseFilename}`);
    const stagedUploads = path.join(dataDir, `.restoring-${token}-uploads`);
    const rollbackDatabase = path.join(path.dirname(databasePath), `.rollback-${token}-${sqliteDatabaseFilename}`);
    const rollbackUploads = path.join(dataDir, `.rollback-${token}-uploads`);
    const snapshotUploads = path.join(snapshot, "uploads");
    const hasSnapshotUploads = (await stat(snapshotUploads).catch(() => null))?.isDirectory() ?? false;
    const hadUploads = (await stat(uploadsPath).catch(() => null))?.isDirectory() ?? false;

    await cp(path.join(snapshot, sqliteDatabaseFilename), stagedDatabase, { errorOnExist: true, force: false });
    if (hasSnapshotUploads) await cp(snapshotUploads, stagedUploads, { recursive: true, errorOnExist: true, force: false });
    unsubscribeFromStore();
    store.dispose();
    let databaseMoved = false;
    let uploadsMoved = false;
    try {
      await rm(`${databasePath}-wal`, { force: true });
      await rm(`${databasePath}-shm`, { force: true });
      await rename(databasePath, rollbackDatabase);
      databaseMoved = true;
      if (hadUploads) {
        await rename(uploadsPath, rollbackUploads);
        uploadsMoved = true;
      }
      await rename(stagedDatabase, databasePath);
      if (hasSnapshotUploads) await rename(stagedUploads, uploadsPath);
      const restoredStore = await createSqliteStore({ databasePath });
      replaceStore(restoredStore, true);
      await rm(rollbackDatabase, { force: true });
      await rm(rollbackUploads, { recursive: true, force: true });
      return { safetyBackup, version: store.getState().version };
    } catch (error) {
      await rm(databasePath, { force: true });
      await rm(`${databasePath}-wal`, { force: true });
      await rm(`${databasePath}-shm`, { force: true });
      await rm(uploadsPath, { recursive: true, force: true });
      if (databaseMoved) await rename(rollbackDatabase, databasePath);
      if (uploadsMoved) await rename(rollbackUploads, uploadsPath);
      store = await createSqliteStore({ databasePath });
      unsubscribeFromStore = store.subscribe((state) => {
        for (const listener of listeners) listener(state);
      });
      throw error;
    } finally {
      await rm(stagedDatabase, { force: true });
      await rm(stagedUploads, { recursive: true, force: true });
      await rm(rollbackDatabase, { force: true });
      await rm(rollbackUploads, { recursive: true, force: true });
    }
  }

  async function execute(input: unknown) {
    validateCommand(input);
    const command = input;
    const version = commandVersion(command);
    let result: unknown;
    switch (command.type) {
      case "validate": result = await store.validate(); break;
      case "maintenance.createBackup": {
        if (!backupRoot) throw new ValidationError("当前运行模式未配置完整备份目录");
        result = storageMode === "sqlite"
          ? await createSqliteFullBackup(dataDir, backupRoot, store as SqliteDataStore, version)
          : await (store as Awaited<ReturnType<typeof createStore>>).withValidatedData(version, () => createFullBackup(dataDir, backupRoot, store.getState().version));
        break;
      }
      case "maintenance.listBackups": {
        if (!backupRoot) throw new ValidationError("当前运行模式未配置完整备份目录");
        result = await listFullBackups(backupRoot, storageMode);
        break;
      }
      case "maintenance.restoreBackup": {
        if (!backupRoot) throw new ValidationError("当前运行模式未配置完整备份目录");
        const snapshot = await backupDirectory(backupRoot, command.name);
        result = storageMode === "sqlite"
          ? await restoreSqliteBackup(snapshot, version)
          : await (store as Awaited<ReturnType<typeof createStore>>).restoreDataDirectory(snapshot, version, () => createFullBackup(dataDir, backupRoot, store.getState().version));
        break;
      }
      case "task.create": result = await store.createTask(command.input, version); break;
      case "task.update": result = await store.updateTask(command.id, command.input, version); break;
      case "task.delete": result = await store.deleteTask(command.id, version); break;
      case "task.action": result = await store.taskAction(command.id, command.action, command.occurrenceDate, version, command.completionNote); break;
      case "task.batch": result = await store.batch(command.ids, command.action, command.value, command.occurrenceDate, version); break;
      case "project.create": result = await store.createProject(command.input, version); break;
      case "project.update": result = await store.updateProject(command.id, command.input, version); break;
      case "project.delete": result = await store.deleteProject(command.id, version); break;
      case "achievement.create": result = await store.createAchievement(command.input, version); break;
      case "achievement.update": result = await store.updateAchievement(command.id, command.input, version); break;
      case "achievement.delete": result = await store.deleteAchievement(command.id, version); break;
      case "achievement.status": result = await store.setAchievementStatus(command.id, command.status, version); break;
      case "achievement.saveAsset": result = await saveAchievementAsset(command.dataUrl, command.kind); break;
      case "photo.inspect": {
        const inspected = await decodeImageDataUrl(command.dataUrl, "缺少照片内容", "照片仅支持 PNG、JPEG、WebP 或 GIF 图片", options.imageProcessor);
        result = { width: inspected.width, height: inspected.height, capturedAt: inspected.capturedAt, latitude: inspected.latitude, longitude: inspected.longitude, location: formatGpsLocation(inspected.latitude, inspected.longitude) };
        break;
      }
      case "photo.import": result = await importPhoto(command.dataUrl, command.input, version); break;
      case "photo.update": {
        if (!(store instanceof SqliteDataStore)) throw new ValidationError("图片档案需要先启用 SQLite 数据库");
        result = await store.updatePhoto(command.id, command.input, version);
        break;
      }
      case "photo.addReflection": {
        if (!(store instanceof SqliteDataStore)) throw new ValidationError("图片档案需要先启用 SQLite 数据库");
        result = await store.addPhotoReflection(command.photoId, command.content, command.reflectedAt, version);
        break;
      }
      case "photo.updateReflection": {
        if (!(store instanceof SqliteDataStore)) throw new ValidationError("图片档案需要先启用 SQLite 数据库");
        result = await store.updatePhotoReflection(command.reflectionId, command.content, version);
        break;
      }
      case "photo.updateCaptureThought": {
        if (!(store instanceof SqliteDataStore)) throw new ValidationError("图片档案需要先启用 SQLite 数据库");
        result = await store.updateCaptureThought(command.photoId, command.content, version);
        break;
      }
      case "photo.delete": {
        if (!(store instanceof SqliteDataStore)) throw new ValidationError("图片档案需要先启用 SQLite 数据库");
        const photo = await store.deletePhoto(command.id, version);
        await removePhotoAssets(photo);
        result = photo;
        break;
      }
      case "photo.batchDelete": {
        if (!(store instanceof SqliteDataStore)) throw new ValidationError("图片档案需要先启用 SQLite 数据库");
        const photos = await store.deletePhotos(command.ids, version);
        await Promise.all(photos.map((photo) => removePhotoAssets(photo)));
        result = { deleted: photos.length, ids: photos.map((photo) => photo.id) };
        break;
      }
      case "photo.batchScan": {
        if (!(store instanceof SqliteDataStore)) throw new ValidationError("图片档案需要先启用 SQLite 数据库");
        const scanned = await scanPhotoDirectory(command.directory);
        result = await store.createPhotoImportJob(scanned.rootPath, command.category, scanned.files, version);
        break;
      }
      case "photo.batchProcessNext": result = await processNextPhotoImport(command.jobId, version); break;
      case "photo.batchPause": {
        if (!(store instanceof SqliteDataStore)) throw new ValidationError("图片档案需要先启用 SQLite 数据库");
        result = await store.setPhotoImportJobStatus(command.jobId, "paused", version);
        break;
      }
      case "photo.batchResume": {
        if (!(store instanceof SqliteDataStore)) throw new ValidationError("图片档案需要先启用 SQLite 数据库");
        result = await store.setPhotoImportJobStatus(command.jobId, "active", version);
        break;
      }
      case "photo.batchCancel": {
        if (!(store instanceof SqliteDataStore)) throw new ValidationError("图片档案需要先启用 SQLite 数据库");
        result = await store.cancelPhotoImportJob(command.jobId, version);
        break;
      }
      case "photo.batchDismiss": {
        if (!(store instanceof SqliteDataStore)) throw new ValidationError("图片档案需要先启用 SQLite 数据库");
        result = await store.dismissPhotoImportJob(command.jobId, version);
        break;
      }
      case "settings.themeColor": result = await store.setThemeColor(command.color, version); break;
      case "settings.closeBehavior": result = await store.setCloseBehavior(command.behavior, version); break;
      case "settings.showLaunchCover": result = await store.setShowLaunchCover(command.enabled, version); break;
      case "settings.passwordPromptMode": result = await store.setPasswordPromptMode(command.mode, version); break;
      case "settings.coverBackground": {
        const current = store.getState().settings;
        const coverBackgroundPath = typeof command.dataUrl === "string" ? await saveCoverAsset(command.dataUrl) : command.dataUrl === null ? null : current.coverBackgroundPath;
        result = await store.setCoverBackground(coverBackgroundPath, command.mode, version);
        break;
      }
      default: throw new ValidationError("不支持的 IPC 操作");
    }
    return { result, state: store.getState() };
  }

  async function readAsset(kind: "achievement" | "photo" | "cover", filename: string, thumbnail = false) {
    if (kind === "photo") {
      if (!/^photo-[a-f0-9-]+\.(png|jpg|webp|gif)$/.test(filename)) throw new NotFoundError("未找到照片");
      if (!thumbnail || !options.imageProcessor) return { content: await mediaStore.read(`uploads/photos/${filename}`), contentType: contentTypeForImage(filename), cacheControl: "private, max-age=3600" };
      const content = await cachedThumbnail(photoThumbnailPath(filename), `uploads/photos/${filename}`, "photo-grid");
      return { content, contentType: "image/jpeg", cacheControl: "private, max-age=31536000, immutable" };
    }
    if (kind === "achievement") {
      if (!/^(icon|image)-[a-f0-9-]+\.(png|jpg|webp|gif)$/.test(filename)) throw new NotFoundError("未找到图片");
      if (thumbnail) {
        if (!options.imageProcessor) return { content: await mediaStore.read(`uploads/achievements/${filename}`), contentType: contentTypeForImage(filename), cacheControl: "private, max-age=3600" };
        const thumbnailKind = filename.startsWith("icon-") ? "icon" : "cover";
        const content = await cachedThumbnail(achievementThumbnailPath(filename), `uploads/achievements/${filename}`, thumbnailKind);
        return { content, contentType: "image/jpeg", cacheControl: "private, max-age=31536000, immutable" };
      }
      return { content: await mediaStore.read(`uploads/achievements/${filename}`), contentType: contentTypeForImage(filename), cacheControl: "private, max-age=3600" };
    }
    if (!/^background-[a-f0-9-]+\.(png|jpg|webp|gif)$/.test(filename)) throw new NotFoundError("未找到背景图片");
    return { content: await mediaStore.read(`uploads/cover/${filename}`), contentType: contentTypeForImage(filename), cacheControl: "private, max-age=3600" };
  }

  return {
    storageMode,
    storageSource: runtimeStorage.source,
    databasePath: runtimeStorage.databasePath,
    getState: () => store.getState(),
    readState: async () => store.getState(),
    getVersion: () => store.getState().version,
    schemaVersion: () => (store instanceof SqliteDataStore ? store.schemaVersion : null),
    checkReady: () => {
      try {
        store.getState();
        return true;
      } catch {
        return false;
      }
    },
    execute,
    readAsset,
    subscribe: (listener: (state: ReturnType<RuntimeStore["getState"]>) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose: () => {
      unsubscribeFromStore();
      listeners.clear();
      store.dispose();
    },
  };
}
