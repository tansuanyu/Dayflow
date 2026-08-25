import { randomUUID } from "node:crypto";
import { access, cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DayflowDataCommand } from "../shared/ipc";
import { ConflictError, createStore, NotFoundError, validateDataDirectory, ValidationError } from "../server/store";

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

type ImageProcessor = {
  validate: (content: Buffer) => Promise<void> | void;
  thumbnail: (content: Buffer, kind: "icon" | "cover") => Promise<Buffer> | Buffer;
};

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
    let manifest: { createdAt?: unknown; version?: unknown } = {};
    try { manifest = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8")); } catch { /* Older or damaged snapshots are validated separately. */ }
    const createdAt = typeof manifest.createdAt === "string" && !Number.isNaN(Date.parse(manifest.createdAt)) ? manifest.createdAt : stats.mtime.toISOString();
    const version = typeof manifest.version === "string" ? manifest.version : null;
    return { name: entry.name, directory, createdAt, version, orderTime: stats.birthtimeMs || stats.mtimeMs };
  }));
}

async function pruneFullBackups(backupRoot: string) {
  const entries = (await backupEntries(backupRoot)).sort((left, right) => right.orderTime - left.orderTime || right.name.localeCompare(left.name));
  await Promise.all(entries.slice(fullBackupLimit).map((entry) => rm(entry.directory, { recursive: true, force: true })));
}

async function listFullBackups(backupRoot: string) {
  const entries = (await backupEntries(backupRoot)).sort((left, right) => right.orderTime - left.orderTime || right.name.localeCompare(left.name));
  return Promise.all(entries.map(async (entry) => {
    const summary = { name: entry.name, createdAt: entry.createdAt, version: entry.version };
    try {
      const validated = await validateDataDirectory(entry.directory);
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
    await cp(dataDir, temporary, {
      recursive: true,
      errorOnExist: true,
      force: false,
      filter: (sourcePath) => {
        const relative = path.relative(dataDir, sourcePath);
        const firstSegment = relative.split(path.sep)[0];
        return firstSegment !== "backups" && firstSegment !== "cache";
      },
    });
    const createdAt = new Date().toISOString();
    await writeFile(path.join(temporary, "manifest.json"), `${JSON.stringify({ format: 1, createdAt, version, files: requiredDataFiles }, null, 2)}\n`, "utf8");
    await rename(temporary, directory);
    await pruneFullBackups(backupRoot);
    return { name, directory, createdAt };
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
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
    await imageProcessor?.validate(content);
  } catch {
    throw new ValidationError("图片内容损坏或实际格式与声明不一致");
  }
  return { type, content };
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

export async function createDesktopDataService(options: { dataDir: string; backupRoot?: string; imageProcessor?: ImageProcessor; watchFiles?: boolean }) {
  const dataDir = path.resolve(options.dataDir);
  const backupRoot = options.backupRoot ? path.resolve(options.backupRoot) : null;
  const achievementUploadsDir = path.join(dataDir, "uploads", "achievements");
  const achievementThumbnailDir = path.join(dataDir, "cache", "achievement-thumbnails");
  const coverUploadsDir = path.join(dataDir, "uploads", "cover");
  const store = await createStore({ dataDir, watchFiles: options.watchFiles ?? true });

  async function saveAchievementAsset(dataUrl: unknown, kind: unknown) {
    if (kind !== "icon" && kind !== "image") throw new ValidationError("图片用途无效");
    const { type, content } = await decodeImageDataUrl(dataUrl, "缺少图片内容", "仅支持 PNG、JPEG、WebP 或 GIF 图片", options.imageProcessor);
    await mkdir(achievementUploadsDir, { recursive: true });
    const filename = `${kind}-${randomUUID()}.${type.extension}`;
    await writeFile(path.join(achievementUploadsDir, filename), content);
    return { path: `uploads/achievements/${filename}` };
  }

  async function saveCoverAsset(dataUrl: unknown) {
    const { type, content } = await decodeImageDataUrl(dataUrl, "缺少背景图片内容", "背景仅支持 PNG、JPEG、WebP 或 GIF 图片", options.imageProcessor);
    await mkdir(coverUploadsDir, { recursive: true });
    const filename = `background-${randomUUID()}.${type.extension}`;
    await writeFile(path.join(coverUploadsDir, filename), content);
    return `uploads/cover/${filename}`;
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
        result = await store.withValidatedData(version, () => createFullBackup(dataDir, backupRoot, store.getState().version));
        break;
      }
      case "maintenance.listBackups": {
        if (!backupRoot) throw new ValidationError("当前运行模式未配置完整备份目录");
        result = await listFullBackups(backupRoot);
        break;
      }
      case "maintenance.restoreBackup": {
        if (!backupRoot) throw new ValidationError("当前运行模式未配置完整备份目录");
        const snapshot = await backupDirectory(backupRoot, command.name);
        result = await store.restoreDataDirectory(snapshot, version, () => createFullBackup(dataDir, backupRoot, store.getState().version));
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
      case "settings.themeColor": result = await store.setThemeColor(command.color, version); break;
      case "settings.closeBehavior": result = await store.setCloseBehavior(command.behavior, version); break;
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

  async function readAsset(kind: "achievement" | "cover", filename: string, thumbnail = false) {
    if (kind === "achievement") {
      if (!/^(icon|image)-[a-f0-9-]+\.(png|jpg|webp|gif)$/.test(filename)) throw new NotFoundError("未找到图片");
      if (thumbnail) {
        if (!options.imageProcessor) return { content: await readFile(path.join(achievementUploadsDir, filename)), contentType: contentTypeForImage(filename), cacheControl: "private, max-age=3600" };
        const thumbnailKind = filename.startsWith("icon-") ? "icon" : "cover";
        const thumbnailPath = path.join(achievementThumbnailDir, `${path.parse(filename).name}-crop-v3.jpg`);
        try {
          return { content: await readFile(thumbnailPath), contentType: "image/jpeg", cacheControl: "private, max-age=86400" };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          const original = await readFile(path.join(achievementUploadsDir, filename));
          const content = await options.imageProcessor.thumbnail(original, thumbnailKind);
          await mkdir(achievementThumbnailDir, { recursive: true });
          await writeFile(thumbnailPath, content);
          return { content, contentType: "image/jpeg", cacheControl: "private, max-age=86400" };
        }
      }
      return { content: await readFile(path.join(achievementUploadsDir, filename)), contentType: contentTypeForImage(filename), cacheControl: "private, max-age=3600" };
    }
    if (!/^background-[a-f0-9-]+\.(png|jpg|webp|gif)$/.test(filename)) throw new NotFoundError("未找到背景图片");
    return { content: await readFile(path.join(coverUploadsDir, filename)), contentType: contentTypeForImage(filename), cacheControl: "private, max-age=3600" };
  }

  return {
    getState: () => store.getState(),
    execute,
    readAsset,
    subscribe: (listener: Parameters<typeof store.subscribe>[0]) => store.subscribe(listener),
    dispose: () => store.dispose(),
  };
}
