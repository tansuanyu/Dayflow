import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createDataService } from "../server/data-service";
import { createCloudHttpServer } from "../server/cloud/http";
import type { ServerConfig } from "../server/cloud/config";
import { createCloudBackend, normalizeCloudEndpoint, CloudRequestError, type CloudClientStatus } from "../server/cloud-client";
import type { AppState } from "../shared/model";
import { createTemporaryDirectory } from "./temporary-directory";

const token = "dayflow-client-token-0123456789abcdef0123456789abcdef";
const pngDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const fakeImageProcessor = {
  validate: () => ({ width: 1, height: 1 }),
  thumbnail: (content: Buffer) => content,
};

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("等待条件超时");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function withCloudServer(run: (context: { base: string; close: () => Promise<void> }) => Promise<void>): Promise<void> {
  const root = await createTemporaryDirectory("dayflow-client-");
  const dataDir = path.join(root, "data");
  const backupDir = path.join(root, "backups");
  const databasePath = path.join(dataDir, "dayflow.sqlite3");
  const service = await createDataService({
    dataDir,
    backupRoot: backupDir,
    databasePath,
    storageMode: "sqlite",
    watchFiles: false,
    bootstrapEmptyDatabase: true,
    imageProcessor: fakeImageProcessor,
  });
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    dataDir,
    databasePath,
    backupDir,
    token,
    maxBodyBytes: 2 * 1024 * 1024,
    trustProxy: false,
    allowHttpForLoopback: true,
    sseHeartbeatMs: 60_000,
    authFailureLimit: 100,
    authFailureWindowMs: 60_000,
    serverVersion: "test",
    corsOrigins: ["https://localhost"],
  };
  const server = createCloudHttpServer({ service, config, logger: () => undefined });
  const { port } = await server.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${port}`;
  try {
    await run({ base, close: () => server.close() });
  } finally {
    await server.close();
    service.dispose();
  }
}

async function sendCommand(base: string, value: unknown): Promise<Response> {
  return fetch(`${base}/api/v1/commands`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ command: value }),
  });
}

test("云端客户端读取状态、执行命令并映射错误码", async () => {
  await withCloudServer(async ({ base }) => {
    const client = createCloudBackend({ endpoint: base, token });
    try {
      const state = await client.readState();
      assert.equal(state.version, "db:0");
      assert.equal(state.tasks.length, 0);

      const result = await client.execute({ type: "task.create", input: { title: "客户端任务" }, version: state.version });
      assert.equal(result.state.tasks[0].title, "客户端任务");
      assert.equal(result.state.version, "db:1");

      const wrong = createCloudBackend({ endpoint: base, token: "w".repeat(48) });
      try {
        await assert.rejects(() => wrong.readState(), (error: unknown) => error instanceof CloudRequestError && error.code === "AUTHENTICATION");
      } finally {
        wrong.dispose();
      }
    } finally {
      client.dispose();
    }
  });
});

test("云端客户端通过 SSE 接收变更并支持媒体代理", async () => {
  await withCloudServer(async ({ base }) => {
    const client = createCloudBackend({ endpoint: base, token, retryBaseMs: 50 });
    const states: AppState[] = [];
    const statuses: CloudClientStatus[] = [];
    client.subscribe((state) => states.push(state));
    client.subscribeStatus((status) => statuses.push(status));
    try {
      const initial = await client.readState();
      client.startEvents();
      await waitFor(() => statuses.some((status) => status.state === "connected"));

      const saved = await sendCommand(base, { type: "achievement.saveAsset", dataUrl: pngDataUrl, kind: "icon" });
      assert.equal(saved.status, 200);
      const savedBody = await saved.json() as { result: { path: string } };
      const filename = savedBody.result.path.split("/").at(-1)!;
      const asset = await client.readAsset("achievement", filename, true);
      assert.match(asset.contentType, /^image\/(jpeg|png)$/);
      assert.ok(asset.content.length > 0);

      await sendCommand(base, { type: "task.create", input: { title: "SSE 任务" }, version: initial.version });
      await waitFor(() => states.some((state) => state.version === "db:1" && state.tasks.some((task) => task.title === "SSE 任务")));
    } finally {
      client.dispose();
    }
  });
});

test("事件流断开后进入重连状态并停止重连", async () => {
  await withCloudServer(async ({ base, close }) => {
    const client = createCloudBackend({ endpoint: base, token, retryBaseMs: 40, retryMaxMs: 80 });
    const statuses: CloudClientStatus[] = [];
    client.subscribeStatus((status) => statuses.push(status));
    try {
      await client.readState();
      client.startEvents();
      await waitFor(() => statuses.some((status) => status.state === "connected"));
      await close();
      await waitFor(() => statuses.some((status) => status.state === "reconnecting"));
      client.stopEvents();
      assert.ok(statuses.some((status) => status.state === "stopped"));
    } finally {
      client.dispose();
    }
  });
});

test("服务器地址规范化与 HTTPS 校验", () => {
  assert.equal(normalizeCloudEndpoint("https://data.example.com/"), "https://data.example.com");
  assert.equal(normalizeCloudEndpoint("https://data.example.com/dayflow-api/"), "https://data.example.com/dayflow-api");
  assert.equal(normalizeCloudEndpoint("http://127.0.0.1:8787"), "http://127.0.0.1:8787");
  assert.throws(() => normalizeCloudEndpoint("http://example.com"), CloudRequestError);
  assert.throws(() => normalizeCloudEndpoint("https://example.com?a=1"), CloudRequestError);
});
