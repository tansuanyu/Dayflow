import type { DayflowCloudStatus, DayflowDataCommand, DayflowDataResult, DayflowDesktopBridge } from "@/shared/ipc";
import type { AppState } from "@/shared/model";
import { CloudRequestError, type CloudBackend, type CloudClientStatus } from "@/server/cloud-client";
import { createMobileSession, fetchMobileMedia } from "./cloud-transport";
import { clearMobileConfig, readMobileConfig, saveMobileConfig } from "./config-store";

const versionExemptCommands = new Set(["validate", "achievement.saveAsset", "photo.inspect", "maintenance.listBackups"]);
const remoteDisallowedCommands = new Set(["photo.batchScan", "photo.batchProcessNext"]);

let backend: CloudBackend | null = null;
let endpoint: string | null = null;
let token: string | null = null;
let cachedState: AppState | null = null;
let connection: DayflowCloudStatus["connection"] = "unconfigured";
let lastError: string | null = null;
let lastConnectedAt: string | null = null;
let nextRetryAt: string | null = null;
let serverVersion: string | null = null;
let stateUnsubscribe: (() => void) | null = null;
let statusUnsubscribe: (() => void) | null = null;

const stateListeners = new Set<(state: AppState) => void>();
const statusListeners = new Set<(status: DayflowCloudStatus) => void>();

function currentStatus(): DayflowCloudStatus {
  const configured = Boolean(endpoint && token);
  return {
    configured,
    mode: configured ? "remote" : "local",
    connection,
    endpoint,
    lastError,
    lastConnectedAt,
    nextRetryAt,
    serverVersion,
    tokenStored: Boolean(token),
  };
}

function emitStatus(): void {
  const status = currentStatus();
  for (const listener of statusListeners) listener(status);
}

function emitState(state: AppState): void {
  cachedState = state;
  for (const listener of stateListeners) listener(state);
}

function mapBackendStatus(status: CloudClientStatus): void {
  if (status.state === "stopped") return;
  if (status.state === "connected") {
    connection = "connected";
    lastError = null;
    lastConnectedAt = new Date().toISOString();
    nextRetryAt = null;
  } else if (status.state === "auth_failed") {
    connection = "auth_failed";
    lastError = status.lastError || "云端认证失败，请更新访问令牌";
  } else if (status.state === "reconnecting") {
    connection = "reconnecting";
    lastError = status.lastError || lastError;
    nextRetryAt = status.nextRetryAt || null;
  } else {
    connection = "connecting";
  }
  if (status.serverVersion) serverVersion = status.serverVersion;
  emitStatus();
}

function detach(): void {
  stateUnsubscribe?.();
  statusUnsubscribe?.();
  stateUnsubscribe = null;
  statusUnsubscribe = null;
}

function activate(client: CloudBackend, state: AppState): void {
  detach();
  backend = client;
  stateUnsubscribe = client.subscribe((next) => emitState(next));
  statusUnsubscribe = client.subscribeStatus(mapBackendStatus);
  connection = "connected";
  lastError = null;
  lastConnectedAt = new Date().toISOString();
  nextRetryAt = null;
  serverVersion = client.getServerVersion() ?? serverVersion;
  emitState(state);
  emitStatus();
  client.startEvents();
}

function deactivate(): void {
  detach();
  backend?.dispose();
  backend = null;
  connection = endpoint && token ? "fallback" : "unconfigured";
  nextRetryAt = null;
  emitStatus();
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new CloudRequestError("NETWORK", "云端连接超时")), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function requireBackend(): CloudBackend {
  if (!backend) throw new CloudRequestError("AUTHENTICATION", "尚未配置云端连接");
  return backend;
}

async function readState(): Promise<AppState> {
  const state = await requireBackend().readState();
  emitState(state);
  return state;
}

function versioned(command: DayflowDataCommand): DayflowDataCommand {
  if (versionExemptCommands.has(command.type)) return command;
  if ("version" in command && command.version !== undefined) return command;
  const version = cachedState?.version;
  return version ? ({ ...command, version } as DayflowDataCommand) : command;
}

async function execute(command: DayflowDataCommand): Promise<DayflowDataResult> {
  if (remoteDisallowedCommands.has(command.type)) {
    throw new CloudRequestError("VALIDATION", "手机端暂不支持按本地目录批量导入，请使用系统相册导入");
  }
  const result = await requireBackend().execute(versioned(command));
  emitState(result.state);
  return result;
}

export async function initializeMobile(): Promise<DayflowCloudStatus> {
  const config = await readMobileConfig();
  if (!config.endpoint || !config.token) {
    connection = "unconfigured";
    emitStatus();
    return currentStatus();
  }
  try {
    const session = createMobileSession(config.endpoint, config.token);
    endpoint = session.endpoint;
    token = session.token;
    connection = "connecting";
    emitStatus();
    const probe = await withTimeout(session.backend.probe(), 8_000);
    serverVersion = probe.serverVersion;
    activate(session.backend, probe.state);
    return currentStatus();
  } catch (error) {
    backend?.dispose();
    backend = null;
    detach();
    connection = error instanceof CloudRequestError && error.code === "AUTHENTICATION" ? "auth_failed" : "fallback";
    lastError = errorMessage(error);
    emitStatus();
    return currentStatus();
  }
}

async function testCloud(input: { endpoint: string; token: string }) {
  const session = createMobileSession(input.endpoint, input.token);
  try {
    const probe = await withTimeout(session.backend.probe(), 8_000);
    return { serverVersion: probe.serverVersion, latencyMs: probe.latencyMs, stateVersion: probe.state.version };
  } finally {
    session.backend.dispose();
  }
}

async function configureCloud(input: { endpoint: string; token: string }): Promise<DayflowCloudStatus> {
  const session = createMobileSession(input.endpoint, input.token);
  const probe = await withTimeout(session.backend.probe(), 8_000);
  await saveMobileConfig(session.endpoint, session.token);
  backend?.dispose();
  detach();
  endpoint = session.endpoint;
  token = session.token;
  serverVersion = probe.serverVersion;
  activate(session.backend, probe.state);
  return currentStatus();
}

async function disconnectCloud(): Promise<DayflowCloudStatus> {
  deactivate();
  await clearMobileConfig();
  endpoint = null;
  token = null;
  cachedState = null;
  connection = "unconfigured";
  lastError = null;
  lastConnectedAt = null;
  serverVersion = null;
  emitStatus();
  return currentStatus();
}

async function retryCloud(): Promise<DayflowCloudStatus> {
  let session;
  if (!endpoint || !token) {
    const config = await readMobileConfig();
    if (!config.endpoint || !config.token) throw new CloudRequestError("VALIDATION", "尚未配置云端连接");
    session = createMobileSession(config.endpoint, config.token);
    endpoint = session.endpoint;
    token = session.token;
  } else {
    session = createMobileSession(endpoint, token);
  }
  try {
    const probe = await withTimeout(session.backend.probe(), 8_000);
    backend?.dispose();
    detach();
    serverVersion = probe.serverVersion;
    activate(session.backend, probe.state);
    return currentStatus();
  } catch (error) {
    session.backend.dispose();
    connection = error instanceof CloudRequestError && error.code === "AUTHENTICATION" ? "auth_failed" : "fallback";
    lastError = errorMessage(error);
    emitStatus();
    throw error;
  }
}

async function mediaUrl(kind: string, filename: string, thumbnail: boolean): Promise<string> {
  if (!endpoint || !token) throw new Error("尚未配置云端连接");
  return fetchMobileMedia(endpoint, token, kind, filename, thumbnail);
}

const bridge = {
  readState,
  execute,
  onState(listener: (state: AppState) => void) {
    stateListeners.add(listener);
    return () => stateListeners.delete(listener);
  },
  environment: async () => ({
    maximized: false,
    fullscreen: false,
    firstRun: false,
    lock: { enabled: false, locked: false },
    backendMode: "remote" as const,
    platform: "mobile" as const,
  }),
  wallpaperSource: async () => null,
  wallpaperPlaybackStatus: () => undefined,
  lockStatus: async () => ({ enabled: false, locked: false }),
  unlock: async () => ({ enabled: false, locked: false }),
  setLockPassword: async () => {
    throw new Error("手机端不提供进入密码");
  },
  cloudStatus: async () => currentStatus(),
  cloudTest: testCloud,
  cloudConfigure: configureCloud,
  cloudDisconnect: disconnectCloud,
  cloudSwitchToLocal: async (): Promise<DayflowCloudStatus> => {
    throw new Error("手机端没有本地数据；请重试云端或断开连接");
  },
  cloudRetry: retryCloud,
  onCloudStatus(listener: (status: DayflowCloudStatus) => void) {
    statusListeners.add(listener);
    listener(currentStatus());
    return () => statusListeners.delete(listener);
  },
  onCloseRequested: () => () => undefined,
  onShowCover: () => () => undefined,
  respondToClose: async () => false,
  recoveryAction: async () => false,
  diagnostics: async () => {
    throw new Error("手机端不提供桌面诊断");
  },
  openDirectory: async () => false,
  selectPhotoDirectory: async () => null,
  exportDiagnostics: async () => {
    throw new Error("手机端不提供诊断导出");
  },
  completeFirstRun: async () => true,
};

export function installMobileBridge(): void {
  window.__DAYFLOW_MOBILE__ = true;
  window.__dayflowMediaUrl = mediaUrl;
  window.dayflowDesktop = Object.freeze(bridge) as unknown as DayflowDesktopBridge;
}
