import { access } from "node:fs/promises";
import { createStore, resolveDefaultDataDir, ValidationError } from "../server/store";
import { createSqliteStore } from "../server/database/store";
import { resolveRuntimeStorage } from "../server/runtime-storage";
import { recurrenceBacklogFor, taskNeedsAttentionOn, todayInTimezone } from "../shared/model";

async function createTaskStore() {
  const dataDir = resolveDefaultDataDir();
  const runtime = await resolveRuntimeStorage({ dataDir });
  if (runtime.engine !== "sqlite") return createStore({ dataDir, watchFiles: false });
  try {
    await access(runtime.databasePath);
  } catch {
    throw new ValidationError("SQLite 数据库尚未初始化，请先通过桌面端完成安全迁移");
  }
  return createSqliteStore({ databasePath: runtime.databasePath });
}

async function main() {
const [, , command = "help", ...args] = process.argv;
const values = new Map<string, string | boolean>();
for (let index = 0; index < args.length; index++) {
  const item = args[index];
  if (!item.startsWith("--")) continue;
  const key = item.slice(2);
  const next = args[index + 1];
  if (next && !next.startsWith("--")) { values.set(key, next); index += 1; }
  else values.set(key, true);
}
const outputJson = values.has("json");
const out = (value: unknown) => console.log(outputJson ? JSON.stringify(value, null, 2) : value);
const required = (key: string) => {
  const value = values.get(key);
  if (!value || value === true) throw new Error(`缺少 --${key}`);
  return String(value);
};

const store = await createTaskStore();
const state = store.getState();

try {
  if (command === "validate") out(await store.validate());
  else if (command === "list") {
    const today = todayInTimezone(state.settings.timezone);
    let tasks = state.tasks;
    if (values.has("today")) tasks = tasks.filter((task) => taskNeedsAttentionOn(task, state.history, today));
    if (values.get("project")) tasks = tasks.filter((task) => task.projectId === values.get("project"));
    out(tasks);
  } else if (command === "backlog") {
    const date = String(values.get("date") || todayInTimezone(state.settings.timezone));
    const items = state.tasks.flatMap((task) => {
      const backlog = recurrenceBacklogFor(task, state.history, date);
      return backlog ? [{ task, ...backlog }] : [];
    });
    out({ date, items });
  } else if (command === "add") {
    out(await store.createTask({
      title: required("title"),
      description: String(values.get("description") || ""),
      projectId: values.get("project") ? String(values.get("project")) : null,
      priority: (values.get("priority") || "medium") as "low" | "medium" | "high" | "urgent",
      scheduledDate: values.get("scheduled") ? String(values.get("scheduled")) : null,
      dueDate: values.get("due") ? String(values.get("due")) : null,
      tags: values.get("tags") ? String(values.get("tags")).split(",").filter(Boolean) : [],
    }, state.version));
  } else if (command === "update") {
    const id = required("id");
    const patch: Record<string, unknown> = {};
    for (const [flag, field] of [["title", "title"], ["description", "description"], ["project", "projectId"], ["priority", "priority"], ["scheduled", "scheduledDate"], ["due", "dueDate"]]) {
      if (values.has(flag)) patch[field] = values.get(flag) === "null" ? null : values.get(flag);
    }
    if (values.has("tags")) patch.tags = String(values.get("tags") || "").split(",").filter(Boolean);
    out(await store.updateTask(id, patch, state.version));
  } else if (command === "complete") out(await store.taskAction(required("id"), "complete", String(values.get("date") || todayInTimezone(state.settings.timezone)), state.version, values.get("note") ? String(values.get("note")) : undefined));
  else if (command === "skip") out(await store.taskAction(required("id"), "skip", required("date"), state.version));
  else if (command === "reopen") out(await store.taskAction(required("id"), "reopen", values.get("date") ? String(values.get("date")) : undefined, state.version));
  else if (command === "delay") out(await store.updateTask(required("id"), { scheduledDate: required("date") }, state.version));
  else if (command === "archive") out(await store.updateTask(required("id"), { status: "archived" }, state.version));
  else if (command === "achievement-list") out(state.achievements);
  else if (command === "achievement-add") out(await store.createAchievement({
    name: required("name"),
    condition: required("condition"),
    description: String(values.get("description") || ""),
    experience: Number(required("experience")),
    icon: { type: "preset", value: String(values.get("icon") || "🏆") },
    status: values.has("achieved-at") ? "achieved" : "locked",
    achievedAt: values.has("achieved-at") ? String(values.get("achieved-at")) : null,
  }, state.version));
  else if (command === "achievement-update") {
    const patch: Record<string, unknown> = {};
    for (const [flag, field] of [["name", "name"], ["condition", "condition"], ["description", "description"]]) if (values.has(flag)) patch[field] = values.get(flag);
    if (values.has("experience")) patch.experience = Number(values.get("experience"));
    if (values.has("icon")) patch.icon = { type: "preset", value: String(values.get("icon")) };
    if (values.has("achieved-at")) { patch.status = "achieved"; patch.achievedAt = String(values.get("achieved-at")); }
    out(await store.updateAchievement(required("id"), patch, state.version));
  }
  else if (command === "achievement-achieve") out(await store.setAchievementStatus(required("id"), "achieved", state.version));
  else if (command === "achievement-reopen") out(await store.setAchievementStatus(required("id"), "locked", state.version));
  else if (command === "achievement-delete") out(await store.deleteAchievement(required("id"), state.version));
  else out({ commands: ["list", "backlog", "add", "update", "complete", "skip", "reopen", "delay", "archive", "achievement-list", "achievement-add", "achievement-update", "achievement-achieve", "achievement-reopen", "achievement-delete", "validate"], guide: "源码版参见 data/README.md；安装版参见安装目录 DAYFLOW_AGENT_GUIDE.md" });
} catch (error) {
  console.error(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }, null, 2));
  process.exitCode = 1;
} finally {
  store.dispose();
}
}

void main().catch((error) => {
  console.error(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }, null, 2));
  process.exitCode = 1;
});
