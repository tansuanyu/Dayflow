import type { DatabaseSync } from "node:sqlite";
import {
  achievementSchema,
  historyEventSchema,
  photoReflectionSchema,
  photoImportJobSchema,
  photoSchema,
  projectSchema,
  settingsDocumentSchema,
  taskSchema,
  type Achievement,
  type AppState,
  type HistoryEvent,
  type Photo,
  type PhotoReflection,
  type PhotoImportJob,
  type Project,
  type Recurrence,
  type Settings,
  type Task,
} from "../../shared/model";
import type { DayflowDatabase } from "./database";

export type DatabaseSnapshot = {
  tasks: Task[];
  projects: Project[];
  settings: Settings;
  history: HistoryEvent[];
  achievements: Achievement[];
  photos: Photo[];
  photoReflections: PhotoReflection[];
  photoImportJobs: PhotoImportJob[];
};

function detailsFromJson(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "string") return undefined;
  const parsed = JSON.parse(value) as unknown;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
}

export function readDatabaseSnapshot(connection: DatabaseSync): DatabaseSnapshot {
  const tagRows = connection.prepare("SELECT task_id AS taskId, tag FROM task_tags ORDER BY task_id, position").all() as { taskId: string; tag: string }[];
  const tags = new Map<string, string[]>();
  for (const row of tagRows) tags.set(row.taskId, [...(tags.get(row.taskId) ?? []), row.tag]);

  const weekdayRows = connection.prepare("SELECT task_id AS taskId, weekday FROM recurrence_weekdays ORDER BY task_id, position").all() as { taskId: string; weekday: number }[];
  const weekdays = new Map<string, number[]>();
  for (const row of weekdayRows) weekdays.set(row.taskId, [...(weekdays.get(row.taskId) ?? []), row.weekday]);

  const recurrenceRows = connection.prepare(`
    SELECT task_id AS taskId, type, interval, start_date AS startDate, end_date AS endDate,
           month_day AS monthDay, missed_policy AS missedPolicy
    FROM recurrence_rules
  `).all() as Array<Omit<Recurrence, "weekdays"> & { taskId: string }>;
  const recurrences = new Map(recurrenceRows.map((row) => [row.taskId, {
    type: row.type,
    interval: row.interval,
    startDate: row.startDate,
    endDate: row.endDate,
    weekdays: weekdays.get(row.taskId) ?? [],
    monthDay: row.monthDay,
    ...(row.missedPolicy ? { missedPolicy: row.missedPolicy } : {}),
  }]));

  const tasks = (connection.prepare(`
    SELECT id, title, description, project_id AS projectId, priority, status, completion_kind AS completionKind,
           scheduled_date AS scheduledDate, due_date AS dueDate,
           created_at AS createdAt, updated_at AS updatedAt, completed_at AS completedAt
    FROM tasks ORDER BY position
  `).all() as Array<Omit<Task, "tags" | "recurrence">>).map((row) => taskSchema.parse({
    ...row,
    tags: tags.get(row.id) ?? [],
    recurrence: recurrences.get(row.id) ?? null,
  }));

  const projects = (connection.prepare(`
    SELECT id, name, description, color, status, created_at AS createdAt, updated_at AS updatedAt
    FROM projects ORDER BY position
  `).all() as Project[]).map((row) => projectSchema.parse(row));

  const settingsRow = connection.prepare(`
    SELECT timezone, week_starts_on AS weekStartsOn, backup_limit AS backupLimit,
           theme_color AS themeColor, close_behavior AS closeBehavior,
           show_launch_cover AS showLaunchCover, password_prompt_mode AS passwordPromptMode,
           cover_background_path AS coverBackgroundPath, cover_background_mode AS coverBackgroundMode
    FROM settings WHERE id = 1
  `).get();
  if (!settingsRow) throw new Error("数据库缺少 settings 单例记录");
  const settings = settingsDocumentSchema.parse({
    schemaVersion: 1,
    ...(settingsRow as Record<string, unknown>),
    showLaunchCover: Boolean((settingsRow as { showLaunchCover?: unknown }).showLaunchCover),
  });

  const history = (connection.prepare(`
    SELECT id, task_id AS taskId, action, occurrence_date AS occurrenceDate, at, details_json AS detailsJson
    FROM history_events ORDER BY position
  `).all() as Array<Omit<HistoryEvent, "details"> & { detailsJson: string | null }>).map(({ detailsJson, ...row }) => {
    const details = detailsFromJson(detailsJson);
    return historyEventSchema.parse({ ...row, ...(details ? { details } : {}) });
  });

  const achievements = (connection.prepare(`
    SELECT id, name, condition, description, experience, icon_type AS iconType, icon_value AS iconValue,
           image_path AS imagePath, status, achieved_at AS achievedAt, created_at AS createdAt, updated_at AS updatedAt
    FROM achievements ORDER BY position
  `).all() as Array<Omit<Achievement, "icon"> & { iconType: Achievement["icon"]["type"]; iconValue: string }>).map(({ iconType, iconValue, ...row }) => achievementSchema.parse({
    ...row,
    icon: { type: iconType, value: iconValue },
  }));

  const photos = (connection.prepare(`
    SELECT id, name, category, asset_path AS assetPath, sha256, mime_type AS mimeType,
           byte_size AS byteSize, width, height, captured_at AS capturedAt, location,
           latitude, longitude, metadata_source AS metadataSource,
           created_at AS createdAt, updated_at AS updatedAt
    FROM photos ORDER BY position
  `).all() as Photo[]).map((row) => photoSchema.parse(row));

  const photoReflections = (connection.prepare(`
    SELECT id, photo_id AS photoId, kind, content, reflected_at AS reflectedAt, created_at AS createdAt,
           COALESCE(updated_at, created_at) AS updatedAt
    FROM photo_reflections ORDER BY reflected_at, position
  `).all() as PhotoReflection[]).map((row) => photoReflectionSchema.parse(row));

  const photoImportJobs = (connection.prepare(`
    SELECT jobs.id, jobs.root_path AS rootPath, jobs.category, jobs.status, jobs.total,
           jobs.imported, jobs.skipped, jobs.failed, jobs.acknowledged,
           (SELECT COUNT(*) FROM photo_import_items items WHERE items.job_id = jobs.id AND items.status = 'pending') AS pending,
           jobs.created_at AS createdAt, jobs.updated_at AS updatedAt
    FROM photo_import_jobs jobs ORDER BY jobs.created_at DESC
  `).all() as Array<Omit<PhotoImportJob, "acknowledged"> & { acknowledged: number }>).map((row) => photoImportJobSchema.parse({ ...row, acknowledged: Boolean(row.acknowledged) }));

  return { tasks, projects, settings, history, achievements, photos, photoReflections, photoImportJobs };
}

export function readAppStateFromDatabase(database: DayflowDatabase): AppState {
  return { ...readDatabaseSnapshot(database.connection), version: database.version, validationErrors: [] };
}

export function validateDatabaseState(database: DayflowDatabase) {
  const integrity = database.connection.prepare("PRAGMA integrity_check").all() as { integrity_check: string }[];
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") throw new Error(`SQLite 完整性校验失败：${integrity.map((row) => row.integrity_check).join("；")}`);
  const foreignKeys = database.connection.prepare("PRAGMA foreign_key_check").all();
  if (foreignKeys.length) throw new Error("SQLite 外键校验失败");
  const snapshot = readDatabaseSnapshot(database.connection);
  return {
    valid: true as const,
    schemaVersion: database.schemaVersion,
    revision: database.revision,
    version: database.version,
    counts: {
      tasks: snapshot.tasks.length,
      projects: snapshot.projects.length,
      history: snapshot.history.length,
      achievements: snapshot.achievements.length,
      photos: snapshot.photos.length,
      photoReflections: snapshot.photoReflections.length,
      photoImportJobs: snapshot.photoImportJobs.length,
    },
  };
}
