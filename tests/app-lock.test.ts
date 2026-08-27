import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { createTemporaryDirectory } from "./temporary-directory";

const require = createRequire(import.meta.url);
const appLock = require("../desktop/app-lock.cjs");

test("应用密码只保存 scrypt 凭据并可校验和移除", async () => {
  const root = await createTemporaryDirectory("dayflow-app-lock-");
  const filename = path.join(root, "lock.json");
  assert.equal(appLock.hasPassword(filename), false);
  assert.equal(appLock.setPassword(filename, "safe-pass-123"), true);
  assert.equal(appLock.hasPassword(filename), true);
  assert.equal(appLock.verifyPassword(filename, "safe-pass-123"), true);
  assert.equal(appLock.verifyPassword(filename, "wrong-pass"), false);
  const stored = await readFile(filename, "utf8");
  assert.doesNotMatch(stored, /safe-pass-123/);
  assert.match(stored, /"algorithm": "scrypt"/);
  assert.equal(appLock.setPassword(filename, "updated-pass-456"), true);
  assert.equal(appLock.verifyPassword(filename, "safe-pass-123"), false);
  assert.equal(appLock.verifyPassword(filename, "updated-pass-456"), true);
  assert.equal(appLock.removePassword(filename), true);
  assert.equal(appLock.hasPassword(filename), false);
});

test("无效长度和损坏凭据不会形成无法解除的锁定", async () => {
  const root = await createTemporaryDirectory("dayflow-app-lock-invalid-");
  const filename = path.join(root, "lock.json");
  assert.throws(() => appLock.setPassword(filename, "123"), /至少需要 4 个字符/);
  await writeFile(filename, "{broken", "utf8");
  assert.equal(appLock.hasPassword(filename), false);
  assert.equal(appLock.verifyPassword(filename, "anything"), false);
});
