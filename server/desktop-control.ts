import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { connect } from "node:net";
import os from "node:os";
import path from "node:path";
import type { DayflowDataCommand, DayflowDataResult } from "../shared/ipc";
import type { Achievement, AppState, Photo, PhotoReflection, Project, Task } from "../shared/model";
import type { RuntimeDataStore } from "./runtime-store";

const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 800;
const REQUEST_TIMEOUT_MS = 30_000;

export class DesktopControlError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "DesktopControlError";
    this.code = code;
  }
}

export type DesktopControlPaths = {
  userDataRoot: string;
  pipePath: string;
  tokenPath: string;
};

export type DesktopBackendStatus = {
  configured: boolean;
  mode: "local" | "remote";
  connection: string;
  endpoint: string | null;
  lastError: string | null;
  serverVersion: string | null;
};

type ControlResponse = {
  ok: boolean;
  status?: DesktopBackendStatus;
  state?: AppState;
  result?: DayflowDataResult;
  closing?: boolean;
  error?: { code?: string; message?: string };
};

export function resolveDesktopControlPaths(environment: Record<string, string | undefined> = process.env): DesktopControlPaths | null {
  if (process.platform !== "win32") return null;
  const configuredRoot = environment.DAYFLOW_USER_DATA_DIR;
  const appData = environment.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");
  const userDataRoot = configuredRoot ? path.resolve(configuredRoot) : path.join(appData, "Dayflow");
  const hash = createHash("sha256").update(userDataRoot.toLowerCase()).digest("hex").slice(0, 12);
  return {
    userDataRoot,
    pipePath: `\\\\.\\pipe\\dayflow-desktop-${hash}`,
    tokenPath: path.join(userDataRoot, "runtime", "control-token"),
  };
}

async function readControlToken(paths: DesktopControlPaths): Promise<string> {
  try {
    const token = (await readFile(paths.tokenPath, "utf8")).trim();
    if (!token) throw new Error("empty token");
    return token;
  } catch {
    throw new DesktopControlError("UNAVAILABLE", "桌面端控制令牌不可用，请确认 Dayflow 桌面端正在运行");
  }
}

function sendControl(paths: DesktopControlPaths, payload: Record<string, unknown>, timeoutMs: number): Promise<ControlResponse> {
  return new Promise((resolve, reject) => {
    const socket = connect(paths.pipePath);
    let settled = false;
    let buffer = "";
    const timerRef: { value?: NodeJS.Timeout } = {};
    const finish = (error: Error | null, value?: ControlResponse) => {
      if (settled) return;
      settled = true;
      if (timerRef.value) clearTimeout(timerRef.value);
      socket.destroy();
      if (error) reject(error);
      else resolve(value as ControlResponse);
    };
    timerRef.value = setTimeout(() => finish(new DesktopControlError("TIMEOUT", "桌面端响应超时")), timeoutMs);
    socket.setEncoding("utf8");
    socket.once("connect", () => socket.write(`${JSON.stringify(payload)}\n`));
    socket.on("data", (chunk) => {
      buffer += String(chunk);
      if (buffer.length > MAX_RESPONSE_BYTES) finish(new DesktopControlError("VALIDATION", "桌面端响应过大"));
    });
    socket.once("end", () => {
      let parsed: ControlResponse;
      try {
        parsed = JSON.parse(buffer) as ControlResponse;
      } catch {
        finish(new DesktopControlError("INVALID_RESPONSE", "桌面端返回了无效响应"));
        return;
      }
      if (!parsed.ok) {
        finish(new DesktopControlError(parsed.error?.code ?? "INTERNAL", parsed.error?.message ?? "桌面端请求失败"));
        return;
      }
      finish(null, parsed);
    });
    socket.once("error", (error) => finish(new DesktopControlError("UNAVAILABLE", `无法连接桌面端：${error.message}`)));
  });
}

async function request(paths: DesktopControlPaths, payload: Record<string, unknown>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<ControlResponse> {
  const token = await readControlToken(paths);
  return sendControl(paths, { ...payload, token }, timeoutMs);
}

export async function probeDesktopControl(paths: DesktopControlPaths): Promise<DesktopBackendStatus | null> {
  try {
    const response = await request(paths, { op: "status" }, PROBE_TIMEOUT_MS);
    return response.status ?? null;
  } catch {
    return null;
  }
}

export async function isCloudConfigured(userDataRoot: string): Promise<boolean> {
  try {
    const raw = JSON.parse(await readFile(path.join(userDataRoot, "cloud.json"), "utf8")) as {
      endpoint?: unknown;
      token?: { data?: unknown };
    };
    return Boolean(
      typeof raw.endpoint === "string" && raw.endpoint.length > 0
      && raw.token && typeof raw.token === "object" && typeof raw.token.data === "string" && raw.token.data.length > 0,
    );
  } catch {
    return false;
  }
}

export class DesktopDataStore {
  private state: AppState | null = null;

  constructor(private readonly paths: DesktopControlPaths, private readonly status: DesktopBackendStatus) {}

  getStatus(): DesktopBackendStatus {
    return this.status;
  }

  getState(): AppState {
    if (!this.state) throw new DesktopControlError("UNAVAILABLE", "桌面端数据尚未加载");
    return this.state;
  }

  async refresh(): Promise<void> {
    const response = await request(this.paths, { op: "state" });
    if (!response.state) throw new DesktopControlError("INVALID_RESPONSE", "桌面端未返回数据");
    this.state = response.state;
  }

  async validate(): Promise<unknown> {
    return this.execute({ type: "validate" });
  }

  async createTask(input: Partial<Task> & Pick<Task, "title">, version?: string): Promise<Task> {
    return await this.execute({ type: "task.create", input, ...(version ? { version } : {}) }) as Task;
  }

  async updateTask(id: string, input: Partial<Task>, version?: string): Promise<Task> {
    return await this.execute({ type: "task.update", id, input, ...(version ? { version } : {}) }) as Task;
  }

  async taskAction(
    id: string,
    action: "complete" | "overcomplete" | "skip" | "reopen",
    occurrenceDate?: string,
    version?: string,
    completionNote?: string,
  ): Promise<Task> {
    return await this.execute({
      type: "task.action",
      id,
      action,
      ...(occurrenceDate !== undefined ? { occurrenceDate } : {}),
      ...(completionNote !== undefined ? { completionNote } : {}),
      ...(version ? { version } : {}),
    }) as Task;
  }

  async createProject(input: Partial<Project> & Pick<Project, "name">, version?: string): Promise<Project> {
    return await this.execute({ type: "project.create", input, ...(version ? { version } : {}) }) as Project;
  }

  async updateProject(id: string, input: Partial<Project>, version?: string): Promise<Project> {
    return await this.execute({ type: "project.update", id, input, ...(version ? { version } : {}) }) as Project;
  }

  async createAchievement(input: Partial<Achievement> & Pick<Achievement, "name" | "condition" | "experience">, version?: string): Promise<Achievement> {
    return await this.execute({ type: "achievement.create", input, ...(version ? { version } : {}) }) as Achievement;
  }

  async updateAchievement(id: string, input: Partial<Achievement>, version?: string): Promise<Achievement> {
    return await this.execute({ type: "achievement.update", id, input, ...(version ? { version } : {}) }) as Achievement;
  }

  async setAchievementStatus(id: string, status: "achieved" | "locked", version?: string): Promise<Achievement> {
    return await this.execute({ type: "achievement.status", id, status, ...(version ? { version } : {}) }) as Achievement;
  }

  async deleteAchievement(id: string, version?: string): Promise<unknown> {
    return await this.execute({ type: "achievement.delete", id, ...(version ? { version } : {}) });
  }

  async updatePhoto(
    id: string,
    input: Partial<Pick<Photo, "name" | "category" | "capturedAt" | "location" | "latitude" | "longitude">>,
    version?: string,
  ): Promise<Photo> {
    return await this.execute({ type: "photo.update", id, input, ...(version ? { version } : {}) }) as Photo;
  }

  async addPhotoReflection(photoId: string, content: string, reflectedAt?: string, version?: string): Promise<PhotoReflection> {
    return await this.execute({
      type: "photo.addReflection",
      photoId,
      content,
      ...(reflectedAt !== undefined ? { reflectedAt } : {}),
      ...(version ? { version } : {}),
    }) as PhotoReflection;
  }

  async updatePhotoReflection(reflectionId: string, content: string, version?: string): Promise<PhotoReflection> {
    return await this.execute({ type: "photo.updateReflection", reflectionId, content, ...(version ? { version } : {}) }) as PhotoReflection;
  }

  dispose(): void {
    this.state = null;
  }

  private async execute(command: DayflowDataCommand): Promise<unknown> {
    const response = await request(this.paths, { op: "execute", command });
    if (!response.result) throw new DesktopControlError("INVALID_RESPONSE", "桌面端未返回执行结果");
    this.state = response.result.state;
    return response.result.result;
  }
}

export async function openDesktopDataStore(paths: DesktopControlPaths): Promise<DesktopDataStore | null> {
  const status = await probeDesktopControl(paths);
  if (!status) return null;
  const store = new DesktopDataStore(paths, status);
  await store.refresh();
  return store;
}

export function asRuntimeDataStore(store: DesktopDataStore): RuntimeDataStore {
  return store as unknown as RuntimeDataStore;
}
