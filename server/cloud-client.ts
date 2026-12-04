import type { DayflowDataCommand, DayflowDataResult } from "../shared/ipc";
import type { AppState } from "../shared/model";
import type { AssetKind, AssetResponse } from "./cloud/media";

export type CloudRequestCode = "VALIDATION" | "AUTHENTICATION" | "RATE_LIMIT" | "CONFLICT" | "NOT_FOUND" | "INTERNAL" | "NETWORK";

export class CloudRequestError extends Error {
  readonly code: CloudRequestCode;
  readonly status?: number;

  constructor(code: CloudRequestCode, message: string, status?: number) {
    super(message);
    this.name = "CloudRequestError";
    this.code = code;
    this.status = status;
  }
}

export type CloudConnectionState = "connecting" | "connected" | "reconnecting" | "auth_failed" | "stopped";

export type CloudClientStatus = {
  state: CloudConnectionState;
  lastError?: string;
  nextRetryAt?: string;
  serverVersion?: string;
};

export type CloudBackendOptions = {
  endpoint: string;
  token: string;
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
  mediaTimeoutMs?: number;
  eventIdleTimeoutMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  logger?: (line: string) => void;
};

export type CloudProbeResult = {
  state: AppState;
  serverVersion: string | null;
  latencyMs: number;
};

export type CloudBackend = {
  readonly endpoint: string;
  readState(): Promise<AppState>;
  execute(command: DayflowDataCommand): Promise<DayflowDataResult>;
  readAsset(kind: AssetKind, filename: string, thumbnail?: boolean): Promise<AssetResponse>;
  subscribe(listener: (state: AppState) => void): () => void;
  subscribeStatus(listener: (status: CloudClientStatus) => void): () => void;
  probe(): Promise<CloudProbeResult>;
  getCachedState(): AppState | null;
  getServerVersion(): string | null;
  startEvents(): void;
  stopEvents(): void;
  dispose(): void;
};

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
}

export function normalizeCloudEndpoint(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new CloudRequestError("VALIDATION", "服务器地址格式无效");
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHost(url.hostname))) {
    throw new CloudRequestError("VALIDATION", "服务器地址必须使用 HTTPS（本机调试除外）");
  }
  if (url.username || url.password) throw new CloudRequestError("VALIDATION", "服务器地址不能包含用户名或密码");
  if (url.search || url.hash) throw new CloudRequestError("VALIDATION", "服务器地址不能包含查询参数或片段");
  const pathname = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${pathname}`;
}

export function validateCloudToken(value: string): string {
  const token = value.trim();
  if (token.length < 32) throw new CloudRequestError("VALIDATION", "访问令牌至少需要 32 个字符");
  if (/\s/.test(token)) throw new CloudRequestError("VALIDATION", "访问令牌不能包含空白字符");
  return token;
}

function statusCode(status: number): CloudRequestCode {
  if (status === 401) return "AUTHENTICATION";
  if (status === 404) return "NOT_FOUND";
  if (status === 409) return "CONFLICT";
  if (status === 429) return "RATE_LIMIT";
  if (status === 400 || status === 413 || status === 415) return "VALIDATION";
  return "INTERNAL";
}

async function errorFromResponse(response: Response): Promise<CloudRequestError> {
  let body: { error?: { code?: string; message?: string } } | null = null;
  try {
    body = await response.json() as { error?: { code?: string; message?: string } };
  } catch {
    body = null;
  }
  const code = (body?.error?.code as CloudRequestCode | undefined) || statusCode(response.status);
  const message = body?.error?.message || `云端请求失败（HTTP ${response.status}）`;
  return new CloudRequestError(code, message, response.status);
}

export function createCloudBackend(options: CloudBackendOptions): CloudBackend {
  const token = validateCloudToken(options.token);
  const endpoint = normalizeCloudEndpoint(options.endpoint);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new CloudRequestError("INTERNAL", "当前运行环境缺少 fetch");
  const requestTimeoutMs = options.requestTimeoutMs ?? 20_000;
  const mediaTimeoutMs = options.mediaTimeoutMs ?? 30_000;
  const eventIdleTimeoutMs = options.eventIdleTimeoutMs ?? 45_000;
  const retryBaseMs = options.retryBaseMs ?? 1_000;
  const retryMaxMs = options.retryMaxMs ?? 30_000;
  const logger = options.logger ?? (() => undefined);

  const stateListeners = new Set<(state: AppState) => void>();
  const statusListeners = new Set<(status: CloudClientStatus) => void>();
  let cachedState: AppState | null = null;
  let serverVersion: string | null = null;
  let status: CloudClientStatus = { state: "connecting" };
  let eventsEnabled = false;
  let eventsLoopRunning = false;
  let eventsAbort: AbortController | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let attempt = 0;
  let disposed = false;

  function apiUrl(path: string): string {
    return `${endpoint}/api/v1${path}`;
  }

  function emitState(state: AppState): void {
    cachedState = state;
    for (const listener of stateListeners) listener(state);
  }

  function emitStatus(next: CloudClientStatus): void {
    status = next;
    for (const listener of statusListeners) listener(next);
  }

  async function request(path: string, init: RequestInit = {}, timeoutMs = requestTimeoutMs): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(apiUrl(path), {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(init.headers as Record<string, string> | undefined),
        },
        signal: controller.signal,
      });
      if (!response.ok) throw await errorFromResponse(response);
      return response;
    } catch (error) {
      if (error instanceof CloudRequestError) throw error;
      const cause = (error as { cause?: { code?: string } }).cause?.code;
      const message = controller.signal.aborted
        ? "云端请求超时"
        : cause ? `无法连接云端服务器（${cause}）` : "无法连接云端服务器";
      throw new CloudRequestError("NETWORK", message);
    } finally {
      clearTimeout(timer);
    }
  }

  async function readState(): Promise<AppState> {
    const response = await request("/state");
    const body = await response.json() as { state: AppState };
    emitState(body.state);
    return body.state;
  }

  async function execute(command: DayflowDataCommand): Promise<DayflowDataResult> {
    logger(`cloud command ${command.type}`);
    const response = await request("/commands", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command }),
    });
    const result = await response.json() as DayflowDataResult;
    if (result.state) emitState(result.state);
    return result;
  }

  async function readAsset(kind: AssetKind, filename: string, thumbnail = false): Promise<AssetResponse> {
    const query = thumbnail ? "?thumbnail=1" : "";
    const response = await request(`/media/${kind}/${encodeURIComponent(filename)}${query}`, { headers: { Accept: "image/*" } }, mediaTimeoutMs);
    const content = Buffer.from(await response.arrayBuffer());
    return {
      content,
      contentType: response.headers.get("content-type") || "application/octet-stream",
      cacheControl: response.headers.get("cache-control") || "private, max-age=3600",
    };
  }

  async function probe(): Promise<CloudProbeResult> {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(requestTimeoutMs, 5_000));
    try {
      const response = await fetchImpl(apiUrl("/meta"), {
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
      });
      if (!response.ok) throw await errorFromResponse(response);
      const meta = await response.json() as { serverVersion?: string };
      serverVersion = typeof meta.serverVersion === "string" ? meta.serverVersion : null;
    } catch (error) {
      if (error instanceof CloudRequestError) throw error;
      const cause = (error as { cause?: { code?: string } }).cause?.code;
      const message = controller.signal.aborted
        ? "云端连接超时"
        : cause ? `无法连接云端服务器（${cause}）` : "无法连接云端服务器";
      throw new CloudRequestError("NETWORK", message);
    } finally {
      clearTimeout(timer);
    }
    const state = await readState();
    return { state, serverVersion, latencyMs: Date.now() - started };
  }

  function parseFrame(frame: string): { event: string; data: string } | null {
    let event = "message";
    const data: string[] = [];
    for (const line of frame.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const separator = line.indexOf(":");
      const field = separator >= 0 ? line.slice(0, separator) : line;
      const value = separator >= 0 ? line.slice(separator + 1).replace(/^ /, "") : "";
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
    }
    return data.length ? { event, data: data.join("\n") } : null;
  }

  function scheduleReconnect(reason: string): void {
    if (!eventsEnabled || disposed) return;
    const delay = Math.min(retryMaxMs, retryBaseMs * 2 ** attempt) * (0.85 + Math.random() * 0.3);
    attempt += 1;
    emitStatus({
      state: "reconnecting",
      lastError: reason,
      nextRetryAt: new Date(Date.now() + delay).toISOString(),
      ...(serverVersion ? { serverVersion } : {}),
    });
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void runEventsLoop();
    }, delay);
  }

  async function runEventsLoop(): Promise<void> {
    if (!eventsEnabled || eventsLoopRunning || disposed) return;
    eventsLoopRunning = true;
    const wasReconnect = attempt > 0;
    const controller = new AbortController();
    eventsAbort = controller;
    let idleTimer: NodeJS.Timeout | null = null;
    try {
      emitStatus({ state: wasReconnect ? "reconnecting" : "connecting", ...(serverVersion ? { serverVersion } : {}) });
      const connectTimer = setTimeout(() => controller.abort(), requestTimeoutMs);
      let response: Response;
      try {
        response = await fetchImpl(apiUrl("/events"), {
          headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(connectTimer);
      }
      if (!response.ok) throw await errorFromResponse(response);
      if (!response.body) throw new CloudRequestError("INTERNAL", "云端事件流不可用");

      let lastActivity = Date.now();
      idleTimer = setInterval(() => {
        if (Date.now() - lastActivity > eventIdleTimeoutMs) controller.abort();
      }, Math.min(5_000, eventIdleTimeoutMs));

      attempt = 0;
      emitStatus({ state: "connected", ...(serverVersion ? { serverVersion } : {}) });
      if (wasReconnect) {
        void readState().catch(() => undefined);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      reading: while (eventsEnabled) {
        const { done, value } = await reader.read();
        if (done) break;
        lastActivity = Date.now();
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const parsed = parseFrame(frame);
          if (parsed?.event === "state") {
            try {
              const payload = JSON.parse(parsed.data) as { state: AppState };
              if (payload.state) emitState(payload.state);
            } catch {
              // Ignore a malformed frame; the next full state will resynchronize.
            }
          } else if (parsed?.event === "shutdown") {
            break reading;
          }
          boundary = buffer.indexOf("\n\n");
        }
      }
    } catch (error) {
      if (!eventsEnabled || disposed) return;
      if (error instanceof CloudRequestError && error.code === "AUTHENTICATION") {
        eventsEnabled = false;
        emitStatus({ state: "auth_failed", lastError: "云端认证失败，请更新访问令牌", ...(serverVersion ? { serverVersion } : {}) });
        return;
      }
      const reason = error instanceof CloudRequestError ? error.message : "云端事件流中断";
      scheduleReconnect(reason);
    } finally {
      if (idleTimer) clearInterval(idleTimer);
      if (eventsAbort === controller) eventsAbort = null;
      eventsLoopRunning = false;
    }
    if (eventsEnabled && !disposed && !reconnectTimer) scheduleReconnect("云端事件流已断开");
  }

  function startEvents(): void {
    if (disposed) return;
    eventsEnabled = true;
    if (!eventsLoopRunning && !reconnectTimer) void runEventsLoop();
  }

  function stopEvents(): void {
    eventsEnabled = false;
    attempt = 0;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    eventsAbort?.abort();
    eventsAbort = null;
    emitStatus({ state: "stopped", ...(serverVersion ? { serverVersion } : {}) });
  }

  return {
    endpoint,
    readState,
    execute,
    readAsset,
    probe,
    subscribe(listener) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    subscribeStatus(listener) {
      statusListeners.add(listener);
      listener(status);
      return () => statusListeners.delete(listener);
    },
    getCachedState: () => cachedState,
    getServerVersion: () => serverVersion,
    startEvents,
    stopEvents,
    dispose() {
      disposed = true;
      stopEvents();
      stateListeners.clear();
      statusListeners.clear();
    },
  };
}
