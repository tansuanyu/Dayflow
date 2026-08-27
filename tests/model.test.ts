import test from "node:test";
import assert from "node:assert/strict";
import { Achievement, achievementLevelForExperience, achievementRarityForExperience, compareAchievements, completedCountForDate, completedTasksForDate, completionNoteFor, defaultMissedPolicyFor, experienceThresholdForLevel, HistoryEvent, isoDate, missedPolicyFor, NO_PROJECT_FILTER, occurrenceOutcome, occursOn, projectProgressFor, recurrenceBacklogFor, recurrenceBacklogItemsFor, recurrenceProgressFor, settingsDocumentSchema, taskAppearsOn, taskCompletionKind, taskIsOverdue, taskMatchesProjectFilter, taskNeedsAttentionOn, Task } from "../shared/model";

const base: Task = {
  id: "task_test",
  title: "测试任务",
  description: "",
  projectId: null,
  tags: [],
  priority: "medium",
  status: "active",
  completionKind: null,
  scheduledDate: null,
  dueDate: null,
  recurrence: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  completedAt: null,
};

test("project filter can select only tasks without a project", () => {
  const assigned = { ...base, id: "task_assigned", projectId: "project_alpha" };
  assert.equal(taskMatchesProjectFilter(base, NO_PROJECT_FILTER), true);
  assert.equal(taskMatchesProjectFilter(assigned, NO_PROJECT_FILTER), false);
  assert.equal(taskMatchesProjectFilter(assigned, "project_alpha"), true);
  assert.equal(taskMatchesProjectFilter(base, ""), true);
});

test("设置文件兼容旧数据并支持启动封面背景路径", () => {
  const defaults = settingsDocumentSchema.parse({ schemaVersion: 1 });
  assert.equal(defaults.timezone, "Asia/Shanghai");
  assert.equal(defaults.showLaunchCover, true);
  assert.equal(defaults.passwordPromptMode, "app_start");
  const legacy = settingsDocumentSchema.parse({ schemaVersion: 1, timezone: "Asia/Hong_Kong", weekStartsOn: "monday", backupLimit: 20 });
  assert.equal(legacy.coverBackgroundPath, null);
  assert.equal(legacy.coverBackgroundMode, "image");
  assert.equal(legacy.showLaunchCover, true);
  const customized = settingsDocumentSchema.parse({ ...legacy, coverBackgroundPath: "uploads/cover/background-example.webp" });
  assert.equal(customized.coverBackgroundPath, "uploads/cover/background-example.webp");
});

test("日期和时区校验拒绝格式正确但实际无效的值", () => {
  assert.throws(() => isoDate.parse("2026-02-30"));
  assert.throws(() => settingsDocumentSchema.parse({ schemaVersion: 1, timezone: "Mars/Olympus", weekStartsOn: "monday", backupLimit: 20 }));
});

test("每日任务支持每隔 N 天", () => {
  const task = { ...base, recurrence: { type: "daily" as const, interval: 2, startDate: "2026-07-01", endDate: null, weekdays: [], monthDay: null } };
  assert.equal(occursOn(task, "2026-07-01"), true);
  assert.equal(occursOn(task, "2026-07-02"), false);
  assert.equal(occursOn(task, "2026-07-03"), true);
});

test("每周任务支持指定星期与间隔", () => {
  const task = { ...base, recurrence: { type: "weekly" as const, interval: 2, startDate: "2026-07-06", endDate: null, weekdays: [1, 5], monthDay: null } };
  assert.equal(occursOn(task, "2026-07-06"), true);
  assert.equal(occursOn(task, "2026-07-10"), true);
  assert.equal(occursOn(task, "2026-07-13"), false);
  assert.equal(occursOn(task, "2026-07-20"), true);
});

test("每月 31 日在短月份落到最后一天", () => {
  const task = { ...base, recurrence: { type: "monthly" as const, interval: 1, startDate: "2026-01-31", endDate: null, weekdays: [], monthDay: 31 } };
  assert.equal(occursOn(task, "2026-02-28"), true);
  assert.equal(occursOn(task, "2026-04-30"), true);
  assert.equal(occursOn(task, "2026-04-29"), false);
});

test("周期结束日期包含当天", () => {
  const task = { ...base, recurrence: { type: "daily" as const, interval: 1, startDate: "2026-07-01", endDate: "2026-07-03", weekdays: [], monthDay: null } };
  assert.equal(occursOn(task, "2026-07-03"), true);
  assert.equal(occursOn(task, "2026-07-04"), false);
});

test("周期遗漏策略按频率提供默认值并允许显式覆盖", () => {
  assert.equal(defaultMissedPolicyFor("daily"), "merge");
  assert.equal(defaultMissedPolicyFor("weekly"), "carry");
  assert.equal(defaultMissedPolicyFor("monthly"), "carry");
  assert.equal(missedPolicyFor({ type: "monthly", interval: 1, startDate: "2026-07-01", endDate: null, weekdays: [], monthDay: 1, missedPolicy: "on_date" }), "on_date");
});

test("每月遗漏实例会持续提醒直到完成或跳过", () => {
  const task: Task = { ...base, id: "task_monthly_backlog", recurrence: { type: "monthly", interval: 1, startDate: "2026-07-01", endDate: null, weekdays: [], monthDay: 1 } };
  assert.deepEqual(recurrenceBacklogFor(task, [], "2026-08-03")?.pendingDates, ["2026-07-01", "2026-08-01"]);
  const history: HistoryEvent[] = [
    { id: "evt_month_done", taskId: task.id, action: "completed", occurrenceDate: "2026-07-01", at: "2026-08-03T01:00:00.000Z" },
    { id: "evt_month_skip", taskId: task.id, action: "skipped", occurrenceDate: "2026-08-01", at: "2026-08-03T01:01:00.000Z" },
  ];
  assert.equal(recurrenceBacklogFor(task, history, "2026-08-03"), null);
});

test("合并提醒只把最近一次遗漏设为可处理实例", () => {
  const task: Task = { ...base, id: "task_daily_merge", recurrence: { type: "daily", interval: 1, startDate: "2026-07-30", endDate: null, weekdays: [], monthDay: null } };
  const backlog = recurrenceBacklogFor(task, [], "2026-08-03");
  assert.deepEqual(backlog?.pendingDates, ["2026-07-30", "2026-07-31", "2026-08-01", "2026-08-02"]);
  assert.deepEqual(backlog?.actionableDates, ["2026-08-02"]);
  assert.equal(taskNeedsAttentionOn(task, [], "2026-08-03"), true);
  assert.deepEqual(recurrenceBacklogItemsFor([task], [], "2026-08-03").map((item) => item.task.id), [task.id]);
});

test("仅当天提醒不会生成周期待补", () => {
  const task: Task = { ...base, id: "task_on_date", recurrence: { type: "weekly", interval: 1, startDate: "2026-07-27", endDate: null, weekdays: [1], monthDay: null, missedPolicy: "on_date" } };
  assert.equal(recurrenceBacklogFor(task, [], "2026-08-02"), null);
  assert.equal(taskNeedsAttentionOn(task, [], "2026-08-02"), false);
});

test("周期结束后未处理实例仍保留提醒", () => {
  const task: Task = { ...base, id: "task_ended_backlog", recurrence: { type: "weekly", interval: 1, startDate: "2026-07-06", endDate: "2026-07-20", weekdays: [1], monthDay: null, missedPolicy: "carry" } };
  assert.deepEqual(recurrenceBacklogFor(task, [], "2026-08-03")?.pendingDates, ["2026-07-06", "2026-07-13", "2026-07-20"]);
});

test("周期完成率从开始日期统计到今天", () => {
  const task = { ...base, recurrence: { type: "daily" as const, interval: 1, startDate: "2026-07-20", endDate: null, weekdays: [], monthDay: null } };
  const history: HistoryEvent[] = [
    { id: "evt_done", taskId: task.id, action: "completed", occurrenceDate: "2026-07-20", at: "2026-07-20T01:00:00.000Z" },
    { id: "evt_skip", taskId: task.id, action: "skipped", occurrenceDate: "2026-07-21", at: "2026-07-21T01:00:00.000Z" },
  ];
  assert.deepEqual(recurrenceProgressFor(task, history, "2026-07-22"), {
    startDate: "2026-07-20",
    throughDate: "2026-07-22",
    expected: 3,
    completed: 1,
    skipped: 1,
    pending: 1,
    rate: 33,
  });
});

test("周期完成率遵循间隔并受结束日期限制", () => {
  const task = { ...base, recurrence: { type: "daily" as const, interval: 2, startDate: "2026-07-20", endDate: "2026-07-24", weekdays: [], monthDay: null } };
  const history: HistoryEvent[] = [
    { id: "evt_done", taskId: task.id, action: "completed", occurrenceDate: "2026-07-22", at: "2026-07-22T01:00:00.000Z" },
  ];
  const progress = recurrenceProgressFor(task, history, "2026-07-30");
  assert.equal(progress?.throughDate, "2026-07-24");
  assert.equal(progress?.expected, 3);
  assert.equal(progress?.completed, 1);
  assert.equal(progress?.rate, 33);
});

test("项目交付进度排除周期任务", () => {
  const active: Task = { ...base, id: "task_project_active" };
  const completed: Task = { ...base, id: "task_project_completed", status: "completed", completedAt: "2026-07-25T01:00:00.000Z" };
  const recurring: Task = { ...base, id: "task_project_cycle", recurrence: { type: "daily", interval: 1, startDate: "2026-07-01", endDate: null, weekdays: [], monthDay: null } };
  const archived: Task = { ...base, id: "task_project_archived", status: "archived" };
  const progress = projectProgressFor([active, completed, recurring, archived], [], "2026-07-25");
  assert.equal(progress.deliverableTotal, 2);
  assert.equal(progress.deliverableCompleted, 1);
  assert.equal(progress.deliverableRate, 50);
  assert.equal(progress.recurringTasks, 1);
});

test("超量完成按完成计入普通任务与周期统计并保留独立结果", () => {
  const ordinary: Task = { ...base, id: "task_overcompleted", status: "completed", completionKind: "overcompleted", completedAt: "2026-07-25T01:00:00.000Z" };
  const recurring: Task = { ...base, id: "task_cycle_overcompleted", recurrence: { type: "daily", interval: 1, startDate: "2026-07-25", endDate: null, weekdays: [], monthDay: null } };
  const history: HistoryEvent[] = [{
    id: "evt_cycle_overcompleted",
    taskId: recurring.id,
    action: "completed",
    occurrenceDate: "2026-07-25",
    at: "2026-07-25T02:00:00.000Z",
    details: { completionKind: "overcompleted" },
  }];
  assert.equal(taskCompletionKind(ordinary), "overcompleted");
  assert.equal(occurrenceOutcome(history, recurring.id, "2026-07-25"), "overcompleted");
  assert.equal(completedCountForDate([ordinary, recurring], history, "2026-07-25"), 2);
  assert.equal(projectProgressFor([ordinary, recurring], history, "2026-07-25").recurringCompleted, 1);
});

test("纯周期项目显示持续型项目并统计最近 30 天执行率", () => {
  const recurring: Task = { ...base, id: "task_project_cycle", recurrence: { type: "daily", interval: 1, startDate: "2026-06-01", endDate: null, weekdays: [], monthDay: null } };
  const history: HistoryEvent[] = [
    { id: "evt_window_old", taskId: recurring.id, action: "completed", occurrenceDate: "2026-06-30", at: "2026-06-30T01:00:00.000Z" },
    { id: "evt_window_first", taskId: recurring.id, action: "completed", occurrenceDate: "2026-07-01", at: "2026-07-01T01:00:00.000Z" },
    { id: "evt_window_last", taskId: recurring.id, action: "completed", occurrenceDate: "2026-07-30", at: "2026-07-30T01:00:00.000Z" },
    { id: "evt_window_skipped", taskId: recurring.id, action: "skipped", occurrenceDate: "2026-07-15", at: "2026-07-15T01:00:00.000Z" },
  ];
  const progress = projectProgressFor([recurring], history, "2026-07-30");
  assert.equal(progress.deliverableRate, null);
  assert.equal(progress.recurringWindowStart, "2026-07-01");
  assert.equal(progress.recurringExpected, 30);
  assert.equal(progress.recurringCompleted, 2);
  assert.equal(progress.recurringSkipped, 1);
  assert.equal(progress.recurringPending, 27);
  assert.equal(progress.recurringRate, 7);
});

test("只有截止日期的任务从今天起每天显示到截止日", () => {
  const task: Task = { ...base, dueDate: "2026-07-25" };
  assert.equal(taskAppearsOn(task, "2026-07-21", "2026-07-22"), false);
  assert.equal(taskAppearsOn(task, "2026-07-22", "2026-07-22"), true);
  assert.equal(taskAppearsOn(task, "2026-07-24", "2026-07-22"), true);
  assert.equal(taskAppearsOn(task, "2026-07-25", "2026-07-22"), true);
  assert.equal(taskAppearsOn(task, "2026-07-26", "2026-07-22"), false);
});

test("同时有计划和截止日期的任务在日期区间内每天显示", () => {
  const task: Task = { ...base, scheduledDate: "2026-07-23", dueDate: "2026-07-25" };
  assert.equal(taskAppearsOn(task, "2026-07-22", "2026-07-22"), false);
  assert.equal(taskAppearsOn(task, "2026-07-23", "2026-07-22"), true);
  assert.equal(taskAppearsOn(task, "2026-07-24", "2026-07-22"), true);
  assert.equal(taskAppearsOn(task, "2026-07-25", "2026-07-22"), true);
});

test("计划日期已过但截止日期未到的任务不算遗留", () => {
  const task: Task = { ...base, scheduledDate: "2026-07-22", dueDate: "2026-07-25" };
  assert.equal(taskIsOverdue(task, "2026-07-23"), false);
  assert.equal(taskAppearsOn(task, "2026-07-23", "2026-07-23"), true);
  assert.equal(taskIsOverdue(task, "2026-07-26"), true);
});

test("没有截止日期时沿用计划日期判断遗留", () => {
  const task: Task = { ...base, scheduledDate: "2026-07-22" };
  assert.equal(taskIsOverdue(task, "2026-07-23"), true);
  assert.equal(taskIsOverdue(task, "2026-07-22"), false);
});

test("成就等级经验门槛按等级线性增加", () => {
  assert.equal(experienceThresholdForLevel(1), 0);
  assert.equal(experienceThresholdForLevel(2), 100);
  assert.equal(experienceThresholdForLevel(3), 300);
  assert.equal(experienceThresholdForLevel(4), 600);
  assert.equal(achievementLevelForExperience(299).level, 2);
  assert.equal(achievementLevelForExperience(300).level, 3);
});

test("成就等级会切换阶段并计算本级进度", () => {
  const level = achievementLevelForExperience(experienceThresholdForLevel(10) + 500);
  assert.equal(level.level, 10);
  assert.equal(level.tier.id, "advanced");
  assert.equal(level.experienceForNext, 1000);
  assert.equal(level.progress, 50);
  assert.equal(achievementLevelForExperience(experienceThresholdForLevel(50)).tier.id, "legend");
});

test("成就稀有度按单项经验值边界划分", () => {
  assert.equal(achievementRarityForExperience(1).id, "common");
  assert.equal(achievementRarityForExperience(99).id, "common");
  assert.equal(achievementRarityForExperience(100).id, "fine");
  assert.equal(achievementRarityForExperience(199).id, "fine");
  assert.equal(achievementRarityForExperience(200).id, "rare");
  assert.equal(achievementRarityForExperience(300).id, "epic");
  assert.equal(achievementRarityForExperience(500).id, "legendary");
  assert.equal(achievementRarityForExperience(1000).id, "mythic");
  assert.equal(achievementRarityForExperience(10000).id, "mythic");
});

test("成就默认按达成时间排序，未达成项目排在最后", () => {
  const achievementBase: Achievement = { id: "achievement_base", name: "测试", condition: "测试条件", description: "", experience: 100, icon: { type: "preset", value: "⭐" }, imagePath: null, status: "achieved", achievedAt: "2024-01-01T00:00:00.000Z", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
  const achievements = [
    { ...achievementBase, id: "achievement_old", achievedAt: "2020-01-01T00:00:00.000Z" },
    { ...achievementBase, id: "achievement_locked", status: "locked" as const, achievedAt: null },
    { ...achievementBase, id: "achievement_new", achievedAt: "2025-01-01T00:00:00.000Z" },
  ].sort((a, b) => compareAchievements(a, b, "achievedAt"));
  assert.deepEqual(achievements.map((item) => item.id), ["achievement_new", "achievement_old", "achievement_locked"]);
});

test("成就可按稀有度和经验值从高到低排序", () => {
  const achievementBase: Achievement = { id: "achievement_base", name: "测试", condition: "测试条件", description: "", experience: 100, icon: { type: "preset", value: "⭐" }, imagePath: null, status: "achieved", achievedAt: "2024-01-01T00:00:00.000Z", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
  const achievements = [
    { ...achievementBase, id: "achievement_fine", experience: 100 },
    { ...achievementBase, id: "achievement_mythic", experience: 1000 },
    { ...achievementBase, id: "achievement_epic_high", experience: 450 },
    { ...achievementBase, id: "achievement_epic_low", experience: 300 },
  ].sort((a, b) => compareAchievements(a, b, "rarity"));
  assert.deepEqual(achievements.map((item) => item.id), ["achievement_mythic", "achievement_epic_high", "achievement_epic_low", "achievement_fine"]);
});

test("已完成任务不会扩展为每日显示", () => {
  const task: Task = { ...base, status: "completed", scheduledDate: "2026-07-23", dueDate: "2026-07-25", completedAt: "2026-07-23T01:00:00.000Z" };
  assert.equal(taskAppearsOn(task, "2026-07-24", "2026-07-22"), false);
  assert.equal(taskAppearsOn(task, "2026-07-25", "2026-07-22"), true);
});

test("周期任务完成后取消，今日完成计数会回退", () => {
  const task = { ...base, recurrence: { type: "daily" as const, interval: 1, startDate: "2026-07-01", endDate: null, weekdays: [], monthDay: null } };
  const history: HistoryEvent[] = [
    { id: "evt_completed", taskId: task.id, action: "completed", occurrenceDate: "2026-07-22", at: "2026-07-22T01:00:00.000Z" },
    { id: "evt_reopened", taskId: task.id, action: "reopened", occurrenceDate: "2026-07-22", at: "2026-07-22T01:05:00.000Z" },
  ];
  assert.equal(completedCountForDate([task], history, "2026-07-22"), 0);
});

test("周期实例读取自己的最新完成说明", () => {
  const task = { ...base, recurrence: { type: "daily" as const, interval: 1, startDate: "2026-07-01", endDate: null, weekdays: [], monthDay: null } };
  const history: HistoryEvent[] = [
    { id: "evt_first", taskId: task.id, action: "completed", occurrenceDate: "2026-07-22", at: "2026-07-22T01:00:00.000Z", details: { completionNote: "完成第一阶段" } },
    { id: "evt_other", taskId: task.id, action: "completed", occurrenceDate: "2026-07-23", at: "2026-07-23T01:00:00.000Z", details: { completionNote: "第二阶段" } },
  ];
  assert.equal(completionNoteFor(task, history, "2026-07-22"), "完成第一阶段");
  history.push({ id: "evt_reopened", taskId: task.id, action: "reopened", occurrenceDate: "2026-07-22", at: "2026-07-22T01:05:00.000Z" });
  assert.equal(completionNoteFor(task, history, "2026-07-22"), null);
});

test("一次性任务读取最终完成说明", () => {
  const task: Task = { ...base, status: "completed", completedAt: "2026-07-22T01:00:00.000Z" };
  const history: HistoryEvent[] = [
    { id: "evt_completed", taskId: task.id, action: "completed", occurrenceDate: null, at: "2026-07-22T01:00:00.000Z", details: { completionNote: "已交付最终文件" } },
  ];
  assert.equal(completionNoteFor(task, history, "2026-07-22"), "已交付最终文件");
});

test("普通任务按当前完成状态计数，不重复累计历史事件", () => {
  const task: Task = { ...base, status: "completed", completedAt: "2026-07-22T01:00:00.000Z" };
  const history: HistoryEvent[] = [
    { id: "evt_completed", taskId: task.id, action: "completed", occurrenceDate: null, at: "2026-07-22T01:00:00.000Z" },
  ];
  assert.equal(completedCountForDate([task], history, "2026-07-22"), 1);
  task.status = "active";
  task.completedAt = null;
  history.push({ id: "evt_reopened", taskId: task.id, action: "reopened", occurrenceDate: null, at: "2026-07-22T01:05:00.000Z" });
  assert.equal(completedCountForDate([task], history, "2026-07-22"), 0);
});

test("今日已完成列表按设置时区识别普通任务", () => {
  const task: Task = { ...base, id: "task_timezone", status: "completed", completedAt: "2026-07-23T16:30:00.000Z" };
  assert.deepEqual(completedTasksForDate([task], [], "2026-07-24", "Asia/Hong_Kong").map((item) => item.id), ["task_timezone"]);
  assert.equal(completedCountForDate([task], [], "2026-07-23", "Asia/Hong_Kong"), 0);
});

test("今日已完成列表包含已完成周期实例并排除已撤销实例", () => {
  const completedTask = { ...base, id: "task_cycle_done", recurrence: { type: "daily" as const, interval: 1, startDate: "2026-07-01", endDate: null, weekdays: [], monthDay: null } };
  const reopenedTask = { ...completedTask, id: "task_cycle_reopened" };
  const history: HistoryEvent[] = [
    { id: "evt_cycle_done", taskId: completedTask.id, action: "completed", occurrenceDate: "2026-07-24", at: "2026-07-24T01:00:00.000Z" },
    { id: "evt_cycle_reopened_done", taskId: reopenedTask.id, action: "completed", occurrenceDate: "2026-07-24", at: "2026-07-24T01:01:00.000Z" },
    { id: "evt_cycle_reopened", taskId: reopenedTask.id, action: "reopened", occurrenceDate: "2026-07-24", at: "2026-07-24T01:02:00.000Z" },
  ];
  assert.deepEqual(completedTasksForDate([reopenedTask, completedTask], history, "2026-07-24").map((item) => item.id), ["task_cycle_done"]);
});

test("今日已完成列表按最近完成时间排序", () => {
  const older: Task = { ...base, id: "task_older", status: "completed", completedAt: "2026-07-24T01:00:00.000Z" };
  const newer: Task = { ...base, id: "task_newer", status: "completed", completedAt: "2026-07-24T02:00:00.000Z" };
  assert.deepEqual(completedTasksForDate([older, newer], [], "2026-07-24").map((item) => item.id), ["task_newer", "task_older"]);
});
