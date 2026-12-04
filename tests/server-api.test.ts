import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createDataService } from "../server/data-service";
import { createCloudHttpServer, type CloudDataService } from "../server/cloud/http";
import type { ServerConfig } from "../server/cloud/config";
import { createTemporaryDirectory } from "./temporary-directory";

const token = "dayflow-test-token-0123456789abcdef0123456789abcdef";
const pngDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const fakeImageProcessor = {
  validate: () => ({ width: 1, height: 1 }),
  thumbnail: (content: Buffer) => content,
};

type Context = {
  base: string;
  service: CloudDataService;
  config: ServerConfig;
  close: () => Promise<void>;
};

async function withServer(run: (context: Context) => Promise<void>, overrides: Partial<ServerConfig> = {}): Promise<void> {
  const root = await createTemporaryDirectory("dayflow-api-");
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
    maxBodyBytes: 1024 * 1024,
    trustProxy: false,
    allowHttpForLoopback: true,
    sseHeartbeatMs: 60_000,
    authFailureLimit: 5,
    authFailureWindowMs: 60_000,
    serverVersion: "test",
    corsOrigins: ["https://localhost"],
    ...overrides,
  };
  const server = createCloudHttpServer({ service, config, logger: () => undefined });
  const { port } = await server.listen(0, "127.0.0.1");
  try {
    await run({ base: `http://127.0.0.1:${port}`, service, config, close: () => server.close() });
  } finally {
    await server.close();
    service.dispose();
  }
}

function authHeaders(): Record<string, string> {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

async function command(base: string, value: unknown): Promise<Response> {
  return fetch(`${base}/api/v1/commands`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ command: value }),
  });
}

async function* sseEvents(response: Response): AsyncGenerator<{ event: string; data: string }> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        let event = "message";
        const data: string[] = [];
        for (const line of frame.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
        }
        if (data.length) yield { event, data: data.join("\n") };
        boundary = buffer.indexOf("\n\n");
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

test("健康检查无需认证，state 需要令牌", async () => {
  await withServer(async ({ base }) => {
    const live = await fetch(`${base}/health/live`);
    assert.equal(live.status, 200);
    const ready = await fetch(`${base}/health/ready`);
    assert.equal(ready.status, 200);
    const readyBody = await ready.json() as { status: string; version: string };
    assert.equal(readyBody.status, "ready");
    assert.equal(readyBody.version, "db:0");

    const unauthorized = await fetch(`${base}/api/v1/state`);
    assert.equal(unauthorized.status, 401);
    const error = await unauthorized.json() as { error: { code: string } };
    assert.equal(error.error.code, "AUTHENTICATION");

    const authorized = await fetch(`${base}/api/v1/state`, { headers: authHeaders() });
    assert.equal(authorized.status, 200);
    const body = await authorized.json() as { state: { version: string; tasks: unknown[] } };
    assert.equal(body.state.version, "db:0");
    assert.equal(body.state.tasks.length, 0);
  });
});

test("命令创建任务并执行版本冲突保护", async () => {
  await withServer(async ({ base }) => {
    const stateResponse = await fetch(`${base}/api/v1/state`, { headers: authHeaders() });
    const state = (await stateResponse.json() as { state: { version: string } }).state;

    const created = await command(base, { type: "task.create", input: { title: "云端任务" }, version: state.version });
    assert.equal(created.status, 200);
    const payload = await created.json() as { result: { id: string }; state: { version: string; tasks: Array<{ title: string }> } };
    assert.equal(payload.result.id.startsWith("task_"), true);
    assert.equal(payload.state.tasks[0].title, "云端任务");
    assert.equal(payload.state.version, "db:1");

    const conflict = await command(base, { type: "task.create", input: { title: "旧版本" }, version: state.version });
    assert.equal(conflict.status, 409);
    const error = await conflict.json() as { error: { code: string } };
    assert.equal(error.error.code, "CONFLICT");
  });
});

test("非法请求、未知路由和超限请求体被拒绝", async () => {
  await withServer(async ({ base }) => {
    const invalidJson = await fetch(`${base}/api/v1/commands`, {
      method: "POST",
      headers: authHeaders(),
      body: "{not-json",
    });
    assert.equal(invalidJson.status, 400);

    const missingCommand = await fetch(`${base}/api/v1/commands`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({}),
    });
    assert.equal(missingCommand.status, 400);

    const unknown = await fetch(`${base}/api/v1/nope`, { headers: authHeaders() });
    assert.equal(unknown.status, 404);

    const wrongMethod = await fetch(`${base}/api/v1/state`, { method: "POST", headers: authHeaders() });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "GET");
  });
});

test("请求体超过限制返回 413", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/api/v1/commands`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ command: { type: "task.create", input: { title: "x".repeat(4096) } } }),
    });
    assert.equal(response.status, 413);
  }, { maxBodyBytes: 1024 });
});

test("认证失败达到上限后返回 429", async () => {
  await withServer(async ({ base }) => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await fetch(`${base}/api/v1/state`, { headers: { Authorization: "Bearer wrong-token" } });
      assert.equal(response.status, 401);
    }
    const blocked = await fetch(`${base}/api/v1/state`, { headers: { Authorization: "Bearer wrong-token" } });
    assert.equal(blocked.status, 429);
    assert.ok(blocked.headers.get("retry-after"));
  });
});

test("远程模式拒绝按目录批量导入", async () => {
  await withServer(async ({ base }) => {
    const response = await command(base, { type: "photo.batchScan", directory: "C:\\photos", category: "旅行" });
    assert.equal(response.status, 400);
    const body = await response.json() as { error: { code: string; message: string } };
    assert.equal(body.error.code, "VALIDATION");
    assert.match(body.error.message, /批量导入/);
  });
});

test("上传成就图片后可读取原图与缩略图，路径穿越被拒绝", async () => {
  await withServer(async ({ base }) => {
    const saved = await command(base, { type: "achievement.saveAsset", dataUrl: pngDataUrl, kind: "icon" });
    assert.equal(saved.status, 200);
    const savedBody = await saved.json() as { result: { path: string } };
    const filename = savedBody.result.path.split("/").at(-1)!;

    const original = await fetch(`${base}/api/v1/media/achievement/${filename}`, { headers: authHeaders() });
    assert.equal(original.status, 200);
    assert.equal(original.headers.get("content-type"), "image/png");
    assert.ok((await original.arrayBuffer()).byteLength > 0);

    const thumbnail = await fetch(`${base}/api/v1/media/achievement/${filename}?thumbnail=1`, { headers: authHeaders() });
    assert.equal(thumbnail.status, 200);

    const unauthorized = await fetch(`${base}/api/v1/media/achievement/${filename}`);
    assert.equal(unauthorized.status, 401);

    const traversal = await fetch(`${base}/api/v1/media/achievement/..%2F..%2Fsecret`, { headers: authHeaders() });
    assert.equal(traversal.status, 404);
  });
});

test("SSE 推送初始状态和变更状态", async () => {
  await withServer(async ({ base }) => {
    const controller = new AbortController();
    const response = await fetch(`${base}/api/v1/events`, { headers: authHeaders(), signal: controller.signal });
    assert.equal(response.status, 200);
    const events = sseEvents(response);
    const first = await events.next();
    assert.equal(first.value?.event, "state");
    const initial = JSON.parse(first.value!.data) as { state: { version: string } };
    assert.equal(initial.state.version, "db:0");

    const created = await command(base, { type: "task.create", input: { title: "实时任务" } });
    assert.equal(created.status, 200);

    let update: { state: { version: string; tasks: Array<{ title: string }> } } | null = null;
    for (let attempt = 0; attempt < 10 && !update; attempt += 1) {
      const next = await events.next();
      if (next.done) break;
      if (next.value.event === "state") update = JSON.parse(next.value.data) as { state: { version: string; tasks: Array<{ title: string }> } };
    }
    assert.ok(update);
    assert.equal(update!.state.version, "db:1");
    assert.equal(update!.state.tasks[0].title, "实时任务");
    controller.abort();
  });
});

test("完整备份结果不泄露服务器路径", async () => {
  await withServer(async ({ base }) => {
    const created = await command(base, { type: "maintenance.createBackup" });
    assert.equal(created.status, 200);
    const body = await created.json() as { result: Record<string, unknown> };
    assert.equal(typeof body.result.name, "string");
    assert.equal("directory" in body.result, false);

    const listed = await command(base, { type: "maintenance.listBackups" });
    assert.equal(listed.status, 200);
    const list = await listed.json() as { result: Array<{ name: string; valid: boolean }> };
    assert.equal(list.result.length, 1);
    assert.equal(list.result[0].valid, true);
  });
});

test("允许的 Origin 返回 CORS 头且预检无需令牌", async () => {
  await withServer(async ({ base }) => {
    const preflight = await fetch(`${base}/api/v1/state`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://localhost",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization",
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "https://localhost");
    assert.match(preflight.headers.get("access-control-allow-headers") || "", /Authorization/);

    const stateResponse = await fetch(`${base}/api/v1/state`, { headers: { ...authHeaders(), Origin: "https://localhost" } });
    assert.equal(stateResponse.status, 200);
    assert.equal(stateResponse.headers.get("access-control-allow-origin"), "https://localhost");

    const disallowed = await fetch(`${base}/api/v1/state`, { headers: { ...authHeaders(), Origin: "https://evil.example" } });
    assert.equal(disallowed.status, 200);
    assert.equal(disallowed.headers.get("access-control-allow-origin"), null);

    const blockedPreflight = await fetch(`${base}/api/v1/state`, { method: "OPTIONS", headers: { Origin: "https://evil.example" } });
    assert.equal(blockedPreflight.status, 403);
  });
});

test("可信代理要求 HTTPS 头", async () => {
  await withServer(async ({ base }) => {
    const plain = await fetch(`${base}/api/v1/state`, { headers: authHeaders() });
    assert.equal(plain.status, 400);
    const https = await fetch(`${base}/api/v1/state`, { headers: { ...authHeaders(), "X-Forwarded-Proto": "https" } });
    assert.equal(https.status, 200);
  }, { trustProxy: true, allowHttpForLoopback: false });
});
