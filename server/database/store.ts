import { randomUUID } from "node:crypto";
import { backup, type DatabaseSync } from "node:sqlite";
import {
  achievementSchema,
  isIsoDate,
  occurrenceOutcome,
  occursOn,
  photoReflectionSchema,
  photoSchema,
  projectSchema,
  settingsDocumentSchema,
  taskSchema,
  todayInTimezone,
  type Achievement,
  type AppState,
  type HistoryEvent,
  type Photo,
  type Project,
  type Settings,
  type Task,
} from "../../shared/model";
import { ConflictError, NotFoundError, ValidationError } from "../store";
import { DatabaseRevisionConflictError, openDayflowDatabase, type DayflowDatabase } from "./database";
import { readAppStateFromDatabase, readDatabaseSnapshot, validateDatabaseState } from "./state";
import { importYamlDirectoryToDatabase } from "./yaml-import";

function revisionFromVersion(version?: string): number | undefined {
  if (version === undefined) return undefined;
  const match = version.match(/^db:(\d+)$/);
  if (!match) throw new ConflictError("数据版本格式已经过期，请刷新后重试");
  return Number(match[1]);
}

function completionDetails(completionNote?: string, overcompleted = false): Record<string, unknown> | undefined {
  const note = completionNote?.trim();
  if (note && note.length > 1000) throw new ValidationError("完成说明不能超过 1000 个字符");
  if (!note && !overcompleted) return undefined;
  return { ...(note ? { completionNote: note } : {}), ...(overcompleted ? { completionKind: "overcompleted" } : {}) };
}

function validateAchievementAssetPaths(achievement: Achievement) {
  if (achievement.icon.type === "upload" && !/^uploads\/achievements\/[a-zA-Z0-9._-]+$/.test(achievement.icon.value)) throw new ValidationError("成就上传图标路径无效");
  if (achievement.imagePath && !/^uploads\/(achievements|photos)\/[a-zA-Z0-9._-]+$/.test(achievement.imagePath)) throw new ValidationError("成就图片路径无效");
  return achievement;
}

function historyEvent(taskId: string, action: HistoryEvent["action"], occurrenceDate: string | null = null, details?: Record<string, unknown>): HistoryEvent {
  return { id: `evt_${randomUUID()}`, taskId, action, occurrenceDate, at: new Date().toISOString(), ...(details ? { details } : {}) };
}

function nextPosition(connection: DatabaseSync, table: "projects" | "history_events" | "photos"): number {
  const row = connection.prepare(`SELECT COALESCE(MAX(position), -1) + 1 AS position FROM ${table}`).get() as { position: number };
  return row.position;
}

function appendHistory(connection: DatabaseSync, event: HistoryEvent) {
  connection.prepare(`
    INSERT INTO history_events (id, task_id, action, occurrence_date, at, details_json, position)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(event.id, event.taskId, event.action, event.occurrenceDate, event.at, event.details ? JSON.stringify(event.details) : null, nextPosition(connection, "history_events"));
}

function replaceTaskRelations(connection: DatabaseSync, task: Task) {
  connection.prepare("DELETE FROM recurrence_rules WHERE task_id = ?").run(task.id);
  connection.prepare("DELETE FROM task_tags WHERE task_id = ?").run(task.id);
  task.tags.forEach((tag, position) => connection.prepare("INSERT INTO task_tags (task_id, tag, position) VALUES (?, ?, ?)").run(task.id, tag, position));
  if (!task.recurrence) return;
  connection.prepare(`
    INSERT INTO recurrence_rules (task_id, type, interval, start_date, end_date, month_day, missed_policy)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(task.id, task.recurrence.type, task.recurrence.interval, task.recurrence.startDate, task.recurrence.endDate, task.recurrence.monthDay, task.recurrence.missedPolicy ?? null);
  task.recurrence.weekdays.forEach((weekday, position) => connection.prepare("INSERT INTO recurrence_weekdays (task_id, weekday, position) VALUES (?, ?, ?)").run(task.id, weekday, position));
}

function insertTask(connection: DatabaseSync, task: Task, position: number) {
  connection.prepare(`
    INSERT INTO tasks (id, title, description, project_id, priority, status, completion_kind, scheduled_date, due_date, created_at, updated_at, completed_at, position)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(task.id, task.title, task.description, task.projectId, task.priority, task.status, task.completionKind, task.scheduledDate, task.dueDate, task.createdAt, task.updatedAt, task.completedAt, position);
  replaceTaskRelations(connection, task);
}

function updateTaskRecord(connection: DatabaseSync, task: Task) {
  connection.prepare("DELETE FROM recurrence_rules WHERE task_id = ?").run(task.id);
  connection.prepare(`
    UPDATE tasks SET title = ?, description = ?, project_id = ?, priority = ?, status = ?, completion_kind = ?, scheduled_date = ?,
      due_date = ?, updated_at = ?, completed_at = ? WHERE id = ?
  `).run(task.title, task.description, task.projectId, task.priority, task.status, task.completionKind, task.scheduledDate, task.dueDate, task.updatedAt, task.completedAt, task.id);
  replaceTaskRelations(connection, task);
}

function insertProject(connection: DatabaseSync, project: Project, position: number) {
  connection.prepare(`
    INSERT INTO projects (id, name, description, color, status, created_at, updated_at, position)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(project.id, project.name, project.description, project.color, project.status, project.createdAt, project.updatedAt, position);
}

function insertAchievement(connection: DatabaseSync, achievement: Achievement, position: number) {
  connection.prepare(`
    INSERT INTO achievements (id, name, condition, description, experience, icon_type, icon_value, image_path, status, achieved_at, created_at, updated_at, position)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    achievement.id, achievement.name, achievement.condition, achievement.description, achievement.experience,
    achievement.icon.type, achievement.icon.value, achievement.imagePath, achievement.status, achievement.achievedAt,
    achievement.createdAt, achievement.updatedAt, position,
  );
}

function updateSettings(connection: DatabaseSync, settings: Settings) {
  connection.prepare(`
    UPDATE settings SET timezone = ?, week_starts_on = ?, backup_limit = ?, theme_color = ?, close_behavior = ?,
      show_launch_cover = ?, password_prompt_mode = ?, cover_background_path = ?, cover_background_mode = ?,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE id = 1
  `).run(
    settings.timezone, settings.weekStartsOn, settings.backupLimit, settings.themeColor, settings.closeBehavior,
    settings.showLaunchCover ? 1 : 0, settings.passwordPromptMode, settings.coverBackgroundPath, settings.coverBackgroundMode,
  );
}

export class SqliteDataStore {
  private readonly database: DayflowDatabase;
  private readonly listeners = new Set<(state: AppState) => void>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(database: DayflowDatabase) {
    this.database = database;
  }

  getState(): AppState {
    return readAppStateFromDatabase(this.database);
  }

  get version(): string {
    return this.database.version;
  }

  get schemaVersion(): number {
    return this.database.schemaVersion;
  }

  subscribe(listener: (state: AppState) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    const state = this.getState();
    for (const listener of this.listeners) listener(state);
  }

  private mutate<T>(expectedVersion: string | undefined, operation: (connection: DatabaseSync) => T): Promise<T> {
    const run = async () => {
      try {
        const written = this.database.write(revisionFromVersion(expectedVersion), operation);
        this.notify();
        return written.result;
      } catch (error) {
        if (error instanceof DatabaseRevisionConflictError) throw new ConflictError(error.message);
        throw error;
      }
    };
    const queued = this.queue.then(run, run);
    this.queue = queued.catch(() => undefined);
    return queued;
  }

  backupTo(targetPath: string, expectedVersion?: string): Promise<string> {
    const run = async () => {
      const expectedRevision = revisionFromVersion(expectedVersion);
      if (expectedRevision !== undefined && expectedRevision !== this.database.revision) {
        throw new ConflictError("数据库已被其他页面或 Agent 更新，请刷新后重试");
      }
      validateDatabaseState(this.database);
      await backup(this.database.connection, targetPath);
      const snapshot = openDayflowDatabase({ path: targetPath, readOnly: true });
      try {
        return validateDatabaseState(snapshot).version;
      } finally {
        snapshot.close();
      }
    };
    const queued = this.queue.then(run, run);
    this.queue = queued.catch(() => undefined);
    return queued;
  }

  createTask(input: Partial<Task> & Pick<Task, "title">, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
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
      connection.exec("UPDATE tasks SET position = position + 1");
      insertTask(connection, task, 0);
      appendHistory(connection, historyEvent(task.id, "created"));
      return task;
    });
  }

  updateTask(id: string, input: Partial<Task>, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const current = readDatabaseSnapshot(connection).tasks.find((task) => task.id === id);
      if (!current) throw new NotFoundError("未找到任务");
      const task = taskSchema.parse({ ...current, ...input, id: current.id, createdAt: current.createdAt, updatedAt: new Date().toISOString() });
      updateTaskRecord(connection, task);
      appendHistory(connection, historyEvent(id, task.status === "archived" && current.status !== "archived" ? "archived" : "updated"));
      return task;
    });
  }

  deleteTask(id: string, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const current = readDatabaseSnapshot(connection).tasks.find((task) => task.id === id);
      if (!current) throw new NotFoundError("未找到任务");
      const row = connection.prepare("SELECT position FROM tasks WHERE id = ?").get(id) as { position: number };
      connection.prepare("DELETE FROM tasks WHERE id = ?").run(id);
      connection.prepare("UPDATE tasks SET position = position - 1 WHERE position > ?").run(row.position);
      appendHistory(connection, historyEvent(id, "deleted", null, { title: current.title }));
      return current;
    });
  }

  taskAction(id: string, action: "complete" | "overcomplete" | "skip" | "reopen", occurrenceDate?: string, expectedVersion?: string, completionNote?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const snapshot = readDatabaseSnapshot(connection);
      const task = snapshot.tasks.find((item) => item.id === id);
      if (!task) throw new NotFoundError("未找到任务");
      const now = new Date().toISOString();
      if (task.recurrence) {
        const date = occurrenceDate || todayInTimezone(snapshot.settings.timezone);
        if (!isIsoDate(date)) throw new ValidationError("周期实例日期必须是有效的 YYYY-MM-DD 日期");
        if (!occursOn(task, date)) throw new ValidationError("所选日期不是该任务的有效周期实例");
        const currentOutcome = occurrenceOutcome(snapshot.history, id, date);
        if (action === "reopen" && currentOutcome === null) throw new ValidationError("该周期实例尚未完成或跳过");
        if (action !== "reopen" && currentOutcome !== null) throw new ValidationError("该周期实例已经处理，请先恢复后再修改");
        const completes = action === "complete" || action === "overcomplete";
        appendHistory(connection, historyEvent(id, completes ? "completed" : action === "skip" ? "skipped" : "reopened", date, completes ? completionDetails(completionNote, action === "overcomplete") : undefined));
      } else if (action === "complete" || action === "overcomplete") {
        if (task.status !== "active") throw new ValidationError("只有进行中的普通任务可以完成");
        task.status = "completed";
        task.completionKind = action === "overcomplete" ? "overcompleted" : "completed";
        task.completedAt = now;
        task.updatedAt = now;
        updateTaskRecord(connection, task);
        appendHistory(connection, historyEvent(id, "completed", null, completionDetails(completionNote, action === "overcomplete")));
      } else if (action === "reopen") {
        if (task.status !== "completed") throw new ValidationError("只有已完成的普通任务可以恢复");
        task.status = "active";
        task.completionKind = null;
        task.completedAt = null;
        task.updatedAt = now;
        updateTaskRecord(connection, task);
        appendHistory(connection, historyEvent(id, "reopened"));
      } else throw new ValidationError("普通任务不能跳过，只能完成或归档");
      return task;
    });
  }

  batch(ids: string[], action: "complete" | "overcomplete" | "archive" | "project" | "tags", value: unknown, occurrenceDate: string | undefined, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const snapshot = readDatabaseSnapshot(connection);
      const now = new Date().toISOString();
      const requestedIds = new Set(ids);
      const targets = snapshot.tasks.filter((task) => requestedIds.has(task.id));
      if (targets.length !== requestedIds.size) throw new NotFoundError("部分任务不存在，请刷新后重试");
      for (const task of targets) {
        if (action === "complete" || action === "overcomplete") {
          if (task.recurrence) {
            const date = occurrenceDate || todayInTimezone(snapshot.settings.timezone);
            if (!isIsoDate(date) || !occursOn(task, date)) throw new ValidationError(`任务“${task.title}”在所选日期没有周期实例`);
            if (occurrenceOutcome(snapshot.history, task.id, date) !== null) throw new ValidationError(`任务“${task.title}”的周期实例已经处理`);
            appendHistory(connection, historyEvent(task.id, "completed", date, completionDetails(undefined, action === "overcomplete")));
          } else {
            if (task.status !== "active") throw new ValidationError(`任务“${task.title}”不是进行中状态`);
            task.status = "completed";
            task.completionKind = action === "overcomplete" ? "overcompleted" : "completed";
            task.completedAt = now;
            appendHistory(connection, historyEvent(task.id, "completed", null, completionDetails(undefined, action === "overcomplete")));
          }
        } else if (action === "archive") {
          if (task.status === "archived") throw new ValidationError(`任务“${task.title}”已经归档`);
          task.status = "archived";
          appendHistory(connection, historyEvent(task.id, "archived"));
        } else if (action === "project") task.projectId = value ? String(value) : null;
        else task.tags = Array.isArray(value) ? value.map(String) : [];
        task.updatedAt = now;
        const parsed = taskSchema.parse(task);
        updateTaskRecord(connection, parsed);
      }
      return targets;
    });
  }

  createProject(input: Partial<Project> & Pick<Project, "name">, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const now = new Date().toISOString();
      const project = projectSchema.parse({ id: input.id || `project_${randomUUID()}`, description: "", color: "#167d72", status: "active", createdAt: now, updatedAt: now, ...input });
      insertProject(connection, project, nextPosition(connection, "projects"));
      return project;
    });
  }

  updateProject(id: string, input: Partial<Project>, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const current = readDatabaseSnapshot(connection).projects.find((project) => project.id === id);
      if (!current) throw new NotFoundError("未找到项目");
      const project = projectSchema.parse({ ...current, ...input, id, createdAt: current.createdAt, updatedAt: new Date().toISOString() });
      connection.prepare("UPDATE projects SET name = ?, description = ?, color = ?, status = ?, updated_at = ? WHERE id = ?").run(project.name, project.description, project.color, project.status, project.updatedAt, id);
      return project;
    });
  }

  deleteProject(id: string, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const snapshot = readDatabaseSnapshot(connection);
      if (snapshot.tasks.some((task) => task.projectId === id)) throw new ConflictError("仍有任务属于这个项目，请先移动任务或归档项目");
      const project = snapshot.projects.find((item) => item.id === id);
      if (!project) throw new NotFoundError("未找到项目");
      const row = connection.prepare("SELECT position FROM projects WHERE id = ?").get(id) as { position: number };
      connection.prepare("DELETE FROM projects WHERE id = ?").run(id);
      connection.prepare("UPDATE projects SET position = position - 1 WHERE position > ?").run(row.position);
      return project;
    });
  }

  setCoverBackground(coverBackgroundPath: string | null, coverBackgroundMode: "image" | "wallpaper_engine", expectedVersion?: string) {
    if (coverBackgroundPath && !/^uploads\/cover\/[a-zA-Z0-9._-]+$/.test(coverBackgroundPath)) throw new ValidationError("启动封面背景路径无效");
    return this.mutate(expectedVersion, (connection) => {
      const current = readDatabaseSnapshot(connection).settings;
      const settings = settingsDocumentSchema.parse({ ...current, coverBackgroundPath, coverBackgroundMode });
      updateSettings(connection, settings);
      return settings;
    });
  }

  setThemeColor(themeColor: string, expectedVersion?: string) {
    const parsed = settingsDocumentSchema.shape.themeColor.safeParse(themeColor);
    if (!parsed.success) throw new ValidationError("主题颜色必须为 #RRGGBB 格式");
    return this.mutate(expectedVersion, (connection) => {
      const settings = settingsDocumentSchema.parse({ ...readDatabaseSnapshot(connection).settings, themeColor: parsed.data });
      updateSettings(connection, settings);
      return settings;
    });
  }

  setCloseBehavior(closeBehavior: "ask" | "tray" | "quit", expectedVersion?: string) {
    const parsed = settingsDocumentSchema.shape.closeBehavior.safeParse(closeBehavior);
    if (!parsed.success) throw new ValidationError("关闭行为无效");
    return this.mutate(expectedVersion, (connection) => {
      const settings = settingsDocumentSchema.parse({ ...readDatabaseSnapshot(connection).settings, closeBehavior: parsed.data });
      updateSettings(connection, settings);
      return settings;
    });
  }

  createAchievement(input: Partial<Achievement> & Pick<Achievement, "name" | "condition" | "experience">, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const now = new Date().toISOString();
      const status = input.status === "achieved" ? "achieved" : "locked";
      const achievement = validateAchievementAssetPaths(achievementSchema.parse({
        id: input.id || `achievement_${randomUUID()}`,
        description: "",
        icon: { type: "preset", value: "🏆" },
        imagePath: null,
        createdAt: now,
        updatedAt: now,
        ...input,
        status,
        achievedAt: status === "achieved" ? input.achievedAt || now : null,
      }));
      connection.exec("UPDATE achievements SET position = position + 1");
      insertAchievement(connection, achievement, 0);
      return achievement;
    });
  }

  updateAchievement(id: string, input: Partial<Achievement>, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const current = readDatabaseSnapshot(connection).achievements.find((achievement) => achievement.id === id);
      if (!current) throw new NotFoundError("未找到成就");
      const status = input.status === "achieved" || input.status === "locked" ? input.status : current.status;
      const achievement = validateAchievementAssetPaths(achievementSchema.parse({
        ...current,
        ...input,
        id,
        status,
        achievedAt: status === "achieved" ? input.achievedAt || current.achievedAt || new Date().toISOString() : null,
        createdAt: current.createdAt,
        updatedAt: new Date().toISOString(),
      }));
      connection.prepare(`
        UPDATE achievements SET name = ?, condition = ?, description = ?, experience = ?, icon_type = ?, icon_value = ?,
          image_path = ?, status = ?, achieved_at = ?, updated_at = ? WHERE id = ?
      `).run(
        achievement.name, achievement.condition, achievement.description, achievement.experience, achievement.icon.type,
        achievement.icon.value, achievement.imagePath, achievement.status, achievement.achievedAt, achievement.updatedAt, id,
      );
      return achievement;
    });
  }

  setAchievementStatus(id: string, status: "achieved" | "locked", expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const current = readDatabaseSnapshot(connection).achievements.find((achievement) => achievement.id === id);
      if (!current) throw new NotFoundError("未找到成就");
      if (current.status === status) throw new ValidationError(status === "achieved" ? "该成就已经达成" : "该成就尚未达成");
      return this.updateAchievementRecord(connection, achievementSchema.parse({ ...current, status, achievedAt: status === "achieved" ? new Date().toISOString() : null, updatedAt: new Date().toISOString() }));
    });
  }

  private updateAchievementRecord(connection: DatabaseSync, achievement: Achievement) {
    connection.prepare("UPDATE achievements SET status = ?, achieved_at = ?, updated_at = ? WHERE id = ?").run(achievement.status, achievement.achievedAt, achievement.updatedAt, achievement.id);
    return achievement;
  }

  deleteAchievement(id: string, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const achievement = readDatabaseSnapshot(connection).achievements.find((item) => item.id === id);
      if (!achievement) throw new NotFoundError("未找到成就");
      const row = connection.prepare("SELECT position FROM achievements WHERE id = ?").get(id) as { position: number };
      connection.prepare("DELETE FROM achievements WHERE id = ?").run(id);
      connection.prepare("UPDATE achievements SET position = position - 1 WHERE position > ?").run(row.position);
      return achievement;
    });
  }

  createPhoto(
    input: Pick<Photo, "name" | "category" | "assetPath" | "sha256" | "mimeType" | "byteSize" | "width" | "height" | "capturedAt" | "location"> & Partial<Pick<Photo, "latitude" | "longitude" | "metadataSource">> & { captureThought?: string },
    expectedVersion?: string,
  ) {
    return this.mutate(expectedVersion, (connection) => {
      if (!/^uploads\/photos\/[a-zA-Z0-9._-]+$/.test(input.assetPath)) throw new ValidationError("照片对象路径无效");
      const existing = connection.prepare("SELECT id FROM photos WHERE sha256 = ?").get(input.sha256) as { id: string } | undefined;
      if (existing) throw new ConflictError("这张图片已经在图片档案中");
      const now = new Date().toISOString();
      const photo = photoSchema.parse({
        id: `photo_${randomUUID()}`,
        ...input,
        category: input.category.trim() || "未分类",
        location: input.location.trim(),
        latitude: input.latitude ?? null,
        longitude: input.longitude ?? null,
        metadataSource: input.metadataSource || "none",
        createdAt: now,
        updatedAt: now,
      });
      connection.prepare(`
        INSERT INTO photos (id, name, category, asset_path, sha256, mime_type, byte_size, width, height, captured_at, location, latitude, longitude, metadata_source, created_at, updated_at, position)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(photo.id, photo.name, photo.category, photo.assetPath, photo.sha256, photo.mimeType, photo.byteSize, photo.width, photo.height, photo.capturedAt, photo.location, photo.latitude, photo.longitude, photo.metadataSource, photo.createdAt, photo.updatedAt, nextPosition(connection, "photos"));
      const reflection = photoReflectionSchema.parse({
        id: `photo_reflection_${randomUUID()}`,
        photoId: photo.id,
        kind: "capture",
        content: input.captureThought?.trim() || "",
        reflectedAt: photo.capturedAt || now,
        createdAt: now,
        updatedAt: now,
      });
      connection.prepare(`
        INSERT INTO photo_reflections (id, photo_id, kind, content, reflected_at, created_at, updated_at, position)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0)
      `).run(reflection.id, reflection.photoId, reflection.kind, reflection.content, reflection.reflectedAt, reflection.createdAt, reflection.updatedAt);
      return photo;
    });
  }

  updatePhoto(id: string, input: Partial<Pick<Photo, "name" | "category" | "capturedAt" | "location" | "latitude" | "longitude">>, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const current = readDatabaseSnapshot(connection).photos.find((photo) => photo.id === id);
      if (!current) throw new NotFoundError("未找到照片");
      const photo = photoSchema.parse({
        ...current,
        ...input,
        id: current.id,
        assetPath: current.assetPath,
        sha256: current.sha256,
        mimeType: current.mimeType,
        byteSize: current.byteSize,
        width: current.width,
        height: current.height,
        category: input.category === undefined ? current.category : input.category.trim() || "未分类",
        location: input.location === undefined ? current.location : input.location.trim(),
        metadataSource: input.latitude !== undefined || input.longitude !== undefined || input.capturedAt !== undefined || input.location !== undefined ? "manual" : current.metadataSource,
        createdAt: current.createdAt,
        updatedAt: new Date().toISOString(),
      });
      connection.prepare("UPDATE photos SET name = ?, category = ?, captured_at = ?, location = ?, latitude = ?, longitude = ?, metadata_source = ?, updated_at = ? WHERE id = ?")
        .run(photo.name, photo.category, photo.capturedAt, photo.location, photo.latitude, photo.longitude, photo.metadataSource, photo.updatedAt, photo.id);
      if (input.capturedAt !== undefined) connection.prepare("UPDATE photo_reflections SET reflected_at = ? WHERE photo_id = ? AND kind = 'capture'").run(photo.capturedAt || photo.createdAt, photo.id);
      return photo;
    });
  }

  addPhotoReflection(photoId: string, content: string, reflectedAt: string | undefined, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      if (!connection.prepare("SELECT 1 FROM photos WHERE id = ?").get(photoId)) throw new NotFoundError("未找到照片");
      const now = new Date().toISOString();
      const reflection = photoReflectionSchema.parse({
        id: `photo_reflection_${randomUUID()}`,
        photoId,
        kind: "reflection",
        content: content.trim(),
        reflectedAt: reflectedAt || now,
        createdAt: now,
        updatedAt: now,
      });
      if (!reflection.content) throw new ValidationError("感想内容不能为空");
      const row = connection.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS position FROM photo_reflections WHERE photo_id = ?").get(photoId) as { position: number };
      connection.prepare(`
        INSERT INTO photo_reflections (id, photo_id, kind, content, reflected_at, created_at, updated_at, position)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(reflection.id, reflection.photoId, reflection.kind, reflection.content, reflection.reflectedAt, reflection.createdAt, reflection.updatedAt, row.position);
      return reflection;
    });
  }

  updatePhotoReflection(id: string, content: string, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const current = readDatabaseSnapshot(connection).photoReflections.find((reflection) => reflection.id === id);
      if (!current) throw new NotFoundError("未找到照片感想");
      const parsed = photoReflectionSchema.parse({
        ...current,
        content: content.trim(),
        updatedAt: new Date().toISOString(),
      });
      if (parsed.kind === "reflection" && !parsed.content) throw new ValidationError("感想内容不能为空");
      connection.prepare("UPDATE photo_reflections SET content = ?, updated_at = ? WHERE id = ?")
        .run(parsed.content, parsed.updatedAt, parsed.id);
      return parsed;
    });
  }

  setShowLaunchCover(showLaunchCover: boolean, expectedVersion?: string) {
    const parsed = settingsDocumentSchema.shape.showLaunchCover.safeParse(showLaunchCover);
    if (!parsed.success) throw new ValidationError("启动封面设置无效");
    return this.mutate(expectedVersion, (connection) => {
      const settings = settingsDocumentSchema.parse({ ...readDatabaseSnapshot(connection).settings, showLaunchCover: parsed.data });
      updateSettings(connection, settings);
      return settings;
    });
  }

  setPasswordPromptMode(passwordPromptMode: "app_start" | "tray_restore", expectedVersion?: string) {
    const parsed = settingsDocumentSchema.shape.passwordPromptMode.safeParse(passwordPromptMode);
    if (!parsed.success) throw new ValidationError("密码确认方式无效");
    return this.mutate(expectedVersion, (connection) => {
      const settings = settingsDocumentSchema.parse({ ...readDatabaseSnapshot(connection).settings, passwordPromptMode: parsed.data });
      updateSettings(connection, settings);
      return settings;
    });
  }

  updateCaptureThought(photoId: string, content: string, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const now = new Date().toISOString();
      const row = connection.prepare("SELECT id FROM photo_reflections WHERE photo_id = ? AND kind = 'capture'").get(photoId) as { id: string } | undefined;
      if (!row) throw new NotFoundError("未找到照片的拍摄时想法");
      const parsed = photoReflectionSchema.shape.content.parse(content.trim());
      connection.prepare("UPDATE photo_reflections SET content = ?, updated_at = ? WHERE id = ?").run(parsed, now, row.id);
      return { id: row.id, content: parsed, updatedAt: now };
    });
  }

  deletePhoto(id: string, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const photo = readDatabaseSnapshot(connection).photos.find((item) => item.id === id);
      if (!photo) throw new NotFoundError("未找到照片");
      if (connection.prepare("SELECT 1 FROM achievements WHERE image_path = ? LIMIT 1").get(photo.assetPath)) {
        throw new ConflictError("该图片正在被成就使用，请先更换或移除成就展示图片");
      }
      const row = connection.prepare("SELECT position FROM photos WHERE id = ?").get(id) as { position: number };
      connection.prepare("DELETE FROM photos WHERE id = ?").run(id);
      connection.prepare("UPDATE photos SET position = position - 1 WHERE position > ?").run(row.position);
      return photo;
    });
  }

  deletePhotos(ids: string[], expectedVersion?: string) {
    const uniqueIds = [...new Set(ids)];
    if (!uniqueIds.length) throw new ValidationError("请至少选择一张图片");
    if (uniqueIds.length > 1000) throw new ValidationError("单次最多删除 1000 张图片");
    return this.mutate(expectedVersion, (connection) => {
      const snapshot = readDatabaseSnapshot(connection);
      const byId = new Map(snapshot.photos.map((photo) => [photo.id, photo]));
      const photos = uniqueIds.map((id) => byId.get(id));
      if (photos.some((photo) => !photo)) throw new NotFoundError("部分待删除图片已经不存在，请刷新后重试");
      const selected = photos as Photo[];
      const referenced = new Set(snapshot.achievements.map((achievement) => achievement.imagePath).filter(Boolean));
      if (selected.some((photo) => referenced.has(photo.assetPath))) {
        throw new ConflictError("选中的图片有正在被成就使用的项目，请先更换或移除成就展示图片");
      }
      const remove = connection.prepare("DELETE FROM photos WHERE id = ?");
      for (const photo of selected) remove.run(photo.id);
      const remaining = connection.prepare("SELECT id FROM photos ORDER BY position").all() as { id: string }[];
      const reposition = connection.prepare("UPDATE photos SET position = ? WHERE id = ?");
      remaining.forEach((photo, position) => reposition.run(position, photo.id));
      return selected;
    });
  }

  createPhotoImportJob(rootPath: string, category: string, files: Array<{ path: string; name: string }>, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      if (!files.length) throw new ValidationError("目录中没有支持的图片");
      const now = new Date().toISOString();
      const id = `photo_import_${randomUUID()}`;
      const cleanCategory = category.trim() || "未分类";
      connection.prepare(`INSERT INTO photo_import_jobs (id, root_path, category, status, total, imported, skipped, failed, created_at, updated_at)
        VALUES (?, ?, ?, 'active', ?, 0, 0, 0, ?, ?)`)
        .run(id, rootPath, cleanCategory, files.length, now, now);
      const insert = connection.prepare(`INSERT INTO photo_import_items (id, job_id, source_path, source_name, status, error, position)
        VALUES (?, ?, ?, ?, 'pending', NULL, ?)`);
      files.forEach((file, position) => insert.run(`photo_import_item_${randomUUID()}`, id, file.path, file.name, position));
      return { id, total: files.length };
    });
  }

  getNextPhotoImportItem(jobId: string) {
    const job = this.database.connection.prepare("SELECT id, root_path AS rootPath, category, status FROM photo_import_jobs WHERE id = ?").get(jobId) as { id: string; rootPath: string; category: string; status: string } | undefined;
    if (!job) throw new NotFoundError("未找到批量导入任务");
    if (job.status !== "active") return { job, item: null };
    const item = this.database.connection.prepare("SELECT id, source_path AS sourcePath, source_name AS sourceName FROM photo_import_items WHERE job_id = ? AND status = 'pending' ORDER BY position LIMIT 1").get(jobId) as { id: string; sourcePath: string; sourceName: string } | undefined;
    return { job, item: item || null };
  }

  setPhotoImportJobStatus(jobId: string, status: "active" | "paused", expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const row = connection.prepare("SELECT status FROM photo_import_jobs WHERE id = ?").get(jobId) as { status: string } | undefined;
      if (!row) throw new NotFoundError("未找到批量导入任务");
      if (row.status === "completed") throw new ValidationError("该导入任务已经完成");
      connection.prepare("UPDATE photo_import_jobs SET status = ?, updated_at = ? WHERE id = ?").run(status, new Date().toISOString(), jobId);
      return { id: jobId, status };
    });
  }

  cancelPhotoImportJob(jobId: string, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const job = connection.prepare(`SELECT id, total, imported, skipped, failed,
        (SELECT COUNT(*) FROM photo_import_items WHERE job_id = photo_import_jobs.id AND status = 'pending') AS pending
        FROM photo_import_jobs WHERE id = ?`).get(jobId) as { id: string; total: number; imported: number; skipped: number; failed: number; pending: number } | undefined;
      if (!job) throw new NotFoundError("未找到批量导入任务");
      if (!job.pending) throw new ValidationError("该导入任务已经完成");
      connection.prepare("DELETE FROM photo_import_jobs WHERE id = ?").run(jobId);
      return job;
    });
  }

  dismissPhotoImportJob(jobId: string, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const job = connection.prepare(`SELECT status,
        (SELECT COUNT(*) FROM photo_import_items WHERE job_id = photo_import_jobs.id AND status = 'pending') AS pending
        FROM photo_import_jobs WHERE id = ?`).get(jobId) as { status: string; pending: number } | undefined;
      if (!job) throw new NotFoundError("未找到批量导入任务");
      if (job.status !== "completed" || job.pending) throw new ValidationError("目录导入尚未完成");
      connection.prepare("UPDATE photo_import_jobs SET acknowledged = 1, updated_at = ? WHERE id = ?")
        .run(new Date().toISOString(), jobId);
      return { id: jobId, acknowledged: true };
    });
  }

  completePhotoImportItem(itemId: string, outcome: "imported" | "skipped" | "failed", error: string | null, expectedVersion?: string) {
    return this.mutate(expectedVersion, (connection) => {
      const item = connection.prepare("SELECT job_id AS jobId, status FROM photo_import_items WHERE id = ?").get(itemId) as { jobId: string; status: string } | undefined;
      if (!item) throw new NotFoundError("未找到导入文件");
      if (item.status !== "pending") throw new ConflictError("该文件已经处理");
      connection.prepare("UPDATE photo_import_items SET status = ?, error = ? WHERE id = ?").run(outcome, error?.slice(0, 1000) || null, itemId);
      const counter = outcome === "imported" ? "imported" : outcome === "skipped" ? "skipped" : "failed";
      const pending = (connection.prepare("SELECT COUNT(*) AS count FROM photo_import_items WHERE job_id = ? AND status = 'pending'").get(item.jobId) as { count: number }).count;
      connection.prepare(`UPDATE photo_import_jobs SET ${counter} = ${counter} + 1, status = ?, updated_at = ? WHERE id = ?`)
        .run(pending === 0 ? "completed" : "active", new Date().toISOString(), item.jobId);
      return { jobId: item.jobId, status: pending === 0 ? "completed" : "active", pending };
    });
  }

  async validate() {
    return validateDatabaseState(this.database);
  }

  dispose() {
    this.listeners.clear();
    this.database.close();
  }
}

export async function createSqliteStore(options: { databasePath: string; importYamlDirectory?: string }) {
  const database = openDayflowDatabase({ path: options.databasePath });
  try {
    if (options.importYamlDirectory) await importYamlDirectoryToDatabase(options.importYamlDirectory, database);
    return new SqliteDataStore(database);
  } catch (error) {
    database.close();
    throw error;
  }
}
