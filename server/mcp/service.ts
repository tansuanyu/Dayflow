import {
  recurrenceBacklogFor,
  taskNeedsAttentionOn,
  todayInTimezone,
  type Achievement,
  type Project,
  type Task,
} from "../../shared/model";
import { NotFoundError, ValidationError } from "../store";
import type { RuntimeDataStoreHandle } from "../runtime-store";

type TaskFilters = {
  today?: boolean;
  projectId?: string | null;
  status?: Task["status"];
  query?: string;
  limit?: number;
};

type TaskCreateInput = Partial<Task> & Pick<Task, "title"> & { expectedVersion: string };
type TaskUpdateInput = Partial<Task> & { id: string; expectedVersion: string };
type ProjectCreateInput = Partial<Project> & Pick<Project, "name"> & { expectedVersion: string };
type ProjectUpdateInput = Partial<Project> & { id: string; expectedVersion: string };
type AchievementCreateInput = Partial<Achievement> & Pick<Achievement, "name" | "condition" | "experience"> & { expectedVersion: string };
type AchievementUpdateInput = Partial<Achievement> & { id: string; expectedVersion: string };

export class DayflowMcpService {
  constructor(private readonly handle: RuntimeDataStoreHandle) {}

  async status() {
    const state = this.handle.store.getState();
    const validation = await this.handle.store.validate();
    return {
      backend: this.handle.runtime.backend,
      engine: this.handle.runtime.engine,
      source: this.handle.runtime.source,
      version: state.version,
      validation,
      counts: {
        tasks: state.tasks.length,
        projects: state.projects.length,
        history: state.history.length,
        achievements: state.achievements.length,
      },
      timezone: state.settings.timezone,
      today: todayInTimezone(state.settings.timezone),
    };
  }

  listTasks(filters: TaskFilters = {}) {
    const state = this.handle.store.getState();
    const today = todayInTimezone(state.settings.timezone);
    const normalizedQuery = filters.query?.trim().toLocaleLowerCase();
    let tasks = state.tasks;
    if (filters.today) tasks = tasks.filter((task) => taskNeedsAttentionOn(task, state.history, today));
    if (filters.projectId !== undefined) tasks = tasks.filter((task) => task.projectId === filters.projectId);
    if (filters.status) tasks = tasks.filter((task) => task.status === filters.status);
    if (normalizedQuery) {
      tasks = tasks.filter((task) => [task.title, task.description, ...task.tags].some((value) => value.toLocaleLowerCase().includes(normalizedQuery)));
    }
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    return { version: state.version, today, total: tasks.length, tasks: tasks.slice(0, limit) };
  }

  getTask(id: string) {
    const state = this.handle.store.getState();
    const task = state.tasks.find((item) => item.id === id);
    if (!task) throw new NotFoundError("未找到任务");
    const history = state.history.filter((event) => event.taskId === id);
    const date = todayInTimezone(state.settings.timezone);
    return {
      version: state.version,
      task,
      history,
      recurrenceBacklog: recurrenceBacklogFor(task, state.history, date),
    };
  }

  recurrenceBacklog(date?: string) {
    const state = this.handle.store.getState();
    const targetDate = date ?? todayInTimezone(state.settings.timezone);
    const items = state.tasks.flatMap((task) => {
      const backlog = recurrenceBacklogFor(task, state.history, targetDate);
      return backlog ? [{ task, ...backlog }] : [];
    });
    return { version: state.version, date: targetDate, items };
  }

  listProjects() {
    const state = this.handle.store.getState();
    return { version: state.version, projects: state.projects };
  }

  listAchievements() {
    const state = this.handle.store.getState();
    return { version: state.version, achievements: state.achievements };
  }

  async createTask(input: TaskCreateInput) {
    const { expectedVersion, ...task } = input;
    const result = await this.handle.store.createTask(task, expectedVersion);
    return { version: this.handle.store.getState().version, task: result };
  }

  async updateTask(input: TaskUpdateInput) {
    const { id, expectedVersion, ...patch } = input;
    const result = await this.handle.store.updateTask(id, patch, expectedVersion);
    return { version: this.handle.store.getState().version, task: result };
  }

  async changeTaskState(input: {
    id: string;
    action: "complete" | "skip" | "reopen" | "archive";
    occurrenceDate?: string;
    completionNote?: string;
    expectedVersion: string;
  }) {
    const state = this.handle.store.getState();
    const task = state.tasks.find((item) => item.id === input.id);
    if (!task) throw new NotFoundError("未找到任务");
    if (task.recurrence && input.action !== "archive" && !input.occurrenceDate) {
      throw new ValidationError("周期任务必须明确提供 occurrence_date，不能由 Agent 猜测实例日期");
    }
    const result = input.action === "archive"
      ? await this.handle.store.updateTask(input.id, { status: "archived" }, input.expectedVersion)
      : await this.handle.store.taskAction(
        input.id,
        input.action,
        input.occurrenceDate,
        input.expectedVersion,
        input.completionNote,
      );
    return { version: this.handle.store.getState().version, task: result };
  }

  async createProject(input: ProjectCreateInput) {
    const { expectedVersion, ...project } = input;
    const result = await this.handle.store.createProject(project, expectedVersion);
    return { version: this.handle.store.getState().version, project: result };
  }

  async updateProject(input: ProjectUpdateInput) {
    const { id, expectedVersion, ...patch } = input;
    const result = await this.handle.store.updateProject(id, patch, expectedVersion);
    return { version: this.handle.store.getState().version, project: result };
  }

  async createAchievement(input: AchievementCreateInput) {
    const { expectedVersion, ...achievement } = input;
    const result = await this.handle.store.createAchievement(achievement, expectedVersion);
    return { version: this.handle.store.getState().version, achievement: result };
  }

  async updateAchievement(input: AchievementUpdateInput) {
    const { id, expectedVersion, ...patch } = input;
    const result = await this.handle.store.updateAchievement(id, patch, expectedVersion);
    return { version: this.handle.store.getState().version, achievement: result };
  }

  async changeAchievementState(input: { id: string; status: "achieved" | "locked"; expectedVersion: string }) {
    const result = await this.handle.store.setAchievementStatus(input.id, input.status, input.expectedVersion);
    return { version: this.handle.store.getState().version, achievement: result };
  }
}
