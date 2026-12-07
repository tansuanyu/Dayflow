import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { ConflictError, NotFoundError, ValidationError } from "../store";
import { openAgentRuntime } from "../agent-runtime";
import { DesktopControlError } from "../desktop-control";
import type { RuntimeDataStoreHandle } from "../runtime-store";
import { DayflowMcpService } from "./service";

const versionSchema = z.string().regex(/^db:\d+$|^[a-f0-9]{16}$/, "必须使用最近一次读取返回的 version");
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期必须是 YYYY-MM-DD");
const nullableDateSchema = dateSchema.nullable();
const nullableDateTimeSchema = z.iso.datetime({ offset: true }).nullable();
const dateTimeSchema = z.iso.datetime({ offset: true });
const prioritySchema = z.enum(["low", "medium", "high", "urgent"]);
const recurrenceSchema = z.object({
  type: z.enum(["daily", "weekly", "monthly"]),
  interval: z.number().int().min(1).max(365),
  startDate: dateSchema,
  endDate: nullableDateSchema,
  weekdays: z.array(z.number().int().min(1).max(7)),
  monthDay: z.number().int().min(1).max(31).nullable(),
  missedPolicy: z.enum(["carry", "merge", "on_date"]).optional(),
});

const readAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const writeAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

function toolSuccess(value: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
    structuredContent: value,
  };
}

const controlErrorCodes: Record<string, string> = {
  CONFLICT: "version_conflict",
  NOT_FOUND: "not_found",
  VALIDATION: "validation_error",
  AUTHENTICATION: "authentication_error",
  UNAVAILABLE: "desktop_unavailable",
  TIMEOUT: "desktop_unavailable",
};

function toolFailure(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error);
  const code = error instanceof DesktopControlError
    ? controlErrorCodes[error.code] ?? "internal_error"
    : error instanceof ConflictError ? "version_conflict"
      : error instanceof NotFoundError ? "not_found"
        : error instanceof ValidationError || error instanceof z.ZodError ? "validation_error"
          : "internal_error";
  const value = { ok: false, code, error: message };
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
    structuredContent: value,
    isError: true,
  };
}

function runTool<T extends Record<string, unknown>>(operation: () => T | Promise<T>): Promise<CallToolResult> {
  return Promise.resolve().then(operation).then(toolSuccess, toolFailure);
}

export function createDayflowMcpServer(options: {
  openStore?: () => Promise<RuntimeDataStoreHandle>;
} = {}) {
  const openStore = options.openStore ?? (() => openAgentRuntime());
  let handlePromise: Promise<RuntimeDataStoreHandle> | undefined;
  const service = async () => new DayflowMcpService(await (handlePromise ??= openStore()));
  const server = new McpServer(
    { name: "dayflow", version: "1.0.0" },
    {
      instructions: "先用 dayflow_status 或读取工具取得最新 version；每次写入只做一个最小业务变更，并把该 version 原样传入 expected_version。遇到 version_conflict 必须停止，重新读取后再决定，禁止盲目重试。周期任务不能整体完成，必须明确 occurrence_date。历史事件只追加，不开放任意 SQL、硬删除、备份恢复或图片文件写入。写入后重新读取目标确认。",
    },
  );

  server.registerTool("dayflow_status", {
    title: "读取 Dayflow 数据库状态",
    description: "校验活动数据源并返回引擎、版本、统计、时区和今天日期。任何写操作前先调用。",
    inputSchema: z.object({}),
    annotations: readAnnotations,
  }, () => runTool(async () => (await service()).status()));

  server.registerTool("dayflow_list_tasks", {
    title: "查询 Dayflow 任务",
    description: "按今日、项目、状态或关键词查询任务，并返回后续写入所需的 version。",
    inputSchema: z.object({
      today: z.boolean().optional(),
      project_id: z.string().min(3).nullable().optional().describe("null 表示无项目任务"),
      status: z.enum(["active", "completed", "overcompleted", "archived"]).optional(),
      query: z.string().max(160).optional(),
      limit: z.number().int().min(1).max(500).optional(),
    }),
    annotations: readAnnotations,
  }, (input) => runTool(async () => (await service()).listTasks({
    today: input.today,
    projectId: input.project_id,
    status: input.status,
    query: input.query,
    limit: input.limit,
  })));

  server.registerTool("dayflow_get_task", {
    title: "读取单个任务",
    description: "按 ID 读取任务、该任务的追加式历史和周期待补信息。",
    inputSchema: z.object({ id: z.string().min(3) }),
    annotations: readAnnotations,
  }, (input) => runTool(async () => (await service()).getTask(input.id)));

  server.registerTool("dayflow_recurrence_backlog", {
    title: "查询周期待补",
    description: "计算指定日期视角的周期任务待补实例；不修改历史。",
    inputSchema: z.object({ date: dateSchema.optional() }),
    annotations: readAnnotations,
  }, (input) => runTool(async () => (await service()).recurrenceBacklog(input.date)));

  server.registerTool("dayflow_list_projects", {
    title: "查询 Dayflow 项目",
    description: "返回全部项目及当前 version。",
    inputSchema: z.object({}),
    annotations: readAnnotations,
  }, () => runTool(async () => (await service()).listProjects()));

  server.registerTool("dayflow_list_achievements", {
    title: "查询 Dayflow 成就",
    description: "返回全部成就及当前 version，不读取或改写图片文件。",
    inputSchema: z.object({}),
    annotations: readAnnotations,
  }, () => runTool(async () => (await service()).listAchievements()));

  server.registerTool("dayflow_list_photos", {
    title: "查询 Dayflow 图片档案",
    description: "按类别或关键词查询照片元数据，不读取图片二进制文件。",
    inputSchema: z.object({ category: z.string().max(80).optional(), query: z.string().max(120).optional(), limit: z.number().int().min(1).max(500).optional() }),
    annotations: readAnnotations,
  }, (input) => runTool(async () => (await service()).listPhotos(input)));

  server.registerTool("dayflow_get_photo", {
    title: "读取单张照片档案",
    description: "读取照片元数据和全部感想时间线，不读取图片二进制文件。",
    inputSchema: z.object({ id: z.string().min(3) }),
    annotations: readAnnotations,
  }, (input) => runTool(async () => (await service()).getPhoto(input.id)));

  server.registerTool("dayflow_create_task", {
    title: "创建 Dayflow 任务",
    description: "创建普通或周期任务并追加 created 历史事件。必须提供最新 expected_version。",
    inputSchema: z.object({
      expected_version: versionSchema,
      title: z.string().trim().min(1).max(160),
      description: z.string().max(4000).optional(),
      project_id: z.string().min(3).nullable().optional(),
      tags: z.array(z.string().min(1).max(32)).optional(),
      priority: prioritySchema.optional(),
      scheduled_date: nullableDateSchema.optional(),
      due_date: nullableDateSchema.optional(),
      recurrence: recurrenceSchema.nullable().optional(),
    }),
    annotations: writeAnnotations,
  }, (input) => runTool(async () => (await service()).createTask({
    expectedVersion: input.expected_version,
    title: input.title,
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.project_id !== undefined ? { projectId: input.project_id } : {}),
    ...(input.tags !== undefined ? { tags: input.tags } : {}),
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    ...(input.scheduled_date !== undefined ? { scheduledDate: input.scheduled_date } : {}),
    ...(input.due_date !== undefined ? { dueDate: input.due_date } : {}),
    ...(input.recurrence !== undefined ? { recurrence: input.recurrence } : {}),
  })));

  server.registerTool("dayflow_update_task", {
    title: "更新 Dayflow 任务",
    description: "最小化更新任务字段并追加 updated 历史。状态变化请使用 dayflow_change_task_state。",
    inputSchema: z.object({
      expected_version: versionSchema,
      id: z.string().min(3),
      title: z.string().trim().min(1).max(160).optional(),
      description: z.string().max(4000).optional(),
      project_id: z.string().min(3).nullable().optional(),
      tags: z.array(z.string().min(1).max(32)).optional(),
      priority: prioritySchema.optional(),
      scheduled_date: nullableDateSchema.optional(),
      due_date: nullableDateSchema.optional(),
      recurrence: recurrenceSchema.nullable().optional(),
    }),
    annotations: writeAnnotations,
  }, (input) => runTool(async () => (await service()).updateTask({
    id: input.id,
    expectedVersion: input.expected_version,
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.project_id !== undefined ? { projectId: input.project_id } : {}),
    ...(input.tags !== undefined ? { tags: input.tags } : {}),
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    ...(input.scheduled_date !== undefined ? { scheduledDate: input.scheduled_date } : {}),
    ...(input.due_date !== undefined ? { dueDate: input.due_date } : {}),
    ...(input.recurrence !== undefined ? { recurrence: input.recurrence } : {}),
  })));

  server.registerTool("dayflow_change_task_state", {
    title: "变更 Dayflow 任务状态",
    description: "完成、超量完成、跳过、恢复或归档任务。周期任务的完成/超量完成/跳过/恢复必须明确 occurrence_date。",
    inputSchema: z.object({
      expected_version: versionSchema,
      id: z.string().min(3),
      action: z.enum(["complete", "overcomplete", "skip", "reopen", "archive"]),
      occurrence_date: dateSchema.optional(),
      completion_note: z.string().max(1000).optional(),
    }),
    annotations: writeAnnotations,
  }, (input) => runTool(async () => (await service()).changeTaskState({
    id: input.id,
    action: input.action,
    occurrenceDate: input.occurrence_date,
    completionNote: input.completion_note,
    expectedVersion: input.expected_version,
  })));

  server.registerTool("dayflow_create_project", {
    title: "创建 Dayflow 项目",
    description: "创建项目。必须提供最新 expected_version。",
    inputSchema: z.object({
      expected_version: versionSchema,
      name: z.string().trim().min(1).max(80),
      description: z.string().max(1000).optional(),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    }),
    annotations: writeAnnotations,
  }, (input) => runTool(async () => (await service()).createProject({
    expectedVersion: input.expected_version,
    name: input.name,
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.color !== undefined ? { color: input.color } : {}),
  })));

  server.registerTool("dayflow_update_project", {
    title: "更新或归档 Dayflow 项目",
    description: "更新项目名称、说明、颜色或 active/archived 状态。不开放硬删除。",
    inputSchema: z.object({
      expected_version: versionSchema,
      id: z.string().min(3),
      name: z.string().trim().min(1).max(80).optional(),
      description: z.string().max(1000).optional(),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      status: z.enum(["active", "archived"]).optional(),
    }),
    annotations: writeAnnotations,
  }, (input) => runTool(async () => (await service()).updateProject({
    id: input.id,
    expectedVersion: input.expected_version,
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.color !== undefined ? { color: input.color } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
  })));

  server.registerTool("dayflow_create_achievement", {
    title: "创建 Dayflow 成就",
    description: "创建不带上传图片的成就。图片仍须通过 Dayflow 页面管理。",
    inputSchema: z.object({
      expected_version: versionSchema,
      name: z.string().trim().min(1).max(100),
      condition: z.string().trim().min(1).max(1000),
      description: z.string().max(3000).optional(),
      experience: z.number().int().min(1).max(10000),
      icon: z.string().min(1).max(16).optional(),
    }),
    annotations: writeAnnotations,
  }, (input) => runTool(async () => (await service()).createAchievement({
    expectedVersion: input.expected_version,
    name: input.name,
    condition: input.condition,
    experience: input.experience,
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.icon !== undefined ? { icon: { type: "preset", value: input.icon } } : {}),
  })));

  server.registerTool("dayflow_update_achievement", {
    title: "更新 Dayflow 成就",
    description: "更新成就文本、经验或预设图标；不开放图片路径和硬删除。",
    inputSchema: z.object({
      expected_version: versionSchema,
      id: z.string().min(3),
      name: z.string().trim().min(1).max(100).optional(),
      condition: z.string().trim().min(1).max(1000).optional(),
      description: z.string().max(3000).optional(),
      experience: z.number().int().min(1).max(10000).optional(),
      icon: z.string().min(1).max(16).optional(),
    }),
    annotations: writeAnnotations,
  }, (input) => runTool(async () => (await service()).updateAchievement({
    id: input.id,
    expectedVersion: input.expected_version,
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.condition !== undefined ? { condition: input.condition } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.experience !== undefined ? { experience: input.experience } : {}),
    ...(input.icon !== undefined ? { icon: { type: "preset", value: input.icon } } : {}),
  })));

  server.registerTool("dayflow_change_achievement_state", {
    title: "变更 Dayflow 成就状态",
    description: "将成就标记为 achieved 或恢复为 locked。",
    inputSchema: z.object({
      expected_version: versionSchema,
      id: z.string().min(3),
      status: z.enum(["achieved", "locked"]),
    }),
    annotations: writeAnnotations,
  }, (input) => runTool(async () => (await service()).changeAchievementState({
    id: input.id,
    status: input.status,
    expectedVersion: input.expected_version,
  })));

  server.registerTool("dayflow_update_photo", {
    title: "更新 Dayflow 照片信息",
    description: "更新照片名称、类别、拍摄时间或地点；不修改原图文件。",
    inputSchema: z.object({
      expected_version: versionSchema,
      id: z.string().min(3),
      name: z.string().trim().min(1).max(120).optional(),
      category: z.string().trim().max(80).optional(),
      captured_at: nullableDateTimeSchema.optional(),
      location: z.string().max(300).optional(),
    }),
    annotations: writeAnnotations,
  }, (input) => runTool(async () => (await service()).updatePhoto({ id: input.id, expectedVersion: input.expected_version, ...(input.name !== undefined ? { name: input.name } : {}), ...(input.category !== undefined ? { category: input.category } : {}), ...(input.captured_at !== undefined ? { capturedAt: input.captured_at } : {}), ...(input.location !== undefined ? { location: input.location } : {}) })));

  server.registerTool("dayflow_add_photo_reflection", {
    title: "追加 Dayflow 照片感想",
    description: "向照片时间线追加一条感想；编辑已有文字请使用 dayflow_update_photo_reflection。",
    inputSchema: z.object({ expected_version: versionSchema, photo_id: z.string().min(3), content: z.string().trim().min(1).max(4000), reflected_at: dateTimeSchema.optional() }),
    annotations: writeAnnotations,
  }, (input) => runTool(async () => (await service()).addPhotoReflection({ photoId: input.photo_id, content: input.content, reflectedAt: input.reflected_at, expectedVersion: input.expected_version })));

  server.registerTool("dayflow_update_photo_reflection", {
    title: "编辑 Dayflow 照片感想",
    description: "修改一条已有照片感想的文本并更新时间；不删除或重排时间线。",
    inputSchema: z.object({ expected_version: versionSchema, reflection_id: z.string().min(3), content: z.string().max(4000) }),
    annotations: writeAnnotations,
  }, (input) => runTool(async () => (await service()).updatePhotoReflection({ reflectionId: input.reflection_id, content: input.content, expectedVersion: input.expected_version })));

  return server;
}
