import test from "node:test";
import assert from "node:assert/strict";
import { LocalMediaObjectStore } from "../server/media-store";
import { createTemporaryDirectory } from "./temporary-directory";

test("本地媒体存储按稳定 object key 写入读取并拒绝路径穿越", async () => {
  const root = await createTemporaryDirectory("dayflow-media-store-");
  const store = new LocalMediaObjectStore(root);
  await store.put("uploads/photos/example.jpg", Buffer.from("photo"));
  assert.equal((await store.read("uploads/photos/example.jpg")).toString(), "photo");
  await assert.rejects(() => store.put("../outside.jpg", Buffer.from("bad")));
  await assert.rejects(() => store.read("uploads\\photos\\example.jpg"));
  await assert.rejects(() => store.put("uploads/photos/example.jpg", Buffer.from("overwrite")));
});
