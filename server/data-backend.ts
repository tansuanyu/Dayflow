import type { DayflowDataCommand, DayflowDataResult } from "../shared/ipc";
import type { AppState } from "../shared/model";
import { assertRemoteCommand } from "./cloud/commands";
import type { AssetKind, AssetResponse } from "./cloud/media";
import { CloudRequestError, createCloudBackend, normalizeCloudEndpoint, type CloudBackend, type CloudClientStatus } from "./cloud-client";
import { createDataService, type StorageMode } from "./data-service";

export type BackendMode = "local" | "remote";
export type CloudConnection = "unconfigured" | "connecting" | "connected" | "reconnecting" | "auth_failed" | "fallback" | "local";

export type BackendStatus = {
  configured: boolean;
  mode: BackendMode;
  connection: CloudConnection;
  endpoint: string | null;
  lastError: string | null;
  lastConnectedAt: string | null;
  nextRetryAt: string | null;
  serverVersion: string | null;
  tokenStored: boolean;
};

export type CloudConfigSnapshot = {
  configured: boolean;
  endpoint?: string;
  token?: string;
  error?: string;
};

export type CloudConfigStore = {
  read(): Promise<CloudConfigSnapshot>;
  write(input: { endpoint: string; token: string }): Promise<void>;
  clear(): Promise<void>;
};

export type LocalService = Awaited<ReturnType<typeof createDataService>>;

export type DataBackendManagerOptions = {
  localServiceOptions: Parameters<typeof createDataService>[0];
  createLocalService?: (options: Parameters<typeof createDataService>[0]) => Promise<LocalService>;
  cloudConfig: CloudConfigStore;
  createRemoteClient?: (input: { endpoint: string; token: string }) => CloudBackend;
  logger?: (line: string) => void;
  probeTimeoutMs?: number;
  retryBaseMs?: number;
};

export type CloudTestResult = { serverVersion: string | null; latencyMs: number; stateVersion: string };

export type DataBackendManager = {
  readonly mode: BackendMode;
  readonly storageMode: StorageMode;
  readonly storageSource: "default" | "marker" | "environment" | "remote";
  readonly databasePath: string;
  start(): Promise<void>;
  getState(): AppState;
  readState(): Promise<AppState>;
  execute(command: DayflowDataCommand): Promise<DayflowDataResult>;
  readAsset(kind: AssetKind, filename: string, thumbnail?: boolean): Promise<AssetResponse>;
  subscribe(listener: (state: AppState) => void): () => void;
  subscribeStatus(listener: (status: BackendStatus) => void): () => void;
  getStatus(): BackendStatus;
  testCloud(input: { endpoint: string; token: string }): Promise<CloudTestResult>;
  configureCloud(input: { endpoint: string; token: string }): Promise<BackendStatus>;
  disconnectCloud(): Promise<BackendStatus>;
  switchToLocal(): Promise<BackendStatus>;
  retryCloud(): Promise<BackendStatus>;
  dispose(): void;
};

const versionExemptCommands = new Set(["validate", "achievement.saveAsset", "photo.inspect", "maintenance.listBackups"]);

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new CloudRequestError("NETWORK", message)), timeoutMs);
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

export function createDataBackendManager(options: DataBackendManagerOptions): DataBackendManager {
  const logger = options.logger ?? (() => undefined);
  const createLocalService = options.createLocalService ?? createDataService;
  const createRemoteClient = options.createRemoteClient ?? ((input) => createCloudBackend(input));
  const probeTimeoutMs = options.probeTimeoutMs ?? 3_000;

  let mode: BackendMode = "local";
  let localService: LocalService | null = null;
  let remote: CloudBackend | null = null;
  let remoteStateUnsubscribe: (() => void) | null = null;
  let remoteStatusUnsubscribe: (() => void) | null = null;
  let cachedState: AppState | null = null;
  let status: BackendStatus = {
    configured: false,
    mode: "local",
    connection: "unconfigured",
    endpoint: null,
    lastError: null,
    lastConnectedAt: null,
    nextRetryAt: null,
    serverVersion: null,
    tokenStored: false,
  };
  const stateListeners = new Set<(state: AppState) => void>();
  const statusListeners = new Set<(status: BackendStatus) => void>();

  function emitState(state: AppState): void {
    cachedState = state;
    for (const listener of stateListeners) listener(state);
  }

  function setStatus(patch: Partial<BackendStatus>): void {
    status = { ...status, ...patch, mode };
    for (const listener of statusListeners) listener({ ...status });
  }

  function getStatus(): BackendStatus {
    return { ...status, mode };
  }

  async function ensureLocal(): Promise<LocalService> {
    if (!localService) {
      localService = await createLocalService(options.localServiceOptions);
      logger(`local data service ready (${localService.storageMode})`);
    }
    return localService;
  }

  function detachRemote(): void {
    remoteStateUnsubscribe?.();
    remoteStatusUnsubscribe?.();
    remoteStateUnsubscribe = null;
    remoteStatusUnsubscribe = null;
  }

  function handleRemoteStatus(next: CloudClientStatus): void {
    if (mode !== "remote") return;
    if (next.state === "stopped") return;
    const connection: CloudConnection = next.state === "connected"
      ? "connected"
      : next.state === "auth_failed"
        ? "auth_failed"
        : next.state === "reconnecting"
          ? "reconnecting"
          : "connecting";
    setStatus({
      connection,
      lastError: next.lastError ?? (connection === "connected" ? null : status.lastError),
      nextRetryAt: next.nextRetryAt ?? (connection === "reconnecting" ? status.nextRetryAt : null),
      serverVersion: next.serverVersion ?? status.serverVersion,
      ...(connection === "connected" ? { lastConnectedAt: new Date().toISOString() } : {}),
    });
  }

  function attachRemote(client: CloudBackend): void {
    detachRemote();
    remote = client;
    remoteStateUnsubscribe = client.subscribe((state) => {
      if (mode === "remote") emitState(state);
    });
    remoteStatusUnsubscribe = client.subscribeStatus(handleRemoteStatus);
  }

  function activateRemote(client: CloudBackend, state: AppState): void {
    mode = "remote";
    attachRemote(client);
    client.startEvents();
    setStatus({
      configured: true,
      connection: "connected",
      endpoint: client.endpoint,
      lastError: null,
      nextRetryAt: null,
      lastConnectedAt: new Date().toISOString(),
      serverVersion: client.getServerVersion() ?? status.serverVersion,
      tokenStored: true,
    });
    emitState(state);
  }

  function activateLocal(state?: AppState): void {
    mode = "local";
    const nextState = state ?? cachedState ?? localService?.getState();
    if (nextState) emitState(nextState);
  }

  function currentVersion(): string | undefined {
    if (mode === "remote") return cachedState?.version;
    return localService?.getState().version ?? cachedState?.version;
  }

  function versioned(command: DayflowDataCommand): DayflowDataCommand {
    if (versionExemptCommands.has(command.type)) return command;
    if ("version" in command && command.version !== undefined) return command;
    const version = currentVersion();
    return version ? ({ ...command, version } as DayflowDataCommand) : command;
  }

  async function start(): Promise<void> {
    let config: CloudConfigSnapshot;
    try {
      config = await options.cloudConfig.read();
    } catch (error) {
      config = { configured: false, error: errorMessage(error) };
    }
    status = { ...status, configured: config.configured, tokenStored: Boolean(config.token), endpoint: config.endpoint ?? null };

    if (!config.configured || !config.endpoint || !config.token) {
      const local = await ensureLocal();
      activateLocal(local.getState());
      setStatus({
        configured: false,
        connection: config.error ? "fallback" : "unconfigured",
        lastError: config.error ?? (config.configured ? "云端配置不完整" : null),
      });
      return;
    }

    setStatus({ connection: "connecting" });
    const client = createRemoteClient({ endpoint: config.endpoint, token: config.token });
    try {
      const probe = await withTimeout(client.probe(), probeTimeoutMs, "云端连接超时");
      activateRemote(client, probe.state);
      logger(`remote backend connected (${client.endpoint})`);
    } catch (error) {
      client.dispose();
      const local = await ensureLocal();
      activateLocal(local.getState());
      setStatus({
        configured: true,
        connection: "fallback",
        endpoint: config.endpoint,
        lastError: error instanceof CloudRequestError && error.code === "AUTHENTICATION"
          ? "云端认证失败，已使用本地数据"
          : `云端不可用，已使用本地数据：${errorMessage(error)}`,
        serverVersion: null,
      });
      logger(`remote probe failed: ${errorMessage(error)}`);
    }
  }

  async function readState(): Promise<AppState> {
    if (mode === "remote" && remote) {
      const state = await remote.readState();
      emitState(state);
      return state;
    }
    const local = await ensureLocal();
    const state = await local.readState();
    emitState(state);
    return state;
  }

  async function execute(command: DayflowDataCommand): Promise<DayflowDataResult> {
    const prepared = versioned(command);
    if (mode === "remote" && remote) {
      assertRemoteCommand(prepared);
      try {
        const result = await remote.execute(prepared);
        emitState(result.state);
        return result;
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === "AUTHENTICATION") {
          setStatus({ connection: "auth_failed", lastError: errorMessage(error) });
        } else if (code === "NETWORK") {
          setStatus({ connection: "reconnecting", lastError: errorMessage(error) });
        }
        throw error;
      }
    }
    const local = await ensureLocal();
    const result = await local.execute(prepared);
    emitState(result.state);
    return result;
  }

  async function readAsset(kind: AssetKind, filename: string, thumbnail = false): Promise<AssetResponse> {
    if (mode === "remote" && remote) return remote.readAsset(kind, filename, thumbnail);
    const local = await ensureLocal();
    return local.readAsset(kind, filename, thumbnail);
  }

  async function testCloud(input: { endpoint: string; token: string }): Promise<CloudTestResult> {
    const client = createRemoteClient({ endpoint: normalizeCloudEndpoint(input.endpoint), token: input.token });
    try {
      const probe = await client.probe();
      return { serverVersion: probe.serverVersion, latencyMs: probe.latencyMs, stateVersion: probe.state.version };
    } finally {
      client.dispose();
    }
  }

  async function configureCloud(input: { endpoint: string; token: string }): Promise<BackendStatus> {
    const endpoint = normalizeCloudEndpoint(input.endpoint);
    const client = createRemoteClient({ endpoint, token: input.token });
    const probe = await client.probe();
    try {
      await options.cloudConfig.write({ endpoint, token: input.token });
    } catch (error) {
      client.dispose();
      throw error;
    }
    try {
      remote?.dispose();
      detachRemote();
      activateRemote(client, probe.state);
      return getStatus();
    } catch (error) {
      client.dispose();
      remote = null;
      mode = "local";
      throw error;
    }
  }

  async function switchToLocal(): Promise<BackendStatus> {
    const local = await ensureLocal();
    detachRemote();
    remote?.dispose();
    remote = null;
    activateLocal(local.getState());
    setStatus({ connection: "local", lastError: null, nextRetryAt: null, lastConnectedAt: null });
    return getStatus();
  }

  async function disconnectCloud(): Promise<BackendStatus> {
    await switchToLocal();
    await options.cloudConfig.clear();
    setStatus({
      configured: false,
      connection: "unconfigured",
      endpoint: null,
      lastError: null,
      lastConnectedAt: null,
      nextRetryAt: null,
      serverVersion: null,
      tokenStored: false,
    });
    return getStatus();
  }

  async function retryCloud(): Promise<BackendStatus> {
    const config = await options.cloudConfig.read();
    if (!config.configured || !config.endpoint || !config.token) {
      throw new CloudRequestError("VALIDATION", "尚未配置云端连接");
    }
    const client = createRemoteClient({ endpoint: config.endpoint, token: config.token });
    try {
      const probe = await client.probe();
      remote?.dispose();
      detachRemote();
      activateRemote(client, probe.state);
      return getStatus();
    } catch (error) {
      client.dispose();
      setStatus({ connection: "fallback", lastError: errorMessage(error), endpoint: config.endpoint });
      throw error;
    }
  }

  return {
    get mode() {
      return mode;
    },
    get storageMode(): StorageMode {
      return mode === "remote" ? "sqlite" : localService?.storageMode ?? "sqlite";
    },
    get storageSource() {
      return mode === "remote" ? "remote" : localService?.storageSource ?? "default";
    },
    get databasePath() {
      return mode === "remote" ? "" : localService?.databasePath ?? "";
    },
    start,
    getState() {
      if (cachedState) return cachedState;
      if (localService) return localService.getState();
      throw new Error("Dayflow 数据服务尚未初始化");
    },
    readState,
    execute,
    readAsset,
    subscribe(listener) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    subscribeStatus(listener) {
      statusListeners.add(listener);
      listener({ ...status, mode });
      return () => statusListeners.delete(listener);
    },
    getStatus,
    testCloud,
    configureCloud,
    disconnectCloud,
    switchToLocal,
    retryCloud,
    dispose() {
      detachRemote();
      remote?.dispose();
      remote = null;
      localService?.dispose();
      localService = null;
      stateListeners.clear();
      statusListeners.clear();
    },
  };
}
