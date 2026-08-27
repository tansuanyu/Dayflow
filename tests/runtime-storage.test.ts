import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { openDayflowDatabase } from "../server/database/database";
import { activateSqliteRuntime, resolveRuntimeStorage, runtimeStorageConfigFilename } from "../server/runtime-storage";
import { createTemporaryDirectory } from "./temporary-directory";

test("运行时存储默认使用 YAML，并可在数据库存在后原子激活 SQLite marker", async () => {
  const dataDir = await createTemporaryDirectory("dayflow-runtime-storage-");
  const initial = await resolveRuntimeStorage({ dataDir, environment: {} });
  assert.equal(initial.engine, "yaml");
  assert.equal(initial.source, "default");

  await assert.rejects(() => activateSqliteRuntime(dataDir));
  const database = openDayflowDatabase({ path: initial.databasePath });
  database.close();
  await activateSqliteRuntime(dataDir);

  const activated = await resolveRuntimeStorage({ dataDir, environment: {} });
  assert.equal(activated.engine, "sqlite");
  assert.equal(activated.source, "marker");
  assert.equal(JSON.parse(await readFile(path.join(dataDir, runtimeStorageConfigFilename), "utf8")).backend, "local");

  const overridden = await resolveRuntimeStorage({ dataDir, environment: { DAYFLOW_STORAGE: "yaml" } });
  assert.equal(overridden.engine, "yaml");
  assert.equal(overridden.source, "environment");
});

test("运行时存储拒绝损坏 marker 和未知环境配置", async () => {
  const dataDir = await createTemporaryDirectory("dayflow-runtime-invalid-");
  await writeFile(path.join(dataDir, runtimeStorageConfigFilename), "not-json", "utf8");
  await assert.rejects(() => resolveRuntimeStorage({ dataDir, environment: {} }));
  await assert.rejects(() => resolveRuntimeStorage({ dataDir, environment: { DAYFLOW_STORAGE: "postgres" } }));
});
