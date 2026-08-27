import { isDeepStrictEqual } from "node:util";
import type { DatabaseSync } from "node:sqlite";
import { readValidatedDataDirectory, type DayflowDocuments } from "../store";
import type { DayflowDatabase } from "./database";
import { readDatabaseSnapshot, validateDatabaseState } from "./state";

function assertDatabaseReadyForImport(connection: DatabaseSync, yamlVersion: string): "import" | "already_imported" {
  const meta = connection.prepare("SELECT revision, migrated_from_yaml_version AS yamlVersion FROM app_meta WHERE id = 1").get() as { revision: number; yamlVersion: string | null };
  if (meta.yamlVersion === yamlVersion) return "already_imported";
  if (meta.yamlVersion) throw new Error(`数据库已经从另一版本 YAML 迁移：${meta.yamlVersion}`);
  const counts = connection.prepare(`
    SELECT
      (SELECT COUNT(*) FROM tasks) AS tasks,
      (SELECT COUNT(*) FROM projects) AS projects,
      (SELECT COUNT(*) FROM history_events) AS history,
      (SELECT COUNT(*) FROM achievements) AS achievements
  `).get() as Record<string, number>;
  if (meta.revision !== 0 || Object.values(counts).some((count) => count !== 0)) throw new Error("目标数据库不是空数据库，不能执行 YAML 初始迁移");
  return "import";
}

function insertDocuments(connection: DatabaseSync, documents: DayflowDocuments, yamlVersion: string) {
  connection.prepare(`
    UPDATE settings SET timezone = ?, week_starts_on = ?, backup_limit = ?, theme_color = ?, close_behavior = ?,
      show_launch_cover = ?, password_prompt_mode = ?, cover_background_path = ?, cover_background_mode = ?,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE id = 1
  `).run(
    documents.settings.timezone,
    documents.settings.weekStartsOn,
    documents.settings.backupLimit,
    documents.settings.themeColor,
    documents.settings.closeBehavior,
    documents.settings.showLaunchCover ? 1 : 0,
    documents.settings.passwordPromptMode,
    documents.settings.coverBackgroundPath,
    documents.settings.coverBackgroundMode,
  );

  const insertProject = connection.prepare(`
    INSERT INTO projects (id, name, description, color, status, created_at, updated_at, position)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  documents.projects.projects.forEach((project, position) => insertProject.run(
    project.id, project.name, project.description, project.color, project.status, project.createdAt, project.updatedAt, position,
  ));

  const insertTask = connection.prepare(`
    INSERT INTO tasks (id, title, description, project_id, priority, status, completion_kind, scheduled_date, due_date, created_at, updated_at, completed_at, position)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertTag = connection.prepare("INSERT INTO task_tags (task_id, tag, position) VALUES (?, ?, ?)");
  const insertRecurrence = connection.prepare(`
    INSERT INTO recurrence_rules (task_id, type, interval, start_date, end_date, month_day, missed_policy)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertWeekday = connection.prepare("INSERT INTO recurrence_weekdays (task_id, weekday, position) VALUES (?, ?, ?)");
  documents.tasks.tasks.forEach((task, position) => {
    insertTask.run(task.id, task.title, task.description, task.projectId, task.priority, task.status, task.completionKind, task.scheduledDate, task.dueDate, task.createdAt, task.updatedAt, task.completedAt, position);
    task.tags.forEach((tag, tagPosition) => insertTag.run(task.id, tag, tagPosition));
    if (task.recurrence) {
      insertRecurrence.run(task.id, task.recurrence.type, task.recurrence.interval, task.recurrence.startDate, task.recurrence.endDate, task.recurrence.monthDay, task.recurrence.missedPolicy ?? null);
      task.recurrence.weekdays.forEach((weekday, weekdayPosition) => insertWeekday.run(task.id, weekday, weekdayPosition));
    }
  });

  const insertHistory = connection.prepare(`
    INSERT INTO history_events (id, task_id, action, occurrence_date, at, details_json, position)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  documents.history.events.forEach((event, position) => insertHistory.run(
    event.id, event.taskId, event.action, event.occurrenceDate, event.at, event.details ? JSON.stringify(event.details) : null, position,
  ));

  const insertAchievement = connection.prepare(`
    INSERT INTO achievements (id, name, condition, description, experience, icon_type, icon_value, image_path, status, achieved_at, created_at, updated_at, position)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  documents.achievements.achievements.forEach((achievement, position) => insertAchievement.run(
    achievement.id, achievement.name, achievement.condition, achievement.description, achievement.experience,
    achievement.icon.type, achievement.icon.value, achievement.imagePath, achievement.status, achievement.achievedAt,
    achievement.createdAt, achievement.updatedAt, position,
  ));

  connection.prepare("UPDATE app_meta SET migrated_from_yaml_version = ? WHERE id = 1").run(yamlVersion);
}

function expectedSnapshot(documents: DayflowDocuments) {
  return {
    tasks: documents.tasks.tasks,
    projects: documents.projects.projects,
    settings: documents.settings,
    history: documents.history.events,
    achievements: documents.achievements.achievements,
    photos: [],
    photoReflections: [],
    photoImportJobs: [],
  };
}

export async function importYamlDirectoryToDatabase(yamlDirectory: string, database: DayflowDatabase) {
  const { documents, version: yamlVersion } = await readValidatedDataDirectory(yamlDirectory);
  const readiness = assertDatabaseReadyForImport(database.connection, yamlVersion);
  if (readiness === "already_imported") return { status: readiness, yamlVersion, ...validateDatabaseState(database) };
  database.write(0, (connection) => {
    insertDocuments(connection, documents, yamlVersion);
    const imported = readDatabaseSnapshot(connection);
    if (!isDeepStrictEqual(imported, expectedSnapshot(documents))) throw new Error("YAML 迁移对账失败，已回滚数据库事务");
  });
  return { status: "imported" as const, yamlVersion, ...validateDatabaseState(database) };
}
