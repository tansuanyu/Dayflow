import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DesktopDataStore, probeDesktopControl, type DesktopControlPaths } from "../server/desktop-control";
import type { AppState } from "../shared/model";

const require = createRequire(import.meta.url);
const { createControlServer } = require("../desktop/control-server.cjs") as {
  createControlServer: (options: {
    pipePath: string;
    tokenPath: string;
    getDataService: () => {
      getStatus: () => Record<string, unknown>;
      readState: () => Promise<AppState>;
      execute: (command: { type: string }) => Promise<{ result: unknown; state: AppState }>;
    };
    onClose: () => void;
    errorCode: (error: unknown) => string;
    log?: (line: string) => void;
  }) => { start: () => void; close: () => void };
};

test("桌面端控制管道支持状态读取和带版本写入", { skip: process.platform !== "win32" }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "dayflow-control-"));
  const paths: DesktopControlPaths = {
    userDataRoot: root,
    pipePath: `\\\\.\\pipe\\dayflow-control-test-${process.pid}-${Date.now()}`,
    tokenPath: path.join(root, "runtime", "control-token"),
  };
  const state = {
    version: "db:1",
    tasks: [],
    projects: [],
    history: [],
    achievements: [],
    photos: [],
    photoReflections: [],
    settings: { timezone: "Asia/Shanghai" },
  } as unknown as AppState;
  const server = createControlServer({
    pipePath: paths.pipePath,
    tokenPath: paths.tokenPath,
    getDataService: () => ({
      getStatus: () => ({ configured: true, mode: "remote", connection: "connected", endpoint: "https://example.test", lastError: null, serverVersion: "3.4.1" }),
      readState: async () => state,
      execute: async (command) => ({
        result: command.type === "validate" ? { valid: true, version: state.version } : { id: "task_created" },
        state: { ...state, version: "db:2" },
      }),
    }),
    onClose: () => undefined,
    errorCode: (error) => (error instanceof Error && "code" in error ? String(error.code) : "INTERNAL"),
  });
  server.start();
  try {
    const status = await probeDesktopControl(paths);
    assert.equal(status?.mode, "remote");
    assert.equal(status?.configured, true);

    const store = new DesktopDataStore(paths, status!);
    await store.refresh();
    assert.equal(store.getState().version, "db:1");
    assert.deepEqual(await store.createTask({ title: "管道任务" }, "db:1"), { id: "task_created" });
    assert.equal(store.getState().version, "db:2");
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("桌面端控制管道拒绝无效令牌", { skip: process.platform !== "win32" }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "dayflow-control-"));
  const paths: DesktopControlPaths = {
    userDataRoot: root,
    pipePath: `\\\\.\\pipe\\dayflow-control-test-${process.pid}-${Date.now()}`,
    tokenPath: path.join(root, "runtime", "control-token"),
  };
  const server = createControlServer({
    pipePath: paths.pipePath,
    tokenPath: paths.tokenPath,
    getDataService: () => ({
      getStatus: () => ({}),
      readState: async () => ({}) as AppState,
      execute: async () => ({ result: null, state: {} as AppState }),
    }),
    onClose: () => undefined,
    errorCode: () => "INTERNAL",
  });
  server.start();
  try {
    await writeFile(paths.tokenPath, "invalid-token", "utf8");
    assert.equal(await probeDesktopControl(paths), null);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
