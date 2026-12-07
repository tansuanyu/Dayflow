import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { createSqliteStore } from "../server/database/store";
import { createDayflowMcpServer } from "../server/mcp/server";
import { DayflowMcpService } from "../server/mcp/service";
import type { RuntimeDataStoreHandle } from "../server/runtime-store";
import { ConflictError, ValidationError } from "../server/store";

async function isolatedService() {
  const root = await mkdtemp(path.join(os.tmpdir(), "dayflow-mcp-"));
  const yamlDirectory = path.join(root, "yaml");
  const databasePath = path.join(root, "dayflow.sqlite3");
  await cp(path.resolve("resources", "default-data"), yamlDirectory, { recursive: true });
  const store = await createSqliteStore({ databasePath, importYamlDirectory: yamlDirectory });
  const handle: RuntimeDataStoreHandle = {
    dataDir: root,
    runtime: {
      format: 1,
      backend: "local",
      engine: "sqlite",
      databaseFile: "dayflow.sqlite3",
      databasePath,
      source: "marker",
    },
    store,
  };
  return { root, store, handle, service: new DayflowMcpService(handle) };
}

test("MCP 语义服务通过版本门禁创建、查询和超量完成任务", async () => {
  const fixture = await isolatedService();
  try {
    const status = await fixture.service.status();
    assert.equal(status.engine, "sqlite");
    assert.equal(status.validation.valid, true);

    const created = await fixture.service.createTask({
      expectedVersion: status.version,
      title: "MCP 联调任务",
      tags: ["MCP"],
    });
    const found = await fixture.service.listTasks({ query: "联调" });
    assert.equal(found.tasks.some((task) => task.id === created.task.id), true);

    const completed = await fixture.service.changeTaskState({
      id: created.task.id,
      action: "overcomplete",
      completionNote: "由 MCP 语义工具完成",
      expectedVersion: found.version,
    });
    assert.equal(completed.task.status, "completed");
    assert.equal(completed.task.completionKind, "overcompleted");
    assert.equal((await fixture.service.getTask(created.task.id)).history.at(-1)?.details?.completionKind, "overcompleted");
    assert.deepEqual((await fixture.service.listTasks({ status: "overcompleted" })).tasks.map((task) => task.id), [created.task.id]);
    assert.equal((await fixture.service.listTasks({ status: "completed" })).tasks.length, 0);
    await assert.rejects(
      () => fixture.service.updateTask({ id: created.task.id, title: "旧版本覆盖", expectedVersion: status.version }),
      ConflictError,
    );
  } finally {
    fixture.store.dispose();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test("MCP 周期任务状态变更必须明确实例日期", async () => {
  const fixture = await isolatedService();
  try {
    const status = await fixture.service.status();
    const created = await fixture.service.createTask({
      expectedVersion: status.version,
      title: "MCP 周期任务",
      recurrence: {
        type: "daily",
        interval: 1,
        startDate: "2026-08-25",
        endDate: null,
        weekdays: [],
        monthDay: null,
      },
    });
    await assert.rejects(
      () => fixture.service.changeTaskState({
        id: created.task.id,
        action: "overcomplete",
        expectedVersion: created.version,
      }),
      ValidationError,
    );
    const completed = await fixture.service.changeTaskState({
      id: created.task.id,
      action: "overcomplete",
      occurrenceDate: "2026-08-25",
      expectedVersion: created.version,
    });
    assert.match(completed.version, /^db:\d+$/);
    assert.equal((await fixture.service.getTask(created.task.id)).history.at(-1)?.details?.completionKind, "overcompleted");
  } finally {
    fixture.store.dispose();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test("MCP 协议端可以发现工具并调用活动库状态", async () => {
  const fixture = await isolatedService();
  const server = createDayflowMcpServer({ openStore: async () => fixture.handle });
  const client = new Client({ name: "dayflow-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const listed = await client.listTools();
    assert.equal(listed.tools.length, 19);
    assert.equal(listed.tools.some((tool) => tool.name === "dayflow_change_task_state"), true);
    assert.equal(listed.tools.some((tool) => tool.name === "dayflow_add_photo_reflection"), true);
    assert.equal(listed.tools.some((tool) => tool.name === "dayflow_update_photo_reflection"), true);
    assert.equal(listed.tools.find((tool) => tool.name === "dayflow_status")?.annotations?.readOnlyHint, true);
    const result = await client.callTool({ name: "dayflow_status", arguments: {} });
    assert.equal(result.isError, undefined);
    assert.equal((result.structuredContent as { engine: string }).engine, "sqlite");
  } finally {
    await client.close();
    await server.close();
    fixture.store.dispose();
    await rm(fixture.root, { recursive: true, force: true });
  }
});
