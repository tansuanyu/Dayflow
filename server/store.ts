import { createHash, randomUUID } from "node:crypto";
import { copyFile, cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { existsSync, watch, type FSWatcher } from "node:fs";
import path from "node:path";
import { parse, stringify } from "yaml";
import {
  Achievement,
  AppState,
  HistoryEvent,
  Project,
  Settings,
  Task,
  achievementSchema,
  achievementsDocumentSchema,
  historyDocumentSchema,
  projectSchema,
  projectsDocumentSchema,
  settingsDocumentSchema,
  taskSchema,
  tasksDocumentSchema,
  isIsoDate,
  occurrenceOutcome,
  occursOn,
  todayInTimezone,
} from "../shared/model";

export function resolveDefaultDataDir(): string {
  if (process.env.DAYFLOW_DATA_DIR) return path.resolve(process.env.DAYFLOW_DATA_DIR);
  const appDataDirectory = process.env.APPDATA ? path.join(process.env.APPDATA, "Dayflow", "data") : null;
  if (appDataDirectory && existsSync(path.join(appDataDirectory, "settings.yaml"))) return appDataDirectory;
  return path.resolve("data");
}

const defaultDataDir = resolveDefaultDataDir();

export type DayflowDocuments = {
  tasks: { schemaVersion: 1; tasks: Task[] };
  projects: { schemaVersion: 1; projects: Project[] };
  settings: Settings;
  history: { schemaVersion: 1; events: HistoryEvent[] };
  achievements: { schemaVersion: 1; achievements: Achievement[] };
};
type Documents = DayflowDocuments;
const documentFilenames: Record<keyof Documents, string> = {
  tasks: "tasks.yaml",
  projects: "projects.yaml",
  settings: "settings.yaml",
  history: "history.yaml",
  achievements: "achievements.yaml",
};

export class ConflictError extends Error {}
export class NotFoundError extends Error {}
export class ValidationError extends Error {}

function formatIssue(error: unknown): string[] {
  if (error && typeof error === "object" && "issues" in error && Array.isArray(error.issues)) {
    return error.issues.map((issue: { path?: PropertyKey[]; message?: string }) => `${issue.path?.join(".") || "数据"}: ${issue.message || "格式错误"}`);
  }
  return [error instanceof Error ? error.message : String(error)];
}

export function parseDayflowDocuments(raw: Record<keyof Documents, string>): Documents {
  const docs: Documents = {
    tasks: tasksDocumentSchema.parse(parse(raw.tasks)),
    projects: projectsDocumentSchema.parse(parse(raw.projects)),
    settings: settingsDocumentSchema.parse(parse(raw.settings)),
    history: historyDocumentSchema.parse(parse(raw.history)),
    achievements: achievementsDocumentSchema.parse(parse(raw.achievements)),
  };
  const projectIds = new Set<string>();
  for (const project of docs.projects.projects) {
    if (projectIds.has(project.id)) throw new ValidationError(`项目 ID 重复：${project.id}`);
    projectIds.add(project.id);
  }
  const taskIds = new Set<string>();
  for (const task of docs.tasks.tasks) {
    if (taskIds.has(task.id)) throw new ValidationError(`任务 ID 重复：${task.id}`);
    taskIds.add(task.id);
    if (task.projectId && !projectIds.has(task.projectId)) throw new ValidationError(`任务 ${task.id} 引用了不存在的项目 ${task.projectId}`);
    if (task.recurrence && task.status === "completed") throw new ValidationError(`周期任务 ${task.id} 不能整体标记为完成`);
    if (task.recurrence?.endDate && task.recurrence.endDate < task.recurrence.startDate) throw new ValidationError(`任务 ${task.id} 的周期结束日期早于开始日期`);
  }
  const achievementIds = new Set<string>();
  for (const achievement of docs.achievements.achievements) {
    if (achievementIds.has(achievement.id)) throw new ValidationError(`成就 ID 重复：${achievement.id}`);
    achievementIds.add(achievement.id);
    if (achievement.status === "achieved" && !achievement.achievedAt) throw new ValidationError(`成就 ${achievement.id} 已达成但缺少 achievedAt`);
    if (achievement.status === "locked" && achievement.achievedAt) throw new ValidationError(`成就 ${achievement.id} 未达成但存在 achievedAt`);
    if (achievement.icon.type === "upload" && !/^uploads\/achievements\/[a-zA-Z0-9._-]+$/.test(achievement.icon.value)) throw new ValidationError(`成就 ${achievement.id} 的上传图标路径无效`);
    if (achievement.imagePath && !/^uploads\/(achievements|photos)\/[a-zA-Z0-9._-]+$/.test(achievement.imagePath)) throw new ValidationError(`成就 ${achievement.id} 的图片路径无效`);
  }
  if (docs.settings.coverBackgroundPath && !/^uploads\/cover\/[a-zA-Z0-9._-]+$/.test(docs.settings.coverBackgroundPath)) {
    throw new ValidationError("启动封面背景路径无效");
  }
  const eventIds = new Set<string>();
  for (const historyEvent of docs.history.events) {
    if (eventIds.has(historyEvent.id)) throw new ValidationError(`历史事件 ID 重复：${historyEvent.id}`);
    eventIds.add(historyEvent.id);
  }
  return docs;
}

async function readRawDirectory(directory: string): Promise<Record<keyof Documents, string>> {
  const entries = await Promise.all(Object.values(documentFilenames).map((filename) => readFile(path.join(directory, filename), "utf8")));
  return Object.fromEntries(Object.keys(documentFilenames).map((name, index) => [name, entries[index]])) as Record<keyof Documents, string>;
}

async function assertDirectoryHasNoLinks(root: string, directory = root): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new ValidationError(`恢复快照包含不允许的链接：${path.relative(root, target)}`);
    if (entry.isDirectory()) await assertDirectoryHasNoLinks(root, target);
  }
}

export async function validateDataDirectory(directory: string) {
  const raw = await readRawDirectory(path.resolve(directory));
  parseDayflowDocuments(raw);
  return { valid: true as const, version: versionFor(raw) };
}

export async function readValidatedDataDirectory(directory: string) {
  const raw = await readRawDirectory(path.resolve(directory));
  return { documents: parseDayflowDocuments(raw), version: versionFor(raw) };
}

function versionFor(raw: Record<keyof Documents, string>): string {
  return createHash("sha256").update(Object.values(raw).join("\n---\n")).digest("hex").slice(0, 16);
}

function event(taskId: string, action: HistoryEvent["action"], occurrenceDate: string | null = null, details?: Record<string, unknown>): HistoryEvent {
  return { id: `evt_${randomUUID()}`, taskId, action, occurrenceDate, at: new Date().toISOString(), ...(details ? { details } : {}) };
}

function completionDetails(completionNote?: string, overcompleted = false): Record<string, unknown> | undefined {
  const note = completionNote?.trim();
  if (note && note.length > 1000) throw new ValidationError("完成说明不能超过 1000 个字符");
  if (!note && !overcompleted) return undefined;
  return { ...(note ? { completionNote: note } : {}), ...(overcompleted ? { completionKind: "overcompleted" } : {}) };
}

export class DataStore {
  private readonly dataDir: string;
  private readonly backupsDir: string;
  private readonly files: Record<keyof Documents, string>;
  private docs!: Documents;
  private version = "loading";
  private validationErrors: string[] = [];
  private listeners = new Set<(state: AppState) => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private reloadTimer?: NodeJS.Timeout;
  private watcher?: FSWatcher;
  private watchFiles = true;
  private writing = false;

  constructor(dataDir = defaultDataDir) {
    this.dataDir = path.resolve(dataDir);
    this.backupsDir = path.join(this.dataDir, "backups");
    this.files = {
      tasks: path.join(this.dataDir, "tasks.yaml"),
      projects: path.join(this.dataDir, "projects.yaml"),
      settings: path.join(this.dataDir, "settings.yaml"),
      history: path.join(this.dataDir, "history.yaml"),
      achievements: path.join(this.dataDir, "achievements.yaml"),
    };
  }

  async init({ watchFiles = true } = {}) {
    this.watchFiles = watchFiles;
    await mkdir(this.backupsDir, { recursive: true });
    await this.load(true);
    this.startWatcher();
    return this;
  }

  private startWatcher() {
    if (!this.watchFiles || this.watcher) return;
    this.watcher = watch(this.dataDir, { persistent: false }, (_event, filename) => {
      if (!filename || !filename.endsWith(".yaml")) return;
      this.scheduleReload();
    });
  }

  private stopWatcher() {
    clearTimeout(this.reloadTimer);
    this.watcher?.close();
    this.watcher = undefined;
  }

  private scheduleReload() {
    clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => {
      if (this.writing) {
        this.scheduleReload();
        return;
      }
      void this.load(false);
    }, 180);
  }

  private async readRaw(): Promise<Record<keyof Documents, string>> {
    return readRawDirectory(this.dataDir);
  }

  private async load(initial: boolean) {
    try {
      const raw = await this.readRaw();
      const docs = parseDayflowDocuments(raw);
      const nextVersion = versionFor(raw);
      const changed = this.version !== nextVersion || this.validationErrors.length > 0;
      this.docs = docs;
      this.version = nextVersion;
      this.validationErrors = [];
      if (!initial && changed) this.notify();
    } catch (error) {
      const errors = formatIssue(error);
      if (initial || !this.docs) throw new ValidationError(errors.join("；"));
      this.validationErrors = errors;
      this.notify();
    }
  }

  getState(): AppState {
    return {
      tasks: structuredClone(this.docs.tasks.tasks),
      projects: structuredClone(this.docs.projects.projects),
      settings: structuredClone(this.docs.settings),
      history: structuredClone(this.docs.history.events),
      achievements: structuredClone(this.docs.achievements.achievements),
      photos: [],
      photoReflections: [],
      photoImportJobs: [],
      version: this.version,
      validationErrors: [...this.validationErrors],
    };
  }

  subscribe(listener: (state: AppState) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    const state = this.getState();
    for (const listener of this.listeners) listener(state);
  }

  private assertVersion(expected?: string) {
    if (expected && expected !== this.version) throw new ConflictError("数据已被其他页面或 Agent 更新，请刷新后重试");
  }

  private async backup(file: string, limit: number) {
    try {
      await stat(file);
      const name = `${path.basename(file, ".yaml")}-${new Date().toISOString().replace(/[:.]/g, "-")}.yaml`;
      await copyFile(file, path.join(this.backupsDir, name));
      const entries = (await readdir(this.backupsDir)).filter((entry) => entry.startsWith(`${path.basename(file, ".yaml")}-`)).sort().reverse();
      await Promise.all(entries.slice(limit).map((entry) => rm(path.join(this.backupsDir, entry))));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  private async writeDocument<K extends keyof Documents>(name: K, document: Documents[K]) {
    const target = this.files[name];
    const temporary = `${target}.${randomUUID()}.tmp`;
    await this.backup(target, this.docs.settings.backupLimit);
    await writeFile(temporary, stringify(document, { indent: 2, lineWidth: 0 }), "utf8");
    await rename(temporary, target);
  }

  private mutate<T>(expectedVersion: string | undefined, operation: (draft: Documents) => T, changed: (keyof Documents)[]): Promise<T> {
    const run = async () => {
      await this.load(false);
      if (this.validationErrors.length) throw new ValidationError(`数据文件校验失败：${this.validationErrors.join("；")}`);
      this.assertVersion(expectedVersion);
      const draft = structuredClone(this.docs);
      const result = operation(draft);
      parseDayflowDocuments({
        tasks: stringify(draft.tasks),
        projects: stringify(draft.projects),
        settings: stringify(draft.settings),
        history: stringify(draft.history),
        achievements: stringify(draft.achievements),
      });
      this.writing = true;
      try {
        for (const name of changed) await this.writeDocument(name, draft[name] as never);
        await this.load(false);
      } finally {
        this.writing = false;
      }
      return result;
    };
    const queued = this.queue.then(run, run);
    this.queue = queued.catch(() => undefined);
    return queued;
  }

  withValidatedData<T>(expectedVersion: string | undefined, operation: () => Promise<T>): Promise<T> {
    const run = async () => {
      await this.load(false);
      if (this.validationErrors.length) throw new ValidationError(`数据文件校验失败：${this.validationErrors.join("；")}`);
      this.assertVersion(expectedVersion);
      this.writing = true;
      try {
        return await operation();
      } finally {
        this.writing = false;
      }
    };
    const queued = this.queue.then(run, run);
    this.queue = queued.catch(() => undefined);
    return queued;
  }

  restoreDataDirectory<T>(snapshotDirectory: string, expectedVersion: string | undefined, beforeRestore: () => Promise<T>): Promise<{ safetyBackup: T; version: string }> {
    const run = async () => {
      await this.load(false);
      if (this.validationErrors.length) throw new ValidationError(`数据文件校验失败：${this.validationErrors.join("；")}`);
      this.assertVersion(expectedVersion);
      const snapshot = path.resolve(snapshotDirectory);
      const relative = path.relative(this.dataDir, snapshot);
      if (!relative || (!relative.startsWith("..") && !path.isAbsolute(relative))) throw new ValidationError("恢复快照不能位于运行时数据目录内部");

      const staging = `${this.dataDir}.restoring-${process.pid}-${Date.now()}`;
      const rollback = `${this.dataDir}.rollback-${process.pid}-${Date.now()}`;
      await rm(staging, { recursive: true, force: true });
      await rm(rollback, { recursive: true, force: true });
      let restored: Awaited<ReturnType<typeof validateDataDirectory>>;
      let safetyBackup: T;
      try {
        await cp(snapshot, staging, {
          recursive: true,
          errorOnExist: true,
          force: false,
          filter: (sourcePath) => {
            const sourceRelative = path.relative(snapshot, sourcePath);
            const firstSegment = sourceRelative.split(path.sep)[0];
            return sourceRelative === "" || Object.values(documentFilenames).includes(firstSegment) || firstSegment === "uploads";
          },
        });
        await assertDirectoryHasNoLinks(staging);
        restored = await validateDataDirectory(staging);
        safetyBackup = await beforeRestore();
      } catch (error) {
        await rm(staging, { recursive: true, force: true });
        throw error;
      }

      this.writing = true;
      this.stopWatcher();
      let currentMoved = false;
      let stagingMoved = false;
      try {
        await rename(this.dataDir, rollback);
        currentMoved = true;
        await rename(staging, this.dataDir);
        stagingMoved = true;
        await mkdir(this.backupsDir, { recursive: true });
        await this.load(true);
        this.startWatcher();
        await rm(rollback, { recursive: true, force: true }).catch(() => undefined);
        this.notify();
        return { safetyBackup, version: restored.version };
      } catch (error) {
        this.stopWatcher();
        if (stagingMoved) await rm(this.dataDir, { recursive: true, force: true });
        if (currentMoved) await rename(rollback, this.dataDir);
        await rm(staging, { recursive: true, force: true });
        await mkdir(this.backupsDir, { recursive: true });
        await this.load(true);
        this.startWatcher();
        throw error;
      } finally {
        this.writing = false;
      }
    };
    const queued = this.queue.then(run, run);
    this.queue = queued.catch(() => undefined);
    return queued;
  }

  createTask(input: Partial<Task> & Pick<Task, "title">, expectedVersion?: string) {
    return this.mutate(expectedVersion, (draft) => {
      const now = new Date().toISOString();
      const task = taskSchema.parse({
        id: input.id || `task_${randomUUID()}`,
        description: "",
        projectId: null,
        tags: [],
        priority: "medium",
        status: "active",
        scheduledDate: null,
        dueDate: null,
        recurrence: null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        ...input,
      });
      draft.tasks.tasks.unshift(task);
      draft.history.events.push(event(task.id, "created"));
      return task;
    }, ["tasks", "history"]);
  }

  updateTask(id: string, input: Partial<Task>, expectedVersion?: string) {
    return this.mutate(expectedVersion, (draft) => {
      const index = draft.tasks.tasks.findIndex((task) => task.id === id);
      if (index < 0) throw new NotFoundError("未找到任务");
      const current = draft.tasks.tasks[index];
      const next = taskSchema.parse({ ...current, ...input, id: current.id, createdAt: current.createdAt, updatedAt: new Date().toISOString() });
      draft.tasks.tasks[index] = next;
      draft.history.events.push(event(id, next.status === "archived" && current.status !== "archived" ? "archived" : "updated"));
      return next;
    }, ["tasks", "history"]);
  }

  deleteTask(id: string, expectedVersion?: string) {
    return this.mutate(expectedVersion, (draft) => {
      const index = draft.tasks.tasks.findIndex((task) => task.id === id);
      if (index < 0) throw new NotFoundError("未找到任务");
      const [removed] = draft.tasks.tasks.splice(index, 1);
      draft.history.events.push(event(id, "deleted", null, { title: removed.title }));
      return removed;
    }, ["tasks", "history"]);
  }

  taskAction(id: string, action: "complete" | "overcomplete" | "skip" | "reopen", occurrenceDate?: string, expectedVersion?: string, completionNote?: string) {
    return this.mutate(expectedVersion, (draft) => {
      const task = draft.tasks.tasks.find((item) => item.id === id);
      if (!task) throw new NotFoundError("未找到任务");
      const now = new Date().toISOString();
      if (task.recurrence) {
        const date = occurrenceDate || todayInTimezone(draft.settings.timezone);
        if (!isIsoDate(date)) throw new ValidationError("周期实例日期必须是有效的 YYYY-MM-DD 日期");
        if (!occursOn(task, date)) throw new ValidationError("所选日期不是该任务的有效周期实例");
        const currentOutcome = occurrenceOutcome(draft.history.events, id, date);
        if (action === "reopen" && currentOutcome === null) throw new ValidationError("该周期实例尚未完成或跳过");
        if (action !== "reopen" && currentOutcome !== null) throw new ValidationError("该周期实例已经处理，请先恢复后再修改");
        const completes = action === "complete" || action === "overcomplete";
        draft.history.events.push(event(id, completes ? "completed" : action === "skip" ? "skipped" : "reopened", date, completes ? completionDetails(completionNote, action === "overcomplete") : undefined));
      } else if (action === "complete" || action === "overcomplete") {
        if (task.status !== "active") throw new ValidationError("只有进行中的普通任务可以完成");
        task.status = "completed";
        task.completionKind = action === "overcomplete" ? "overcompleted" : "completed";
        task.completedAt = now;
        task.updatedAt = now;
        draft.history.events.push(event(id, "completed", null, completionDetails(completionNote, action === "overcomplete")));
      } else if (action === "reopen") {
        if (task.status !== "completed") throw new ValidationError("只有已完成的普通任务可以恢复");
        task.status = "active";
        task.completionKind = null;
        task.completedAt = null;
        task.updatedAt = now;
        draft.history.events.push(event(id, "reopened"));
      } else {
        throw new ValidationError("普通任务不能跳过，只能完成或归档");
      }
      return task;
    }, ["tasks", "history"]);
  }

  batch(ids: string[], action: "complete" | "overcomplete" | "archive" | "project" | "tags", value: unknown, occurrenceDate: string | undefined, expectedVersion?: string) {
    return this.mutate(expectedVersion, (draft) => {
      const now = new Date().toISOString();
      const touched: Task[] = [];
      const requestedIds = new Set(ids);
      const targets = draft.tasks.tasks.filter((item) => requestedIds.has(item.id));
      if (targets.length !== requestedIds.size) throw new NotFoundError("部分任务不存在，请刷新后重试");
      for (const task of targets) {
        if (action === "complete" || action === "overcomplete") {
          if (task.recurrence) {
            const date = occurrenceDate || todayInTimezone(draft.settings.timezone);
            if (!isIsoDate(date) || !occursOn(task, date)) throw new ValidationError(`任务“${task.title}”在所选日期没有周期实例`);
            if (occurrenceOutcome(draft.history.events, task.id, date) !== null) throw new ValidationError(`任务“${task.title}”的周期实例已经处理`);
            draft.history.events.push(event(task.id, "completed", date, completionDetails(undefined, action === "overcomplete")));
          } else {
            if (task.status !== "active") throw new ValidationError(`任务“${task.title}”不是进行中状态`);
            task.status = "completed";
            task.completionKind = action === "overcomplete" ? "overcompleted" : "completed";
            task.completedAt = now;
            draft.history.events.push(event(task.id, "completed", null, completionDetails(undefined, action === "overcomplete")));
          }
        } else if (action === "archive") {
          if (task.status === "archived") throw new ValidationError(`任务“${task.title}”已经归档`);
          task.status = "archived";
          draft.history.events.push(event(task.id, "archived"));
        } else if (action === "project") task.projectId = value ? String(value) : null;
        else if (action === "tags") task.tags = Array.isArray(value) ? value.map(String) : [];
        task.updatedAt = now;
        touched.push(task);
      }
      return touched;
    }, ["tasks", "history"]);
  }

  createProject(input: Partial<Project> & Pick<Project, "name">, expectedVersion?: string) {
    return this.mutate(expectedVersion, (draft) => {
      const now = new Date().toISOString();
      const project = projectSchema.parse({ id: input.id || `project_${randomUUID()}`, description: "", color: "#167d72", status: "active", createdAt: now, updatedAt: now, ...input });
      draft.projects.projects.push(project);
      return project;
    }, ["projects"]);
  }

  updateProject(id: string, input: Partial<Project>, expectedVersion?: string) {
    return this.mutate(expectedVersion, (draft) => {
      const index = draft.projects.projects.findIndex((project) => project.id === id);
      if (index < 0) throw new NotFoundError("未找到项目");
      const current = draft.projects.projects[index];
      const project = projectSchema.parse({ ...current, ...input, id, createdAt: current.createdAt, updatedAt: new Date().toISOString() });
      draft.projects.projects[index] = project;
      return project;
    }, ["projects"]);
  }

  deleteProject(id: string, expectedVersion?: string) {
    return this.mutate(expectedVersion, (draft) => {
      if (draft.tasks.tasks.some((task) => task.projectId === id)) throw new ConflictError("仍有任务属于这个项目，请先移动任务或归档项目");
      const index = draft.projects.projects.findIndex((project) => project.id === id);
      if (index < 0) throw new NotFoundError("未找到项目");
      return draft.projects.projects.splice(index, 1)[0];
    }, ["projects"]);
  }

  setCoverBackground(coverBackgroundPath: string | null, coverBackgroundMode: "image" | "wallpaper_engine", expectedVersion?: string) {
    return this.mutate(expectedVersion, (draft) => {
      draft.settings.coverBackgroundPath = coverBackgroundPath;
      draft.settings.coverBackgroundMode = coverBackgroundMode;
      return draft.settings;
    }, ["settings"]);
  }

  setThemeColor(themeColor: string, expectedVersion?: string) {
    const parsed = settingsDocumentSchema.shape.themeColor.safeParse(themeColor);
    if (!parsed.success) throw new ValidationError("主题颜色必须为 #RRGGBB 格式");
    return this.mutate(expectedVersion, (draft) => {
      draft.settings.themeColor = parsed.data;
      return draft.settings;
    }, ["settings"]);
  }

  setCloseBehavior(closeBehavior: "ask" | "tray" | "quit", expectedVersion?: string) {
    const parsed = settingsDocumentSchema.shape.closeBehavior.safeParse(closeBehavior);
    if (!parsed.success) throw new ValidationError("关闭行为无效");
    return this.mutate(expectedVersion, (draft) => {
      draft.settings.closeBehavior = parsed.data;
      return draft.settings;
    }, ["settings"]);
  }

  setShowLaunchCover(showLaunchCover: boolean, expectedVersion?: string) {
    const parsed = settingsDocumentSchema.shape.showLaunchCover.safeParse(showLaunchCover);
    if (!parsed.success) throw new ValidationError("启动封面设置无效");
    return this.mutate(expectedVersion, (draft) => {
      draft.settings.showLaunchCover = parsed.data;
      return draft.settings;
    }, ["settings"]);
  }

  setPasswordPromptMode(passwordPromptMode: "app_start" | "tray_restore", expectedVersion?: string) {
    const parsed = settingsDocumentSchema.shape.passwordPromptMode.safeParse(passwordPromptMode);
    if (!parsed.success) throw new ValidationError("密码确认方式无效");
    return this.mutate(expectedVersion, (draft) => {
      draft.settings.passwordPromptMode = parsed.data;
      return draft.settings;
    }, ["settings"]);
  }

  createAchievement(input: Partial<Achievement> & Pick<Achievement, "name" | "condition" | "experience">, expectedVersion?: string) {
    return this.mutate(expectedVersion, (draft) => {
      const now = new Date().toISOString();
      const status = input.status === "achieved" ? "achieved" : "locked";
      const achievement = achievementSchema.parse({
        id: input.id || `achievement_${randomUUID()}`,
        description: "",
        icon: { type: "preset", value: "🏆" },
        imagePath: null,
        createdAt: now,
        updatedAt: now,
        ...input,
        status,
        achievedAt: status === "achieved" ? input.achievedAt || now : null,
      });
      draft.achievements.achievements.unshift(achievement);
      return achievement;
    }, ["achievements"]);
  }

  updateAchievement(id: string, input: Partial<Achievement>, expectedVersion?: string) {
    return this.mutate(expectedVersion, (draft) => {
      const index = draft.achievements.achievements.findIndex((achievement) => achievement.id === id);
      if (index < 0) throw new NotFoundError("未找到成就");
      const current = draft.achievements.achievements[index];
      const status = input.status === "achieved" || input.status === "locked" ? input.status : current.status;
      const achievement = achievementSchema.parse({
        ...current,
        ...input,
        id: current.id,
        status,
        achievedAt: status === "achieved" ? input.achievedAt || current.achievedAt || new Date().toISOString() : null,
        createdAt: current.createdAt,
        updatedAt: new Date().toISOString(),
      });
      draft.achievements.achievements[index] = achievement;
      return achievement;
    }, ["achievements"]);
  }

  setAchievementStatus(id: string, status: "achieved" | "locked", expectedVersion?: string) {
    return this.mutate(expectedVersion, (draft) => {
      const achievement = draft.achievements.achievements.find((item) => item.id === id);
      if (!achievement) throw new NotFoundError("未找到成就");
      if (achievement.status === status) throw new ValidationError(status === "achieved" ? "该成就已经达成" : "该成就尚未达成");
      const now = new Date().toISOString();
      achievement.status = status;
      achievement.achievedAt = status === "achieved" ? now : null;
      achievement.updatedAt = now;
      return achievement;
    }, ["achievements"]);
  }

  deleteAchievement(id: string, expectedVersion?: string) {
    return this.mutate(expectedVersion, (draft) => {
      const index = draft.achievements.achievements.findIndex((achievement) => achievement.id === id);
      if (index < 0) throw new NotFoundError("未找到成就");
      return draft.achievements.achievements.splice(index, 1)[0];
    }, ["achievements"]);
  }

  async validate() {
    return validateDataDirectory(this.dataDir);
  }

  dispose() {
    this.stopWatcher();
    this.listeners.clear();
  }
}

export async function createStore(options: { watchFiles?: boolean; dataDir?: string } = {}) {
  const { dataDir, ...initOptions } = options;
  return new DataStore(dataDir).init(initOptions);
}
