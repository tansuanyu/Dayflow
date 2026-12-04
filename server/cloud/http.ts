import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { DayflowDataCommand } from "../../shared/ipc";
import type { AppState } from "../../shared/model";
import { assertHttps, bearerToken, clientAddress, tokenMatches } from "./auth";
import { assertRemoteCommand, CommandGate, sanitizeCommandResult } from "./commands";
import type { ServerConfig } from "./config";
import { HttpError, toHttpError } from "./errors";
import { serveMedia, type AssetKind, type AssetResponse } from "./media";
import { AuthRateLimiter } from "./rate-limit";
import { SseHub } from "./sse";

export type CloudDataService = {
  getState(): AppState;
  readState(): Promise<AppState>;
  execute(command: unknown): Promise<{ result: unknown; state: AppState }>;
  readAsset(kind: AssetKind, filename: string, thumbnail?: boolean): Promise<AssetResponse>;
  subscribe(listener: (state: AppState) => void): () => void;
  getVersion(): string;
  schemaVersion(): number | null;
  checkReady(): boolean;
};

export type CloudServerOptions = {
  service: CloudDataService;
  config: ServerConfig;
  logger?: (line: string) => void;
};

export type CloudHttpServer = {
  readonly server: Server;
  readonly startedAt: string;
  listen: (port?: number, host?: string) => Promise<{ host: string; port: number }>;
  close: (reason?: string) => Promise<void>;
};

function defaultLogger(line: string): void {
  console.log(line);
}

function sendJson(response: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(body);
}

async function readJsonBody(request: IncomingMessage, maximumBytes: number): Promise<unknown> {
  const contentType = request.headers["content-type"];
  if (typeof contentType !== "string" || !/^application\/json\b/i.test(contentType)) {
    throw new HttpError(415, "VALIDATION", "请求必须使用 application/json");
  }
  const declared = Number(request.headers["content-length"]);
  if (Number.isFinite(declared) && declared > maximumBytes) {
    throw new HttpError(413, "VALIDATION", "请求体超过服务器限制");
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maximumBytes) throw new HttpError(413, "VALIDATION", "请求体超过服务器限制");
    chunks.push(buffer);
  }
  if (!total) throw new HttpError(400, "VALIDATION", "请求体不能为空");
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "VALIDATION", "请求体不是有效 JSON");
  }
}

function isCommand(value: unknown): value is DayflowDataCommand {
  return Boolean(value) && typeof value === "object" && typeof (value as { type?: unknown }).type === "string";
}

export function createCloudHttpServer(options: CloudServerOptions): CloudHttpServer {
  const { service, config } = options;
  const logger = options.logger ?? defaultLogger;
  const gate = new CommandGate();
  const limiter = new AuthRateLimiter(config.authFailureLimit, config.authFailureWindowMs);
  const hub = new SseHub(config.sseHeartbeatMs);
  const startedAt = new Date().toISOString();
  let shuttingDown = false;

  const unsubscribe = service.subscribe((state) => hub.broadcast(state));

  function authenticate(request: IncomingMessage): void {
    const address = clientAddress(request, config.trustProxy);
    const retryAfter = limiter.retryAfter(address);
    if (retryAfter !== null) {
      throw new HttpError(429, "RATE_LIMIT", `尝试次数过多，请在 ${retryAfter} 秒后重试`, { headers: { "Retry-After": String(retryAfter) } });
    }
    const token = bearerToken(request);
    if (!token || !tokenMatches(token, config.token)) {
      limiter.recordFailure(address);
      throw new HttpError(401, "AUTHENTICATION", "访问令牌无效", { headers: { "WWW-Authenticate": 'Bearer realm="dayflow"' } });
    }
    limiter.reset(address);
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const requestId = randomUUID();
    const started = Date.now();
    const address = clientAddress(request, config.trustProxy);
    let responseStatus = 200;
    response.setHeader("x-dayflow-request-id", requestId);
    try {
      const url = new URL(request.url || "/", "http://dayflow.local");
      const pathname = url.pathname;

      if (pathname === "/health/live") {
        responseStatus = 200;
        return sendJson(response, 200, { status: "ok", uptimeSeconds: Math.round(process.uptime()) });
      }
      if (pathname === "/health/ready") {
        const ready = !shuttingDown && service.checkReady();
        responseStatus = ready ? 200 : 503;
        return ready
          ? sendJson(response, 200, { status: "ready", version: service.getVersion(), schemaVersion: service.schemaVersion() })
          : sendJson(response, 503, { status: "unavailable" });
      }

      if (!pathname.startsWith("/api/v1/")) throw new HttpError(404, "NOT_FOUND", "未找到该接口");

      const requestOrigin = request.headers.origin;
      const allowedOrigin = typeof requestOrigin === "string" && config.corsOrigins.includes(requestOrigin) ? requestOrigin : null;
      if (typeof requestOrigin === "string") response.setHeader("Vary", "Origin");
      if (allowedOrigin) {
        response.setHeader("Access-Control-Allow-Origin", allowedOrigin);
        response.setHeader("Access-Control-Expose-Headers", "Content-Type, Content-Length, Cache-Control, X-Content-Type-Options");
      }

      if (request.method === "OPTIONS") {
        assertHttps(request, config);
        if (!allowedOrigin) throw new HttpError(403, "VALIDATION", "Origin 不在允许列表");
        responseStatus = 204;
        response.writeHead(204, {
          "Access-Control-Allow-Origin": allowedOrigin,
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Authorization, Content-Type",
          "Access-Control-Max-Age": "600",
          Vary: "Origin",
        });
        response.end();
        return;
      }

      assertHttps(request, config);
      authenticate(request);

      if (shuttingDown) throw new HttpError(503, "INTERNAL", "服务器正在关闭");

      if (pathname === "/api/v1/meta" && request.method === "GET") {
        responseStatus = 200;
        return sendJson(response, 200, {
          apiVersion: 1,
          serverVersion: config.serverVersion,
          schemaVersion: service.schemaVersion(),
          stateVersion: service.getVersion(),
          startedAt,
        });
      }

      if (pathname === "/api/v1/state") {
        if (request.method !== "GET") throw new HttpError(405, "VALIDATION", "只支持 GET", { headers: { Allow: "GET" } });
        const state = await gate.run(() => service.readState());
        responseStatus = 200;
        return sendJson(response, 200, { state });
      }

      if (pathname === "/api/v1/commands") {
        if (request.method !== "POST") throw new HttpError(405, "VALIDATION", "只支持 POST", { headers: { Allow: "POST" } });
        const body = await readJsonBody(request, config.maxBodyBytes);
        const command = body && typeof body === "object" ? (body as { command?: unknown }).command : undefined;
        if (!isCommand(command)) throw new HttpError(400, "VALIDATION", "缺少有效的 command");
        assertRemoteCommand(command);
        const result = await gate.run(() => service.execute(command));
        responseStatus = 200;
        return sendJson(response, 200, {
          result: sanitizeCommandResult(command.type, result.result),
          state: result.state,
        });
      }

      if (pathname === "/api/v1/events") {
        if (request.method !== "GET") throw new HttpError(405, "VALIDATION", "只支持 GET", { headers: { Allow: "GET" } });
        responseStatus = 200;
        hub.add(request, response, service.getState());
        return;
      }

      const media = pathname.match(/^\/api\/v1\/media\/([^/]+)\/([^/]+)$/);
      if (media) {
        if (request.method !== "GET" && request.method !== "HEAD") {
          throw new HttpError(405, "VALIDATION", "只支持 GET 或 HEAD", { headers: { Allow: "GET, HEAD" } });
        }
        await serveMedia(request, response, (kind, filename, thumbnail) => service.readAsset(kind, filename, thumbnail), media[1], media[2], url.searchParams);
        responseStatus = 200;
        return;
      }

      throw new HttpError(404, "NOT_FOUND", "未找到该接口");
    } catch (error) {
      const httpError = toHttpError(error);
      responseStatus = httpError.status;
      if (httpError.status >= 500) {
        logger(`request=${requestId} internal error: ${error instanceof Error ? error.stack || error.message : String(error)}`);
      }
      if (response.headersSent) {
        response.end();
      } else {
        sendJson(response, httpError.status, {
          error: {
            code: httpError.code,
            message: httpError.message,
            requestId,
            ...(httpError.issues ? { issues: httpError.issues } : {}),
          },
        }, httpError.headers);
      }
    } finally {
      logger(`${request.method || "-"} ${request.url || "-"} ${responseStatus} ${Date.now() - started}ms ip=${address} request=${requestId}`);
    }
  }

  const server = createServer((request, response) => {
    void handle(request, response);
  });
  server.headersTimeout = 30_000;
  server.requestTimeout = 120_000;
  server.keepAliveTimeout = 65_000;
  server.maxRequestsPerSocket = 1_000;
  server.on("clientError", (_error, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  });

  return {
    server,
    startedAt,
    listen(port = config.port, host = config.host) {
      return new Promise((resolve, reject) => {
        const onError = (error: Error) => {
          server.off("listening", onListening);
          reject(error);
        };
        const onListening = () => {
          server.off("error", onError);
          const address = server.address();
          resolve({ host, port: typeof address === "object" && address ? address.port : port });
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(port, host);
      });
    },
    async close(reason = "server_shutdown") {
      if (shuttingDown) return;
      shuttingDown = true;
      unsubscribe();
      hub.shutdown(reason);
      await new Promise<void>((resolve) => server.close(() => resolve()));
      hub.close();
      server.closeAllConnections?.();
    },
  };
}
