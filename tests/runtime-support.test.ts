import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import runtimeSupport from "../desktop/runtime-support.cjs";
import { createTemporaryDirectory } from "./temporary-directory";

test("日志达到限制后轮转并保留最新内容", async () => {
  const directory = await createTemporaryDirectory("dayflow-log-");
  const filename = path.join(directory, "dayflow.log");
  await writeFile(filename, "12345678", "utf8");

  assert.equal(runtimeSupport.appendRotatingLog(filename, "new\n", { maxBytes: 8, backups: 2 }), true);
  assert.equal(await readFile(`${filename}.1`, "utf8"), "12345678");
  assert.equal(await readFile(filename, "utf8"), "new\n");
});

test("渲染地址必须匹配完整来源而不是字符串前缀", () => {
  assert.equal(runtimeSupport.isAllowedRendererUrl("dayflow-app://app/?desktop=1"), true);
  assert.equal(runtimeSupport.isAllowedRendererUrl("dayflow-app://app.evil/"), false);
  assert.equal(runtimeSupport.isAllowedRendererUrl("https://example.com/"), false);
  assert.equal(runtimeSupport.isAllowedRendererUrl("http://127.0.0.1:3000/page", "http://127.0.0.1:3000"), true);
  assert.equal(runtimeSupport.isAllowedRendererUrl("http://127.0.0.1:3000.evil/page", "http://127.0.0.1:3000"), false);
});

test("资源路径只能落在指定目录内部", () => {
  const parent = path.resolve("safe-root");
  assert.equal(runtimeSupport.isPathInside(parent, path.join(parent, "assets", "app.js")), true);
  assert.equal(runtimeSupport.isPathInside(parent, path.join(parent, "..", "secret.txt")), false);
  assert.equal(runtimeSupport.isPathInside(parent, parent), false);
});

test("窗口坐标拒绝无穷值和异常范围", () => {
  assert.equal(runtimeSupport.isSafeScreenPoint({ x: 120, y: -40 }), true);
  assert.equal(runtimeSupport.isSafeScreenPoint({ x: Number.POSITIVE_INFINITY, y: 0 }), false);
  assert.equal(runtimeSupport.isSafeScreenPoint({ x: 1_000_000, y: 0 }), false);
});
