import {
  recurrenceBacklogFor,
  taskNeedsAttentionOn,
  todayInTimezone,
  type Achievement,
  type Photo,
  type Project,
  type Task,
} from "../../shared/model";
import { NotFoundError, ValidationError } from "../store";
import type { RuntimeDataStoreHandle } from "../runtime-store";
import type { SqliteDataStore } from "../database/store";

type TaskFilters = {
  today?: boolean;
  projectId?: string | null;
  status?: Task["status"] | "overcompleted";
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

  private async ready(): Promise<void> {
    const store = this.handle.store as { refresh?: () => Promise<void> };
    if (typeof store.refresh === "function") await store.refresh();
  }

  async status() {
    await this.ready();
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
        photos: state.photos.length,
        photoReflections: state.photoReflections.length,
      },
      timezone: state.settings.timezone,
      today: todayInTimezone(state.settings.timezone),
    };
  }

  async listTasks(filters: TaskFilters = {}) {
    await this.ready();
    const state = this.handle.store.getState();
    const today = todayInTimezone(state.settings.timezone);
    const normalizedQuery = filters.query?.trim().toLocaleLowerCase();
    let tasks = state.tasks;
    if (filters.today) tasks = tasks.filter((task) => taskNeedsAttentionOn(task, state.history, today));
    if (filters.projectId !== undefined) tasks = tasks.filter((task) => task.projectId === filters.projectId);
    if (filters.status === "overcompleted") tasks = tasks.filter((task) => task.status === "completed" && task.completionKind === "overcompleted");
    else if (filters.status === "completed") tasks = tasks.filter((task) => task.status === "completed" && task.completionKind !== "overcompleted");
    else if (filters.status) tasks = tasks.filter((task) => task.status === filters.status);
    if (normalizedQuery) {
      tasks = tasks.filter((task) => [task.title, task.description, ...task.tags].some((value) => value.toLocaleLowerCase().includes(normalizedQuery)));
    }
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    return { version: state.version, today, total: tasks.length, tasks: tasks.slice(0, limit) };
  }

  async getTask(id: string) {
    await this.ready();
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

  async recurrenceBacklog(date?: string) {
    await this.ready();
    const state = this.handle.store.getState();
    const targetDate = date ?? todayInTimezone(state.settings.timezone);
    const items = state.tasks.flatMap((task) => {
      const backlog = recurrenceBacklogFor(task, state.history, targetDate);
      return backlog ? [{ task, ...backlog }] : [];
    });
    return { version: state.version, date: targetDate, items };
  }

  async listProjects() {
    await this.ready();
    const state = this.handle.store.getState();
    return { version: state.version, projects: state.projects };
  }

  async listAchievements() {
    await this.ready();
    const state = this.handle.store.getState();
    return { version: state.version, achievements: state.achievements };
  }

  async listPhotos(filters: { category?: string; query?: string; limit?: number } = {}) {
    await this.ready();
    const state = this.handle.store.getState();
    const query = filters.query?.trim().toLocaleLowerCase();
    let photos = state.photos;
    if (filters.category) photos = photos.filter((photo) => photo.category === filters.category);
    if (query) photos = photos.filter((photo) => [photo.name, photo.category, photo.location].some((value) => value.toLocaleLowerCase().includes(query)));
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    return { version: state.version, total: photos.length, photos: photos.slice(0, limit) };
  }

  async getPhoto(id: string) {
    await this.ready();
    const state = this.handle.store.getState();
    const photo = state.photos.find((item) => item.id === id);
    if (!photo) throw new NotFoundError("未找到照片");
    return { version: state.version, photo, reflections: state.photoReflections.filter((item) => item.photoId === id) };
  }

  async updatePhoto(input: Partial<Pick<Photo, "name" | "category" | "capturedAt" | "location">> & { id: string; expectedVersion: string }) {
    await this.ready();
    const store = this.handle.store as SqliteDataStore;
    if (typeof store.updatePhoto !== "function") throw new ValidationError("图片档案需要 SQLite 数据库");
    const { id, expectedVersion, ...patch } = input;
    const photo = await store.updatePhoto(id, patch, expectedVersion);
    return { version: this.handle.store.getState().version, photo };
  }

  async addPhotoReflection(input: { photoId: string; content: string; reflectedAt?: string; expectedVersion: string }) {
    await this.ready();
    const store = this.handle.store as SqliteDataStore;
    if (typeof store.addPhotoReflection !== "function") throw new ValidationError("图片档案需要 SQLite 数据库");
    const reflection = await store.addPhotoReflection(input.photoId, input.content, input.reflectedAt, input.expectedVersion);
    return { version: this.handle.store.getState().version, reflection };
  }

  async updatePhotoReflection(input: { reflectionId: string; content: string; expectedVersion: string }) {
    await this.ready();
    const store = this.handle.store as SqliteDataStore;
    if (typeof store.updatePhotoReflection !== "function") throw new ValidationError("图片档案需要 SQLite 数据库");
    const reflection = await store.updatePhotoReflection(input.reflectionId, input.content, input.expectedVersion);
    return { version: this.handle.store.getState().version, reflection };
  }

  async createTask(input: TaskCreateInput) {
    await this.ready();
    const { expectedVersion, ...task } = input;
    const result = await this.handle.store.createTask(task, expectedVersion);
    return { version: this.handle.store.getState().version, task: result };
  }

  async updateTask(input: TaskUpdateInput) {
    await this.ready();
    const { id, expectedVersion, ...patch } = input;
    const result = await this.handle.store.updateTask(id, patch, expectedVersion);
    return { version: this.handle.store.getState().version, task: result };
  }

  async changeTaskState(input: {
    id: string;
    action: "complete" | "overcomplete" | "skip" | "reopen" | "archive";
    occurrenceDate?: string;
    completionNote?: string;
    expectedVersion: string;
  }) {
    await this.ready();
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
    await this.ready();
    const { expectedVersion, ...project } = input;
    const result = await this.handle.store.createProject(project, expectedVersion);
    return { version: this.handle.store.getState().version, project: result };
  }

  async updateProject(input: ProjectUpdateInput) {
    await this.ready();
    const { id, expectedVersion, ...patch } = input;
    const result = await this.handle.store.updateProject(id, patch, expectedVersion);
    return { version: this.handle.store.getState().version, project: result };
  }

  async createAchievement(input: AchievementCreateInput) {
    await this.ready();
    const { expectedVersion, ...achievement } = input;
    const result = await this.handle.store.createAchievement(achievement, expectedVersion);
    return { version: this.handle.store.getState().version, achievement: result };
  }

  async updateAchievement(input: AchievementUpdateInput) {
    await this.ready();
    const { id, expectedVersion, ...patch } = input;
    const result = await this.handle.store.updateAchievement(id, patch, expectedVersion);
    return { version: this.handle.store.getState().version, achievement: result };
  }

  async changeAchievementState(input: { id: string; status: "achieved" | "locked"; expectedVersion: string }) {
    await this.ready();
    const result = await this.handle.store.setAchievementStatus(input.id, input.status, input.expectedVersion);
    return { version: this.handle.store.getState().version, achievement: result };
  }
}
