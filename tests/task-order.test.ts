import assert from "node:assert/strict";
import test from "node:test";
import { sortTasksByDueAndPriority, type Task } from "../shared/model";

function task(id: string, title: string, priority: Task["priority"], dueDate: string | null, scheduledDate: string | null = null): Task {
  return {
    id,
    title,
    description: "",
    projectId: null,
    tags: [],
    priority,
    status: "active",
    completionKind: null,
    scheduledDate,
    dueDate,
    recurrence: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    completedAt: null,
  };
}

test("今日任务先按截止日期、再按优先级排序", () => {
  const sorted = sortTasksByDueAndPriority([
    task("a", "无期限低", "low", null),
    task("b", "晚截止紧急", "urgent", "2026-12-10"),
    task("c", "早截止低", "low", "2026-12-05"),
    task("d", "同截止中", "medium", "2026-12-10"),
    task("e", "同截止高", "high", "2026-12-10"),
    task("f", "计划日期", "medium", null, "2026-12-08"),
  ]);
  assert.deepEqual(sorted.map((item) => item.title), [
    "早截止低",
    "计划日期",
    "晚截止紧急",
    "同截止高",
    "同截止中",
    "无期限低",
  ]);
});

test("同日期同优先级按标题稳定排序", () => {
  const sorted = sortTasksByDueAndPriority([
    task("b", "乙任务", "medium", "2026-12-05"),
    task("a", "甲任务", "medium", "2026-12-05"),
  ]);
  assert.deepEqual(sorted.map((item) => item.title), ["甲任务", "乙任务"]);
});
