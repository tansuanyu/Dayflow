export type DatabaseMigration = Readonly<{
  version: number;
  name: string;
  sql: string;
}>;

const initialSchema = `
CREATE TABLE app_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  migrated_from_yaml_version TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

INSERT INTO app_meta (id) VALUES (1);

CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  timezone TEXT NOT NULL,
  week_starts_on TEXT NOT NULL CHECK (week_starts_on = 'monday'),
  backup_limit INTEGER NOT NULL CHECK (backup_limit BETWEEN 1 AND 100),
  theme_color TEXT NOT NULL CHECK (length(theme_color) = 7 AND substr(theme_color, 1, 1) = '#'),
  close_behavior TEXT NOT NULL CHECK (close_behavior IN ('ask', 'tray', 'quit')),
  cover_background_path TEXT,
  cover_background_mode TEXT NOT NULL CHECK (cover_background_mode IN ('image', 'wallpaper_engine')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

INSERT INTO settings (
  id,
  timezone,
  week_starts_on,
  backup_limit,
  theme_color,
  close_behavior,
  cover_background_path,
  cover_background_mode
) VALUES (1, 'Asia/Shanghai', 'monday', 20, '#167d72', 'ask', NULL, 'image');

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  color TEXT NOT NULL CHECK (length(color) = 7 AND substr(color, 1, 1) = '#'),
  status TEXT NOT NULL CHECK (status IN ('active', 'archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  project_id TEXT REFERENCES projects(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  priority TEXT NOT NULL CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  status TEXT NOT NULL CHECK (status IN ('active', 'completed', 'archived')),
  scheduled_date TEXT CHECK (scheduled_date IS NULL OR length(scheduled_date) = 10),
  due_date TEXT CHECK (due_date IS NULL OR length(due_date) = 10),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
) STRICT;

CREATE INDEX tasks_project_id_idx ON tasks(project_id);
CREATE INDEX tasks_status_scheduled_date_idx ON tasks(status, scheduled_date);
CREATE INDEX tasks_status_due_date_idx ON tasks(status, due_date);

CREATE TABLE task_tags (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON UPDATE CASCADE ON DELETE CASCADE,
  tag TEXT NOT NULL CHECK (length(trim(tag)) BETWEEN 1 AND 32),
  PRIMARY KEY (task_id, tag)
) STRICT, WITHOUT ROWID;

CREATE INDEX task_tags_tag_idx ON task_tags(tag);

CREATE TABLE recurrence_rules (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON UPDATE CASCADE ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('daily', 'weekly', 'monthly')),
  interval INTEGER NOT NULL CHECK (interval BETWEEN 1 AND 365),
  start_date TEXT NOT NULL CHECK (length(start_date) = 10),
  end_date TEXT CHECK (end_date IS NULL OR (length(end_date) = 10 AND end_date >= start_date)),
  month_day INTEGER CHECK (month_day IS NULL OR month_day BETWEEN 1 AND 31),
  missed_policy TEXT CHECK (missed_policy IS NULL OR missed_policy IN ('carry', 'merge', 'on_date'))
) STRICT;

CREATE TABLE recurrence_weekdays (
  task_id TEXT NOT NULL REFERENCES recurrence_rules(task_id) ON UPDATE CASCADE ON DELETE CASCADE,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  PRIMARY KEY (task_id, weekday)
) STRICT, WITHOUT ROWID;

CREATE TABLE history_events (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('completed', 'skipped', 'reopened', 'created', 'updated', 'archived', 'deleted')),
  occurrence_date TEXT CHECK (occurrence_date IS NULL OR length(occurrence_date) = 10),
  at TEXT NOT NULL,
  details_json TEXT CHECK (details_json IS NULL OR json_valid(details_json))
) STRICT;

CREATE INDEX history_events_task_occurrence_idx ON history_events(task_id, occurrence_date, at);
CREATE INDEX history_events_at_idx ON history_events(at);

CREATE TABLE achievements (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  condition TEXT NOT NULL CHECK (length(trim(condition)) BETWEEN 1 AND 1000),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 3000),
  experience INTEGER NOT NULL CHECK (experience BETWEEN 1 AND 10000),
  icon_type TEXT NOT NULL CHECK (icon_type IN ('preset', 'upload')),
  icon_value TEXT NOT NULL CHECK (length(trim(icon_value)) BETWEEN 1 AND 300),
  image_path TEXT,
  status TEXT NOT NULL CHECK (status IN ('locked', 'achieved')),
  achieved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (status = 'locked' AND achieved_at IS NULL)
    OR (status = 'achieved' AND achieved_at IS NOT NULL)
  )
) STRICT;

CREATE INDEX achievements_status_achieved_at_idx ON achievements(status, achieved_at);

CREATE TRIGGER recurrence_rules_reject_completed_task
BEFORE INSERT ON recurrence_rules
WHEN (SELECT status FROM tasks WHERE id = NEW.task_id) = 'completed'
BEGIN
  SELECT RAISE(ABORT, '周期任务不能整体标记为完成');
END;

CREATE TRIGGER tasks_reject_completed_recurrence
BEFORE UPDATE OF status ON tasks
WHEN NEW.status = 'completed'
  AND EXISTS (SELECT 1 FROM recurrence_rules WHERE task_id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, '周期任务不能整体标记为完成');
END;

CREATE TRIGGER history_events_reject_update
BEFORE UPDATE ON history_events
BEGIN
  SELECT RAISE(ABORT, '历史事件只能追加');
END;

CREATE TRIGGER history_events_reject_delete
BEFORE DELETE ON history_events
BEGIN
  SELECT RAISE(ABORT, '历史事件只能追加');
END;
`;

export const dayflowMigrations: readonly DatabaseMigration[] = [
  { version: 1, name: "initial_core_schema", sql: initialSchema },
  {
    version: 2,
    name: "preserve_document_order",
    sql: `
      ALTER TABLE projects ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
      UPDATE projects SET position = rowid - 1;
      CREATE INDEX projects_position_idx ON projects(position);

      ALTER TABLE tasks ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
      UPDATE tasks SET position = rowid - 1;
      CREATE INDEX tasks_position_idx ON tasks(position);

      ALTER TABLE task_tags ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
      UPDATE task_tags AS target
        SET position = (
          SELECT COUNT(*) - 1 FROM task_tags AS source
          WHERE source.task_id = target.task_id AND source.tag <= target.tag
        );

      ALTER TABLE history_events ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
      UPDATE history_events SET position = rowid - 1;
      CREATE INDEX history_events_position_idx ON history_events(position);

      ALTER TABLE achievements ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
      UPDATE achievements SET position = rowid - 1;
      CREATE INDEX achievements_position_idx ON achievements(position);
    `,
  },
  {
    version: 3,
    name: "preserve_repeated_task_metadata",
    sql: `
      CREATE TABLE task_tags_next (
        task_id TEXT NOT NULL REFERENCES tasks(id) ON UPDATE CASCADE ON DELETE CASCADE,
        tag TEXT NOT NULL CHECK (length(trim(tag)) BETWEEN 1 AND 32),
        position INTEGER NOT NULL CHECK (position >= 0),
        PRIMARY KEY (task_id, position)
      ) STRICT, WITHOUT ROWID;
      INSERT INTO task_tags_next (task_id, tag, position)
        SELECT task_id, tag, position FROM task_tags;
      DROP TABLE task_tags;
      ALTER TABLE task_tags_next RENAME TO task_tags;
      CREATE INDEX task_tags_tag_idx ON task_tags(tag);

      CREATE TABLE recurrence_weekdays_next (
        task_id TEXT NOT NULL REFERENCES recurrence_rules(task_id) ON UPDATE CASCADE ON DELETE CASCADE,
        weekday INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7),
        position INTEGER NOT NULL CHECK (position >= 0),
        PRIMARY KEY (task_id, position)
      ) STRICT, WITHOUT ROWID;
      INSERT INTO recurrence_weekdays_next (task_id, weekday, position)
        SELECT task_id, weekday, weekday - 1 FROM recurrence_weekdays;
      DROP TABLE recurrence_weekdays;
      ALTER TABLE recurrence_weekdays_next RENAME TO recurrence_weekdays;
      CREATE INDEX recurrence_weekdays_value_idx ON recurrence_weekdays(task_id, weekday);
    `,
  },
  {
    version: 4,
    name: "photo_archive_and_reflections",
    sql: `
      CREATE TABLE photos (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
        category TEXT NOT NULL DEFAULT '未分类' CHECK (length(category) <= 80),
        asset_path TEXT NOT NULL UNIQUE CHECK (asset_path GLOB 'uploads/photos/*'),
        sha256 TEXT NOT NULL UNIQUE CHECK (length(sha256) = 64),
        mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
        byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 67108864),
        width INTEGER NOT NULL CHECK (width > 0),
        height INTEGER NOT NULL CHECK (height > 0),
        captured_at TEXT,
        location TEXT NOT NULL DEFAULT '' CHECK (length(location) <= 300),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        position INTEGER NOT NULL CHECK (position >= 0)
      ) STRICT;

      CREATE INDEX photos_category_position_idx ON photos(category, position);
      CREATE INDEX photos_captured_at_idx ON photos(captured_at DESC);

      CREATE TABLE photo_reflections (
        id TEXT PRIMARY KEY,
        photo_id TEXT NOT NULL REFERENCES photos(id) ON UPDATE CASCADE ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('capture', 'reflection')),
        content TEXT NOT NULL DEFAULT '' CHECK (length(content) <= 4000),
        reflected_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        position INTEGER NOT NULL CHECK (position >= 0)
      ) STRICT;

      CREATE INDEX photo_reflections_photo_time_idx ON photo_reflections(photo_id, reflected_at, position);
      CREATE UNIQUE INDEX photo_reflections_one_capture_idx ON photo_reflections(photo_id) WHERE kind = 'capture';
    `,
  },
  {
    version: 5,
    name: "photo_exif_and_resumable_imports",
    sql: `
      ALTER TABLE photos ADD COLUMN latitude REAL CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90);
      ALTER TABLE photos ADD COLUMN longitude REAL CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180);
      ALTER TABLE photos ADD COLUMN metadata_source TEXT NOT NULL DEFAULT 'none' CHECK (metadata_source IN ('none', 'exif', 'manual'));
      ALTER TABLE photo_reflections ADD COLUMN updated_at TEXT;
      UPDATE photo_reflections SET updated_at = created_at;

      CREATE TABLE photo_import_jobs (
        id TEXT PRIMARY KEY,
        root_path TEXT NOT NULL CHECK (length(root_path) BETWEEN 1 AND 1000),
        category TEXT NOT NULL DEFAULT '未分类' CHECK (length(category) <= 80),
        status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'completed')),
        total INTEGER NOT NULL CHECK (total >= 0),
        imported INTEGER NOT NULL DEFAULT 0 CHECK (imported >= 0),
        skipped INTEGER NOT NULL DEFAULT 0 CHECK (skipped >= 0),
        failed INTEGER NOT NULL DEFAULT 0 CHECK (failed >= 0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE photo_import_items (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES photo_import_jobs(id) ON UPDATE CASCADE ON DELETE CASCADE,
        source_path TEXT NOT NULL CHECK (length(source_path) BETWEEN 1 AND 1200),
        source_name TEXT NOT NULL CHECK (length(source_name) BETWEEN 1 AND 300),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'imported', 'skipped', 'failed')),
        error TEXT CHECK (error IS NULL OR length(error) <= 1000),
        position INTEGER NOT NULL CHECK (position >= 0)
      ) STRICT;
      CREATE UNIQUE INDEX photo_import_items_job_path_idx ON photo_import_items(job_id, source_path);
      CREATE INDEX photo_import_items_next_idx ON photo_import_items(job_id, status, position);
      CREATE INDEX photo_import_jobs_status_updated_idx ON photo_import_jobs(status, updated_at);
    `,
  },
  {
    version: 6,
    name: "task_completion_kind",
    sql: `
      ALTER TABLE tasks ADD COLUMN completion_kind TEXT
        CHECK (completion_kind IS NULL OR completion_kind IN ('completed', 'overcompleted'));
      UPDATE tasks SET completion_kind = 'completed' WHERE status = 'completed';
    `,
  },
  {
    version: 7,
    name: "launch_security_and_photo_import_acknowledgement",
    sql: `
      ALTER TABLE settings ADD COLUMN show_launch_cover INTEGER NOT NULL DEFAULT 1
        CHECK (show_launch_cover IN (0, 1));
      ALTER TABLE settings ADD COLUMN password_prompt_mode TEXT NOT NULL DEFAULT 'app_start'
        CHECK (password_prompt_mode IN ('app_start', 'tray_restore'));
      ALTER TABLE photo_import_jobs ADD COLUMN acknowledged INTEGER NOT NULL DEFAULT 0
        CHECK (acknowledged IN (0, 1));
    `,
  },
];
