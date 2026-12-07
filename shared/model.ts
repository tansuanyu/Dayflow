import { z } from "zod";

export const datePattern = /^\d{4}-\d{2}-\d{2}$/;
export function isIsoDate(value: string): boolean {
  if (!datePattern.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isIanaTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}

export const isoDate = z.string().regex(datePattern, "必须为 YYYY-MM-DD 日期").refine(isIsoDate, "日期不存在");

export const recurrenceSchema = z.object({
  type: z.enum(["daily", "weekly", "monthly"]),
  interval: z.number().int().min(1).max(365).default(1),
  startDate: isoDate,
  endDate: isoDate.nullable().default(null),
  weekdays: z.array(z.number().int().min(1).max(7)).default([]),
  monthDay: z.number().int().min(1).max(31).nullable().default(null),
  missedPolicy: z.enum(["carry", "merge", "on_date"]).optional(),
});

export const taskSchema = z.object({
  id: z.string().min(3),
  title: z.string().trim().min(1).max(160),
  description: z.string().max(4000).default(""),
  projectId: z.string().nullable().default(null),
  tags: z.array(z.string().trim().min(1).max(32)).default([]),
  priority: z.enum(["low", "medium", "high", "urgent"]).default("medium"),
  status: z.enum(["active", "completed", "archived"]).default("active"),
  completionKind: z.enum(["completed", "overcompleted"]).nullable().default(null),
  scheduledDate: isoDate.nullable().default(null),
  dueDate: isoDate.nullable().default(null),
  recurrence: recurrenceSchema.nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().nullable().default(null),
});

export const projectSchema = z.object({
  id: z.string().min(3),
  name: z.string().trim().min(1).max(80),
  description: z.string().max(1000).default(""),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  status: z.enum(["active", "archived"]).default("active"),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const achievementIconSchema = z.object({
  type: z.enum(["preset", "upload"]),
  value: z.string().trim().min(1).max(300),
});

export const achievementSchema = z.object({
  id: z.string().min(3),
  name: z.string().trim().min(1).max(100),
  condition: z.string().trim().min(1).max(1000),
  description: z.string().max(3000).default(""),
  experience: z.number().int().min(1).max(10000),
  icon: achievementIconSchema,
  imagePath: z.string().trim().max(300).nullable().default(null),
  status: z.enum(["locked", "achieved"]).default("locked"),
  achievedAt: z.string().datetime({ offset: true }).nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const photoSchema = z.object({
  id: z.string().min(3),
  name: z.string().trim().min(1).max(120),
  category: z.string().trim().max(80).default("未分类"),
  assetPath: z.string().trim().min(1).max(300),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
  byteSize: z.number().int().positive().max(64 * 1024 * 1024),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  capturedAt: z.string().datetime({ offset: true }).nullable().default(null),
  location: z.string().trim().max(300).default(""),
  latitude: z.number().min(-90).max(90).nullable().default(null),
  longitude: z.number().min(-180).max(180).nullable().default(null),
  metadataSource: z.enum(["none", "exif", "manual"]).default("none"),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});

export const photoReflectionSchema = z.object({
  id: z.string().min(3),
  photoId: z.string().min(3),
  kind: z.enum(["capture", "reflection"]),
  content: z.string().max(4000).default(""),
  reflectedAt: z.string().datetime({ offset: true }),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});

export const photoImportJobSchema = z.object({
  id: z.string().min(3),
  rootPath: z.string().min(1).max(1000),
  category: z.string().trim().max(80).default("未分类"),
  status: z.enum(["active", "paused", "completed"]),
  total: z.number().int().nonnegative(),
  imported: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  acknowledged: z.boolean().default(false),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});

export const historyEventSchema = z.object({
  id: z.string().min(3),
  taskId: z.string(),
  action: z.enum(["completed", "skipped", "reopened", "created", "updated", "archived", "deleted"]),
  occurrenceDate: isoDate.nullable().default(null),
  at: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export const tasksDocumentSchema = z.object({ schemaVersion: z.literal(1), tasks: z.array(taskSchema) });
export const projectsDocumentSchema = z.object({ schemaVersion: z.literal(1), projects: z.array(projectSchema) });
export const settingsDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  timezone: z.string().refine(isIanaTimezone, "必须为有效的 IANA 时区").default("Asia/Shanghai"),
  weekStartsOn: z.literal("monday").default("monday"),
  backupLimit: z.number().int().min(1).max(100).default(20),
  themeColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, "必须为 #RRGGBB 颜色").transform((value) => value.toLowerCase()).default("#167d72"),
  closeBehavior: z.enum(["ask", "tray", "quit"]).default("ask"),
  showLaunchCover: z.boolean().default(true),
  passwordPromptMode: z.enum(["app_start", "tray_restore"]).default("app_start"),
  coverBackgroundPath: z.string().trim().max(300).nullable().default(null),
  coverBackgroundMode: z.enum(["image", "wallpaper_engine"]).default("image"),
});
export const historyDocumentSchema = z.object({ schemaVersion: z.literal(1), events: z.array(historyEventSchema) });
export const achievementsDocumentSchema = z.object({ schemaVersion: z.literal(1), achievements: z.array(achievementSchema) });

export type Task = z.infer<typeof taskSchema>;
export type CompletionKind = NonNullable<Task["completionKind"]>;
export type OccurrenceOutcome = CompletionKind | "skipped" | null;
export type Project = z.infer<typeof projectSchema>;
export type Recurrence = z.infer<typeof recurrenceSchema>;
export type MissedPolicy = NonNullable<Recurrence["missedPolicy"]>;
export type HistoryEvent = z.infer<typeof historyEventSchema>;
export type Settings = z.infer<typeof settingsDocumentSchema>;
export type Achievement = z.infer<typeof achievementSchema>;
export type Photo = z.infer<typeof photoSchema>;
export type PhotoReflection = z.infer<typeof photoReflectionSchema>;
export type PhotoImportJob = z.infer<typeof photoImportJobSchema>;

export type AppState = {
  tasks: Task[];
  projects: Project[];
  settings: Settings;
  history: HistoryEvent[];
  achievements: Achievement[];
  photos: Photo[];
  photoReflections: PhotoReflection[];
  photoImportJobs: PhotoImportJob[];
  version: string;
  validationErrors: string[];
};

export type AchievementTier = {
  id: "sprout" | "explorer" | "advanced" | "excellent" | "master" | "legend";
  name: string;
  minLevel: number;
  color: string;
};

export type AchievementLevel = {
  level: number;
  totalExperience: number;
  currentThreshold: number;
  nextThreshold: number;
  experienceInLevel: number;
  experienceForNext: number;
  progress: number;
  tier: AchievementTier;
};

export type AchievementRarity = {
  id: "common" | "fine" | "rare" | "epic" | "legendary" | "mythic";
  name: string;
  minExperience: number;
  color: string;
};

export const achievementRarities: AchievementRarity[] = [
  { id: "common", name: "普通", minExperience: 1, color: "#7b8783" },
  { id: "fine", name: "精良", minExperience: 100, color: "#16806e" },
  { id: "rare", name: "稀有", minExperience: 200, color: "#2563eb" },
  { id: "epic", name: "史诗", minExperience: 300, color: "#7c3aed" },
  { id: "legendary", name: "传说", minExperience: 500, color: "#d97706" },
  { id: "mythic", name: "神话", minExperience: 1000, color: "#aa1414" },
];

export function achievementRarityForExperience(experience: number): AchievementRarity {
  const safeExperience = Math.max(1, Math.floor(experience));
  return [...achievementRarities].reverse().find((item) => safeExperience >= item.minExperience) ?? achievementRarities[0];
}

export type AchievementSort = "achievedAt" | "rarity";

function achievementTimeValue(value: string | null): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const time = Date.parse(value);
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

export function compareAchievements(a: Achievement, b: Achievement, sort: AchievementSort): number {
  if (sort === "rarity") {
    const rarityDifference = achievementRarityForExperience(b.experience).minExperience - achievementRarityForExperience(a.experience).minExperience;
    if (rarityDifference) return rarityDifference;
    const experienceDifference = b.experience - a.experience;
    if (experienceDifference) return experienceDifference;
  }
  const achievedDifference = achievementTimeValue(b.achievedAt) - achievementTimeValue(a.achievedAt);
  if (achievedDifference) return achievedDifference;
  return b.updatedAt.localeCompare(a.updatedAt);
}

export const achievementTiers: AchievementTier[] = [
  { id: "sprout", name: "新芽", minLevel: 1, color: "#167d72" },
  { id: "explorer", name: "探索者", minLevel: 5, color: "#2563eb" },
  { id: "advanced", name: "进阶者", minLevel: 10, color: "#7c3aed" },
  { id: "excellent", name: "卓越者", minLevel: 20, color: "#d97706" },
  { id: "master", name: "大师", minLevel: 35, color: "#dc3654" },
  { id: "legend", name: "传奇", minLevel: 50, color: "#b7791f" },
];

export function experienceThresholdForLevel(level: number): number {
  const safeLevel = Math.max(1, Math.floor(level));
  return 50 * safeLevel * (safeLevel - 1);
}

export function achievementLevelForExperience(totalExperience: number): AchievementLevel {
  const safeExperience = Math.max(0, Math.floor(totalExperience));
  const level = Math.max(1, Math.floor((1 + Math.sqrt(1 + 0.08 * safeExperience)) / 2));
  const currentThreshold = experienceThresholdForLevel(level);
  const nextThreshold = experienceThresholdForLevel(level + 1);
  const experienceInLevel = safeExperience - currentThreshold;
  const experienceForNext = nextThreshold - currentThreshold;
  const tier = [...achievementTiers].reverse().find((item) => level >= item.minLevel) ?? achievementTiers[0];
  return {
    level,
    totalExperience: safeExperience,
    currentThreshold,
    nextThreshold,
    experienceInLevel,
    experienceForNext,
    progress: Math.min(100, Math.round(experienceInLevel / experienceForNext * 100)),
    tier,
  };
}

export type RecurrenceProgress = {
  startDate: string;
  throughDate: string;
  expected: number;
  completed: number;
  skipped: number;
  pending: number;
  rate: number;
};

export type RecurrenceBacklog = {
  taskId: string;
  policy: MissedPolicy;
  pendingDates: string[];
  actionableDates: string[];
  oldestDate: string;
  latestDate: string;
};

export type RecurrenceBacklogItem = {
  task: Task;
  backlog: RecurrenceBacklog;
};

export type ProjectProgress = {
  deliverableTotal: number;
  deliverableCompleted: number;
  deliverableRate: number | null;
  recurringTasks: number;
  recurringExpected: number;
  recurringCompleted: number;
  recurringSkipped: number;
  recurringPending: number;
  recurringRate: number | null;
  recurringWindowStart: string;
  throughDate: string;
};

export function parseDate(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

export function formatDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function addDays(value: string, days: number): string {
  const date = parseDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return formatDate(date);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((parseDate(to).getTime() - parseDate(from).getTime()) / 86_400_000);
}

export function occursOn(task: Task, date: string): boolean {
  const rule = task.recurrence;
  if (!rule || task.status !== "active" || date < rule.startDate || (rule.endDate && date > rule.endDate)) return false;
  const distance = daysBetween(rule.startDate, date);
  if (distance < 0) return false;
  if (rule.type === "daily") return distance % rule.interval === 0;
  if (rule.type === "weekly") {
    const weekDistance = Math.floor(distance / 7);
    const weekday = parseDate(date).getUTCDay() || 7;
    const weekdays = rule.weekdays.length ? rule.weekdays : [parseDate(rule.startDate).getUTCDay() || 7];
    return weekDistance % rule.interval === 0 && weekdays.includes(weekday);
  }
  const dateValue = parseDate(date);
  const start = parseDate(rule.startDate);
  const monthDistance = (dateValue.getUTCFullYear() - start.getUTCFullYear()) * 12 + dateValue.getUTCMonth() - start.getUTCMonth();
  if (monthDistance < 0 || monthDistance % rule.interval !== 0) return false;
  const desired = rule.monthDay ?? start.getUTCDate();
  const lastDay = new Date(Date.UTC(dateValue.getUTCFullYear(), dateValue.getUTCMonth() + 1, 0)).getUTCDate();
  return dateValue.getUTCDate() === Math.min(desired, lastDay);
}

export function defaultMissedPolicyFor(type: Recurrence["type"]): MissedPolicy {
  return type === "daily" ? "merge" : "carry";
}

export function missedPolicyFor(recurrence: Recurrence): MissedPolicy {
  return recurrence.missedPolicy ?? defaultMissedPolicyFor(recurrence.type);
}

export function occurrenceOutcome(history: HistoryEvent[], taskId: string, date: string) {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const event = history[index];
    if (event.taskId !== taskId || event.occurrenceDate !== date) continue;
    if (event.action === "reopened") return null;
    if (event.action === "skipped") return "skipped";
    if (event.action === "completed") return event.details?.completionKind === "overcompleted" ? "overcompleted" : "completed";
    return null;
  }
  return null;
}

function occurrenceOutcomesForTask(history: HistoryEvent[], taskId: string): Map<string, OccurrenceOutcome> {
  const outcomes = new Map<string, OccurrenceOutcome>();
  for (const event of history) {
    if (event.taskId !== taskId || !event.occurrenceDate) continue;
    if (event.action === "reopened") outcomes.set(event.occurrenceDate, null);
    else if (event.action === "skipped") outcomes.set(event.occurrenceDate, "skipped");
    else if (event.action === "completed") outcomes.set(event.occurrenceDate, event.details?.completionKind === "overcompleted" ? "overcompleted" : "completed");
  }
  return outcomes;
}

export function recurrenceBacklogFor(task: Task, history: HistoryEvent[], today: string): RecurrenceBacklog | null {
  if (!task.recurrence || task.status !== "active") return null;
  const policy = missedPolicyFor(task.recurrence);
  if (policy === "on_date") return null;
  const throughDate = task.recurrence.endDate && task.recurrence.endDate < today
    ? task.recurrence.endDate
    : addDays(today, -1);
  const pendingDates: string[] = [];
  const outcomes = occurrenceOutcomesForTask(history, task.id);
  if (throughDate >= task.recurrence.startDate) {
    for (let date = task.recurrence.startDate; date <= throughDate; date = addDays(date, 1)) {
      if (occursOn(task, date) && (outcomes.get(date) ?? null) === null) pendingDates.push(date);
    }
  }
  if (!pendingDates.length) return null;
  const latestDate = pendingDates.at(-1)!;
  return {
    taskId: task.id,
    policy,
    pendingDates,
    actionableDates: policy === "merge" ? [latestDate] : pendingDates,
    oldestDate: pendingDates[0],
    latestDate,
  };
}

export function recurrenceBacklogItemsFor(tasks: Task[], history: HistoryEvent[], today: string): RecurrenceBacklogItem[] {
  return tasks.flatMap((task) => {
    const backlog = recurrenceBacklogFor(task, history, today);
    return backlog ? [{ task, backlog }] : [];
  });
}

export function taskNeedsAttentionOn(task: Task, history: HistoryEvent[], date: string): boolean {
  if (task.status !== "active") return false;
  return taskAppearsOn(task, date, date) || recurrenceBacklogFor(task, history, date) !== null;
}

export function isCompletedOutcome(outcome: OccurrenceOutcome): outcome is CompletionKind {
  return outcome === "completed" || outcome === "overcompleted";
}

export function taskCompletionKind(task: Task): CompletionKind | null {
  if (task.status !== "completed") return null;
  return task.completionKind === "overcompleted" ? "overcompleted" : "completed";
}

export const NO_PROJECT_FILTER = "__no_project__";

export function taskMatchesProjectFilter(task: Task, projectFilter: string): boolean {
  if (!projectFilter) return true;
  if (projectFilter === NO_PROJECT_FILTER) return task.projectId === null;
  return task.projectId === projectFilter;
}

export function completionNoteFor(task: Task, history: HistoryEvent[], date: string): string | null {
  let completedEvent: HistoryEvent | undefined;
  if (task.recurrence) {
    for (let index = history.length - 1; index >= 0; index -= 1) {
      const event = history[index];
      if (event.taskId === task.id && event.occurrenceDate === date) {
        if (event.action === "completed") completedEvent = event;
        break;
      }
    }
  } else if (task.status === "completed") {
    for (let index = history.length - 1; index >= 0; index -= 1) {
      const event = history[index];
      if (event.taskId === task.id && event.action === "completed" && event.occurrenceDate === null) {
        completedEvent = event;
        break;
      }
    }
  }
  const note = completedEvent?.details?.completionNote;
  return typeof note === "string" && note.trim() ? note : null;
}

export function recurrenceProgressFor(task: Task, history: HistoryEvent[], today: string): RecurrenceProgress | null {
  if (!task.recurrence) return null;
  const startDate = task.recurrence.startDate;
  const throughDate = task.recurrence.endDate && task.recurrence.endDate < today ? task.recurrence.endDate : today;
  let expected = 0;
  let completed = 0;
  let skipped = 0;
  const outcomes = occurrenceOutcomesForTask(history, task.id);
  if (throughDate >= startDate) {
    const activeTask = task.status === "active" ? task : { ...task, status: "active" as const };
    for (let date = startDate; date <= throughDate; date = addDays(date, 1)) {
      if (!occursOn(activeTask, date)) continue;
      expected += 1;
      const outcome = outcomes.get(date) ?? null;
      if (isCompletedOutcome(outcome)) completed += 1;
      else if (outcome === "skipped") skipped += 1;
    }
  }
  return {
    startDate,
    throughDate,
    expected,
    completed,
    skipped,
    pending: expected - completed - skipped,
    rate: expected ? Math.round(completed / expected * 100) : 0,
  };
}

export function projectProgressFor(tasks: Task[], history: HistoryEvent[], today: string, windowDays = 30): ProjectProgress {
  const visibleTasks = tasks.filter((task) => task.status !== "archived");
  const deliverables = visibleTasks.filter((task) => !task.recurrence);
  const recurring = visibleTasks.filter((task) => task.recurrence);
  const deliverableCompleted = deliverables.filter((task) => taskCompletionKind(task) !== null).length;
  const recurringWindowStart = addDays(today, -(Math.max(1, Math.floor(windowDays)) - 1));
  let recurringExpected = 0;
  let recurringCompleted = 0;
  let recurringSkipped = 0;
  const outcomesByTask = new Map(recurring.map((task) => [task.id, occurrenceOutcomesForTask(history, task.id)]));

  for (const task of recurring) {
    const startDate = task.recurrence!.startDate > recurringWindowStart ? task.recurrence!.startDate : recurringWindowStart;
    const throughDate = task.recurrence!.endDate && task.recurrence!.endDate < today ? task.recurrence!.endDate : today;
    if (throughDate < startDate) continue;
    const activeTask = task.status === "active" ? task : { ...task, status: "active" as const };
    for (let date = startDate; date <= throughDate; date = addDays(date, 1)) {
      if (!occursOn(activeTask, date)) continue;
      recurringExpected += 1;
      const outcome = outcomesByTask.get(task.id)?.get(date) ?? null;
      if (isCompletedOutcome(outcome)) recurringCompleted += 1;
      else if (outcome === "skipped") recurringSkipped += 1;
    }
  }

  return {
    deliverableTotal: deliverables.length,
    deliverableCompleted,
    deliverableRate: deliverables.length ? Math.round(deliverableCompleted / deliverables.length * 100) : null,
    recurringTasks: recurring.length,
    recurringExpected,
    recurringCompleted,
    recurringSkipped,
    recurringPending: recurringExpected - recurringCompleted - recurringSkipped,
    recurringRate: recurringExpected ? Math.round(recurringCompleted / recurringExpected * 100) : null,
    recurringWindowStart,
    throughDate: today,
  };
}

function timestampDateInTimezone(value: string, timezone: string): string | null {
  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(timestamp);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function completionTimestampFor(task: Task, history: HistoryEvent[], date: string): string {
  if (!task.recurrence) return task.completedAt ?? "";
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const event = history[index];
    if (event.taskId === task.id && event.occurrenceDate === date) return event.at;
  }
  return "";
}

export function completedTasksForDate(tasks: Task[], history: HistoryEvent[], date: string, timezone = "Asia/Shanghai"): Task[] {
  return tasks
    .filter((task) => {
      if (task.recurrence) return isCompletedOutcome(occurrenceOutcome(history, task.id, date));
      return taskCompletionKind(task) !== null
        && Boolean(task.completedAt)
        && timestampDateInTimezone(task.completedAt!, timezone) === date;
    })
    .sort((a, b) => completionTimestampFor(b, history, date).localeCompare(completionTimestampFor(a, history, date)));
}

export function completedCountForDate(tasks: Task[], history: HistoryEvent[], date: string, timezone = "Asia/Shanghai"): number {
  return completedTasksForDate(tasks, history, date, timezone).length;
}

export function taskAppearsOn(task: Task, date: string, today = date): boolean {
  if (task.status === "archived") return false;
  if (task.recurrence) return occursOn(task, date);
  if (task.status === "active" && task.dueDate) {
    const visibleFrom = task.scheduledDate ?? today;
    if (visibleFrom <= task.dueDate) return date >= visibleFrom && date <= task.dueDate;
  }
  return task.scheduledDate === date || task.dueDate === date;
}

export function taskIsOverdue(task: Task, today: string): boolean {
  if (task.status !== "active" || task.recurrence) return false;
  if (task.dueDate) return task.dueDate < today;
  return Boolean(task.scheduledDate && task.scheduledDate < today);
}

export const taskPriorityRank: Record<Task["priority"], number> = { urgent: 0, high: 1, medium: 2, low: 3 };

export function sortTasksByDueAndPriority(tasks: Task[]): Task[] {
  const sortKey = (task: Task) => task.dueDate || task.scheduledDate || "9999-12-31";
  return [...tasks].sort((left, right) => sortKey(left).localeCompare(sortKey(right)) || taskPriorityRank[left.priority] - taskPriorityRank[right.priority] || left.title.localeCompare(right.title, "zh-CN"));
}

export function todayInTimezone(timezone = "Asia/Shanghai"): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
