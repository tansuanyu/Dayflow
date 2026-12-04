import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { loadServerConfig } from "../server/cloud/config";
import { createTemporaryDirectory } from "./temporary-directory";

test("从令牌文件加载服务器配置", async () => {
  const root = await createTemporaryDirectory("dayflow-config-");
  const tokenFile = path.join(root, "api-token.txt");
  const token = "x".repeat(48);
  await writeFile(tokenFile, `${token}\n`, "utf8");
  const config = await loadServerConfig({
    DAYFLOW_DATA_DIR: path.join(root, "data"),
    DAYFLOW_BACKUP_DIR: path.join(root, "backups"),
    DAYFLOW_API_TOKEN_FILE: tokenFile,
    DAYFLOW_LISTEN_HOST: "127.0.0.1",
    DAYFLOW_LISTEN_PORT: "9000",
    DAYFLOW_TRUST_PROXY: "1",
    DAYFLOW_MAX_BODY_BYTES: String(4 * 1024 * 1024),
    DAYFLOW_SERVER_VERSION: "test",
  });
  assert.equal(config.token, token);
  assert.equal(config.port, 9000);
  assert.equal(config.trustProxy, true);
  assert.equal(config.maxBodyBytes, 4 * 1024 * 1024);
  assert.equal(config.serverVersion, "test");
  assert.equal(config.databasePath, path.join(root, "data", "dayflow.sqlite3"));
});

test("缺少或过短的令牌会拒绝启动", async () => {
  const root = await createTemporaryDirectory("dayflow-config-");
  await assert.rejects(() => loadServerConfig({ DAYFLOW_DATA_DIR: path.join(root, "data"), DAYFLOW_BACKUP_DIR: path.join(root, "backups") }), /至少需要 32/);
  await assert.rejects(
    () => loadServerConfig({ DAYFLOW_DATA_DIR: path.join(root, "data"), DAYFLOW_BACKUP_DIR: path.join(root, "backups"), DAYFLOW_API_TOKEN: "too-short" }),
    /至少需要 32/,
  );
  await assert.rejects(
    () => loadServerConfig({ DAYFLOW_DATA_DIR: path.join(root, "data"), DAYFLOW_BACKUP_DIR: path.join(root, "backups"), DAYFLOW_API_TOKEN: `${"x".repeat(20)} ${"y".repeat(20)}` }),
    /空白/,
  );
});

test("备份目录不能位于数据目录内", async () => {
  const root = await createTemporaryDirectory("dayflow-config-");
  await assert.rejects(
    () => loadServerConfig({
      DAYFLOW_DATA_DIR: path.join(root, "data"),
      DAYFLOW_BACKUP_DIR: path.join(root, "data", "backups"),
      DAYFLOW_API_TOKEN: "x".repeat(48),
    }),
    /不能位于/,
  );
});

test("非法端口会被拒绝", async () => {
  const root = await createTemporaryDirectory("dayflow-config-");
  await assert.rejects(
    () => loadServerConfig({
      DAYFLOW_DATA_DIR: path.join(root, "data"),
      DAYFLOW_BACKUP_DIR: path.join(root, "backups"),
      DAYFLOW_API_TOKEN: "x".repeat(48),
      DAYFLOW_LISTEN_PORT: "70000",
    }),
    /900|65535|70000|整数/,
  );
});
