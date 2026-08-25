import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { LocalMediaObjectStore } from "../server/media-store";

test("本地媒体存储按稳定 object key 写入读取并拒绝路径穿越", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "dayflow-media-store-"));
  const store = new LocalMediaObjectStore(root);
  await store.put("uploads/photos/example.jpg", Buffer.from("photo"));
  assert.equal((await store.read("uploads/photos/example.jpg")).toString(), "photo");
  await assert.rejects(() => store.put("../outside.jpg", Buffer.from("bad")));
  await assert.rejects(() => store.read("uploads\\photos\\example.jpg"));
  await assert.rejects(() => store.put("uploads/photos/example.jpg", Buffer.from("overwrite")));
});
