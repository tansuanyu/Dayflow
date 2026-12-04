import assert from "node:assert/strict";
import test from "node:test";
import type { DayflowDataCommand } from "../shared/ipc";
import type { AppState } from "../shared/model";
import { CloudRequestError, type CloudBackend, type CloudClientStatus } from "../server/cloud-client";
import { createDataBackendManager, type CloudConfigSnapshot, type CloudConfigStore, type LocalService } from "../server/data-backend";

const endpoint = "https://cloud.example.com";

function appState(version: string, title?: string): AppState {
  return {
    tasks: title ? [{ id: "task_1", title, description: "", projectId: null, tags: [], priority: "medium", status: "active", completionKind: null, scheduledDate: null, dueDate: null, recurrence: null, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", completedAt: null }] : [],
    projects: [],
    history: [],
    achievements: [],
    photos: [],
    photoReflections: [],
    photoImportJobs: [],
    settings: {
      schemaVersion: 1,
      timezone: "Asia/Shanghai",
      weekStartsOn: "monday",
      backupLimit: 20,
      themeColor: "#167d72",
      closeBehavior: "ask",
      showLaunchCover: true,
      passwordPromptMode: "app_start",
      coverBackgroundPath: null,
      coverBackgroundMode: "image",
    },
    version,
    validationErrors: [],
  };
}

function memoryConfig(initial: CloudConfigSnapshot): CloudConfigStore & { current: () => CloudConfigSnapshot } {
  let config = initial;
  return {
    current: () => config,
    read: async () => config,
    write: async (input) => {
      config = { configured: true, endpoint: input.endpoint, token: input.token };
    },
    clear: async () => {
      config = { configured: false };
    },
  };
}

function fakeLocal(state: AppState): LocalService {
  return {
    storageMode: "sqlite",
    storageSource: "default",
    databasePath: "/tmp/dayflow.sqlite3",
    getState: () => state,
    readState: async () => state,
    execute: async () => ({ result: null, state }),
    readAsset: async () => ({ content: Buffer.from("local"), contentType: "image/png", cacheControl: "" }),
    subscribe: () => () => undefined,
    dispose: () => undefined,
  } as unknown as LocalService;
}

type Plan = { failProbe?: Error; failExecute?: Error; state?: AppState };

function createRemoteFactory(plan: Plan) {
  const clients: Array<CloudBackend & { commands: DayflowDataCommand[] }> = [];
  const factory = (): CloudBackend => {
    let state = plan.state ?? appState("db:5", "云端任务");
    const stateListeners = new Set<(value: AppState) => void>();
    const statusListeners = new Set<(value: CloudClientStatus) => void>();
    const client = {
      endpoint: endpoint,
      commands: [] as DayflowDataCommand[],
      async probe() {
        if (plan.failProbe) throw plan.failProbe;
        return { state, serverVersion: "test", latencyMs: 2 };
      },
      async readState() {
        if (plan.failProbe) throw plan.failProbe;
        return state;
      },
      async execute(command: DayflowDataCommand) {
        client.commands.push(command);
        if (plan.failExecute) throw plan.failExecute;
        state = { ...state, version: "db:6" };
        for (const listener of stateListeners) listener(state);
        return { result: null, state };
      },
      async readAsset() {
        return { content: Buffer.from("remote"), contentType: "image/jpeg", cacheControl: "" };
      },
      subscribe(listener: (value: AppState) => void) {
        stateListeners.add(listener);
        return () => stateListeners.delete(listener);
      },
      subscribeStatus(listener: (value: CloudClientStatus) => void) {
        statusListeners.add(listener);
        listener({ state: "connecting" });
        return () => statusListeners.delete(listener);
      },
      getCachedState: () => state,
      getServerVersion: () => "test",
      startEvents: () => undefined,
      stopEvents: () => undefined,
      dispose: () => undefined,
    };
    clients.push(client);
    return client;
  };
  return { factory, clients };
}

function createManager(plan: Plan, config: CloudConfigSnapshot) {
  const local = fakeLocal(appState("db:0", "本地任务"));
  const configStore = memoryConfig(config);
  const remote = createRemoteFactory(plan);
  const manager = createDataBackendManager({
    localServiceOptions: { dataDir: "/tmp/dayflow-local" },
    createLocalService: async () => local,
    cloudConfig: configStore,
    createRemoteClient: remote.factory,
    probeTimeoutMs: 500,
  });
  return { manager, configStore, remote, local };
}

test("未配置云端时使用本地数据", async () => {
  const { manager } = createManager({}, { configured: false });
  try {
    await manager.start();
    assert.equal(manager.mode, "local");
    assert.equal(manager.getStatus().connection, "unconfigured");
    assert.equal(manager.getState().tasks[0].title, "本地任务");
  } finally {
    manager.dispose();
  }
});

test("探测成功后切换到云端并广播状态", async () => {
  const { manager } = createManager({}, { configured: true, endpoint: endpoint, token: "t".repeat(48) });
  try {
    const states: AppState[] = [];
    manager.subscribe((state) => states.push(state));
    await manager.start();
    assert.equal(manager.mode, "remote");
    assert.equal(manager.getStatus().connection, "connected");
    assert.equal(manager.getState().version, "db:5");
    assert.ok(states.some((state) => state.version === "db:5"));
  } finally {
    manager.dispose();
  }
});

test("启动认证失败或网络失败时回退本地", async () => {
  for (const error of [new CloudRequestError("AUTHENTICATION", "令牌无效"), new CloudRequestError("NETWORK", "无法连接")]) {
    const { manager } = createManager({ failProbe: error }, { configured: true, endpoint: endpoint, token: "t".repeat(48) });
    try {
      await manager.start();
      assert.equal(manager.mode, "local");
      assert.equal(manager.getStatus().connection, "fallback");
      assert.ok(manager.getStatus().lastError);
    } finally {
      manager.dispose();
    }
  }
});

test("会话中网络失败不切换后端，认证失败标记状态", async () => {
  const failing = createManager({ failExecute: new CloudRequestError("NETWORK", "断网") }, { configured: true, endpoint: endpoint, token: "t".repeat(48) });
  try {
    await failing.manager.start();
    await assert.rejects(() => failing.manager.execute({ type: "task.create", input: { title: "x" } }), /断网/);
    assert.equal(failing.manager.mode, "remote");
    assert.equal(failing.manager.getStatus().connection, "reconnecting");
  } finally {
    failing.manager.dispose();
  }

  const auth = createManager({ failExecute: new CloudRequestError("AUTHENTICATION", "令牌失效") }, { configured: true, endpoint: endpoint, token: "t".repeat(48) });
  try {
    await auth.manager.start();
    await assert.rejects(() => auth.manager.execute({ type: "task.create", input: { title: "x" } }), /令牌失效/);
    assert.equal(auth.manager.mode, "remote");
    assert.equal(auth.manager.getStatus().connection, "auth_failed");
  } finally {
    auth.manager.dispose();
  }
});

test("远程命令自动注入当前版本并拒绝批量导入", async () => {
  const { manager, remote } = createManager({}, { configured: true, endpoint: endpoint, token: "t".repeat(48) });
  try {
    await manager.start();
    await manager.execute({ type: "task.create", input: { title: "注入版本" } });
    const command = remote.clients.at(-1)!.commands[0] as Extract<DayflowDataCommand, { type: "task.create" }>;
    assert.equal(command.version, "db:5");
    await assert.rejects(() => manager.execute({ type: "photo.batchScan", directory: "C:\\photos", category: "旅行" }), /批量导入/);
    assert.equal(remote.clients.at(-1)!.commands.length, 1);
  } finally {
    manager.dispose();
  }
});

test("切换本地保留配置，断开清除配置", async () => {
  const { manager, configStore } = createManager({}, { configured: true, endpoint: endpoint, token: "t".repeat(48) });
  try {
    await manager.start();
    await manager.switchToLocal();
    assert.equal(manager.mode, "local");
    assert.equal(configStore.current().configured, true);
    await manager.disconnectCloud();
    assert.equal(configStore.current().configured, false);
    assert.equal(manager.getStatus().connection, "unconfigured");
  } finally {
    manager.dispose();
  }
});

test("保存连接前先测试，保存后进入云端", async () => {
  const { manager, configStore } = createManager({}, { configured: false });
  try {
    await manager.start();
    const status = await manager.configureCloud({ endpoint: `${endpoint}/`, token: "t".repeat(48) });
    assert.equal(status.mode, "remote");
    assert.equal(status.connection, "connected");
    assert.equal(configStore.current().endpoint, endpoint);
  } finally {
    manager.dispose();
  }
});

test("回退后重试可重新进入云端", async () => {
  const plan: Plan = { failProbe: new CloudRequestError("NETWORK", "无法连接") };
  const { manager } = createManager(plan, { configured: true, endpoint: endpoint, token: "t".repeat(48) });
  try {
    await manager.start();
    assert.equal(manager.mode, "local");
    plan.failProbe = undefined;
    const status = await manager.retryCloud();
    assert.equal(status.mode, "remote");
    assert.equal(manager.mode, "remote");
  } finally {
    manager.dispose();
  }
});
